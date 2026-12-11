import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { mountCustomizationsPanel } from '../../apps/toolkit/src/features/customizations/panel';
import type { PanelServices } from '../../apps/toolkit/src/services';
import { unzipSync, strFromU8 } from 'fflate';
import { DOCX_TYPE } from '../../packages/core/src/docx';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const XML = readFileSync('test/fixtures/project.xml', 'utf8');
const SMALL = '<Customization product-version="26.100"><Page path="~/pages/zz/zz301000.aspx" /></Customization>';
const packageBytes = (xml = XML) => zipSync({ 'project.xml': strToU8(xml), 'Bin/Fictional.Loyalty.dll': strToU8('SECRET-COMPILED-CODE') });
/** A stand-in for a chosen file; `gate` holds its reads back so two loads can be made to finish out of order. */
function file(name: string, bytes: Uint8Array, gate: Promise<void> = Promise.resolve()) {
  return { name, size: bytes.length, slice: (start: number, end: number) => ({ arrayBuffer: () => gate.then(() => bytes.slice(start, end).buffer) }) } as unknown as File;
}
function mount(openUpgradeScreens = vi.fn()) {
  document.body.innerHTML = readFileSync('apps/toolkit/public/panel.html', 'utf8');
  const container = document.querySelector<HTMLElement>('[data-feature=customizations]')!;
  const feature = mountCustomizationsPanel(container, { page: null, field: null, openUpgradeScreens } as unknown as PanelServices);
  const $ = (selector: string) => container.querySelector<HTMLElement>(selector)!;
  const status = () => $('#cz-status').textContent;
  const drag = (type: string, files: unknown[], target: Element = container, types = ['Files']) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: { types, files, dropEffect: '' } });
    target.dispatchEvent(event);
    return event as Event & { dataTransfer: { dropEffect: string } };
  };
  const choose = (...chosen: File[]) => {
    const input = $('#cz-file') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: chosen });
    input.dispatchEvent(new Event('change'));
  };
  const shown = () => vi.waitFor(() => expect($('#cz-result').hidden).toBe(false));
  return { container, feature, $, status, drag, choose, shown, openUpgradeScreens };
}
const groupTitles = (container: HTMLElement) => [...container.querySelectorAll('.cz-group > summary span')].map(item => item.textContent);

