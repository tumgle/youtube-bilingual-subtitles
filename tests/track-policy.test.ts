import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SYNC_SETTINGS, SYNC_STORAGE_KEY } from '../src/shared/constants';
import { buildTranslationCacheKey } from '../src/shared/hash';
import { segmentSubtitles } from '../src/shared/segmenter';
import { getSyncSettings, saveSyncSettings } from '../src/shared/storage';
import {
  ASR_YT_DISABLED_TITLE,
  loadTrackWithEffectiveSource,
  pickDefaultTrack,
  resolveEffectiveTranslationSource,
  syncSourceSelectControls,
  toEffectiveSourceOverride,
  type EffectiveSourceOverrideState,
} from '../src/shared/track-policy';
import type { CaptionTrack, Json3Response } from '../src/shared/types';

function makeTrack(partial: Partial<CaptionTrack> & Pick<CaptionTrack, 'languageCode' | 'name'>): CaptionTrack {
  const isAsr = partial.kind === 'asr';
  return {
    baseUrl: `https://www.youtube.com/api/timedtext?v=test&lang=${partial.languageCode}`,
    vssId: partial.vssId ?? `${isAsr ? 'a.' : '.'}${partial.languageCode}`,
    isTranslatable: partial.isTranslatable ?? true,
    ...partial,
  };
}

describe('resolveEffectiveTranslationSource (ASR Chrome-first policy & fallback)', () => {
  it('uses Chrome Translator for ASR tracks regardless of user translationSource when supported', () => {
    for (const userSource of ['youtube', 'llm', 'chrome'] as const) {
      const res = resolveEffectiveTranslationSource({
        trackKind: 'asr',
        userSource,
        chromeSupported: true,
        llmConfigured: true,
      });
      expect(res.effectiveSource).toBe('chrome');
      expect(res.isAsrOverride).toBe(true);
      expect(res.fellBackToLlm).toBe(false);
    }
  });

  it('falls back to configured LLM for ASR tracks when Chrome Translator is unavailable (never YouTube)', () => {
    const res = resolveEffectiveTranslationSource({
      trackKind: 'asr',
      userSource: 'youtube',
      chromeSupported: false,
      llmConfigured: true,
    });
    expect(res.effectiveSource).toBe('llm');
    expect(res.isAsrOverride).toBe(true);
    expect(res.fellBackToLlm).toBe(true);
    expect(res.notice).toContain('大模型');
  });

  it('falls back to original-only (null) with notice when neither Chrome Translator nor LLM is available for ASR', () => {
    const res = resolveEffectiveTranslationSource({
      trackKind: 'asr',
      userSource: 'youtube',
      chromeSupported: false,
      llmConfigured: false,
    });
    expect(res.effectiveSource).toBeNull();
    expect(res.isAsrOverride).toBe(true);
    expect(res.fellBackToLlm).toBe(false);
    expect(res.notice).toContain('仅显示原文');
  });

  it('strictly follows user translationSource for manual tracks without overriding', () => {
    for (const userSource of ['youtube', 'llm', 'chrome'] as const) {
      const res = resolveEffectiveTranslationSource({
        trackKind: undefined,
        userSource,
        chromeSupported: true,
        llmConfigured: true,
      });
      expect(res.effectiveSource).toBe(userSource);
      expect(res.isAsrOverride).toBe(false);
      expect(res.fellBackToLlm).toBe(false);
      expect(res.notice).toBeUndefined();
    }
  });
});

describe('pickDefaultTrack (prefer English / learning language over UI-locale targetLang)', () => {
  it('picks English manual track on TED-like multi-track video even when Chinese Chrome defaultTrackIndex points to zh-CN', () => {
    const tracks: CaptionTrack[] = [
      makeTrack({ languageCode: 'ar', name: 'Arabic' }),
      makeTrack({ languageCode: 'zh-CN', name: '中文（中国）' }),
      makeTrack({ languageCode: 'zh-TW', name: '中文（台湾）' }),
      makeTrack({ languageCode: 'en', name: 'English' }),
      makeTrack({ languageCode: 'fr', name: 'French' }),
    ];
    // Chinese-UI Chrome sets defaultTrackIndex = 1 (zh-CN)
    const picked = pickDefaultTrack(tracks, 1, 'zh-Hans');
    expect(picked.languageCode).toBe('en');
  });

  it('respects YouTube defaultTrackIndex when it is already an English manual variant', () => {
    const tracks: CaptionTrack[] = [
      makeTrack({ languageCode: 'en', name: 'English' }),
      makeTrack({ languageCode: 'en-GB', name: 'English (United Kingdom)' }),
      makeTrack({ languageCode: 'zh-CN', name: '中文（中国）' }),
    ];
    const picked = pickDefaultTrack(tracks, 1, 'zh-Hans');
    expect(picked.languageCode).toBe('en-GB');
  });

  it('prefers ASR English over a manual track that matches targetLang (zh-CN)', () => {
    const tracks: CaptionTrack[] = [
      makeTrack({ languageCode: 'zh-CN', name: '中文（中国）' }),
      makeTrack({ languageCode: 'en', name: 'English (auto-generated)', kind: 'asr' }),
    ];
    const picked = pickDefaultTrack(tracks, 0, 'zh-Hans');
    expect(picked.languageCode).toBe('en');
    expect(picked.kind).toBe('asr');
  });

  it('picks non-target manual language for non-English videos even when defaultTrackIndex points to zh-CN', () => {
    const tracks: CaptionTrack[] = [
      makeTrack({ languageCode: 'zh-CN', name: '中文（中国）' }),
      makeTrack({ languageCode: 'ja', name: '日本語' }),
    ];
    const picked = pickDefaultTrack(tracks, 0, 'zh-Hans');
    expect(picked.languageCode).toBe('ja');
  });

  it('avoids picking English when targetLang itself is English', () => {
    const tracks: CaptionTrack[] = [
      makeTrack({ languageCode: 'en', name: 'English' }),
      makeTrack({ languageCode: 'zh-CN', name: '中文（中国）' }),
    ];
    const picked = pickDefaultTrack(tracks, 0, 'en');
    expect(picked.languageCode).toBe('zh-CN');
  });
});

