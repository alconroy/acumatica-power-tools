import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/sitemap.json';
import { fetchTelemetry, frameHref, readReportVersions, readSiteMap } from '../../apps/toolkit/src/features/upgrade/page-functions';
import { DIRECT_WORKSPACE, UNASSIGNED_ID, countByKind, countByPrefix, normalizeSiteMap, parsePrefixes, selectScreens } from '../../packages/core/src/upgrade-test';
import { SCREEN_ID, SITE_MAP_SCREEN_ID } from '../../packages/core/src/screens';

afterEach(() => { vi.unstubAllGlobals(); delete (window as any).__siteMap; });

/** Rebuilds an injected function from its source text, as the browser does, so nothing outside it is in scope. */
function isolated<T extends (...args: any[]) => any>(fn: T): T {
  return new Function(`return (${fn.toString()})`)() as T;
}
const jsonResponse = (body: unknown, init: { status?: number; type?: string; redirected?: boolean } = {}) => ({
  ok: (init.status ?? 200) < 300, status: init.status ?? 200, redirected: init.redirected ?? false,
  headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? init.type ?? 'application/json; charset=utf-8' : null) }, json: async () => body
});

describe('reading the site map from the page', () => {
  it('returns Screen IDs and titles from window.__siteMap without a request, and nothing else', async () => {
    (window as any).__siteMap = structuredClone(fixture);
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    const raw = await isolated(readSiteMap)(null);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(raw.found).toBe(true);
    expect(raw.workspaces.map(workspace => workspace.title)).toEqual(['Favorites', 'Sales Orders', 'Field Services', 'Empty', 'Links only']);
    expect(raw.workspaces[1].screens).toHaveLength(6);
    expect(Object.keys(raw.workspaces[1].screens[0]).sort()).toEqual(['kind', 'screenId', 'title']);
    // An entry whose address opens the Generic Inquiry page is marked in the page; nothing else has a kind.
    expect(raw.workspaces[1].screens.map(screen => `${screen.screenId}:${screen.kind}`)).toEqual(['SO301000:', 'so302000:', 'SO301000:', 'ABCD0001:inquiry', ':', 'SO3010:']);
    expect(raw.unassigned.map(screen => screen.kind)).toEqual(['', '', 'inquiry']);
    expect(raw.unassigned.map(screen => screen.screenId)).toEqual(['GL401000', 'SO301000', 'AB0001DB']);
    // Addresses, node IDs and the tile list never leave the page.
    expect(JSON.stringify(raw)).not.toMatch(/GenericInquiry|nodeID|ZZ999999|help\.example/);
  });
  it('reports no site map on a page without one, or with an unexpected shape, without throwing', async () => {
    expect(await isolated(readSiteMap)(null)).toEqual({ found: false, workspaces: [], unassigned: [] });
    (window as any).__siteMap = { workspaces: 'not a list' };
    expect((await isolated(readSiteMap)(null)).found).toBe(false);
    (window as any).__siteMap = { workspaces: [null, { title: 5, subcategories: [null, { screens: [null, 7] }] }] };
    const odd = await isolated(readSiteMap)(null);
    expect(odd.found).toBe(true);
    expect(normalizeSiteMap(odd).workspaces).toEqual([]);
  });
  it('requests frameset/sitemap same-origin only when asked, and explains a failed request', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(fixture)); vi.stubGlobal('fetch', fetchSpy);
    const raw = await isolated(readSiteMap)('https://erp.example/ERP/frameset/sitemap');
    expect(raw.found).toBe(true);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://erp.example/ERP/frameset/sitemap');
    expect(init).toMatchObject({ credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    for (const [response, message] of [
      [jsonResponse({}, { redirected: true }), /redirected/], [jsonResponse({}, { status: 500 }), /HTTP 500/], [jsonResponse({}, { type: 'text/html' }), /did not return JSON/]
    ] as const) {
      vi.stubGlobal('fetch', async () => response);
      const failed = await isolated(readSiteMap)('https://erp.example/ERP/frameset/sitemap');
      expect(failed.found).toBe(false); expect(failed.error).toMatch(message);
    }
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    expect((await isolated(readSiteMap)('https://erp.example/ERP/frameset/sitemap')).error).toMatch(/failed: offline/);
  });
  it('keeps the trace reader and frame address self-contained too', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ incidents: [{ screenId: 'SO301000', requestType: 'Screen', command: '', startTime: 't', duration: 1, issues: '2', sqlSamples: [{ sqlText: 'SELECT secret' }],
      messages: [{ eventType: 'Information', message: 'ignored' }, { eventType: 'Error', message: 'kept' }, { exceptionType: ' PX.Data.PXException ', message: 'x'.repeat(5000), stackTrace: Array(80).fill('at line').join('\n') }] }] }));
    const trace = await isolated(fetchTelemetry)('https://erp.example/ERP/apiweb/telemetry');
    expect(trace.incidents).toHaveLength(1);
    const incident = trace.incidents![0];
    expect(incident).toMatchObject({ key: 'SO301000|Screen||t|1', issues: 2 });
    expect(incident.messages.map(message => message.exceptionType)).toEqual(['', 'PX.Data.PXException']);
    expect(incident.messages[1].message).toHaveLength(4000);
    expect(incident.messages[1].stackTrace.split('\n')).toHaveLength(60);
    // SQL samples hold business data and are never returned.
    expect(JSON.stringify(trace)).not.toMatch(/secret/);
    expect(isolated(frameHref)()).toBe(location.href);
  });
});

