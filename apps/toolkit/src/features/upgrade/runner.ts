import { buildTestScreenUrl, testSiteRoot } from '../../../../../packages/core/src/links';
import {
  TIMING, classifyLanding, evaluateScreen, isScreenRequest, messageFromErrorUrl, settleDecision, summarizeReport,
  type HttpError, type PendingRequest, type ReportInfo, type SelectedScreen, type TestResult, type Timing, type TraceRead
} from '../../../../../packages/core/src/upgrade-test';
import { fetchTelemetry, frameHref, readReportVersions } from './page-functions';

type Frames = { list: { frameId: number; result?: unknown }[]; error?: undefined } | { error: string; list?: undefined };

export type RunState = 'idle' | 'running' | 'paused' | 'stopped' | 'done';
export interface TraceStatus { ok: boolean; error?: string }
export interface RunnerCallbacks {
  onResult(result: TestResult): void;
  onTrace(status: TraceStatus): void;
  onState(state: RunState, message: string): void;
}
/** The browser APIs a run uses. Tests pass a simulation. */
export type RunnerApi = Pick<typeof chrome, 'tabs' | 'webRequest' | 'scripting'>;

interface CurrentScreen {
  item: SelectedScreen;
  completeAt: number;
  lastActivity: number;
  inflight: Map<string, PendingRequest>;
  httpErrors: HttpError[];
  redirectError: string | null;
  settling: boolean;
  done: boolean;
  navTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Opens each screen in one tab of its own and reports a verdict. Ported from the Acumatica Screen
 * Tester's background script. The screen under test is replaced on every navigation, and every
 * asynchronous step checks it is still current, so one screen's errors never reach the next.
 */
export class UpgradeTestRunner {
  state: RunState = 'idle';
  private queue: SelectedScreen[] = [];
  private pageUrl = '';
  private origin = '';
  private rootPath = '/';
  private tabId: number | null = null;
  private runId = 0;
  private current: CurrentScreen | null = null;
  private seen = new Set<string>();
  private tested = new Set<string>();
  private detach: (() => void) | null = null;

  constructor(private api: RunnerApi, private callbacks: RunnerCallbacks, private timing: Timing = TIMING) {}

  /** Screens with no result yet, including one that was being tested when the run stopped. */
  get remaining(): SelectedScreen[] { return [...this.queue]; }

  /** `alreadyTested` lists Screen IDs from an earlier part of the same run, so their late requests are not blamed on a resumed screen. */
  async start(pageUrl: string, screens: SelectedScreen[], alreadyTested: string[] = []): Promise<void> {
    this.end();
    const root = new URL(testSiteRoot(pageUrl));
    this.pageUrl = pageUrl; this.origin = root.origin; this.rootPath = root.pathname;
    this.queue = [...screens];
    this.seen = new Set(); this.tested = new Set(alreadyTested);
    const run = ++this.runId;
    this.setState('running', '');
    let tab: { id?: number } | undefined;
    try { tab = await this.api.tabs.create({ url: 'about:blank', active: false }); }
    catch (error) { if (run === this.runId) this.stop(`The test tab could not be opened: ${error instanceof Error ? error.message : String(error)}`); return; }
    if (run !== this.runId) { if (typeof tab?.id === 'number') void this.api.tabs.remove(tab.id).catch(() => undefined); return; }
    if (typeof tab?.id !== 'number') { this.stop('The test tab could not be opened.'); return; }
    this.tabId = tab.id;
    this.attach(tab.id);
    setTimeout(() => { if (run === this.runId) this.next(); }, this.timing.START_DELAY_MS);
  }

  stop(message = 'Stopped.'): void {
    if (this.state !== 'running') return;
    this.end();
    this.setState('stopped', message);
  }

  private setState(state: RunState, message: string) { this.state = state; this.callbacks.onState(state, message); }

  /** Invalidates every pending step, closes the test tab and removes the listeners. */
  private end() {
    this.runId++;
    if (this.current) { this.current.done = true; clearTimeout(this.current.navTimer); }
    this.current = null;
    this.detach?.(); this.detach = null;
    if (this.tabId !== null) { void this.api.tabs.remove(this.tabId).catch(() => undefined); this.tabId = null; }
  }

  // ---------- network monitoring ----------

  private isSiteUrl(url: string) { return url.startsWith(`${this.origin}/`); }
  /** Path below the site root, without the (W(n)) window segment or query string. */
  private sitePath(url: string) {
    const path = new URL(url).pathname.replace(/\/\(W\(\d+\)\)/gi, '');
    return path.startsWith(this.rootPath) ? path.slice(this.rootPath.length) : path;
  }

