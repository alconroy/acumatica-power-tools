// Pure logic for the Customizations tab: an inventory of names read from a customization package's
// project.xml, plus multi-package conflict and cross-package coverage analysis. Only names leave
// this module. Source, markup, scripts, workflow definitions, inquiry queries, dashboard configs
// and report definitions are never read into the result.
import { SITE_MAP_SCREEN_ID } from './screens';

/** The three kinds of name a workflow line can carry, so a reader can be shown them in different colours. */
export type PartKind = 'action' | 'field' | 'workflow';
/** A run of a line's text; `kind` is set on the run that names an action, a field or a workflow. */
export interface InventorySegment { text: string; kind?: PartKind }
export interface InventoryEntry {
  name: string; note?: string; children?: string[];
  /** Present on workflow entries only: each child line as runs. Joined, the runs of line i are exactly `children[i]`. */
  segments?: InventorySegment[][];
  /** Present on workflow entries only: the same new and modified parts as data, for a caller that writes its own sentences. */
  workflow?: WorkflowDetail;
}
/** `type` and `window` are the platform's labels, or empty; `window` is given only where the action opens something. */
export interface WorkflowActionDetail { name: string; caption: string; change: 'new' | 'modified'; inactive: boolean; typeCode: string; type: string; destination: string; window: string }
export interface WorkflowFieldDetail { name: string; object: string; caption: string }
/** `changes` names each new or modified record inside a modified workflow, for example "state H, action createPurchaseOrder (new)". */
export interface WorkflowChangeDetail { id: string; description: string; change: 'new' | 'modified'; inactive: boolean; changes: string[] }
export interface WorkflowDetail { actions: WorkflowActionDetail[]; fields: WorkflowFieldDetail[]; workflows: WorkflowChangeDetail[] }
export interface InventoryGroup {
  id: string; title: string;
  /** Entries after merging, including any beyond the ones listed. */
  count: number;
  entries: InventoryEntry[];
  /** A sentence shown under the title, saying how the group was worked out. */
  hint?: string;
}
export interface ProjectInventory {
  productVersion: string; description: string; level: string;
  /** True when the package's Info item marks it as an ISV solution. */
  isv: boolean;
  groups: InventoryGroup[];
  /** Root items the mapping does not know, by their own element name. */
  other: { element: string; count: number }[];
  /**
   * Classic pages against Modern UI screens, matched by name inside this package. Its count is the number
   * found on one side only. Null when the package has neither a Classic page nor a Modern UI screen.
   */
  coverage: InventoryGroup | null;
}

export const NO_NAME = '(no name)';
export const NAME_LIMIT = 200;
export const ENTRY_LIMIT = 500;

/** Group order, titles and the words used in the one-line summary. */
const GROUPS: readonly (readonly [id: string, title: string, one: string, many: string])[] = [
  ['pages', 'Customized Classic pages', 'Classic page', 'Classic pages'],
  ['modern', 'Modern UI screens', 'Modern UI screen', 'Modern UI screens'],
  ['automation', 'Workflows and automation', 'workflow item', 'workflow items'],
  ['code', 'Code items', 'code item', 'code items'],
  ['dacs', 'Data access classes', 'data access class', 'data access classes'],
  ['tables', 'Table changes', 'table change', 'table changes'],
  ['sql', 'Database scripts', 'database script', 'database scripts'],
  ['mobile', 'Mobile app screens', 'mobile app screen', 'mobile app screens'],
  ['sitemap', 'Site map', 'site map entry', 'site map entries'],
  ['inquiries', 'Generic inquiries', 'generic inquiry', 'generic inquiries'],
  ['dashboards', 'Dashboards', 'dashboard', 'dashboards'],
  ['rights', 'Access rights', 'access rights entry', 'access rights entries'],
  ['bpevents', 'Business events', 'business event', 'business events'],
  ['filters', 'Shared filters', 'shared filter', 'shared filters'],
  ['push', 'Push notifications', 'push notification', 'push notifications'],
  ['webhooks', 'Webhooks', 'webhook', 'webhooks'],
  ['endpoints', 'Web service endpoints', 'web service endpoint', 'web service endpoints'],
  ['scenarios', 'Import & export scenarios', 'import/export scenario', 'import/export scenarios'],
  ['reports', 'Reports', 'report', 'reports'],
  ['wiki', 'Wiki articles', 'wiki article', 'wiki articles'],
  ['files', 'Files', 'file', 'files']
];

const cut = (text: string) => text.length > NAME_LIMIT ? text.slice(0, NAME_LIMIT) : text;
/** The attribute exactly as the file gives it, or the fixed placeholder; never a guessed name. */
const named = (element: Element, attribute: string) => cut(element.getAttribute(attribute) || NO_NAME);
const kids = (element: Element, name?: string) => Array.from(element.children).filter(child => !name || child.nodeName === name);
/** True when the item carries the named part as an attribute, a child element, or a `<CDATA name="...">` child. Its value is not read. */
const has = (element: Element, name: string) => element.hasAttribute(name) || kids(element).some(child => child.nodeName === name || (child.nodeName === 'CDATA' && child.getAttribute('name') === name));
/** Follows one path of element names, such as data-set/data/SiteMap/row, through direct children only. */
function descend(element: Element, path: string[]): Element[] {
  return path.reduce<Element[]>((level, name) => level.flatMap(parent => kids(parent, name)), [element]);
}

/** A child line: plain text, or runs when parts of it name an action, a field or a workflow. */
type Line = string | InventorySegment[];
const lineText = (line: Line) => typeof line === 'string' ? line : line.map(run => run.text).join('');
const run = (text: string, kind?: PartKind): InventorySegment => kind ? { text, kind } : { text };
/** Drops empty runs and cuts the line to the name limit, run by run. */
function cutLine(runs: InventorySegment[]): InventorySegment[] {
  const kept: InventorySegment[] = []; let room = NAME_LIMIT;
  for (const part of runs) {
    if (!part.text || room <= 0) continue;
    kept.push(part.text.length > room ? { ...part, text: part.text.slice(0, room) } : part);
    room -= part.text.length;
  }
  return kept;
}

