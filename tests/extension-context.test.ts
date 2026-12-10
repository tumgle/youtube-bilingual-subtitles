import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendBgMessage } from '../src/content/bridge';
import { DEFAULT_SYNC_SETTINGS } from '../src/shared/constants';
import {
  addSafeStorageChangeListener,
  isExtensionContextInvalidatedError,
  isExtensionContextValid,
  onExtensionContextInvalidated,
  resetExtensionContextStateForTests,
  safeGetExtensionUrl,
} from '../src/shared/extension-context';
import { getSyncSettings, saveSyncSettings } from '../src/shared/storage';

describe('Extension context invalidation handling', () => {
  const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
  let infoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetExtensionContextStateForTests();
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    resetExtensionContextStateForTests();
    (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    vi.restoreAllMocks();
  });

  it('detects valid vs invalidated chrome.runtime.id (undefined, empty, or throwing getter)', () => {
    (globalThis as unknown as { chrome: unknown }).chrome = { runtime: { id: 'ext-123' } };
    expect(isExtensionContextValid()).toBe(true);

    (globalThis as unknown as { chrome: unknown }).chrome = { runtime: { id: undefined } };
    expect(isExtensionContextValid()).toBe(false);

    (globalThis as unknown as { chrome: unknown }).chrome = { runtime: { id: '' } };
    expect(isExtensionContextValid()).toBe(false);

    const throwingRuntime = {};
    Object.defineProperty(throwingRuntime, 'id', {
      get() {
        throw new Error('Extension context invalidated.');
      },
    });
    (globalThis as unknown as { chrome: unknown }).chrome = { runtime: throwingRuntime };
    expect(isExtensionContextValid()).toBe(false);

    expect(isExtensionContextInvalidatedError(new Error('Extension context invalidated.'))).toBe(true);
    expect(isExtensionContextInvalidatedError(new Error('Some unrelated error'))).toBe(false);
  });

  it('does not throw from sendBgMessage when chrome.runtime.id becomes undefined and cleans up only once', async () => {
    const sendMessage = vi.fn();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: undefined, sendMessage },
    };

    const cleanup = vi.fn();
    onExtensionContextInvalidated(cleanup);

    await expect(sendBgMessage({ type: 'GET_CACHE_STATS' })).resolves.toBeUndefined();
    await expect(sendBgMessage({ type: 'VOCAB_GET_INDEX' })).resolves.toBeUndefined();
    await expect(sendBgMessage({ type: 'OPEN_OPTIONS' })).resolves.toBeUndefined();

    expect(sendMessage).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledTimes(1);
  });

  it('catches synchronous and async "Extension context invalidated." from sendMessage without throwing and runs cleanup once', async () => {
    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Extension context invalidated.'));

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'ext-123', sendMessage },
    };

    const cleanup = vi.fn();
    onExtensionContextInvalidated(cleanup);

    // First call hits async rejection -> caught silently, cleanup runs once, latches invalidated
    await expect(sendBgMessage({ type: 'GET_CACHE_STATS' })).resolves.toBeUndefined();
    // Second call skips sendMessage altogether because context is already marked invalid
    await expect(sendBgMessage({ type: 'VOCAB_GET_INDEX' })).resolves.toBeUndefined();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledTimes(1);

    // Also verify synchronous throw from chrome.runtime.sendMessage
    resetExtensionContextStateForTests();
    const syncCleanup = vi.fn();
    onExtensionContextInvalidated(syncCleanup);
    const syncSend = vi.fn(() => {
      throw new Error('Extension context invalidated.');
    });
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'ext-456', sendMessage: syncSend },
    };

    await expect(sendBgMessage({ type: 'OPEN_OPTIONS' })).resolves.toBeUndefined();
    await expect(sendBgMessage({ type: 'OPEN_VOCAB_PAGE' })).resolves.toBeUndefined();
    expect(syncSend).toHaveBeenCalledTimes(1);
    expect(syncCleanup).toHaveBeenCalledTimes(1);
  });

  it('preserves and re-throws non-invalidation errors in sendBgMessage and saveSyncSettings', async () => {
    const cleanup = vi.fn();
    onExtensionContextInvalidated(cleanup);

    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'API Key 无效', code: 'AUTH_ERROR' })
      .mockRejectedValueOnce(new Error('Receiving end does not exist.'));

    const storageSet = vi.fn().mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
    const storageGet = vi.fn().mockResolvedValue({});

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'ext-123', sendMessage },
      storage: { sync: { get: storageGet, set: storageSet } },
    };

    await expect(sendBgMessage({ type: 'GET_CACHE_STATS' })).rejects.toThrow('API Key 无效');
    await expect(sendBgMessage({ type: 'GET_CACHE_STATS' })).rejects.toThrow(
      'Receiving end does not exist.',
    );
    await expect(saveSyncSettings({ overlayEnabled: true })).rejects.toThrow(
      'QUOTA_BYTES quota exceeded',
    );

    expect(cleanup).not.toHaveBeenCalled();
    expect(isExtensionContextValid()).toBe(true);
  });

  it('guards getSyncSettings, saveSyncSettings, safeGetExtensionUrl, and storage listener against invalidation', async () => {
    const cleanup = vi.fn();
    onExtensionContextInvalidated(cleanup);

    const registeredListeners: Array<
      (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void
    > = [];
    const addListener = vi.fn((fn) => {
      registeredListeners.push(fn);
    });
    const removeListener = vi.fn();
    const getURL = vi.fn((p: string) => `chrome-extension://ext-123/${p}`);
    const syncSet = vi.fn().mockRejectedValue(new Error('Extension context invalidated.'));
    const syncGet = vi.fn().mockResolvedValue({});

    const runtimeObj: { id: string | undefined; getURL: typeof getURL } = {
      id: 'ext-123',
      getURL,
    };

    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: runtimeObj,
      storage: {
        sync: { get: syncGet, set: syncSet },
        onChanged: { addListener, removeListener },
      },
    };

    const onStorageChange = vi.fn();
    const unsubscribe = addSafeStorageChangeListener(onStorageChange);
    expect(safeGetExtensionUrl('vocab.html')).toBe('chrome-extension://ext-123/vocab.html');

    // Simulate reload: saveSyncSettings hits "Extension context invalidated." -> does not throw, triggers cleanup once
    const saved = await saveSyncSettings({ displayMode: 'original' });
    expect(saved.displayMode).toBe('original');
    expect(cleanup).toHaveBeenCalledTimes(1);

    // Subsequent calls to getSyncSettings / safeGetExtensionUrl / storage listener do not throw or re-run cleanup
    runtimeObj.id = undefined;
    const fallback = await getSyncSettings();
    expect(fallback).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(safeGetExtensionUrl('vocab.html')).toBeNull();
    for (const fn of registeredListeners) fn({}, 'sync');
    expect(onStorageChange).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledTimes(1);
  });
});