  private attach(tabId: number) {
    const { webRequest, tabs } = this.api;
    // Scoped to the test tab on the site's origin: nothing else is observed.
    const filter = { urls: [`${this.origin}/*`], tabId };
    const live = (details: { tabId: number }) => (details.tabId === tabId && this.current && !this.current.done ? this.current : null);
    const finished = (screen: CurrentScreen, requestId: string) => { screen.inflight.delete(requestId); screen.lastActivity = Date.now(); };
    const onBeforeRequest = (details: chrome.webRequest.OnBeforeRequestDetails) => {
      const screen = live(details);
      if (!screen || details.type === 'websocket') return undefined;
      // The screen's own requests are always waited for, however slow: a query that fails after 20 s is what this check is for.
      const own = this.isSiteUrl(details.url) && isScreenRequest(details.type, this.sitePath(details.url), screen.item.screenId);
      screen.inflight.set(String(details.requestId), { start: Date.now(), own });
      screen.lastActivity = Date.now();
      return undefined;
    };
    const onBeforeRedirect = (details: chrome.webRequest.OnBeforeRedirectDetails) => {
      const screen = live(details);
      const target = details.redirectUrl || '';
      if (screen && (target.includes('Error.aspx') || target.includes('exceptionID='))) screen.redirectError = messageFromErrorUrl(target);
    };
    const onCompleted = (details: chrome.webRequest.OnCompletedDetails) => {
      const screen = live(details);
      if (!screen) return;
      finished(screen, String(details.requestId));
      // Modern UI answers an unhandled server exception with HTTP 500 and shows it without leaving the page.
      if (details.statusCode >= 500 && this.isSiteUrl(details.url) && !/\/apiweb\/telemetry$/i.test(new URL(details.url).pathname)) {
        const path = this.sitePath(details.url);
        screen.httpErrors.push({ fail: isScreenRequest(details.type, path, screen.item.screenId), text: `HTTP ${details.statusCode} on ${path}` });
      }
    };
    const onErrorOccurred = (details: chrome.webRequest.OnErrorOccurredDetails) => {
      const screen = live(details);
      if (!screen) return;
      finished(screen, String(details.requestId));
      // A document that failed to load shows the browser's error page, not the screen.
      const isDocument = details.type === 'main_frame' || details.type === 'sub_frame';
      if (isDocument && details.error !== 'net::ERR_ABORTED' && this.isSiteUrl(details.url)) screen.httpErrors.push({ fail: true, text: `${details.error} loading ${this.sitePath(details.url)}` });
    };
    const onUpdated = (id: number, change: { status?: string }, tab?: { url?: string }) => {
      const screen = this.current;
      if (id !== tabId || !screen || screen.done || change.status !== 'complete') return;
      // The blank page the tab opened with can report complete after the first screen was requested.
      if (tab?.url === 'about:blank') return;
      screen.completeAt = Date.now();
      if (!screen.settling) { screen.settling = true; this.waitForSettle(screen); }
    };
    const onRemoved = (id: number) => { if (id === tabId && this.state === 'running') { this.tabId = null; this.stop('The test tab was closed.'); } };
    webRequest.onBeforeRequest.addListener(onBeforeRequest, filter);
    webRequest.onBeforeRedirect.addListener(onBeforeRedirect, filter);
    webRequest.onCompleted.addListener(onCompleted, filter);
    webRequest.onErrorOccurred.addListener(onErrorOccurred, filter);
    tabs.onUpdated.addListener(onUpdated);
    tabs.onRemoved.addListener(onRemoved);
    this.detach = () => {
      try {
        webRequest.onBeforeRequest.removeListener(onBeforeRequest);
        webRequest.onBeforeRedirect.removeListener(onBeforeRedirect);
        webRequest.onCompleted.removeListener(onCompleted);
        webRequest.onErrorOccurred.removeListener(onErrorOccurred);
        tabs.onUpdated.removeListener(onUpdated);
        tabs.onRemoved.removeListener(onRemoved);
      } catch { /* the permission was revoked mid-run */ }
    };
  }

  // ---------- one screen ----------

  private next() {
    if (this.state !== 'running' || this.tabId === null) return;
    const item = this.queue[0];
    if (!item) { this.end(); this.setState('done', 'Complete.'); return; }
    const screen: CurrentScreen = { item, completeAt: 0, lastActivity: Date.now(), inflight: new Map(), httpErrors: [], redirectError: null, settling: false, done: false };
    this.current = screen;
    screen.navTimer = setTimeout(() => void this.finish(screen, true), this.timing.NAV_TIMEOUT_MS);
    const url = buildTestScreenUrl(this.pageUrl, item.screenId);
    if (!url) { screen.done = true; clearTimeout(screen.navTimer); this.record(item, { status: 'WARN', note: 'The Screen ID could not be opened.', details: '' }); return; }
    void this.api.tabs.update(this.tabId, { url }).catch(() => undefined);
  }

  private waitForSettle(screen: CurrentScreen) {
    if (screen !== this.current || screen.done) return;
    const state = { completeAt: screen.completeAt, lastActivity: screen.lastActivity, inflight: screen.inflight.values() };
    if (settleDecision(state, Date.now(), this.timing) === 'finish') void this.finish(screen, false);
    else setTimeout(() => this.waitForSettle(screen), this.timing.POLL_MS);
  }

