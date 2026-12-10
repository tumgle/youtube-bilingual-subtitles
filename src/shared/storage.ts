import {
  DEFAULT_LLM_CONFIG,
  DEFAULT_SYNC_SETTINGS,
  LOCAL_LLM_STORAGE_KEY,
  SYNC_STORAGE_KEY,
} from './constants';
import type { LlmConfig, SyncSettings } from './types';

export async function getSyncSettings(): Promise<SyncSettings> {
  try {
    const res = await chrome.storage.sync.get(SYNC_STORAGE_KEY);
    const saved = res[SYNC_STORAGE_KEY] as Partial<SyncSettings> | undefined;
    return {
      ...DEFAULT_SYNC_SETTINGS,
      ...(saved ?? {}),
    };
  } catch {
    return { ...DEFAULT_SYNC_SETTINGS };
  }
}

export async function saveSyncSettings(patch: Partial<SyncSettings>): Promise<SyncSettings> {
  const current = await getSyncSettings();
  const next: SyncSettings = { ...current, ...patch };
  await chrome.storage.sync.set({ [SYNC_STORAGE_KEY]: next });
  return next;
}

export async function getLlmConfig(): Promise<LlmConfig> {
  try {
    const res = await chrome.storage.local.get(LOCAL_LLM_STORAGE_KEY);
    const saved = res[LOCAL_LLM_STORAGE_KEY] as Partial<LlmConfig> | undefined;
    return {
      ...DEFAULT_LLM_CONFIG,
      ...(saved ?? {}),
    };
  } catch {
    return { ...DEFAULT_LLM_CONFIG };
  }
}

export async function saveLlmConfig(config: LlmConfig): Promise<void> {
  await chrome.storage.local.set({
    [LOCAL_LLM_STORAGE_KEY]: {
      baseUrl: config.baseUrl.trim(),
      apiKey: config.apiKey.trim(),
      model: config.model.trim(),
    },
  });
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
