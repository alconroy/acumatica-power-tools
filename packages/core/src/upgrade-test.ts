// Pure logic for the Upgrade Test tab. The detection rules are ported from the Acumatica Screen
// Tester 1.1; its Keep invariants are restated in the project's repairs log.
import { SITE_MAP_SCREEN_ID } from './screens';

// ---------- site map ----------

/** `inquiry` marks an entry whose site map address opens the Generic Inquiry page and `report` one that opens the report form; every other entry has no kind. */
export type ScreenKind = 'inquiry' | 'report';
const SCREEN_KINDS: readonly unknown[] = ['inquiry', 'report'];
export interface SiteMapScreen { screenId: string; title: string; kind?: ScreenKind }
export interface SiteMapWorkspace { id: string; title: string; screens: SiteMapScreen[] }
export interface SiteMap {
  workspaces: SiteMapWorkspace[];
  /** Entries left out because their Screen ID is not eight letters or digits. */
  skipped: number;
  /** Distinct Screen IDs across every workspace, including the unassigned group. */
  screenCount: number;
}
export interface SelectedScreen { screenId: string; title: string; workspaces: string[] }

export const UNASSIGNED_ID = 'unassigned';
export const UNASSIGNED_TITLE = 'Not in a workspace';
export const DIRECT_WORKSPACE = 'Not in site map';

