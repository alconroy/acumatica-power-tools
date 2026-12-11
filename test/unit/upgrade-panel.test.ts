import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import fixture from '../fixtures/sitemap.json';
import { RUN_KEY, formatDuration, mountUpgradePanel, type StoredRun } from '../../apps/toolkit/src/features/upgrade/panel';
import type { RunnerCallbacks } from '../../apps/toolkit/src/features/upgrade/runner';
import { extractPageContext } from '../../packages/core/src/page';
import type { SelectedScreen, TestResult } from '../../packages/core/src/upgrade-test';
import type { PanelServices } from '../../apps/toolkit/src/services';

afterEach(() => { vi.unstubAllGlobals(); delete (window as any).__siteMap; });

const PAGE = 'https://erp.example/ERP/(W(63))/Main?CompanyID=Live&ScreenId=SO301000&OrderNbr=fictional';
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

interface Options { siteMap?: unknown; grant?: boolean; stored?: StoredRun; profiles?: unknown[]; session?: boolean; webRequest?: boolean; fetch?: unknown }
function mount(options: Options = {}) {
  document.body.innerHTML = readFileSync('apps/toolkit/public/panel.html', 'utf8');
  if (options.siteMap !== null) (window as any).__siteMap = options.siteMap ?? structuredClone(fixture);
  const sessionData: Record<string, unknown> = options.stored ? { [RUN_KEY]: options.stored } : {};
  const injections: any[] = [];
  const request = vi.fn(async () => options.grant ?? true);
  const sessionArea = { get: async (key: string) => ({ [key]: sessionData[key] }), set: vi.fn(async (value: Record<string, unknown>) => { Object.assign(sessionData, structuredClone(value)); }), remove: vi.fn(async (key: string) => { delete sessionData[key]; }) };
  vi.stubGlobal('chrome', {
    scripting: { executeScript: vi.fn(async (injection: any) => { injections.push(injection); return [{ frameId: 0, result: await injection.func(...(injection.args || [])) }]; }) },
    permissions: { request },
    storage: { local: { get: async () => ({ environmentProfiles: options.profiles || [] }) }, onChanged: { addListener() {} }, ...(options.session === false ? {} : { session: sessionArea }) },
    ...(options.webRequest === false ? {} : { webRequest: {} })
  });
  if (options.fetch) vi.stubGlobal('fetch', options.fetch);
  const page = extractPageContext(document); page.url = PAGE;
  const services = { page, field: null, getTab: async () => ({ id: 7 }), run: async (action: () => Promise<void>) => { await action(); } } as unknown as PanelServices;
  const runners: { callbacks: RunnerCallbacks; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; remaining: SelectedScreen[] }[] = [];
  const container = document.querySelector<HTMLElement>('[data-feature=upgrade]')!;
  const feature = mountUpgradePanel(container, services, { createRunner: callbacks => { const runner = { callbacks, start: vi.fn(async (_root: string, screens: SelectedScreen[]) => { runner.remaining = [...screens]; callbacks.onState('running', ''); }), stop: vi.fn(), remaining: [] as SelectedScreen[] }; runners.push(runner); return runner; } });
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => container.querySelector<T>(`#${id}`)!;
  const show = async () => { container.hidden = false; feature.onShown!(); await tick(); };
  const rows = () => [...container.querySelectorAll<HTMLLabelElement>('.ut-workspace')].map(row => `${row.querySelector('span')!.textContent} ${row.querySelector('small')!.textContent}`);
  const tickBox = (title: string) => { const box = [...container.querySelectorAll<HTMLLabelElement>('.ut-workspace')].find(row => row.querySelector('span')!.textContent === title)!.querySelector('input')!; box.checked = !box.checked; box.dispatchEvent(new Event('change')); };
  return { container, feature, services, injections, request, sessionArea, sessionData, runners, $, show, rows, tickBox };
}
const result = (id: string, status: TestResult['status'], note = '', details = ''): TestResult => ({ id, title: `Title ${id}`, workspaces: ['Sales Orders'], status, note, details });

