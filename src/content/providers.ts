import { alignTranslatedJson3 } from '../shared/aligner';
import {
  getTargetLanguageName,
  LLM_BATCH_SIZE,
  LLM_CONTEXT_AFTER,
  LLM_CONTEXT_BEFORE,
} from '../shared/constants';
import { buildTimedtextCacheKey, buildTranslationCacheKey } from '../shared/hash';
import { getLlmConfig, isLlmConfigured } from '../shared/storage';
import type { CaptionTrack, Json3Response, Sentence, TranslationSource } from '../shared/types';
import { fetchTimedtextJson3, sendBgMessage } from './bridge';
import {
  ChromeTranslatorError,
  ChromeTranslatorManager,
  mapChromeSourceLang,
  mapChromeTargetLang,
} from './chrome-translator';

export interface BatchErrorInfo {
  message: string;
  code?: string;
  fatal: boolean;
  failedIds?: string[];
  retry?: () => Promise<void>;
}

export interface TranslateParams {
  videoId: string;
  track: CaptionTrack;
  sentences: Sentence[];
  targetLang: string;
  getCurrentIndex: () => number;
  signal: AbortSignal;
  onBatch: (partial: Record<string, string>) => void;
  onProgress?: (done: number, total: number) => void;
  onDownloadProgress?: (percent: number) => void;
  onError?: (message: string, code?: string, info?: BatchErrorInfo) => void;
  allowDownload?: boolean;
}

/**
 * Unified translation provider interface implemented by both YouTube auto-translate and LLM.
 */
export interface TranslationProvider {
  readonly id: TranslationSource;
  translate(params: TranslateParams): Promise<Record<string, string>>;
}

export class YouTubeTranslationProvider implements TranslationProvider {
  readonly id = 'youtube' as const;

  async translate(params: TranslateParams): Promise<Record<string, string>> {
    const { videoId, track, sentences, targetLang, signal, onBatch, onProgress } = params;
    if (sentences.length === 0) return {};

    // If original language is already the same as target language, no need to translate
    if (normalizeLangForCompare(track.languageCode) === normalizeLangForCompare(targetLang)) {
      const same: Record<string, string> = {};
      for (const s of sentences) {
        same[s.id] = s.text;
      }
      onBatch(same);
      onProgress?.(sentences.length, sentences.length);
      return same;
    }

    if (!track.isTranslatable) {
      throw new Error('该视频的当前字幕轨道不支持 YouTube 自动翻译，请在工具栏切换为“大模型”翻译');
    }

    if (signal.aborted) return {};

    let translatedJson3: Json3Response | null = null;
    const ttCacheKey = buildTimedtextCacheKey(videoId, track.vssId, targetLang);

    // Check IndexedDB timedtext cache first to avoid redundant YouTube tlang requests
    try {
      const cached = await sendBgMessage<Json3Response | null>({
        type: 'GET_TIMEDTEXT_CACHE',
        cacheKey: ttCacheKey,
      });
      if (cached && Array.isArray(cached.events) && cached.events.length > 0) {
        translatedJson3 = cached;
      }
    } catch {
      // ignore cache read error and proceed with live fetch
    }

    if (signal.aborted) return {};

    if (!translatedJson3) {
      try {
        translatedJson3 = await fetchTimedtextJson3({
          videoId,
          baseUrl: track.baseUrl,
          lang: track.languageCode,
          kind: track.kind,
          name: track.name,
          tlang: targetLang,
        });
        if (translatedJson3 && Array.isArray(translatedJson3.events) && translatedJson3.events.length > 0) {
          sendBgMessage({
            type: 'SET_TIMEDTEXT_CACHE',
            cacheKey: ttCacheKey,
            data: translatedJson3,
          }).catch(() => {});
        }
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : '';
        if (rawMsg.startsWith('RATE_LIMIT:')) {
          throw new Error(rawMsg.slice('RATE_LIMIT:'.length));
        }
        throw new Error('该视频不支持 YouTube 自动翻译（未返回译文轨道），建议改用大模型翻译');
      }
    }

    if (signal.aborted) return {};

    const aligned = alignTranslatedJson3(translatedJson3, sentences, targetLang);
    const nonEmptyCount = Object.values(aligned).filter((v) => Boolean(v && v.trim())).length;
    if (nonEmptyCount === 0) {
      throw new Error('YouTube 自动翻译返回为空，建议改用大模型翻译');
    }

    onBatch(aligned);
    onProgress?.(sentences.length, sentences.length);
    return aligned;
  }
}

