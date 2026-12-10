export const EXTENSION_CONTEXT_INVALIDATED_CODE = 'EXTENSION_CONTEXT_INVALIDATED';

const CONTEXT_INVALIDATED_RE = /Extension context invalidated/i;

let contextInvalidated = false;
const invalidationListeners = new Set<() => void>();

/**
 * Returns true if the Chrome extension runtime context is still valid.
 * Safely catches synchronous throws when reading `chrome.runtime?.id` after reload/update.
 */
export function isExtensionContextValid(): boolean {
  if (contextInvalidated) return false;
  try {
    return (
      typeof chrome !== 'undefined' &&
      typeof chrome.runtime?.id === 'string' &&
      chrome.runtime.id.length > 0
    );
  } catch {
    return false;
  }
}

export function isExtensionContextInvalidatedError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const obj = err as { code?: unknown; message?: unknown };
    if (obj.code === EXTENSION_CONTEXT_INVALIDATED_CODE) return true;
    if (typeof obj.message === 'string' && CONTEXT_INVALIDATED_RE.test(obj.message)) {
      return true;
    }
  }
  return CONTEXT_INVALIDATED_RE.test(String(err));
}

/**
 * Mark the extension context as invalidated and run all registered cleanup callbacks AT MOST ONCE.
 */
export function notifyExtensionContextInvalidated(): void {
  if (contextInvalidated) return;
  contextInvalidated = true;

  try {
    console.info('[YT双语字幕] 插件已更新或重载，旧页面脚本已停止，请刷新页面。');
  } catch {
    // ignore console errors
  }

  const callbacks = Array.from(invalidationListeners);
  invalidationListeners.clear();
  for (const fn of callbacks) {
    try {
      fn();
    } catch {
      // Never let a cleanup error break other cleanups or surface as uncaught
    }
  }
}

/**
 * Subscribe to the one-shot extension context invalidation notification.
 * If already invalidated, invokes the listener immediately once.
 */
export function onExtensionContextInvalidated(listener: () => void): () => void {
  if (contextInvalidated) {
    try {
      listener();
    } catch {
      // ignore
    }
    return () => {};
  }
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

/**
 * Safe wrapper around `chrome.runtime.getURL`. Returns null (without throwing) when context is invalidated.
 */
export function safeGetExtensionUrl(path: string): string | null {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return null;
  }
  try {
    return chrome.runtime.getURL(path);
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return null;
    }
    throw err;
  }
}

/**
 * Safe wrapper around `chrome.storage.onChanged.addListener`.
 * Guards registration & callbacks against invalidated extension context and returns an unsubscribe function.
 */
export function addSafeStorageChangeListener(
  handler: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
): () => void {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return () => {};
  }

  const wrapped = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (!isExtensionContextValid()) {
      notifyExtensionContextInvalidated();
      return;
    }
    try {
      handler(changes, areaName);
    } catch (err) {
      if (isExtensionContextInvalidatedError(err)) {
        notifyExtensionContextInvalidated();
        return;
      }
      throw err;
    }
  };

  try {
    chrome.storage.onChanged.addListener(wrapped);
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return () => {};
    }
    throw err;
  }

  return () => {
    try {
      chrome.storage?.onChanged?.removeListener(wrapped);
    } catch {
      // ignore errors while tearing down an already invalidated listener
    }
  };
}

/** Reset module-level invalidation state (for unit tests only). */
export function resetExtensionContextStateForTests(): void {
  contextInvalidated = false;
  invalidationListeners.clear();
}