interface Building { notes: string[]; children: { text: string; runs?: InventorySegment[] }[] }
class Group {
  private readonly entries = new Map<string, Building>();
  /** Items of one name are one entry: their children are combined and their distinct notes joined. */
  add(name: string, notes: (string | null | undefined | false)[] = [], children: Line[] = []) {
    const entry = this.entries.get(name) ?? { notes: [], children: [] };
    for (const note of notes) if (note && !entry.notes.includes(cut(note))) entry.notes.push(cut(note));
    for (const child of children) {
      const text = lineText(child);
      if (!entry.children.some(other => other.text === text)) entry.children.push(typeof child === 'string' ? { text } : { text, runs: child });
    }
    this.entries.set(name, entry);
  }
  result(id: string, title: string): InventoryGroup | null {
    if (!this.entries.size) return null;
    const entries: InventoryEntry[] = [];
    for (const [name, built] of this.entries) {
      if (entries.length === ENTRY_LIMIT) break;
      const entry: InventoryEntry = { name };
      if (built.notes.length) entry.note = built.notes.join(', ');
      if (built.children.length) {
        const shown = built.children.slice(0, ENTRY_LIMIT);
        if (built.children.length > ENTRY_LIMIT) shown.push({ text: `and ${built.children.length - ENTRY_LIMIT} more` });
        entry.children = shown.map(child => child.text);
        if (shown.some(child => child.runs)) entry.segments = shown.map(child => child.runs ?? [{ text: child.text }]);
      }
      entries.push(entry);
    }
    return { id, title, count: this.entries.size, entries };
  }
}

