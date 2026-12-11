import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { unzipSync, strFromU8 } from 'fflate';
import { analyzePackages, inventoryFromProject } from '../../packages/core/src/customization-project';
import { AS_AGREED, COMPILED_TITLE, buildMultiUatPlan, buildUatPlan, multiUatFileName, packageLabel, uatDocument, uatFileName } from '../../packages/core/src/uat-plan';
import { DOCX_TYPE, docxBytes, docxParts, storedZip, xmlText, type DocBlock } from '../../packages/core/src/docx';

const parse = (text: string) => new DOMParser().parseFromString(text, 'application/xml');
const inventory = (xml = readFileSync('test/fixtures/project.xml', 'utf8')) => inventoryFromProject(parse(xml))!;
const plan = (xml?: string, fileName = 'Fictional[26.100][1.0].zip') => buildUatPlan(fileName, inventory(xml), '1 December 2026');
const section = (title: string, built = plan()) => built.parts.flatMap(part => part.sections).find(item => item.title === title)!;
const tests = (title: string, built = plan()) => section(title, built).rows.map(row => `${row.test} => ${row.expected}`);

it('splits the tests between the people who use the system and the consultant, and numbers them', () => {
  const built = plan();
  expect(built.title).toBe('User acceptance tests: Fictional[26.100][1.0]');
  expect(built.parts.map(part => `${part.audience}: ${part.sections.map(item => item.title).join(' | ')}`)).toEqual([
    'End user: Screen AR301000 | Screen GL301000 | Screen SO301000 | Screen ZZ301000 — Loyalty Tiers | Screen ZZ401000 — Loyalty History | Screen ZZLY5010 | Screen ZZLY6010 | Reports | Generic inquiries | Dashboards | Shared filters | Mobile app menu | Menus | Added fields',
    'Consultant: Before testing starts | Compiled code | Code in the package | Database | Access rights | Business events | Classic and Modern UI gaps | Items this document does not list']);
  const ids = built.parts.map(part => part.sections.flatMap(item => item.rows.map(row => row.id)));
  expect(ids[0].slice(0, 3)).toEqual(['U-1', 'U-2', 'U-3']);
  expect(ids[1].slice(0, 2)).toEqual(['C-1', 'C-2']);
  expect(built.testCount).toBe(ids[0].length + ids[1].length);
  expect(Object.fromEntries(built.facts)).toMatchObject({ 'Package file': 'Fictional[26.100][1.0].zip', 'Built for Acumatica': '26.100', 'Description': 'Fictional loyalty add-on', 'Tests in this document': String(built.testCount), 'Generated': '1 December 2026', 'Tested by': '' });
});

it('writes a screen’s tests in plain English from what the package changes there', () => {
  expect(section('Screen ZZ301000 — Loyalty Tiers').intro).toBe('The package changes this screen in: Classic UI, Modern UI, actions and workflow, mobile app. Classic page: ~/pages/zz/zz301000.aspx.');
  expect(tests('Screen ZZ301000 — Loyalty Tiers')).toEqual([
    'Open screen ZZ301000 in the Modern UI and open an existing record. => The screen and the record open with no error message. Every field, tab and button you were promised is there.',
    'Open screen ZZ301000 in the Classic UI and open an existing record. => The screen and the record open with no error message. Every field, tab and button you were promised is there.',
    // Each kind of action gets the result its type implies.
    'On screen ZZ301000, open a record, find the action “Loyalty History” (loyaltyHistory) and select it. => A side panel opens beside the record. It shows ZZ401000 for the record you were on.',
    'On screen ZZ301000, open a record, find the action “Print Loyalty Statement” (printLoyaltyStatement) and select it. => The report ZZ641000 opens in a new browser tab and shows the right data for the record you were on.',
    'On screen ZZ301000, open a record, find the action “Find Tiers” (findTiers) and select it. => ZZ301000 opens in a pop-up window and lists the records that belong to the one you were on.',
    'On screen ZZ301000, look for the action putOnHold. The package switches it off. => The action is not offered.',
    'On screen ZZ301000, find the field “Loyalty Tier” (UsrLoyaltyTier). => The field is there. It is required, read-only, hidden or filled in for you exactly as agreed.',
    'On screen ZZ301000, take a document of type “Loyalty Order” (LY) through every step, from new to finished. => Each step is offered at the right time and works. This process is new in the package.',
    'On screen ZZ301000, take a document of type “Sales Order” (SO) through every step, from new to finished. => Each step still works and the agreed changes are there. The package changes: state H, action loyaltyHistory (new); state H, field UsrLoyaltyTier (PX.Objects.SO.SOOrder) (new); transition H → N on Release (modified); state N, on entering sets field UsrLoyaltyPoints (new); StateWidget (new).',
    // A mobile change is tested for what the package says it is: added, updated or removed.
    'Find screen ZZ301000 in the Acumatica mobile app and open it. => It is in the mobile app and opens with no error message.',
    'Open screen ZZ301000 in the Acumatica mobile app. => It opens and shows the changes agreed for mobile.']);
  // A screen the package only removes from the mobile app is not opened on the desktop, and the mobile menu is not a screen.
  expect(section('Screen GL301000').intro).toBe('The package changes this screen in: mobile app.');
  expect(tests('Screen GL301000')).toEqual(['Look for screen GL301000 in the Acumatica mobile app. => It is no longer offered in the mobile app.']);
  expect(tests('Mobile app menu')).toEqual(['Open the main menu of the Acumatica mobile app. => It shows the screens agreed for mobile, and each one opens.']);
  expect(plan().parts[0].sections.some(item => /SITEMAP/i.test(item.title))).toBe(false);
});

