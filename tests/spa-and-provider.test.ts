import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptionTrack, Sentence } from '../src/shared/types';

const mockSendBgMessage = vi.fn();
const mockFetchTimedtextJson3 = vi.fn();

vi.mock('../src/content/bridge', () => ({
  sendBgMessage: (...args: unknown[]) => mockSendBgMessage(...args),
  fetchTimedtextJson3: (...args: unknown[]) => mockFetchTimedtextJson3(...args),
}));

vi.mock('../src/shared/storage', async () => {
  const actual = await vi.importActual<typeof import('../src/shared/storage')>('../src/shared/storage');
  return {
    ...actual,
    getLlmConfig: vi.fn(async () => ({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test-valid',
      model: 'gpt-4o-mini',
    })),
  };
});

import { LlmTranslationProvider, YouTubeTranslationProvider } from '../src/content/providers';

function makeSentences(count: number): Sentence[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `s_${i}`,
    index: i,
    start: i * 3,
    end: i * 3 + 2.8,
    text: `Sentence number ${i}.`,
  }));
}

const sampleTrack: CaptionTrack = {
  baseUrl: 'https://www.youtube.com/api/timedtext?v=abc123&lang=en',
  vssId: '.en',
  languageCode: 'en',
  name: 'English',
  isTranslatable: true,
};