/** Returns null when the document is not a customization project (a parser error, or another root element). */
export function inventoryFromProject(doc: Document): ProjectInventory | null {
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'Customization') return null;
  const groups = new Map(GROUPS.map(([id]) => [id, new Group()]));
  const group = (id: string) => groups.get(id)!;
  const other = new Map<string, number>();
  // Modern UI files are counted per screen before they become entries.
  const screens = new Map<string, { files: number; extensions: boolean }>();
  // A screen's workflow items are gathered first, so two items for one screen give one entry with one set of counts.
  const automation = new Map<string, ScreenWorkflow>(), details = new Map<string, WorkflowDetail>();
  let isv = false;
  // Classic pages and Modern UI screens by lower-case name, each keeping the first spelling the file gives.
  const classic = new Map<string, string>(), modern = new Map<string, string>();
  const classicPage = (path: string | null) => {
    const name = path && /\.aspx$/i.test(path) ? pageName(path) : '';
    if (name && !classic.has(name)) classic.set(name, cut(path!));
  };

  for (const item of kids(root)) {
    const type = item.nodeName;
    if (type === 'Info') { if (item.getAttribute('IsISV') === 'True') isv = true; }
    else if (type === 'Page') { group('pages').add(named(item, 'path')); classicPage(item.getAttribute('path')); }
    else if (type === 'PerTenantFile') {
      const screenId = item.getAttribute('ScreenId'), path = item.getAttribute('AppRelativePath') || '';
      if (!screenId) group('modern').add(cut(path || NO_NAME));
      else {
        const screen = screens.get(cut(screenId)) ?? { files: 0, extensions: false };
        screen.files++; if (/(^|[\\/])extensions[\\/]/i.test(path)) screen.extensions = true;
        screens.set(cut(screenId), screen);
        if (!modern.has(screenId.toLowerCase())) modern.set(screenId.toLowerCase(), cut(screenId));
      }
    }
    else if (type === 'Automation') {
      const screen = named(item, 'screen'), found = automation.get(screen) ?? { actions: [], fields: [], fieldDetails: [], workflows: [], categories: [], unchanged: { actions: 0, workflows: 0 }, others: [] };
      for (const part of kids(item)) {
        if (part.nodeName === 'Actions') {
          for (const action of kids(part, 'Action')) { const change = changeOf(action, true); if (change) { const detail = actionDetail(action, change); found.actions.push({ change, lines: [actionLine(detail)], action: detail }); } else found.unchanged.actions++; }
          for (const category of kids(part, 'Category')) { const change = changeOf(category, true); if (change) found.categories.push(change); }
        }
        else if (part.nodeName === 'Fields') for (const field of kids(part, 'Field')) {
          found.fields.push(cutLine([run(`Field: ${named(field, 'FieldName')}`, 'field'), run(`${bracketed(field.getAttribute('ObjectName'))}${quoted(field.getAttribute('DisplayName'))}`)]));
          found.fieldDetails.push({ name: named(field, 'FieldName'), object: cut(field.getAttribute('ObjectName') || ''), caption: cut(field.getAttribute('DisplayName') || '') });
        }
        else if (part.nodeName === 'WorkflowContainer') for (const workflow of kids(part, 'Workflow')) { const change = changeOf(workflow, true); if (change) {
          const lines = workflowLines(workflow, change), id = named(workflow, 'WorkflowID');
          found.workflows.push({ change, lines, workflow: { id, description: cut(workflow.getAttribute('Description') || ''), change, inactive: workflow.getAttribute('IsActive') === 'False', changes: lines.slice(1).map(line => lineText(line).replace(`Workflow ${id}: `, '')) } });
        } else found.unchanged.workflows++; }
        else found.others.push(part.nodeName);
      }
      automation.set(screen, found);
    }
    else if (type === 'Graph') group('code').add(named(item, 'ClassName'), [item.getAttribute('FileType'), item.getAttribute('IsNew') === 'True' && 'new']);
    else if (type === 'DAC') group('dacs').add(named(item, 'type'), [], kids(item, 'Field').map(field => cut(withType(named(field, 'FieldName'), field.getAttribute('TypeName')))));
    else if (type === 'Table') group('tables').add(named(item, 'TableName'), [], kids(item, 'Column').map(column =>
      cut(withType(named(column, 'ColumnName'), column.getAttribute('ColumnType')) + (column.getAttribute('IsNewColumn') === 'True' ? ', new' : ''))));
    else if (type === 'Sql') group('sql').add(named(item, 'TableName'), [has(item, 'TableSchemaXml') && 'table definition', has(item, 'CustomScript') && 'script']);
    else if (type === 'MobileSiteMap') group('mobile').add(named(item, 'ScreenID'), [item.getAttribute('Type')]);
    else if (type === 'SiteMapNode') {
      const rows = descend(item, ['data-set', 'data', 'SiteMap', 'row']);
      const workspaces = descend(item, ['data-set', 'data', 'MUIWorkspace', 'row']).map(row => row.getAttribute('Title')).filter(Boolean);
      for (const row of rows) group('sitemap').add(cut(withType(named(row, 'Title'), row.getAttribute('ScreenID'))));
      if (workspaces.length) group('sitemap').add(cut('Workspaces: ' + [...new Set(workspaces)].join(', ')));
      if (!rows.length && !workspaces.length) group('sitemap').add(NO_NAME);
    }
    else if (type === 'GenericInquiryScreen') {
      const designs = descend(item, ['data-set', 'data', 'GIDesign', 'row']);
      const siteMapIds = descend(item, ['data-set', 'data', 'SiteMap', 'row']).map(row => row.getAttribute('ScreenID')).filter(Boolean);
      if (designs.length) {
        designs.forEach((row, index) => group('inquiries').add(cut(withType(named(row, 'Name'), row.getAttribute('ScreenID') || siteMapIds[index] || (designs.length === 1 ? siteMapIds[0] : null) || null))));
      } else if (siteMapIds.length) {
        for (const id of siteMapIds) group('inquiries').add(cut(id!));
      } else {
        group('inquiries').add(named(item, 'Name'));
      }
    }
    else if (type === 'Dashboard' || type === 'DashboardV2') {
      const rows = descend(item, ['data-set', 'data', 'Dashboard', 'row']);
      const siteMapRows = descend(item, ['data-set', 'data', 'SiteMap', 'row']);
      if (rows.length) {
        rows.forEach((row, index) => group('dashboards').add(cut(withType(named(row, 'Name'), row.getAttribute('ScreenID') || siteMapRows[index]?.getAttribute('ScreenID') || (rows.length === 1 ? siteMapRows[0]?.getAttribute('ScreenID') : null) || null))));
      } else if (siteMapRows.length) {
        for (const row of siteMapRows) group('dashboards').add(cut(withType(named(row, 'Title'), row.getAttribute('ScreenID'))));
      } else {
        group('dashboards').add(named(item, 'Name'));
      }
    }
    else if (type === 'ScreenWithRights') {
      const siteMapRows = descend(item, ['data-set', 'data', 'SiteMap', 'row']);
      const roleGraphIds = [...new Set(descend(item, ['data-set', 'data', 'RolesInGraph', 'row']).map(row => row.getAttribute('ScreenID')).filter(Boolean))];
      const mergeRule = item.getAttribute('MergeRule');
      if (siteMapRows.length) {
        for (const row of siteMapRows) group('rights').add(cut(withType(named(row, 'Title'), row.getAttribute('ScreenID'))), [mergeRule]);
      } else if (roleGraphIds.length) {
        for (const id of roleGraphIds) group('rights').add(cut(id!), [mergeRule]);
      } else {
        group('rights').add(named(item, 'ScreenID'), [mergeRule]);
      }
    }
    else if (type === 'BpEvent') {
      const rows = descend(item, ['data-set', 'data', 'BPEvent', 'row']);
      if (rows.length) {
        for (const row of rows) group('bpevents').add(cut(withType(named(row, 'Name'), row.getAttribute('ScreenID'))), [row.getAttribute('Active') === 'False' && 'inactive']);
      } else {
        group('bpevents').add(named(item, 'Name'));
      }
    }
    else if (type === 'SharedFilter') {
      const rows = descend(item, ['data-set', 'data', 'FilterHeader', 'row']);
      if (rows.length) {
        for (const row of rows) group('filters').add(cut(withType(named(row, 'FilterName'), row.getAttribute('ScreenID'))));
      } else {
        group('filters').add(named(item, 'Name'));
      }
    }
    else if (type === 'PushNotification') {
      // Names and destination type only — never read Address or HeaderValue.
      const rows = descend(item, ['data-set', 'data', 'PushNotificationsHook', 'row']);
      if (rows.length) {
        for (const row of rows) group('push').add(named(row, 'Name'), [row.getAttribute('Type'), row.getAttribute('Active') === 'False' && 'inactive']);
      } else {
        group('push').add(named(item, 'Name'));
      }
    }
    else if (type === 'Webhook' || type === 'WebHook') {
      const rows = descend(item, ['data-set', 'data', 'WebHook', 'row']);
      if (rows.length) {
        for (const row of rows) group('webhooks').add(named(row, 'Name'));
      } else {
        group('webhooks').add(named(item, 'Name'));
      }
    }
    else if (type === 'EntityEndpoint') {
      const endpoints = kids(item, 'Endpoint');
      const rows = descend(item, ['data-set', 'data', 'EntityEndpoint', 'row']);
      if (endpoints.length) {
        for (const ep of endpoints) group('endpoints').add(cut(withType(named(ep, 'name'), ep.getAttribute('version'))));
      } else if (rows.length) {
        for (const row of rows) group('endpoints').add(cut(withType(named(row, 'InterfaceName'), row.getAttribute('GateVersion'))));
      } else {
        group('endpoints').add(cut(withType(named(item, 'name'), item.getAttribute('version'))));
      }
    }
    else if (type === 'XportScenario') {
      const rows = descend(item, ['data-set', 'data', 'SYMapping', 'row']);
      if (rows.length) {
        for (const row of rows) {
          const kind = row.getAttribute('MappingType') === 'I' ? 'import' : row.getAttribute('MappingType') === 'E' ? 'export' : null;
          group('scenarios').add(cut(withType(named(row, 'Name'), row.getAttribute('ScreenID'))), [kind]);
        }
      } else {
        group('scenarios').add(named(item, 'Name'));
      }
    }
    else if (type === 'Report') group('reports').add(named(item, 'Name'));
    else if (type === 'WikiArticle') {
      const pages = descend(item, ['data-set', 'data', 'WikiPage']).flatMap(table => kids(table));
      for (const page of pages) group('wiki').add(named(page, 'Name'), [page.getAttribute('Folder') === '1' && 'folder']);
      if (!pages.length) group('wiki').add(NO_NAME);
    }
    else if (type === 'File') {
      const path = named(item, 'AppRelativePath');
      group('files').add(path, [/\.dll$/i.test(path) && 'compiled code, contents not listed']);
      // A new Classic page travels as a file under Pages; its code-behind (.aspx.cs) is not a page.
      if (/^pages[\\/]/i.test(path)) classicPage(item.getAttribute('AppRelativePath'));
    }
    else other.set(cut(type), (other.get(cut(type)) || 0) + 1);
  }
  for (const [screenId, screen] of screens) {
    group('modern').add(screenId, [`${screen.files} ${screen.files === 1 ? 'file' : 'files'}`, screen.extensions && 'includes extension files']);
  }
  for (const [screen, found] of automation) {
    const actions = distinct(found.actions), workflows = distinct(found.workflows), others = [...new Set(found.others)];
    const fields = found.fields.filter((field, index) => found.fields.findIndex(other => lineText(other) === lineText(field)) === index);
    const left = [plural(found.unchanged.actions, 'unchanged system action', 'unchanged system actions'), plural(found.unchanged.workflows, 'unchanged system workflow', 'unchanged system workflows')].filter(Boolean);
    const notes = [
      ...tally(actions, 'action', 'actions'), plural(fields.length, 'field', 'fields'), ...tally(workflows, 'workflow', 'workflows'),
      ...tally(found.categories.map(change => ({ change, lines: [] })), 'action category', 'action categories'),
      others.length > 0 && `also ${others.join(', ')}`
    ].filter(Boolean);
    group('automation').add(screen, notes.length ? notes : ['nothing new or modified'], [
      ...ranked(actions), ...fields, ...ranked(workflows),
      // Said once per screen, so the reader knows the package carries more than is listed.
      ...(left.length ? [`Not listed: ${left.join(', ')}`] : [])
    ]);
    details.set(screen, {
      actions: actions.sort((a, b) => Number(a.change === 'modified') - Number(b.change === 'modified')).map(part => part.action!),
      fields: found.fieldDetails.filter((field, index) => found.fieldDetails.findIndex(other => other.name === field.name && other.object === field.object && other.caption === field.caption) === index),
      workflows: workflows.sort((a, b) => Number(a.change === 'modified') - Number(b.change === 'modified')).map(part => part.workflow!)
    });
  }
  const built = GROUPS.map(([id, title]) => group(id).result(id, title)).filter((result): result is InventoryGroup => result !== null);
  for (const entry of built.find(result => result.id === 'automation')?.entries || []) entry.workflow = details.get(entry.name);
  return {
    productVersion: cut(root.getAttribute('product-version') || ''),
    description: cut(root.getAttribute('description') || ''),
    level: cut(root.getAttribute('level') || ''),
    isv,
    groups: built,
    other: [...other].map(([element, count]) => ({ element, count })),
    coverage: coverageOf(classic, modern)
  };
}