it('never invents a business rule: where the package does not say, it asks for the agreed result', () => {
  // An action whose type says nothing about its result, and a screen touched only by its workflow item.
  expect(tests('Screen SO301000')).toContain(`On screen SO301000, open a record, find the action futureKind and select it. => The action does what was agreed (action type: type Z). ${AS_AGREED}`);
  const modified = plan('<Customization><Automation screen="SO301000"><Actions><Action IsActive="True" IsSystem="True" IsCustomized="True" ActionName="Release" ActionType="G" /></Actions><WorkflowContainer><Workflow IsActive="True" IsSystem="True" IsCustomized="True" WorkflowID="SO" /></WorkflowContainer></Automation></Customization>');
  expect(tests('Screen SO301000', modified)).toEqual([
    'Open screen SO301000 and open an existing record. => The screen and the record open with no error message.',
    `On screen SO301000, use the standard action Release as you normally would. => It still works. The package changes this action. ${AS_AGREED}`,
    `On screen SO301000, take a document of type SO through every step, from new to finished. => Each step still works and the agreed changes are there. The package changes this process. ${AS_AGREED}`]);
});

it('covers reports, menus and added fields for the end user', () => {
  expect(tests('Reports')).toEqual(['Print the report zz641000.rpx from a real record. => It prints. The layout, logo, totals and page breaks are right and the data is correct.']);
  expect(tests('Menus')).toEqual([
    'Find “Loyalty Tiers” in the menu and open it. => It is where you expect and opens screen ZZ301000.',
    'Find “Loyalty History” in the menu and open it. => It is where you expect and opens screen ZZ401000.',
    'Find “External Loyalty Portal” in the menu and open it. => It is where you expect and opens the right screen.',
    'Open the main menu and find the workspace or workspaces: Loyalty. => Each one is in the menu and shows the right screens.']);
  expect(tests('Added fields')[0]).toBe('Enter a value in the field UsrLoyaltyPoints (stored on PX.Objects.SO.SOOrder), save, close the record and open it again. => The value you entered is still there.');
});

it('calls out compiled code for separate documentation and testing, with rows to record it', () => {
  const built = plan();
  expect(built.compiled).toEqual(['Bin\\Fictional.Loyalty.dll']);
  expect(section('Compiled code').intro).toBe('The package holds the compiled code files below. Nothing in this document describes or tests what they do.');
  expect(tests('Compiled code')).toEqual([
    'Get a written description of what Bin\\Fictional.Loyalty.dll does from the developer who built it. => The description has been received, is detailed enough to test from, and is attached to this document.',
    'Write a test for each behaviour in the description of Bin\\Fictional.Loyalty.dll, and run it. => Every behaviour has a test and a result, recorded in a separate test script.']);
  const callout = uatDocument(built).find(block => block.kind === 'callout') as Extract<DocBlock, { kind: 'callout' }>;
  expect(callout.title).toBe(COMPILED_TITLE);
  expect(callout.lines.join(' ')).toContain('This package contains compiled code: Bin\\Fictional.Loyalty.dll.');
  expect(callout.lines.join(' ')).toContain('must be tested with its own test script');
  // The warning sits above the instructions, before any test.
  const kinds = uatDocument(built).map(block => block.kind);
  expect(kinds.indexOf('callout')).toBeLessThan(kinds.indexOf('tests'));
  // A package without a .dll still says so, in the box and in the consultant's part.
  const none = plan('<Customization><Graph ClassName="LoyaltyEntry" FileType="NewGraph" /></Customization>');
  expect(none.compiled).toEqual([]);
  expect(section('Compiled code', none)).toMatchObject({ intro: 'The package lists no compiled code file (.dll).', rows: [] });
  expect((uatDocument(none).find(block => block.kind === 'callout') as Extract<DocBlock, { kind: 'callout' }>).lines[0]).toContain('lists no compiled code file');
  expect(tests('Code in the package', none)).toEqual(['Get the developer’s description of the code item LoyaltyEntry (NewGraph) and test each behaviour in it. => Each behaviour described has been tested and passed.'.replace('’', "'")]);
});

