import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptionTrack, LookupResult, Sentence } from '../src/shared/types';

const mockSendBgMessage = vi.fn();
const mockCheckMainChromeTranslator = vi.fn(async () => false);

vi.mock('../src/content/bridge', () => ({
  sendBgMessage: (...args: unknown[]) => mockSendBgMessage(...args),
  fetchTimedtextJson3: vi.fn(),
  checkMainChromeTranslator: () => mockCheckMainChromeTranslator(),
  mainChromeTranslatorAvailability: vi.fn(),
  mainChromeTranslatorCreate: vi.fn(),
  mainChromeTranslatorTranslate: vi.fn(),
  mainChromeTranslatorDestroy: vi.fn(),
  onMainTranslatorProgress: vi.fn(() => () => {}),
}));

import {
  ChromeTranslatorError,
  ChromeTranslatorManager,
  mapChromeSourceLang,
  mapChromeTargetLang,
  mergeChromeLookupResult,
  type ChromeTranslatorAvailability,
  type ChromeTranslatorInstance,
  type ChromeTranslatorStaticApi,
} from '../src/content/chrome-translator';
import { ChromeTranslationProvider } from '../src/content/providers';

function setGlobalTranslator(api: ChromeTranslatorStaticApi | undefined): void {
  const g = globalThis as unknown as { Translator?: ChromeTranslatorStaticApi };
  if (api === undefined) {
    delete g.Translator;
  } else {
    g.Translator = api;
  }
}

const sampleTrack: CaptionTrack = {
  baseUrl: 'https://www.youtube.com/api/timedtext?v=vid1&lang=en-US',
  vssId: '.en-US',
  languageCode: 'en-US',
  name: 'English (US)',
  isTranslatable: true,
};

function makeSentences(n: number): Sentence[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `s_${i}`,
    index: i,
    start: i * 3,
    end: i * 3 + 2.5,
    text: `Line ${i}`,
  }));
}

describe('Chrome Built-in Translator language mapping', () => {
  it('maps target languages (zh-Hans->zh, zh-Hant->zh-Hant, others->primary subtag)', () => {
    expect(mapChromeTargetLang('zh-Hans')).toBe('zh');
    expect(mapChromeTargetLang('zh-CN')).toBe('zh');
    expect(mapChromeTargetLang('zh-Hant')).toBe('zh-Hant');
    expect(mapChromeTargetLang('zh-TW')).toBe('zh-Hant');
    expect(mapChromeTargetLang('en-US')).toBe('en');
    expect(mapChromeTargetLang('ja')).toBe('ja');
    expect(mapChromeTargetLang('pt-BR')).toBe('pt');
  });

  it('maps source caption track languageCode to primary language subtag', () => {
    expect(mapChromeSourceLang('en-US')).toBe('en');
    expect(mapChromeSourceLang('en')).toBe('en');
    expect(mapChromeSourceLang('zh-Hans')).toBe('zh');
    expect(mapChromeSourceLang('ja-JP')).toBe('ja');
  });
});