// ---------- Classic and Modern UI ----------
/** A page's file name without its folder and its .aspx ending, in lower case: "~/pages/in/in202000.aspx" gives "in202000". */
export const pageName = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.aspx$/i, '').toLowerCase();
export const COVERAGE_HINT = 'Matched by name inside this package: a Classic page\u2019s file name against a Modern UI screen\u2019s ID. Another package on the site may hold the other half.';
/**
 * Compares the package's Classic pages with its Modern UI screens. A page and a screen are the same screen when the
 * page's file name equals the screen's ID, whatever their case; no Screen ID pattern is applied, so a customization's
 * own IDs match too. A page is named by its path and a screen by its ID, each exactly as the file gives it.
 */
function coverageOf(classic: Map<string, string>, modern: Map<string, string>): InventoryGroup | null {
  if (!classic.size && !modern.size) return null;
  const classicOnly = [...classic].filter(([name]) => !modern.has(name)).map(([, path]) => path);
  const modernOnly = [...modern].filter(([name]) => !classic.has(name)).map(([, id]) => id);
  const both = [...modern].filter(([name]) => classic.has(name)).map(([, id]) => id);
  const entry = (name: string, list: string[], one: string, many: string): InventoryEntry => {
    if (!list.length) return { name, note: 'none' };
    const children = list.slice(0, ENTRY_LIMIT);
    if (list.length > ENTRY_LIMIT) children.push(`and ${list.length - ENTRY_LIMIT} more`);
    return { name, note: `${list.length} ${list.length === 1 ? one : many}`, children };
  };
  return {
    id: 'coverage', title: 'Classic and Modern UI', count: classicOnly.length + modernOnly.length, hint: COVERAGE_HINT,
    entries: [entry('Classic only', classicOnly, 'page', 'pages'), entry('Modern UI only', modernOnly, 'screen', 'screens'), entry('In both', both, 'screen', 'screens')]
  };
}
function withType(name: string, type: string | null) { return type ? `${name} (${type})` : name; }

// ---------- workflow items ----------
// A package exports a screen's whole workflow configuration: every standard action and workflow beside the
// package's own. The file's flags tell them apart, and only what is new or modified is listed.

/** Action types and window modes as the platform names them (PX.Web.Customization.ActionTypes and PXWindowModeAttribute, 26.100.0175). */
const ACTION_TYPES: Record<string, string> = { G: 'Graph Action', R: 'Run report', S: 'Navigation: Search records', C: 'Navigation: Create record', W: 'Workflow', P: 'Navigation: Side panel' };
const WINDOW_MODES: Record<string, string> = { B: 'Base', S: 'Same Tab', N: 'New Tab', W: 'Pop-Up Window', I: 'Inline', L: 'Side Panel' };
/** The action types that open something in a window of the reader's choosing; a side panel's mode would only repeat its type. */
const OPENS_WINDOW = ['R', 'S', 'C'];

type Change = 'new' | 'modified';
interface WorkflowPart { change: Change; lines: InventorySegment[][]; action?: WorkflowActionDetail; workflow?: WorkflowChangeDetail }
interface ScreenWorkflow {
  actions: WorkflowPart[]; fields: InventorySegment[][]; fieldDetails: WorkflowFieldDetail[]; workflows: WorkflowPart[]; categories: Change[];
  unchanged: { actions: number; workflows: number }; others: string[];
}
/**
 * "new" when the file does not mark the record as system, "modified" when it marks a system record as customized,
 * otherwise null. `withInside` also counts a change recorded somewhere inside the record (IsCustomizedRecursive).
 */
