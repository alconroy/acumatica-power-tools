import { describe, expect, it } from 'vitest';
import { buildSiteScreenUrl, buildTestScreenUrl, testSiteRoot } from '../../packages/core/src/links';
import {
  DETAILS_LIMIT, TIMING, classifyLanding, classifyTraceMessage, countByStatus, diffRuns, evaluateScreen, formatDiffSummary, formatFailures, formatRunSummary, isScreenRequest,
  isModifiedReport, messageFromErrorUrl, minimumRunSeconds, parseUpgradeCsv, reportLabel, settleDecision, summarize, summarizeReport, toCsv, traceFindings, type ScreenEvidence, type TestResult, type TraceIncident
} from '../../packages/core/src/upgrade-test';

const incident = (screenId: string, messages: Partial<TraceIncident['messages'][number]>[], extra: Partial<TraceIncident> = {}): TraceIncident => ({
  key: `${screenId}|${extra.key ?? Math.random()}`, screenId, requestType: 'Screen', command: '', issues: 0, ...extra,
  messages: messages.map(message => ({ eventType: 'Exception', exceptionType: '', message: '', stackTrace: '', ...message }))
});
const evidence = (overrides: Partial<ScreenEvidence> = {}): ScreenEvidence => ({
  screenId: 'SO301000', landing: 'ok', landingUrl: 'https://erp.example/ERP/(W(7))/Main?ScreenId=SO301000', redirectError: null, httpErrors: [], timedOut: false, trace: { incidents: [] }, ...overrides
});

describe('test URLs', () => {
  it('drop the operator’s (W(n)) window so the test tab gets its own', () => {
    expect(testSiteRoot('https://erp.example/ERP/(W(63))/Main?ScreenId=SO301000&OrderNbr=fictional')).toBe('https://erp.example/ERP/');
    expect(testSiteRoot('https://erp.example/(W(2))/Main')).toBe('https://erp.example/');
    expect(testSiteRoot('https://erp.example/ERP/Main?ScreenId=SO301000')).toBe('https://erp.example/ERP/');
    expect(testSiteRoot('https://erp.example/ERP/')).toBe('https://erp.example/ERP/');
    expect(buildTestScreenUrl('https://erp.example/ERP/(W(63))/Main?ScreenId=SO301000&OrderNbr=fictional', 'fs3001pl')).toBe('https://erp.example/ERP/Main?ScreenId=FS3001PL');
  });
  it('accept site map IDs the shared builder rejects, and still refuse anything else', () => {
    expect(buildTestScreenUrl('https://erp.example/ERP/Main', 'ABCD0001')).toBe('https://erp.example/ERP/Main?ScreenId=ABCD0001');
    expect(buildSiteScreenUrl('https://erp.example/ERP/Main', 'ABCD0001')).toBeNull();
    for (const bad of ['SO3010', 'SO301000&x=1', '../Main', '']) expect(buildTestScreenUrl('https://erp.example/ERP/Main', bad)).toBeNull();
    expect(() => buildTestScreenUrl('about:blank', 'SO301000')).toThrow();
  });
});

describe('settling', () => {
  const at = (now: number, lastActivity: number, inflight: { start: number; own: boolean }[] = []) => settleDecision({ completeAt: 0, lastActivity, inflight }, now);
  it('never finishes before the minimum, then waits for the network to go quiet', () => {
    expect(at(TIMING.SETTLE_MIN_MS - 1, 0)).toBe('wait');
    expect(at(TIMING.SETTLE_MIN_MS, 0)).toBe('finish');
    expect(at(3000, 3000 - TIMING.QUIET_MS + 1)).toBe('wait');
    expect(at(3000, 3000 - TIMING.QUIET_MS)).toBe('finish');
  });
  it('waits for the screen’s own request however slow, but not for a long-poll', () => {
    expect(at(40000, 0, [{ start: 100, own: true }])).toBe('wait');
    expect(at(5000, 0, [{ start: 100, own: false }])).toBe('wait');
    expect(at(100 + TIMING.LONG_REQUEST_MS, 0, [{ start: 100, own: false }])).toBe('finish');
    // Constant other traffic cannot hold a screen past the cap.
    expect(at(TIMING.SETTLE_MAX_MS, TIMING.SETTLE_MAX_MS, [{ start: TIMING.SETTLE_MAX_MS - 10, own: false }])).toBe('finish');
  });
  it('gives a lower bound for the run from the settle minimum and the gap', () => {
    expect(minimumRunSeconds(100)).toBe(240);
  });
});