it('lists the site’s workspaces without any input once the tab is shown, and not before', async () => {
  const panel = mount();
  panel.feature.onPageContext(panel.services.page!); await tick();
  expect(panel.injections).toHaveLength(0); // hidden tab: nothing is read
  await panel.show();
  expect(panel.injections).toHaveLength(1);
  expect(panel.injections[0]).toMatchObject({ target: { tabId: 7, frameIds: [0] }, world: 'MAIN', args: [null] });
  expect(panel.$('ut-site').textContent).toBe('erp.example · 7 screens in 3 workspaces · from the open page');
  expect(panel.$('ut-skipped').textContent).toBe('3 entries without a usable Screen ID were skipped.');
  expect(panel.rows()).toEqual(['Favorites 1', 'Sales Orders 3', 'Field Services 3', 'Not in a workspace 2']);
  expect(panel.$<HTMLButtonElement>('ut-start').disabled).toBe(true);
  expect(panel.$('ut-summary').textContent).toBe('Tick the workspaces to test, or enter a Screen ID prefix.');
  // Showing the tab again on the same site does not read it again.
  await panel.show();
  expect(panel.injections).toHaveLength(1);
});

it('filters, selects all but the unassigned group, and counts a shared screen once', async () => {
  const panel = mount(); await panel.show();
  panel.$<HTMLInputElement>('ut-filter').value = 'field'; panel.$('ut-filter').dispatchEvent(new Event('input'));
  expect(panel.rows()).toEqual(['Field Services 3']);
  panel.$<HTMLInputElement>('ut-filter').value = ''; panel.$('ut-filter').dispatchEvent(new Event('input'));
  panel.$('ut-all').click();
  const ticked = () => [...panel.container.querySelectorAll<HTMLInputElement>('.ut-workspace input')].map(box => box.checked);
  expect(ticked()).toEqual([true, true, true, false]);
  // SO301000 is in Favorites and Sales Orders, SO302000 in Sales Orders and Field Services.
  expect(panel.$('ut-summary').textContent).toBe('3 workspaces · 5 screens · at least 1 min');
  expect(panel.$<HTMLButtonElement>('ut-start').disabled).toBe(false);
  panel.tickBox('Not in a workspace');
  expect(panel.$('ut-summary').textContent).toBe('4 workspaces · 7 screens · at least 1 min');
  panel.$('ut-none').click();
  expect(ticked()).toEqual([false, false, false, false]);
  expect(panel.$<HTMLButtonElement>('ut-start').disabled).toBe(true);
  expect(formatDuration(240)).toBe('4 min'); expect(formatDuration(2400 * 2.4)).toBe('1 h 36 min');
});

it('offers Load site map only when the page has none, and then makes the one same-origin request', async () => {
  const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, redirected: false, headers: { get: () => 'application/json' }, json: async () => fixture }));
  const panel = mount({ siteMap: null, fetch: fetchSpy }); await panel.show();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(panel.$('ut-site').textContent).toBe('No site map on this page.');
  expect(panel.$('ut-load').hidden).toBe(false);
  expect(panel.$('ut-pick').hidden).toBe(true);
  panel.$('ut-load').click(); await tick();
  // The request goes to the site root without the operator's (W(n)) window or any record parameter.
  expect((fetchSpy.mock.calls[0] as unknown as [string])[0]).toBe('https://erp.example/ERP/frameset/sitemap');
  expect(panel.$('ut-site').textContent).toBe('erp.example · 7 screens in 3 workspaces · loaded from the site');
  expect(panel.$('ut-load').hidden).toBe(true);
});

it('asks for network monitoring and the site’s origin on Start, and starts nothing when refused', async () => {
  const refused = mount({ grant: false }); await refused.show();
  refused.tickBox('Sales Orders'); refused.$('ut-start').click(); await tick();
  expect(refused.request).toHaveBeenCalledWith({ permissions: ['webRequest'], origins: ['https://erp.example/*'] });
  expect(refused.runners).toHaveLength(0);
  expect(refused.$('ut-status').textContent).toBe('Site access and network monitoring are needed to run the test.');

  const late = mount({ webRequest: false }); await late.show();
  late.tickBox('Sales Orders'); late.$('ut-start').click(); await tick();
  expect(late.runners).toHaveLength(0);
  expect(late.$('ut-status').textContent).toContain('Close and reopen the panel');

  const panel = mount(); await panel.show();
  panel.tickBox('Sales Orders'); panel.$('ut-start').click(); await tick();
  expect(panel.runners).toHaveLength(1);
  const [root, screens, tested] = panel.runners[0].start.mock.calls[0];
  expect(root).toBe('https://erp.example/ERP/');
  expect(screens.map((screen: SelectedScreen) => screen.screenId)).toEqual(['SO301000', 'SO302000', 'ABCD0001']);
  expect(tested).toEqual([]);
  expect(panel.$('ut-start').hidden).toBe(true); expect(panel.$('ut-stop').hidden).toBe(false);
  expect(panel.container.querySelector<HTMLInputElement>('.ut-workspace input')!.disabled).toBe(true);
  panel.$('ut-stop').click();
  expect(panel.runners[0].stop).toHaveBeenCalled();
});