function changeOf(record: Element, withInside: boolean): Change | null {
  if (record.getAttribute('IsSystem') !== 'True') return 'new';
  return record.getAttribute('IsCustomized') === 'True' || (withInside && record.getAttribute('IsCustomizedRecursive') === 'True') ? 'modified' : null;
}
const quoted = (caption: string | null) => caption ? ` “${caption}”` : '';
const bracketed = (type: string | null) => type ? ` (${type})` : '';
const tagged = (record: Element, change: Change) => ` (${record.getAttribute('IsActive') === 'False' ? `${change}, inactive` : change})`;

/** What an action is, from its own attributes. No condition, parameter or field value is read. */
function actionDetail(action: Element, change: Change): WorkflowActionDetail {
  const typeCode = action.getAttribute('ActionType') || '', mode = action.getAttribute('WindowMode');
  return {
    name: named(action, 'ActionName'), caption: cut(action.getAttribute('DisplayName') || ''), change, inactive: action.getAttribute('IsActive') === 'False',
    typeCode, type: typeCode ? ACTION_TYPES[typeCode] || `type ${typeCode}` : '',
    destination: cut(action.getAttribute('DestinationScreenID') || ''),
    window: OPENS_WINDOW.includes(typeCode) && mode ? WINDOW_MODES[mode] || `window mode ${mode}` : ''
  };
}
/** "Action: name “caption” — Run report, AR641000, New Tab (new)". */
function actionLine(action: WorkflowActionDetail): InventorySegment[] {
  const kind = [action.type, action.destination, action.window].filter(Boolean).join(', ');
  return cutLine([run(`Action: ${action.name}`, 'action'), run(`${quoted(action.caption)}${kind ? ` — ${kind}` : ''} (${action.inactive ? `${action.change}, inactive` : action.change})`)]);
}

/** How each record inside a workflow is named. Values, conditions and identifiers of other records are never read. */
const WORKFLOW_RECORDS: Record<string, (record: Element) => InventorySegment[]> = {
  State: record => [run(`state ${named(record, 'Identifier')}`)],
  StateAction: record => [run(`state ${named(record, 'StateName')}, `), run(`action ${named(record, 'ActionName')}`, 'action')],
  StateProperty: record => [run(`state ${named(record, 'StateName')}, `), run(`field ${named(record, 'FieldName')}`, 'field'), run(bracketed(record.getAttribute('ObjectName')))],
  StateHandler: record => [run(`state ${named(record, 'StateName')}, handler ${named(record, 'HandlerName')}`)],
  OnEnterStateField: record => [run(`state ${named(record, 'StateName')}, on entering sets `), run(`field ${named(record, 'FieldName')}`, 'field')],
  OnLeaveStateField: record => [run(`state ${named(record, 'StateName')}, on leaving sets `), run(`field ${named(record, 'FieldName')}`, 'field')],
  Transition: record => [run(`transition ${named(record, 'FromStateName')} → ${named(record, 'TargetStateName')}`), ...(record.getAttribute('ActionName') ? [run(' on '), run(record.getAttribute('ActionName')!, 'action')] : [])],
  TransitionField: record => [run('transition sets '), run(`field ${named(record, 'FieldName')}`, 'field')]
};
/** The workflow's own line, then one line for each new or modified record inside a modified workflow. A new workflow is new throughout, so its inside is not repeated. */
function workflowLines(workflow: Element, change: Change): InventorySegment[][] {
  const id = named(workflow, 'WorkflowID');
  const lines = [cutLine([run(`Workflow: ${id}`, 'workflow'), run(`${quoted(workflow.getAttribute('Description'))}${tagged(workflow, change)}`)])];
  if (change === 'new') return lines;
  const walk = (parent: Element) => {
    for (const record of kids(parent)) {
      // Elements without attributes only hold records; a record carries at least its IsActive flag.
      if (record.attributes.length) {
        const inner = changeOf(record, false);
        if (inner) lines.push(cutLine([run(`Workflow ${id}`, 'workflow'), run(': '), ...(WORKFLOW_RECORDS[record.nodeName] || (() => [run(record.nodeName)]))(record), run(tagged(record, inner))]));
      }
      walk(record);
    }
  };
  walk(workflow);
  return lines;
}
const distinct = (parts: WorkflowPart[]) => parts.filter((part, index) => parts.findIndex(other => lineText(other.lines[0]) === lineText(part.lines[0])) === index);
/** New parts first, then modified ones; the file's order is kept within each. */
const ranked = (parts: WorkflowPart[]) => [...parts].sort((a, b) => Number(a.change === 'modified') - Number(b.change === 'modified')).flatMap(part => part.lines);
const plural = (count: number, one: string, many: string) => count > 0 && `${count} ${count === 1 ? one : many}`;
function tally(parts: { change: Change }[], one: string, many: string): string[] {
  return (['new', 'modified'] as const).map(change => plural(parts.filter(part => part.change === change).length, `${change} ${one}`, `${change} ${many}`)).filter((text): text is string => Boolean(text));
}

/** One line of counts, for example "10 Classic pages · 2 files". Empty for an empty project. */
export function inventorySummary(inventory: ProjectInventory): string {
  return inventory.groups.map(group => {
    const words = GROUPS.find(([id]) => id === group.id)!;
    return `${group.count} ${group.count === 1 ? words[2] : words[3]}`;
  }).join(' · ');
}

/** The compiled code files (.dll) the package lists, by path as given. What they do cannot be read from the package. */
export function compiledFiles(inventory: ProjectInventory): string[] {
  return (inventory.groups.find(group => group.id === 'files')?.entries || []).map(entry => entry.name).filter(path => /\.dll$/i.test(path));
}
/** The warning shown wherever a package with compiled code is described: which files, and who has to explain them. */
export function compiledWarning(inventory: ProjectInventory): string[] {
  const files = compiledFiles(inventory);
  return files.length ? [
    `This package contains compiled code: ${files.join(', ')}.`,
    'Compiled code cannot be read from the package. The package\u2019s developer will need to tell you what to expect from this code.'
  ] : [];
}