it('gives the consultant the publish, database, coverage and unlisted-item checks', () => {
  expect(tests('Before testing starts')[1]).toBe('Compare the site\'s Acumatica version with the version the package was built for (26.100). => They match, or the difference has been agreed.');
  expect(tests('Database')).toContain('After publishing, check the table SOOrder: UsrLoyaltyPoints (int), new; UsrLoyaltyTier (nvarchar), new; OrderDesc (nvarchar). => The columns exist and the records that were already there are unchanged.');
  expect(tests('Database')).toContain('Check the database script for ZZSeedTiers. => It ran without error and the data is as the developer describes.');
  expect(tests('Classic and Modern UI gaps').map(test => test.split(' is customized')[0].split(' has Modern')[0])).toEqual(['~/pages/ar/ar301000.aspx', 'Pages\\ZZ\\ZZ401000.aspx', 'Screen zzly5010']);
  expect(tests('Generic inquiries')).toContain('Open the generic inquiry ZZ-LoyaltyOrders (ZZGI0001) and check its results and filters. => It opens with no error message and shows the expected columns and rows.');
  expect(tests('Dashboards')).toEqual(['Open the dashboard Loyalty Overview (ZZ0001DB). => It opens with no error message and every widget loads its data.']);
  expect(tests('Access rights')).toEqual([`Sign in as an ordinary user with the agreed role and open Loyalty Tiers (ZZ301000) (GrantAll). => Access matches what was agreed for each role. ${AS_AGREED}`]);
  expect(tests('Shared filters')).toEqual(['Select the shared filter Gold Tier Orders (SO301000) and verify the displayed records. => The filter is selectable and returns the agreed subset of records with no error.']);
  expect(tests('Business events')).toEqual([`Trigger or review the business event ZZ-LoyaltyTierChanged (ZZ301000) on Business Events (SM302050). => The event fires and completes its subscribers as agreed. ${AS_AGREED}`]);
  expect(tests('Items this document does not list')).toEqual([
    'The package also holds 1 item of type Locale. Find it in the Customization Project Editor and test it. => Each one is named in Notes with its own result.',
    'The package also holds 1 item of type OAuthClient. Find it in the Customization Project Editor and test it. => Each one is named in Notes with its own result.']);
});

it('carries only names: no source, script, markup or definition reaches the document', () => {
  const parts = docxParts(uatDocument(plan()), { footer: 'x' });
  expect(Object.values(parts).join('')).not.toContain('SECRET');
  expect(JSON.stringify(plan())).not.toContain('SECRET');
});

it('handles an empty package and names the saved file safely', () => {
  const empty = plan('<Customization />', 'Empty.zip');
  expect(empty.parts[0].sections).toEqual([]);
  expect(empty.parts[1].sections.map(item => item.title)).toEqual(['Before testing starts', 'Compiled code']);
  expect(uatDocument(empty).some(block => block.kind === 'text' && block.text === 'The package contains nothing to test in this part.')).toBe(true);
  expect(packageLabel('Acme[26.100][1.0].zip')).toBe('Acme[26.100][1.0]');
  expect(uatFileName('project.xml')).toBe('project UAT.docx');
  expect(uatFileName('a/b\\c:d*e?"f<g>h|.zip')).toBe('a_b_c_d_e__f_g_h_ UAT.docx');
  expect(uatFileName('.zip')).toBe('.zip UAT.docx');
  expect(uatFileName('....zip')).toBe('Package UAT.docx');
});

it('writes a Word file whose parts are well-formed and whose boxes match the tests', () => {
  const built = plan(), bytes = docxBytes(uatDocument(built), { footer: built.title });
  expect(DOCX_TYPE).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const files = unzipSync(bytes);
  expect(Object.keys(files)).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/footer1.xml', 'word/_rels/document.xml.rels']);
  for (const [name, data] of Object.entries(files)) expect(parse(strFromU8(data)).getElementsByTagName('parsererror').length, name).toBe(0);
  const body = strFromU8(files['word/document.xml']);
  // Three clickable boxes per test, and three per sign-off line.
  expect(body.match(/<w14:checkbox>/g)!.length).toBe(built.testCount * 3 + 6);
  expect(body).toContain('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>');
  expect(body).toContain(COMPILED_TITLE);
  expect(body.match(/<w:tblHeader\/>/g)!.length).toBeGreaterThan(10);
  for (const heading of ['#', 'Test', 'Expected result', 'Pass', 'Fail', 'Other', 'Notes']) expect(body).toContain(`<w:t xml:space="preserve">${heading}</w:t>`);
  expect(strFromU8(files['word/footer1.xml'])).toContain('User acceptance tests: Fictional[26.100][1.0]');
  // Every part is declared and linked.
  expect(strFromU8(files['[Content_Types].xml'])).toContain('/word/footer1.xml');
  expect(strFromU8(files['word/_rels/document.xml.rels'])).toContain('Target="footer1.xml"');
});