it('starts empty and shows the inventory of a chosen package', async () => {
  const { container, $, status, choose, shown } = mount();
  expect($('#cz-result').hidden).toBe(true);
  expect(($('#cz-copy') as HTMLButtonElement).disabled && ($('#cz-clear') as HTMLButtonElement).disabled).toBe(true);
  choose(file('Fictional[26.100][1.0].zip', packageBytes()));
  expect(status()).toBe('Reading…');
  await shown();
  expect(status()).toBe('');
  expect($('#cz-name').textContent).toBe('Fictional[26.100][1.0].zip');
  expect([...$('#cz-details').children].map(item => item.textContent)).toEqual(['Built for Acumatica 26.100', 'Fictional loyalty add-on', 'Marked as an ISV solution']);
  expect($('#cz-counts').textContent).toContain('4 Classic pages · 5 Modern UI screens · 3 workflow items');
  expect(groupTitles(container)).toEqual(['Classic and Modern UI', 'Customized Classic pages', 'Modern UI screens', 'Workflows and automation', 'Code items', 'Data access classes', 'Table changes', 'Database scripts', 'Mobile app screens', 'Site map', 'Generic inquiries', 'Dashboards', 'Access rights', 'Business events', 'Shared filters', 'Reports', 'Wiki articles', 'Files']);
  expect($('#cz-other').textContent).toBe('Also contains: Locale × 1, OAuthClient × 1');
  const dac = [...container.querySelectorAll('.cz-entry')].find(entry => entry.querySelector('.cz-name')!.textContent === 'PX.Objects.SO.SOOrder')!;
  expect(dac.querySelector('small')!.textContent).toBe('3 fields');
  expect([...dac.querySelectorAll('li')].map(item => item.textContent)).toContain('UsrLoyaltyPoints (int)');
  // Compiled code is called out between the counts and the sections, naming each file.
  const compiled = $('#cz-compiled');
  expect(compiled.hidden).toBe(false);
  expect([...compiled.children].map(item => item.textContent)).toEqual([
    'This package contains compiled code: Bin\\Fictional.Loyalty.dll.',
    'Compiled code cannot be read from the package. The package\u2019s developer will need to tell you what to expect from this code.']);
  expect(compiled.previousElementSibling).toBe($('#cz-counts'));
  expect(compiled.nextElementSibling).toBe($('#cz-groups'));
  // The Classic and Modern UI comparison comes first and is already open, because screens are on one side only.
  const coverage = $('#cz-coverage') as HTMLDetailsElement;
  expect(coverage).toBe($('#cz-groups').firstElementChild);
  expect(coverage.open).toBe(true);
  expect(coverage.querySelector('summary small')!.textContent).toBe('3 on one side only');
  expect(coverage.querySelector('.cz-hint')!.textContent).toContain('Matched by name inside this package');
  expect([...coverage.querySelectorAll('.cz-entry')].map(entry => entry.querySelector('.cz-head')!.textContent)).toEqual(['Classic only2 pages', 'Modern UI only1 screen', 'In both3 screens']);
  expect([...coverage.querySelectorAll('.cz-entry')[0].querySelectorAll('li')].map(item => item.textContent)).toEqual(['~/pages/ar/ar301000.aspx', 'Pages\\ZZ\\ZZ401000.aspx']);
  // A workflow entry lists what is new or modified, each action with its type; its note already counts them.
  const workflow = [...container.querySelectorAll('.cz-entry')].find(entry => entry.querySelector('.cz-name')!.textContent === 'ZZ301000' && entry.closest('.cz-group')!.querySelector('summary span')!.textContent === 'Workflows and automation')!;
  expect(workflow.querySelector('small')!.textContent).toBe('3 new actions, 1 modified action, 1 field, 1 new workflow, 1 modified workflow, 1 modified action category');
  expect([...workflow.querySelectorAll('li')].map(item => item.textContent).slice(0, 2)).toEqual(['Action: loyaltyHistory “Loyalty History” — Navigation: Side panel, ZZ401000 (new)', 'Action: printLoyaltyStatement “Print Loyalty Statement” — Run report, ZZ641000, New Tab (new)']);
  expect(workflow.textContent).not.toContain('Action: Release');
  // The run that names an action, a field or a workflow carries that kind's class; the rest of the line is plain text.
  const coloured = (text: string) => [...[...workflow.querySelectorAll('li')].find(item => item.textContent === text)!.querySelectorAll('span')].map(span => `${span.className}=${span.textContent}`);
  expect(coloured('Action: loyaltyHistory “Loyalty History” — Navigation: Side panel, ZZ401000 (new)')).toEqual(['cz-action=Action: loyaltyHistory']);
  expect(coloured('Workflow SO: state H, field UsrLoyaltyTier (PX.Objects.SO.SOOrder) (new)')).toEqual(['cz-workflow=Workflow SO', 'cz-field=field UsrLoyaltyTier']);
  expect(coloured('Not listed: 1 unchanged system action, 1 unchanged system workflow')).toEqual([]);
  expect(dac.querySelector('li span')).toBeNull();
  expect(container.textContent).toContain('compiled code, contents not listed');
  expect(container.textContent).not.toContain('SECRET');
  // Choosing the same file again must raise another change.
  expect(($('#cz-file') as HTMLInputElement).value).toBe('');
});

it('shows the same inventory for a dropped package and for a loose project.xml', async () => {
  const first = mount();
  first.drag('drop', [file('Fictional.zip', packageBytes())]);
  await first.shown();
  const fromZip = first.$('#cz-groups').innerHTML;
  const second = mount();
  second.drag('drop', [file('project.xml', strToU8(XML))]);
  await second.shown();
  expect(second.$('#cz-name').textContent).toBe('project.xml');
  expect(second.$('#cz-groups').innerHTML).toBe(fromZip);
});