it('asks before opening screens on a PROD environment', async () => {
  const profiles = [{ id: 'live', name: 'Northwind Fire', baseUrl: 'https://erp.example/ERP', tenant: 'Live', kind: 'PROD', color: '#a00' }];
  const answer = vi.fn(() => false); vi.stubGlobal('confirm', answer);
  const panel = mount({ profiles }); vi.stubGlobal('confirm', answer); await panel.show();
  panel.tickBox('Field Services'); panel.$('ut-start').click(); await tick();
  expect(answer).toHaveBeenCalledWith('This is a PROD environment (PROD · Northwind Fire). Open 3 screens on it?');
  expect(panel.runners).toHaveLength(0);
  answer.mockReturnValue(true);
  panel.$('ut-start').click(); await tick();
  expect(panel.runners).toHaveLength(1);
});

it('shows results as text, counts each status, filters them and saves them for resume', async () => {
  const panel = mount(); await panel.show();
  panel.tickBox('Sales Orders'); panel.$('ut-start').click(); await tick();
  const { callbacks } = panel.runners[0];
  callbacks.onTrace({ ok: true });
  panel.runners[0].remaining = panel.runners[0].remaining.slice(1);
  callbacks.onResult(result('SO301000', 'FAIL', '<img src=x onerror=alert(1)> SqlException', 'at <b>stack</b>'));
  panel.runners[0].remaining = panel.runners[0].remaining.slice(1);
  callbacks.onResult(result('SO302000', 'NOT AVAILABLE', 'Not available on this site'));
  expect(panel.$('ut-trace').textContent).toBe('Trace check on: exceptions in the Acumatica trace are reported.');
  expect(panel.$('ut-count').textContent).toBe('erp.example · 2 / 3');
  expect(panel.$('ut-totals').textContent).toBe('PASS 0WARN 0FAIL 1NOT AVAILABLE 1');
  // Trace text is never parsed as markup.
  expect(panel.container.querySelector('#ut-results img, #ut-results b')).toBeNull();
  expect(panel.container.querySelector('.ut-fail .ut-note')!.textContent).toBe('<img src=x onerror=alert(1)> SqlException');
  expect(panel.container.querySelector('.ut-fail pre')!.textContent).toBe('Sales Orders\n\nat <b>stack</b>');
  const shown = () => [...panel.container.querySelectorAll<HTMLElement>('.ut-result')].map(row => row.dataset.id);
  expect(shown()).toEqual(['SO301000', 'SO302000']);
  panel.container.querySelector<HTMLButtonElement>('#ut-filters [data-filter="NOT AVAILABLE"]')!.click();
  expect(shown()).toEqual(['SO302000']);
  const saved = panel.sessionData[RUN_KEY] as StoredRun;
  expect(saved).toMatchObject({ siteRoot: 'https://erp.example/ERP/', state: 'running', total: 3 });
  expect(saved.results.map(item => item.id)).toEqual(['SO301000', 'SO302000']);
  expect(saved.remaining.map(item => item.screenId)).toEqual(['ABCD0001']);
  // The site map and the page address with its record parameters are never stored.
  expect(JSON.stringify(panel.sessionData)).not.toMatch(/OrderNbr|W\(63\)|Field Services/);
  const writeText = vi.fn(async () => undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
  panel.$('ut-copy').click(); await tick();
  // Copy failures carries everything the opened row shows, not only the one-line message.
  expect(writeText).toHaveBeenCalledWith('## SO301000 · Title SO301000\nWorkspaces: Sales Orders\nResult: FAIL: <img src=x onerror=alert(1)> SqlException\n\nat <b>stack</b>');
  expect(panel.$('ut-copy').textContent).toBe('Copied ✓');
  // Copy for AI puts the diagnosis prompt and a run summary above the same failures, and calls no service.
  panel.$('ut-copy-ai').click(); await tick();
  const ai = (writeText.mock.calls.at(-1) as unknown as [string])[0];
  expect(ai.startsWith('I am testing an Acumatica ERP site (UNCLASSIFIED) after an upgrade')).toBe(true);
  expect(ai).toContain('\n\n2 of 3 screens tested so far: 0 PASS, 0 WARN, 1 FAIL, 1 NOT AVAILABLE.\n\n## SO301000 · Title SO301000\n');
  expect(ai.endsWith('at <b>stack</b>')).toBe(true);
  expect(ai).not.toMatch(/erp\.example|OrderNbr|SO302000/); // no host, no record parameters, no screens that did not fail
  expect(panel.$('ut-copy-ai').textContent).toBe('Copied ✓');
  writeText.mockRejectedValueOnce(new Error('denied'));
  panel.$('ut-copy').click(); await tick();
  expect(panel.$('ut-status').textContent).toBe('Clipboard access failed. Keep the panel open and try again.');
  callbacks.onState('paused', 'Signed out. Sign in on the site, then press Resume.');
  expect(panel.$('ut-status').textContent).toBe('Signed out. Sign in on the site, then press Resume.');
  expect(panel.$('ut-resume').hidden).toBe(false);
  expect(panel.$('ut-resume').textContent).toBe('Resume (1 left)');
});

it('restores a run after the panel was closed, resumes the rest and clears on request', async () => {
  const stored: StoredRun = { siteRoot: 'https://erp.example/ERP/', startedAt: '2026-11-30T10:00:00.000Z', state: 'running', total: 3, trace: { ok: false, error: 'trace returned HTTP 401' },
    results: [result('SO301000', 'PASS'), result('SO302000', 'WARN', 'Odd value')], remaining: [{ screenId: 'ABCD0001', title: 'Fictional Order Review', workspaces: ['Sales Orders'] }] };
  const panel = mount({ stored }); await tick();
  expect(panel.$('ut-run').hidden).toBe(false);
  expect(panel.$('ut-status').textContent).toBe('The panel was closed during the run.');
  expect(panel.$('ut-count').textContent).toBe('erp.example · 2 / 3');
  expect(panel.$('ut-trace').textContent).toBe('Trace check unavailable (trace returned HTTP 401): only redirects and HTTP errors are checked.');
  expect(panel.$('ut-resume').textContent).toBe('Resume (1 left)');
  panel.$('ut-resume').click(); await tick();
  expect(panel.request).toHaveBeenCalledWith({ permissions: ['webRequest'], origins: ['https://erp.example/*'] });
  const [root, screens, tested] = panel.runners[0].start.mock.calls[0];
  expect(root).toBe('https://erp.example/ERP/');
  expect(screens.map((screen: SelectedScreen) => screen.screenId)).toEqual(['ABCD0001']);
  // Screens tested before the pause are named, so their late trace entries are not blamed on a resumed screen.
  expect(tested).toEqual(['SO301000', 'SO302000']);
  panel.runners[0].remaining = [];
  panel.runners[0].callbacks.onResult(result('ABCD0001', 'PASS'));
  panel.runners[0].callbacks.onState('done', 'Complete.');
  expect(panel.$('ut-count').textContent).toBe('erp.example · 3 / 3');
  expect(panel.$('ut-resume').hidden).toBe(true);
  expect(panel.$<HTMLButtonElement>('ut-export').disabled).toBe(false);
  panel.$('ut-clear').click(); await tick();
  expect(panel.sessionArea.remove).toHaveBeenCalledWith(RUN_KEY);
  expect(panel.$('ut-run').hidden).toBe(true);
});

it('reads the new site when the page moves to another site, but never during a run', async () => {
  const panel = mount(); await panel.show();
  panel.tickBox('Sales Orders'); panel.$('ut-start').click(); await tick();
  panel.services.page = { ...panel.services.page!, url: 'https://other.example/Main?ScreenId=SO301000' };
  panel.feature.onPageContext(panel.services.page); panel.feature.onTabChanged(); await tick();
  expect(panel.injections).toHaveLength(1);
  expect(panel.$('ut-site').textContent).toContain('erp.example');
  panel.runners[0].callbacks.onState('done', 'Complete.');
  panel.feature.onPageContext(panel.services.page); await tick();
  expect(panel.injections).toHaveLength(2);
  expect(panel.$('ut-site').textContent).toContain('other.example');
  // A page with no site address leaves the list as it is and does not throw.
  panel.services.page = { ...panel.services.page!, url: 'about:blank' };
  expect(() => panel.feature.onPageContext(panel.services.page!)).not.toThrow();
  expect(panel.$('ut-site').textContent).toContain('other.example');
});

it('says so when session storage is missing and exports a CSV through a download link', async () => {
  const panel = mount({ session: false }); await panel.show();
  expect(panel.$('ut-status').textContent).toBe('Results are kept only while this panel is open.');
  panel.tickBox('Sales Orders'); panel.$('ut-start').click(); await tick();
  panel.runners[0].callbacks.onResult(result('SO301000', 'PASS'));
  const blobs: Blob[] = [], clicked: string[] = [];
  // jsdom has neither object URLs nor Blob.text().
  const urls = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
  urls.createObjectURL = (blob: Blob) => { blobs.push(blob); return 'blob:fixture'; }; urls.revokeObjectURL = () => undefined;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(`${this.download} ${this.href}`); });
  try {
    panel.$('ut-export').click();
    expect(clicked).toEqual(['acumatica-upgrade-test.csv blob:fixture']);
    const text = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(blobs[0]); });
    expect(text).toContain('"SO301000","Title SO301000","Sales Orders","PASS","",""');
    // The download link does not stay in the panel.
    expect(panel.container.querySelector('a[download]')).toBeNull();
  } finally { click.mockRestore(); delete urls.createObjectURL; delete urls.revokeObjectURL; }
});

