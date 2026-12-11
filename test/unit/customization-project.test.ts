import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { COMBINED_COVERAGE_HINT, CONFLICTS_HINT, COVERAGE_HINT, ENTRY_LIMIT, NAME_LIMIT, NO_NAME, analyzePackages, compiledFiles, compiledWarning, diffMarkdown, diffPackages, inventoryFromProject, inventoryMarkdown, inventorySummary, multiInventoryMarkdown, otherItemsText, touchedScreenIds } from '../../packages/core/src/customization-project';

const xml = readFileSync('test/fixtures/project.xml', 'utf8');
const parse = (text: string) => new DOMParser().parseFromString(text, 'application/xml');
const fixture = () => inventoryFromProject(parse(xml))!;
const group = (id: string, inventory = fixture()) => inventory.groups.find(item => item.id === id)!;

it('reads the package details and lists the groups in a fixed order', () => {
  const inventory = fixture();
  expect(inventory).toMatchObject({ productVersion: '26.100', description: 'Fictional loyalty add-on', level: '200', isv: true });
  expect(inventory.groups.map(item => item.id)).toEqual(['pages', 'modern', 'automation', 'code', 'dacs', 'tables', 'sql', 'mobile', 'sitemap', 'inquiries', 'dashboards', 'rights', 'bpevents', 'filters', 'reports', 'wiki', 'files']);
  expect(inventorySummary(inventory)).toBe('4 Classic pages · 5 Modern UI screens · 3 workflow items · 2 code items · 1 data access class · 2 table changes · 4 database scripts · 4 mobile app screens · 4 site map entries · 2 generic inquiries · 1 dashboard · 1 access rights entry · 1 business event · 1 shared filter · 1 report · 2 wiki articles · 4 files');
});

it('names every item from its own attribute', () => {
  expect(group('pages').entries).toEqual([{ name: '~/pages/zz/zz301000.aspx' }, { name: '~/pages/so/so301000.aspx' }, { name: '~/pages/ar/ar301000.aspx' }, { name: '~/pages/zz/zzly6010.aspx' }]);
  expect(group('code').entries).toEqual([{ name: 'LoyaltyEntry', note: 'NewGraph, new' }, { name: 'SOOrderEntry', note: 'ExistingGraph' }]);
  expect(group('dacs').entries).toEqual([{ name: 'PX.Objects.SO.SOOrder', children: ['UsrLoyaltyPoints (int)', 'UsrLoyaltyTier (string)', `${NO_NAME} (bool)`] }]);
  expect(group('reports').entries).toEqual([{ name: 'zz641000.rpx' }]);
  expect(group('wiki').entries).toEqual([{ name: 'Loyalty_Guide', note: 'folder' }, { name: 'Loyalty_Tiers' }]);
  expect(group('files').entries).toEqual([{ name: 'Bin\\Fictional.Loyalty.dll', note: 'compiled code, contents not listed' }, { name: 'Pages\\ZZ\\ZZ301000.aspx' }, { name: 'Pages\\ZZ\\ZZ401000.aspx' }, { name: 'Pages\\ZZ\\ZZ401000.aspx.cs' }]);
});

it('merges two items for one table and marks new columns', () => {
  expect(group('tables')).toMatchObject({ count: 2, entries: [
    { name: 'SOOrder', children: ['UsrLoyaltyPoints (int), new', 'UsrLoyaltyTier (nvarchar), new', 'OrderDesc (nvarchar)'] },
    { name: 'ZZLoyaltyTier' }] });
});

it('tells a table definition from a script whether it is an attribute, a CDATA child or a child element', () => {
  expect(group('sql').entries).toEqual([
    { name: 'ZZLoyaltyTier', note: 'table definition' }, { name: 'ZZSeedTiers', note: 'script' },
    { name: 'ZZLoyaltyHistory', note: 'table definition' }, { name: 'ZZLoyaltyAudit', note: 'script' }]);
});

it('groups Modern UI files by Screen ID and names a file without one by its path', () => {
  expect(group('modern').entries).toEqual([
    { name: 'screens\\shared\\loyalty-badge.css' },
    { name: 'ZZ301000', note: '2 files' },
    { name: 'SO301000', note: '1 file, includes extension files' },
    { name: 'ZZLY6010', note: '1 file' },
    { name: 'zzly5010', note: '1 file' }]);
});

