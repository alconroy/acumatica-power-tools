// Turns a package inventory into a user acceptance test (UAT) script in plain English: one row per thing the
// package adds or changes, each with a test, an expected result and Pass / Fail / Other boxes.
// It knows only the names in the inventory. Where the business rule is not visible it says so and asks for
// the agreed result to be written in; it never invents one. Compiled code gets its own warning and rows.
import { compiledFiles, otherItemsText, inventorySummary, pageName, type InventoryGroup, type ProjectInventory, type WorkflowActionDetail, type WorkflowDetail } from './customization-project';
import type { DocBlock, TestRow } from './docx';

export interface UatSection { title: string; intro?: string; rows: TestRow[] }
export interface UatPart { title: string; audience: string; sections: UatSection[] }
export interface UatPlan {
  title: string;
  facts: [label: string, value: string][];
  howTo: string[];
  /** The compiled code files (.dll) the package lists. They cannot be described or tested from the package. */
  compiled: string[];
  parts: UatPart[];
  testCount: number;
}

export const COMPILED_TITLE = 'Compiled code must be documented and tested separately';
export const AS_AGREED = 'This document cannot see what that is: write the agreed result here before testing.';
const CHANGE_LIMIT = 12;

/** The package file's name without its ending, for titles and the saved file's name. */
export function packageLabel(fileName: string): string { return fileName.replace(/\.(zip|xml)$/i, '') || fileName; }
/** A file name every operating system accepts: the package's label followed by " UAT.docx". */
export function uatFileName(fileName: string): string {
  return `${packageLabel(fileName).replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || 'Package'} UAT.docx`;
}

/** `mobile` holds the kinds of mobile change the package makes to the screen, in the file's words: add, update, remove. */
interface Screen { id: string; classic?: string; modern: boolean; workflow?: WorkflowDetail; mobile: string[]; title?: string }
/** The mobile app's own menu travels as a mobile item named "sitemap"; it is not a screen. */
const isMobileMenu = (name: string) => name.toLowerCase() === 'sitemap';
function mobileRow(screenId: string, change: string): [test: string, expected: string] {
  switch (change.toLowerCase()) {
    case 'add': return [`Find screen ${screenId} in the Acumatica mobile app and open it.`, 'It is in the mobile app and opens with no error message.'];
    case 'update': return [`Open screen ${screenId} in the Acumatica mobile app.`, 'It opens and shows the changes agreed for mobile.'];
    case 'remove': return [`Look for screen ${screenId} in the Acumatica mobile app.`, 'It is no longer offered in the mobile app.'];
    default: return [`Check screen ${screenId} in the Acumatica mobile app${change ? ` (mobile change: ${change})` : ''}.`, `It behaves as agreed. ${AS_AGREED}`];
  }
}
const entriesOf = (inventory: ProjectInventory, id: string) => inventory.groups.find(group => group.id === id)?.entries || [];
const childrenOf = (group: InventoryGroup | null, name: string) => group?.entries.find(entry => entry.name === name)?.children?.filter(child => !/^and \d+ more$/.test(child)) || [];
const quoted = (text: string) => `“${text}”`;
const WINDOW_WORDS: Record<string, string> = { 'New Tab': ' in a new browser tab', 'Same Tab': ' in the same tab', 'Pop-Up Window': ' in a pop-up window', 'Inline': ' inside the screen', 'Side Panel': ' in a side panel' };

