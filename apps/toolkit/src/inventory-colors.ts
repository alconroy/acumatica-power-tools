// The colours the Customizations tab gives action, field and workflow names. The style sheets hold a
// default per theme; a colour chosen in Options replaces it in both themes. Read here, not in the feature,
// so the Customizations feature itself stays free of browser API calls.
export const INVENTORY_COLOR_KINDS = ['action', 'field', 'workflow'] as const;
export type InventoryColorKind = typeof INVENTORY_COLOR_KINDS[number];
export type InventoryColors = Partial<Record<InventoryColorKind, string>>;
/** The light-theme defaults, as written in panel.css and options.css. Used when a page cannot read its own style. */
export const INVENTORY_COLOR_DEFAULTS: Record<InventoryColorKind, string> = { action: '#a84a00', field: '#b3261e', workflow: '#1b6e3c' };
export const INVENTORY_COLORS_KEY = 'inventoryColors';

/** Keeps only six-digit hex colours, so nothing else from storage can reach a style. */
export function normalizeInventoryColors(value: unknown): InventoryColors {
  const colors: InventoryColors = {};
  if (!value || typeof value !== 'object') return colors;
  for (const kind of INVENTORY_COLOR_KINDS) {
    const color = (value as Record<string, unknown>)[kind];
    if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) colors[kind] = color.toLowerCase();
  }
  return colors;
}
/** Sets a chosen colour as `--cz-<kind>` on the page root, and removes the property for a kind left at its default. */
export function applyInventoryColors(value: unknown): InventoryColors {
  const colors = normalizeInventoryColors(value), style = document.documentElement.style;
  for (const kind of INVENTORY_COLOR_KINDS) {
    if (colors[kind]) style.setProperty(`--cz-${kind}`, colors[kind]!); else style.removeProperty(`--cz-${kind}`);
  }
  return colors;
}
export function watchInventoryColors(onChange?: (colors: InventoryColors) => void) {
  try {
    void Promise.resolve(chrome.storage.local.get(INVENTORY_COLORS_KEY)).then(settings => { const colors = applyInventoryColors(settings?.[INVENTORY_COLORS_KEY]); onChange?.(colors); }).catch(() => undefined);
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area !== 'local' || !changes[INVENTORY_COLORS_KEY]) return;
      const colors = applyInventoryColors(changes[INVENTORY_COLORS_KEY].newValue); onChange?.(colors);
    });
  } catch { /* storage unavailable (tests, restricted contexts): the style sheet defaults stay */ }
}