it('names the compiled code files and says who has to explain them', () => {
  expect(compiledFiles(fixture())).toEqual(['Bin\\Fictional.Loyalty.dll']);
  expect(compiledWarning(fixture())).toEqual([
    'This package contains compiled code: Bin\\Fictional.Loyalty.dll.',
    'Compiled code cannot be read from the package. The package\u2019s developer will need to tell you what to expect from this code.']);
  const two = inventoryFromProject(parse('<Customization><File AppRelativePath="Bin\\A.DLL" /><File AppRelativePath="Bin\\B.dll" /><File AppRelativePath="Bin\\B.pdb" /><File AppRelativePath="Pages\\ZZ\\dll.aspx" /></Customization>'))!;
  expect(compiledWarning(two)[0]).toBe('This package contains compiled code: Bin\\A.DLL, Bin\\B.dll.');
  expect(compiledWarning(inventoryFromProject(parse('<Customization><Graph ClassName="A" /><File AppRelativePath="Pages\\ZZ\\ZZ301000.aspx" /></Customization>'))!)).toEqual([]);
});

it('compares Classic pages with Modern UI screens by name, inside the package', () => {
  expect(fixture().coverage).toEqual({ id: 'coverage', title: 'Classic and Modern UI', count: 3, hint: COVERAGE_HINT, entries: [
    // A customized page with no Modern UI files, and a new page shipped as a file; its code-behind is not a page.
    { name: 'Classic only', note: '2 pages', children: ['~/pages/ar/ar301000.aspx', 'Pages\\ZZ\\ZZ401000.aspx'] },
    { name: 'Modern UI only', note: '1 screen', children: ['zzly5010'] },
    // Names match whatever their case, and a customization's own ID shape (ZZLY6010) matches like any other.
    { name: 'In both', note: '3 screens', children: ['ZZ301000', 'SO301000', 'ZZLY6010'] }] });
});

it('says "none" for an empty side and leaves the comparison out when there is nothing to compare', () => {
  const matched = inventoryFromProject(parse('<Customization><Page path="~/Pages/SO/SO301000.aspx" /><PerTenantFile AppRelativePath="screens/SO/SO301000/extensions/x.html" ScreenId="SO301000" /></Customization>'))!;
  expect(matched.coverage).toMatchObject({ count: 0, entries: [{ name: 'Classic only', note: 'none' }, { name: 'Modern UI only', note: 'none' }, { name: 'In both', note: '1 screen', children: ['SO301000'] }] });
  const classicOnly = inventoryFromProject(parse('<Customization><Page path="~/pages/so/so301000.aspx" /><Page path="~/pages/so/so301000.aspx" /><Page path="~/genericinquiry/launcher" /></Customization>'))!;
  // The same page twice is one page; a path that is not an .aspx page is not compared.
  expect(classicOnly.coverage).toMatchObject({ count: 1, entries: [{ name: 'Classic only', note: '1 page', children: ['~/pages/so/so301000.aspx'] }, { note: 'none' }, { note: 'none' }] });
  // A Modern UI file without a ScreenId is not a screen, and a file outside Pages is not a page.
  expect(inventoryFromProject(parse('<Customization><PerTenantFile AppRelativePath="screens/shared/x.css" /><File AppRelativePath="Frames/custom.aspx" /><Graph ClassName="A" /></Customization>'))!.coverage).toBeNull();
  const markdown = inventoryMarkdown('Fictional.zip', fixture());
  expect(markdown).toContain(`\n## Classic and Modern UI: 3 on one side only\n\n${COVERAGE_HINT}\n\n- Classic only — 2 pages\n  - ~/pages/ar/ar301000.aspx\n`);
  expect(markdown.indexOf('## Classic and Modern UI')).toBeLessThan(markdown.indexOf('## Customized Classic pages'));
});