describe('normalising and selecting', () => {
  const siteMap = async () => { (window as any).__siteMap = structuredClone(fixture); return normalizeSiteMap(await readSiteMap(null)); };
  it('keeps eight-character IDs, skips the rest, removes duplicates and empty workspaces', async () => {
    const map = await siteMap();
    expect(map.workspaces.map(workspace => [workspace.title, workspace.screens.map(screen => screen.screenId)])).toEqual([
      ['Favorites', ['SO301000']],
      ['Sales Orders', ['SO301000', 'SO302000', 'ABCD0001']],
      ['Field Services', ['FS3001PL', 'ABCDEFGH', 'SO302000']],
      ['Not in a workspace', ['GL401000', 'AB0001DB']]
    ]);
    expect(map.skipped).toBe(3); // no ID, a seven-character ID and a null ID
    expect(map.screenCount).toBe(7);
    expect(map.workspaces.at(-1)!.id).toBe(UNASSIGNED_ID);
    expect(map.workspaces[1].screens[0].title).toBe('Sales Orders');
  });
  it('accepts the site map IDs the shared pattern rejects, without widening the shared pattern', () => {
    for (const id of ['ABCD0001', 'ABCDEFGH', 'FS3001PL', 'SO301000']) expect(SITE_MAP_SCREEN_ID.test(id)).toBe(true);
    for (const id of ['SO3010', 'SO3010000', 'SO-30100', '']) expect(SITE_MAP_SCREEN_ID.test(id)).toBe(false);
    expect(SCREEN_ID.test('ABCD0001')).toBe(false);
    expect(SCREEN_ID.test('Messages')).toBe(false);
  });
  it('returns an empty site map for malformed input instead of throwing', () => {
    for (const input of [null, undefined, 'text', 7, [], {}, { workspaces: {} }, { workspaces: [null, 3, { screens: 'x' }], unassigned: 'y' }]) {
      expect(normalizeSiteMap(input)).toEqual({ workspaces: [], skipped: 0, screenCount: 0 });
    }
  });
  it('gives workspaces without a usable id their own, so two can never be ticked as one', () => {
    const map = normalizeSiteMap({ workspaces: [{ id: '', title: 'A', screens: [{ screenId: 'SO301000' }] }, { id: 'unassigned', title: 'B', screens: [{ screenId: 'SO302000' }] }, { id: 'same', screens: [{ screenId: 'SO303000' }] }, { id: 'same', title: 'D', screens: [{ screenId: 'SO304000' }] }] });
    expect(new Set(map.workspaces.map(workspace => workspace.id)).size).toBe(4);
    expect(map.workspaces.some(workspace => workspace.id === UNASSIGNED_ID)).toBe(false);
    expect(map.workspaces[2].title).toBe('Untitled workspace');
  });
  it('tests a screen in two selected workspaces once, in workspace order', async () => {
    const map = await siteMap(), ids = map.workspaces.map(workspace => workspace.id);
    expect(selectScreens(map.workspaces, [ids[2], ids[1]])).toEqual([
      { screenId: 'SO301000', title: 'Sales Orders', workspaces: ['Sales Orders'] },
      { screenId: 'SO302000', title: 'Shipments', workspaces: ['Sales Orders', 'Field Services'] },
      { screenId: 'ABCD0001', title: 'Fictional Order Review', workspaces: ['Sales Orders'] },
      { screenId: 'FS3001PL', title: 'Service Orders', workspaces: ['Field Services'] },
      { screenId: 'ABCDEFGH', title: 'Fictional Dashboard', workspaces: ['Field Services'] }
    ]);
    expect(selectScreens(map.workspaces, [])).toEqual([]);
    expect(selectScreens(map.workspaces, [UNASSIGNED_ID]).map(screen => screen.screenId)).toEqual(['GL401000', 'AB0001DB']);
  });
  it('reads Screen ID prefixes as typed, upper-cased and once each, and reports what it cannot use', () => {
    expect(parsePrefixes(' gi, FS;nw  GI ')).toEqual({ prefixes: ['GI', 'FS', 'NW'], ignored: [] });
    expect(parsePrefixes('SO301000, S')).toEqual({ prefixes: ['SO301000', 'S'], ignored: [] });
    expect(parsePrefixes('GI*, SO-3, TOOLONGID1, , ../x')).toEqual({ prefixes: [], ignored: ['GI*', 'SO-3', 'TOOLONGID1', '../x'] });
    expect(parsePrefixes('')).toEqual({ prefixes: [], ignored: [] });
  });
  it('picks every screen starting with a prefix from anywhere in the site map, the unassigned group included', async () => {
    const map = await siteMap(), ids = map.workspaces.map(workspace => workspace.id);
    expect(countByPrefix(map.workspaces, ['SO', 'AB', 'GL', 'ZZ', 'SO301000'])).toEqual({ SO: 2, AB: 3, GL: 1, ZZ: 0, SO301000: 1 });
    // AB matches ABCD0001 (Sales Orders), ABCDEFGH (Field Services) and AB0001DB (in no workspace).
    expect(selectScreens(map.workspaces, [], ['AB'])).toEqual([
      { screenId: 'ABCD0001', title: 'Fictional Order Review', workspaces: ['Sales Orders'] },
      { screenId: 'ABCDEFGH', title: 'Fictional Dashboard', workspaces: ['Field Services'] },
      { screenId: 'AB0001DB', title: 'Fictional Data View', workspaces: ['Not in a workspace'] }
    ]);
    // A prefix adds to the ticked workspaces, and a shared screen is still tested once.
    const both = selectScreens(map.workspaces, [ids[2]], ['SO', 'GL']);
    expect(both.map(screen => screen.screenId)).toEqual(['SO301000', 'SO302000', 'FS3001PL', 'ABCDEFGH', 'GL401000']);
    expect(both.find(screen => screen.screenId === 'SO301000')!.workspaces).toEqual(['Favorites', 'Sales Orders']);
    expect(both.find(screen => screen.screenId === 'SO302000')!.workspaces).toEqual(['Sales Orders', 'Field Services']);
    // A full Screen ID picks that one screen; a short prefix that matches nothing picks nothing.
    expect(selectScreens(map.workspaces, [], ['FS3001PL']).map(screen => screen.screenId)).toEqual(['FS3001PL']);
    expect(selectScreens(map.workspaces, [], ['ZZ'])).toEqual([]);
    // A full eight-character Screen ID not in the visible site map (e.g. a hidden screen or
    // Customizations handoff) is still selected directly; a matched screen is not duplicated.
    expect(selectScreens(map.workspaces, [], ['BC201010'])).toEqual([{ screenId: 'BC201010', title: '', workspaces: [DIRECT_WORKSPACE] }]);
    expect(selectScreens(map.workspaces, [], ['SO301000', 'BC201010']).map(screen => `${screen.screenId}:${screen.workspaces.join('+')}`)).toEqual([
      'SO301000:Favorites+Sales Orders',
      `BC201010:${DIRECT_WORKSPACE}`
    ]);
  });
});