it('selects by Screen ID prefix across the whole site map, alone or with ticked workspaces', async () => {
  const panel = mount(); await panel.show();
  const type = (text: string) => { panel.$<HTMLInputElement>('ut-prefix').value = text; panel.$('ut-prefix').dispatchEvent(new Event('input')); };
  type('ab');
  expect(panel.$('ut-prefix-note').textContent).toBe('AB 3');
  expect(panel.$('ut-summary').textContent).toBe('prefix AB · 3 screens · at least 1 min');
  expect(panel.$<HTMLButtonElement>('ut-start').disabled).toBe(false);
  type('zz, gl*');
  expect(panel.$('ut-prefix-note').textContent).toBe('ZZ 0 · Ignored: gl* (use letters and digits only)');
  expect(panel.$<HTMLButtonElement>('ut-start').disabled).toBe(true);
  panel.tickBox('Field Services'); type('so, gl');
  expect(panel.$('ut-prefix-note').textContent).toBe('SO 2 · GL 1');
  expect(panel.$('ut-summary').textContent).toBe('1 workspace · prefixes SO, GL · 5 screens · at least 1 min');
  panel.$('ut-start').click(); await tick();
  const [, screens] = panel.runners[0].start.mock.calls[0];
  expect(screens.map((screen: SelectedScreen) => screen.screenId)).toEqual(['SO301000', 'SO302000', 'FS3001PL', 'ABCDEFGH', 'GL401000']);
  expect(panel.$<HTMLInputElement>('ut-prefix').disabled).toBe(true);
  panel.runners[0].callbacks.onState('done', 'Complete.');
  panel.$('ut-none').click();
  expect(panel.$<HTMLInputElement>('ut-prefix').value).toBe('');
  expect(panel.$<HTMLButtonElement>('ut-start').disabled).toBe(true);
});