it('lists only the new and modified parts of a screen’s workflow, with each action’s type', () => {
  expect(group('automation').entries.map(({ segments, workflow, ...entry }) => entry)).toEqual([
    // New parts first, then modified ones; a modified workflow is followed by what changed inside it.
    { name: 'ZZ301000', note: '3 new actions, 1 modified action, 1 field, 1 new workflow, 1 modified workflow, 1 modified action category', children: [
      'Action: loyaltyHistory “Loyalty History” — Navigation: Side panel, ZZ401000 (new)',
      'Action: printLoyaltyStatement “Print Loyalty Statement” — Run report, ZZ641000, New Tab (new)',
      'Action: findTiers “Find Tiers” — Navigation: Search records, ZZ301000, Pop-Up Window (new)',
      'Action: putOnHold — Graph Action (modified, inactive)',
      'Field: UsrLoyaltyTier (PX.Objects.SO.SOOrder) “Loyalty Tier”',
      'Workflow: LY “Loyalty Order” (new)',
      'Workflow: SO “Sales Order” (modified)',
      'Workflow SO: state H, action loyaltyHistory (new)',
      'Workflow SO: state H, field UsrLoyaltyTier (PX.Objects.SO.SOOrder) (new)',
      'Workflow SO: transition H → N on Release (modified)',
      'Workflow SO: state N, on entering sets field UsrLoyaltyPoints (new)',
      'Workflow SO: StateWidget (new)',
      'Not listed: 1 unchanged system action, 1 unchanged system workflow'] },
    // Two items for one screen are one entry; a repeated action is listed once, and an unknown type or part keeps the file's own code or name.
    { name: 'SO301000', note: '3 new actions, also Conditions', children: [
      'Action: printLoyaltyCard “Print Loyalty Card” — Run report, ZZ641000, New Tab (new)',
      'Action: futureKind — type Z (new)',
      `Action: ${NO_NAME} (new)`] },
    // A screen whose item carries only standard parts says so instead of listing them.
    { name: 'AR301000', note: 'nothing new or modified', children: ['Not listed: 1 unchanged system action'] }]);
});

it('marks which run of each workflow line names an action, a field or a workflow', () => {
  const [screen, , standard] = group('automation').entries;
  // The runs of a line join to exactly the line, so the Markdown and the coloured view cannot drift apart.
  expect(screen.segments!.map(runs => runs.map(part => part.text).join(''))).toEqual(screen.children);
  const marked = (text: string) => screen.segments![screen.children!.indexOf(text)].filter(part => part.kind).map(part => `${part.kind}=${part.text}`);
  expect(marked('Action: loyaltyHistory “Loyalty History” — Navigation: Side panel, ZZ401000 (new)')).toEqual(['action=Action: loyaltyHistory']);
  expect(marked('Field: UsrLoyaltyTier (PX.Objects.SO.SOOrder) “Loyalty Tier”')).toEqual(['field=Field: UsrLoyaltyTier']);
  expect(marked('Workflow: SO “Sales Order” (modified)')).toEqual(['workflow=Workflow: SO']);
  expect(marked('Workflow SO: state H, action loyaltyHistory (new)')).toEqual(['workflow=Workflow SO', 'action=action loyaltyHistory']);
  expect(marked('Workflow SO: state H, field UsrLoyaltyTier (PX.Objects.SO.SOOrder) (new)')).toEqual(['workflow=Workflow SO', 'field=field UsrLoyaltyTier']);
  expect(marked('Workflow SO: transition H → N on Release (modified)')).toEqual(['workflow=Workflow SO', 'action=Release']);
  expect(marked('Workflow SO: state N, on entering sets field UsrLoyaltyPoints (new)')).toEqual(['workflow=Workflow SO', 'field=field UsrLoyaltyPoints']);
  expect(marked('Not listed: 1 unchanged system action, 1 unchanged system workflow')).toEqual([]);
  // Entries with nothing to colour, and every other group, carry no runs.
  expect(standard.segments).toBeUndefined();
  expect(fixture().groups.filter(item => item.id !== 'automation').flatMap(item => item.entries).some(entry => entry.segments)).toBe(false);
  // A long name is cut inside its run and the line still ends at the limit.
  const long = inventoryFromProject(parse(`<Customization><Automation screen="ZZ301000"><Actions><Action IsActive="True" ActionName="${'A'.repeat(NAME_LIMIT + 40)}" DisplayName="Caption" /></Actions></Automation></Customization>`))!;
  const entry = group('automation', long).entries[0];
  expect(entry.children![0]).toHaveLength(NAME_LIMIT);
  expect(entry.segments![0]).toEqual([{ kind: 'action', text: entry.children![0] }]);
});

