export async function activeTab(): Promise<chrome.tabs.Tab> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // A side-panel page can receive a perfectly usable Tab with its URL omitted.
  // activeTab authorizes scripting against the tab ID after the toolbar action
  // is clicked, so requiring `url` here rejects a valid Chrome response.
  if (typeof tab?.id !== 'number') throw new Error('No active browser tab is available.');
  return tab;
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

export function isHostAccessError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /cannot access contents|must request permission|missing host permission|cannot access.*url/i.test(message);
}

/** Chrome errors raised when a tab or frame navigates or closes mid-injection; the next page load injects again. */
export function isTransientNavigationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /frame with id \d+ was removed|no frame with id|no tab with id|the tab was closed/i.test(message);
}

export async function requestCurrentSiteAccess(tabId: number): Promise<void> {
  await chrome.permissions.addHostAccessRequest({ tabId });
}

export function storageGet<T>(key: string, fallback: T): Promise<T> {
  return chrome.storage.local.get(key).then(result => (result[key] as T | undefined) ?? fallback);
}

export function storageSet<T>(key: string, value: T): Promise<void> {
  return chrome.storage.local.set({ [key]: value });
}

export interface ManagedPolicy {
  redactForAi?: boolean;
  experimentalClassicResolver?: boolean;
}

/**
 * Reads optional read-only enterprise policies from chrome.storage.managed.
 * Safely resolves to `{}` when no policy is configured or the browser/context does not expose managed storage.
 */
export async function readManagedPolicy(): Promise<ManagedPolicy> {
  try {
    const managed = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.managed;
    if (!managed || typeof managed.get !== 'function') return {};
    const data = await new Promise<Record<string, unknown>>(resolve => {
      try {
        const getter = managed.get as unknown as (keys: string[], cb: (items: Record<string, unknown>) => void) => unknown;
        const result = getter(['redactForAi', 'experimentalClassicResolver'], items => {
          if (chrome.runtime?.lastError) { resolve({}); return; }
          resolve(items || {});
        });
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          (result as Promise<Record<string, unknown>>).then(items => resolve(items || {}), () => resolve({}));
        }
      } catch {
        resolve({});
      }
    });
    const out: ManagedPolicy = {};
    if (typeof data.redactForAi === 'boolean') out.redactForAi = data.redactForAi;
    if (typeof data.experimentalClassicResolver === 'boolean') out.experimentalClassicResolver = data.experimentalClassicResolver;
    return out;
  } catch {
    return {};
  }
}
