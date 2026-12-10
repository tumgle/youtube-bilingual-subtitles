import { BRIDGE_CHANNEL } from '../shared/constants';
import type {
  CaptionTrack,
  Json3Response,
  PlayerCaptionsInfo,
  TranslationLanguage,
} from '../shared/types';

interface CapturedParams {
  pot: string;
  extras: Record<string, string>;
  capturedAt: number;
}

interface RawPlayerResponse {
  videoDetails?: {
    videoId?: string;
    title?: string;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: Array<{
        baseUrl?: string;
        vssId?: string;
        languageCode?: string;
        kind?: string;
        isTranslatable?: boolean;
        name?: {
          simpleText?: string;
          runs?: Array<{ text?: string }>;
        };
      }>;
      translationLanguages?: Array<{
        languageCode?: string;
        languageName?: {
          simpleText?: string;
          runs?: Array<{ text?: string }>;
        };
      }>;
      audioTracks?: Array<{
        defaultCaptionTrackIndex?: number;
        captionTrackIndices?: number[];
      }>;
    };
  };
}

interface YouTubePlayerElement extends HTMLElement {
  getPlayerResponse?: () => RawPlayerResponse | undefined;
  loadModule?: (mod: string) => void;
  unloadModule?: (mod: string) => void;
  getOption?: (mod: string, opt: string) => unknown;
  setOption?: (mod: string, opt: string, val: unknown) => void;
}

interface WatchFlexyElement extends HTMLElement {
  playerData?: {
    playerResponse?: RawPlayerResponse;
  };
}

declare global {
  interface Window {
    __ytSubPageHookInstalled?: boolean;
    ytInitialPlayerResponse?: RawPlayerResponse;
    ytcfg?: {
      get?: (key: string) => unknown;
    };
    Translator?: {
      availability: (opts: {
        sourceLanguage: string;
        targetLanguage: string;
      }) => Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
      create: (opts: {
        sourceLanguage: string;
        targetLanguage: string;
        monitor?: (m: EventTarget) => void;
      }) => Promise<{
        translate: (input: string) => Promise<string>;
        destroy?: () => void;
      }>;
    };
  }
}

const CLIENT_PARAM_KEYS = [
  'pot',
  'potc',
  'xorb',
  'xobt',
  'xovt',
  'c',
  'cver',
  'cbrand',
  'cbr',
  'cbrver',
  'cplayer',
  'cos',
  'cosver',
  'cplatform',
];