describe('ChromeTranslatorManager (availability states, download progress, reuse & destroy)', () => {
  beforeEach(() => {
    mockSendBgMessage.mockReset();
    mockCheckMainChromeTranslator.mockResolvedValue(false);
    setGlobalTranslator(undefined);
  });

  afterEach(() => {
    setGlobalTranslator(undefined);
  });

  it('handles availability="unavailable" and throwing availability()', async () => {
    setGlobalTranslator({
      availability: vi.fn(async () => 'unavailable' as ChromeTranslatorAvailability),
      create: vi.fn(),
    });
    const mgr = new ChromeTranslatorManager();
    await expect(
      mgr.ensureReady({ sourceLanguage: 'en', targetLanguage: 'zh', allowDownload: true }),
    ).rejects.toMatchObject({ name: 'ChromeTranslatorError', code: 'UNAVAILABLE' });

    setGlobalTranslator({
      availability: vi.fn(async () => {
        throw new Error('NotSupportedError');
      }),
      create: vi.fn(),
    });
    const mgr2 = new ChromeTranslatorManager();
    await expect(
      mgr2.ensureReady({ sourceLanguage: 'en', targetLanguage: 'zh', allowDownload: true }),
    ).rejects.toMatchObject({ name: 'ChromeTranslatorError', code: 'UNAVAILABLE' });
  });

  it('requires user gesture (NEEDS_DOWNLOAD) when downloadable/downloading and allowDownload=false, and reports progress when allowDownload=true', async () => {
    const createMock = vi.fn(async (opts: Parameters<ChromeTranslatorStaticApi['create']>[0]) => {
      const target = new EventTarget();
      opts.monitor?.(target);
      for (const loaded of [0.15, 0.62, 1]) {
        const ev = new Event('downloadprogress') as Event & { loaded: number };
        ev.loaded = loaded;
        target.dispatchEvent(ev);
      }
      return {
        translate: vi.fn(async (t: string) => `中文:${t}`),
        destroy: vi.fn(),
      } satisfies ChromeTranslatorInstance;
    });

    setGlobalTranslator({
      availability: vi.fn(async () => 'downloadable' as ChromeTranslatorAvailability),
      create: createMock,
    });

    const mgr = new ChromeTranslatorManager();

    // Without user gesture (e.g. page refresh auto-restore) -> throws NEEDS_DOWNLOAD, does NOT call create
    await expect(
      mgr.ensureReady({ sourceLanguage: 'en', targetLanguage: 'zh', allowDownload: false }),
    ).rejects.toMatchObject({ name: 'ChromeTranslatorError', code: 'NEEDS_DOWNLOAD' });
    expect(createMock).not.toHaveBeenCalled();

    // With user gesture -> calls create and reports download progress percentages
    const progressValues: number[] = [];
    await mgr.ensureReady({
      sourceLanguage: 'en',
      targetLanguage: 'zh',
      allowDownload: true,
      onDownloadProgress: (pct) => progressValues.push(pct),
    });

    expect(createMock).toHaveBeenCalledTimes(1);
    expect(progressValues).toEqual([15, 62, 100]);
  });

  it('creates immediately when available, reuses same language pair, and destroys old instance on pair change', async () => {
    const destroyFirst = vi.fn();
    const destroySecond = vi.fn();
    let callIdx = 0;

    const createMock = vi.fn(async () => {
      callIdx++;
      return {
        translate: vi.fn(async (t: string) => `tr${callIdx}:${t}`),
        destroy: callIdx === 1 ? destroyFirst : destroySecond,
      };
    });

    setGlobalTranslator({
      availability: vi.fn(async () => 'available' as ChromeTranslatorAvailability),
      create: createMock,
    });

    const mgr = new ChromeTranslatorManager();

    await mgr.ensureReady({ sourceLanguage: 'en', targetLanguage: 'zh', allowDownload: false });
    await mgr.ensureReady({ sourceLanguage: 'en', targetLanguage: 'zh', allowDownload: false });
    expect(createMock).toHaveBeenCalledTimes(1); // reused!

    // Switch target language -> destroys first instance before creating second
    await mgr.ensureReady({ sourceLanguage: 'en', targetLanguage: 'ja', allowDownload: false });
    expect(destroyFirst).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledTimes(2);

    await mgr.destroy();
    expect(destroySecond).toHaveBeenCalledTimes(1);
  });
});

describe('ChromeTranslationProvider (serial scheduling, cancellation, IndexedDB cache)', () => {
  beforeEach(() => {
    mockSendBgMessage.mockReset();
    mockCheckMainChromeTranslator.mockResolvedValue(false);
    setGlobalTranslator(undefined);
  });

  afterEach(() => {
    setGlobalTranslator(undefined);
  });

  it('translates serially near current playback index first, reports progress, and persists cache with chrome key', async () => {
    const translatedOrder: string[] = [];
    setGlobalTranslator({
      availability: vi.fn(async () => 'available' as ChromeTranslatorAvailability),
      create: vi.fn(async () => ({
        translate: vi.fn(async (text: string) => {
          translatedOrder.push(text);
          return `译:${text}`;
        }),
        destroy: vi.fn(),
      })),
    });

    let savedCacheKey = '';
    const savedEntries: Record<string, string> = {};
    mockSendBgMessage.mockImplementation(
      async (msg: { type: string; cacheKey?: string; translations?: Record<string, string> }) => {
        if (msg.type === 'GET_TRANSLATION_CACHE') return {};
        if (msg.type === 'SET_TRANSLATION_CACHE') {
          savedCacheKey = msg.cacheKey ?? '';
          Object.assign(savedEntries, msg.translations ?? {});
          return true;
        }
        return true;
      },
    );

    const mgr = new ChromeTranslatorManager();
    const provider = new ChromeTranslationProvider(mgr);
    const sentences = makeSentences(4);
    const progressLog: Array<[number, number]> = [];
    const batchResults: Record<string, string> = {};

    await provider.translate({
      videoId: 'vid_chrome',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 2, // starts at Line 2 -> upcoming Line 3 -> nearest preceding Line 1 -> Line 0
      signal: new AbortController().signal,
      onBatch: (p) => Object.assign(batchResults, p),
      onProgress: (done, total) => progressLog.push([done, total]),
    });

    expect(translatedOrder).toEqual(['Line 2', 'Line 3', 'Line 1', 'Line 0']);
    expect(progressLog).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
    expect(savedCacheKey).toContain('vid_chrome');
    expect(savedCacheKey).toContain('zh-Hans');
    expect(savedCacheKey.endsWith('::chrome')).toBe(true);
    expect(savedEntries).toEqual({
      s_0: '译:Line 0',
      s_1: '译:Line 1',
      s_2: '译:Line 2',
      s_3: '译:Line 3',
    });
  });

  it('stops immediately on AbortSignal and flushes partial translations to cache', async () => {
    const ctrl = new AbortController();
    let count = 0;
    setGlobalTranslator({
      availability: vi.fn(async () => 'available' as ChromeTranslatorAvailability),
      create: vi.fn(async () => ({
        translate: vi.fn(async (text: string) => {
          count++;
          if (count === 2) {
            ctrl.abort();
          }
          return `译:${text}`;
        }),
        destroy: vi.fn(),
      })),
    });

    const cachedWritten: Record<string, string> = {};
    mockSendBgMessage.mockImplementation(
      async (msg: { type: string; translations?: Record<string, string> }) => {
        if (msg.type === 'GET_TRANSLATION_CACHE') return {};
        if (msg.type === 'SET_TRANSLATION_CACHE') {
          Object.assign(cachedWritten, msg.translations ?? {});
          return true;
        }
        return true;
      },
    );

    const mgr = new ChromeTranslatorManager();
    const provider = new ChromeTranslationProvider(mgr);
    await provider.translate({
      videoId: 'vid_abort',
      track: sampleTrack,
      sentences: makeSentences(5),
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: ctrl.signal,
      onBatch: () => {},
    });

    expect(count).toBe(2); // stopped right after abort, did not translate lines 2..4
    expect(Object.keys(cachedWritten)).toEqual(['s_0']); // line 0 persisted cleanly
  });

  it('reads 100% from IndexedDB cache without invoking Translator API at all', async () => {
    const availMock = vi.fn(async () => 'available' as ChromeTranslatorAvailability);
    const createMock = vi.fn();
    setGlobalTranslator({ availability: availMock, create: createMock });

    const cachedMap = { s_0: '缓存0', s_1: '缓存1' };
    mockSendBgMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return cachedMap;
      throw new Error(`Unexpected message: ${msg.type}`);
    });

    const mgr = new ChromeTranslatorManager();
    const provider = new ChromeTranslationProvider(mgr);
    const received: Record<string, string> = {};

    const result = await provider.translate({
      videoId: 'vid_hit',
      track: sampleTrack,
      sentences: makeSentences(2),
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: new AbortController().signal,
      onBatch: (p) => Object.assign(received, p),
    });

    expect(availMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(result).toEqual(cachedMap);
    expect(received).toEqual(cachedMap);
  });
});

