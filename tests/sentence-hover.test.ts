import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SYNC_SETTINGS,
  SENTENCE_HOVER_DELAY_MS,
  SYNC_STORAGE_KEY,
} from '../src/shared/constants';
import { formatShortOfflineGloss } from '../src/shared/gloss';
import { buildTranslationCacheKey } from '../src/shared/hash';
import { generateLemmaCandidates } from '../src/shared/lemmatizer';
import { getSyncSettings } from '../src/shared/storage';
import type { CaptionTrack, Sentence } from '../src/shared/types';
import { shouldSeekOnRowClick } from '../src/content/panel';
import {
  computeSentenceTooltipPosition,
  SentenceHoverController,
} from '../src/content/sentence-hover-controller';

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

import type { ChromeTranslatorManager } from '../src/content/chrome-translator';
import { translateSingleSentence } from '../src/content/providers';

const sampleTrack: CaptionTrack = {
  baseUrl: 'https://www.youtube.com/api/timedtext?v=vid_hover&lang=en',
  vssId: '.en',
  languageCode: 'en',
  name: 'English',
  isTranslatable: true,
};

const sampleAsrTrack: CaptionTrack = {
  baseUrl: 'https://www.youtube.com/api/timedtext?v=vid_asr&lang=en&kind=asr',
  vssId: 'a.en',
  languageCode: 'en',
  name: 'English (auto-generated)',
  kind: 'asr',
  isTranslatable: true,
};

const sampleSentences: Sentence[] = [
  { id: 's_0', index: 0, start: 0, end: 2.5, text: 'First sentence here.', cueStartsMs: [0] },
  { id: 's_1', index: 1, start: 2.6, end: 5.2, text: 'Second sentence to hover.', cueStartsMs: [2600] },
  { id: 's_2', index: 2, start: 5.3, end: 8.0, text: 'Third sentence follows.', cueStartsMs: [5300] },
];