it('highlights the drop area for dragged files, compares two dropped packages, and rejects empty drops', async () => {
  const { container, $, status, drag, shown, openUpgradeScreens } = mount();
  const over = drag('dragover', []);
  expect(over.defaultPrevented).toBe(true);
  expect(over.dataTransfer.dropEffect).toBe('copy');
  expect(container.classList.contains('cz-over')).toBe(true);
  const pkgA = '<Customization level="100" product-version="26.100"><Page path="~/pages/so/so301000.aspx" /><Page path="~/pages/ar/ar301000.aspx" /><Graph ClassName="SOOrderEntry" /></Customization>';
  const pkgB = '<Customization level="200" product-version="26.100"><Page path="~/pages/so/so301000.aspx" /><PerTenantFile AppRelativePath="screens/AR/AR301000/x.html" ScreenId="AR301000" /><Graph ClassName="SOOrderEntry" /></Customization>';
  drag('drop', [file('b.zip', packageBytes(pkgB)), file('a.zip', packageBytes(pkgA))]);
  expect(container.classList.contains('cz-over')).toBe(false);
  await shown();
  expect($('#cz-name').textContent).toBe('2 packages (publish order)');
  expect(($('#cz-conflicts') as HTMLDetailsElement).open).toBe(true);
  expect($('#cz-conflicts summary small').textContent).toBe('2 conflicts');
  expect($('#cz-coverage').textContent).toContain('AR301000 (split across packages)');
  // Version diff, Copy diff, and Swap old/new appear for a 2-package comparison.
  expect($('#cz-diff').textContent).toContain('Version diff: b.zip → a.zip');
  expect(($('#cz-copy-diff') as HTMLButtonElement).hidden).toBe(false);
  expect(($('#cz-swap-diff') as HTMLButtonElement).hidden).toBe(false);
  ($('#cz-swap-diff') as HTMLButtonElement).click();
  expect($('#cz-diff').textContent).toContain('Version diff: a.zip → b.zip');
  const uatBtn = $('#cz-uat') as HTMLButtonElement;
  expect(uatBtn.disabled).toBe(false);
  const clickedDownloads: string[] = [];
  const urls = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
  urls.createObjectURL = () => 'blob:multi-uat'; urls.revokeObjectURL = () => undefined;
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clickedDownloads.push(this.download); });
  try {
    uatBtn.click();
    expect(clickedDownloads).toEqual(['a + 1 more UAT.docx']);
  } finally { clickSpy.mockRestore(); delete urls.createObjectURL; delete urls.revokeObjectURL; }
  const testBtn = $('#cz-test-upgrade') as HTMLButtonElement;
  expect(testBtn.disabled).toBe(false);
  expect(testBtn.textContent).toBe('Test 2 screens');
  testBtn.click();
  expect(openUpgradeScreens).toHaveBeenCalledWith(['AR301000', 'SO301000'], '2 customization packages');
  // Dragged text or a link carries no file.
  expect(drag('dragover', [], container, ['text/plain']).defaultPrevented).toBe(true);
  expect(container.classList.contains('cz-over')).toBe(false);
  drag('drop', [], container, ['text/plain']);
  expect(status()).toBe('Drop one or more package files.');
});

it('can add a second package with Add package and send a single package’s screens to Upgrade Test', async () => {
  const { $, choose, shown, openUpgradeScreens } = mount();
  choose(file('Fictional.zip', packageBytes()));
  await shown();
  const testBtn = $('#cz-test-upgrade') as HTMLButtonElement;
  expect(testBtn.textContent).toBe('Test 8 screens');
  testBtn.click();
  expect(openUpgradeScreens).toHaveBeenCalledWith(['AR301000', 'SO301000', 'ZZ0001DB', 'ZZ301000', 'ZZ401000', 'ZZGI0001', 'ZZLY5010', 'ZZLY6010'], 'Fictional.zip');
  // Clicking Add package appends instead of replacing.
  ($('#cz-add') as HTMLButtonElement).click();
  choose(file('Extra.zip', packageBytes(SMALL)));
  await vi.waitFor(() => expect($('#cz-name').textContent).toBe('2 packages (publish order)'));
});

it('stops a file dropped elsewhere on the panel from replacing the panel', () => {
  const { drag } = mount();
  const elsewhere = document.querySelector('[data-feature=links]')!;
  const over = drag('dragover', [], elsewhere);
  expect(over.defaultPrevented).toBe(true);
  expect(over.dataTransfer.dropEffect).toBe('none');
  expect(drag('drop', [file('a.zip', packageBytes())], elsewhere).defaultPrevented).toBe(true);
  // Text dragged into a field elsewhere keeps its normal behaviour.
  expect(drag('dragover', [], elsewhere, ['text/plain']).defaultPrevented).toBe(false);
  expect(document.querySelector<HTMLElement>('[data-feature=customizations] #cz-result')!.hidden).toBe(true);
});