it('names the saved environment in Copy for AI and keeps it across a closed panel', async () => {
  const profiles = [{ id: 'uat', name: 'Northwind UAT', baseUrl: 'https://erp.example/ERP', tenant: 'Live', kind: 'TEST', color: '#0a6' }];
  const panel = mount({ profiles }); await panel.show();
  panel.tickBox('Field Services'); panel.$('ut-start').click(); await tick();
  panel.runners[0].remaining = [];
  panel.runners[0].callbacks.onResult(result('FS3001PL', 'FAIL', 'Boom', 'stack'));
  expect((panel.sessionData[RUN_KEY] as StoredRun).environment).toBe('Northwind UAT');
  const writeText = vi.fn(async () => undefined); vi.stubGlobal('navigator', { clipboard: { writeText } });
  panel.$('ut-copy-ai').click(); await tick();
  expect((writeText.mock.calls[0] as unknown as [string])[0]).toContain('Acumatica ERP site (Northwind UAT) after an upgrade');
  const stored = structuredClone(panel.sessionData[RUN_KEY]) as StoredRun;
  const reopened = mount({ stored }); await tick();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  reopened.$('ut-copy-ai').click(); await tick();
  expect((writeText.mock.calls.at(-1) as unknown as [string])[0]).toContain('(Northwind UAT)');
});