describe('requests and landing', () => {
  it('treats documents, screen API calls and anything naming the screen as the screen’s own', () => {
    expect(isScreenRequest('main_frame', 'Main', 'SO301000')).toBe(true);
    expect(isScreenRequest('sub_frame', 'Pages/SO/x.aspx', 'SO301000')).toBe(true);
    expect(isScreenRequest('xmlhttprequest', 'ui/screen/GI000000', 'SO301000')).toBe(true);
    expect(isScreenRequest('xmlhttprequest', 'Pages/SO/so301000.aspx', 'SO301000')).toBe(true);
    expect(isScreenRequest('xmlhttprequest', 'apiweb/wikitooltip/GetSetting', 'SO301000')).toBe(false);
  });
  it('classifies where the tab ended up', () => {
    const origin = 'https://erp.example';
    expect(classifyLanding('https://erp.example/ERP/(W(7))/Main?ScreenId=SO301000', origin, false)).toBe('ok');
    expect(classifyLanding('https://erp.example/ERP/Frames/Error.aspx?exceptionID=1', origin, false)).toBe('error');
    expect(classifyLanding('https://erp.example/ERP/Scripts/Error/index.html', origin, false)).toBe('error');
    // Modern UI's own error page, seen on a live 2026 R1 site, has no message in its address.
    expect(classifyLanding('https://erp.example/ui/error', origin, false)).toBe('error');
    expect(classifyLanding('https://erp.example/ERP/(W(3))/ui/error?x=1', origin, false)).toBe('error');
    expect(classifyLanding('https://erp.example/ERP/ui/errors-list', origin, false)).toBe('ok');
    expect(classifyLanding('https://erp.example/ERP/Main?ScreenId=SO301000&returnUrl=ui/errorlog', origin, false)).toBe('ok');
    expect(classifyLanding('https://erp.example/ERP/Main?CompanyID=Live&ScreenId=00000000', origin, false)).toBe('not-available');
    expect(classifyLanding('https://erp.example/ERP/Frames/Default.aspx?ReturnUrl=ScreenId%3D00000000', origin, false)).toBe('not-available');
    expect(classifyLanding('https://erp.example/ERP/Frames/Login.aspx?ReturnUrl=x', origin, false)).toBe('signed-out');
    // Single sign-on sends the tab to another origin, whose address the extension cannot read.
    expect(classifyLanding(undefined, origin, false)).toBe('signed-out');
    expect(classifyLanding('https://login.example/authorize', origin, false)).toBe('signed-out');
    // After a timeout the navigation may not have committed, so the address is not evidence.
    expect(classifyLanding('about:blank', origin, true)).toBe('ok');
  });
  it('reads the message from an error address', () => {
    expect(messageFromErrorUrl('https://erp.example/Frames/Error.aspx?exceptionID=9&message=Boom+happened%21')).toBe('Boom happened!');
    expect(messageFromErrorUrl('https://erp.example/Frames/Error.aspx?exceptionID=9')).toBe('9');
    expect(messageFromErrorUrl('Error.aspx?message=Bad%20thing')).toBe('Bad thing');
    // A badly encoded message must not throw.
    expect(() => messageFromErrorUrl('https://erp.example/Frames/Error.aspx?message=%E0%A4%A')).not.toThrow();
    expect(messageFromErrorUrl('https://erp.example/Frames/Error.aspx?message=100%25%20done%')).toBe('100% done%');
  });
});