function cleanScreens(list: unknown, count: { skipped: number }): SiteMapScreen[] {
  const seen = new Set<string>(), screens: SiteMapScreen[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const id = typeof entry?.screenId === 'string' ? entry.screenId.trim().toUpperCase() : '';
    if (!SITE_MAP_SCREEN_ID.test(id)) { count.skipped++; continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    screens.push({ screenId: id, title: typeof entry.title === 'string' ? entry.title.trim() : '', ...(SCREEN_KINDS.includes(entry.kind) ? { kind: entry.kind as ScreenKind } : {}) });
  }
  return screens;
}

/** Validates what the page returned. Malformed input gives an empty site map and never throws. */
export function normalizeSiteMap(raw: unknown): SiteMap {
  const source = (raw && typeof raw === 'object' ? raw : {}) as { workspaces?: unknown; unassigned?: unknown };
  const count = { skipped: 0 }, workspaces: SiteMapWorkspace[] = [], assigned = new Set<string>(), usedIds = new Set<string>();
  for (const [index, entry] of (Array.isArray(source.workspaces) ? source.workspaces : []).entries()) {
    const screens = cleanScreens(entry?.screens, count);
    if (!screens.length) continue;
    let id = typeof entry?.id === 'string' && entry.id && entry.id !== UNASSIGNED_ID ? entry.id : `workspace-${index}`;
    while (usedIds.has(id)) id += '-';
    usedIds.add(id);
    workspaces.push({ id, title: typeof entry?.title === 'string' && entry.title.trim() ? entry.title.trim() : 'Untitled workspace', screens });
    for (const screen of screens) assigned.add(screen.screenId);
  }
  const unassigned = cleanScreens(source.unassigned, count).filter(screen => !assigned.has(screen.screenId));
  if (unassigned.length) workspaces.push({ id: UNASSIGNED_ID, title: UNASSIGNED_TITLE, screens: unassigned });
  return { workspaces, skipped: count.skipped, screenCount: assigned.size + unassigned.length };
}

export interface PrefixList { prefixes: string[]; ignored: string[] }
/** Screen ID prefixes typed by the operator, such as "GI, FS": one to eight letters or digits each, upper-cased, once each. */
export function parsePrefixes(text: string): PrefixList {
  const prefixes: string[] = [], ignored: string[] = [];
  for (const token of text.split(/[\s,;]+/).filter(Boolean)) {
    const prefix = token.toUpperCase();
    if (!/^[A-Z0-9]{1,8}$/.test(prefix)) { if (!ignored.includes(token)) ignored.push(token); }
    else if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return { prefixes, ignored };
}
/** How many distinct screens anywhere in the site map start with each prefix. */
export function countByPrefix(workspaces: SiteMapWorkspace[], prefixes: string[]): Record<string, number> {
  const ids = new Set(workspaces.flatMap(workspace => workspace.screens.map(screen => screen.screenId)));
  return Object.fromEntries(prefixes.map(prefix => [prefix, [...ids].filter(id => id.startsWith(prefix)).length]));
}

/** How many distinct screens of a kind are anywhere in the site map. */
export function countByKind(workspaces: SiteMapWorkspace[], kind: ScreenKind): number {
  return new Set(workspaces.flatMap(workspace => workspace.screens.filter(screen => screen.kind === kind).map(screen => screen.screenId))).size;
}

/**
 * Each Screen ID once, in workspace order. A screen is picked through a ticked workspace, or from
 * any workspace (the unassigned group included) when its ID starts with one of the prefixes or it
 * is of one of the kinds. It carries the title of every workspace it was picked through.
 */
export function selectScreens(workspaces: SiteMapWorkspace[], selectedIds: Iterable<string>, prefixes: string[] = [], kinds: ScreenKind[] = []): SelectedScreen[] {
  const selected = new Set(selectedIds), byId = new Map<string, SelectedScreen>();
  for (const workspace of workspaces) {
    const ticked = selected.has(workspace.id);
    if (!ticked && !prefixes.length && !kinds.length) continue;
    for (const screen of workspace.screens) {
      if (!ticked && !prefixes.some(prefix => screen.screenId.startsWith(prefix)) && !(screen.kind && kinds.includes(screen.kind))) continue;
      const existing = byId.get(screen.screenId);
      if (existing) existing.workspaces.push(workspace.title);
      else byId.set(screen.screenId, { screenId: screen.screenId, title: screen.title, workspaces: [workspace.title] });
    }
  }
  // A full eight-character Screen ID absent from the page's visible workspaces/unassigned list
  // (for example a hidden screen, a tile-only screen, or a screen handed off from Customizations)
  // can still be opened directly via Main?ScreenId=<ID>; the site's redirect decides NOT AVAILABLE.
  for (const prefix of prefixes) {
    if (!SITE_MAP_SCREEN_ID.test(prefix) || byId.has(prefix)) continue;
    byId.set(prefix, { screenId: prefix, title: '', workspaces: [DIRECT_WORKSPACE] });
  }
  return [...byId.values()];
}

// ---------- timing ----------

export interface Timing {
  SETTLE_MIN_MS: number; QUIET_MS: number; SETTLE_MAX_MS: number; LONG_REQUEST_MS: number;
  NAV_TIMEOUT_MS: number; POLL_MS: number; GAP_MS: number; START_DELAY_MS: number;
}
export const TIMING: Timing = {
  SETTLE_MIN_MS: 2000,     // always wait this long after the page reports complete
  QUIET_MS: 800,           // ...then until no request has started or finished for this long
  SETTLE_MAX_MS: 15000,    // ...but no longer than this after complete, unless the screen's own requests are still running
  LONG_REQUEST_MS: 10000,  // other requests open longer than this are long-polls; do not wait on them
  NAV_TIMEOUT_MS: 45000,   // give up on a screen that never finishes loading
  POLL_MS: 250,
  GAP_MS: 400,
  START_DELAY_MS: 800
};

export interface PendingRequest { start: number; own: boolean }
export interface SettleState { completeAt: number; lastActivity: number; inflight: Iterable<PendingRequest> }

/** Screens keep loading data after the document completes, so wait for the tab's network to go quiet rather than a fixed delay. */
export function settleDecision(state: SettleState, now: number, timing: Timing = TIMING): 'finish' | 'wait' {
  const sinceComplete = now - state.completeAt, pending = [...state.inflight];
  const screenLoading = pending.some(request => request.own); // the navigation timeout still bounds this
  const busy = screenLoading || pending.some(request => now - request.start < timing.LONG_REQUEST_MS);
  const quiet = now - state.lastActivity >= timing.QUIET_MS;
  return (sinceComplete >= timing.SETTLE_MAX_MS && !screenLoading) || (sinceComplete >= timing.SETTLE_MIN_MS && !busy && quiet) ? 'finish' : 'wait';
}

/** Lower bound for a run: the settle minimum plus the gap between screens. */
export function minimumRunSeconds(screens: number, timing: Timing = TIMING): number {
  return screens * (timing.SETTLE_MIN_MS + timing.GAP_MS) / 1000;
}

// ---------- requests and landing ----------

/** Documents, screen API calls (ui/screen/<ID>) and anything naming the screen are the screen's own requests; a 5xx elsewhere is a warning. */
export function isScreenRequest(type: string, path: string, screenId: string): boolean {
  return type === 'main_frame' || type === 'sub_frame' || /(^|\/)ui\/screen\//i.test(path) || path.toUpperCase().includes(screenId);
}

function safeDecode(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}
export function messageFromErrorUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return safeDecode((parsed.searchParams.get('message') || '').replace(/\+/g, ' ')) || parsed.searchParams.get('exceptionID') || url;
  } catch {
    const match = url.match(/message=([^&]+)/);
    return match ? safeDecode(match[1].replace(/\+/g, ' ')) : url;
  }
}
/** Modern UI's own error page, `<site root>/ui/error`, which carries no message in its address. */
function isUiErrorUrl(url: string): boolean {
  return /\/ui\/error(?:[/?#]|$)/i.test(url);
}
export const UI_ERROR_NOTE = 'Acumatica showed its error page (ui/error)';
export function isErrorUrl(url: string): boolean {
  return url.includes('exceptionID=') || url.includes('Scripts/Error') || url.includes('Error.aspx') || isUiErrorUrl(url);
}

export type Landing = 'error' | 'not-available' | 'signed-out' | 'ok';
/** Where the tab ended up. A tab the extension can no longer read has left the site, which means the session ended. */
export function classifyLanding(url: string | undefined, siteOrigin: string, timedOut: boolean): Landing {
  const current = url || '';
  if (isErrorUrl(current)) return 'error';
  if (current.includes('ScreenId=00000000') || current.includes('ScreenId%3D00000000')) return 'not-available';
  if (/\/Login\.aspx/i.test(current)) return 'signed-out';
  // A screen that timed out may not have committed its navigation yet, so its address proves nothing.
  if (!timedOut && !current.startsWith(`${siteOrigin}/`)) return 'signed-out';
  return 'ok';
}

// ---------- Acumatica trace ----------

export interface TraceMessage { eventType: string; exceptionType: string; message: string; stackTrace: string }
export interface TraceIncident { key: string; screenId: string; requestType: string; command: string; issues: number; messages: TraceMessage[] }
export type TraceRead = { incidents: TraceIncident[]; error?: undefined } | { error: string; incidents?: undefined };

// Exception types in the Acumatica trace that mean the screen is broken. The trace records
// first-chance exceptions, so a screen can render without redirecting to Error.aspx while its
// data load failed with, for example, a SqlException.
export const FAIL_EXCEPTIONS: readonly RegExp[] = [
  /SqlException$/,
  /\.PXDatabaseException$/,
  /\.(SqlType|SqlNullValue)Exception$/,
  /^System\.(NullReference|InvalidCast|InvalidOperation)Exception$/,
  /^System\.Missing(Method|Field|Member)Exception$/,
  /^System\.(TypeLoad|TypeInitialization|EntryPointNotFound|BadImageFormat|DllNotFound)Exception$/,
  /^System\.IO\.FileLoadException$/,
  /^System\.(IndexOutOfRange|ArgumentOutOfRange|Argument|ArgumentNull)Exception$/,
  /^System\.Collections\.Generic\.KeyNotFoundException$/,
  /^System\.(DivideByZero|Overflow|Arithmetic|Format|NotImplemented)Exception$/,
  /^System\.(StackOverflow|OutOfMemory|AccessViolation|InvalidProgram)Exception$/,
  /^System\.Reflection\.(TargetInvocation|AmbiguousMatch)Exception$/
];
// Exceptions Acumatica throws and catches as normal control flow. Anything in neither list is a
// warning, so it can be reviewed without failing the screen.
export const IGNORED_EXCEPTIONS: readonly RegExp[] = [
  /Redirect\w*Exception$/,
  /\.PXReportRequiredException$/,
  /\.PXDialogRequiredException$/,
  /^System\.Threading\.ThreadAbortException$/,
  /^System\.(OperationCanceled|Threading\.Tasks\.TaskCanceled)Exception$/
];

export function classifyTraceMessage(message: Pick<TraceMessage, 'exceptionType'>): 'FAIL' | 'WARN' | null {
  if (!message.exceptionType) return 'WARN'; // error-level trace message without an exception
  if (IGNORED_EXCEPTIONS.some(pattern => pattern.test(message.exceptionType))) return null;
  return FAIL_EXCEPTIONS.some(pattern => pattern.test(message.exceptionType)) ? 'FAIL' : 'WARN';
}

export function oneLine(text: unknown): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 300 ? `${clean.slice(0, 300)}…` : clean;
}
export function summarize(notes: string[]): string {
  const unique = [...new Set(notes)], shown = unique.slice(0, 3).join(' | ');
  return unique.length > 3 ? `${shown} | (+${unique.length - 3} more)` : shown;
}

export interface Findings { fail: string[]; warn: string[]; details: string[] }

/**
 * Turns the trace incidents (one per request) this screen produced into findings. The trace is a
 * rolling list of recent requests, so each incident is attributed once (`seen`) and requests that
 * name a screen tested earlier in the run (`tested`) are skipped.
 */
export function traceFindings(incidents: TraceIncident[], screenId: string, seen: Set<string>, tested: Set<string>): Findings {
  const found = new Map<string, { level: 'FAIL' | 'WARN'; summary: string; count: number; request: string; stackTrace: string }>();
  for (const incident of incidents) {
    if (seen.has(incident.key)) continue;
    seen.add(incident.key);
    const incidentScreen = incident.screenId.toUpperCase();
    if (incidentScreen && incidentScreen !== screenId && tested.has(incidentScreen)) continue;
    const request = [incident.screenId, incident.requestType, incident.command].filter(Boolean).join(' ');
    const otherScreen = incidentScreen && incidentScreen !== screenId ? ` [${incident.screenId}]` : '';
    let flagged = false;
    for (const message of incident.messages) {
      let level = classifyTraceMessage(message);
      if (!level) continue;
      // The trace's issues flag may only escalate: it is 0 for first-chance exceptions.
      if (incident.issues > 0) level = 'FAIL';
      flagged = true;
      const summary = `${message.exceptionType || `Trace ${message.eventType || 'error'}`}: ${oneLine(message.message)}${otherScreen}`;
      const existing = found.get(summary);
      if (existing) { existing.count++; if (level === 'FAIL') existing.level = 'FAIL'; }
      else found.set(summary, { level, summary, count: 1, request, stackTrace: message.stackTrace });
    }
    if (incident.issues > 0 && !flagged) {
      const summary = `Trace reports ${incident.issues} issue(s) on ${request || 'a request'}`;
      found.set(summary, { level: 'FAIL', summary, count: 1, request, stackTrace: '' });
    }
  }
  const findings: Findings = { fail: [], warn: [], details: [] };
  for (const item of found.values()) {
    const times = item.count > 1 ? ` (x${item.count})` : '';
    (item.level === 'FAIL' ? findings.fail : findings.warn).push(item.summary + times);
    findings.details.push([`[${item.level}] ${item.summary}${times}`, item.request && `Request: ${item.request}`, item.stackTrace].filter(Boolean).join('\n'));
  }
  return findings;
}

// ---------- verdict ----------

export type TestStatus = 'PASS' | 'WARN' | 'FAIL' | 'NOT AVAILABLE';
export const STATUSES: readonly TestStatus[] = ['PASS', 'WARN', 'FAIL', 'NOT AVAILABLE'];
export interface HttpError { fail: boolean; text: string }
export interface ScreenEvidence {
  screenId: string;
  landing: Landing;
  landingUrl: string;
  /** Message from a redirect to the error page seen on the network, when there was one. */
  redirectError: string | null;
  httpErrors: HttpError[];
  timedOut: boolean;
  trace: TraceRead;
}
export interface Verdict { status: TestStatus; note: string; details: string }
/** What a report form's Versions list held when the screen was tested. */
export interface ReportInfo {
  /** How many saved versions the report has. */
  versions: number;
  /** The version in use instead of the standard report, when one is active. */
  active: { version: number; created: string; description: string } | null;
}
export interface TestResult extends Verdict {
  id: string; title: string; workspaces: string[];
  /** Present only for a report form whose version list could be read. */
  report?: ReportInfo;
}

/** Validates what the report form returned. Null when the list could not be read, so "not read" is never shown as "not modified". */
export function summarizeReport(raw: unknown): ReportInfo | null {
  const source = raw as { found?: unknown; versions?: unknown } | null;
  if (!source || source.found !== true || !Array.isArray(source.versions)) return null;
  const rows = source.versions.filter(row => row && Number.isFinite(row.version));
  const active = rows.filter(row => row.active === true).sort((a, b) => b.version - a.version)[0];
  return { versions: rows.length, active: active ? { version: active.version, created: typeof active.created === 'string' ? active.created : '', description: typeof active.description === 'string' ? active.description : '' } : null };
}
/** A modified report is one with an active saved version: that version, not the standard report, is what prints. */
export function isModifiedReport(result: Pick<TestResult, 'report'>): boolean {
  return !!result.report?.active;
}
export function reportLabel(report: ReportInfo): string {
  if (!report.active) return report.versions ? `Standard report in use · ${report.versions} saved version${report.versions === 1 ? '' : 's'}, none active` : 'Standard report · no saved versions';
  return [`Modified report · version ${report.active.version} active`, report.active.created ? `created ${report.active.created}` : '', report.active.description].filter(Boolean).join(' · ');
}

export const DETAILS_LIMIT = 4000;
export const NOT_AVAILABLE_NOTE = 'Not available on this site';

export function evaluateScreen(evidence: ScreenEvidence, seen: Set<string>, tested: Set<string>, timing: Timing = TIMING): Verdict {
  const fail: string[] = [], warn: string[] = [], details: string[] = [];
  if (evidence.redirectError) fail.push(evidence.redirectError);
  else if (evidence.landing === 'error') fail.push(isUiErrorUrl(evidence.landingUrl) && !/[?&](message|exceptionID)=/.test(evidence.landingUrl) ? UI_ERROR_NOTE : messageFromErrorUrl(evidence.landingUrl));
  if (evidence.trace.error !== undefined) details.push(`Trace not checked: ${evidence.trace.error}`);
  else {
    const findings = traceFindings(evidence.trace.incidents, evidence.screenId, seen, tested);
    fail.push(...findings.fail); warn.push(...findings.warn); details.push(...findings.details);
  }
  for (const error of evidence.httpErrors) {
    (error.fail ? fail : warn).push(error.text);
    details.push(`[${error.fail ? 'FAIL' : 'WARN'}] ${error.text}`);
  }
  if (evidence.timedOut) {
    const text = `Screen did not finish loading within ${timing.NAV_TIMEOUT_MS / 1000}s`;
    warn.push(text);
    if (evidence.landing === 'not-available') details.push(`[WARN] ${text}`);
  }
  const text = details.join('\n\n'), capped = text.length > DETAILS_LIMIT ? `${text.slice(0, DETAILS_LIMIT - 1)}…` : text;
  if (fail.length) return { status: 'FAIL', note: summarize(fail), details: capped };
  if (evidence.landing === 'not-available') return { status: 'NOT AVAILABLE', note: NOT_AVAILABLE_NOTE, details: capped };
  if (warn.length) return { status: 'WARN', note: summarize(warn), details: capped };
  return { status: 'PASS', note: '', details: capped };
}

// ---------- output ----------

function csvCell(value: string): string {
  // A leading =, +, - or @ would be run as a formula by a spreadsheet.
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
export function toCsv(results: TestResult[]): string {
  const rows = [['Screen ID', 'Title', 'Workspaces', 'Result', 'Message', 'Details', 'Report', 'Active version', 'Active version created', 'Active version description', 'Saved versions'],
    ...results.map(result => [result.id, result.title, result.workspaces.join('; '), result.status, result.note, result.details,
      !result.report ? '' : result.report.active ? 'Modified' : 'Standard', result.report?.active?.version ?? '', result.report?.active?.created ?? '', result.report?.active?.description ?? '', result.report?.versions ?? ''])];
  return rows.map(row => row.map(cell => csvCell(String(cell ?? ''))).join(',')).join('\r\n');
}
/** Every failed screen in full: what the panel shows when a result is opened, ready to paste into a ticket or an AI chat. */
export function formatFailures(results: TestResult[]): string {
  return results.filter(result => result.status === 'FAIL').map(result => [
    `## ${[result.id, result.title].filter(Boolean).join(' · ')}`,
    result.workspaces.length ? `Workspaces: ${result.workspaces.join('; ')}` : '',
    `Result: FAIL: ${result.note}`,
    result.report?.active ? `Report: ${reportLabel(result.report)}` : '',
    result.details ? `\n${result.details}` : ''
  ].filter(Boolean).join('\n')).join('\n\n');
}
/** One line saying how the run went, for context above the failures. */
export function formatRunSummary(results: Pick<TestResult, 'status'>[], total: number): string {
  const counts = countByStatus(results);
  const tested = results.length === total ? `${total} screens tested` : `${results.length} of ${total} screens tested so far`;
  return `${tested}: ${STATUSES.map(status => `${counts[status]} ${status}`).join(', ')}.`;
}
export function countByStatus(results: Pick<TestResult, 'status'>[]): Record<TestStatus, number> {
  const counts: Record<TestStatus, number> = { PASS: 0, WARN: 0, FAIL: 0, 'NOT AVAILABLE': 0 };
  for (const result of results) counts[result.status]++;
  return counts;
}

// ---------- baseline CSV comparison ----------

export interface BaselineEntry {
  id: string;
  title: string;
  status: TestStatus;
  note: string;
  modified: boolean;
  activeVersion: string;
}

export type DiffKind = 'regression' | 'fixed' | 'changed' | 'new' | 'unchanged';
export interface ResultDiff {
  kind: DiffKind;
  previousStatus?: TestStatus;
  label: string;
}
export interface RunDiff {
  byId: Map<string, ResultDiff>;
  regressions: number;
  fixed: number;
  changed: number;
  added: number;
  unchanged: number;
  missing: BaselineEntry[];
}

/** RFC 4180 CSV parser handling quoted fields, escaped quotes, embedded newlines and leading UTF-8 BOM. */
function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(cell => cell !== '')) rows.push(row);
      row = []; i++; continue;
    }
    field += ch; i++;
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some(cell => cell !== '')) rows.push(row);
  }
  return rows;
}