it('offers All generic inquiries with a count when the site map has any, and runs exactly those', async () => {
  const panel = mount(); await panel.show();
  expect(panel.$('ut-inquiries-row').hidden).toBe(false);
  expect(panel.$('ut-inquiries-row').textContent).toBe('All generic inquiries2');
  const box = panel.$<HTMLInputElement>('ut-inquiries');
  box.checked = true; box.dispatchEvent(new Event('change'));
  expect(panel.$('ut-summary').textContent).toBe('generic inquiries · 2 screens · at least 1 min');
  // Select all leaves it as it is; it is a pick of its own.
  panel.$('ut-all').click();
  expect(box.checked).toBe(true);
  expect(panel.$('ut-summary').textContent).toBe('3 workspaces · generic inquiries · 6 screens · at least 1 min');
  panel.$('ut-none').click();
  expect(box.checked).toBe(false);
  box.checked = true; box.dispatchEvent(new Event('change'));
  panel.$('ut-start').click(); await tick();
  const [, screens] = panel.runners[0].start.mock.calls[0];
  expect(screens.map((screen: SelectedScreen) => `${screen.screenId} ${screen.workspaces.join('+')}`)).toEqual(['ABCD0001 Sales Orders', 'AB0001DB Not in a workspace']);
  expect(box.disabled).toBe(true);
  // A site map without inquiries does not show the row at all.
  const none = mount({ siteMap: { workspaces: [{ workspaceID: 'w', title: 'W', subcategories: [{ screens: [{ screenID: 'SO301000', title: 'Sales Orders', url: '~/Main?ScreenId=SO301000' }] }] }] } });
  await none.show();
  expect(none.$('ut-inquiries-row').hidden).toBe(true);
});

