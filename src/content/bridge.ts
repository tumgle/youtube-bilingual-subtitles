import { BRIDGE_CHANNEL } from '../shared/constants';
import {
  isExtensionContextInvalidatedError,
  isExtensionContextValid,
  notifyExtensionContextInvalidated,
} from '../shared/extension-context';
import type {
  BgRequest,
  BgResponse,
  Json3Response,
  PlayerCaptionsInfo,
} from '../shared/types';

let rpcSeq = 0;

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: number;
}

const pendingRpcs = new Map<string, PendingRpc>();
const progressListeners = new Set<(payload: { pairKey: string; loaded: number }) => void>();
let bridgeListenerInstalled = false;

function ensureBridgeListener(): void {
  if (bridgeListenerInstalled) return;
  bridgeListenerInstalled = true;

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const msg = event.data as {
      channel?: string;
      direction?: string;
      id?: string;
      ok?: boolean;
      data?: unknown;
      error?: string;
      event?: string;
      payload?: { pairKey: string; loaded: number };
    };
    if (!msg || msg.channel !== BRIDGE_CHANNEL) return;

    if (msg.direction === 'to-content-event' && msg.event === 'CHROME_TRANSLATOR_PROGRESS' && msg.payload) {
      for (const fn of progressListeners) {
        fn(msg.payload);
      }
      return;
    }

    if (msg.direction !== 'to-content' || !msg.id) {
      return;
    }
    const entry = pendingRpcs.get(msg.id);
    if (!entry) return;
    pendingRpcs.delete(msg.id);
    window.clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.data);
    } else {
      entry.reject(new Error(msg.error || 'Page bridge RPC error'));
    }
  });
}

export function onMainTranslatorProgress(
  listener: (payload: { pairKey: string; loaded: number }) => void,
): () => void {
  ensureBridgeListener();
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

function callPageHook<T>(
  action: string,
  payload: Record<string, unknown>,
  timeoutMs = 12000,
): Promise<T> {
  ensureBridgeListener();
  const id = `rpc_${++rpcSeq}_${Date.now()}`;

  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingRpcs.delete(id);
      reject(new Error(`Page hook RPC timeout (${action})`));
    }, timeoutMs);

    pendingRpcs.set(id, {
      resolve: (val) => resolve(val as T),
      reject,
      timer,
    });

    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        direction: 'to-main',
        id,
        action,
        payload,
      },
      location.origin,
    );
  });
}

export async function getPlayerCaptionsInfo(videoId: string): Promise<PlayerCaptionsInfo> {
  return callPageHook<PlayerCaptionsInfo>('GET_CAPTIONS_INFO', { videoId }, 10000);
}

export async function setPageHookDebugMode(enabled: boolean): Promise<void> {
  try {
    await callPageHook('SET_DEBUG_MODE', { enabled }, 2000);
  } catch {
    // ignore if hook not ready yet
  }
}

export async function fetchTimedtextJson3(params: {
  videoId: string;
  baseUrl: string;
  lang: string;
  kind?: string;
  name?: string;
  tlang?: string;
}): Promise<Json3Response> {
  return callPageHook<Json3Response>('FETCH_TIMEDTEXT', params, 12000);
}

export async function checkMainChromeTranslator(): Promise<boolean> {
  try {
    const res = await callPageHook<{ supported: boolean }>('CHROME_TRANSLATOR_CHECK', {}, 3000);
    return Boolean(res?.supported);
  } catch {
    return false;
  }
}

export async function mainChromeTranslatorAvailability(
  sourceLanguage: string,
  targetLanguage: string,
): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'> {
  const res = await callPageHook<{
    status: 'available' | 'downloadable' | 'downloading' | 'unavailable';
  }>('CHROME_TRANSLATOR_AVAILABILITY', { sourceLanguage, targetLanguage }, 5000);
  return res.status;
}

export async function mainChromeTranslatorCreate(
  sourceLanguage: string,
  targetLanguage: string,
): Promise<void> {
  await callPageHook('CHROME_TRANSLATOR_CREATE', { sourceLanguage, targetLanguage }, 300_000);
}

export async function mainChromeTranslatorTranslate(text: string): Promise<string> {
  const res = await callPageHook<{ translated: string }>(
    'CHROME_TRANSLATOR_TRANSLATE',
    { text },
    30_000,
  );
  return res.translated;
}

export async function mainChromeTranslatorDestroy(): Promise<void> {
  try {
    await callPageHook('CHROME_TRANSLATOR_DESTROY', {}, 3000);
  } catch {
    // ignore
  }
}

export async function sendBgMessage<T = unknown>(
  msg: BgRequest,
  timeoutMs?: number,
): Promise<T> {
  if (!isExtensionContextValid()) {
    notifyExtensionContextInvalidated();
    return undefined as T;
  }

  let sendPromise: Promise<BgResponse | undefined>;
  try {
    sendPromise = chrome.runtime.sendMessage(msg) as Promise<BgResponse | undefined>;
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return undefined as T;
    }
    throw err;
  }

  let resp: BgResponse | undefined;
  try {
    if (timeoutMs && timeoutMs > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        resp = await Promise.race([
          sendPromise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error(
                `请求超时（超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒未响应），请稍后重试`,
              ) as Error & { code?: string };
              err.code = 'TIMEOUT';
              reject(err);
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer !== null) {
          clearTimeout(timer);
        }
      }
    } else {
      resp = await sendPromise;
    }
  } catch (err) {
    if (isExtensionContextInvalidatedError(err)) {
      notifyExtensionContextInvalidated();
      return undefined as T;
    }
    throw err;
  }

  if (!resp) {
    if (!isExtensionContextValid()) {
      notifyExtensionContextInvalidated();
      return undefined as T;
    }
    throw new Error('扩展后台未响应，请尝试刷新页面');
  }
  if (!resp.ok) {
    const err = new Error(resp.error || '后台请求失败') as Error & { code?: string };
    err.code = resp.code;
    throw err;
  }
  return resp.data as T;
}