  private async finish(screen: CurrentScreen, timedOut: boolean) {
    if (screen !== this.current || screen.done || this.tabId === null) return;
    screen.done = true;
    clearTimeout(screen.navTimer);
    const tabId = this.tabId;
    let landingUrl = '';
    try { landingUrl = (await this.api.tabs.get(tabId)).url || ''; }
    catch { if (screen === this.current) { this.tabId = null; this.stop('The test tab was closed.'); } return; }
    if (screen !== this.current) return;
    const landing = classifyLanding(landingUrl, this.origin, timedOut);
    if (landing === 'signed-out' && !screen.redirectError) {
      // No result is recorded: the screen stays first in the queue and is tested again on Resume.
      this.end();
      this.setState('paused', 'Signed out. Sign in on the site, then press Resume.');
      return;
    }
    const frames = await this.readFrames(tabId);
    const trace = await this.readTrace(tabId, frames);
    if (screen !== this.current) return; // the run stopped while the trace was being read
    const report = await this.readReport(tabId, frames);
    if (screen !== this.current) return;
    this.callbacks.onTrace(trace.error !== undefined ? { ok: false, error: trace.error } : { ok: true });
    const verdict = evaluateScreen({ screenId: screen.item.screenId, landing, landingUrl, redirectError: screen.redirectError, httpErrors: screen.httpErrors, timedOut, trace }, this.seen, this.tested, this.timing);
    this.record(screen.item, verdict, report);
  }

  private record(item: SelectedScreen, verdict: Pick<TestResult, 'status' | 'note' | 'details'>, report: ReportInfo | null = null) {
    this.tested.add(item.screenId);
    this.queue.shift();
    this.callbacks.onResult({ id: item.screenId, title: item.title, workspaces: item.workspaces, ...verdict, ...(report ? { report } : {}) });
    const run = this.runId;
    setTimeout(() => { if (run === this.runId) this.next(); }, this.timing.GAP_MS);
  }

  // ---------- Acumatica trace ----------

  /** The trace is kept per browser window, so it is read from inside the tested tab, from a frame carrying the tab's (W(n)). */
  /** The address of every frame in the test tab, read once per screen for the trace and the report check. */
  private async readFrames(tabId: number): Promise<Frames> {
    try { return { list: await this.api.scripting.executeScript({ target: { tabId, allFrames: true }, func: frameHref }) }; }
    catch (error) { return { error: `could not access the page (${error instanceof Error ? error.message : String(error)})` }; }
  }

  /**
   * A report form runs in a frame at Scripts/Screens/ReportScreen.html and already holds the rows of
   * its Versions tab. They are read from that frame's memory: no request, no click, nothing changed.
   */
  private async readReport(tabId: number, frames: Frames): Promise<ReportInfo | null> {
    const frame = (frames.list || []).find(item => {
      if (typeof item.result !== 'string' || !item.result.startsWith(`${this.origin}/`)) return false;
      try { return /\/Scripts\/Screens\/ReportScreen\.html$/i.test(new URL(item.result).pathname); } catch { return false; }
    });
    if (!frame) return null;
    try {
      const [read] = await this.api.scripting.executeScript({ target: { tabId, frameIds: [frame.frameId] }, world: 'MAIN', func: readReportVersions });
      return summarizeReport(read?.result);
    } catch { return null; }
  }

  private async readTrace(tabId: number, source: Frames): Promise<TraceRead> {
    if (source.error !== undefined) return { error: source.error };
    const frames = source.list;
    // One frame per (W(n)) window, top frame first. Frames without a window segment are read only
    // when no frame has one, since they would return the default window's trace.
    const byWindow = new Map<string, number>();
    for (const frame of frames.filter(frame => typeof frame.result === 'string' && frame.result.startsWith(`${this.origin}/`)).sort((a, b) => a.frameId - b.frameId)) {
      const windowSegment = ((frame.result as string).match(/\(W\(\d+\)\)/i) || [''])[0].toUpperCase();
      if (!byWindow.has(windowSegment)) byWindow.set(windowSegment, frame.frameId);
    }
    if (byWindow.size > 1) byWindow.delete('');
    if (!byWindow.size) return { error: `page is not on ${this.origin}` };
    let reads: { result?: Awaited<ReturnType<typeof fetchTelemetry>> }[];
    try {
      reads = await this.api.scripting.executeScript({ target: { tabId, frameIds: [...byWindow.values()] }, world: 'MAIN', func: fetchTelemetry, args: [`${this.origin}${this.rootPath}apiweb/telemetry`] });
    } catch (error) { return { error: `could not read the trace (${error instanceof Error ? error.message : String(error)})` }; }
    const incidents = [];
    let error: string | null = null;
    for (const read of reads) {
      if (read.result?.incidents) incidents.push(...read.result.incidents);
      else error = error || read.result?.error || 'no response from the page';
    }
    return incidents.length || !error ? { incidents } : { error };
  }
}
