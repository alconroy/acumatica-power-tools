import { classifyEnvironment, environmentLabel } from '../../../../../packages/core/src/environments';
import { testSiteRoot } from '../../../../../packages/core/src/links';
import type { EnvironmentProfile } from '../../../../../packages/core/src/types';
import {
  STATUSES, UNASSIGNED_ID, countByKind, countByPrefix, countByStatus, formatFailures, formatRunSummary, isModifiedReport, minimumRunSeconds, normalizeSiteMap, parsePrefixes, reportLabel, selectScreens, toCsv,
  type ScreenKind, type SelectedScreen, type SiteMap, type TestResult, type TestStatus
} from '../../../../../packages/core/src/upgrade-test';
import { UPGRADE_FAILURE_PROMPT, fillPrompt } from '../../prompts';
import type { PanelFeature, PanelServices } from '../../services';
import { readSiteMap } from './page-functions';
import { UpgradeTestRunner, type RunState, type RunnerCallbacks, type TraceStatus } from './runner';

/** What survives closing the panel, in chrome.storage.session: memory-backed and cleared when the browser closes. */
export interface StoredRun {
  siteRoot: string; startedAt: string; state: RunState; total: number;
  remaining: SelectedScreen[]; results: TestResult[]; trace: TraceStatus | null;
  /** The saved environment's name when the run started, for Copy for AI. */
  environment?: string;
}
export const RUN_KEY = 'upgradeTestRun';
export type Runner = Pick<UpgradeTestRunner, 'start' | 'stop' | 'remaining'>;
export interface UpgradeDeps { createRunner(callbacks: RunnerCallbacks): Runner }