describe('SentenceHoverController (timing, original-only guard, lookup mutual exclusion)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(initial?: {
    activeMode?: boolean;
    lookupOpen?: boolean;
    hoverLookupEnabled?: boolean;
    delayMs?: number;
  }) {
    let activeMode = initial?.activeMode ?? true;
    let lookupOpen = initial?.lookupOpen ?? false;
    let hoverLookupEnabled = initial?.hoverLookupEnabled ?? false;
    const onTriggerSentence = vi.fn();
    const onActiveWordChange = vi.fn();
    const onCancelAndHide = vi.fn();

    const ctrl = new SentenceHoverController<{ text: string }>({
      hoverDelayMs: initial?.delayMs ?? SENTENCE_HOVER_DELAY_MS,
      isActiveMode: () => activeMode,
      isLookupPopoverOpen: () => lookupOpen,
      isHoverLookupEnabled: () => hoverLookupEnabled,
      onTriggerSentence,
      onActiveWordChange,
      onCancelAndHide,
    });

    return {
      ctrl,
      onTriggerSentence,
      onActiveWordChange,
      onCancelAndHide,
      setActiveMode: (v: boolean) => {
        activeMode = v;
      },
      setLookupOpen: (v: boolean) => {
        lookupOpen = v;
      },
      setHoverLookupEnabled: (v: boolean) => {
        hoverLookupEnabled = v;
      },
    };
  }

  it('triggers only after hover delay (~400ms), never flashes on quick sweeps, and hides immediately on leave', () => {
    const { ctrl, onTriggerSentence, onCancelAndHide } = setup();

    // Quick sweep across s_0 -> s_1 -> s_2 (< 400ms each) never triggers
    ctrl.onRowEnter({ sentenceId: 's_0', meta: { text: 'row 0' } });
    vi.advanceTimersByTime(150);
    ctrl.onRowLeave('s_0');
    ctrl.onRowEnter({ sentenceId: 's_1', meta: { text: 'row 1' } });
    vi.advanceTimersByTime(200);
    ctrl.onRowLeave('s_1');
    ctrl.onRowEnter({ sentenceId: 's_2', meta: { text: 'row 2' } });
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS - 1);
    expect(onTriggerSentence).not.toHaveBeenCalled();

    // Resting full delay on s_2 (whitespace, no word) fires once with word=null
    vi.advanceTimersByTime(1);
    expect(onTriggerSentence).toHaveBeenCalledTimes(1);
    expect(onTriggerSentence).toHaveBeenCalledWith(
      { sentenceId: 's_2', meta: { text: 'row 2' } },
      null,
    );
    expect(ctrl.getActiveSentenceId()).toBe('s_2');

    // Leaving s_2 hides immediately (0ms delay)
    ctrl.onRowLeave('s_2');
    expect(onCancelAndHide).toHaveBeenCalledTimes(1);
    expect(ctrl.getActiveSentenceId()).toBeNull();
  });

  it('only activates in original-only mode and hides/cancels when switching to bilingual or changing context', () => {
    const { ctrl, onTriggerSentence, onCancelAndHide, setActiveMode } = setup({
      activeMode: false, // bilingual mode
    });

    ctrl.onRowEnter({ sentenceId: 's_0', meta: { text: 'row 0' } });
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS + 200);
    expect(onTriggerSentence).not.toHaveBeenCalled();

    // Switch to original-only mode -> hover triggers
    setActiveMode(true);
    ctrl.onRowEnter({ sentenceId: 's_1', meta: { text: 'row 1' } });
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS);
    expect(onTriggerSentence).toHaveBeenCalledTimes(1);

    // Switch back to bilingual / switch video / disable extension -> immediately cancels & hides
    setActiveMode(false);
    ctrl.onModeOrContextReset();
    expect(onCancelAndHide).toHaveBeenCalledTimes(1);
    expect(ctrl.getActiveSentenceId()).toBeNull();
  });

  it('stays mutually exclusive with word-lookup popover (never shows both simultaneously)', () => {
    const { ctrl, onTriggerSentence, onCancelAndHide, setLookupOpen } = setup();

    // Case 1: Lookup popover already open -> hovering row does nothing
    setLookupOpen(true);
    ctrl.onRowEnter({ sentenceId: 's_0', meta: { text: 'row 0' } });
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS + 200);
    expect(onTriggerSentence).not.toHaveBeenCalled();

    // Case 2: Hovering a word opens lookup at 350ms before sentence hover's 400ms -> suppresses sentence tooltip
    setLookupOpen(false);
    ctrl.onRowEnter({ sentenceId: 's_1', meta: { text: 'row 1' } });
    vi.advanceTimersByTime(350);
    setLookupOpen(true);
    ctrl.onLookupPopoverOpened();
    vi.advanceTimersByTime(200);
    expect(onTriggerSentence).not.toHaveBeenCalled();

    // Case 3: Sentence tooltip already visible -> word lookup opens -> hides sentence tooltip immediately
    setLookupOpen(false);
    ctrl.onRowEnter({ sentenceId: 's_2', meta: { text: 'row 2' } });
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS);
    expect(onTriggerSentence).toHaveBeenCalledTimes(1);
    expect(ctrl.getActiveSentenceId()).toBe('s_2');

    setLookupOpen(true);
    ctrl.onLookupPopoverOpened();
    expect(onCancelAndHide).toHaveBeenCalledTimes(1);
    expect(ctrl.getActiveSentenceId()).toBeNull();
  });

  it('positions LR-style card to the left of sidebar with vertical clamping, and falls back when fullscreen or sidebar not on right', () => {
    const panelRect = { left: 1000, right: 1380, top: 80, bottom: 680, width: 380, height: 600 };
    const viewport = { width: 1440, height: 900 };

    // 1. Normal right-side sidebar: sits to the LEFT of sidebar with 12px gap, top-aligned with hovered row
    const midRow = { left: 1008, right: 1372, top: 240, bottom: 284, width: 364, height: 44 };
    const leftPos = computeSentenceTooltipPosition({
      rowRect: midRow,
      panelRect,
      tooltipSize: { width: 380, height: 64 },
      viewport,
    });
    expect(leftPos.placement).toBe('left');
    expect(leftPos.left + 380).toBe(panelRect.left - 12);
    expect(leftPos.top).toBe(midRow.top);

    // 2. Near bottom viewport edge: shifts UP to stay within viewport, still on the left (never below row)
    const bottomEdgeRow = { left: 1008, right: 1372, top: 850, bottom: 894, width: 364, height: 44 };
    const clampedBottom = computeSentenceTooltipPosition({
      rowRect: bottomEdgeRow,
      panelRect,
      tooltipSize: { width: 380, height: 110 },
      viewport,
    });
    expect(clampedBottom.placement).toBe('left');
    expect(clampedBottom.top).toBe(900 - 110 - 8);
    expect(clampedBottom.left + 380).toBe(panelRect.left - 12);

    // 3. Above top viewport edge: shifts DOWN to margin (8px)
    const topEdgeRow = { left: 1008, right: 1372, top: -12, bottom: 32, width: 364, height: 44 };
    const clampedTop = computeSentenceTooltipPosition({
      rowRect: topEdgeRow,
      panelRect,
      tooltipSize: { width: 380, height: 80 },
      viewport,
    });
    expect(clampedTop.placement).toBe('left');
    expect(clampedTop.top).toBe(8);

    // 4. Fullscreen or narrow layout where sidebar is NOT to the right of the video -> fallback below/above
    const fsPos = computeSentenceTooltipPosition({
      rowRect: midRow,
      panelRect,
      tooltipSize: { width: 320, height: 52 },
      viewport,
      isFullscreen: true,
    });
    expect(fsPos.placement).toBe('below');
    expect(fsPos.top).toBeGreaterThanOrEqual(midRow.bottom);

    const belowVideoPanel = { left: 24, right: 404, top: 80, bottom: 680, width: 380, height: 600 };
    const belowVideoBottomRow = { left: 32, right: 396, top: 626, bottom: 670, width: 364, height: 44 };
    const fallbackAbove = computeSentenceTooltipPosition({
      rowRect: belowVideoBottomRow,
      panelRect: belowVideoPanel,
      tooltipSize: { width: 320, height: 52 },
      viewport,
    });
    expect(fallbackAbove.placement).toBe('above');
    expect(fallbackAbove.top + 52).toBeLessThanOrEqual(belowVideoBottomRow.top);
  });

  it('triggers sentence-only on whitespace, word+sentence on word, and updates only word gloss when moving across words in the same row', () => {
    const { ctrl, onTriggerSentence, onActiveWordChange } = setup({ hoverLookupEnabled: false });

    // Hovering a word inside row s_0 for 400ms passes both row and word
    ctrl.onRowEnter({ sentenceId: 's_0', meta: { text: 'row 0' } });
    ctrl.onWordEnter('s_0', { key: 's_0:3', term: 'pounds' });
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS);
    expect(onTriggerSentence).toHaveBeenCalledTimes(1);
    expect(onTriggerSentence).toHaveBeenLastCalledWith(
      { sentenceId: 's_0', meta: { text: 'row 0' } },
      { key: 's_0:3', term: 'pounds' },
    );

    // Moving to another word in the SAME row updates only the top word gloss without re-requesting sentence translation
    ctrl.onWordLeave('s_0', 's_0:3');
    expect(onActiveWordChange).toHaveBeenLastCalledWith(
      { sentenceId: 's_0', meta: { text: 'row 0' } },
      null,
    );
    ctrl.onWordEnter('s_0', { key: 's_0:8', term: 'maths' });
    expect(onActiveWordChange).toHaveBeenLastCalledWith(
      { sentenceId: 's_0', meta: { text: 'row 0' } },
      { key: 's_0:8', term: 'maths' },
    );
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS + 200);
    // Sentence translation was NOT re-triggered!
    expect(onTriggerSentence).toHaveBeenCalledTimes(1);
  });

  it('formats short offline ECDICT glosses (first POS line, max 3 senses, strips POS/domain tags) and supports lemmatization', () => {
    // Matches real ECDICT entry for "pounds"
    expect(formatShortOfflineGloss('n. 磅, 英镑；重击（pound复数形式）')).toBe('磅, 英镑, 重击');

    // Only first POS line, max 3 senses, strips POS prefix
    expect(
      formatShortOfflineGloss(
        'vt. 得到, 获得, 变成, 使得, 收获\nvi. 到达, 成为\n[计] 取得指令, 获取文件',
      ),
    ).toBe('得到, 获得, 变成');

    // Strips [计] / [医] domain tags
    expect(formatShortOfflineGloss('[计] 算法, 运算法则, 规则, 流程\n[医] 演算法')).toBe(
      '算法, 运算法则, 规则',
    );
    expect(formatShortOfflineGloss('n. 银行, 堤, 岸\n[医] 库')).toBe('银行, 堤, 岸');

    // Missing / empty returns null so top section is omitted
    expect(formatShortOfflineGloss('')).toBeNull();
    expect(formatShortOfflineGloss(undefined)).toBeNull();

    // Real bundled ecdict-common.json + generateLemmaCandidates: "pounds" and "gotten" -> "get"
    const dictPath = path.resolve(process.cwd(), 'public/assets/ecdict-common.json');
    const bundle = JSON.parse(fs.readFileSync(dictPath, 'utf8')) as {
      entries: Record<string, [string, string]>;
      lemmas: Record<string, string>;
    };
    expect(formatShortOfflineGloss(bundle.entries.pounds?.[1])).toBe('磅, 英镑, 重击');

    expect(bundle.entries.gotten).toBeUndefined();
    const candidates = generateLemmaCandidates('gotten');
    expect(candidates).toContain('get');
    const resolvedEntry = candidates.map((c) => bundle.entries[c]).find(Boolean);
    expect(formatShortOfflineGloss(resolvedEntry?.[1])).toBe('得到, 获得, 变成');
  });

  it('triggers sentence translation on words by default (hoverLookup=false) and suppresses on words only when hoverLookup=true', () => {
    // 1. Default LR-style mode (hoverLookup=false): hovering a word inside a row still triggers sentence translation at 400ms
    const def = setup({ hoverLookupEnabled: false });
    def.ctrl.onRowEnter({ sentenceId: 's_0', meta: { text: 'row 0' } });
    def.ctrl.onWordEnter('s_0');
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS);
    expect(def.onTriggerSentence).toHaveBeenCalledTimes(1);
    expect(def.ctrl.getActiveSentenceId()).toBe('s_0');

    // Left-clicking that word opens lookup popover and immediately closes the sentence tooltip
    def.setLookupOpen(true);
    def.ctrl.onLookupPopoverOpened();
    expect(def.onCancelAndHide).toHaveBeenCalledTimes(1);
    expect(def.ctrl.getActiveSentenceId()).toBeNull();

    // 2. Opt-in hoverLookup=true: hovering a word suppresses sentence translation; moving off the word to row space triggers it
    const optIn = setup({ hoverLookupEnabled: true });
    optIn.ctrl.onRowEnter({ sentenceId: 's_1', meta: { text: 'row 1' } });
    optIn.ctrl.onWordEnter('s_1');
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS + 200);
    expect(optIn.onTriggerSentence).not.toHaveBeenCalled();

    // Move pointer from word to non-word area of the same row -> starts 400ms timer and triggers
    optIn.ctrl.onWordLeave('s_1');
    vi.advanceTimersByTime(SENTENCE_HOVER_DELAY_MS - 1);
    expect(optIn.onTriggerSentence).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(optIn.onTriggerSentence).toHaveBeenCalledTimes(1);
    expect(optIn.ctrl.getActiveSentenceId()).toBe('s_1');

    // Moving back onto a word while hoverLookup=true hides the sentence tooltip immediately
    optIn.ctrl.onWordEnter('s_1');
    expect(optIn.onCancelAndHide).toHaveBeenCalledTimes(1);
    expect(optIn.ctrl.getActiveSentenceId()).toBeNull();
  });

  it('seeks only on timestamp or non-word row space, never on clicking a word', () => {
    const wordSpan = {
      classList: { contains: (c: string) => c === 'word' },
      closest: (sel: string) => (sel === '.word' ? {} : null),
    } as unknown as EventTarget;
    const nestedInWord = {
      classList: { contains: () => false },
      closest: (sel: string) => (sel === '.word' ? {} : null),
    } as unknown as EventTarget;
    const timestampEl = {
      classList: { contains: (c: string) => c === 'ts' },
      closest: () => null,
    } as unknown as EventTarget;
    const rowSpaceEl = {
      classList: { contains: (c: string) => c === 'row' },
      closest: () => null,
    } as unknown as EventTarget;

    expect(shouldSeekOnRowClick(wordSpan)).toBe(false);
    expect(shouldSeekOnRowClick(nestedInWord)).toBe(false);
    expect(shouldSeekOnRowClick(timestampEl)).toBe(true);
    expect(shouldSeekOnRowClick(rowSpaceEl)).toBe(true);
  });

  it('defaults hoverLookup to false for new users while preserving hoverLookup=true for existing users', async () => {
    expect(DEFAULT_SYNC_SETTINGS.hoverLookup).toBe(false);

    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    try {
      // New user (no saved hoverLookup) -> defaults to false
      (globalThis as unknown as { chrome: unknown }).chrome = {
        runtime: { id: 'test-ext' },
        storage: {
          sync: {
            get: vi.fn(async () => ({})),
          },
        },
      };
      const fresh = await getSyncSettings();
      expect(fresh.hoverLookup).toBe(false);

      // Existing user who already saved hoverLookup=true -> preserved untouched
      (globalThis as unknown as { chrome: unknown }).chrome = {
        runtime: { id: 'test-ext' },
        storage: {
          sync: {
            get: vi.fn(async (key: string) => ({
              [key]: { hoverLookup: true },
            })),
          },
        },
      };
      const existing = await getSyncSettings();
      expect(existing.hoverLookup).toBe(true);
      expect(SYNC_STORAGE_KEY).toBe('ytSubSyncSettings');
    } finally {
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});

describe('translateSingleSentence (cache hit, single-sentence request, cache write, cancellation)', () => {
  beforeEach(() => {
    mockSendBgMessage.mockReset();
    mockFetchTimedtextJson3.mockReset();
  });

  it('returns cached LLM translation directly without calling onCacheMiss or LLM_TRANSLATE_BATCH', async () => {
    const expectedCacheKey = buildTranslationCacheKey('vid_hover', 'en_manual_.en', 'zh-Hans', 'gpt-4o-mini');
    const onCacheMiss = vi.fn();

    mockSendBgMessage.mockImplementation(async (msg: { type: string; cacheKey?: string }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') {
        expect(msg.cacheKey).toBe(expectedCacheKey);
        return { s_1: '来自缓存的第二句。' };
      }
      throw new Error(`Unexpected call: ${msg.type}`);
    });

    const res = await translateSingleSentence({
      source: 'llm',
      videoId: 'vid_hover',
      track: sampleTrack,
      sentence: sampleSentences[1],
      allSentences: sampleSentences,
      targetLang: 'zh-Hans',
      signal: new AbortController().signal,
      onCacheMiss,
    });

    expect(res).toEqual({ translation: '来自缓存的第二句。', fromCache: true });
    expect(onCacheMiss).not.toHaveBeenCalled();
    expect(mockSendBgMessage).toHaveBeenCalledTimes(1);
  });

  it('requests ONLY the hovered single sentence on LLM cache miss and writes to the shared cache key', async () => {
    const expectedCacheKey = buildTranslationCacheKey('vid_hover', 'en_manual_.en', 'zh-Hans', 'gpt-4o-mini');
    const onCacheMiss = vi.fn();
    let batchPayload: { items?: Array<{ id: string; text: string }>; cacheKey?: string; contextBefore?: string[]; contextAfter?: string[] } | null = null;

    mockSendBgMessage.mockImplementation(async (msg: { type: string; items?: Array<{ id: string; text: string }>; cacheKey?: string; contextBefore?: string[]; contextAfter?: string[] }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'LLM_TRANSLATE_BATCH') {
        batchPayload = msg;
        return { s_1: '悬停单句翻译结果。' };
      }
      return true;
    });

    const res = await translateSingleSentence({
      source: 'llm',
      videoId: 'vid_hover',
      track: sampleTrack,
      sentence: sampleSentences[1],
      allSentences: sampleSentences,
      targetLang: 'zh-Hans',
      signal: new AbortController().signal,
      onCacheMiss,
    });

    expect(onCacheMiss).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ translation: '悬停单句翻译结果。', fromCache: false });
    expect(batchPayload).not.toBeNull();
    expect(batchPayload!.cacheKey).toBe(expectedCacheKey);
    expect(batchPayload!.items).toEqual([{ id: 's_1', text: 'Second sentence to hover.' }]);
    expect(batchPayload!.contextBefore).toEqual(['First sentence here.']);
    expect(batchPayload!.contextAfter).toEqual(['Third sentence follows.']);
  });

  it('translates ONLY the hovered single sentence with Chrome Translator on ASR track and persists to shared cache', async () => {
    const expectedCacheKey = buildTranslationCacheKey('vid_asr', 'en_asr_a.en', 'zh-Hans', 'chrome');
    const onCacheMiss = vi.fn();
    let savedCache: { cacheKey?: string; translations?: Record<string, string> } | null = null;

    mockSendBgMessage.mockImplementation(async (msg: { type: string; cacheKey?: string; translations?: Record<string, string> }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'SET_TRANSLATION_CACHE') {
        savedCache = { cacheKey: msg.cacheKey, translations: msg.translations };
        return true;
      }
      return true;
    });

    const fakeChromeManager = {
      ensureReady: vi.fn(async () => {}),
      translate: vi.fn(async (text: string) => `Chrome:${text}`),
    } as unknown as ChromeTranslatorManager;

    const res = await translateSingleSentence({
      source: 'chrome',
      videoId: 'vid_asr',
      track: sampleAsrTrack,
      sentence: sampleSentences[1],
      allSentences: sampleSentences,
      targetLang: 'zh-Hans',
      signal: new AbortController().signal,
      chromeManager: fakeChromeManager,
      onCacheMiss,
    });

    expect(onCacheMiss).toHaveBeenCalledTimes(1);
    expect(fakeChromeManager.translate).toHaveBeenCalledTimes(1);
    expect(fakeChromeManager.translate).toHaveBeenCalledWith(
      'Second sentence to hover.',
      expect.any(AbortSignal),
    );
    expect(res).toEqual({ translation: 'Chrome:Second sentence to hover.', fromCache: false });
    expect(savedCache).toEqual({
      cacheKey: expectedCacheKey,
      translations: { s_1: 'Chrome:Second sentence to hover.' },
    });
  });

  it('sends CANCEL_REQUESTS when single-sentence LLM request is aborted mid-flight', async () => {
    const ctrl = new AbortController();
    const cancelledIds: string[] = [];

    mockSendBgMessage.mockImplementation(async (msg: { type: string; requestIds?: string[] }) => {
      if (msg.type === 'GET_TRANSLATION_CACHE') return {};
      if (msg.type === 'CANCEL_REQUESTS') {
        cancelledIds.push(...(msg.requestIds ?? []));
        return true;
      }
      if (msg.type === 'LLM_TRANSLATE_BATCH') {
        ctrl.abort();
        throw Object.assign(new Error('请求已取消'), { code: 'ABORTED' });
      }
      return true;
    });

    await expect(
      translateSingleSentence({
        source: 'llm',
        videoId: 'vid_abort',
        track: sampleTrack,
        sentence: sampleSentences[1],
        allSentences: sampleSentences,
        targetLang: 'zh-Hans',
        signal: ctrl.signal,
      }),
    ).rejects.toThrow();

    expect(cancelledIds).toHaveLength(1);
    expect(cancelledIds[0]).toMatch(/^tr_hover_vid_abort_s_1_/);
  });

  it('reuses cached YouTube timedtext track without network fetch and aligns the hovered sentence', async () => {
    const onCacheMiss = vi.fn();

    mockSendBgMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TIMEDTEXT_CACHE') {
        return {
          events: [
            { tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: '第一句。' }] },
            { tStartMs: 2600, dDurationMs: 2600, segs: [{ utf8: '第二句悬停。' }] },
            { tStartMs: 5300, dDurationMs: 2700, segs: [{ utf8: '第三句。' }] },
          ],
        };
      }
      return true;
    });

    const res = await translateSingleSentence({
      source: 'youtube',
      videoId: 'vid_hover',
      track: sampleTrack,
      sentence: sampleSentences[1],
      allSentences: sampleSentences,
      targetLang: 'zh-Hans',
      signal: new AbortController().signal,
      onCacheMiss,
    });

    expect(onCacheMiss).not.toHaveBeenCalled();
    expect(mockFetchTimedtextJson3).not.toHaveBeenCalled();
    expect(res.fromCache).toBe(true);
    expect(res.translation).toBe('第二句悬停。');
  });
});