describe('trace classification and attribution', () => {
  it('fails broken-screen exceptions, ignores control flow and warns on anything unknown', () => {
    for (const type of ['Microsoft.Data.SqlClient.SqlException', 'System.Data.SqlClient.SqlException', 'PX.Data.PXDatabaseException', 'System.NullReferenceException', 'System.MissingMethodException', 'System.TypeLoadException', 'System.IO.FileLoadException', 'System.Collections.Generic.KeyNotFoundException', 'System.Reflection.TargetInvocationException']) {
      expect(`${type}: ${classifyTraceMessage({ exceptionType: type })}`).toBe(`${type}: FAIL`);
    }
    for (const type of ['PX.Data.PXRedirectRequiredException', 'PX.Data.PXRedirectToUrlException', 'PX.Data.PXReportRequiredException', 'PX.Data.PXDialogRequiredException', 'System.Threading.ThreadAbortException', 'System.OperationCanceledException', 'System.Threading.Tasks.TaskCanceledException']) {
      expect(`${type}: ${classifyTraceMessage({ exceptionType: type })}`).toBe(`${type}: null`);
    }
    expect(classifyTraceMessage({ exceptionType: 'PX.Data.PXSetPropertyException' })).toBe('WARN');
    expect(classifyTraceMessage({ exceptionType: '' })).toBe('WARN');
  });
  it('attributes each incident once and skips late requests of screens already tested', () => {
    const seen = new Set<string>(), tested = new Set(['AR301000']);
    const sql = { exceptionType: 'Microsoft.Data.SqlClient.SqlException', message: 'Operand data type\n nvarchar   is invalid.', stackTrace: 'at X' };
    const incidents = [incident('SO301000', [sql, sql], { key: 'a' }), incident('AR301000', [sql], { key: 'b' }), incident('GI000000', [sql], { key: 'c' })];
    const first = traceFindings(incidents, 'SO301000', seen, tested);
    expect(first.fail).toEqual(['Microsoft.Data.SqlClient.SqlException: Operand data type nvarchar is invalid. (x2)', 'Microsoft.Data.SqlClient.SqlException: Operand data type nvarchar is invalid. [GI000000]']);
    expect(first.details[0]).toBe('[FAIL] Microsoft.Data.SqlClient.SqlException: Operand data type nvarchar is invalid. (x2)\nRequest: SO301000 Screen\nat X');
    expect(traceFindings(incidents, 'SO302000', seen, tested)).toEqual({ fail: [], warn: [], details: [] });
  });
  it('lets the issues flag escalate a finding but never gate one', () => {
    const unknown = { exceptionType: 'PX.Data.PXException', message: 'Setup not entered' };
    expect(traceFindings([incident('SO301000', [unknown])], 'SO301000', new Set(), new Set()).warn).toHaveLength(1);
    expect(traceFindings([incident('SO301000', [unknown], { issues: 1 })], 'SO301000', new Set(), new Set()).fail).toEqual(['PX.Data.PXException: Setup not entered']);
    expect(traceFindings([incident('SO301000', [], { issues: 2, command: 'Save' })], 'SO301000', new Set(), new Set()).fail).toEqual(['Trace reports 2 issue(s) on SO301000 Screen Save']);
    // First-chance exceptions carry issues 0 and still fail.
    expect(traceFindings([incident('SO301000', [{ exceptionType: 'System.NullReferenceException', message: 'x' }])], 'SO301000', new Set(), new Set()).fail).toHaveLength(1);
  });
  it('shows three notes and counts the rest', () => {
    expect(summarize(['a', 'b', 'a', 'c', 'd', 'e'])).toBe('a | b | c | (+2 more)');
  });
});

