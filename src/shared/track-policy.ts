import type { AsrTranslationSource, CaptionTrack, TranslationSource } from './types';

export const ASR_YT_DISABLED_TITLE = '自动字幕按句子断行后无法对齐 YouTube 译文';

export interface EffectiveTranslationResolution {
  /** Provider actually used for this track, or null when ASR must display original text only. */
  effectiveSource: TranslationSource | null;
  /** True when the track is ASR and overrides the user's saved translationSource setting. */
  isAsrOverride: boolean;
  /** True when ASR fell back from Chrome Translator to configured LLM. */
  fellBackToLlm: boolean;
  /** User-facing notice shown in the sidebar banner when ASR falls back or cannot translate. */
  notice?: string;
}

export interface EffectiveSourceOverrideState {
  active: boolean;
  effectiveSource: TranslationSource | null;
}

export function toEffectiveSourceOverride(
  resolution: EffectiveTranslationResolution,
): EffectiveSourceOverrideState | null {
  return resolution.isAsrOverride
    ? { active: true, effectiveSource: resolution.effectiveSource }
    : null;
}

/**
 * Resolve and apply the track's effective translation source override BEFORE fetching caption content,
 * so the toolbar dropdown reflects the ASR override (or restores the user's manual choice)
 * immediately while loading and even when fetching captions fails.
 */
export async function loadTrackWithEffectiveSource<T>(params: {
  resolve: () => Promise<EffectiveTranslationResolution>;
  applyOverride: (
    resolution: EffectiveTranslationResolution,
    override: EffectiveSourceOverrideState | null,
  ) => void;
  isCancelled: () => boolean;
  fetchTrackData: () => Promise<T>;
}): Promise<{ resolution: EffectiveTranslationResolution; data: T } | null> {
  const resolution = await params.resolve();
  if (params.isCancelled()) return null;
  params.applyOverride(resolution, toEffectiveSourceOverride(resolution));

  const data = await params.fetchTrackData();
  if (params.isCancelled()) return null;
  return { resolution, data };
}

export function normalizeLanguageForMatch(code: string): string {
  const lower = (code || '').trim().toLowerCase().replace(/_/g, '-');
  if (!lower) return '';
  if (lower === 'zh-cn' || lower === 'zh-sg' || lower === 'zh-hans' || lower === 'zh') {
    return 'zh-hans';
  }
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') {
    return 'zh-hant';
  }
  if (/^en(?:-|$)/.test(lower)) return 'en';
  return lower.split('-')[0];
}

export function isEnglishLanguage(code: string): boolean {
  return /^en(?:$|-|_)/i.test((code || '').trim());
}

export interface SourceSelectLike {
  disabled: boolean;
  value: string;
  title: string;
}

export interface SourceOptionLike {
  disabled: boolean;
  title: string;
  textContent: string | null;
}

/**
 * Keep the toolbar translation-source <select> clickable for both manual and ASR tracks:
 * - ASR tracks: disable only the YouTube option (with explanatory title), keep Chrome/LLM selectable,
 *   and select the effective ASR source (falling back to 'llm' when Chrome Translator is unsupported).
 * - Manual tracks: re-enable the YouTube option and restore the user's saved manual source.
 */
export function syncSourceSelectControls(params: {
  selectEl: SourceSelectLike;
  ytOption: SourceOptionLike;
  chromeOption: SourceOptionLike;
  chromeSupported: boolean;
  savedManualSource: TranslationSource;
  override: EffectiveSourceOverrideState | null;
}): void {
  const { selectEl, ytOption, chromeOption, chromeSupported, savedManualSource, override } = params;

  selectEl.disabled = false;
  chromeOption.disabled = !chromeSupported;
  chromeOption.textContent = chromeSupported ? 'Chrome 翻译' : 'Chrome 翻译 (需 Chrome 138+)';

  if (!override?.active) {
    ytOption.disabled = false;
    ytOption.title = '';
    selectEl.title = '翻译来源';
    selectEl.value = savedManualSource;
    return;
  }

  ytOption.disabled = true;
  ytOption.title = ASR_YT_DISABLED_TITLE;
  selectEl.title = ASR_YT_DISABLED_TITLE;
  selectEl.value = override.effectiveSource === 'chrome' && chromeSupported ? 'chrome' : 'llm';
}

/**
 * Resolve the actual translation source for the current track without mutating the manual setting:
 * - Manual tracks: strictly follow the user's chosen `userSource`.
 * - ASR tracks: follow `asrUserSource` (default 'chrome', selectable between 'chrome' and 'llm');
 *   when 'chrome' is preferred but Chrome Translator is unavailable, fall back to configured LLM
 *   or original-only (`null`) with a notice. Never fall back to YouTube auto-translate.
 */
