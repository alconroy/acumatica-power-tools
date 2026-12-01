import { compiledWarning, inventoryFromProject, inventoryMarkdown, inventorySummary, otherItemsText, type InventoryGroup, type ProjectInventory } from '../../../../../packages/core/src/customization-project';
import { readProjectXml, type PackageError } from '../../../../../packages/core/src/package-zip';
import { buildUatPlan, uatDocument, uatFileName } from '../../../../../packages/core/src/uat-plan';
import { DOCX_TYPE, docxBytes } from '../../../../../packages/core/src/docx';
import type { PanelFeature, PanelServices } from '../../services';

const NOT_PACKAGE = 'That file is not a customization package or a project.xml.';
const MESSAGES: Record<PackageError, (detail?: string) => string> = {
  'not-package': () => NOT_PACKAGE,
  'no-project': () => 'That ZIP has no project.xml at its top level, so it is not a customization package.',
  'unsupported': detail => `This ZIP cannot be read here (${detail || 'unsupported format'}).`,
  'too-large': () => 'The project.xml in this file is larger than 64 MB.',
  'no-inflate': () => 'This browser cannot unpack the package.',
  'unreadable': () => 'The file could not be read. Choose it again.'
};
/** What an entry's nested names are, for the count beside it. A workflow entry's note already counts its parts. */
const CHILD_WORDS: Record<string, [string, string] | null> = { dacs: ['field', 'fields'], tables: ['column', 'columns'], automation: null, coverage: null };
const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files');

/**
 * Shows what a customization package contains, by name. The chosen file is read inside the panel: this
 * feature makes no request and injects nothing, so it works with any page, or none, in the active tab.
 */