describe('verdict', () => {
  const verdict = (overrides: Partial<ScreenEvidence>) => evaluateScreen(evidence(overrides), new Set(), new Set());
  const sql = incident('SO301000', [{ exceptionType: 'Microsoft.Data.SqlClient.SqlException', message: 'Bad SQL' }]);
  const odd = incident('SO301000', [{ exceptionType: 'PX.Data.PXSetPropertyException', message: 'Odd value' }]);
  it('orders FAIL, NOT AVAILABLE, WARN, PASS', () => {
    expect(verdict({})).toEqual({ status: 'PASS', note: '', details: '' });
    expect(verdict({ trace: { incidents: [odd] } }).status).toBe('WARN');
    expect(verdict({ landing: 'not-available' })).toMatchObject({ status: 'NOT AVAILABLE', note: 'Not available on this site' });
    expect(verdict({ landing: 'not-available', trace: { incidents: [sql] } })).toMatchObject({ status: 'FAIL', note: 'Microsoft.Data.SqlClient.SqlException: Bad SQL' });
    expect(verdict({ landing: 'error', landingUrl: 'https://erp.example/Frames/Error.aspx?message=Boom' })).toMatchObject({ status: 'FAIL', note: 'Boom' });
    expect(verdict({ landing: 'error', landingUrl: 'https://erp.example/Frames/Error.aspx?message=Later', redirectError: 'Seen on the network' }).note).toBe('Seen on the network');
    // The ui/error page names no cause, so the note says what was seen instead of repeating the address.
    expect(verdict({ landing: 'error', landingUrl: 'https://erp.example/ERP/ui/error' })).toMatchObject({ status: 'FAIL', note: 'Acumatica showed its error page (ui/error)' });
    expect(verdict({ landing: 'error', landingUrl: 'https://erp.example/ERP/ui/error?message=Told+why' }).note).toBe('Told why');
  });
  it('keeps warnings of an unavailable screen in the details only', () => {
    const result = verdict({ landing: 'not-available', timedOut: true, trace: { incidents: [odd] }, httpErrors: [{ fail: false, text: 'HTTP 503 on apiweb/x' }] });
    expect(result.status).toBe('NOT AVAILABLE');
    expect(result.note).toBe('Not available on this site');
    expect(result.details).toMatch(/\[WARN\] PX\.Data\.PXSetPropertyException: Odd value/);
    expect(result.details).toMatch(/\[WARN\] HTTP 503 on apiweb\/x/);
    expect(result.details).toMatch(/\[WARN\] Screen did not finish loading within 45s/);
  });
  it('passes with a note in the details when the trace could not be read, and warns on a timeout', () => {
    expect(verdict({ trace: { error: 'trace returned HTTP 401' } })).toEqual({ status: 'PASS', note: '', details: 'Trace not checked: trace returned HTTP 401' });
    expect(verdict({ timedOut: true })).toMatchObject({ status: 'WARN', note: 'Screen did not finish loading within 45s' });
    expect(verdict({ httpErrors: [{ fail: true, text: 'HTTP 500 on ui/screen/SO301000' }, { fail: false, text: 'HTTP 503 on apiweb/x' }] })).toMatchObject({ status: 'FAIL', note: 'HTTP 500 on ui/screen/SO301000' });
  });
  it('caps the details', () => {
    const big = incident('SO301000', [{ exceptionType: 'System.NullReferenceException', message: 'x', stackTrace: 'y'.repeat(9000) }]);
    const result = verdict({ trace: { incidents: [big] } });
    expect(result.details).toHaveLength(DETAILS_LIMIT);
    expect(result.details.endsWith('…')).toBe(true);
  });
});

describe('output', () => {
  const results: TestResult[] = [
    { id: 'SO301000', title: 'Sales "Orders"', workspaces: ['Sales Orders', 'Favorites'], status: 'FAIL', note: '=cmd|x', details: 'line 1\nline 2' },
    { id: 'AR301000', title: 'Invoices', workspaces: ['Receivables'], status: 'PASS', note: '', details: '' },
    { id: 'AM0019DB', title: '', workspaces: ['Not in a workspace'], status: 'NOT AVAILABLE', note: 'Not available on this site', details: '-1 rows' }
  ];
  it('writes a quoted CSV that a spreadsheet will not run as formulas', () => {
    expect(toCsv(results).split('\r\n')).toEqual([
      '"Screen ID","Title","Workspaces","Result","Message","Details","Report","Active version","Active version created","Active version description","Saved versions"',
      '"SO301000","Sales ""Orders""","Sales Orders; Favorites","FAIL","\'=cmd|x","line 1\nline 2","","","","",""',
      '"AR301000","Invoices","Receivables","PASS","","","","","","",""',
      '"AM0019DB","","Not in a workspace","NOT AVAILABLE","Not available on this site","\'-1 rows","","","","",""'
    ].join('\r\n').split('\r\n'));
  });
  it('copies each failure in full, with its workspaces, message and details, and counts each status', () => {
    expect(formatFailures(results)).toBe('## SO301000 · Sales "Orders"\nWorkspaces: Sales Orders; Favorites\nResult: FAIL: =cmd|x\n\nline 1\nline 2');
    expect(countByStatus(results)).toEqual({ PASS: 1, WARN: 0, FAIL: 1, 'NOT AVAILABLE': 1 });
    const two = formatFailures([
      { id: 'EP4041PL', title: 'Events', workspaces: ['Time and Expenses'], status: 'FAIL', note: 'System.IndexOutOfRangeException: Index was outside the bounds of the array. (x2)',
        details: '[FAIL] System.IndexOutOfRangeException: Index was outside the bounds of the array. (x2)\nRequest: EP4041PL Screen\nat Fictional.Graph.Method()' },
      { id: 'AR301000', title: 'Invoices', workspaces: [], status: 'PASS', note: '', details: '' },
      { id: 'ABCD0001', title: '', workspaces: [], status: 'FAIL', note: 'Boom', details: '' }
    ]);
    expect(two).toBe([
      '## EP4041PL · Events', 'Workspaces: Time and Expenses', 'Result: FAIL: System.IndexOutOfRangeException: Index was outside the bounds of the array. (x2)', '',
      '[FAIL] System.IndexOutOfRangeException: Index was outside the bounds of the array. (x2)', 'Request: EP4041PL Screen', 'at Fictional.Graph.Method()', '',
      '## ABCD0001', 'Result: FAIL: Boom'
    ].join('\n'));
    expect(formatFailures([results[1]])).toBe('');
  });
  it('summarises a finished and an unfinished run in one line', () => {
    expect(formatRunSummary(results, 3)).toBe('3 screens tested: 1 PASS, 0 WARN, 1 FAIL, 1 NOT AVAILABLE.');
    expect(formatRunSummary(results, 96)).toBe('3 of 96 screens tested so far: 1 PASS, 0 WARN, 1 FAIL, 1 NOT AVAILABLE.');
  });
});

