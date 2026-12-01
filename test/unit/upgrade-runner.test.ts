// The Acumatica Screen Tester's simulation gate (tests/background.sim.js, 22 scripted screens),
// run against the ported runner with a simulated browser API, simulated Acumatica tabs and a fake
// apiweb/telemetry backend. Fake timers let it use the real timing constants.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpgradeTestRunner, type RunState, type RunnerApi, type TraceStatus } from '../../apps/toolkit/src/features/upgrade/runner';
import type { SelectedScreen, TestResult } from '../../packages/core/src/upgrade-test';

const TAB = 42, ORIGIN = 'https://erp.example', SITE = `${ORIGIN}/Site`;
type Listener = (...args: any[]) => void;
interface Request { path: string; status?: number; delay?: number; duration?: number; incidents?: (id: string) => unknown[] }
interface Behavior { requests?: Request[]; errorRedirect?: boolean; hang?: boolean; noTrace?: boolean; noWindowTop?: boolean; landing?: string; reportForm?: boolean }

function simulate(behaviors: Record<string, Behavior>) {
  const listeners: Record<string, Listener[]> = { beforeRequest: [], beforeRedirect: [], completed: [], errorOccurred: [], updated: [], removed: [] };
  const filters: unknown[] = [], fetchLog: { url: string; frameUrl: string; init: any }[] = [];
  const server = { windows: {} as Record<string, unknown[]>, traceStatus: 200, clock: Date.parse('2026-09-18T13:00:00Z') };
  const state = { tab: null as { id: number; url: string } | null, frames: [] as { frameId: number; url: string }[], removed: false, navigations: [] as string[] };
  let nextRequest = 1, currentFrame: { frameId: number; url: string } | undefined;
  const fire = (name: string, ...args: unknown[]) => { for (const listener of [...listeners[name]]) listener(...args); };
  const event = (name: string) => ({
    addListener: (listener: Listener, filter?: unknown) => { listeners[name].push(listener); if (filter) filters.push(filter); },
    removeListener: (listener: Listener) => { listeners[name] = listeners[name].filter(item => item !== listener); }
  });
  const incident = (screenId: string, messages: unknown[], extra: { command?: string; issues?: number } = {}) => {
    server.clock += 1000;
    return { screenId, requestType: 'Screen', command: extra.command || '', issues: extra.issues || 0, duration: 120, startTime: new Date(server.clock).toISOString(), messages, sqlSamples: [{ sqlText: 'SELECT 1', stackTrace: 'x' }] };
  };
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    const frameUrl = currentFrame!.url;
    fetchLog.push({ url, frameUrl, init });
    const windowId = (frameUrl.match(/\(W\((\d+)\)\)/) || [null, '0'])[1]!;
    const response = (status: number, type: string, body: string) => ({ ok: status >= 200 && status < 300, status, redirected: false, headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? type : null) }, json: async () => JSON.parse(body) });
    if (server.traceStatus !== 200) return response(server.traceStatus, 'text/html', '');
    return response(200, 'application/json; charset=utf-8', JSON.stringify({ features: {}, userName: 'admin', version: '26.100.0175', incidents: server.windows[windowId] || [] }));
  });
  function navigate(url: string) {
    state.navigations.push(url);
    const screenId = new URL(url).searchParams.get('ScreenId')!, behavior = behaviors[screenId] || behaviors.GOOD0001, windowId = '7', requestId = nextRequest++;
    server.traceStatus = behavior.noTrace ? 401 : 200;
    fire('beforeRequest', { requestId, tabId: TAB, type: 'main_frame', url });
    if (behavior.errorRedirect) {
      const errorUrl = `${SITE}/Frames/Error.aspx?exceptionID=123&message=Boom%20happened`;
      fire('beforeRedirect', { requestId, tabId: TAB, url, redirectUrl: errorUrl });
      state.tab!.url = errorUrl;
    }
    setTimeout(() => {
      fire('completed', { requestId, tabId: TAB, type: 'main_frame', url, statusCode: 200 });
      if (behavior.hang) { state.frames = [{ frameId: 0, url: state.tab!.url }]; return; }
      if (behavior.landing !== undefined) state.tab!.url = behavior.landing;
      else if (!behavior.errorRedirect) state.tab!.url = behavior.noWindowTop ? url : url.replace('/Site/', `/Site/(W(${windowId}))/`);
      state.frames = [{ frameId: 0, url: state.tab!.url }, { frameId: 3, url: behavior.reportForm ? `${SITE}/(W(${windowId}))/Scripts/Screens/ReportScreen.html?id=${screenId}.rpx` : `${SITE}/(W(${windowId}))/Pages/XX/${screenId}.aspx` }, { frameId: 5, url: 'https://widgets.example.com/embed' }];
      fire('updated', TAB, { status: 'complete' }, state.tab);
      for (const request of behavior.requests || []) {
        setTimeout(() => {
          const id = nextRequest++, requestUrl = `${SITE}/(W(${windowId}))/${request.path}`;
          fire('beforeRequest', { requestId: id, tabId: TAB, type: 'xmlhttprequest', url: requestUrl });
          setTimeout(() => {
            if (request.incidents) (server.windows[windowId] ||= []).push(...request.incidents(screenId));
            fire('completed', { requestId: id, tabId: TAB, type: 'xmlhttprequest', url: requestUrl, statusCode: request.status || 200 });
          }, request.duration || 300);
        }, request.delay || 100);
      }
    }, 200);
  }
  const api = {
    webRequest: { onBeforeRequest: event('beforeRequest'), onBeforeRedirect: event('beforeRedirect'), onCompleted: event('completed'), onErrorOccurred: event('errorOccurred') },
    tabs: {
      onUpdated: event('updated'), onRemoved: event('removed'),
      create: async (options: { url: string }) => { state.tab = { id: TAB, url: options.url }; return state.tab; },
      update: async (tabId: number, { url }: { url: string }) => { expect(tabId).toBe(TAB); state.tab!.url = url; navigate(url); },
      get: async () => ({ ...state.tab }),
      remove: async () => { state.removed = true; }
    },
    scripting: {
      executeScript: async ({ target, func, args = [], world }: any) => {
        expect(target.tabId).toBe(TAB);
        if (target.allFrames) return state.frames.map(frame => ({ frameId: frame.frameId, result: frame.url }));
        expect(world).toBe('MAIN'); // telemetry must be fetched in the page world
        const results = [];
        for (const frameId of target.frameIds) {
          currentFrame = state.frames.find(frame => frame.frameId === frameId);
          results.push({ frameId, result: await func(...args) });
        }
        return results;
      }
    }
  } as unknown as RunnerApi;
  return { api, state, server, fetchLog, filters, listeners, incident, fire };
}