/** "GenericInquiryScreen × 3, Dashboard × 1": the element names of items the mapping does not know. */
export function otherItemsText(inventory: ProjectInventory): string {
  return inventory.other.map(item => `${item.element} × ${item.count}`).join(', ');
}

/** The inventory as Markdown: the same names the panel shows and nothing else. */
export function inventoryMarkdown(fileName: string, inventory: ProjectInventory): string {
  const lines = [`# ${fileName}`, ''];
  if (inventory.productVersion) lines.push(`Built for Acumatica ${inventory.productVersion}`);
  if (inventory.description) lines.push(inventory.description);
  if (inventory.isv) lines.push('Marked as an ISV solution');
  if (!inventory.groups.length && !inventory.other.length) lines.push('This project has no items.');
  for (const group of [...(inventory.coverage ? [inventory.coverage] : []), ...inventory.groups]) {
    // The comparison's number counts what is on one side only, so it is worded rather than bracketed.
    lines.push('', group.id === 'coverage' ? `## ${group.title}: ${group.count} on one side only` : `## ${group.title} (${group.count})`, '');
    if (group.hint) lines.push(group.hint, '');
    for (const entry of group.entries) {
      lines.push(`- ${entry.name}${entry.note ? ` — ${entry.note}` : ''}`);
      for (const child of entry.children || []) lines.push(`  - ${child}`);
    }
    if (group.count > group.entries.length) lines.push(`- and ${group.count - group.entries.length} more`);
  }
  if (inventory.other.length) lines.push('', `Also contains: ${otherItemsText(inventory)}`);
  return lines.join('\n') + '\n';
}

// ---------- touched Screen IDs (for Upgrade Test handoff) ----------

const TRAILING_SCREEN_ID = /\(([A-Za-z0-9]{8})\)$/;

/**
 * Distinct 8-character Screen IDs touched by one or more inventories, upper-cased and sorted.
 * Uses SITE_MAP_SCREEN_ID (the approved exception for Upgrade Test screen selection) and never
 * guesses an ID from an entry that does not carry one.
 */
export function touchedScreenIds(inventories: readonly ProjectInventory[]): string[] {
  const ids = new Set<string>();
  const add = (candidate: string | null | undefined) => {
    const id = (candidate || '').trim().toUpperCase();
    if (SITE_MAP_SCREEN_ID.test(id)) ids.add(id);
  };
  const addBracketed = (text: string) => {
    if (SITE_MAP_SCREEN_ID.test(text.trim())) { add(text); return; }
    const match = TRAILING_SCREEN_ID.exec(text);
    if (match) add(match[1]);
  };
  for (const inventory of inventories) {
    for (const group of inventory.groups) {
      for (const entry of group.entries) {
        if (group.id === 'pages' && /\.aspx$/i.test(entry.name)) add(pageName(entry.name));
        else if (group.id === 'files' && /^pages[\\/].*\.aspx$/i.test(entry.name)) add(pageName(entry.name));
        else if (group.id === 'modern' || group.id === 'automation') add(entry.name);
        else if (group.id === 'sitemap' || group.id === 'inquiries' || group.id === 'dashboards' || group.id === 'rights' || group.id === 'bpevents' || group.id === 'filters' || group.id === 'scenarios') addBracketed(entry.name);
      }
    }
  }
  return [...ids].sort();
}

// ---------- multi-package conflict & cross-package coverage ----------

export interface NamedPackage { fileName: string; inventory: ProjectInventory }
export interface PackageConflict {
  category: string;
  target: string;
  packages: { fileName: string; level: string }[];
  overlap?: string[];
}
export interface MultiPackageAnalysis {
  /** Packages sorted in Acumatica publish order (ascending numeric level, then load order). */
  packages: NamedPackage[];
  conflicts: InventoryGroup;
  conflictList: PackageConflict[];
  coverage: InventoryGroup | null;
  compiled: { fileName: string; files: string[] }[];
}

export const CONFLICTS_HINT = 'Items touched by more than one loaded package, listed in publish order (lower level publishes first; higher level wins).';
export const COMBINED_COVERAGE_HINT = 'Matched by name across all loaded packages: a Classic page in one package is matched if another loaded package provides its Modern UI screen.';

function levelRank(level: string): number {
  const trimmed = level.trim();
  if (!/^-?\d+$/.test(trimmed)) return Number.POSITIVE_INFINITY;
  return Number.parseInt(trimmed, 10);
}

const packageTag = (pkg: { fileName: string; level: string }) => pkg.level ? `${pkg.fileName} (level ${pkg.level})` : pkg.fileName;
const childHead = (text: string) => text.replace(/ \([^()]*\).*$/, '').trim();

/**
 * Compares two or more loaded customization packages: detects overlapping items across packages
 * in publish-level order, computes combined Classic vs Modern UI coverage across the whole set,
 * and aggregates compiled code (.dll) warnings. Only names are compared.
 */