export function mountCustomizationsPanel(container: HTMLElement, _services: PanelServices): PanelFeature {
  const $ = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector)!;
  const chooser = $<HTMLInputElement>('#cz-file'), status = $('#cz-status'), result = $('#cz-result');
  const copyButton = $<HTMLButtonElement>('#cz-copy'), clearButton = $<HTMLButtonElement>('#cz-clear'), uatButton = $<HTMLButtonElement>('#cz-uat');
  let shown: { fileName: string; inventory: ProjectInventory } | null = null;
  // Each read takes a ticket; only the newest may show its result, and Clear retires them all.
  let ticket = 0;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  function showStatus(text: string, error = false) { status.textContent = text; status.className = error ? 'error' : ''; }
  const line = (tag: string, text: string, className = '') => {
    const element = document.createElement(tag); element.textContent = text; if (className) element.className = className; return element;
  };
  function renderGroup(group: InventoryGroup) {
    const section = document.createElement('details'); section.className = 'cz-group';
    const summary = document.createElement('summary'); summary.append(line('span', group.title), line('small', String(group.count)));
    section.append(summary);
    if (group.hint) section.append(line('p', group.hint, 'empty cz-hint'));
    for (const entry of group.entries) {
      const row = document.createElement(entry.children ? 'details' : 'div'); row.className = 'cz-entry';
      const head = document.createElement(entry.children ? 'summary' : 'div'); head.className = 'cz-head';
      head.append(line('span', entry.name, 'cz-name'));
      const kind = group.id in CHILD_WORDS ? CHILD_WORDS[group.id] : ['item', 'items'];
      const notes = [entry.note, entry.children && kind && `${entry.children.length} ${entry.children.length === 1 ? kind[0] : kind[1]}`].filter(Boolean).join(' · ');
      if (notes) head.append(line('small', notes));
      row.append(head);
      if (entry.children) {
        const list = document.createElement('ul');
        list.append(...entry.children.map((child, index) => {
          const runs = entry.segments?.[index];
          if (!runs) return line('li', child);
          // A workflow line: the run naming an action, a field or a workflow takes that kind's colour.
          const item = document.createElement('li');
          item.append(...runs.map(part => part.kind ? line('span', part.text, `cz-${part.kind}`) : document.createTextNode(part.text)));
          return item;
        }));
        row.append(list);
      }
      section.append(row);
    }
    if (group.count > group.entries.length) section.append(line('p', `and ${group.count - group.entries.length} more`, 'empty'));
    return section;
  }
  function render() {
    result.hidden = !shown; copyButton.disabled = clearButton.disabled = uatButton.disabled = !shown;
    if (!shown) return;
    const { fileName, inventory } = shown;
    // Everything from the file, its name included, is written as text and never as markup.
    $('#cz-name').textContent = fileName;
    const details = [inventory.productVersion && `Built for Acumatica ${inventory.productVersion}`, inventory.description, inventory.isv && 'Marked as an ISV solution'].filter(Boolean) as string[];
    $('#cz-details').replaceChildren(...details.map(text => line('span', text)));
    $('#cz-counts').textContent = inventorySummary(inventory) || (inventory.other.length ? '' : 'This project has no items.');
    // Compiled code is the one part of a package the tab cannot describe, so it is said in plain sight above the sections.
    const warning = compiledWarning(inventory), compiled = $('#cz-compiled');
    compiled.hidden = !warning.length; compiled.replaceChildren(...warning.map(text => line('span', text)));
    const sections = inventory.groups.map(renderGroup);
    if (inventory.coverage) {
      // The Classic and Modern UI comparison comes first, and opens by itself when a screen is on one side only.
      const coverage = renderGroup(inventory.coverage);
      coverage.id = 'cz-coverage'; coverage.open = inventory.coverage.count > 0;
      coverage.querySelector('summary small')!.textContent = inventory.coverage.count ? `${inventory.coverage.count} on one side only` : 'all matched';
      sections.unshift(coverage);
    }
    $('#cz-groups').replaceChildren(...sections);
    const other = $('#cz-other'); other.hidden = !inventory.other.length; other.textContent = inventory.other.length ? `Also contains: ${otherItemsText(inventory)}` : '';
  }

  async function load(file: File) {
    const mine = ++ticket;
    showStatus('Reading…');
    const read = await readProjectXml({ size: file.size, read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()) });
    if (mine !== ticket) return;
    // A file that cannot be used leaves the inventory already on screen in place.
    if ('error' in read) return showStatus(MESSAGES[read.error](read.detail), true);
    let inventory: ProjectInventory | null = null, parsed = true;
    try {
      const doc = new DOMParser().parseFromString(read.xml, 'application/xml');
      parsed = !doc.getElementsByTagName('parsererror').length;
      inventory = parsed ? inventoryFromProject(doc) : null;
    } catch { parsed = false; }
    if (!inventory) return showStatus(!parsed && read.from === 'zip' ? 'The project.xml in this file could not be parsed.' : NOT_PACKAGE, true);
    shown = { fileName: file.name, inventory };
    showStatus(''); render();
  }
  function take(files: FileList | null | undefined) {
    if (!files || files.length !== 1) return showStatus('Drop one package file.', true);
    void load(files[0]);
  }

  $<HTMLButtonElement>('#cz-choose').addEventListener('click', () => chooser.click());
  chooser.addEventListener('change', () => {
    const files = chooser.files;
    if (files?.length) take(files);
    // Reset so choosing the same file again still raises a change.
    chooser.value = '';
  });
  for (const type of ['dragenter', 'dragover'] as const) container.addEventListener(type, event => {
    event.preventDefault();
    if (!hasFiles(event)) return;
    event.dataTransfer!.dropEffect = 'copy'; container.classList.add('cz-over');
  });
  container.addEventListener('dragleave', event => { if (!container.contains(event.relatedTarget as Node | null)) container.classList.remove('cz-over'); });
  container.addEventListener('drop', event => { event.preventDefault(); container.classList.remove('cz-over'); take(event.dataTransfer?.files); });
  // A file dropped anywhere else on the panel would make the browser open it in place of the panel.
  document.addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!(event.target as Element | null)?.closest?.('[data-feature=customizations]')) event.dataTransfer!.dropEffect = 'none';
  });
  document.addEventListener('drop', event => { if (hasFiles(event)) event.preventDefault(); });

  // The same Copied feedback as the other Copy buttons; a failed write shows an error, never Copied.
  copyButton.addEventListener('click', () => void (async () => {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(inventoryMarkdown(shown.fileName, shown.inventory));
      copyButton.textContent = 'Copied ✓'; copyButton.classList.add('copied');
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copyButton.textContent = 'Copy inventory'; copyButton.classList.remove('copied'); }, 2000);
    } catch { showStatus('Clipboard access failed. Keep the panel open and try again.', true); }
  })());
  // A Word document of plain-English tests built from the same names. It is made here and saved as a file; nothing is sent anywhere.
  uatButton.addEventListener('click', () => {
    if (!shown) return;
    try {
      const plan = buildUatPlan(shown.fileName, shown.inventory, new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }));
      const url = URL.createObjectURL(new Blob([docxBytes(uatDocument(plan), { footer: plan.title }) as BlobPart], { type: DOCX_TYPE }));
      const link = document.createElement('a'); link.href = url; link.download = uatFileName(shown.fileName); link.hidden = true;
      container.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      showStatus(`Saved ${link.download}: ${plan.testCount} ${plan.testCount === 1 ? 'test' : 'tests'}.${plan.compiled.length ? ' Compiled code is flagged in it for separate documentation and testing.' : ''}`);
    } catch { showStatus('The UAT document could not be created.', true); }
  });
  clearButton.addEventListener('click', () => { ticket++; shown = null; showStatus(''); render(); });

  render();
  // The inventory came from a file, not from the page, so neither a new page nor a new tab changes it.
  return { id: 'customizations', title: 'Customizations', mount() {}, onPageContext() {}, onTabChanged() {} };
}