/** Every screen the package touches, by its ID in upper case, with what is touched on it. */
function screensOf(inventory: ProjectInventory): Screen[] {
  const screens = new Map<string, Screen>();
  const screen = (name: string) => {
    const id = name.toUpperCase();
    if (!screens.has(id)) screens.set(id, { id, modern: false, mobile: [] });
    return screens.get(id)!;
  };
  // A Classic page is known by its file name, which is how the inventory matches it to a Modern UI screen.
  for (const page of [...entriesOf(inventory, 'pages').map(entry => entry.name), ...entriesOf(inventory, 'files').map(entry => entry.name).filter(path => /^pages[\\/]/i.test(path))]) {
    if (/\.aspx$/i.test(page)) screen(pageName(page)).classic ??= page;
  }
  for (const id of [...childrenOf(inventory.coverage, 'Modern UI only'), ...childrenOf(inventory.coverage, 'In both')]) screen(id).modern = true;
  for (const entry of entriesOf(inventory, 'automation')) if (entry.workflow) screen(entry.name).workflow = entry.workflow;
  for (const entry of entriesOf(inventory, 'mobile')) if (!isMobileMenu(entry.name)) screen(entry.name).mobile = entry.note ? entry.note.split(', ') : [''];
  // A menu entry in the package gives the screen its everyday name.
  for (const entry of entriesOf(inventory, 'sitemap')) {
    const match = /^(.*) \(([^()]+)\)$/.exec(entry.name);
    if (match && screens.has(match[2].toUpperCase())) screens.get(match[2].toUpperCase())!.title = match[1];
  }
  return [...screens.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function actionRow(screenId: string, action: WorkflowActionDetail): [test: string, expected: string] {
  const label = action.caption ? `${quoted(action.caption)} (${action.name})` : action.name;
  if (action.inactive) return [`On screen ${screenId}, look for the action ${label}. The package switches it off.`, 'The action is not offered.'];
  if (action.change === 'modified') return [`On screen ${screenId}, use the standard action ${label} as you normally would.`, `It still works. The package changes this action. ${AS_AGREED}`];
  const test = `On screen ${screenId}, open a record, find the action ${label} and select it.`, where = WINDOW_WORDS[action.window] || '';
  switch (action.typeCode) {
    case 'R': return [test, `The report ${action.destination || '(not named in the package)'} opens${where} and shows the right data for the record you were on.`];
    case 'P': return [test, `A side panel opens beside the record. It shows ${action.destination || 'the agreed information'} for the record you were on.`];
    case 'S': return [test, `${action.destination || 'The agreed screen'} opens${where} and lists the records that belong to the one you were on.`];
    case 'C': return [test, `A new record opens on ${action.destination || 'the agreed screen'}${where}, already filled in from the record you were on.`];
    default: return [test, `The action does what was agreed${action.type ? ` (action type: ${action.type})` : ''}. ${AS_AGREED}`];
  }
}

function screenSection(screen: Screen): UatSection {
  const rows: [string, string][] = [], touched = [screen.classic && 'Classic UI', screen.modern && 'Modern UI', screen.workflow && 'actions and workflow', screen.mobile.length > 0 && 'mobile app'].filter(Boolean);
  const opens = 'The screen and the record open with no error message. Every field, tab and button you were promised is there.';
  if (screen.modern) rows.push([`Open screen ${screen.id} in the Modern UI and open an existing record.`, opens]);
  if (screen.classic) rows.push([`Open screen ${screen.id} in the Classic UI and open an existing record.`, opens]);
  // A screen touched only through its workflow item is still opened first; one touched only in the mobile app is not.
  if (!screen.modern && !screen.classic && screen.workflow) rows.push([`Open screen ${screen.id} and open an existing record.`, 'The screen and the record open with no error message.']);
  for (const action of screen.workflow?.actions || []) rows.push(actionRow(screen.id, action));
  for (const field of screen.workflow?.fields || []) {
    rows.push([`On screen ${screen.id}, find the field ${field.caption ? `${quoted(field.caption)} (${field.name})` : field.name}.`, 'The field is there. It is required, read-only, hidden or filled in for you exactly as agreed.']);
  }
  for (const workflow of screen.workflow?.workflows || []) {
    const label = workflow.description ? `${quoted(workflow.description)} (${workflow.id})` : workflow.id;
    const test = `On screen ${screen.id}, take a document of type ${label} through every step, from new to finished.`;
    if (workflow.inactive) rows.push([`On screen ${screen.id}, check the process ${label}. The package switches it off.`, 'The process is not used.']);
    else if (workflow.change === 'new') rows.push([test, 'Each step is offered at the right time and works. This process is new in the package.']);
    else {
      const listed = workflow.changes.slice(0, CHANGE_LIMIT).join('; '), more = workflow.changes.length - CHANGE_LIMIT;
      rows.push([test, `Each step still works and the agreed changes are there. ${workflow.changes.length ? `The package changes: ${listed}${more > 0 ? `; and ${more} more` : ''}.` : `The package changes this process. ${AS_AGREED}`}`]);
    }
  }
  for (const change of screen.mobile) rows.push(mobileRow(screen.id, change));
  return {
    title: `Screen ${screen.id}${screen.title ? ` — ${screen.title}` : ''}`,
    intro: `The package changes this screen in: ${touched.join(', ')}.${screen.classic ? ` Classic page: ${screen.classic}.` : ''}`,
    rows: rows.map(([test, expected]) => ({ id: '', test, expected }))
  };
}

export function buildUatPlan(fileName: string, inventory: ProjectInventory, generatedOn: string): UatPlan {
  const section = (title: string, rows: [string, string][], intro?: string): UatSection => ({ title, intro, rows: rows.map(([test, expected]) => ({ id: '', test, expected })) });
  const compiled = compiledFiles(inventory);

  // ---- Part 1: the people who use the system ----
  const user: UatSection[] = screensOf(inventory).map(screenSection);
  user.push(section('Reports', entriesOf(inventory, 'reports').map(report => [
    `Print the report ${report.name} from a real record.`, 'It prints. The layout, logo, totals and page breaks are right and the data is correct.'])));
  user.push(section('Mobile app menu', entriesOf(inventory, 'mobile').filter(entry => isMobileMenu(entry.name)).map(() => [
    'Open the main menu of the Acumatica mobile app.', 'It shows the screens agreed for mobile, and each one opens.'])));
  user.push(section('Menus', entriesOf(inventory, 'sitemap').map(entry => {
    const match = /^(.*) \(([^()]+)\)$/.exec(entry.name);
    if (entry.name.startsWith('Workspaces: ')) return [`Open the main menu and find the workspace or workspaces: ${entry.name.slice(12)}.`, 'Each one is in the menu and shows the right screens.'];
    return [`Find ${quoted(match ? match[1] : entry.name)} in the menu and open it.`, match ? `It is where you expect and opens screen ${match[2]}.` : 'It is where you expect and opens the right screen.'];
  })));
  user.push(section('Added fields', entriesOf(inventory, 'dacs').flatMap(dac => (dac.children || []).filter(child => !/^and \d+ more$/.test(child)).map((field): [string, string] => [
    `Enter a value in the field ${field.replace(/ \([^()]*\)$/, '')} (stored on ${dac.name}), save, close the record and open it again.`, 'The value you entered is still there.'])),
  'These fields are added by the package. Your consultant can tell you which screen each one is on.'));

  // ---- Part 2: the consultant ----
  const consultant: UatSection[] = [];
  consultant.push(section('Before testing starts', [
    ['Publish the package on a test copy of the site, not on the live site.', 'It publishes with no errors, and every warning has been read and accepted.'],
    ...(inventory.productVersion ? [[`Compare the site's Acumatica version with the version the package was built for (${inventory.productVersion}).`, 'They match, or the difference has been agreed.'] as [string, string]] : []),
    ['Sign in as an ordinary user after publishing.', 'The home page and the menus load with no error.']
  ]));
  consultant.push(section('Compiled code', compiled.flatMap((path): [string, string][] => [
    [`Get a written description of what ${path} does from the developer who built it.`, 'The description has been received, is detailed enough to test from, and is attached to this document.'],
    [`Write a test for each behaviour in the description of ${path}, and run it.`, 'Every behaviour has a test and a result, recorded in a separate test script.']
  ]), compiled.length ? 'The package holds the compiled code files below. Nothing in this document describes or tests what they do.' : 'The package lists no compiled code file (.dll).'));
  consultant.push(section('Code in the package', entriesOf(inventory, 'code').map(code => [
    `Get the developer's description of the code item ${code.name}${code.note ? ` (${code.note})` : ''} and test each behaviour in it.`, 'Each behaviour described has been tested and passed.']),
  'This code travels in the package as text, but this document lists it by name only and does not read it.'));
  consultant.push(section('Database', [
    ...entriesOf(inventory, 'tables').map((table): [string, string] => [`After publishing, check the table ${table.name}${table.children?.length ? `: ${table.children.join('; ')}` : ''}.`, 'The columns exist and the records that were already there are unchanged.']),
    ...entriesOf(inventory, 'sql').map((script): [string, string] => [`Check the database ${script.note || 'script'} for ${script.name}.`, 'It ran without error and the data is as the developer describes.'])
  ]));
  consultant.push(section('Classic and Modern UI gaps', [
    ...childrenOf(inventory.coverage, 'Classic only').map((page): [string, string] => [`${page} is customized in the Classic UI and has no Modern UI files in this package. Open the same screen in the Modern UI.`, 'Decide with the customer whether the customization is needed there. If it is, it is in another package or still has to be built.']),
    ...childrenOf(inventory.coverage, 'Modern UI only').map((id): [string, string] => [`Screen ${id} has Modern UI files in this package and no Classic page. Open the same screen in the Classic UI.`, 'Decide with the customer whether the Classic UI is still used for this screen. If it is, the customization is in another package or still has to be built.'])
  ], 'The comparison covers this package only.'));
  consultant.push(section('Items this document does not list', inventory.other.map(item => [
    `The package also holds ${item.count} ${item.count === 1 ? 'item' : 'items'} of type ${item.element}. Find ${item.count === 1 ? 'it' : 'each one'} in the Customization Project Editor and test it.`, 'Each one is named in Notes with its own result.'])));

  const parts: UatPart[] = [
    { title: 'Part 1: Tests for the people who use the system', audience: 'End user', sections: user.filter(part => part.rows.length) },
    // The compiled code section stays even when empty, so the reader is told there is none.
    { title: 'Part 2: Checks for the consultant', audience: 'Consultant', sections: consultant.filter(part => part.rows.length || part.title === 'Compiled code') }
  ];
  let testCount = 0;
  parts.forEach((part, index) => { let number = 0; for (const item of part.sections) for (const row of item.rows) { row.id = `${index ? 'C' : 'U'}-${++number}`; testCount++; } });
  const contents = [inventorySummary(inventory), otherItemsText(inventory) && `also ${otherItemsText(inventory)}`].filter(Boolean).join(' · ');
  return {
    title: `User acceptance tests: ${packageLabel(fileName)}`,
    facts: [
      ['Package file', fileName],
      ...(inventory.productVersion ? [['Built for Acumatica', inventory.productVersion] as [string, string]] : []),
      ...(inventory.description ? [['Description', inventory.description] as [string, string]] : []),
      ['What it contains', contents || 'No items'], ['Tests in this document', String(testCount)], ['Generated', generatedOn],
      ['Site tested', ''], ['Tested by', '']
    ],
    howTo: [
      'Work through the rows in order. Do what the Test column says, then compare what happens with the Expected result column.',
      'Tick Pass when what happened matches the expected result.',
      'Tick Fail when it does not, and write what happened in Notes.',
      'Tick Other when the test could not be run, does not apply here, or passed with a remark. Say which in Notes.',
      'Part 1 is for the people who use the system every day. Part 2 is for the consultant.',
      'This document was generated from the names inside the package. It does not know your business rules, so some expected results ask for the agreed result to be written in before testing.'
    ],
    compiled, parts, testCount
  };
}

/** Lays the plan out as blocks for the Word writer. */
export function uatDocument(plan: UatPlan): DocBlock[] {
  const blocks: DocBlock[] = [{ kind: 'title', text: plan.title }, { kind: 'facts', rows: plan.facts }];
  blocks.push({ kind: 'callout', title: COMPILED_TITLE, lines: plan.compiled.length ? [
    `This package contains compiled code: ${plan.compiled.join(', ')}.`,
    'Compiled code cannot be read from the package, so this document does not say what it does and none of the tests below covers it.',
    'The developer must describe its behaviour in writing, and that behaviour must be tested with its own test script. Part 2 has a row to record this for each file.'
  ] : ['This package lists no compiled code file (.dll). If code is delivered another way, it still has to be documented and tested separately.'] });
  blocks.push({ kind: 'heading1', text: 'How to use this document' }, { kind: 'bullets', items: plan.howTo });
  for (const part of plan.parts) {
    blocks.push({ kind: 'pageBreak' }, { kind: 'heading1', text: part.title });
    if (!part.sections.length) blocks.push({ kind: 'text', text: 'The package contains nothing to test in this part.' });
    for (const section of part.sections) {
      blocks.push({ kind: 'heading2', text: section.title });
      if (section.intro) blocks.push({ kind: 'small', text: section.intro });
      if (section.rows.length) blocks.push({ kind: 'tests', rows: section.rows });
    }
  }
  blocks.push({ kind: 'heading1', text: 'Sign-off' }, { kind: 'text', text: 'Sign when every row has a result. A Fail or an Other needs a note saying what happens next.' }, { kind: 'signoff', roles: ['End user', 'Consultant'] });
  return blocks;
}