it('offers All reports, tags modified reports in the results and filters to them', async () => {
  const siteMap = { workspaces: [{ workspaceID: 'w', title: 'Receivables', subcategories: [{ screens: [
    { screenID: 'AR641000', title: 'Invoice/Memo', url: '/ERP/Scripts/Screens/ReportScreen.html?id=AR641000.rpx' },
    { screenID: 'AR301000', title: 'Invoices', url: '~/Main?ScreenId=AR301000' }] }] }],
    unassignedScreens: [{ screens: [{ screenID: 'GL632000', title: 'Trial Balance', url: '/ERP/Scripts/Screens/ReportScreen.html?id=GL632000.rpx' }] }] };
  const panel = mount({ siteMap }); await panel.show();
  expect(panel.$('ut-inquiries-row').hidden).toBe(true);
  expect(panel.$('ut-reports-row').hidden).toBe(false);
  expect(panel.$('ut-reports-row').textContent).toBe('All reports2');
  const box = panel.$<HTMLInputElement>('ut-reports');
  box.checked = true; box.dispatchEvent(new Event('change'));
  expect(panel.$('ut-summary').textContent).toBe('reports · 2 screens · at least 1 min');
  panel.$('ut-start').click(); await tick();
  const [, screens] = panel.runners[0].start.mock.calls[0];
  expect(screens.map((screen: SelectedScreen) => screen.screenId)).toEqual(['AR641000', 'GL632000']);
  const modifiedFilter = () => panel.container.querySelector<HTMLButtonElement>('#ut-filters [data-filter="MODIFIED"]')!;
  expect(modifiedFilter().hidden).toBe(true); // nothing found yet
  const { callbacks } = panel.runners[0];
  callbacks.onResult({ ...result('AR641000', 'PASS'), report: { versions: 28, active: { version: 28, created: '2026-10-15', description: '<b>Logo</b> moved' } } });
  callbacks.onResult({ ...result('GL632000', 'PASS'), report: { versions: 0, active: null } });
  callbacks.onResult(result('AR301000', 'PASS'));
  callbacks.onState('done', 'Complete.');
  expect(modifiedFilter().hidden).toBe(false);
  expect(modifiedFilter().textContent).toBe('Modified reports 1');
  const tags = [...panel.container.querySelectorAll<HTMLElement>('.ut-result')].map(row => `${row.dataset.id}:${row.querySelector('.ut-modified')?.textContent ?? ''}`);
  expect(tags).toEqual(['AR641000:Modified · v28', 'GL632000:', 'AR301000:']);
  // The opened row says which version is in use, as text.
  expect(panel.container.querySelector('.ut-result[data-id="AR641000"] pre')!.textContent).toBe('Sales Orders\n\nModified report · version 28 active · created 2026-10-15 · <b>Logo</b> moved\n\nNo further details.');
  expect(panel.container.querySelector('.ut-result[data-id="GL632000"] pre')!.textContent).toContain('Standard report · no saved versions');
  expect(panel.container.querySelector('#ut-results b')).toBeNull();
  modifiedFilter().click();
  expect([...panel.container.querySelectorAll<HTMLElement>('.ut-result')].map(row => row.dataset.id)).toEqual(['AR641000']);
  // Clearing the results returns the filter to All and hides it again.
  panel.$('ut-clear').click(); await tick();
  expect(modifiedFilter().hidden).toBe(true);
  expect(panel.container.querySelector('#ut-filters [data-filter="ALL"]')!.getAttribute('aria-pressed')).toBe('true');
});

it('loads Screen IDs handed off from Customizations immediately, queues them before site map load, and refuses during a run', async () => {
  // Already loaded: clears ticked workspaces and filters to the handed-off Screen IDs.
  const panel = mount(); await panel.show();
  panel.tickBox('Field Services');
  panel.feature.loadScreenSelection!(['SO301000', 'SO302000'], 'Fictional.zip');
  expect(panel.$<HTMLInputElement>('ut-prefix').value).toBe('SO301000, SO302000');
  expect(panel.$('ut-summary').textContent).toBe('prefixes SO301000, SO302000 · 2 screens · at least 1 min');
  expect(panel.$('ut-status').textContent).toBe('Loaded 2 Screen IDs from Fictional.zip.');
  // Refused while a run is active.
  panel.$('ut-start').click(); await tick();
  panel.feature.loadScreenSelection!(['GL401000'], 'Other.zip');
  expect(panel.$('ut-status').textContent).toBe('Stop the current run before loading screens from Customizations.');
  expect(panel.$<HTMLInputElement>('ut-prefix').value).toBe('SO301000, SO302000');

  // Queued before the tab is shown: preserved across loadMap() instead of being cleared.
  const queued = mount();
  queued.feature.loadScreenSelection!(['SO301000'], 'Fictional.zip');
  expect(queued.$('ut-status').textContent).toBe('Queued 1 Screen ID from Fictional.zip. Open an Acumatica page to match them against the site map.');
  await queued.show();
  expect(queued.$<HTMLInputElement>('ut-prefix').value).toBe('SO301000');
  expect(queued.$('ut-summary').textContent).toBe('prefix SO301000 · 1 screen · at least 1 min');
  expect(queued.$('ut-status').textContent).toBe('Loaded 1 Screen ID from Fictional.zip.');

  // Full eight-character Screen ID not listed in the visible site map (e.g. BC201010): enables Start and runs directly.
  const direct = mount(); await direct.show();
  direct.feature.loadScreenSelection!(['BC201010'], 'Commerce.zip');
  expect(direct.$('ut-prefix-note').textContent).toBe('BC201010 direct (not in site map)');
  expect(direct.$('ut-summary').textContent).toBe('prefix BC201010 · 1 screen · at least 1 min');
  expect(direct.$<HTMLButtonElement>('ut-start').disabled).toBe(false);
  direct.$('ut-start').click(); await tick();
  const [, directScreens] = direct.runners[0].start.mock.calls[0];
  expect(directScreens).toEqual([{ screenId: 'BC201010', title: '', workspaces: ['Not in site map'] }]);
});