it('gives the same new and modified workflow parts as data', () => {
  const [screen, second, standard] = group('automation').entries;
  expect(screen.workflow!.actions).toEqual([
    { name: 'loyaltyHistory', caption: 'Loyalty History', change: 'new', inactive: false, typeCode: 'P', type: 'Navigation: Side panel', destination: 'ZZ401000', window: '' },
    { name: 'printLoyaltyStatement', caption: 'Print Loyalty Statement', change: 'new', inactive: false, typeCode: 'R', type: 'Run report', destination: 'ZZ641000', window: 'New Tab' },
    { name: 'findTiers', caption: 'Find Tiers', change: 'new', inactive: false, typeCode: 'S', type: 'Navigation: Search records', destination: 'ZZ301000', window: 'Pop-Up Window' },
    { name: 'putOnHold', caption: '', change: 'modified', inactive: true, typeCode: 'G', type: 'Graph Action', destination: '', window: '' }]);
  expect(screen.workflow!.fields).toEqual([{ name: 'UsrLoyaltyTier', object: 'PX.Objects.SO.SOOrder', caption: 'Loyalty Tier' }]);
  expect(screen.workflow!.workflows).toEqual([
    { id: 'LY', description: 'Loyalty Order', change: 'new', inactive: false, changes: [] },
    { id: 'SO', description: 'Sales Order', change: 'modified', inactive: false, changes: [
      'state H, action loyaltyHistory (new)', 'state H, field UsrLoyaltyTier (PX.Objects.SO.SOOrder) (new)', 'transition H → N on Release (modified)',
      'state N, on entering sets field UsrLoyaltyPoints (new)', 'StateWidget (new)'] }]);
  // A repeated action is one action; an unknown type keeps its code.
  expect(second.workflow!.actions.map(action => `${action.name}:${action.type}`)).toEqual(['printLoyaltyCard:Run report', 'futureKind:type Z', `${NO_NAME}:`]);
  expect(standard.workflow).toEqual({ actions: [], fields: [], workflows: [] });
  expect(JSON.stringify(group('automation'))).not.toContain('SECRET');
});

it('leaves unchanged system parts out and reads nothing else from a workflow item', () => {
  const text = JSON.stringify(group('automation'));
  // Release is a standard action: it appears only where a modified transition names it.
  expect(text).not.toContain('Action: Release');
  expect(text).not.toContain('Workflow: QT');
  expect(text).not.toContain('state N, action');
  // A new workflow is new throughout, so its states and transitions are not repeated.
  expect(text).not.toContain('Workflow LY:');
  for (const hidden of ['SECRET', 'Category:', 'Param', 'Condition:', '00000000']) expect(text).not.toContain(hidden);
  const bare = inventoryFromProject(parse('<Customization><Automation screen="ZZ301000" /><Automation /></Customization>'))!;
  expect(group('automation', bare).entries.map(({ workflow, ...entry }) => entry)).toEqual([{ name: 'ZZ301000', note: 'nothing new or modified' }, { name: NO_NAME, note: 'nothing new or modified' }]);
});

it('lists mobile changes by the names the file uses', () => {
  expect(group('mobile').entries).toEqual([{ name: 'ZZ301000', note: 'add, update' }, { name: 'SO301000', note: 'update' }, { name: 'GL301000', note: 'remove' }, { name: 'sitemap', note: 'update' }]);
});

it('lists site map rows with their Screen ID and the workspaces on one line', () => {
  expect(group('sitemap').entries.map(entry => entry.name)).toEqual(['Loyalty Tiers (ZZ301000)', 'Loyalty History (ZZ401000)', 'External Loyalty Portal', 'Workspaces: Loyalty']);
});

it('lists generic inquiries, dashboards, access rights, business events and shared filters by name only', () => {
  expect(group('inquiries').entries).toEqual([{ name: 'ZZ-LoyaltyOrders (ZZGI0001)' }, { name: 'ZZ-LoyaltyPoints' }]);
  expect(group('dashboards').entries).toEqual([{ name: 'Loyalty Overview (ZZ0001DB)' }]);
  expect(group('rights').entries).toEqual([{ name: 'Loyalty Tiers (ZZ301000)', note: 'GrantAll' }]);
  expect(group('bpevents').entries).toEqual([{ name: 'ZZ-LoyaltyTierChanged (ZZ301000)' }]);
  expect(group('filters').entries).toEqual([{ name: 'Gold Tier Orders (SO301000)' }]);
});