export function analyzePackages(input: readonly NamedPackage[]): MultiPackageAnalysis {
  const packages = input
    .map((pkg, index) => ({ pkg, index, rank: levelRank(pkg.inventory.level) }))
    .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
    .map(item => item.pkg);

  interface Bucket {
    category: string;
    target: string;
    hits: Map<number, Set<string>>;
  }
  const buckets = new Map<string, Bucket>();
  const record = (category: string, key: string, target: string, pkgIndex: number, members: string[] = []) => {
    const cleanKey = key.trim().toLowerCase();
    if (!cleanKey || cleanKey === NO_NAME.toLowerCase()) return;
    const bucketKey = `${category}::${cleanKey}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) { bucket = { category, target, hits: new Map() }; buckets.set(bucketKey, bucket); }
    let set = bucket.hits.get(pkgIndex);
    if (!set) { set = new Set(); bucket.hits.set(pkgIndex, set); }
    for (const member of members) {
      const head = childHead(member);
      if (head && head !== NO_NAME) set.add(head);
    }
  };

  // Combined Classic vs Modern UI maps across all packages
  const classic = new Map<string, { display: string; packages: Set<number> }>();
  const modern = new Map<string, { display: string; packages: Set<number> }>();
  const addClassic = (path: string, pkgIndex: number) => {
    if (!/\.aspx$/i.test(path)) return;
    const name = pageName(path);
    if (!name) return;
    const existing = classic.get(name) ?? { display: path, packages: new Set<number>() };
    existing.packages.add(pkgIndex);
    classic.set(name, existing);
  };
  const addModern = (screenId: string, pkgIndex: number) => {
    const key = screenId.toLowerCase();
    const existing = modern.get(key) ?? { display: screenId, packages: new Set<number>() };
    existing.packages.add(pkgIndex);
    modern.set(key, existing);
  };

  packages.forEach((pkg, pkgIndex) => {
    for (const group of pkg.inventory.groups) {
      for (const entry of group.entries) {
        if (group.id === 'pages') {
          const key = /\.aspx$/i.test(entry.name) ? pageName(entry.name) : entry.name;
          record('Classic page', key, entry.name, pkgIndex);
          addClassic(entry.name, pkgIndex);
        } else if (group.id === 'modern') {
          const isPath = /[\\/]/.test(entry.name);
          record('Modern UI screen', entry.name, entry.name, pkgIndex);
          if (!isPath && entry.name !== NO_NAME) addModern(entry.name, pkgIndex);
        } else if (group.id === 'automation') {
          record('Workflow', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'code') {
          record('Code item', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'dacs') {
          record('Data access class', entry.name, entry.name, pkgIndex, entry.children || []);
        } else if (group.id === 'tables') {
          record('Table change', entry.name, entry.name, pkgIndex, entry.children || []);
        } else if (group.id === 'sql') {
          record('Database script', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'reports') {
          record('Report', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'inquiries') {
          record('Generic inquiry', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'dashboards') {
          record('Dashboard', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'rights') {
          record('Access rights', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'bpevents') {
          record('Business event', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'filters') {
          record('Shared filter', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'push') {
          record('Push notification', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'webhooks') {
          record('Webhook', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'endpoints') {
          record('Web service endpoint', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'scenarios') {
          record('Import/export scenario', entry.name, entry.name, pkgIndex);
        } else if (group.id === 'files') {
          if (/^pages[\\/].*\.aspx$/i.test(entry.name)) {
            record('Classic page', pageName(entry.name), entry.name, pkgIndex);
            addClassic(entry.name, pkgIndex);
          } else {
            record(/\.dll$/i.test(entry.name) ? 'Compiled code (.dll)' : 'File', entry.name, entry.name, pkgIndex);
          }
        }
      }
    }
  });

  const conflictList: PackageConflict[] = [];
  const conflictEntries: InventoryEntry[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.hits.size < 2) continue;
    const hitIndices = [...bucket.hits.keys()].sort((a, b) => a - b);
    const hitPackages = hitIndices.map(index => ({ fileName: packages[index].fileName, level: packages[index].inventory.level }));
    // Find fields/columns touched by 2+ packages on the same DAC or Table
    const memberCounts = new Map<string, { label: string; count: number }>();
    for (const index of hitIndices) {
      for (const member of bucket.hits.get(index)!) {
        const k = member.toLowerCase();
        const cur = memberCounts.get(k) ?? { label: member, count: 0 };
        cur.count++;
        memberCounts.set(k, cur);
      }
    }
    const overlap = [...memberCounts.values()].filter(m => m.count >= 2).map(m => m.label);
    conflictList.push({ category: bucket.category, target: bucket.target, packages: hitPackages, ...(overlap.length ? { overlap } : {}) });
    const children = hitPackages.map(pkg => packageTag(pkg));
    if (overlap.length) children.push(`Overlapping members: ${overlap.join(', ')}`);
    conflictEntries.push({
      name: `${bucket.category}: ${bucket.target}`,
      note: `${hitPackages.length} packages${overlap.length ? ` · ${overlap.length} overlapping` : ''}`,
      children
    });
  }

  const conflicts: InventoryGroup = {
    id: 'conflicts',
    title: 'Conflicts across packages',
    count: conflictList.length,
    hint: CONFLICTS_HINT,
    entries: conflictEntries.slice(0, ENTRY_LIMIT)
  };

  let coverage: InventoryGroup | null = null;
  if (classic.size || modern.size) {
    const classicOnly = [...classic].filter(([name]) => !modern.has(name)).map(([, info]) => info.display);
    const modernOnly = [...modern].filter(([name]) => !classic.has(name)).map(([, info]) => info.display);
    const both = [...modern].filter(([name]) => classic.has(name)).map(([name, modInfo]) => {
      const clsInfo = classic.get(name)!;
      const sharedPkg = [...modInfo.packages].some(index => clsInfo.packages.has(index));
      return sharedPkg ? modInfo.display : `${modInfo.display} (split across packages)`;
    });
    const entry = (name: string, list: string[], one: string, many: string): InventoryEntry =>
      list.length ? { name, note: `${list.length} ${list.length === 1 ? one : many}`, children: list.slice(0, ENTRY_LIMIT) } : { name, note: 'none' };
    coverage = {
      id: 'coverage',
      title: 'Classic and Modern UI (all packages)',
      count: classicOnly.length + modernOnly.length,
      hint: COMBINED_COVERAGE_HINT,
      entries: [entry('Classic only', classicOnly, 'page', 'pages'), entry('Modern UI only', modernOnly, 'screen', 'screens'), entry('In both', both, 'screen', 'screens')]
    };
  }

  const compiled = packages
    .map(pkg => ({ fileName: pkg.fileName, files: compiledFiles(pkg.inventory) }))
    .filter(item => item.files.length > 0);

  return { packages, conflicts, conflictList, coverage, compiled };
}

/** Markdown summary for a multi-package comparison: packages, compiled code, conflicts, combined coverage, then each package's inventory. */
export function multiInventoryMarkdown(analysis: MultiPackageAnalysis): string {
  const lines = [`# Customization package comparison (${analysis.packages.length} packages)`, ''];
  lines.push('## Packages (publish order)', '');
  for (const pkg of analysis.packages) {
    const meta = [
      pkg.inventory.level && `level ${pkg.inventory.level}`,
      pkg.inventory.productVersion && `Acumatica ${pkg.inventory.productVersion}`,
      pkg.inventory.isv && 'ISV'
    ].filter(Boolean).join(', ');
    const counts = inventorySummary(pkg.inventory) || 'empty';
    lines.push(`- ${pkg.fileName}${meta ? ` (${meta})` : ''} — ${counts}`);
  }
  if (analysis.compiled.length) {
    lines.push('', '## Compiled code warning', '');
    for (const item of analysis.compiled) lines.push(`- ${item.fileName}: ${item.files.join(', ')}`);
  }
  lines.push('', `## ${analysis.conflicts.title} (${analysis.conflicts.count})`, '');
  if (!analysis.conflicts.entries.length) lines.push('No overlapping items found across these packages.');
  else {
    lines.push(CONFLICTS_HINT, '');
    for (const entry of analysis.conflicts.entries) {
      lines.push(`- ${entry.name}${entry.note ? ` — ${entry.note}` : ''}`);
      for (const child of entry.children || []) lines.push(`  - ${child}`);
    }
  }
  if (analysis.coverage) {
    lines.push('', `## ${analysis.coverage.title}: ${analysis.coverage.count} on one side only`, '', COMBINED_COVERAGE_HINT, '');
    for (const entry of analysis.coverage.entries) {
      lines.push(`- ${entry.name}${entry.note ? ` — ${entry.note}` : ''}`);
      for (const child of entry.children || []) lines.push(`  - ${child}`);
    }
  }
  for (const pkg of analysis.packages) {
    lines.push('', '---', '', inventoryMarkdown(pkg.fileName, pkg.inventory).trimEnd());
  }
  return lines.join('\n') + '\n';
}

// ---------- version diff (old package vs new package) ----------

export interface ChangedEntryDiff {
  name: string;
  addedChildren: string[];
  removedChildren: string[];
  noteChanged?: { from: string; to: string };
}

export interface GroupDiff {
  id: string;
  title: string;
  added: string[];
  removed: string[];
  changed: ChangedEntryDiff[];
  unchangedCount: number;
}

export interface PackageDiff {
  oldName: string;
  newName: string;
  oldVersion: string;
  newVersion: string;
  groups: GroupDiff[];
  addedCount: number;
  removedCount: number;
  changedCount: number;
}

/**
 * Compares two versions of a customization package (old -> new) strictly by item and member names.
 * Shows what was added, removed, or changed inside DACs, tables, workflows, notes, etc.
 */
export function diffPackages(oldPkg: NamedPackage, newPkg: NamedPackage): PackageDiff {
  const oldGroups = new Map(oldPkg.inventory.groups.map(g => [g.id, g]));
  const newGroups = new Map(newPkg.inventory.groups.map(g => [g.id, g]));
  const groups: GroupDiff[] = [];
  let addedCount = 0, removedCount = 0, changedCount = 0;

  for (const [id, title] of GROUPS) {
    const og = oldGroups.get(id);
    const ng = newGroups.get(id);
    if (!og && !ng) continue;

    const oldMap = new Map((og?.entries || []).map(e => [e.name.toLowerCase(), e]));
    const newMap = new Map((ng?.entries || []).map(e => [e.name.toLowerCase(), e]));
    const added: string[] = [];
    const removed: string[] = [];
    const changed: ChangedEntryDiff[] = [];
    let unchangedCount = 0;

    for (const [key, entry] of newMap) {
      if (!oldMap.has(key)) {
        added.push(entry.name);
        continue;
      }
      const prev = oldMap.get(key)!;
      const oldKids = new Set(prev.children || []);
      const newKids = new Set(entry.children || []);
      const addedChildren = [...newKids].filter(c => !oldKids.has(c));
      const removedChildren = [...oldKids].filter(c => !newKids.has(c));
      const prevNote = prev.note || '';
      const nextNote = entry.note || '';
      const noteChanged = prevNote !== nextNote ? { from: prevNote, to: nextNote } : undefined;
      if (addedChildren.length || removedChildren.length || noteChanged) {
        changed.push({ name: entry.name, addedChildren, removedChildren, ...(noteChanged ? { noteChanged } : {}) });
      } else {
        unchangedCount++;
      }
    }
    for (const [key, entry] of oldMap) {
      if (!newMap.has(key)) removed.push(entry.name);
    }

    if (added.length || removed.length || changed.length) {
      addedCount += added.length;
      removedCount += removed.length;
      changedCount += changed.length;
      groups.push({ id, title, added, removed, changed, unchangedCount });
    }
  }

  return {
    oldName: oldPkg.fileName,
    newName: newPkg.fileName,
    oldVersion: oldPkg.inventory.productVersion,
    newVersion: newPkg.inventory.productVersion,
    groups,
    addedCount,
    removedCount,
    changedCount,
  };
}

export function diffMarkdown(diff: PackageDiff): string {
  const lines = [
    `# Package diff: ${diff.oldName} → ${diff.newName}`,
    '',
    `${diff.addedCount} added · ${diff.removedCount} removed · ${diff.changedCount} changed`,
  ];
  if (diff.oldVersion || diff.newVersion) {
    lines.push(`Acumatica version: ${diff.oldVersion || '(unspecified)'} → ${diff.newVersion || '(unspecified)'}`);
  }
  if (!diff.groups.length) {
    lines.push('', 'No differences found between these two packages (by item names).');
    return lines.join('\n') + '\n';
  }
  for (const g of diff.groups) {
    lines.push('', `## ${g.title}`, '');
    for (const name of g.added) lines.push(`- + Added: ${name}`);
    for (const name of g.removed) lines.push(`- - Removed: ${name}`);
    for (const ch of g.changed) {
      const note = ch.noteChanged ? ` (${ch.noteChanged.from || 'none'} → ${ch.noteChanged.to || 'none'})` : '';
      lines.push(`- ~ Changed: ${ch.name}${note}`);
      for (const kid of ch.addedChildren) lines.push(`  - + ${kid}`);
      for (const kid of ch.removedChildren) lines.push(`  - - ${kid}`);
    }
  }
  return lines.join('\n') + '\n';
}