const stripFormulaPrefix = (value: string) => /^'[=+\-@]/.test(value) ? value.slice(1) : value;
const VALID_STATUSES = new Set<string>(STATUSES);

/**
 * Parses an Upgrade Test CSV previously saved by Export CSV. Returns null when the file does not
 * carry the expected `Screen ID` and `Result` header columns or has no usable rows.
 */
export function parseUpgradeCsv(text: string): BaselineEntry[] | null {
  const rows = parseCsvRows(text);
  if (rows.length < 2) return null;
  const header = rows[0].map(cell => cell.trim().toLowerCase());
  const idCol = header.indexOf('screen id');
  const statusCol = header.indexOf('result');
  if (idCol < 0 || statusCol < 0) return null;
  const titleCol = header.indexOf('title');
  const noteCol = header.indexOf('message');
  const reportCol = header.indexOf('report');
  const versionCol = header.indexOf('active version');

  const entries = new Map<string, BaselineEntry>();
  for (const row of rows.slice(1)) {
    const id = stripFormulaPrefix(row[idCol] || '').trim().toUpperCase();
    const status = stripFormulaPrefix(row[statusCol] || '').trim().toUpperCase();
    if (!SITE_MAP_SCREEN_ID.test(id) || !VALID_STATUSES.has(status)) continue;
    entries.set(id, {
      id,
      title: titleCol >= 0 ? stripFormulaPrefix(row[titleCol] || '').trim() : '',
      status: status as TestStatus,
      note: noteCol >= 0 ? stripFormulaPrefix(row[noteCol] || '').trim() : '',
      modified: reportCol >= 0 && stripFormulaPrefix(row[reportCol] || '').trim().toLowerCase() === 'modified',
      activeVersion: versionCol >= 0 ? stripFormulaPrefix(row[versionCol] || '').trim() : ''
    });
  }
  return entries.size ? [...entries.values()] : null;
}