describe('picking generic inquiries by type', () => {
  const siteMap = async () => { (window as any).__siteMap = structuredClone(fixture); return normalizeSiteMap(await readSiteMap(null)); };
  it('finds every inquiry whatever its Screen ID, from workspaces and the unassigned group', async () => {
    const map = await siteMap();
    expect(countByKind(map.workspaces, 'inquiry')).toBe(2);
    // Neither inquiry has an ID starting with GI, which is why a prefix alone is not enough.
    expect(countByPrefix(map.workspaces, ['GI'])).toEqual({ GI: 0 });
    expect(selectScreens(map.workspaces, [], [], ['inquiry'])).toEqual([
      { screenId: 'ABCD0001', title: 'Fictional Order Review', workspaces: ['Sales Orders'] },
      { screenId: 'AB0001DB', title: 'Fictional Data View', workspaces: ['Not in a workspace'] }
    ]);
    // It adds to ticked workspaces and prefixes, still testing a shared screen once.
    const ids = map.workspaces.map(workspace => workspace.id);
    expect(selectScreens(map.workspaces, [ids[1]], ['GL'], ['inquiry']).map(screen => screen.screenId)).toEqual(['SO301000', 'SO302000', 'ABCD0001', 'GL401000', 'AB0001DB']);
    expect(selectScreens(map.workspaces, [], [], [])).toEqual([]);
  });
  it('accepts only the known kinds from the page', () => {
    const map = normalizeSiteMap({ workspaces: [{ id: 'w', title: 'W', screens: [{ screenId: 'SO301000', kind: 'inquiry' }, { screenId: 'SO641000', kind: 'report' }, { screenId: 'SO303000', kind: 'dashboard' }, { screenId: 'SO304000', kind: 7 }, { screenId: 'SO305000' }] }] });
    expect(map.workspaces[0].screens.map(screen => screen.kind)).toEqual(['inquiry', 'report', undefined, undefined, undefined]);
    expect(countByKind(map.workspaces, 'inquiry')).toBe(1);
    expect(countByKind(map.workspaces, 'report')).toBe(1);
  });
  it('marks entries the site map points at the report form, and picks them as All reports', async () => {
    (window as any).__siteMap = { workspaces: [{ workspaceID: 'w', title: 'Receivables', subcategories: [{ screens: [
      { screenID: 'AR641000', title: 'Invoice/Memo', url: '/ERP/Scripts/Screens/ReportScreen.html?id=AR641000.rpx&IsARm=False' },
      { screenID: 'AR301000', title: 'Invoices', url: '~/Main?ScreenId=AR301000' },
      { screenID: 'ABCD0002', title: 'Fictional Statement', url: '/ERP/Scripts/Screens/reportscreen.html?id=fictional.rpx' }] }] }],
      unassignedScreens: [{ screens: [{ screenID: 'GL632000', title: 'Trial Balance', url: '/ERP/Scripts/Screens/ReportScreen.html?id=GL632000.rpx' }] }] };
    const raw = await isolated(readSiteMap)(null);
    expect(raw.workspaces[0].screens.map(screen => screen.kind)).toEqual(['report', '', 'report']);
    expect(JSON.stringify(raw)).not.toMatch(/rpx|ReportScreen/i); // the addresses stay in the page
    const map = normalizeSiteMap(raw);
    expect(countByKind(map.workspaces, 'report')).toBe(3);
    expect(selectScreens(map.workspaces, [], [], ['report']).map(screen => screen.screenId)).toEqual(['AR641000', 'ABCD0002', 'GL632000']);
  });
});