export function resolveEffectiveTranslationSource(params: {
  trackKind?: string;
  userSource: TranslationSource;
  asrUserSource?: AsrTranslationSource;
  chromeSupported: boolean;
  llmConfigured: boolean;
}): EffectiveTranslationResolution {
  if (params.trackKind !== 'asr') {
    return {
      effectiveSource: params.userSource,
      isAsrOverride: false,
      fellBackToLlm: false,
    };
  }

  const preferredAsrSource: AsrTranslationSource = params.asrUserSource ?? 'chrome';
  if (preferredAsrSource === 'llm') {
    return {
      effectiveSource: 'llm',
      isAsrOverride: true,
      fellBackToLlm: false,
    };
  }

  if (params.chromeSupported) {
    return {
      effectiveSource: 'chrome',
      isAsrOverride: true,
      fellBackToLlm: false,
    };
  }

  if (params.llmConfigured) {
    return {
      effectiveSource: 'llm',
      isAsrOverride: true,
      fellBackToLlm: true,
      notice: '当前浏览器不支持 Chrome 翻译，自动生成字幕已自动退回大模型翻译',
    };
  }

  return {
    effectiveSource: null,
    isAsrOverride: true,
    fellBackToLlm: false,
    notice: '自动生成字幕需使用 Chrome 翻译（Chrome 138+）或已配置的大模型，当前仅显示原文',
  };
}

/**
 * Pick default original caption track (preferring the learning language, especially English,
 * rather than blindly following YouTube's UI-locale defaultTrackIndex when it matches targetLang):
 * 1. Manual English track (unless targetLang itself is English).
 * 2. Manual track whose language differs from targetLang (respecting defaultTrackIndex if it qualifies).
 * 3. ASR English track (unless targetLang is English), then any ASR track differing from targetLang.
 * 4. Fallback to manual defaultTrackIndex / first manual / first track.
 */
export function pickDefaultTrack(
  tracks: CaptionTrack[],
  defaultTrackIndex?: number,
  targetLang = 'zh-Hans',
): CaptionTrack {
  const normTarget = normalizeLanguageForMatch(targetLang);
  const targetIsEnglish = normTarget === 'en';
  const isDifferentFromTarget = (t: CaptionTrack): boolean =>
    !normTarget || normalizeLanguageForMatch(t.languageCode) !== normTarget;

  const defaultTrack =
    typeof defaultTrackIndex === 'number' ? tracks[defaultTrackIndex] : undefined;
  const manualTracks = tracks.filter((t) => t.kind !== 'asr');
  const asrTracks = tracks.filter((t) => t.kind === 'asr');

  // 1. Prefer manual English track (when learning English, i.e. targetLang is not English)
  if (!targetIsEnglish && manualTracks.length > 0) {
    if (defaultTrack && defaultTrack.kind !== 'asr' && isEnglishLanguage(defaultTrack.languageCode)) {
      return defaultTrack;
    }
    const exactManualEn = manualTracks.find((t) => t.languageCode.toLowerCase() === 'en');
    if (exactManualEn) return exactManualEn;
    const anyManualEn = manualTracks.find((t) => isEnglishLanguage(t.languageCode));
    if (anyManualEn) return anyManualEn;
  }

  // 2. Manual track in a non-target language (e.g. Japanese/French video for Chinese learner)
  if (manualTracks.length > 0) {
    if (defaultTrack && defaultTrack.kind !== 'asr' && isDifferentFromTarget(defaultTrack)) {
      return defaultTrack;
    }
    const nonTargetManual = manualTracks.find(isDifferentFromTarget);
    if (nonTargetManual) return nonTargetManual;
  }

  // 3. ASR track: prefer English (unless targetLang is English), then any non-target ASR track
  if (asrTracks.length > 0) {
    if (!targetIsEnglish) {
      const exactAsrEn = asrTracks.find((t) => t.languageCode.toLowerCase() === 'en');
      if (exactAsrEn) return exactAsrEn;
      const anyAsrEn = asrTracks.find((t) => isEnglishLanguage(t.languageCode));
      if (anyAsrEn) return anyAsrEn;
    }
    const nonTargetAsr = asrTracks.find(isDifferentFromTarget);
    if (nonTargetAsr) return nonTargetAsr;
  }

  // 4. Fallback when all available tracks match targetLang
  if (defaultTrack && defaultTrack.kind !== 'asr') {
    return defaultTrack;
  }
  if (manualTracks.length > 0) {
    return manualTracks[0];
  }
  return defaultTrack ?? tracks[0];
}