/** Compares current Upgrade Test results against a baseline CSV run. */
export function diffRuns(current: TestResult[], baseline: BaselineEntry[]): RunDiff {
  const baseById = new Map(baseline.map(entry => [entry.id, entry]));
  const byId = new Map<string, ResultDiff>();
  const seen = new Set<string>();
  let regressions = 0, fixed = 0, changed = 0, added = 0, unchanged = 0;

  for (const item of current) {
    seen.add(item.id);
    const prev = baseById.get(item.id);
    if (!prev) {
      added++;
      byId.set(item.id, { kind: 'new', label: 'New' });
      continue;
    }
    const nowMod = isModifiedReport(item);
    const nowVer = item.report?.active ? String(item.report.active.version) : '';
    if (prev.status === item.status) {
      if (prev.modified !== nowMod || (nowMod && prev.activeVersion && prev.activeVersion !== nowVer)) {
        changed++;
        byId.set(item.id, { kind: 'changed', previousStatus: prev.status, label: prev.modified ? 'Report changed' : 'Newly modified' });
      } else {
        unchanged++;
        byId.set(item.id, { kind: 'unchanged', previousStatus: prev.status, label: '' });
      }
      continue;
    }
    const isRegression = item.status === 'FAIL' || (prev.status === 'PASS' && item.status === 'WARN');
    const isFixed = item.status === 'PASS' && (prev.status === 'FAIL' || prev.status === 'WARN');
    if (isRegression) {
      regressions++;
      byId.set(item.id, { kind: 'regression', previousStatus: prev.status, label: `Regression (was ${prev.status})` });
    } else if (isFixed) {
      fixed++;
      byId.set(item.id, { kind: 'fixed', previousStatus: prev.status, label: `Fixed (was ${prev.status})` });
    } else {
      changed++;
      byId.set(item.id, { kind: 'changed', previousStatus: prev.status, label: `Was ${prev.status}` });
    }
  }
  const missing = baseline.filter(entry => !seen.has(entry.id));
  return { byId, regressions, fixed, changed, added, unchanged, missing };
}

export function formatDiffSummary(fileName: string, diff: RunDiff): string {
  const parts = [
    diff.regressions ? `${diff.regressions} ${diff.regressions === 1 ? 'regression' : 'regressions'}` : '0 regressions',
    diff.fixed ? `${diff.fixed} fixed` : '',
    diff.changed ? `${diff.changed} changed` : '',
    diff.added ? `${diff.added} new` : '',
    diff.unchanged ? `${diff.unchanged} unchanged` : ''
  ].filter(Boolean);
  return `Compared with ${fileName}: ${parts.join(' · ')}`;
}