describe('modified reports', () => {
  const versions = [{ version: 1, active: false, created: '2026-06-24', description: 'First draft' }, { version: 28, active: true, created: '2026-10-15', description: 'Logo moved' }, { version: 3, active: false, created: '', description: '' }];
  it('summarises a version list, taking the active version as the one in use', () => {
    expect(summarizeReport({ found: true, versions })).toEqual({ versions: 3, active: { version: 28, created: '2026-10-15', description: 'Logo moved' } });
    expect(summarizeReport({ found: true, versions: versions.map(row => ({ ...row, active: false })) })).toEqual({ versions: 3, active: null });
    expect(summarizeReport({ found: true, versions: [] })).toEqual({ versions: 0, active: null });
    // Two active rows should not happen; the higher version wins rather than the first seen.
    expect(summarizeReport({ found: true, versions: [{ version: 2, active: true }, { version: 5, active: true }, null, { version: 'x', active: true }] })).toEqual({ versions: 2, active: { version: 5, created: '', description: '' } });
  });
  it('never turns an unread list into "not modified"', () => {
    for (const unread of [null, undefined, {}, { found: false, versions: [] }, { found: true }, { found: 'yes', versions: [] }, 'text']) expect(summarizeReport(unread)).toBeNull();
    expect(isModifiedReport({})).toBe(false);
    expect(isModifiedReport({ report: { versions: 3, active: null } })).toBe(false);
    expect(isModifiedReport({ report: { versions: 3, active: { version: 3, created: '', description: '' } } })).toBe(true);
  });
  it('labels modified, saved-but-inactive and standard reports', () => {
    expect(reportLabel({ versions: 28, active: { version: 28, created: '2026-10-15', description: 'Logo moved' } })).toBe('Modified report · version 28 active · created 2026-10-15 · Logo moved');
    expect(reportLabel({ versions: 2, active: { version: 2, created: '', description: '' } })).toBe('Modified report · version 2 active');
    expect(reportLabel({ versions: 3, active: null })).toBe('Standard report in use · 3 saved versions, none active');
    expect(reportLabel({ versions: 1, active: null })).toBe('Standard report in use · 1 saved version, none active');
    expect(reportLabel({ versions: 0, active: null })).toBe('Standard report · no saved versions');
  });
  it('carries the report columns into the CSV and names the version in a copied failure', () => {
    const modified: TestResult = { id: 'AR641000', title: 'Invoice/Memo', workspaces: ['Receivables'], status: 'FAIL', note: 'Boom', details: 'stack', report: { versions: 28, active: { version: 28, created: '2026-10-15', description: '=Logo "moved"' } } };
    const standard: TestResult = { id: 'GL632000', title: 'Trial Balance', workspaces: [], status: 'PASS', note: '', details: '', report: { versions: 0, active: null } };
    const lines = toCsv([modified, standard]).split('\r\n');
    expect(lines[1]).toBe('"AR641000","Invoice/Memo","Receivables","FAIL","Boom","stack","Modified","28","2026-10-15","\'=Logo ""moved""","28"');
    expect(lines[2]).toBe('"GL632000","Trial Balance","","PASS","","","Standard","","","","0"');
    expect(formatFailures([modified, standard])).toBe('## AR641000 · Invoice/Memo\nWorkspaces: Receivables\nResult: FAIL: Boom\nReport: Modified report · version 28 active · created 2026-10-15 · =Logo "moved"\n\nstack');
  });
});

