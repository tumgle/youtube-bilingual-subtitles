import {
  DEFAULT_LLM_CONFIG,
  DEFAULT_SYNC_SETTINGS,
  LOCAL_LLM_STORAGE_KEY,
  SYNC_STORAGE_KEY,
} from './constants';
import {
  isExtensionContextInvalidatedError,
  isExtensionContextValid,
  notifyExtensionContextInvalidated,
} from './extension-context';
import type { LlmConfig, SyncSettings } from './types';

export async function getSyncSettings(): Promise<SyncSettings> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return { ...DEFAULT_SYNC_SETTINGS };
  }
  try {
    const res = await chrome.storage.sync.get(SYNC_STORAGE_KEY);
    const saved = res[SYNC_STORAGE_KEY] as Partial<SyncSettings> | undefined;
    return {
      ...DEFAULT_SYNC_SETTINGS,
      ...(saved ?? {}),
    };
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
    }
    return { ...DEFAULT_SYNC_SETTINGS };
  }
}

export async function saveSyncSettings(patch: Partial<SyncSettings>): Promise<SyncSettings> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return { ...DEFAULT_SYNC_SETTINGS, ...patch };
  }
  const current = await getSyncSettings();
  const next: SyncSettings = { ...current, ...patch };
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return next;
  }
  try {
    await chrome.storage.sync.set({ [SYNC_STORAGE_KEY]: next });
    return next;
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return next;
    }
    throw err;
  }
}

export async function getLlmConfig(): Promise<LlmConfig> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return { ...DEFAULT_LLM_CONFIG };
  }
  try {
    const res = await chrome.storage.local.get(LOCAL_LLM_STORAGE_KEY);
    const saved = res[LOCAL_LLM_STORAGE_KEY] as Partial<LlmConfig> | undefined;
    return {
      ...DEFAULT_LLM_CONFIG,
      ...(saved ?? {}),
    };
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
    }
    return { ...DEFAULT_LLM_CONFIG };
  }
}

export async function saveLlmConfig(config: LlmConfig): Promise<void> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return;
  }
  try {
    await chrome.storage.local.set({
      [LOCAL_LLM_STORAGE_KEY]: {
        baseUrl: config.baseUrl.trim(),
        apiKey: config.apiKey.trim(),
        model: config.model.trim(),
      },
    });
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return;
    }
    throw err;
  }
}

export function isLlmConfigured(config: LlmConfig): boolean {
  return Boolean(config.baseUrl.trim() && config.apiKey.trim() && config.model.trim());
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

export function extractOriginPattern(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.origin}/*`;
  } catch {
    return null;
  }
}