(function installPageHook() {
  if (window.__ytSubPageHookInstalled) return;
  window.__ytSubPageHookInstalled = true;

  const origFetch = window.fetch.bind(window);
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;

  // Caches populated by passive interception
  const playerResponses = new Map<string, RawPlayerResponse>();
  const potByVideo = new Map<string, CapturedParams>();
  const timedtextCache = new Map<string, Json3Response>();
  const rateLimitedKeys = new Set<string>();
  let debugMode = false;

  function debugLog(videoId: string, lang: string, tlang: string, method: string): void {
    if (!debugMode) return;
    // Never log full URLs, signatures, or pot tokens
    console.info(
      `[YT-Sub][debug] video=${videoId} lang=${lang} tlang=${tlang || '-'} method=${method}`,
    );
  }

  type TimedtextWaiter = (status: 'ok' | 'rate_limited') => void;
  const timedtextWaiters = new Map<string, TimedtextWaiter[]>();
  const potWaiters = new Map<string, Array<() => void>>();

  function buildTimedtextKey(
    videoId: string,
    lang: string,
    kind = '',
    tlang = '',
    name = '',
  ): string {
    return `${videoId}::${lang}::${kind}::${tlang}::${name}`;
  }

  function buildLooseKey(videoId: string, lang: string, tlang = ''): string {
    return `${videoId}::${lang}::*::${tlang}`;
  }

  function notifyTimedtextWaiters(key: string, status: 'ok' | 'rate_limited'): void {
    const list = timedtextWaiters.get(key);
    if (!list) return;
    timedtextWaiters.delete(key);
    for (const fn of list) fn(status);
  }

  function extractText(node?: { simpleText?: string; runs?: Array<{ text?: string }> }): string {
    if (!node) return '';
    if (typeof node.simpleText === 'string') return node.simpleText;
    if (Array.isArray(node.runs)) {
      return node.runs.map((r) => r.text ?? '').join('');
    }
    return '';
  }

  function normalizePlayerCaptions(
    videoId: string,
    raw: RawPlayerResponse | undefined,
  ): PlayerCaptionsInfo | null {
    if (!raw) return null;
    const rawVid = raw.videoDetails?.videoId;
    if (rawVid && rawVid !== videoId) return null;

    const renderer = raw.captions?.playerCaptionsTracklistRenderer;
    const rawTracks = renderer?.captionTracks ?? [];
    const tracks: CaptionTrack[] = [];

    for (const t of rawTracks) {
      if (!t.baseUrl || !t.languageCode) continue;
      tracks.push({
        baseUrl: t.baseUrl,
        vssId: t.vssId ?? `${t.kind === 'asr' ? 'a.' : '.'}${t.languageCode}`,
        languageCode: t.languageCode,
        name: extractText(t.name) || t.languageCode,
        kind: t.kind,
        isTranslatable: Boolean(t.isTranslatable),
      });
    }

    const translationLanguages: TranslationLanguage[] = (renderer?.translationLanguages ?? [])
      .filter((l) => Boolean(l.languageCode))
      .map((l) => ({
        languageCode: l.languageCode!,
        name: extractText(l.languageName) || l.languageCode!,
      }));

    const defaultTrackIndex = renderer?.audioTracks?.[0]?.defaultCaptionTrackIndex;

    return {
      videoId,
      title: raw.videoDetails?.title,
      tracks,
      translationLanguages,
      defaultTrackIndex,
    };
  }

  function parseXmlTimedtextToJson3(xmlText: string): Json3Response | null {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xmlText, 'text/xml');
      const events: NonNullable<Json3Response['events']> = [];

      const pNodes = doc.querySelectorAll('p');
      if (pNodes.length > 0) {
        pNodes.forEach((p) => {
          const t = Number(p.getAttribute('t') ?? '0');
          const d = Number(p.getAttribute('d') ?? '2000');
          const sNodes = p.querySelectorAll('s');
          if (sNodes.length > 0) {
            const segs: Array<{ utf8: string; tOffsetMs?: number }> = [];
            sNodes.forEach((s) => {
              const offsetAttr = s.getAttribute('t');
              segs.push({
                utf8: s.textContent ?? '',
                ...(offsetAttr !== null ? { tOffsetMs: Number(offsetAttr) } : {}),
              });
            });
            events.push({ tStartMs: t, dDurationMs: d, segs });
          } else if (p.textContent) {
            events.push({ tStartMs: t, dDurationMs: d, segs: [{ utf8: p.textContent }] });
          }
        });
        return events.length > 0 ? { events } : null;
      }

      const textNodes = doc.querySelectorAll('text');
      if (textNodes.length > 0) {
        textNodes.forEach((node) => {
          const startSec = Number(node.getAttribute('start') ?? '0');
          const durSec = Number(node.getAttribute('dur') ?? '2');
          if (node.textContent) {
            events.push({
              tStartMs: Math.round(startSec * 1000),
              dDurationMs: Math.round(durSec * 1000),
              segs: [{ utf8: node.textContent }],
            });
          }
        });
        return events.length > 0 ? { events } : null;
      }
    } catch {
      // ignore
    }
    return null;
  }

  function isRateLimitHtml(bodyText: string, status?: number): boolean {
    if (status === 429) return true;
    const trimmed = bodyText.trim();
    return trimmed.startsWith('<html') && /Sorry\.\.\.|unusual traffic/i.test(trimmed);
  }

  function tryParseTimedtextBody(bodyText: string): Json3Response | null {
    const trimmed = bodyText.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as Json3Response;
        if (parsed && Array.isArray(parsed.events) && parsed.events.length > 0) {
          return parsed;
        }
      } catch {
        // ignore
      }
    }
    if (trimmed.startsWith('<') && !trimmed.startsWith('<html')) {
      return parseXmlTimedtextToJson3(trimmed);
    }
    return null;
  }

  function recordTimedtextUrlAndBody(rawUrl: string, bodyText?: string, httpStatus?: number): void {
    try {
      const url = new URL(rawUrl, location.origin);
      if (!url.pathname.includes('/api/timedtext')) return;

      const v = url.searchParams.get('v') || '';
      const lang = url.searchParams.get('lang') || '';
      const kind = url.searchParams.get('kind') || '';
      const tlang = url.searchParams.get('tlang') || '';
      const name = url.searchParams.get('name') || '';
      const pot = url.searchParams.get('pot') || '';

      if (v && pot) {
        const extras: Record<string, string> = {};
        for (const k of CLIENT_PARAM_KEYS) {
          const val = url.searchParams.get(k);
          if (val) extras[k] = val;
        }
        potByVideo.set(v, { pot, extras, capturedAt: Date.now() });
        const waiters = potWaiters.get(v);
        if (waiters) {
          potWaiters.delete(v);
          waiters.forEach((fn) => fn());
        }
      }

      if (v && lang && (bodyText !== undefined || httpStatus === 429)) {
        const keyExact = buildTimedtextKey(v, lang, kind, tlang, name);
        const keyNoName = buildTimedtextKey(v, lang, kind, tlang, '');
        const keyLoose = buildLooseKey(v, lang, tlang);

        if (isRateLimitHtml(bodyText || '', httpStatus)) {
          rateLimitedKeys.add(keyExact);
          rateLimitedKeys.add(keyNoName);
          rateLimitedKeys.add(keyLoose);
          notifyTimedtextWaiters(keyExact, 'rate_limited');
          notifyTimedtextWaiters(keyNoName, 'rate_limited');
          notifyTimedtextWaiters(keyLoose, 'rate_limited');
          return;
        }

        if (bodyText) {
          const parsed = tryParseTimedtextBody(bodyText);
          if (parsed) {
            rateLimitedKeys.delete(keyExact);
            rateLimitedKeys.delete(keyNoName);
            rateLimitedKeys.delete(keyLoose);
            timedtextCache.set(keyExact, parsed);
            timedtextCache.set(keyNoName, parsed);
            timedtextCache.set(keyLoose, parsed);
            notifyTimedtextWaiters(keyExact, 'ok');
            notifyTimedtextWaiters(keyNoName, 'ok');
            notifyTimedtextWaiters(keyLoose, 'ok');
          }
        }
      }
    } catch {
      // ignore URL parsing failures
    }
  }

  function recordPlayerApiBody(rawUrl: string, bodyText: string): void {
    try {
      if (!rawUrl.includes('/youtubei/v1/player')) return;
      const parsed = JSON.parse(bodyText) as RawPlayerResponse;
      const vid = parsed?.videoDetails?.videoId;
      if (vid) {
        playerResponses.set(vid, parsed);
      }
    } catch {
      // ignore
    }
  }

  // Hook window.fetch
  window.fetch = async function patchedFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const isTimedtext = typeof urlStr === 'string' && urlStr.includes('/api/timedtext');
    const isPlayerApi = typeof urlStr === 'string' && urlStr.includes('/youtubei/v1/player');

    if (isTimedtext) {
      recordTimedtextUrlAndBody(urlStr);
    }

    const resp = await origFetch(input, init);

    if (isTimedtext || isPlayerApi) {
      try {
        const cloned = resp.clone();
        cloned
          .text()
          .then((text) => {
            if (isTimedtext) recordTimedtextUrlAndBody(urlStr, text, resp.status);
            if (isPlayerApi && resp.ok) recordPlayerApiBody(urlStr, text);
          })
          .catch(() => {});
      } catch {
        // ignore clone errors
      }
    }

    return resp;
  };

  // Hook XMLHttpRequest
  const xhrUrlMap = new WeakMap<XMLHttpRequest, string>();

  XMLHttpRequest.prototype.open = function patchedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    const urlStr = typeof url === 'string' ? url : url.href;
    xhrUrlMap.set(this, urlStr);
    if (urlStr.includes('/api/timedtext')) {
      recordTimedtextUrlAndBody(urlStr);
    }
    // @ts-expect-error preserve overload signature
    return origXhrOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function patchedSend(
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const urlStr = xhrUrlMap.get(this) || '';
    const isTimedtext = urlStr.includes('/api/timedtext');
    const isPlayerApi = urlStr.includes('/youtubei/v1/player');

    if (isTimedtext || isPlayerApi) {
      this.addEventListener('load', () => {
        try {
          const text =
            this.responseType === '' || this.responseType === 'text'
              ? this.responseText
              : '';
          if (isTimedtext) recordTimedtextUrlAndBody(urlStr, text, this.status);
          if (isPlayerApi && this.status >= 200 && this.status < 300 && text) {
            recordPlayerApiBody(urlStr, text);
          }
        } catch {
          // ignore
        }
      });
    }

    return origXhrSend.call(this, body);
  };

  function readLivePlayerResponse(videoId: string): RawPlayerResponse | undefined {
    const candidates: Array<RawPlayerResponse | undefined> = [
      playerResponses.get(videoId),
    ];

    const player = document.getElementById('movie_player') as YouTubePlayerElement | null;
    try {
      candidates.push(player?.getPlayerResponse?.());
    } catch {
      // ignore
    }

    try {
      const flexy = document.querySelector('ytd-watch-flexy') as WatchFlexyElement | null;
      candidates.push(flexy?.playerData?.playerResponse);
    } catch {
      // ignore
    }

    candidates.push(window.ytInitialPlayerResponse);

    let fallbackMatch: RawPlayerResponse | undefined;
    for (const pr of candidates) {
      if (!pr || pr.videoDetails?.videoId !== videoId) continue;
      const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (Array.isArray(tracks) && tracks.length > 0) {
        playerResponses.set(videoId, pr);
        return pr;
      }
      if (!fallbackMatch) {
        fallbackMatch = pr;
      }
    }

    return fallbackMatch;
  }

  async function fetchPlayerResponseViaInnertube(
    videoId: string,
  ): Promise<RawPlayerResponse | undefined> {
    try {
      const apiKey = window.ytcfg?.get?.('INNERTUBE_API_KEY');
      const context = window.ytcfg?.get?.('INNERTUBE_CONTEXT');
      if (typeof apiKey !== 'string' || !context || typeof context !== 'object') {
        return undefined;
      }
      const resp = await origFetch(`/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          context,
          videoId,
        }),
      });
      if (!resp.ok) return undefined;
      const data = (await resp.json()) as RawPlayerResponse;
      if (data?.videoDetails?.videoId === videoId) {
        playerResponses.set(videoId, data);
        return data;
      }
    } catch {
      // ignore
    }
    return undefined;
  }

  async function getCaptionsInfo(videoId: string): Promise<PlayerCaptionsInfo> {
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      const raw = readLivePlayerResponse(videoId);
      if (raw) {
        const info = normalizePlayerCaptions(videoId, raw);
        if (info) return info;
      }
      await new Promise((r) => setTimeout(r, 140));
    }

    const fetched = await fetchPlayerResponseViaInnertube(videoId);
    const info = normalizePlayerCaptions(videoId, fetched);
    if (info) return info;

    return {
      videoId,
      tracks: [],
      translationLanguages: [],
    };
  }

  function waitForTimedtextIntercept(
    keys: string[],
    timeoutMs: number,
  ): Promise<'ok' | 'rate_limited' | 'timeout'> {
    for (const k of keys) {
      if (timedtextCache.has(k)) return Promise.resolve('ok');
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = (status: 'ok' | 'rate_limited' | 'timeout') => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(status);
      };

      const timer = window.setTimeout(() => done('timeout'), timeoutMs);
      for (const k of keys) {
        const list = timedtextWaiters.get(k) ?? [];
        list.push((st) => done(st));
        timedtextWaiters.set(k, list);
      }
    });
  }

  function injectSilentHideStyle(): HTMLStyleElement | null {
    try {
      const style = document.createElement('style');
      style.id = 'yt-sub-silent-probe-style';
      style.textContent =
        '#movie_player .ytp-caption-window-container { visibility: hidden !important; opacity: 0 !important; }';
      (document.head || document.documentElement).appendChild(style);
      return style;
    } catch {
      return null;
    }
  }

  /**
   * Silently ask YouTube's player captions module to request the exact track (and optional tlang),
   * avoiding CC button clicks (and flicker) unless silent player API fails completely.
   */
  async function acquireTimedtextViaPlayer(params: {
    videoId: string;
    lang: string;
    kind?: string;
    name?: string;
    tlang?: string;
  }): Promise<{ status: 'ok' | 'rate_limited' | 'timeout'; method: 'player_api_silent' | 'cc_button_fallback' }> {
    const { videoId, lang, kind = '', name = '', tlang = '' } = params;
    const player = document.getElementById('movie_player') as YouTubePlayerElement | null;
    if (!player) return { status: 'timeout', method: 'player_api_silent' };

    // Wait briefly for #movie_player to finish switching to videoId on SPA navigation
    const readyDeadline = Date.now() + 2000;
    while (Date.now() < readyDeadline) {
      const prVid = player.getPlayerResponse?.()?.videoDetails?.videoId;
      if (!prVid || prVid === videoId) break;
      await new Promise((r) => setTimeout(r, 120));
    }

    const keys = [
      buildTimedtextKey(videoId, lang, kind, tlang, name),
      buildTimedtextKey(videoId, lang, kind, tlang, ''),
      buildLooseKey(videoId, lang, tlang),
    ];

    const subBtn = player.querySelector<HTMLButtonElement>('.ytp-subtitles-button');
    const hadVisibleSubtitles = subBtn?.getAttribute('aria-pressed') === 'true';
    const hideStyle = !hadVisibleSubtitles ? injectSilentHideStyle() : null;
    let prevTrack: unknown = null;
    let usedButtonFallback = false;

    try {
      prevTrack = player.getOption?.('captions', 'track') ?? null;

      // Step 1: Silent player API only (loadModule + setOption), NO subBtn.click()
      const silentWait = waitForTimedtextIntercept(keys, 2200);
      player.loadModule?.('captions');

      const trackSpec: Record<string, unknown> = {
        languageCode: lang,
        ...(kind ? { kind } : {}),
        ...(tlang ? { translationLanguage: { languageCode: tlang } } : {}),
      };
      player.setOption?.('captions', 'track', trackSpec);

      const silentStatus = await silentWait;
      if (silentStatus !== 'timeout') {
        return { status: silentStatus, method: 'player_api_silent' };
      }

      // Step 2: Last-resort fallback to clicking CC button only when silent API timed out and CC was off
      if (!hadVisibleSubtitles && subBtn && subBtn.getAttribute('aria-pressed') !== 'true') {
        usedButtonFallback = true;
        const fallbackWait = waitForTimedtextIntercept(keys, 2000);
        subBtn.click();
        player.setOption?.('captions', 'track', trackSpec);
        const fbStatus = await fallbackWait;
        return { status: fbStatus, method: 'cc_button_fallback' };
      }

      return { status: 'timeout', method: 'player_api_silent' };
    } catch {
      return { status: 'timeout', method: usedButtonFallback ? 'cc_button_fallback' : 'player_api_silent' };
    } finally {
      // Strictly restore user's original CC toggle state and track
      try {
        if (!hadVisibleSubtitles) {
          if (subBtn && subBtn.getAttribute('aria-pressed') === 'true') {
            subBtn.click();
          }
          player.setOption?.('captions', 'track', {});
        } else if (prevTrack && typeof prevTrack === 'object') {
          player.setOption?.('captions', 'track', prevTrack);
        }
      } catch {
        // ignore
      }
      if (hideStyle) {
        window.setTimeout(() => {
          hideStyle.remove();
        }, 160);
      }
    }
  }

  function buildTimedtextFetchUrl(
    baseUrl: string,
    videoId: string,
    tlang?: string,
  ): string {
    const url = new URL(baseUrl, location.origin);
    url.searchParams.set('fmt', 'json3');
    if (tlang) {
      url.searchParams.set('tlang', tlang);
    } else {
      url.searchParams.delete('tlang');
    }

    const potInfo = potByVideo.get(videoId);
    if (potInfo && !url.searchParams.has('pot')) {
      for (const [k, v] of Object.entries(potInfo.extras)) {
        if (!url.searchParams.has(k)) {
          url.searchParams.set(k, v);
        }
      }
    }
    return url.toString();
  }

  async function tryFetchTimedtextUrl(
    url: string,
  ): Promise<{ data: Json3Response | null; rateLimited: boolean }> {
    try {
      const resp = await origFetch(url, { credentials: 'include' });
      const text = await resp.text();
      if (isRateLimitHtml(text, resp.status)) {
        return { data: null, rateLimited: true };
      }
      if (!resp.ok) return { data: null, rateLimited: false };
      return { data: tryParseTimedtextBody(text), rateLimited: false };
    } catch {
      return { data: null, rateLimited: false };
    }
  }

  async function fetchTimedtext(params: {
    videoId: string;
    baseUrl: string;
    lang: string;
    kind?: string;
    name?: string;
    tlang?: string;
  }): Promise<Json3Response> {
    const { videoId, baseUrl, lang, kind = '', name = '', tlang = '' } = params;

    const keyExact = buildTimedtextKey(videoId, lang, kind, tlang, name);
    const keyNoName = buildTimedtextKey(videoId, lang, kind, tlang, '');
    const keyLoose = buildLooseKey(videoId, lang, tlang);

    const lookupCached = () =>
      timedtextCache.get(keyExact) ??
      timedtextCache.get(keyNoName) ??
      timedtextCache.get(keyLoose);

    // 1. Check passively intercepted cache first
    const cached = lookupCached();
    if (cached && cached.events && cached.events.length > 0) {
      debugLog(videoId, lang, tlang, 'passive_intercept');
      return cached;
    }

    // 2. Direct fetch (with any already-captured pot attached)
    const firstUrl = buildTimedtextFetchUrl(baseUrl, videoId, tlang || undefined);
    const direct = await tryFetchTimedtextUrl(firstUrl);
    if (direct.data && direct.data.events && direct.data.events.length > 0) {
      timedtextCache.set(keyExact, direct.data);
      timedtextCache.set(keyNoName, direct.data);
      timedtextCache.set(keyLoose, direct.data);
      debugLog(videoId, lang, tlang, 'direct_fetch');
      return direct.data;
    }

    let hitRateLimit = direct.rateLimited;

    // 3. Ask YouTube's player silently (loadModule + setOption; CC button click only as last resort)
    const acquired = await acquireTimedtextViaPlayer({
      videoId,
      lang,
      kind,
      name,
      tlang,
    });
    if (acquired.status === 'rate_limited') {
      hitRateLimit = true;
    }

    const cachedAfter = lookupCached();
    if (cachedAfter && cachedAfter.events && cachedAfter.events.length > 0) {
      debugLog(videoId, lang, tlang, acquired.method);
      return cachedAfter;
    }

    // 4. Final fallback: retry direct fetch if we now have a captured pot token and weren't rate-limited
    if (!hitRateLimit && potByVideo.has(videoId)) {
      const retryUrl = buildTimedtextFetchUrl(baseUrl, videoId, tlang || undefined);
      const retried = await tryFetchTimedtextUrl(retryUrl);
      if (retried.rateLimited) hitRateLimit = true;
      if (retried.data && retried.data.events && retried.data.events.length > 0) {
        timedtextCache.set(keyExact, retried.data);
        timedtextCache.set(keyNoName, retried.data);
        timedtextCache.set(keyLoose, retried.data);
        debugLog(videoId, lang, tlang, `${acquired.method}+pot_refetch`);
        return retried.data;
      }
    }

    if (hitRateLimit) {
      throw new Error(
        tlang
          ? 'RATE_LIMIT:YouTube 自动翻译触发了频率限制 (HTTP 429)，请稍后再试或切换至大模型翻译'
          : 'RATE_LIMIT:YouTube 字幕接口触发了频率限制 (HTTP 429)，请稍后再试',
      );
    }

    throw new Error(
      tlang
        ? 'YouTube 未返回自动翻译字幕，该视频可能不支持自动翻译，建议改用大模型翻译'
        : '无法获取该轨道的字幕内容（YouTube 返回空数据）',
    );
  }

  // Active Chrome Built-in Translator instance in MAIN world (fallback when ISOLATED world lacks Translator)
  let mainTranslator: { translate: (input: string) => Promise<string>; destroy?: () => void } | null = null;
  let mainTranslatorPair = '';

  function destroyMainTranslator(): void {
    if (mainTranslator) {
      try {
        mainTranslator.destroy?.();
      } catch {
        // ignore
      }
      mainTranslator = null;
      mainTranslatorPair = '';
    }
  }

  // Listen to bridge RPC requests from ISOLATED world content script
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const msg = event.data as {
      channel?: string;
      direction?: string;
      id?: string;
      action?: string;
      payload?: Record<string, unknown>;
    };
    if (!msg || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'to-main' || !msg.id) {
      return;
    }

    const respond = (ok: boolean, data?: unknown, error?: string) => {
      window.postMessage(
        {
          channel: BRIDGE_CHANNEL,
          direction: 'to-content',
          id: msg.id,
          ok,
          data,
          error,
        },
        location.origin,
      );
    };

    if (msg.action === 'PING') {
      respond(true, { ready: true });
      return;
    }

    if (msg.action === 'SET_DEBUG_MODE') {
      debugMode = Boolean(msg.payload?.enabled);
      respond(true, { debugMode });
      return;
    }

    if (msg.action === 'CHROME_TRANSLATOR_CHECK') {
      respond(true, { supported: 'Translator' in self && typeof self.Translator?.availability === 'function' });
      return;
    }

    if (msg.action === 'CHROME_TRANSLATOR_AVAILABILITY') {
      const api = window.Translator;
      if (!api) {
        respond(false, undefined, 'UNSUPPORTED');
        return;
      }
      const sourceLanguage = String(msg.payload?.sourceLanguage ?? '');
      const targetLanguage = String(msg.payload?.targetLanguage ?? '');
      api
        .availability({ sourceLanguage, targetLanguage })
        .then((status) => respond(true, { status }))
        .catch((err) => respond(false, undefined, err instanceof Error ? err.message : String(err)));
      return;
    }

    if (msg.action === 'CHROME_TRANSLATOR_CREATE') {
      const api = window.Translator;
      if (!api) {
        respond(false, undefined, 'UNSUPPORTED');
        return;
      }
      const sourceLanguage = String(msg.payload?.sourceLanguage ?? '');
      const targetLanguage = String(msg.payload?.targetLanguage ?? '');
      const pairKey = `${sourceLanguage}->${targetLanguage}`;
      if (mainTranslator && mainTranslatorPair === pairKey) {
        respond(true, { ready: true });
        return;
      }
      destroyMainTranslator();
      api
        .create({
          sourceLanguage,
          targetLanguage,
          monitor(m) {
            m.addEventListener('downloadprogress', (ev: Event) => {
              const loaded = (ev as Event & { loaded?: number }).loaded ?? 0;
              window.postMessage(
                {
                  channel: BRIDGE_CHANNEL,
                  direction: 'to-content-event',
                  event: 'CHROME_TRANSLATOR_PROGRESS',
                  payload: { pairKey, loaded },
                },
                location.origin,
              );
            });
          },
        })
        .then((inst) => {
          mainTranslator = inst;
          mainTranslatorPair = pairKey;
          respond(true, { ready: true });
        })
        .catch((err) => respond(false, undefined, err instanceof Error ? err.message : String(err)));
      return;
    }

    if (msg.action === 'CHROME_TRANSLATOR_TRANSLATE') {
      const text = String(msg.payload?.text ?? '');
      if (!mainTranslator) {
        respond(false, undefined, 'Translator instance not created');
        return;
      }
      mainTranslator
        .translate(text)
        .then((translated) => respond(true, { translated }))
        .catch((err) => respond(false, undefined, err instanceof Error ? err.message : String(err)));
      return;
    }

    if (msg.action === 'CHROME_TRANSLATOR_DESTROY') {
      destroyMainTranslator();
      respond(true, { destroyed: true });
      return;
    }

    if (msg.action === 'GET_CAPTIONS_INFO') {
      const videoId = String(msg.payload?.videoId ?? '');
      getCaptionsInfo(videoId)
        .then((info) => respond(true, info))
        .catch((err) => respond(false, undefined, err instanceof Error ? err.message : String(err)));
      return;
    }

    if (msg.action === 'FETCH_TIMEDTEXT') {
      const p = msg.payload ?? {};
      fetchTimedtext({
        videoId: String(p.videoId ?? ''),
        baseUrl: String(p.baseUrl ?? ''),
        lang: String(p.lang ?? ''),
        kind: p.kind ? String(p.kind) : undefined,
        name: p.name ? String(p.name) : undefined,
        tlang: p.tlang ? String(p.tlang) : undefined,
      })
        .then((json3) => respond(true, json3))
        .catch((err) => respond(false, undefined, err instanceof Error ? err.message : String(err)));
      return;
    }
  });
})();