it('lists an unknown item under its own element name and leaves Info out', () => {
  const inventory = fixture();
  expect(inventory.other).toEqual([{ element: 'Locale', count: 1 }, { element: 'OAuthClient', count: 1 }]);
  expect(otherItemsText(inventory)).toBe('Locale × 1, OAuthClient × 1');
});

it('accounts for every root item', () => {
  const doc = parse(xml), inventory = inventoryFromProject(doc)!;
  const names = Array.from(doc.documentElement.children).map(item => item.nodeName);
  const mapped = { Page: 'pages', Graph: 'code', DAC: 'dacs', Sql: 'sql', File: 'files', Report: 'reports', GenericInquiryScreen: 'inquiries', Dashboard: 'dashboards', ScreenWithRights: 'rights', BpEvent: 'bpevents', SharedFilter: 'filters' } as Record<string, string>;
  // Items that are one entry each: the group's count equals the number of items in the file.
  for (const [element, id] of Object.entries(mapped)) expect(group(id, inventory).count).toBe(names.filter(name => name === element).length);
  const known = new Set([...Object.keys(mapped), 'Info', 'Automation', 'Table', 'MobileSiteMap', 'PerTenantFile', 'SiteMapNode', 'WikiArticle', 'DashboardV2', 'PushNotification', 'Webhook', 'WebHook', 'EntityEndpoint', 'XportScenario']);
  expect(inventory.other.reduce((sum, item) => sum + item.count, 0)).toBe(names.filter(name => !known.has(name)).length);
});

it('never carries source, markup, scripts or definitions into the inventory or the Markdown', () => {
  const inventory = fixture(), text = JSON.stringify(inventory) + inventoryMarkdown('Fictional.zip', inventory);
  expect(xml.match(/SECRET-[A-Z-]+/g)!.length).toBeGreaterThan(15);
  expect(text).not.toContain('SECRET');
  expect(text).not.toContain('PXFormView');
  expect(text).not.toContain('INSERT INTO');
});

it('writes the same names as Markdown', () => {
  const markdown = inventoryMarkdown('Fictional[26.100][1.0].zip', fixture());
  expect(markdown.startsWith('# Fictional[26.100][1.0].zip\n\nBuilt for Acumatica 26.100\nFictional loyalty add-on\nMarked as an ISV solution\n')).toBe(true);
  expect(markdown).toContain('\n## Data access classes (1)\n\n- PX.Objects.SO.SOOrder\n  - UsrLoyaltyPoints (int)\n');
  expect(markdown).toContain('- Bin\\Fictional.Loyalty.dll — compiled code, contents not listed\n');
  expect(markdown).toContain('\n## Generic inquiries (2)\n\n- ZZ-LoyaltyOrders (ZZGI0001)\n- ZZ-LoyaltyPoints\n');
  expect(markdown).toContain('\nAlso contains: Locale × 1, OAuthClient × 1\n');
});

it('lists PushNotification, Webhook, EntityEndpoint and XportScenario by name only without leaking addresses or secrets', () => {
  const expanded = inventoryFromProject(parse(`
    <Customization product-version="26.100">
      <PushNotification><data-set><data><PushNotificationsHook><row Name="OrderSyncHook" Type="WEBHOOK" Address="https://secret.example/token=SECRET-URL" HeaderValue="SECRET-BEARER" Active="True" /></PushNotificationsHook></data></data-set></PushNotification>
      <Webhook><data-set><data><WebHook><row Name="StripeInbound" Handler="SECRET-HANDLER" /></WebHook></data></data-set></Webhook>
      <EntityEndpoint><Endpoint name="LoyaltyAPI" version="24.200.001"><TopLevelEntity name="SECRET-ENTITY" /></Endpoint></EntityEndpoint>
      <XportScenario><data-set><data><SYMapping><row Name="Import Loyalty Tiers" MappingType="I" ScreenID="ZZ301000" /></SYMapping></data></data-set></XportScenario>
    </Customization>
  `))!;
  expect(group('push', expanded).entries).toEqual([{ name: 'OrderSyncHook', note: 'WEBHOOK' }]);
  expect(group('webhooks', expanded).entries).toEqual([{ name: 'StripeInbound' }]);
  expect(group('endpoints', expanded).entries).toEqual([{ name: 'LoyaltyAPI (24.200.001)' }]);
  expect(group('scenarios', expanded).entries).toEqual([{ name: 'Import Loyalty Tiers (ZZ301000)', note: 'import' }]);
  expect(touchedScreenIds([expanded])).toEqual(['ZZ301000']);
  expect(JSON.stringify(expanded)).not.toContain('SECRET');
});