it('escapes whatever a package name holds and writes a ZIP any reader accepts', () => {
  expect(xmlText('a<b>&"c\u0000\u0007\u001F d\uD800e \u{1F600}')).toBe('a&lt;b&gt;&amp;&quot;c de \u{1F600}');
  const hostile = docxParts([{ kind: 'tests', rows: [{ id: 'U-1', test: '</w:t><w:evil/>', expected: 'a & b' }] }], { footer: '<&>' });
  expect(parse(hostile['word/document.xml']).getElementsByTagName('parsererror').length).toBe(0);
  expect(hostile['word/document.xml']).not.toContain('<w:evil/>');
  const data = new TextEncoder().encode('fictional content '.repeat(50));
  const zip = storedZip([{ name: 'a.xml', data }, { name: 'dir/b.xml', data: new Uint8Array(0) }]);
  expect(Object.keys(unzipSync(zip))).toEqual(['a.xml', 'dir/b.xml']);
  expect(Array.from(unzipSync(zip)['a.xml'])).toEqual(Array.from(data));
  // The checksum in the local header is the standard CRC-32 of the entry.
  expect(new DataView(zip.buffer).getUint32(14, true)).toBe(crc32(data));
  expect(Array.from(storedZip([{ name: 'a.xml', data }]))).toEqual(Array.from(storedZip([{ name: 'a.xml', data }])));
});

it('builds a combined multi-package UAT plan with publish order, conflicts, combined coverage, and valid DOCX XML', () => {
  const pkgA = inventoryFromProject(parse('<Customization level="10" product-version="26.100"><Page path="~/Pages/SO/SO301000.aspx" /><Page path="~/Pages/AR/AR301000.aspx" /><File AppRelativePath="Bin\\First.dll" /></Customization>'))!;
  const pkgB = inventoryFromProject(parse('<Customization level="20" product-version="26.100"><Page path="~/Pages/SO/SO301000.aspx" /><PerTenantFile AppRelativePath="screens/AR/AR301000/x.html" ScreenId="AR301000" /></Customization>'))!;
  const multi = analyzePackages([{ fileName: 'Second.zip', inventory: pkgB }, { fileName: 'First.zip', inventory: pkgA }]);
  expect(multiUatFileName(multi)).toBe('First + 1 more UAT.docx');

  const combined = buildMultiUatPlan(multi, '11 December 2026');
  expect(combined.title).toBe('User acceptance tests: 2 packages');
  expect(combined.compiled).toEqual(['First.zip: Bin\\First.dll']);
  expect(combined.facts[0]).toEqual(['Packages (publish order)', '1. First.zip (level 10) → 2. Second.zip (level 20)']);

  // AR301000 has Classic in First.zip and Modern in Second.zip -> combined screen has both, no UI gap!
  const arSection = combined.parts[0].sections.find(s => s.title === 'Screen AR301000')!;
  expect(arSection.intro).toContain('Packages: First.zip, Second.zip.');
  expect(arSection.rows).toHaveLength(2);

  // Consultant part includes Conflicts and overlaps (SO301000) and only SO301000 as a Classic-only gap.
  const consultant = combined.parts[1].sections;
  expect(consultant.map(s => s.title)).toEqual(['Before testing starts', 'Conflicts and overlaps', 'Compiled code', 'Classic and Modern UI gaps']);
  expect(consultant[1].rows[0].test).toContain('Classic page: ~/Pages/SO/SO301000.aspx');
  expect(consultant[3].rows).toHaveLength(1);
  expect(consultant[3].rows[0].test).toContain('SO301000.aspx');

  // Generates well-formed DOCX XML with matching checkbox count.
  const bytes = docxBytes(uatDocument(combined), { footer: combined.title });
  const files = unzipSync(bytes);
  for (const [name, data] of Object.entries(files)) expect(parse(strFromU8(data)).getElementsByTagName('parsererror').length, name).toBe(0);
  expect(strFromU8(files['word/document.xml']).match(/<w14:checkbox>/g)!.length).toBe(combined.testCount * 3 + 6);
});
