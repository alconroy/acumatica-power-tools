import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { pinEntryFromInspection, pinboardToCsv, pinboardToMarkdown } from '../../packages/core/src/pinboard';
import { mountInspectorPanel } from '../../apps/toolkit/src/features/inspector/panel';
import type { FieldContext } from '../../packages/core/src/types';

function makeField(overrides: Partial<{ field: string; view: string; dac: string; label: string; dataType: string; binding: string; value: string }> = {}): FieldContext {
  const avail = (value: string | undefined) => value ? { state: 'available' as const, value, source: 'framework:modern' } : { state: 'unavailable' as const };
  return {
    page: {
      url: 'https://erp.example/Main?ScreenId=SO301000',
      documentId: 'doc-1',
      ui: 'modern',
      frame: 'top',
      screenId: avail('SO301000'),
      screenName: avail('Sales Orders'),
      tenant: { state: 'unavailable' },
      company: { state: 'unavailable' },
      branch: { state: 'unavailable' },
    },
    label: avail(overrides.label ?? 'Customer'),
    controlId: avail('edCustomerID'),
    controlType: avail('qp-selector'),
    container: avail('Document'),
    field: avail(overrides.field ?? 'CustomerID'),
    view: avail(overrides.view ?? 'Document'),
    dac: avail(overrides.dac ?? 'PX.Objects.SO.SOOrder'),
    graph: avail('PX.Objects.SO.SOOrderEntry'),
    dataType: avail(overrides.dataType ?? 'string'),
    binding: avail(overrides.binding ?? 'Document.CustomerID'),
    properties: { state: 'unavailable' },
    selector: { state: 'unavailable' },
    elementPath: avail('qp-selector#edCustomerID'),
    currentValue: avail(overrides.value ?? 'SECRET-CUSTOMER-VALUE'),
  };
}

it('extracts only verified metadata (never currentValue) and formats Markdown and formula-safe CSV', () => {
  const e1 = pinEntryFromInspection(makeField());
  const e2 = pinEntryFromInspection(makeField({ field: 'OrderDesc', label: '=SUM(A1)', binding: 'Document.OrderDesc' }));

  const md = pinboardToMarkdown([e1, e2]);
  expect(md).toContain('| Screen ID | View | DAC | Field | Type | Label | Binding |');
  expect(md).toContain('| SO301000 | Document | PX.Objects.SO.SOOrder | CustomerID | string | Customer | Document.CustomerID |');
  expect(md).not.toContain('SECRET-CUSTOMER-VALUE');

  const csv = pinboardToCsv([e1, e2]);
  expect(csv).toContain("'=SUM(A1)");
  expect(csv).not.toContain('SECRET-CUSTOMER-VALUE');
});

it('pins inspected fields in panel memory, copies Markdown/CSV with Copied feedback, and clears on navigation', async () => {
  document.body.innerHTML = readFileSync('apps/toolkit/public/panel.html', 'utf8');
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.stubGlobal('chrome', {
    storage: { local: { get: async () => ({}), set: async () => undefined }, onChanged: { addListener: () => undefined } },
    tabs: { onUpdated: { addListener: () => undefined }, onRemoved: { addListener: () => undefined } },
  });

  const container = document.querySelector<HTMLElement>('[data-feature=inspect]')!;
  const services = { tabId: 10, page: null, field: null, getTab: async () => ({ id: 10 }), ensureInjected: async () => undefined, send: async () => undefined, run: async (fn: () => Promise<void>) => fn(), setField: () => undefined };
  const feature = mountInspectorPanel(container, services as never);
  feature.onTabChanged();

  const pinBtn = container.querySelector<HTMLButtonElement>('#pin-field')!;
  const pinSection = container.querySelector<HTMLElement>('#pinboard-section')!;
  expect(pinBtn.disabled).toBe(true);
  expect(pinSection.hidden).toBe(true);

  // Deliver two inspected fields and pin both.
  feature.onMessage!({ type: 'TOOLKIT_FIELD_RESULT', result: makeField() }, { tab: { id: 10 }, frameId: 0 } as chrome.runtime.MessageSender);
  expect(pinBtn.disabled).toBe(false);
  pinBtn.click();
  expect(pinSection.hidden).toBe(false);
  expect(container.querySelector('#pinboard-count')!.textContent).toBe('(1)');

  feature.onMessage!({ type: 'TOOLKIT_FIELD_RESULT', result: makeField({ field: 'OrderDate', label: 'Date', binding: 'Document.OrderDate' }) }, { tab: { id: 10 }, frameId: 0 } as chrome.runtime.MessageSender);
  pinBtn.click();
  expect(container.querySelector('#pinboard-count')!.textContent).toBe('(2)');

  // Copy Markdown & CSV both write and show Copied ✓.
  const copyMd = container.querySelector<HTMLButtonElement>('#pin-copy-md')!;
  copyMd.click();
  await vi.waitFor(() => expect(copyMd.textContent).toBe('Copied ✓'));
  expect(writeText.mock.calls[0][0]).toContain('Document.CustomerID');
  expect(writeText.mock.calls[0][0]).toContain('Document.OrderDate');

  const copyCsv = container.querySelector<HTMLButtonElement>('#pin-copy-csv')!;
  copyCsv.click();
  await vi.waitFor(() => expect(copyCsv.textContent).toBe('Copied ✓'));
  expect(writeText.mock.calls[1][0]).toContain('Screen ID,View,DAC,Field,Type,Label,Binding');

  // Navigation clears the pinboard.
  feature.onMessage!({ type: 'TOOLKIT_PAGE_CHANGED', page: makeField().page }, { tab: { id: 10 }, frameId: 0 } as chrome.runtime.MessageSender);
  expect(pinSection.hidden).toBe(true);

  vi.unstubAllGlobals();
});