const SQL = {
  eventType: 'Exception', exceptionType: 'Microsoft.Data.SqlClient.SqlException', message: 'Operand data type nvarchar is invalid for divide operator.',
  stackTrace: 'at PX.Data.PXFirstChanceExceptionLogger.ProfilerFirstChanceException(Object o, FirstChanceExceptionEventArgs args)\n at Microsoft.Data.SqlClient.SqlConnection.OnError(SqlException exception)'
};
const INFO = { eventType: 'Information', message: 'Loaded' };
const screens = (ids: string[]): SelectedScreen[] => ids.map(id => ({ screenId: id, title: `Title ${id}`, workspaces: ['Fixture'] }));

function harness(behaviors: Record<string, Behavior>) {
  const sim = simulate(behaviors), results: TestResult[] = [], traces: TraceStatus[] = [], states: [RunState, string][] = [];
  let lastTrace: TraceStatus = { ok: false, error: 'not read' };
  // traces[n] is the trace status reported with result n.
  const runner = new UpgradeTestRunner(sim.api, { onResult: result => { results.push(result); traces.push(lastTrace); }, onTrace: status => { lastTrace = status; }, onState: (state, message) => states.push([state, message]) });
  async function until(done: () => boolean) {
    for (let step = 0; !done(); step++) {
      if (step > 20000) throw new Error('the run did not finish');
      await vi.advanceTimersByTimeAsync(50);
    }
  }
  return { ...sim, runner, results, traces, states, until };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Upgrade Test runner against the Screen Tester simulation', () => {
  it('gives the tester’s verdict for each of its 22 scripted screens', async () => {
    let incident!: ReturnType<typeof simulate>['incident'];
    const behaviors: Record<string, Behavior> = {
      GOOD0001: { requests: [{ path: 'ui/screen/GOOD0001', incidents: id => [incident(id, [INFO])] }] },
      SQL00001: { requests: [{ path: 'ui/screen/SQL00001', incidents: id => [incident(id, [SQL, SQL])] }] },
      HTTP5001: { requests: [{ path: 'ui/screen/HTTP5001', status: 500, incidents: id => [incident(id, [])] }, { path: 'apiweb/wikitooltip/GetSetting', status: 503 }] },
      BENIGN01: { requests: [{ path: 'ui/screen/BENIGN01', incidents: id => [incident(id, [
        { eventType: 'Exception', exceptionType: 'PX.Data.PXRedirectRequiredException', message: 'redirect' },
        { eventType: 'Exception', exceptionType: 'System.Threading.ThreadAbortException', message: 'abort' }])] }] },
      WARN0001: { requests: [{ path: 'ui/screen/WARN0001', incidents: id => [incident(id, [{ eventType: 'Exception', exceptionType: 'PX.Data.PXSetPropertyException', message: 'Value is out of range' }])] }] },
      ISSUES01: { requests: [{ path: 'ui/screen/ISSUES01', incidents: id => [incident(id, [{ eventType: 'Exception', exceptionType: 'PX.Data.PXException', message: 'Setup not entered' }], { issues: 1 })] }] },
      ERRREDIR: { errorRedirect: true },
      HANG0001: { hang: true },
      NOTRACE1: { noTrace: true, requests: [{ path: 'ui/screen/NOTRACE1', incidents: id => [incident(id, [SQL])] }] },
      GI000123: { requests: [{ path: 'ui/screen/GI000000', incidents: () => [incident('GI000000', [SQL])] }] },
      // The data request starts after the document completes and ends well after the minimum settle.
      SLOWDATA: { requests: [{ path: 'ui/screen/SLOWDATA', delay: 1500, duration: 6000, incidents: id => [incident(id, [SQL])] }] },
      // A screen request slower than LONG_REQUEST_MS must still be waited for.
      LATE0001: { requests: [{ path: 'ui/screen/LATE0001', duration: 25000, incidents: id => [incident(id, [SQL])] }] },
      // An unrelated long-poll must not hold the screen.
      POLL0001: { requests: [{ path: 'ui/screen/POLL0001', incidents: id => [incident(id, [INFO])] }, { path: 'signalr/poll', duration: 25000 }] },
      // A slow non-screen request is a known limit; its late exception must not be blamed on the next screen.
      LATE0002: { requests: [{ path: 'apiweb/slowthing', duration: 25000, incidents: id => [incident(id, [SQL])] }] },
      // A screen request slower than NAV_TIMEOUT_MS: WARN, and the late exception is not re-attributed.
      VERYSLOW: { requests: [{ path: 'ui/screen/VERYSLOW', duration: 50000, incidents: id => [incident(id, [SQL])] }] },
      // Top frame without a window segment, screen frame with one: only the windowed frame is read.
      NOWTOP01: { noWindowTop: true, requests: [{ path: 'ui/screen/NOWTOP01', incidents: id => [incident(id, [INFO])] }] }
    };
    const run = harness(behaviors);
    incident = run.incident;
    const ids = ['GOOD0001', 'SQL00001', 'GOOD0001', 'HTTP5001', 'BENIGN01', 'WARN0001', 'ISSUES01', 'ERRREDIR', 'HANG0001', 'NOTRACE1', 'GI000123', 'SLOWDATA', 'NOWTOP01',
      'SQL00001', 'LATE0001', 'GOOD0001', 'POLL0001', 'LATE0002', 'GOOD0001', 'VERYSLOW', 'GOOD0001', 'GOOD0001'];
    // The page address carries the operator's own (W(n)); the test tab must not reuse it.
    await run.runner.start(`${SITE}/(W(63))/Main?ScreenId=SO301000`, screens(ids));
    await run.until(() => run.runner.state === 'done');
    const { results, traces } = run;
    const check = (index: number, id: string, status: string, note?: RegExp) => {
      expect(results[index].id).toBe(id);
      expect(`${id}: ${results[index].status}`).toBe(`${id}: ${status}`);
      if (note) expect(results[index].note).toMatch(note);
    };
    check(0, 'GOOD0001', 'PASS');
    check(1, 'SQL00001', 'FAIL', /^Microsoft\.Data\.SqlClient\.SqlException: Operand data type nvarchar is invalid for divide operator\. \(x2\)$/);
    check(2, 'GOOD0001', 'PASS'); // the earlier SQL incident is not re-attributed
    check(3, 'HTTP5001', 'FAIL', /^HTTP 500 on ui\/screen\/HTTP5001$/); // the 503 on the tooltip is only a warning
    expect(results[3].details).toMatch(/\[WARN\] HTTP 503 on apiweb\/wikitooltip\/GetSetting/);
    check(4, 'BENIGN01', 'PASS');
    check(5, 'WARN0001', 'WARN', /PXSetPropertyException: Value is out of range/);
    check(6, 'ISSUES01', 'FAIL', /PX\.Data\.PXException: Setup not entered/);
    check(7, 'ERRREDIR', 'FAIL', /^Boom happened$/);
    check(8, 'HANG0001', 'WARN', /did not finish loading within 45s/);
    check(9, 'NOTRACE1', 'PASS');
    expect(results[9].details).toMatch(/Trace not checked: trace returned HTTP 401/);
    expect(traces[9]).toEqual({ ok: false, error: 'trace returned HTTP 401' });
    check(10, 'GI000123', 'FAIL', /^Microsoft\.Data\.SqlClient\.SqlException: Operand data type nvarchar is invalid for divide operator\. \[GI000000\]$/);
    expect(traces[10]).toEqual({ ok: true });
    // NOTRACE1's SQL incident was never read; it names an already-tested screen, so it is not blamed on GI000123.
    expect(results[10].details).not.toMatch(/NOTRACE1/);
    check(11, 'SLOWDATA', 'FAIL', /SqlException/);
    check(12, 'NOWTOP01', 'PASS');
    check(13, 'SQL00001', 'FAIL', /SqlException/);
    check(14, 'LATE0001', 'FAIL', /SqlException/); // the slow screen request is waited for
    check(15, 'GOOD0001', 'PASS');
    check(16, 'POLL0001', 'PASS'); // long-poll ignored, no timeout
    check(17, 'LATE0002', 'PASS'); // slow non-screen request: known limit
    check(18, 'GOOD0001', 'PASS'); // ...its late exception is not blamed here
    check(19, 'VERYSLOW', 'WARN', /did not finish loading within 45s/);
    check(20, 'GOOD0001', 'PASS'); // ...its late exception is not blamed here
    check(21, 'GOOD0001', 'PASS');
    expect(results).toHaveLength(22);
    expect(results[1].details).toMatch(/\[FAIL\] Microsoft\.Data\.SqlClient\.SqlException/);
    expect(results[1].details).toMatch(/ProfilerFirstChanceException/);
    expect(results[0]).toMatchObject({ title: 'Title GOOD0001', workspaces: ['Fixture'] });
    // Telemetry: the right URL and headers, never from the cross-origin frame, and from a windowed frame when one exists.
    for (const read of run.fetchLog) {
      expect(read.url).toBe(`${SITE}/apiweb/telemetry`);
      expect(read.init.headers['X-Requested-With']).toBe('Fetch');
      expect(read.init.credentials).toBe('same-origin');
      if (!read.frameUrl.includes('HANG0001')) expect(read.frameUrl).toMatch(/\(W\(7\)\)/);
    }
    expect(run.fetchLog.every(read => !read.frameUrl.startsWith('https://widgets'))).toBe(true);
    // Every screen is opened from the site root without the operator's window segment.
    expect(run.state.navigations[0]).toBe(`${SITE}/Main?ScreenId=GOOD0001`);
    expect(run.state.navigations.every(url => !url.includes('(W('))).toBe(true);
    // Listeners watch only the test tab on the site's origin, and are removed with the tab at the end.
    expect(run.filters).toEqual(Array(4).fill({ urls: [`${ORIGIN}/*`], tabId: TAB }));
    expect(Object.values(run.listeners).every(list => list.length === 0)).toBe(true);
    expect(run.state.removed).toBe(true);
    expect(run.states.at(-1)).toEqual(['done', 'Complete.']);
  });

  it('reports a screen that lands on 00000000 as NOT AVAILABLE and keeps a real failure as FAIL', async () => {
    let incident!: ReturnType<typeof simulate>['incident'];
    const home = `${SITE}/(W(7))/Main?ScreenId=00000000`;
    const run = harness({
      GOOD0001: { requests: [{ path: 'ui/screen/GOOD0001', incidents: id => [incident(id, [INFO])] }] },
      AM201500: { landing: home },
      AM0019DB: { landing: home, requests: [{ path: 'ui/screen/AM0019DB', incidents: id => [incident(id, [{ eventType: 'Exception', exceptionType: 'PX.Data.PXSetPropertyException', message: 'Odd value' }])] }] },
      AM0042DB: { landing: home, requests: [{ path: 'ui/screen/AM0042DB', incidents: id => [incident(id, [SQL])] }] }
    });
    incident = run.incident;
    await run.runner.start(`${SITE}/Main?ScreenId=SO301000`, screens(['AM201500', 'AM0019DB', 'AM0042DB', 'GOOD0001']));
    await run.until(() => run.runner.state === 'done');
    expect(run.results.map(result => result.status)).toEqual(['NOT AVAILABLE', 'NOT AVAILABLE', 'FAIL', 'PASS']);
    expect(run.results[0].note).toBe('Not available on this site');
    // A warning from that load is kept in the details only.
    expect(run.results[1].note).toBe('Not available on this site');
    expect(run.results[1].details).toMatch(/\[WARN\] PX\.Data\.PXSetPropertyException: Odd value/);
  });

  it('pauses on a sign-out without a result, and Stop keeps the unfinished screen for Resume', async () => {
    let incident!: ReturnType<typeof simulate>['incident'];
    const behaviors: Record<string, Behavior> = {
      GOOD0001: { requests: [{ path: 'ui/screen/GOOD0001', incidents: id => [incident(id, [INFO])] }] },
      SO301000: { landing: `${SITE}/Frames/Login.aspx?ReturnUrl=%2fSite%2fMain` }
    };
    const run = harness(behaviors);
    incident = run.incident;
    await run.runner.start(`${SITE}/Main`, screens(['GOOD0001', 'SO301000', 'AR301000']));
    await run.until(() => run.runner.state !== 'running');
    expect(run.states.at(-1)).toEqual(['paused', 'Signed out. Sign in on the site, then press Resume.']);
    expect(run.results.map(result => result.id)).toEqual(['GOOD0001']);
    expect(run.runner.remaining.map(screen => screen.screenId)).toEqual(['SO301000', 'AR301000']);
    expect(Object.values(run.listeners).every(list => list.length === 0)).toBe(true);
    // Signed in again: resume with the remaining screens, then stop while one is loading.
    delete behaviors.SO301000;
    behaviors.AR301000 = { hang: true };
    await run.runner.start(`${SITE}/Main`, run.runner.remaining, ['GOOD0001']);
    await run.until(() => run.results.length === 2);
    await vi.advanceTimersByTimeAsync(5000);
    run.runner.stop();
    expect(run.states.at(-1)).toEqual(['stopped', 'Stopped.']);
    expect(run.runner.remaining.map(screen => screen.screenId)).toEqual(['AR301000']);
    await vi.advanceTimersByTimeAsync(60000);
    expect(run.results).toHaveLength(2); // nothing is recorded after Stop
  });

  it('reads a report form’s versions from its own frame and leaves other screens without report data', async () => {
    let incident!: ReturnType<typeof simulate>['incident'];
    const field = (value: unknown) => ({ value });
    const setVersions = (records: unknown[] | null) => {
      document.body.innerHTML = '<qp-tool-bar></qp-tool-bar>';
      if (records) (document.querySelector('qp-tool-bar') as any).au = { controller: { viewModel: { screen: { ReportVersion: { records } } } } };
    };
    const good = (id: string) => [incident(id, [INFO])];
    const run = harness({
      GOOD0001: { requests: [{ path: 'ui/screen/GOOD0001', incidents: good }] },
      AR641000: { reportForm: true, requests: [{ path: 'ui/report/AR641000', incidents: good }] },
      GL632000: { reportForm: true, requests: [{ path: 'ui/report/GL632000', incidents: good }] },
      SO641010: { reportForm: true, requests: [{ path: 'ui/report/SO641010', incidents: id => [incident(id, [SQL])] }] }
    });
    incident = run.incident;
    // The simulated page is the test document, so swap its report form before each report is read.
    const forms: Record<string, unknown[] | null> = {
      GOOD0001: [{ Version: field(9), IsActive: field(true), DateCreated: field(new Date('2026-01-01T00:00:00Z')), Description: field('not a report frame') }],
      AR641000: [{ Version: field(27), IsActive: field(false), DateCreated: field(new Date('2026-09-01T00:00:00Z')), Description: field('') }, { Version: field(28), IsActive: field(true), DateCreated: field(new Date('2026-10-15T00:00:00Z')), Description: field('Logo moved') }],
      GL632000: [], SO641010: null
    };
    const update = run.api.tabs.update;
    (run.api.tabs as any).update = async (tabId: number, change: { url: string }) => { setVersions(forms[new URL(change.url).searchParams.get('ScreenId')!]); return update(tabId, change); };
    await run.runner.start(`${SITE}/Main`, screens(['GOOD0001', 'AR641000', 'GL632000', 'SO641010']));
    await run.until(() => run.runner.state === 'done');
    document.body.innerHTML = '';
    expect(run.results.map(result => result.status)).toEqual(['PASS', 'PASS', 'PASS', 'FAIL']);
    // Not a report frame: the version list in the page is not even looked at.
    expect(run.results[0]).not.toHaveProperty('report');
    expect(run.results[1].report).toEqual({ versions: 2, active: { version: 28, created: '2026-10-15', description: 'Logo moved' } });
    expect(run.results[2].report).toEqual({ versions: 0, active: null });
    // A report form whose list cannot be read carries no report data, never "not modified", and is still tested.
    expect(run.results[3]).not.toHaveProperty('report');
    expect(run.results[3].note).toMatch(/SqlException/);
  });

  it('stops cleanly, keeping every screen for Resume, when the test tab cannot be opened', async () => {
    for (const create of [async () => undefined, async () => ({}), async () => { throw new Error('No window'); }]) {
      const run = harness({});
      (run.api.tabs as any).create = create;
      await run.runner.start(`${SITE}/Main`, screens(['SO301000', 'AR301000']));
      expect(run.states.at(-1)![0]).toBe('stopped');
      expect(run.states.at(-1)![1]).toMatch(/^The test tab could not be opened/);
      expect(run.runner.remaining).toHaveLength(2);
      expect(Object.values(run.listeners).every(list => list.length === 0)).toBe(true);
    }
  });

  it('stops when the test tab is closed by hand and treats an unreadable address as signed out', async () => {
    let incident!: ReturnType<typeof simulate>['incident'];
    const run = harness({ GOOD0001: { requests: [{ path: 'ui/screen/GOOD0001', incidents: id => [incident(id, [INFO])] }] }, SO301000: { hang: true } });
    incident = run.incident;
    await run.runner.start(`${SITE}/Main`, screens(['GOOD0001', 'SO301000']));
    await run.until(() => run.results.length === 1);
    await vi.advanceTimersByTimeAsync(2000);
    run.fire('removed', TAB);
    expect(run.states.at(-1)).toEqual(['stopped', 'The test tab was closed.']);
    const sso = harness({ SO301000: { landing: '' } });
    await sso.runner.start(`${SITE}/Main`, screens(['SO301000']));
    await sso.until(() => sso.runner.state !== 'running');
    expect(sso.states.at(-1)![0]).toBe('paused');
  });
});