it('compares results against a baseline CSV, filters to regressions, and clears the baseline', async () => {
  const panel = mount(); await panel.show();
  panel.tickBox('Sales Orders'); panel.$('ut-start').click(); await tick();
  const { callbacks } = panel.runners[0];
  callbacks.onResult(result('SO301000', 'FAIL', 'SqlException', 'stack'));
  callbacks.onResult(result('SO302000', 'PASS'));
  callbacks.onState('done', 'Complete.');

  const input = panel.$<HTMLInputElement>('ut-compare-file');
  const chooseCsv = async (name: string, text: string) => {
    Object.defineProperty(input, 'files', { value: [{ name, text: async () => text }], configurable: true });
    input.dispatchEvent(new Event('change'));
    await tick();
  };

  // Non-Upgrade-Test CSV is refused cleanly.
  await chooseCsv('wrong.csv', 'Foo,Bar\n1,2');
  expect(panel.$('ut-status').textContent).toBe('That file is not an Upgrade Test CSV.');
  expect(panel.$('ut-baseline').hidden).toBe(true);

  // Valid baseline CSV: SO301000 regressed (PASS -> FAIL), SO302000 fixed (FAIL -> PASS).
  await chooseCsv('baseline.csv', '"Screen ID","Title","Workspaces","Result","Message","Details"\r\n"SO301000","Sales Orders","Sales","PASS","",""\r\n"SO302000","Shipments","Sales","FAIL","Old",""');
  expect(panel.$('ut-baseline').hidden).toBe(false);
  expect(panel.$('ut-baseline').textContent).toBe('Compared with baseline.csv: 1 regression · 1 fixed');
  const regFilter = panel.container.querySelector<HTMLButtonElement>('#ut-filters [data-filter="REGRESSION"]')!;
  expect(regFilter.hidden).toBe(false);
  expect(regFilter.textContent).toBe('Regressions 1');
  expect(panel.container.querySelector('.ut-result[data-id="SO301000"] .ut-diff')!.textContent).toBe('Regression (was PASS)');
  expect(panel.container.querySelector('.ut-result[data-id="SO302000"] .ut-diff')!.textContent).toBe('Fixed (was FAIL)');

  regFilter.click();
  expect([...panel.container.querySelectorAll<HTMLElement>('.ut-result')].map(r => r.dataset.id)).toEqual(['SO301000']);

  panel.$('ut-compare-clear').click();
  expect(panel.$('ut-baseline').hidden).toBe(true);
  expect(regFilter.hidden).toBe(true);
  expect([...panel.container.querySelectorAll<HTMLElement>('.ut-result')].map(r => r.dataset.id)).toEqual(['SO301000', 'SO302000']);
});

it('offers Re-test issues after a finished run and re-runs only FAIL and WARN screens', async () => {
  const panel = mount(); await panel.show();
  panel.tickBox('Sales Orders');
  panel.$('ut-start').click(); await tick();
  const retest = panel.$<HTMLButtonElement>('ut-retest');
  expect(retest.hidden).toBe(true);

  panel.runners[0].remaining = [];
  panel.runners[0].callbacks.onResult(result('SO301000', 'PASS'));
  panel.runners[0].callbacks.onResult(result('SO302000', 'FAIL', 'Broken'));
  panel.runners[0].callbacks.onResult(result('SO303000', 'WARN', 'Unknown ex'));
  panel.runners[0].callbacks.onState('done', 'Complete.');

  expect(retest.hidden).toBe(false);
  expect(retest.textContent).toBe('Re-test 2 issues');

  retest.click(); await tick();
  expect(panel.runners).toHaveLength(2);
  const [, retryScreens] = panel.runners[1].start.mock.calls[0];
  expect(retryScreens.map((s: SelectedScreen) => s.screenId)).toEqual(['SO302000', 'SO303000']);
});