describe('reading a report form’s saved versions', () => {
  const field = (value: unknown) => ({ value, enabled: true, visible: true });
  const record = (version: number, active: boolean, created: unknown, description = '') => ({ Version: field(version), IsActive: field(active), DateCreated: field(created), Description: field(description), ReportFileName: field('ar641000.rpx') });
  /** A report form as seen on a live 2026 R1 site: the view hangs off a toolbar controller's viewModel.screen. */
  function reportForm(records: unknown[] | undefined, via: 'screen' | 'direct' = 'screen') {
    document.body.innerHTML = '<div><qp-tool-bar></qp-tool-bar><span></span></div>';
    const view = { ReportVersion: { records } };
    (document.querySelector('qp-tool-bar') as any).au = { controller: { viewModel: via === 'screen' ? { screen: view } : view } };
    // An unrelated element whose controller throws when read must not stop the search.
    Object.defineProperty(document.querySelector('div')!, 'au', { get() { throw new Error('not readable'); } });
  }
  afterEach(() => { document.body.innerHTML = ''; });
  it('returns each version’s number, active flag, created date and description, from the page’s memory only', () => {
    const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    reportForm([record(1, false, new Date('2026-06-24T15:00:00Z'), 'First draft'), record(28, true, new Date('2026-10-15T09:30:00Z'), 'x'.repeat(300)), record(3, false, null)]);
    const read = isolated(readReportVersions)();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(read.found).toBe(true);
    expect(read.versions).toEqual([
      { version: 1, active: false, created: '2026-06-24', description: 'First draft' },
      { version: 28, active: true, created: '2026-10-15', description: 'x'.repeat(200) },
      { version: 3, active: false, created: '', description: '' }
    ]);
    expect(JSON.stringify(read)).not.toMatch(/rpx/); // the file name is not returned
  });
  it('reports an unmodified report as found with no versions, and a page without the view as not found', () => {
    reportForm([], 'direct');
    expect(isolated(readReportVersions)()).toEqual({ found: true, versions: [] });
    reportForm(undefined);
    expect(isolated(readReportVersions)()).toEqual({ found: false, versions: [] });
    document.body.innerHTML = '<p>Classic report form</p>';
    expect(isolated(readReportVersions)()).toEqual({ found: false, versions: [] });
  });
});
