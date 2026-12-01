import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { INVENTORY_COLOR_DEFAULTS, applyInventoryColors, normalizeInventoryColors, watchInventoryColors } from '../../apps/toolkit/src/inventory-colors';
import { PROMPT_PRESETS } from '../../apps/toolkit/src/prompts';

afterEach(() => { vi.unstubAllGlobals(); document.documentElement.removeAttribute('style'); });
const property = (kind: string) => document.documentElement.style.getPropertyValue(`--cz-${kind}`);

it('keeps only six-digit hex colours for the three kinds', () => {
  expect(normalizeInventoryColors({ action: '#FF8800', field: 'red', workflow: '#0a0', other: '#123456' })).toEqual({ action: '#ff8800' });
  expect(normalizeInventoryColors({ action: '#123456;background:url(https://example.invalid)', field: '#12345g' })).toEqual({});
  for (const value of [null, undefined, 'x', 7, []]) expect(normalizeInventoryColors(value)).toEqual({});
});

it('sets a chosen colour on the page root and removes it again for a kind left at its default', () => {
  expect(applyInventoryColors({ action: '#ff8800', field: '#cc0000' })).toEqual({ action: '#ff8800', field: '#cc0000' });
  expect([property('action'), property('field'), property('workflow')]).toEqual(['#ff8800', '#cc0000', '']);
  applyInventoryColors({ workflow: '#00aa55', field: 'not a colour' });
  expect([property('action'), property('field'), property('workflow')]).toEqual(['', '', '#00aa55']);
});

it('applies the stored colours and later changes, as in the panel', async () => {
  const listeners: ((changes: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];
  vi.stubGlobal('chrome', { storage: { local: { get: async () => ({ inventoryColors: { action: '#ff8800' } }) }, onChanged: { addListener: (fn: never) => listeners.push(fn) } } });
  watchInventoryColors();
  await vi.waitFor(() => expect(property('action')).toBe('#ff8800'));
  listeners[0]({ inventoryColors: { newValue: { field: '#cc0000' } } }, 'local');
  expect([property('action'), property('field')]).toEqual(['', '#cc0000']);
  listeners[0]({ inventoryColors: { newValue: {} } }, 'sync');
  expect(property('field')).toBe('#cc0000');
  vi.stubGlobal('chrome', undefined);
  expect(() => watchInventoryColors()).not.toThrow();
});

it('uses the same built-in colours in the panel and Options style sheets as the fallback constants', () => {
  const light = `:root{--cz-action:${INVENTORY_COLOR_DEFAULTS.action};--cz-field:${INVENTORY_COLOR_DEFAULTS.field};--cz-workflow:${INVENTORY_COLOR_DEFAULTS.workflow}}`;
  const dark = ':root[data-theme=dark]{--cz-action:#ffb04d;--cz-field:#ff8a80;--cz-workflow:#7fd89b}';
  for (const file of ['apps/toolkit/public/panel.css', 'apps/toolkit/public/options.css']) {
    const css = readFileSync(file, 'utf8');
    expect(css).toContain(light);
    expect(css).toContain(dark);
    expect(css).toContain('.cz-action{color:var(--cz-action)');
  }
});

it('lets Options show, pick, save and reset the colours without touching Save settings', async () => {
  document.body.innerHTML = readFileSync('apps/toolkit/public/options.html', 'utf8');
  const set = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '1.0.0' }) }, storage: { local: { get: async () => ({ inventoryColors: { field: '#CC0000', action: 'bad' } }), set } } });
  vi.resetModules(); await import('../../apps/toolkit/src/options');
  const input = (kind: string) => document.querySelector<HTMLInputElement>(`#color-${kind}`)!;
  // The stored colour is shown and applied; the others show the built-in colour and stay unset.
  await vi.waitFor(() => expect(input('field').value).toBe('#cc0000'));
  expect([input('action').value, input('workflow').value]).toEqual([INVENTORY_COLOR_DEFAULTS.action, INVENTORY_COLOR_DEFAULTS.workflow]);
  expect([property('action'), property('field')]).toEqual(['', '#cc0000']);
  // Dragging previews without saving; letting go saves every chosen colour at once.
  input('action').value = '#ff8800'; input('action').dispatchEvent(new Event('input'));
  expect(property('action')).toBe('#ff8800');
  expect(set).not.toHaveBeenCalled();
  input('action').dispatchEvent(new Event('change'));
  expect(set).toHaveBeenLastCalledWith({ inventoryColors: { action: '#ff8800', field: '#cc0000' } });
  expect(document.querySelector<HTMLElement>('#dirty')!.hidden).toBe(true);
  document.querySelector<HTMLButtonElement>('#reset-colors')!.click();
  expect(set).toHaveBeenLastCalledWith({ inventoryColors: {} });
  expect([property('action'), property('field'), input('field').value]).toEqual(['', '', INVENTORY_COLOR_DEFAULTS.field]);
  // The prompt settings are untouched by any of this.
  expect(document.querySelector<HTMLTextAreaElement>('#prompt')!.value).toBe(PROMPT_PRESETS[0].text);
  expect(document.querySelector('#color-preview .cz-workflow')!.textContent).toBe('Workflow: SO');
});
