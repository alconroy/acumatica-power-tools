import {
  analyzePackages, compiledWarning, inventoryFromProject, inventoryMarkdown, inventorySummary, multiInventoryMarkdown, otherItemsText, touchedScreenIds,
  type InventoryGroup, type MultiPackageAnalysis, type NamedPackage, type ProjectInventory
} from '../../../../../packages/core/src/customization-project';
import { readProjectXml, type PackageError } from '../../../../../packages/core/src/package-zip';
import { buildMultiUatPlan, buildUatPlan, multiUatFileName, uatDocument, uatFileName } from '../../../../../packages/core/src/uat-plan';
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
/** What an entry's nested names are, for the count beside it. Workflow, coverage and conflict notes already count their parts. */
const CHILD_WORDS: Record<string, [string, string] | null> = { dacs: ['field', 'fields'], tables: ['column', 'columns'], automation: null, coverage: null, conflicts: null };
const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files');

/**
 * Shows what one or more customization packages contain, by name, and compares multiple packages
 * for conflicts and combined Classic/Modern UI coverage. Files are read inside the panel: this
 * feature makes no request and injects nothing, so it works with any page, or none, in the active tab.
 */
export function mountCustomizationsPanel(container: HTMLElement, services: PanelServices): PanelFeature {
  const $ = <T extends HTMLElement>(selector: string) => container.querySelector<T>(selector)!;
  const chooser = $<HTMLInputElement>('#cz-file'), addButton = $<HTMLButtonElement>('#cz-add'), status = $('#cz-status'), result = $('#cz-result');
  const copyButton = $<HTMLButtonElement>('#cz-copy'), clearButton = $<HTMLButtonElement>('#cz-clear'), uatButton = $<HTMLButtonElement>('#cz-uat'), testUpgradeButton = $<HTMLButtonElement>('#cz-test-upgrade');
  let loaded: NamedPackage[] = [];
  let appendMode = false;
  // Each read batch takes a ticket; only the newest may show its result, and Clear retires them all.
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

  function renderSingle(pkg: NamedPackage) {
    const { fileName, inventory } = pkg;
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

  function renderMulti(analysis: MultiPackageAnalysis) {
    $('#cz-name').textContent = `${analysis.packages.length} packages (publish order)`;
    $('#cz-details').replaceChildren(...analysis.packages.map(pkg => {
      const meta = [pkg.inventory.level && `level ${pkg.inventory.level}`, pkg.inventory.productVersion && `Acumatica ${pkg.inventory.productVersion}`, pkg.inventory.isv && 'ISV'].filter(Boolean).join(' · ');
      return line('span', meta ? `${pkg.fileName} (${meta})` : pkg.fileName);
    }));
    const screenCount = touchedScreenIds(analysis.packages.map(pkg => pkg.inventory)).length;
    const summaryParts = [
      `${analysis.conflicts.count} ${analysis.conflicts.count === 1 ? 'conflict' : 'conflicts'}`,
      analysis.coverage ? (analysis.coverage.count ? `${analysis.coverage.count} on one side only` : 'Classic/Modern all matched') : '',
      screenCount ? `${screenCount} distinct ${screenCount === 1 ? 'screen' : 'screens'}` : ''
    ].filter(Boolean);
    $('#cz-counts').textContent = summaryParts.join(' · ');

    const compiled = $('#cz-compiled');
    if (analysis.compiled.length) {
      const lines = [
        `Compiled code in ${analysis.compiled.map(item => `${item.fileName} (${item.files.join(', ')})`).join('; ')}.`,
        'Compiled code cannot be read from the package. Each package\u2019s developer will need to tell you what to expect from this code.'
      ];
      compiled.hidden = false; compiled.replaceChildren(...lines.map(text => line('span', text)));
    } else {
      compiled.hidden = true; compiled.replaceChildren();
    }

    const sections: HTMLElement[] = [];
    const conflicts = renderGroup(analysis.conflicts);
    conflicts.id = 'cz-conflicts'; conflicts.open = analysis.conflicts.count > 0;
    conflicts.querySelector('summary small')!.textContent = analysis.conflicts.count ? `${analysis.conflicts.count} ${analysis.conflicts.count === 1 ? 'conflict' : 'conflicts'}` : 'no conflicts';
    if (!analysis.conflicts.entries.length) conflicts.append(line('p', 'No overlapping items found across these packages.', 'empty'));
    sections.push(conflicts);

    if (analysis.coverage) {
      const coverage = renderGroup(analysis.coverage);
      coverage.id = 'cz-coverage'; coverage.open = analysis.coverage.count > 0;
      coverage.querySelector('summary small')!.textContent = analysis.coverage.count ? `${analysis.coverage.count} on one side only` : 'all matched';
      sections.push(coverage);
    }

    for (const pkg of analysis.packages) {
      const section = document.createElement('details'); section.className = 'cz-group cz-pkg';
      const summary = document.createElement('summary');
      const level = pkg.inventory.level ? `level ${pkg.inventory.level}` : 'no level';
      summary.append(line('span', pkg.fileName), line('small', level));
      section.append(summary);
      section.append(line('p', inventorySummary(pkg.inventory) || (pkg.inventory.other.length ? '' : 'This project has no items.'), 'empty cz-hint'));
      for (const group of pkg.inventory.groups) section.append(renderGroup(group));
      if (pkg.inventory.other.length) section.append(line('p', `Also contains: ${otherItemsText(pkg.inventory)}`, 'empty cz-hint'));
      sections.push(section);
    }
    $('#cz-groups').replaceChildren(...sections);
    const other = $('#cz-other'); other.hidden = true; other.textContent = '';
  }

  function render() {
    const hasPackages = loaded.length > 0;
    const isSingle = loaded.length === 1;
    const screenIds = hasPackages ? touchedScreenIds(loaded.map(pkg => pkg.inventory)) : [];
    result.hidden = !hasPackages;
    addButton.hidden = !hasPackages;
    copyButton.disabled = clearButton.disabled = uatButton.disabled = !hasPackages;
    uatButton.title = '';
    testUpgradeButton.disabled = !screenIds.length;
    testUpgradeButton.textContent = screenIds.length ? `Test ${screenIds.length} ${screenIds.length === 1 ? 'screen' : 'screens'}` : 'Test in Upgrade Test';
    if (!hasPackages) return;
    if (isSingle) renderSingle(loaded[0]);
    else renderMulti(analyzePackages(loaded));
  }

  async function parseOne(file: File): Promise<{ pkg: NamedPackage } | { error: string }> {
    const read = await readProjectXml({ size: file.size, read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()) });
    if ('error' in read) return { error: MESSAGES[read.error](read.detail) };
    let inventory: ProjectInventory | null = null, parsed = true;
    try {
      const doc = new DOMParser().parseFromString(read.xml, 'application/xml');
      parsed = !doc.getElementsByTagName('parsererror').length;
      inventory = parsed ? inventoryFromProject(doc) : null;
    } catch { parsed = false; }
    if (!inventory) return { error: !parsed && read.from === 'zip' ? 'The project.xml in this file could not be parsed.' : NOT_PACKAGE };
    return { pkg: { fileName: file.name, inventory } };
  }

  async function loadFiles(files: File[], append: boolean) {
    const mine = ++ticket;
    showStatus(files.length > 1 ? `Reading ${files.length} files…` : 'Reading…');
    const results = await Promise.all(files.map(file => parseOne(file).then(outcome => ({ fileName: file.name, outcome }))));
    if (mine !== ticket) return;
    const valid: NamedPackage[] = [];
    const errors: string[] = [];
    for (const item of results) {
      if ('pkg' in item.outcome) valid.push(item.outcome.pkg);
      else errors.push(files.length === 1 ? item.outcome.error : `${item.fileName}: ${item.outcome.error}`);
    }
    // A read that yields no valid package leaves the inventory already on screen in place.
    if (!valid.length) return showStatus(errors.join(' '), true);
    if (append && loaded.length) {
      const merged = [...loaded];
      for (const next of valid) {
        const existing = merged.findIndex(item => item.fileName === next.fileName);
        if (existing !== -1) merged[existing] = next;
        else merged.push(next);
      }
      loaded = merged;
    } else {
      loaded = valid;
    }
    showStatus(errors.length ? `Skipped: ${errors.join(' ')}` : '', errors.length > 0);
    render();
  }

  function take(files: FileList | null | undefined, append = false) {
    const list = files ? Array.from(files) : [];
    if (!list.length) return showStatus('Drop one or more package files.', true);
    void loadFiles(list, append);
  }

  $<HTMLButtonElement>('#cz-choose').addEventListener('click', () => { appendMode = false; chooser.click(); });
  addButton.addEventListener('click', () => { appendMode = true; chooser.click(); });
  chooser.addEventListener('change', () => {
    const files = chooser.files;
    const shouldAppend = appendMode;
    appendMode = false;
    if (files?.length) take(files, shouldAppend);
    // Reset so choosing the same file again still raises a change.
    chooser.value = '';
  });
  for (const type of ['dragenter', 'dragover'] as const) container.addEventListener(type, event => {
    event.preventDefault();
    if (!hasFiles(event)) return;
    event.dataTransfer!.dropEffect = 'copy'; container.classList.add('cz-over');
  });
  container.addEventListener('dragleave', event => { if (!container.contains(event.relatedTarget as Node | null)) container.classList.remove('cz-over'); });
  container.addEventListener('drop', event => { event.preventDefault(); container.classList.remove('cz-over'); take(event.dataTransfer?.files, false); });
  // A file dropped anywhere else on the panel would make the browser open it in place of the panel.
  document.addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!(event.target as Element | null)?.closest?.('[data-feature=customizations]')) event.dataTransfer!.dropEffect = 'none';
  });
  document.addEventListener('drop', event => { if (hasFiles(event)) event.preventDefault(); });

  // The same Copied feedback as the other Copy buttons; a failed write shows an error, never Copied.
  copyButton.addEventListener('click', () => void (async () => {
    if (!loaded.length) return;
    const text = loaded.length === 1
      ? inventoryMarkdown(loaded[0].fileName, loaded[0].inventory)
      : multiInventoryMarkdown(analyzePackages(loaded));
    try {
      await navigator.clipboard.writeText(text);
      copyButton.textContent = 'Copied ✓'; copyButton.classList.add('copied');
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copyButton.textContent = 'Copy inventory'; copyButton.classList.remove('copied'); }, 2000);
    } catch { showStatus('Clipboard access failed. Keep the panel open and try again.', true); }
  })());
  // A Word document of plain-English tests built from the same names. It is made here and saved as a file; nothing is sent anywhere.
  uatButton.addEventListener('click', () => {
    if (!loaded.length) return;
    try {
      const generatedOn = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
      const multi = loaded.length > 1 ? analyzePackages(loaded) : null;
      const plan = multi ? buildMultiUatPlan(multi, generatedOn) : buildUatPlan(loaded[0].fileName, loaded[0].inventory, generatedOn);
      const downloadName = multi ? multiUatFileName(multi) : uatFileName(loaded[0].fileName);
      const url = URL.createObjectURL(new Blob([docxBytes(uatDocument(plan), { footer: plan.title }) as BlobPart], { type: DOCX_TYPE }));
      const link = document.createElement('a'); link.href = url; link.download = downloadName; link.hidden = true;
      container.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      showStatus(`Saved ${link.download}: ${plan.testCount} ${plan.testCount === 1 ? 'test' : 'tests'}.${plan.compiled.length ? ' Compiled code is flagged in it for separate documentation and testing.' : ''}`);
    } catch { showStatus('The UAT document could not be created.', true); }
  });
  testUpgradeButton.addEventListener('click', () => {
    if (!loaded.length) return;
    const screenIds = touchedScreenIds(loaded.map(pkg => pkg.inventory));
    if (!screenIds.length) return;
    const label = loaded.length === 1 ? loaded[0].fileName : `${loaded.length} customization packages`;
    services.openUpgradeScreens?.(screenIds, label);
  });
  clearButton.addEventListener('click', () => { ticket++; loaded = []; showStatus(''); render(); });

  render();
  // The inventory came from files, not from the page, so neither a new page nor a new tab changes it.
  return { id: 'customizations', title: 'Customizations', mount() {}, onPageContext() {}, onTabChanged() {} };
}
