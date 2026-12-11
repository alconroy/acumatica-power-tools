import type { FieldContext, PageContext } from '../../../packages/core/src/types';
export interface PanelServices {
  tabId?: number; page: PageContext | null; field: FieldContext | null;
  getTab(): Promise<chrome.tabs.Tab>;
  ensureInjected(tabId: number): Promise<void>;
  send(tabId: number, command: unknown, frameId?: number): Promise<unknown>;
  run(action: () => Promise<void>): Promise<void>;
  setField(field: FieldContext): void;
  /** Switch to Upgrade Test and prefill its Screen ID selection from another tab (e.g., Customizations). */
  openUpgradeScreens?(screenIds: string[], sourceLabel: string): void;
}
export interface PanelFeature {
  id: string; title: string; mount(container: HTMLElement): void;
  onPageContext(page: PageContext): void; onTabChanged(previousTabId?: number): void;
  onMessage?(message: any, sender: chrome.runtime.MessageSender): void;
  /** Called when the feature's tab is selected in the panel. */
  onShown?(): void;
  /** Optional hook on the Upgrade Test feature to prefill Screen IDs handed off from Customizations. */
  loadScreenSelection?(screenIds: string[], sourceLabel: string): void;
}