describe('baseline CSV parsing and run comparison', () => {
  it('parses an exported Upgrade Test CSV (with BOM, quoted fields and formula guards) and rejects non-matching files', () => {
    const csv = '\uFEFF' + toCsv([
      { id: 'SO301000', title: '=Sales "Orders"', workspaces: ['Sales'], status: 'PASS', note: '', details: '' },
      { id: 'SO302000', title: 'Shipments', workspaces: ['Sales'], status: 'FAIL', note: 'Old error\nline 2', details: 'trace' },
      { id: 'AR641000', title: 'Invoice', workspaces: ['Receivables'], status: 'PASS', note: '', details: '', report: { versions: 4, active: { version: 4, created: '2026-10-01', description: '' } } }
    ]);
    const parsed = parseUpgradeCsv(csv);
    expect(parsed).toEqual([
      { id: 'SO301000', title: '=Sales "Orders"', status: 'PASS', note: '', modified: false, activeVersion: '' },
      { id: 'SO302000', title: 'Shipments', status: 'FAIL', note: 'Old error\nline 2', modified: false, activeVersion: '' },
      { id: 'AR641000', title: 'Invoice', status: 'PASS', note: '', modified: true, activeVersion: '4' }
    ]);
    expect(parseUpgradeCsv('Name,Value\nfoo,bar')).toBeNull();
    expect(parseUpgradeCsv('')).toBeNull();
  });

  it('classifies regressions, fixes, report changes, new screens and missing baseline entries', () => {
    const baseline = parseUpgradeCsv(toCsv([
      { id: 'SO301000', title: 'Sales Orders', workspaces: [], status: 'PASS', note: '', details: '' },
      { id: 'SO302000', title: 'Shipments', workspaces: [], status: 'FAIL', note: 'Old', details: '' },
      { id: 'AR641000', title: 'Invoice', workspaces: [], status: 'PASS', note: '', details: '', report: { versions: 1, active: null } },
      { id: 'GL401000', title: 'Account Summary', workspaces: [], status: 'PASS', note: '', details: '' },
      { id: 'CM301000', title: 'Old Screen', workspaces: [], status: 'PASS', note: '', details: '' }
    ]))!;
    const current: TestResult[] = [
      { id: 'SO301000', title: 'Sales Orders', workspaces: [], status: 'FAIL', note: 'SqlException', details: '' },
      { id: 'SO302000', title: 'Shipments', workspaces: [], status: 'PASS', note: '', details: '' },
      { id: 'AR641000', title: 'Invoice', workspaces: [], status: 'PASS', note: '', details: '', report: { versions: 2, active: { version: 2, created: '2026-12-01', description: '' } } },
      { id: 'GL401000', title: 'Account Summary', workspaces: [], status: 'PASS', note: '', details: '' },
      { id: 'FS3001PL', title: 'Service Orders', workspaces: [], status: 'PASS', note: '', details: '' }
    ];
    const diff = diffRuns(current, baseline);
    expect(diff.regressions).toBe(1);
    expect(diff.fixed).toBe(1);
    expect(diff.changed).toBe(1);
    expect(diff.added).toBe(1);
    expect(diff.unchanged).toBe(1);
    expect(diff.missing.map(e => e.id)).toEqual(['CM301000']);
    expect(diff.byId.get('SO301000')).toEqual({ kind: 'regression', previousStatus: 'PASS', label: 'Regression (was PASS)' });
    expect(diff.byId.get('SO302000')).toEqual({ kind: 'fixed', previousStatus: 'FAIL', label: 'Fixed (was FAIL)' });
    expect(diff.byId.get('AR641000')).toEqual({ kind: 'changed', previousStatus: 'PASS', label: 'Newly modified' });
    expect(diff.byId.get('FS3001PL')).toEqual({ kind: 'new', label: 'New' });
    expect(formatDiffSummary('before.csv', diff)).toBe('Compared with before.csv: 1 regression · 1 fixed · 1 changed · 1 new · 1 unchanged');
  });
});