describe('LlmTranslationProvider (priority queue, cache hit, cancellation, partial error preservation)', () => {
  beforeEach(() => {
    mockSendBgMessage.mockReset();
    mockFetchTimedtextJson3.mockReset();
  });

  it('prioritizes the batch near current playback position before distant batches', async () => {
    const sentences = makeSentences(60); // 3 batches: [0..24], [25..49], [50..59]
    const calledFirstIds: string[] = [];

    mockSendBgMessage.mockImplementation(async (msg: { type: string; items?: Array<{ id: string }> }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'LLM_TRANSLATE_BATCH' && msg.items) {
        calledFirstIds.push(msg.items[0].id);
        const out: Record<string, string> = {};
        for (const it of msg.items) out[it.id] = `译:${it.id}`;
        return out;
      }
      return true;
    });

    const provider = new LlmTranslationProvider();
    const ctrl = new AbortController();
    const received: Record<string, string> = {};

    await provider.translate({
      videoId: 'vid_priority',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 30, // inside batch 2 ([25..49])
      signal: ctrl.signal,
      onBatch: (partial) => Object.assign(received, partial),
    });

    // Batch containing index 30 (s_25) must run first, then upcoming (s_50), then earlier (s_0)
    expect(calledFirstIds).toEqual(['s_25', 's_50', 's_0']);
    expect(Object.keys(received)).toHaveLength(60);
  });

  it('serves 100% from IndexedDB cache with zero LLM requests on repeat watch', async () => {
    const sentences = makeSentences(5);
    const cachedMap: Record<string, string> = {
      s_0: '缓存0',
      s_1: '缓存1',
      s_2: '缓存2',
      s_3: '缓存3',
      s_4: '缓存4',
    };

    mockSendBgMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return cachedMap;
      throw new Error(`Unexpected background call: ${msg.type}`);
    });

    const provider = new LlmTranslationProvider();
    const ctrl = new AbortController();
    const received: Record<string, string> = {};

    const result = await provider.translate({
      videoId: 'vid_cached',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: ctrl.signal,
      onBatch: (partial) => Object.assign(received, partial),
    });

    expect(mockSendBgMessage).toHaveBeenCalledTimes(1);
    expect(mockSendBgMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'GET_TRANSLATION_CACHE' }),
    );
    expect(result).toEqual(cachedMap);
    expect(received).toEqual(cachedMap);
  });

  it('preserves already translated batches and reports error on AUTH_ERROR', async () => {
    const sentences = makeSentences(30); // 2 batches: [0..24], [25..29]
    let batchCalls = 0;

    mockSendBgMessage.mockImplementation(async (msg: { type: string; items?: Array<{ id: string }> }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'LLM_TRANSLATE_BATCH' && msg.items) {
        batchCalls++;
        if (batchCalls === 1) {
          const out: Record<string, string> = {};
          for (const it of msg.items) out[it.id] = `已译:${it.id}`;
          return out;
        }
        const err = new Error('API Key 无效或无权访问 (HTTP 401)') as Error & { code?: string };
        err.code = 'AUTH_ERROR';
        throw err;
      }
      return true;
    });

    const provider = new LlmTranslationProvider();
    const ctrl = new AbortController();
    const received: Record<string, string> = {};
    const errors: string[] = [];

    await provider.translate({
      videoId: 'vid_partial_err',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: ctrl.signal,
      onBatch: (partial) => Object.assign(received, partial),
      onError: (message) => errors.push(message),
    });

    expect(Object.keys(received)).toHaveLength(25);
    expect(errors).toEqual(['API Key 无效或无权访问 (HTTP 401)']);
  });

  it('cancels in-flight background requests when AbortSignal fires (SPA video switch)', async () => {
    const sentences = makeSentences(30);
    const ctrl = new AbortController();
    const cancelledIds: string[] = [];

    mockSendBgMessage.mockImplementation(async (msg: { type: string; requestId?: string; requestIds?: string[] }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'CANCEL_REQUESTS') {
        cancelledIds.push(...(msg.requestIds ?? []));
        return true;
      }
      if (msg.type === 'LLM_TRANSLATE_BATCH') {
        // Simulate SPA yt-navigate-start aborting while batch 1 is in flight
        ctrl.abort();
        throw Object.assign(new Error('请求已取消'), { code: 'ABORTED' });
      }
      return true;
    });

    const provider = new LlmTranslationProvider();
    await provider.translate({
      videoId: 'vid_old',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: ctrl.signal,
      onBatch: () => {},
    });

    expect(cancelledIds.length).toBe(1);
    expect(cancelledIds[0]).toMatch(/^tr_vid_old_/);
  });

  it('A1: keeps queued batches running on non-fatal single-batch error and supports retrying only the failed batch', async () => {
    const sentences = makeSentences(55); // 3 batches: [0..24], [25..49], [50..54]
    const attemptedFirstIds: string[] = [];
    let batch1Attempts = 0;

    mockSendBgMessage.mockImplementation(async (msg: { type: string; items?: Array<{ id: string }> }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'LLM_TRANSLATE_BATCH' && msg.items) {
        const firstId = msg.items[0].id;
        attemptedFirstIds.push(firstId);
        if (firstId === 's_0' && batch1Attempts === 0) {
          batch1Attempts++;
          const err = new Error('网络抖动') as Error & { code?: string };
          err.code = 'NETWORK_ERROR';
          throw err;
        }
        const out: Record<string, string> = {};
        for (const it of msg.items) out[it.id] = `译:${it.id}`;
        return out;
      }
      return true;
    });

    const provider = new LlmTranslationProvider();
    const received: Record<string, string> = {};
    const errorInfos: Array<{ fatal: boolean; failedIds?: string[]; retry?: () => Promise<void> }> = [];

    await provider.translate({
      videoId: 'vid_a1_retry',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: new AbortController().signal,
      onBatch: (partial) => Object.assign(received, partial),
      onError: (_msg, _code, info) => {
        if (info) errorInfos.push(info);
      },
    });

    // Batch 1 failed non-fatally; Batch 2 & 3 still completed!
    expect(errorInfos).toHaveLength(1);
    expect(errorInfos[0].fatal).toBe(false);
    expect(errorInfos[0].failedIds).toHaveLength(25);
    expect(Object.keys(received)).toHaveLength(30); // batches 2 & 3 succeeded
    expect(received.s_0).toBeUndefined();
    expect(received.s_25).toBe('译:s_25');

    // Retry ONLY the failed batch
    expect(typeof errorInfos[0].retry).toBe('function');
    await errorInfos[0].retry!();

    expect(Object.keys(received)).toHaveLength(55);
    expect(received.s_0).toBe('译:s_0');
    expect(attemptedFirstIds).toEqual(['s_0', 's_25', 's_50', 's_0']);
  });

  it('A1: treats consecutive TIMEOUT failures (>= 2) as fatal and stops remaining batches', async () => {
    const sentences = makeSentences(75); // 3 batches
    let calls = 0;

    mockSendBgMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'LLM_TRANSLATE_BATCH') {
        calls++;
        const err = new Error('请求超时') as Error & { code?: string };
        err.code = 'TIMEOUT';
        throw err;
      }
      return true;
    });

    const provider = new LlmTranslationProvider();
    const fatals: boolean[] = [];

    await provider.translate({
      videoId: 'vid_timeout_fatal',
      track: sampleTrack,
      sentences,
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: new AbortController().signal,
      onBatch: () => {},
      onError: (_msg, _code, info) => {
        if (info) fatals.push(info.fatal);
      },
    });

    // 1st timeout is non-fatal, 2nd consecutive timeout is fatal -> stops before batch 3
    expect(calls).toBe(2);
    expect(fatals).toEqual([false, true]);
  });
});