describe('manual vs ASR switching on the same video', () => {
  it('keeps segmentation mode, effective source, and translation cache keys strictly isolated', () => {
    const manualTrack = makeTrack({ languageCode: 'en', name: 'English', vssId: '.en' });
    const asrTrack = makeTrack({
      languageCode: 'en',
      name: 'English (auto-generated)',
      kind: 'asr',
      vssId: 'a.en',
    });

    const manualRes = resolveEffectiveTranslationSource({
      trackKind: manualTrack.kind,
      userSource: 'youtube',
      chromeSupported: true,
      llmConfigured: false,
    });
    const asrRes = resolveEffectiveTranslationSource({
      trackKind: asrTrack.kind,
      userSource: 'youtube',
      chromeSupported: true,
      llmConfigured: false,
    });
    expect(manualRes.effectiveSource).toBe('youtube');
    expect(asrRes.effectiveSource).toBe('chrome');

    // Distinct cache keys between manual and ASR tracks on the same video
    const manualKey = buildTranslationCacheKey(
      'vidSame',
      `${manualTrack.languageCode}_${manualTrack.kind || 'manual'}_${manualTrack.vssId}`,
      'zh-Hans',
      'chrome',
    );
    const asrKey = buildTranslationCacheKey(
      'vidSame',
      `${asrTrack.languageCode}_${asrTrack.kind || 'manual'}_${asrTrack.vssId}`,
      'zh-Hans',
      'chrome',
    );
    expect(manualKey).not.toBe(asrKey);

    // Distinct segmentation behavior even when user translationSource is 'youtube'
    const sample: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'First sentence. Second starts' }] },
        { tStartMs: 3600, dDurationMs: 2000, segs: [{ utf8: 'and ends here.' }] },
      ],
    };
    const manualRows = segmentSubtitles(sample, 'en', 'youtube', manualTrack.kind);
    const asrRows = segmentSubtitles(sample, 'en', 'youtube', asrTrack.kind);

    expect(manualRows.map((r) => r.text)).toEqual([
      'First sentence. Second starts',
      'and ends here.',
    ]);
    expect(manualRows[0].cueStartsMs).toEqual([1000]);

    expect(asrRows.map((r) => r.text)).toEqual([
      'First sentence.',
      'Second starts and ends here.',
    ]);
    expect(asrRows[0].cueStartsMs).toBeUndefined();
  });

  it('applies ASR source override before fetching captions so dropdown stays accurate even when caption fetch fails, and restores manual option when switching back', async () => {
    const appliedOverrides: Array<EffectiveSourceOverrideState | null> = [];
    const callOrder: string[] = [];

    // 1. ASR track where YouTube returns empty subtitles and fetch rejects
    await expect(
      loadTrackWithEffectiveSource({
        resolve: async () =>
          resolveEffectiveTranslationSource({
            trackKind: 'asr',
            userSource: 'youtube',
            chromeSupported: true,
            llmConfigured: false,
          }),
        applyOverride: (_res, override) => {
          callOrder.push('applyOverride:asr');
          appliedOverrides.push(override);
        },
        isCancelled: () => false,
        fetchTrackData: async () => {
          callOrder.push('fetchTrackData:asr');
          throw new Error('无法获取该轨道的字幕内容（YouTube 返回空数据）');
        },
      }),
    ).rejects.toThrow('无法获取该轨道的字幕内容（YouTube 返回空数据）');

    expect(callOrder).toEqual(['applyOverride:asr', 'fetchTrackData:asr']);
    expect(appliedOverrides).toEqual([{ active: true, effectiveSource: 'chrome' }]);

    // 2. Switching to a manual track clears the override even if fetching manual captions fails
    await expect(
      loadTrackWithEffectiveSource({
        resolve: async () =>
          resolveEffectiveTranslationSource({
            trackKind: undefined,
            userSource: 'youtube',
            chromeSupported: true,
            llmConfigured: false,
          }),
        applyOverride: (_res, override) => {
          callOrder.push('applyOverride:manual');
          appliedOverrides.push(override);
        },
        isCancelled: () => false,
        fetchTrackData: async () => {
          callOrder.push('fetchTrackData:manual');
          throw new Error('无法获取该轨道的字幕内容（YouTube 返回空数据）');
        },
      }),
    ).rejects.toThrow('无法获取该轨道的字幕内容（YouTube 返回空数据）');

    expect(callOrder).toEqual([
      'applyOverride:asr',
      'fetchTrackData:asr',
      'applyOverride:manual',
      'fetchTrackData:manual',
    ]);
    expect(appliedOverrides).toEqual([
      { active: true, effectiveSource: 'chrome' },
      null,
    ]);
  });

  it('keeps source dropdown clickable on ASR tracks, disables only YouTube option, respects user choosing LLM, persists asrTranslationSource without touching manual translationSource, and restores manual options on switch', async () => {
    const selectEl = { disabled: false, value: 'youtube', title: '翻译来源' };
    const ytOption = { disabled: false, title: '', textContent: 'YT 自动翻译' };
    const chromeOption = { disabled: false, title: '', textContent: 'Chrome 翻译' };

    // 1. ASR track with Chrome Translator supported -> dropdown NOT disabled, YouTube disabled with tooltip, Chrome selected
    const defaultAsrRes = resolveEffectiveTranslationSource({
      trackKind: 'asr',
      userSource: 'youtube',
      asrUserSource: 'chrome',
      chromeSupported: true,
      llmConfigured: false,
    });
    syncSourceSelectControls({
      selectEl,
      ytOption,
      chromeOption,
      chromeSupported: true,
      savedManualSource: 'youtube',
      override: toEffectiveSourceOverride(defaultAsrRes),
    });
    expect(selectEl.disabled).toBe(false);
    expect(selectEl.value).toBe('chrome');
    expect(ytOption.disabled).toBe(true);
    expect(ytOption.title).toBe(ASR_YT_DISABLED_TITLE);
    expect(chromeOption.disabled).toBe(false);

    // 2. User selects LLM on ASR track -> actually uses LLM even when Chrome is supported, and persists asrTranslationSource separately
    const store: Record<string, unknown> = {};
    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-ext' },
      storage: {
        sync: {
          get: vi.fn(async (key: string) => ({ [key]: store[key] })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            Object.assign(store, obj);
          }),
        },
      },
    };
    try {
      expect(DEFAULT_SYNC_SETTINGS.asrTranslationSource).toBe('chrome');
      await saveSyncSettings({ translationSource: 'youtube' });
      await saveSyncSettings({ asrTranslationSource: 'llm' });

      const reloaded = await getSyncSettings();
      expect(reloaded.asrTranslationSource).toBe('llm');
      expect(reloaded.translationSource).toBe('youtube');
      expect((store[SYNC_STORAGE_KEY] as { asrTranslationSource: string }).asrTranslationSource).toBe('llm');

      const llmAsrRes = resolveEffectiveTranslationSource({
        trackKind: 'asr',
        userSource: reloaded.translationSource,
        asrUserSource: reloaded.asrTranslationSource,
        chromeSupported: true,
        llmConfigured: false,
      });
      expect(llmAsrRes.effectiveSource).toBe('llm');
      expect(llmAsrRes.isAsrOverride).toBe(true);

      syncSourceSelectControls({
        selectEl,
        ytOption,
        chromeOption,
        chromeSupported: true,
        savedManualSource: reloaded.translationSource,
        override: toEffectiveSourceOverride(llmAsrRes),
      });
      expect(selectEl.disabled).toBe(false);
      expect(selectEl.value).toBe('llm');
      expect(ytOption.disabled).toBe(true);
    } finally {
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }

    // 3. When Chrome Translator is unsupported on ASR -> Chrome option disabled, LLM selected, dropdown still clickable
    const unsupportedAsrRes = resolveEffectiveTranslationSource({
      trackKind: 'asr',
      userSource: 'youtube',
      asrUserSource: 'chrome',
      chromeSupported: false,
      llmConfigured: false,
    });
    syncSourceSelectControls({
      selectEl,
      ytOption,
      chromeOption,
      chromeSupported: false,
      savedManualSource: 'youtube',
      override: toEffectiveSourceOverride(unsupportedAsrRes),
    });
    expect(selectEl.disabled).toBe(false);
    expect(chromeOption.disabled).toBe(true);
    expect(ytOption.disabled).toBe(true);
    expect(selectEl.value).toBe('llm');

    // 4. Switching back to manual track restores saved manual option and re-enables all 3 options
    syncSourceSelectControls({
      selectEl,
      ytOption,
      chromeOption,
      chromeSupported: true,
      savedManualSource: 'youtube',
      override: null,
    });
    expect(selectEl.disabled).toBe(false);
    expect(selectEl.value).toBe('youtube');
    expect(ytOption.disabled).toBe(false);
    expect(ytOption.title).toBe('');
    expect(chromeOption.disabled).toBe(false);
  });
});