it('explains each file it cannot use and leaves the inventory on screen in place', async () => {
  const { $, status, drag, shown } = mount();
  drag('drop', [file('Fictional.zip', packageBytes())]);
  await shown();
  const cases: [Uint8Array, string][] = [
    [zipSync({ 'notes.txt': strToU8('not a package') }), 'That ZIP has no project.xml at its top level, so it is not a customization package.'],
    [strToU8('GIF89a fictional picture bytes'), 'That file is not a customization package or a project.xml.'],
    [strToU8('<Project><Page path="x" /></Project>'), 'That file is not a customization package or a project.xml.'],
    [packageBytes('<Customization><Page path="x"'), 'The project.xml in this file could not be parsed.'],
    [packageBytes('<Project />'), 'That file is not a customization package or a project.xml.']
  ];
  for (const [bytes, message] of cases) {
    drag('drop', [file('other.bin', bytes)]);
    await vi.waitFor(() => expect(status()).toBe(message));
    expect($('#cz-status').className).toBe('error');
    expect($('#cz-name').textContent).toBe('Fictional.zip');
  }
  const unreadable = { name: 'gone.zip', size: 900, slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }) };
  drag('drop', [unreadable]);
  await vi.waitFor(() => expect(status()).toBe('The file could not be read. Choose it again.'));
  expect($('#cz-result').hidden).toBe(false);
});

it('lets only the newest file show, and Clear retire a read still in flight', async () => {
  const { $, status, drag, shown } = mount();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  drag('drop', [file('slow.zip', packageBytes(), gate)]);
  drag('drop', [file('fast.xml', strToU8(SMALL))]);
  await shown();
  expect($('#cz-name').textContent).toBe('fast.xml');
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect($('#cz-name').textContent).toBe('fast.xml');
  expect($('#cz-counts').textContent).toBe('1 Classic page');

  let releaseSecond!: () => void;
  drag('drop', [file('late.zip', packageBytes(), new Promise<void>(resolve => { releaseSecond = resolve; }))]);
  ($('#cz-clear') as HTMLButtonElement).click();
  expect($('#cz-result').hidden).toBe(true);
  expect(status()).toBe('');
  releaseSecond();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect($('#cz-result').hidden).toBe(true);
  expect(($('#cz-copy') as HTMLButtonElement).disabled).toBe(true);
});

it('copies the inventory as names only, with the shared Copied feedback', async () => {
  const { $, status, drag, shown } = mount();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  drag('drop', [file('Fictional.zip', packageBytes())]);
  await shown();
  const copy = $('#cz-copy') as HTMLButtonElement;
  vi.useFakeTimers();
  copy.click();
  await vi.waitFor(() => expect(copy.textContent).toBe('Copied ✓'));
  expect(copy.classList.contains('copied')).toBe(true);
  const copied = writeText.mock.calls[0][0] as string;
  expect(copied.startsWith('# Fictional.zip\n')).toBe(true);
  expect(copied).toContain('## Table changes (2)');
  expect(copied).not.toContain('SECRET');
  vi.advanceTimersByTime(2000);
  expect(copy.textContent).toBe('Copy inventory');
  expect(copy.classList.contains('copied')).toBe(false);
  vi.useRealTimers();
  writeText.mockRejectedValueOnce(new Error('denied'));
  copy.click();
  await vi.waitFor(() => expect(status()).toBe('Clipboard access failed. Keep the panel open and try again.'));
  expect(copy.textContent).toBe('Copy inventory');
});