describe('Word lookup integration with Chrome Translator', () => {
  afterEach(() => {
    setGlobalTranslator(undefined);
  });

  it('attaches Chrome translation to offline hit, replaces notFound on miss, and preserves offline result on failure', async () => {
    const translateMock = vi.fn(async (t: string) => `本地译:${t}`);
    const createMock = vi.fn(async () => ({ translate: translateMock, destroy: vi.fn() }));
    setGlobalTranslator({
      availability: vi.fn(async () => 'available' as ChromeTranslatorAvailability),
      create: createMock,
    });

    const mgr = new ChromeTranslatorManager();
    // Pre-initialize for (en -> zh) as sentence translation would
    await mgr.ensureReady({ sourceLanguage: 'en', targetLanguage: 'zh', allowDownload: false });

    // Term lookup reuses the SAME translator instance
    const ct = await mgr.translateTermIfReady('give up', 'en-US', 'zh-Hans');
    expect(ct).toBe('本地译:give up');
    expect(createMock).toHaveBeenCalledTimes(1);

    // 1. Offline dict hit -> keeps offline meaning + appends chromeTranslation
    const offlineHit: LookupResult = {
      word: 'give up',
      pos: 'v.',
      commonMeaning: 'v. 放弃；认输',
      source: 'offline',
      notFound: false,
    };
    const mergedHit = mergeChromeLookupResult(offlineHit, ct);
    expect(mergedHit.source).toBe('offline');
    expect(mergedHit.commonMeaning).toBe('v. 放弃；认输');
    expect(mergedHit.chromeTranslation).toBe('本地译:give up');
    expect(mergedHit.notFound).toBe(false);

    // 2. Offline dict miss -> uses Chrome translation as meaning, clears notFound
    const offlineMiss: LookupResult = {
      word: 'microfrontend',
      commonMeaning: '词典未收录，可配置大模型查询',
      source: 'offline',
      notFound: true,
    };
    const mergedMiss = mergeChromeLookupResult(offlineMiss, '微前端');
    expect(mergedMiss.notFound).toBe(false);
    expect(mergedMiss.source).toBe('chrome');
    expect(mergedMiss.commonMeaning).toBe('微前端');
    expect(mergedMiss.chromeTranslation).toBeUndefined();

    // 3. Chrome translation fails -> returns null, offline result completely untouched
    translateMock.mockRejectedValueOnce(new Error('model error'));
    const failedCt = await mgr.translateTermIfReady('bank', 'en', 'zh-Hans');
    expect(failedCt).toBeNull();
    expect(mergeChromeLookupResult(offlineHit, failedCt)).toEqual(offlineHit);
  });
});