const STATUS_CLASS: Record<TestStatus, string> = { PASS: 'ut-pass', WARN: 'ut-warn', FAIL: 'ut-fail', 'NOT AVAILABLE': 'ut-na' };
type ResultFilter = 'ALL' | TestStatus | 'MODIFIED';
const FILTERS: readonly [ResultFilter, string][] = [['ALL', 'All'], ['FAIL', 'Fail'], ['WARN', 'Warn'], ['NOT AVAILABLE', 'Not available'], ['MODIFIED', 'Modified reports']];

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function mountUpgradePanel(container: HTMLElement, services: PanelServices, deps: UpgradeDeps = { createRunner: callbacks => new UpgradeTestRunner(chrome, callbacks) }): PanelFeature {
  const find = <T extends HTMLElement>(id: string) => container.querySelector<T>(`#${id}`)!;
  const site = find('ut-site'), loadButton = find<HTMLButtonElement>('ut-load'), skipped = find('ut-skipped');
  const pick = find('ut-pick'), filterBox = find<HTMLInputElement>('ut-filter'), list = find('ut-workspaces'), summary = find('ut-summary');
  const prefixBox = find<HTMLInputElement>('ut-prefix'), prefixNote = find('ut-prefix-note');
  const inquiryRow = find('ut-inquiries-row'), inquiryBox = find<HTMLInputElement>('ut-inquiries'), inquiryCount = find('ut-inquiries-count');
  const reportRow = find('ut-reports-row'), reportBox = find<HTMLInputElement>('ut-reports'), reportCount = find('ut-reports-count');
  const startButton = find<HTMLButtonElement>('ut-start'), stopButton = find<HTMLButtonElement>('ut-stop'), resumeButton = find<HTMLButtonElement>('ut-resume');
  const status = find('ut-status'), traceLine = find('ut-trace'), runSection = find('ut-run');
  const progress = find<HTMLProgressElement>('ut-progress'), countLine = find('ut-count'), totals = find('ut-totals'), filters = find('ut-filters'), resultList = find('ut-results');
  const exportButton = find<HTMLButtonElement>('ut-export'), copyButton = find<HTMLButtonElement>('ut-copy'), copyAiButton = find<HTMLButtonElement>('ut-copy-ai'), clearButton = find<HTMLButtonElement>('ut-clear');

  let map: SiteMap | null = null, mapRoot = '', mapPageUrl = '', mapSource: 'page' | 'site' = 'page', selected = new Set<string>(), loadToken = 0;
  let state: RunState = 'idle', results: TestResult[] = [], remaining: SelectedScreen[] = [], total = 0, runRoot = '', startedAt = '', trace: TraceStatus | null = null, runEnvironment = '';
  let runner: Runner | null = null, resultFilter: ResultFilter = 'ALL', profiles: EnvironmentProfile[] = [];
  let sessionStart = 0, sessionDone = 0, saveFailed = false;
  const copyTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  const session = chrome.storage?.session;

  function showStatus(text: string, error = false) { status.textContent = text; status.className = error ? 'error' : ''; }
  const host = (url: string) => { try { return new URL(url).host; } catch { return ''; } };
  /** The site root of the page the panel is showing, or null when it is not an HTTP(S) application page. */
  function currentRoot(): string | null {
    try { return services.page ? testSiteRoot(services.page.url) : null; } catch { return null; }
  }

  // ---------- site map ----------

  function showSite(text: string, offerLoad = false) { site.textContent = text; loadButton.hidden = !offerLoad; }
  async function loadMap(fromSite: boolean) {
    const root = currentRoot(), pageUrl = services.page?.url || '';
    if (!root) return;
    const token = ++loadToken;
    showSite(fromSite ? 'Loading the site map…' : 'Reading the site map…');
    await services.run(async () => {
      const tab = await services.getTab();
      const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id!, frameIds: [0] }, world: 'MAIN', func: readSiteMap, args: [fromSite ? new URL('frameset/sitemap', root).href : null] });
      if (token !== loadToken) return;
      const raw = injection?.result;
      const found = raw?.found ? normalizeSiteMap(raw) : null;
      if (!found?.workspaces.length) {
        map = null; mapRoot = '';
        showSite(raw?.error ? `The site map could not be loaded: ${raw.error}.` : fromSite ? 'The site returned no site map.' : 'No site map on this page.', !fromSite);
      } else {
        map = found; mapRoot = root; mapPageUrl = pageUrl; mapSource = fromSite ? 'site' : 'page'; selected = new Set(); filterBox.value = ''; prefixBox.value = ''; inquiryBox.checked = reportBox.checked = false;
      }
      render();
    });
    // A refused or failed injection leaves the tab's own status line to explain; do not keep "Reading…".
    if (token === loadToken && !map && /…$/.test(site.textContent || '')) showSite('The site map could not be read from this page.', true);
  }
  /** Reads the site map when the tab is shown on a site whose map is not already listed. A run in progress is left alone. */
  function refresh() {
    if (container.hidden || state === 'running') return;
    const root = currentRoot();
    if (!root) { if (!map) showSite('Open an Acumatica page first.'); return; }
    if (map && mapRoot === root) return;
    map = null; mapRoot = ''; selected = new Set(); prefixBox.value = ''; inquiryBox.checked = reportBox.checked = false;
    render();
    void loadMap(false);
  }

  function renderWorkspaces() {
    list.replaceChildren();
    if (!map) return;
    const words = filterBox.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    for (const workspace of map.workspaces) {
      if (!words.every(word => workspace.title.toLocaleLowerCase().includes(word))) continue;
      const row = document.createElement('label'); row.className = workspace.id === UNASSIGNED_ID ? 'ut-workspace ut-unassigned' : 'ut-workspace';
      const box = document.createElement('input'); box.type = 'checkbox'; box.checked = selected.has(workspace.id); box.dataset.id = workspace.id; box.disabled = state === 'running';
      box.addEventListener('change', () => { if (box.checked) selected.add(workspace.id); else selected.delete(workspace.id); renderSummary(); });
      const title = document.createElement('span'); title.textContent = workspace.title;
      const count = document.createElement('small'); count.textContent = String(workspace.screens.length);
      row.append(box, title, count); list.append(row);
    }
  }
  function selection(): SelectedScreen[] { return map ? selectScreens(map.workspaces, selected, parsePrefixes(prefixBox.value).prefixes, kinds()) : []; }
  function kinds(): ScreenKind[] { return [...(inquiryBox.checked ? ['inquiry' as const] : []), ...(reportBox.checked ? ['report' as const] : [])]; }
  function renderSummary() {
    const screens = selection(), { prefixes, ignored } = parsePrefixes(prefixBox.value);
    // Under the prefix box: how many screens each prefix finds anywhere in the site map.
    const counts = map ? countByPrefix(map.workspaces, prefixes) : {};
    prefixNote.textContent = [prefixes.map(prefix => `${prefix} ${counts[prefix] ?? 0}`).join(' · '), ignored.length ? `Ignored: ${ignored.join(', ')} (use letters and digits only)` : ''].filter(Boolean).join(' · ');
    prefixNote.className = ignored.length ? 'error' : 'empty';
    const parts = [selected.size ? plural(selected.size, 'workspace') : '', inquiryBox.checked ? 'generic inquiries' : '', reportBox.checked ? 'reports' : '', prefixes.length ? `${prefixes.length === 1 ? 'prefix' : 'prefixes'} ${prefixes.join(', ')}` : ''].filter(Boolean);
    summary.textContent = !parts.length ? 'Tick the workspaces to test, or enter a Screen ID prefix.' : `${parts.join(' · ')} · ${plural(screens.length, 'screen')} · at least ${formatDuration(minimumRunSeconds(screens.length))}`;
    startButton.disabled = !screens.length || state === 'running';
  }

  // ---------- run ----------

  function store() {
    if (!session) return;
    const run: StoredRun = { siteRoot: runRoot, startedAt, state, total, remaining, results, trace, environment: runEnvironment };
    void Promise.resolve(session.set({ [RUN_KEY]: run })).catch(() => {
      if (!saveFailed) { saveFailed = true; showStatus('Results are no longer being saved for resume.', true); }
    });
  }
  const callbacks: RunnerCallbacks = {
    onResult(result) {
      results.push(result); sessionDone++;
      remaining = runner?.remaining ?? remaining;
      store(); renderProgress();
      if (shown(result)) resultList.append(resultRow(result));
      if (isModifiedReport(result)) renderFilters();
    },
    onTrace(next) { trace = next; renderTrace(); },
    onState(next, message) {
      state = next; remaining = runner?.remaining ?? remaining;
      if (!saveFailed || next !== 'running') showStatus(message, next === 'paused');
      store(); render();
    }
  };
  function begin(screens: SelectedScreen[], root: string, pageUrl: string, resume: boolean) {
    if (!screens.length || state === 'running') return;
    // The permission prompt needs the click's user gesture, so it comes before anything asynchronous or modal.
    let request: Promise<boolean>;
    try { request = Promise.resolve(chrome.permissions.request({ permissions: ['webRequest'], origins: [`${new URL(root).origin}/*`] })); }
    catch (error) { showStatus(error instanceof Error ? error.message : String(error), true); return; }
    void request.then(granted => {
      if (!granted) { showStatus('Site access and network monitoring are needed to run the test.', true); return; }
      if (!chrome.webRequest) { showStatus('Network monitoring was granted but is not available in this panel yet. Close and reopen the panel, then press Start again.', true); return; }
      const profile = classifyEnvironment(pageUrl || root, profiles);
      if (profile?.kind === 'PROD' && !confirm(`This is a PROD environment (${environmentLabel(profile)}). Open ${plural(screens.length, 'screen')} on it?`)) return;
      if (!resume) { results = []; startedAt = new Date().toISOString(); trace = null; resultFilter = 'ALL'; runEnvironment = profile?.name || ''; }
      runRoot = root; remaining = screens; total = results.length + screens.length; saveFailed = false; sessionStart = Date.now(); sessionDone = 0;
      runner = deps.createRunner(callbacks);
      return runner.start(root, screens, results.map(result => result.id));
    }).catch(error => { state = state === 'running' ? 'stopped' : state; showStatus(error instanceof Error ? error.message : String(error), true); render(); });
  }

  const shown = (result: TestResult) => resultFilter === 'ALL' || (resultFilter === 'MODIFIED' ? isModifiedReport(result) : result.status === resultFilter);
  function resultRow(result: TestResult): HTMLElement {
    const row = document.createElement('details'); row.className = `ut-result ${STATUS_CLASS[result.status]}`; row.dataset.id = result.id;
    const head = document.createElement('summary');
    const badge = document.createElement('span'); badge.className = 'ut-badge'; badge.textContent = result.status;
    const id = document.createElement('span'); id.className = 'ut-id'; id.textContent = result.id;
    const title = document.createElement('span'); title.className = 'ut-title'; title.textContent = result.title;
    head.append(badge, id, title);
    if (isModifiedReport(result)) { const tag = document.createElement('span'); tag.className = 'ut-modified'; tag.textContent = `Modified · v${result.report!.active!.version}`; head.append(tag); }
    if (result.note) { const note = document.createElement('span'); note.className = 'ut-note'; note.textContent = result.note; head.append(note); }
    const body = document.createElement('pre'); body.textContent = [result.workspaces.join('; '), result.report ? reportLabel(result.report) : '', result.details || result.note || 'No further details.'].filter(Boolean).join('\n\n');
    row.append(head, body);
    return row;
  }
  function renderResults() {
    renderFilters();
    resultList.replaceChildren(...results.filter(shown).map(resultRow));
  }
  /** The Modified reports filter and count appear once a run has found one. */
  function renderFilters() {
    const modified = results.filter(isModifiedReport).length;
    if (!modified && resultFilter === 'MODIFIED') resultFilter = 'ALL';
    for (const button of filters.querySelectorAll<HTMLButtonElement>('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.filter === resultFilter));
      if (button.dataset.filter === 'MODIFIED') { button.hidden = !modified; button.textContent = `Modified reports ${modified}`; }
    }
  }
  function renderProgress() {
    progress.max = Math.max(total, 1); progress.value = results.length;
    const left = total - results.length;
    const eta = state === 'running' && sessionDone >= 10 && left > 0 ? ` · about ${formatDuration((Date.now() - sessionStart) / sessionDone * left / 1000)} left` : '';
    countLine.textContent = `${host(runRoot)} · ${results.length} / ${total}${eta}`;
    const counts = countByStatus(results);
    totals.replaceChildren(...STATUSES.map(name => { const item = document.createElement('span'); item.className = `ut-total ${STATUS_CLASS[name]}`; item.textContent = `${name} ${counts[name]}`; return item; }));
    exportButton.disabled = !results.length; copyButton.disabled = copyAiButton.disabled = !counts.FAIL; clearButton.disabled = state === 'running';
  }
  function renderTrace() {
    traceLine.hidden = !trace;
    if (!trace) return;
    traceLine.className = trace.ok ? 'ut-trace-on' : 'ut-trace-off';
    traceLine.textContent = trace.ok ? 'Trace check on: exceptions in the Acumatica trace are reported.' : `Trace check unavailable (${trace.error}): only redirects and HTTP errors are checked.`;
  }
  function render() {
    const running = state === 'running';
    if (map) showSite(`${host(mapRoot)} · ${plural(map.screenCount, 'screen')} in ${plural(map.workspaces.filter(workspace => workspace.id !== UNASSIGNED_ID).length, 'workspace')} · ${mapSource === 'page' ? 'from the open page' : 'loaded from the site'}`);
    skipped.hidden = !map?.skipped;
    skipped.textContent = !map?.skipped ? '' : map.skipped === 1 ? '1 entry without a usable Screen ID was skipped.' : `${map.skipped} entries without a usable Screen ID were skipped.`;
    pick.hidden = !map;
    filterBox.disabled = prefixBox.disabled = inquiryBox.disabled = reportBox.disabled = running;
    // Offered only when the site map marks at least one entry as opening the Generic Inquiry page.
    const inquiries = map ? countByKind(map.workspaces, 'inquiry') : 0;
    inquiryRow.hidden = !inquiries; inquiryCount.textContent = String(inquiries);
    if (!inquiries) inquiryBox.checked = false;
    // The same for entries the site map points at the report form.
    const reports = map ? countByKind(map.workspaces, 'report') : 0;
    reportRow.hidden = !reports; reportCount.textContent = String(reports);
    if (!reports) reportBox.checked = false;
    renderWorkspaces(); renderSummary();
    startButton.hidden = running; stopButton.hidden = !running;
    const canResume = (state === 'stopped' || state === 'paused') && remaining.length > 0;
    resumeButton.hidden = !canResume; resumeButton.textContent = canResume ? `Resume (${remaining.length} left)` : 'Resume';
    runSection.hidden = !results.length && state === 'idle';
    renderTrace(); renderProgress(); renderResults();
  }

  // ---------- events ----------

  loadButton.addEventListener('click', () => void loadMap(true));
  filterBox.addEventListener('input', renderWorkspaces);
  find<HTMLButtonElement>('ut-all').addEventListener('click', () => {
    // Select all covers the workspaces on show; the unassigned group is ticked on its own.
    for (const box of list.querySelectorAll<HTMLInputElement>('input')) if (box.dataset.id !== UNASSIGNED_ID) selected.add(box.dataset.id!);
    renderWorkspaces(); renderSummary();
  });
  find<HTMLButtonElement>('ut-none').addEventListener('click', () => { selected = new Set(); prefixBox.value = ''; inquiryBox.checked = reportBox.checked = false; renderWorkspaces(); renderSummary(); });
  inquiryBox.addEventListener('change', renderSummary);
  reportBox.addEventListener('change', renderSummary);
  prefixBox.addEventListener('input', renderSummary);
  startButton.addEventListener('click', () => begin(selection(), mapRoot, mapPageUrl, false));
  resumeButton.addEventListener('click', () => begin(remaining, runRoot, runRoot === mapRoot ? mapPageUrl : '', true));
  stopButton.addEventListener('click', () => runner?.stop());
  for (const [value, label] of FILTERS) {
    const button = document.createElement('button'); button.type = 'button'; button.dataset.filter = value; button.textContent = label;
    button.addEventListener('click', () => { resultFilter = value; renderResults(); });
    filters.append(button);
  }
  exportButton.addEventListener('click', () => {
    // The byte-order mark makes a spreadsheet read the file as UTF-8.
    const url = URL.createObjectURL(new Blob(['﻿', toCsv(results)], { type: 'text/csv' }));
    const link = document.createElement('a'); link.href = url; link.download = 'acumatica-upgrade-test.csv'; link.hidden = true;
    container.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  /** Writes to the clipboard and gives the button the same Copied feedback as the other Copy buttons; a failed write shows an error, never Copied. */
  async function copy(button: HTMLButtonElement, label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied ✓'; button.classList.add('copied');
      clearTimeout(copyTimers.get(button));
      copyTimers.set(button, setTimeout(() => { button.textContent = label; button.classList.remove('copied'); copyTimers.delete(button); }, 2000));
    } catch { showStatus('Clipboard access failed. Keep the panel open and try again.', true); }
  }
  // Each failed screen in full: ID, title, workspaces, message and the details shown when its row is opened.
  copyButton.addEventListener('click', () => void copy(copyButton, 'Copy failures', formatFailures(results)));
  // The same failures under a prompt that asks for a diagnosis. Nothing is sent anywhere: it only fills the clipboard.
  copyAiButton.addEventListener('click', () => void copy(copyAiButton, 'Copy for AI',
    [fillPrompt(UPGRADE_FAILURE_PROMPT, { environment: runEnvironment || 'UNCLASSIFIED' }), formatRunSummary(results, total), formatFailures(results)].join('\n\n')));
  clearButton.addEventListener('click', () => {
    if (state === 'running') return;
    results = []; remaining = []; total = 0; trace = null; state = 'idle'; runRoot = ''; runEnvironment = ''; resultFilter = 'ALL'; showStatus('');
    if (session) void Promise.resolve(session.remove(RUN_KEY)).catch(() => undefined);
    render();
  });
  // Closing the panel ends the run; close the test tab with it rather than leaving it behind.
  globalThis.addEventListener?.('pagehide', () => runner?.stop());

  const loadProfiles = () => void chrome.storage.local.get('environmentProfiles').then(saved => { profiles = (saved.environmentProfiles || []) as EnvironmentProfile[]; }).catch(() => undefined);
  loadProfiles();
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.environmentProfiles) loadProfiles(); });

  if (!session) showStatus('Results are kept only while this panel is open.');
  else void Promise.resolve(session.get(RUN_KEY)).then(saved => {
    const run = saved?.[RUN_KEY] as StoredRun | undefined;
    if (!run || state !== 'idle' || results.length || !Array.isArray(run.results) || !Array.isArray(run.remaining)) return;
    // A run recorded as running belonged to a panel that has since closed.
    const interrupted = run.state === 'running';
    state = interrupted ? 'stopped' : run.state; results = run.results; remaining = run.remaining; total = run.total; runRoot = run.siteRoot; startedAt = run.startedAt; trace = run.trace; runEnvironment = run.environment || '';
    if (interrupted) showStatus('The panel was closed during the run.');
    else if (state === 'paused') showStatus('Signed out. Sign in on the site, then press Resume.', true);
    render();
  }).catch(() => undefined);

  render();
  if (!map) showSite('Open an Acumatica page first.');
  return { id: 'upgrade', title: 'Upgrade Test', mount() {}, onPageContext: refresh, onShown: refresh, onTabChanged() { /* switching tabs is not navigation: the list and any run stay */ } };
}