it('saves a UAT document as a Word file built from the shown inventory', async () => {
  const { $, status, drag, shown } = mount();
  const uat = $('#cz-uat') as HTMLButtonElement;
  expect(uat.disabled).toBe(true);
  const blobs: Blob[] = [], clicked: { download: string; href: string }[] = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:fictional'; }), revokeObjectURL: vi.fn() }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push({ download: this.download, href: this.getAttribute('href')! }); });
  drag('drop', [file('Fictional[26.100][1.0].zip', packageBytes())]);
  await shown();
  expect(uat.disabled).toBe(false);
  uat.click();
  expect(clicked).toEqual([{ download: 'Fictional[26.100][1.0] UAT.docx', href: 'blob:fictional' }]);
  expect(blobs[0].type).toBe(DOCX_TYPE);
  expect(status()).toBe('Saved Fictional[26.100][1.0] UAT.docx: 56 tests. Compiled code is flagged in it for separate documentation and testing.');
  // The file is a real Word package holding the tests and the compiled code warning, and nothing but names.
  const bytes = await new Promise<ArrayBuffer>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.readAsArrayBuffer(blobs[0]); });
  const body = strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']);
  expect(body).toContain('Compiled code must be documented and tested separately');
  expect(body).toContain('Bin\\Fictional.Loyalty.dll');
  expect(body).toContain('find the action “Print Loyalty Statement” (printLoyaltyStatement)');
  expect(body).not.toContain('SECRET');
  // The temporary link does not stay in the page.
  expect(document.querySelector('a[download]')).toBeNull();
  ($('#cz-clear') as HTMLButtonElement).click();
  expect(uat.disabled).toBe(true);
  click.mockRestore();
});

it('writes names from the file as text, never as markup', async () => {
  const { container, $, drag, shown } = mount();
  const hostile = '<Customization description="&lt;img src=x onerror=alert(1)&gt;"><File AppRelativePath="&lt;b id=&quot;planted&quot;&gt;bold&lt;/b&gt;.txt" /><Evil /></Customization>';
  drag('drop', [file('<i id="planted-name">x</i>.zip', packageBytes(hostile))]);
  await shown();
  expect($('#cz-name').textContent).toBe('<i id="planted-name">x</i>.zip');
  expect(container.querySelector('#planted, #planted-name, img, b, i')).toBeNull();
  expect(container.querySelector('.cz-name')!.textContent).toBe('<b id="planted">bold</b>.txt');
});

it('keeps the comparison closed when every screen is matched and leaves it out when there is nothing to compare', async () => {
  const matched = mount();
  matched.drag('drop', [file('Matched.zip', packageBytes('<Customization><Page path="~/pages/so/so301000.aspx" /><PerTenantFile AppRelativePath="screens/SO/SO301000/x.html" ScreenId="SO301000" /></Customization>'))]);
  await matched.shown();
  const coverage = matched.$('#cz-coverage') as HTMLDetailsElement;
  expect(coverage.open).toBe(false);
  expect(coverage.querySelector('summary small')!.textContent).toBe('all matched');
  const none = mount();
  none.drag('drop', [file('Code.zip', packageBytes('<Customization><Graph ClassName="LoyaltyEntry" /></Customization>'))]);
  await none.shown();
  expect(none.container.querySelector('#cz-coverage')).toBeNull();
});

it('ignores the page and the active tab, and says so for an empty project', async () => {
  const { feature, $, drag, shown } = mount();
  drag('drop', [file('Empty.zip', packageBytes('<Customization />'))]);
  await shown();
  expect($('#cz-counts').textContent).toBe('This project has no items.');
  // A package without a .dll shows no compiled code warning.
  expect($('#cz-compiled').hidden).toBe(true);
  expect($('#cz-compiled').textContent).toBe('');
  feature.onTabChanged(7);
  feature.onPageContext({ url: 'https://erp.example/ERP/Main?ScreenId=SO301000' } as never);
  expect($('#cz-name').textContent).toBe('Empty.zip');
});

it('makes no request and injects nothing: the feature and its core modules call no network or tab API', () => {
  for (const path of ['apps/toolkit/src/features/customizations/panel.ts', 'packages/core/src/package-zip.ts', 'packages/core/src/customization-project.ts', 'packages/core/src/uat-plan.ts', 'packages/core/src/docx.ts']) {
    const source = readFileSync(path, 'utf8');
    for (const banned of ['fetch(', 'XMLHttpRequest', 'chrome.', 'sendBeacon', 'WebSocket', 'CustomizationApi']) expect(source.includes(banned), `${path} contains ${banned}`).toBe(false);
  }
});
