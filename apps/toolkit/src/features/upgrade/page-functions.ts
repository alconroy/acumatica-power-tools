// Functions injected into the Acumatica page with chrome.scripting.executeScript({ func }).
// The browser serialises each one with toString(), so every function here must be fully
// self-contained: no imports, no helpers defined outside its own body, no captured variables.
// A unit test rebuilds each from its source text to prove it.

/** The address of the frame it runs in. */
export function frameHref(): string {
  return location.href;
}

export interface RawSiteMap {
  found: boolean;
  error?: string;
  workspaces: { id: string; title: string; screens: { screenId: string; title: string; kind: string }[] }[];
  unassigned: { screenId: string; title: string; kind: string }[];
}

/**
 * The site map the Main page already holds in `window.__siteMap`, or, when `fetchUrl` is given,
 * the same document requested from `frameset/sitemap`. Returns Screen IDs, titles and whether an
 * entry opens the Generic Inquiry page or the report form. That is decided here, from the entry's
 * own address, so the address itself never leaves the page.
 */
export async function readSiteMap(fetchUrl: string | null): Promise<RawSiteMap> {
  const text = (value: unknown) => (value == null ? '' : String(value)).slice(0, 200);
  const screens = (list: unknown) => (Array.isArray(list) ? list : []).map(screen => ({ screenId: text(screen?.screenID), title: text(screen?.title), kind: /genericinquiry/i.test(text(screen?.url)) ? 'inquiry' : /reportscreen\.html/i.test(text(screen?.url)) ? 'report' : '' }));
  const groups = (list: unknown) => (Array.isArray(list) ? list : []).flatMap(group => screens(group?.screens));
  const empty = (error?: string): RawSiteMap => ({ found: false, workspaces: [], unassigned: [], ...(error ? { error } : {}) });
  let data: any;
  if (fetchUrl) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(fetchUrl, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json' } });
      if (response.redirected) return empty('the site map request was redirected, so the session may have ended');
      if (!response.ok) return empty(`the site map request returned HTTP ${response.status}`);
      if (!(response.headers.get('content-type') || '').includes('application/json')) return empty('the site map request did not return JSON');
      data = await response.json();
    } catch (error) {
      return empty(`the site map request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  } else {
    data = (window as any).__siteMap;
  }
  if (!data || !Array.isArray(data.workspaces)) return empty();
  return {
    found: true,
    workspaces: data.workspaces.map((workspace: any) => ({ id: text(workspace?.workspaceID), title: text(workspace?.title), screens: groups(workspace?.subcategories) })),
    unassigned: groups(data.unassignedScreens)
  };
}

export interface RawReportVersions {
  found: boolean;
  versions: { version: number; active: boolean; created: string; description: string }[];
}

/**
 * The saved versions a report form already holds in its `ReportVersion` view (the rows of its
 * Versions tab). Runs inside the report form's own frame, makes no request and changes nothing.
 * `found` is false when the page has no such view, for example a Classic report form.
 */
export function readReportVersions(): RawReportVersions {
  const value = (field: any) => (field && typeof field === 'object' && 'value' in field ? field.value : field);
  for (const element of document.querySelectorAll('*')) {
    try {
      const controllers = (element as any).au;
      if (!controllers) continue;
      for (const controller of Object.values(controllers) as any[]) {
        const viewModel = controller && controller.viewModel;
        const view = viewModel && (viewModel.ReportVersion || (viewModel.screen && viewModel.screen.ReportVersion));
        if (!view || !Array.isArray(view.records)) continue;
        return {
          found: true,
          versions: view.records.map((record: any) => {
            const created = value(record.DateCreated), time = created instanceof Date ? created : new Date(created);
            return {
              version: Number(value(record.Version)),
              active: value(record.IsActive) === true,
              created: created == null || isNaN(time.getTime()) ? '' : time.toISOString().slice(0, 10),
              description: String(value(record.Description) ?? '').slice(0, 200)
            };
          })
        };
      }
    } catch { /* an element whose controller cannot be read is not the report form */ }
  }
  return { found: false, versions: [] };
}

export interface RawTrace {
  error?: string;
  incidents?: { key: string; screenId: string; requestType: string; command: string; issues: number; messages: { eventType: string; exceptionType: string; message: string; stackTrace: string }[] }[];
}

/**
 * Reads the Acumatica trace the way the trace page does: one JSON document from
 * `<site root>/apiweb/telemetry`. It runs inside the tested tab so the request carries the tab's
 * `(W(n))` window. Returns only what the checks need: the trace also holds SQL samples for every
 * recent request and can run to several megabytes.
 */
export async function fetchTelemetry(url: string): Promise<RawTrace> {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
  const text = (value: unknown) => (value == null ? '' : String(value));
  try {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json,text/html', 'X-Requested-With': 'Fetch' } });
    if (response.redirected) return { error: 'trace redirected to login' };
    if (!response.ok) return { error: `trace returned HTTP ${response.status}` };
    if (!(response.headers.get('content-type') || '').includes('application/json')) return { error: 'trace did not return JSON' };
    const data = await response.json();
    return {
      incidents: (data.incidents || []).map((incident: any) => ({
        key: [incident.screenId, incident.requestType, incident.command, incident.startTime, incident.duration].map(text).join('|'),
        screenId: text(incident.screenId),
        requestType: text(incident.requestType),
        command: text(incident.command),
        issues: Number(incident.issues) || 0,
        messages: (incident.messages || [])
          .filter((message: any) => message.exceptionType || /^(error|fatal|critical)$/i.test(text(message.eventType)))
          .map((message: any) => ({
            eventType: text(message.eventType),
            exceptionType: text(message.exceptionType).trim(),
            message: text(message.message).slice(0, 4000),
            stackTrace: text(message.stackTrace).split('\n').slice(0, 60).join('\n')
          }))
      }))
    };
  } catch (error) {
    return { error: `trace read failed: ${error instanceof Error && error.message ? error.message : String(error)}` };
  } finally {
    clearTimeout(timer);
  }
}