export class LlmTranslationProvider implements TranslationProvider {
  readonly id = 'llm' as const;

  async translate(params: TranslateParams): Promise<Record<string, string>> {
    const {
      videoId,
      track,
      sentences,
      targetLang,
      getCurrentIndex,
      signal,
      onBatch,
      onProgress,
      onError,
    } = params;

    if (sentences.length === 0) return {};

    const config = await getLlmConfig();
    if (!isLlmConfigured(config)) {
      throw new Error('尚未配置大模型接口：请点击右上角设置图标填写 Base URL、API Key 和模型名');
    }

    const trackKey = `${track.languageCode}_${track.kind || 'manual'}_${track.vssId}`;
    const cacheKey = buildTranslationCacheKey(videoId, trackKey, targetLang, config.model.trim());

    // 1. Load existing translations from IndexedDB cache first
    const cached =
      (await sendBgMessage<Record<string, string>>({
        type: 'GET_TRANSLATION_CACHE',
        cacheKey,
      })) ?? {};
    if (signal.aborted) return {};

    const results: Record<string, string> = {};
    let doneCount = 0;
    for (const s of sentences) {
      if (cached[s.id]) {
        results[s.id] = cached[s.id];
        doneCount++;
      }
    }

    if (doneCount > 0) {
      onBatch({ ...results });
      onProgress?.(doneCount, sentences.length);
    }

    // All sentences already cached -> zero LLM network requests!
    if (doneCount === sentences.length) {
      return results;
    }

    // 2. Partition sentences into contiguous batches (25 sentences each) and filter to batches with uncached items
    interface PendingBatch {
      startIdx: number;
      endIdx: number; // exclusive
      items: Array<{ id: string; text: string }>;
      contextBefore: string[];
      contextAfter: string[];
    }

    const pendingBatches: PendingBatch[] = [];
    for (let start = 0; start < sentences.length; start += LLM_BATCH_SIZE) {
      const end = Math.min(sentences.length, start + LLM_BATCH_SIZE);
      const uncachedInSlice = sentences
        .slice(start, end)
        .filter((s) => !results[s.id])
        .map((s) => ({ id: s.id, text: s.text }));

      if (uncachedInSlice.length === 0) continue;

      const contextBefore = sentences
        .slice(Math.max(0, start - LLM_CONTEXT_BEFORE), start)
        .map((s) => s.text);
      const contextAfter = sentences
        .slice(end, Math.min(sentences.length, end + LLM_CONTEXT_AFTER))
        .map((s) => s.text);

      pendingBatches.push({
        startIdx: start,
        endIdx: end,
        items: uncachedInSlice,
        contextBefore,
        contextAfter,
      });
    }

    const targetLangName = getTargetLanguageName(targetLang);
    const activeRequestIds = new Set<string>();

    const onAbort = () => {
      if (activeRequestIds.size > 0) {
        sendBgMessage({
          type: 'CANCEL_REQUESTS',
          requestIds: Array.from(activeRequestIds),
        }).catch(() => {});
        activeRequestIds.clear();
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      // Dynamically pick the batch closest to the current playback position each iteration!
      const remaining = [...pendingBatches];
      let consecutiveTimeouts = 0;

      const executeBatch = async (batch: PendingBatch): Promise<Record<string, string>> => {
        const requestId = `tr_${videoId}_${batch.startIdx}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        activeRequestIds.add(requestId);
        try {
          const translated = await sendBgMessage<Record<string, string>>({
            type: 'LLM_TRANSLATE_BATCH',
            requestId,
            cacheKey,
            targetLang,
            targetLangName,
            items: batch.items,
            contextBefore: batch.contextBefore,
            contextAfter: batch.contextAfter,
          });
          activeRequestIds.delete(requestId);
          return translated;
        } catch (err) {
          activeRequestIds.delete(requestId);
          throw err;
        }
      };

      const makeRetryFn = (batch: PendingBatch): (() => Promise<void>) => {
        const retry = async (): Promise<void> => {
          if (signal.aborted) return;
          try {
            const translated = await executeBatch(batch);
            if (signal.aborted) return;
            for (const [id, text] of Object.entries(translated)) {
              if (!results[id] && text) {
                results[id] = text;
                doneCount++;
              }
            }
            onBatch(translated);
            onProgress?.(doneCount, sentences.length);
          } catch (retryErr) {
            if (signal.aborted) return;
            const errObj = retryErr as Error & { code?: string };
            const code = errObj.code || '';
            const message = errObj.message || '大模型翻译失败';
            onError?.(message, code, {
              message,
              code,
              fatal: false,
              failedIds: batch.items.map((it) => it.id),
              retry,
            });
          }
        };
        return retry;
      };

      while (remaining.length > 0) {
        if (signal.aborted) break;

        const curIdx = Math.max(0, getCurrentIndex());
        // Pick batch containing curIdx first, then nearest forward, then nearest overall
        remaining.sort((a, b) => {
          const distA = batchDistance(a.startIdx, a.endIdx, curIdx);
          const distB = batchDistance(b.startIdx, b.endIdx, curIdx);
          return distA - distB;
        });

        const batch = remaining.shift()!;

        try {
          const translated = await executeBatch(batch);
          if (signal.aborted || !translated) break;
          consecutiveTimeouts = 0;

          for (const [id, text] of Object.entries(translated)) {
            if (!results[id] && text) {
              results[id] = text;
              doneCount++;
            }
          }
          onBatch(translated);
          onProgress?.(doneCount, sentences.length);
        } catch (err) {
          if (signal.aborted) break;

          const errObj = err as Error & { code?: string };
          const code = errObj.code || '';
          const message = errObj.message || '大模型翻译失败';

          if (code === 'TIMEOUT') {
            consecutiveTimeouts++;
          } else {
            consecutiveTimeouts = 0;
          }

          const isFatal =
            code === 'AUTH_ERROR' ||
            code === 'PERMISSION_DENIED' ||
            code === 'NOT_CONFIGURED' ||
            code === 'INVALID_URL' ||
            code === 'NOT_FOUND' ||
            code === 'RATE_LIMIT' ||
            (code === 'TIMEOUT' && consecutiveTimeouts >= 2);

          const failedIds = batch.items.map((it) => it.id);
          onError?.(message, code, {
            message,
            code,
            fatal: isFatal,
            failedIds,
            retry: isFatal ? undefined : makeRetryFn(batch),
          });

          if (isFatal) {
            break;
          }
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
    }

    return results;
  }
}

function batchDistance(startIdx: number, endIdx: number, curIdx: number): number {
  if (curIdx >= startIdx && curIdx < endIdx) return -10000; // Currently playing batch goes first
  if (startIdx >= curIdx) return startIdx - curIdx; // Upcoming batches next
  return 5000 + (curIdx - endIdx); // Past batches afterwards
}

function normalizeLangForCompare(code: string): string {
  const lower = (code || '').toLowerCase();
  if (lower === 'zh-cn' || lower === 'zh-sg') return 'zh-hans';
  if (lower === 'zh-tw' || lower === 'zh-hk') return 'zh-hant';
  return lower.split('-')[0] === 'en' ? 'en' : lower;
}

export class ChromeTranslationProvider implements TranslationProvider {
  readonly id = 'chrome' as const;
  private readonly manager: ChromeTranslatorManager;

  constructor(manager: ChromeTranslatorManager) {
    this.manager = manager;
  }

  async translate(params: TranslateParams): Promise<Record<string, string>> {
    const {
      videoId,
      track,
      sentences,
      targetLang,
      getCurrentIndex,
      signal,
      onBatch,
      onProgress,
      onDownloadProgress,
      allowDownload = false,
    } = params;

    if (sentences.length === 0) return {};

    const srcLang = mapChromeSourceLang(track.languageCode);
    const tgtLang = mapChromeTargetLang(targetLang);

    // Same language shortcut
    if (srcLang === tgtLang) {
      const same: Record<string, string> = {};
      for (const s of sentences) {
        same[s.id] = s.text;
      }
      onBatch(same);
      onProgress?.(sentences.length, sentences.length);
      return same;
    }

    const trackKey = `${track.languageCode}_${track.kind || 'manual'}_${track.vssId}`;
    const cacheKey = buildTranslationCacheKey(videoId, trackKey, targetLang, 'chrome');

    // 1. Check IndexedDB cache first (if fully cached, skip model creation & translation completely)
    const cached =
      (await sendBgMessage<Record<string, string>>({
        type: 'GET_TRANSLATION_CACHE',
        cacheKey,
      })) ?? {};
    if (signal.aborted) return {};

    const results: Record<string, string> = {};
    let doneCount = 0;
    for (const s of sentences) {
      if (cached[s.id]) {
        results[s.id] = cached[s.id];
        doneCount++;
      }
    }

    if (doneCount > 0) {
      onBatch({ ...results });
      onProgress?.(doneCount, sentences.length);
    }

    if (doneCount === sentences.length) {
      return results;
    }

    // 2. Ensure Chrome Built-in Translator instance is ready for (srcLang, tgtLang)
    await this.manager.ensureReady({
      sourceLanguage: srcLang,
      targetLanguage: tgtLang,
      allowDownload,
      onDownloadProgress,
      signal,
    });
    if (signal.aborted) return results;

    // 3. Collect uncached sentences and schedule nearest to current playback position first
    const pendingIndices: number[] = [];
    for (let i = 0; i < sentences.length; i++) {
      if (!results[sentences[i].id]) {
        pendingIndices.push(i);
      }
    }

    let pendingCacheBuffer: Record<string, string> = {};
    let bufferedCount = 0;
    const FLUSH_EVERY = 10;

    const flushCache = async () => {
      if (bufferedCount === 0) return;
      const toWrite = pendingCacheBuffer;
      pendingCacheBuffer = {};
      bufferedCount = 0;
      try {
        await sendBgMessage({
          type: 'SET_TRANSLATION_CACHE',
          cacheKey,
          translations: toWrite,
        });
      } catch {
        // ignore cache persistence failure
      }
    };

    try {
      while (pendingIndices.length > 0) {
        if (signal.aborted) break;

        // Re-pick sentence nearest to current playback position (current/upcoming first, earlier later)
        const curIdx = Math.max(0, getCurrentIndex());
        let bestPos = 0;
        let bestScore = Infinity;
        for (let k = 0; k < pendingIndices.length; k++) {
          const idx = pendingIndices[k];
          const score = idx >= curIdx ? idx - curIdx : 5000 + (curIdx - idx);
          if (score < bestScore) {
            bestScore = score;
            bestPos = k;
            if (score === 0) break;
          }
        }

        const sentenceIdx = pendingIndices.splice(bestPos, 1)[0];
        const sentence = sentences[sentenceIdx];

        try {
          const translated = await this.manager.translate(sentence.text, signal);
          if (signal.aborted) break;

          const cleaned = translated.trim();
          results[sentence.id] = cleaned;
          doneCount++;
          pendingCacheBuffer[sentence.id] = cleaned;
          bufferedCount++;

          onBatch({ [sentence.id]: cleaned });
          onProgress?.(doneCount, sentences.length);

          if (bufferedCount >= FLUSH_EVERY) {
            await flushCache();
          }
        } catch (err) {
          if (
            signal.aborted ||
            (err instanceof ChromeTranslatorError && err.code === 'ABORTED')
          ) {
            break;
          }
          throw err;
        }
      }
    } finally {
      await flushCache();
    }

    return results;
  }
}

export function createTranslationProvider(
  source: TranslationSource,
  chromeManager?: ChromeTranslatorManager,
): TranslationProvider {
  if (source === 'llm') return new LlmTranslationProvider();
  if (source === 'chrome') {
    return new ChromeTranslationProvider(chromeManager ?? new ChromeTranslatorManager());
  }
  return new YouTubeTranslationProvider();
}

export interface SingleSentenceTranslateParams {
  source: TranslationSource;
  videoId: string;
  track: CaptionTrack;
  sentence: Sentence;
  allSentences: Sentence[];
  targetLang: string;
  signal: AbortSignal;
  chromeManager?: ChromeTranslatorManager;
  /** Invoked only when cache misses and an actual translation request is about to start. */
  onCacheMiss?: () => void;
}

export interface SingleSentenceTranslateResult {
  translation: string;
  fromCache: boolean;
  /** Populated for YouTube auto-translate tracks so aligned rows can also be reused in memory. */
  allTranslations?: Record<string, string>;
}

/**
 * Translate a single hovered sentence using the active effective source (`llm`, `chrome`, or `youtube`).
 * Checks existing translation/timedtext cache first; on miss, translates only this sentence (or fetches
 * cached YouTube tlang track) and persists to the same cache key so switching to bilingual mode reuses it.
 */
export async function translateSingleSentence(
  params: SingleSentenceTranslateParams,
): Promise<SingleSentenceTranslateResult> {
  const {
    source,
    videoId,
    track,
    sentence,
    allSentences,
    targetLang,
    signal,
    chromeManager,
    onCacheMiss,
  } = params;

  if (signal.aborted) {
    return { translation: '', fromCache: false };
  }

  if (source === 'llm') {
    if (normalizeLangForCompare(track.languageCode) === normalizeLangForCompare(targetLang)) {
      return { translation: sentence.text, fromCache: true };
    }

    const config = await getLlmConfig();
    if (!isLlmConfigured(config)) {
      throw Object.assign(new Error('尚未配置大模型接口'), { code: 'NOT_CONFIGURED' });
    }
    if (signal.aborted) return { translation: '', fromCache: false };

    const trackKey = `${track.languageCode}_${track.kind || 'manual'}_${track.vssId}`;
    const cacheKey = buildTranslationCacheKey(videoId, trackKey, targetLang, config.model.trim());

    try {
      const cached = await sendBgMessage<Record<string, string>>({
        type: 'GET_TRANSLATION_CACHE',
        cacheKey,
      });
      if (signal.aborted) return { translation: '', fromCache: false };
      const hit = cached?.[sentence.id]?.trim();
      if (hit) {
        return { translation: hit, fromCache: true };
      }
    } catch {
      // ignore cache read error and proceed
    }
    if (signal.aborted) return { translation: '', fromCache: false };

    onCacheMiss?.();

    const idx = allSentences.findIndex((s) => s.id === sentence.id);
    const contextBefore =
      idx > 0 ? allSentences.slice(Math.max(0, idx - LLM_CONTEXT_BEFORE), idx).map((s) => s.text) : [];
    const contextAfter =
      idx >= 0
        ? allSentences.slice(idx + 1, Math.min(allSentences.length, idx + 1 + LLM_CONTEXT_AFTER)).map((s) => s.text)
        : [];

    const requestId = `tr_hover_${videoId}_${sentence.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let inFlight = true;
    const onAbort = () => {
      if (!inFlight) return;
      inFlight = false;
      sendBgMessage({
        type: 'CANCEL_REQUESTS',
        requestIds: [requestId],
      }).catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const translated = await sendBgMessage<Record<string, string>>({
        type: 'LLM_TRANSLATE_BATCH',
        requestId,
        cacheKey,
        targetLang,
        targetLangName: getTargetLanguageName(targetLang),
        items: [{ id: sentence.id, text: sentence.text }],
        contextBefore,
        contextAfter,
      });
      inFlight = false;
      if (signal.aborted) return { translation: '', fromCache: false };
      const text = (translated?.[sentence.id] || '').trim();
      if (!text) {
        throw new Error('翻译返回为空');
      }
      return { translation: text, fromCache: false };
    } finally {
      inFlight = false;
      signal.removeEventListener('abort', onAbort);
    }
  }

  if (source === 'chrome') {
    const srcLang = mapChromeSourceLang(track.languageCode);
    const tgtLang = mapChromeTargetLang(targetLang);
    if (srcLang === tgtLang) {
      return { translation: sentence.text, fromCache: true };
    }

    const trackKey = `${track.languageCode}_${track.kind || 'manual'}_${track.vssId}`;
    const cacheKey = buildTranslationCacheKey(videoId, trackKey, targetLang, 'chrome');

    try {
      const cached = await sendBgMessage<Record<string, string>>({
        type: 'GET_TRANSLATION_CACHE',
        cacheKey,
      });
      if (signal.aborted) return { translation: '', fromCache: false };
      const hit = cached?.[sentence.id]?.trim();
      if (hit) {
        return { translation: hit, fromCache: true };
      }
    } catch {
      // ignore cache read error and proceed
    }
    if (signal.aborted) return { translation: '', fromCache: false };

    onCacheMiss?.();

    const manager = chromeManager ?? new ChromeTranslatorManager();
    await manager.ensureReady({
      sourceLanguage: srcLang,
      targetLanguage: tgtLang,
      allowDownload: false,
      signal,
    });
    if (signal.aborted) return { translation: '', fromCache: false };

    const translated = (await manager.translate(sentence.text, signal)).trim();
    if (signal.aborted) return { translation: '', fromCache: false };
    if (!translated) {
      throw new Error('翻译返回为空');
    }

    try {
      await sendBgMessage({
        type: 'SET_TRANSLATION_CACHE',
        cacheKey,
        translations: { [sentence.id]: translated },
      });
    } catch {
      // ignore cache write failure
    }

    return { translation: translated, fromCache: false };
  }

  // YouTube auto-translate
  if (normalizeLangForCompare(track.languageCode) === normalizeLangForCompare(targetLang)) {
    return { translation: sentence.text, fromCache: true };
  }
  if (!track.isTranslatable) {
    throw new Error('当前字幕轨不支持 YouTube 自动翻译');
  }

  const ttCacheKey = buildTimedtextCacheKey(videoId, track.vssId, targetLang);
  let translatedJson3: Json3Response | null = null;
  try {
    const cached = await sendBgMessage<Json3Response | null>({
      type: 'GET_TIMEDTEXT_CACHE',
      cacheKey: ttCacheKey,
    });
    if (cached && Array.isArray(cached.events) && cached.events.length > 0) {
      translatedJson3 = cached;
    }
  } catch {
    // ignore cache read error
  }
  if (signal.aborted) return { translation: '', fromCache: false };

  const fromCache = Boolean(translatedJson3);
  if (!translatedJson3) {
    onCacheMiss?.();
    try {
      translatedJson3 = await fetchTimedtextJson3({
        videoId,
        baseUrl: track.baseUrl,
        lang: track.languageCode,
        kind: track.kind,
        name: track.name,
        tlang: targetLang,
      });
      if (translatedJson3 && Array.isArray(translatedJson3.events) && translatedJson3.events.length > 0) {
        sendBgMessage({
          type: 'SET_TIMEDTEXT_CACHE',
          cacheKey: ttCacheKey,
          data: translatedJson3,
        }).catch(() => {});
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      if (rawMsg.startsWith('RATE_LIMIT:')) {
        throw new Error(rawMsg.slice('RATE_LIMIT:'.length));
      }
      throw new Error('YouTube 自动翻译失败');
    }
  }
  if (signal.aborted) return { translation: '', fromCache: false };

  const targetSentences = allSentences.length > 0 ? allSentences : [sentence];
  const aligned = alignTranslatedJson3(translatedJson3, targetSentences, targetLang);
  const text = (aligned[sentence.id] || '').trim();
  if (!text) {
    throw new Error('该句暂无译文');
  }

  return { translation: text, fromCache, allTranslations: aligned };
}