it('diffs two package versions by item and child member names only', () => {
  const oldInv = inventoryFromProject(parse(`
    <Customization product-version="25.200">
      <Page path="~/pages/so/so301000.aspx" />
      <Page path="~/pages/ar/ar301000.aspx" />
      <DAC type="PX.Objects.SO.SOOrder"><Field FieldName="UsrOldField" TypeName="string" /><Field FieldName="UsrKeepField" TypeName="int" /></DAC>
    </Customization>
  `))!;
  const newInv = inventoryFromProject(parse(`
    <Customization product-version="26.100">
      <Page path="~/pages/so/so301000.aspx" />
      <PerTenantFile AppRelativePath="screens/SO/SO301000/x.html" ScreenId="SO301000" />
      <DAC type="PX.Objects.SO.SOOrder"><Field FieldName="UsrKeepField" TypeName="int" /><Field FieldName="UsrNewField" TypeName="bool" /></DAC>
    </Customization>
  `))!;
  const diff = diffPackages({ fileName: 'Loyalty-v1.zip', inventory: oldInv }, { fileName: 'Loyalty-v2.zip', inventory: newInv });
  expect(diff).toMatchObject({ addedCount: 1, removedCount: 1, changedCount: 1, oldVersion: '25.200', newVersion: '26.100' });
  const md = diffMarkdown(diff);
  expect(md).toContain('# Package diff: Loyalty-v1.zip → Loyalty-v2.zip');
  expect(md).toContain('- + Added: SO301000');
  expect(md).toContain('- - Removed: ~/pages/ar/ar301000.aspx');
  expect(md).toContain('- ~ Changed: PX.Objects.SO.SOOrder');
  expect(md).toContain('  - + UsrNewField (bool)');
  expect(md).toContain('  - - UsrOldField (string)');
});

it('uses a placeholder for a missing name and never guesses one', () => {
  const inventory = inventoryFromProject(parse('<Customization><Page /><Graph FileType="NewGraph" /><Table /><Sql /><File /><MobileSiteMap /><Automation /><SiteMapNode /><WikiArticle /><Report /><DAC /></Customization>'))!;
  expect(inventory.groups.map(item => item.entries[0].name)).toEqual(Array(11).fill(NO_NAME));
  expect(inventory).toMatchObject({ productVersion: '', description: '', level: '', isv: false, other: [] });
});

it('cuts long names and stops a group at its entry limit', () => {
  const long = 'N'.repeat(NAME_LIMIT + 50);
  const many = Array.from({ length: ENTRY_LIMIT + 7 }, (_, index) => `<File AppRelativePath="Files\\f${index}.txt" />`).join('');
  const inventory = inventoryFromProject(parse(`<Customization description="${long}"><Page path="${long}" /><DAC type="A"><Field FieldName="${long}" TypeName="int" /></DAC>${many}</Customization>`))!;
  expect(inventory.description).toHaveLength(NAME_LIMIT);
  expect(group('pages', inventory).entries[0].name).toHaveLength(NAME_LIMIT);
  expect(group('dacs', inventory).entries[0].children![0]).toHaveLength(NAME_LIMIT);
  expect(group('files', inventory)).toMatchObject({ count: ENTRY_LIMIT + 7 });
  expect(group('files', inventory).entries).toHaveLength(ENTRY_LIMIT);
  expect(inventoryMarkdown('p.zip', inventory)).toContain('- and 7 more\n');
});

it('returns an empty inventory for an empty project and null for anything that is not a project', () => {
  const empty = inventoryFromProject(parse('<Customization level="" description="" product-version="26.100" />'))!;
  expect(empty.groups).toEqual([]);
  expect(inventorySummary(empty)).toBe('');
  expect(inventoryMarkdown('Empty.zip', empty)).toBe('# Empty.zip\n\nBuilt for Acumatica 26.100\nThis project has no items.\n');
  expect(inventoryFromProject(parse('<Project><Page path="x" /></Project>'))).toBeNull();
  expect(inventoryFromProject(parse('this is not xml'))).toBeNull();
});