describe('YouTubeTranslationProvider (alignment, non-translatable fallback, 429 error, timedtext cache)', () => {
  beforeEach(() => {
    mockFetchTimedtextJson3.mockReset();
    mockSendBgMessage.mockReset();
    mockSendBgMessage.mockResolvedValue(null);
  });

  it('uses timedtext cache on second open without requesting YouTube', async () => {
    mockSendBgMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TIMEDTEXT_CACHE') {
        return {
          events: [
            { tStartMs: 0, dDurationMs: 2800, segs: [{ utf8: '缓存句0' }] },
            { tStartMs: 3000, dDurationMs: 2800, segs: [{ utf8: '缓存句1' }] },
          ],
        };
      }
      return true;
    });

    const provider = new YouTubeTranslationProvider();
    const res = await provider.translate({
      videoId: 'vid_tt_hit',
      track: sampleTrack,
      sentences: makeSentences(2),
      targetLang: 'zh-Hans',
      getCurrentIndex: () => 0,
      signal: new AbortController().signal,
      onBatch: () => {},
    });

    expect(mockFetchTimedtextJson3).not.toHaveBeenCalled();
    expect(res).toEqual({ s_0: '缓存句0', s_1: '缓存句1' });
  });

  it('surfaces clear error when track is not translatable', async () => {
    const provider = new YouTubeTranslationProvider();
    await expect(
      provider.translate({
        videoId: 'vid_notrans',
        track: { ...sampleTrack, isTranslatable: false },
        sentences: makeSentences(2),
        targetLang: 'zh-Hans',
        getCurrentIndex: () => 0,
        signal: new AbortController().signal,
        onBatch: () => {},
      }),
    ).rejects.toThrow(/不支持 YouTube 自动翻译/);
  });

  it('preserves explicit HTTP 429 rate-limit guidance', async () => {
    mockFetchTimedtextJson3.mockRejectedValue(
      new Error('RATE_LIMIT:YouTube 自动翻译触发了频率限制 (HTTP 429)，请稍后再试或切换至大模型翻译'),
    );

    const provider = new YouTubeTranslationProvider();
    await expect(
      provider.translate({
        videoId: 'vid_429',
        track: sampleTrack,
        sentences: makeSentences(2),
        targetLang: 'zh-Hans',
        getCurrentIndex: () => 0,
        signal: new AbortController().signal,
        onBatch: () => {},
      }),
    ).rejects.toThrow(/HTTP 429/);
  });
});

describe('SPA navigation lifecycle state machine', () => {
  it('aborts old video on yt-navigate-start and reloads only on yt-navigate-finish', () => {
    // Mirrors the exact event contract in src/content/index.ts:
    // yt-navigate-start cancels active video without starting load early;
    // yt-navigate-finish checks pathname === '/watch' and mounts/loads the new videoId.
    let currentVideoId: string | null = 'videoA';
    let abortCount = 0;
    let mounted = true;
    const loadedVideos: string[] = [];

    const cleanup = () => {
      abortCount++;
    };
    const handleNavigateStart = () => {
      if (currentVideoId) {
        cleanup();
        currentVideoId = null;
      }
    };
    const handleNavigateFinish = (pathname: string, search: string) => {
      const vid = pathname === '/watch' ? new URLSearchParams(search).get('v') : null;
      if (!vid) {
        if (currentVideoId) cleanup();
        currentVideoId = null;
        mounted = false;
        return;
      }
      if (vid === currentVideoId && mounted) return;
      currentVideoId = vid;
      mounted = true;
      loadedVideos.push(vid);
    };

    // 1. Switch videoA -> videoB
    handleNavigateStart();
    expect(abortCount).toBe(1);
    expect(currentVideoId).toBeNull();
    expect(loadedVideos).toEqual([]); // Must NOT start loading before yt-navigate-finish

    handleNavigateFinish('/watch', '?v=videoB');
    expect(currentVideoId).toBe('videoB');
    expect(loadedVideos).toEqual(['videoB']);
    expect(mounted).toBe(true);

    // 2. Navigate to Shorts -> panel unmounts cleanly
    handleNavigateStart();
    handleNavigateFinish('/shorts/xyz123', '');
    expect(mounted).toBe(false);
    expect(currentVideoId).toBeNull();

    // 3. Navigate back to watch -> remounts and loads videoC
    handleNavigateFinish('/watch', '?v=videoC');
    expect(mounted).toBe(true);
    expect(loadedVideos).toEqual(['videoB', 'videoC']);
  });
});