it('extracts distinct 8-character Screen IDs touched by one or more packages', () => {
  expect(touchedScreenIds([fixture()])).toEqual(['AR301000', 'SO301000', 'ZZ0001DB', 'ZZ301000', 'ZZ401000', 'ZZGI0001', 'ZZLY5010', 'ZZLY6010']);
});

it('detects conflicts across packages in publish order and resolves split Classic/Modern coverage', () => {
  const pkgB = inventoryFromProject(parse(
    '<Customization level="200" product-version="26.100">' +
    '<Page path="~/pages/so/so301000.aspx" />' +
    '<PerTenantFile AppRelativePath="screens/AR/AR301000/extensions/AR301000_ext.html" ScreenId="AR301000" />' +
    '<Graph ClassName="SOOrderEntry" FileType="ExistingGraph" />' +
    '<DAC type="PX.Objects.SO.SOOrder"><Field FieldName="UsrLoyaltyTier" TypeName="string" /><Field FieldName="UsrOther" TypeName="bool" /></DAC>' +
    '<File AppRelativePath="Bin\\Shared.Helper.dll" />' +
    '</Customization>'
  ))!;
  const pkgA = inventoryFromProject(parse(
    '<Customization level="100" product-version="26.100">' +
    '<Page path="~/pages/so/so301000.aspx" />' +
    '<Page path="~/pages/ar/ar301000.aspx" />' +
    '<Graph ClassName="SOOrderEntry" FileType="ExistingGraph" />' +
    '<DAC type="PX.Objects.SO.SOOrder"><Field FieldName="UsrLoyaltyTier" TypeName="string" /></DAC>' +
    '<File AppRelativePath="Bin\\Shared.Helper.dll" />' +
    '</Customization>'
  ))!;

  // Input intentionally out of publish order: pkgB (200) before pkgA (100)
  const analysis = analyzePackages([{ fileName: 'HighLevel.zip', inventory: pkgB }, { fileName: 'Base.zip', inventory: pkgA }]);
  expect(analysis.packages.map(p => p.fileName)).toEqual(['Base.zip', 'HighLevel.zip']);
  expect(analysis.conflicts.hint).toBe(CONFLICTS_HINT);
  expect(analysis.conflicts.count).toBe(4);
  const byName = Object.fromEntries(analysis.conflicts.entries.map(e => [e.name, e]));
  expect(byName['Classic page: ~/pages/so/so301000.aspx'].children).toEqual(['Base.zip (level 100)', 'HighLevel.zip (level 200)']);
  expect(byName['Code item: SOOrderEntry'].children).toEqual(['Base.zip (level 100)', 'HighLevel.zip (level 200)']);
  expect(byName['Data access class: PX.Objects.SO.SOOrder'].children).toEqual(['Base.zip (level 100)', 'HighLevel.zip (level 200)', 'Overlapping members: UsrLoyaltyTier']);
  expect(byName['Compiled code (.dll): Bin\\Shared.Helper.dll'].children).toEqual(['Base.zip (level 100)', 'HighLevel.zip (level 200)']);

  // AR301000 is Classic in Base.zip and Modern in HighLevel.zip -> resolved as In both (split across packages)!
  expect(analysis.coverage!.hint).toBe(COMBINED_COVERAGE_HINT);
  expect(analysis.coverage!.entries).toEqual([
    { name: 'Classic only', note: '1 page', children: ['~/pages/so/so301000.aspx'] },
    { name: 'Modern UI only', note: 'none' },
    { name: 'In both', note: '1 screen', children: ['AR301000 (split across packages)'] }
  ]);
  expect(analysis.compiled).toEqual([
    { fileName: 'Base.zip', files: ['Bin\\Shared.Helper.dll'] },
    { fileName: 'HighLevel.zip', files: ['Bin\\Shared.Helper.dll'] }
  ]);

  const md = multiInventoryMarkdown(analysis);
  expect(md).toContain('# Customization package comparison (2 packages)');
  expect(md).toContain('## Conflicts across packages (4)');
  expect(md).toContain('AR301000 (split across packages)');
});
