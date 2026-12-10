import type { LookupResult } from '../shared/types';
import {
  checkMainChromeTranslator,
  mainChromeTranslatorAvailability,
  mainChromeTranslatorCreate,
  mainChromeTranslatorDestroy,
  mainChromeTranslatorTranslate,
  onMainTranslatorProgress,
} from './bridge';

export type ChromeTranslatorAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export interface ChromeTranslatorInstance {
  translate(input: string): Promise<string>;
  destroy?: () => void;
}

export interface ChromeTranslatorStaticApi {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<ChromeTranslatorAvailability>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (monitor: EventTarget) => void;
    signal?: AbortSignal;
  }): Promise<ChromeTranslatorInstance>;
}

export type ChromeTranslatorErrorCode =
  | 'UNSUPPORTED'
  | 'UNAVAILABLE'
  | 'NEEDS_DOWNLOAD'
  | 'ABORTED'
  | 'FAILED';

export class ChromeTranslatorError extends Error {
  readonly code: ChromeTranslatorErrorCode;
  constructor(message: string, code: ChromeTranslatorErrorCode) {
    super(message);
    this.name = 'ChromeTranslatorError';
    this.code = code;
  }
}

/**
 * Target language mapping for Chrome Built-in Translator API:
 * - zh-Hans (or zh-CN / zh-SG) -> zh
 * - zh-Hant (or zh-TW / zh-HK) -> zh-Hant
 * - All others -> primary language subtag (e.g. en-US -> en)
 */
export function mapChromeTargetLang(code: string): string {
  const trimmed = (code || '').trim();
  if (!trimmed) return 'zh';
  const lower = trimmed.toLowerCase();
  if (lower === 'zh-hans' || lower === 'zh-cn' || lower === 'zh-sg' || lower === 'zh') {
    return 'zh';
  }
  if (lower === 'zh-hant' || lower === 'zh-tw' || lower === 'zh-hk') {
    return 'zh-Hant';
  }
  return lower.split(/[-_]/)[0];
}

/**
 * Source language mapping for Chrome Built-in Translator API:
 * Uses the primary language subtag of the caption track's languageCode (e.g. en-US -> en).
 */
export function mapChromeSourceLang(code: string): string {
  const trimmed = (code || '').trim().toLowerCase();
  if (!trimmed) return 'en';
  return trimmed.split(/[-_]/)[0];
}

function getIsolatedTranslatorApi(): ChromeTranslatorStaticApi | null {
  const g = globalThis as unknown as { Translator?: ChromeTranslatorStaticApi };
  if (
    'Translator' in globalThis &&
    g.Translator &&
    typeof g.Translator.availability === 'function' &&
    typeof g.Translator.create === 'function'
  ) {
    return g.Translator;
  }
  return null;
}

/**
 * Merge optional Chrome translation into an offline ECDICT lookup result:
 * - If offline dict found the word: attach `chromeTranslation` to display as an extra line.
 * - If offline dict missed the word and Chrome translation succeeded: use Chrome translation as
 *   the definition and clear `notFound` so "词典未收录" is not shown.
 * - If Chrome translation failed/null: return the offline result untouched.
 */
export function mergeChromeLookupResult(
  offlineResult: LookupResult,
  chromeTranslation: string | null,
): LookupResult {
  const cleaned = chromeTranslation?.trim() || '';
  if (!cleaned) {
    return offlineResult;
  }
  if (offlineResult.notFound) {
    return {
      ...offlineResult,
      notFound: false,
      source: 'chrome',
      commonMeaning: cleaned,
      chromeTranslation: undefined,
    };
  }
  return {
    ...offlineResult,
    chromeTranslation: cleaned,
  };
}

export class ChromeTranslatorManager {
  private backendMode: 'isolated' | 'main' | 'none' | null = null;
  private activePair: string | null = null;
  private isolatedInstance: ChromeTranslatorInstance | null = null;
  private mainReady = false;
  private createInFlight: Promise<void> | null = null;
  private serialQueue: Promise<unknown> = Promise.resolve();

  async detectSupport(): Promise<boolean> {
    if (getIsolatedTranslatorApi()) {
      this.backendMode = 'isolated';
      return true;
    }
    if (this.backendMode === 'main') return true;
    if (this.backendMode === 'none') return false;

    const mainOk = await checkMainChromeTranslator();
    this.backendMode = mainOk ? 'main' : 'none';
    return mainOk;
  }

  /**
   * Ensure a translator instance is ready for (sourceLanguage, targetLanguage).
   * Reuses the existing instance if the language pair matches; destroys any old pair first.
   */
  async ensureReady(params: {
    sourceLanguage: string;
    targetLanguage: string;
    allowDownload: boolean;
    onDownloadProgress?: (percent: number) => void;
    signal?: AbortSignal;
  }): Promise<void> {
    const { sourceLanguage, targetLanguage, allowDownload, onDownloadProgress, signal } = params;

    if (signal?.aborted) {
      throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
    }

    const supported = await this.detectSupport();
    if (!supported || !this.backendMode || this.backendMode === 'none') {
      throw new ChromeTranslatorError(
        '当前浏览器不支持 Chrome 内置翻译（需 Chrome 138+）',
        'UNSUPPORTED',
      );
    }

    const pairKey = `${sourceLanguage}->${targetLanguage}`;

    // Reuse existing translator for identical language pair
    if (this.activePair === pairKey) {
      if (this.createInFlight) {
        await this.createInFlight;
        if (signal?.aborted) {
          throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
        }
      }
      if (this.isInstanceAlive()) {
        return;
      }
    }

    // Switching language pair -> destroy old translator first
    if (this.activePair && this.activePair !== pairKey) {
      await this.destroy();
    }

    // Check availability
    let status: ChromeTranslatorAvailability;
    try {
      if (this.backendMode === 'isolated') {
        const api = getIsolatedTranslatorApi();
        if (!api) throw new Error('Translator unavailable');
        status = await api.availability({ sourceLanguage, targetLanguage });
      } else {
        status = await mainChromeTranslatorAvailability(sourceLanguage, targetLanguage);
      }
    } catch {
      throw new ChromeTranslatorError('Chrome 内置翻译不支持该语言对', 'UNAVAILABLE');
    }

    if (signal?.aborted) {
      throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
    }

    if (status === 'unavailable') {
      throw new ChromeTranslatorError('Chrome 内置翻译不支持该语言对', 'UNAVAILABLE');
    }

    if ((status === 'downloadable' || status === 'downloading') && !allowDownload) {
      throw new ChromeTranslatorError('Chrome 翻译模型尚未下载，请点击下载模型', 'NEEDS_DOWNLOAD');
    }

    // Create translator (with downloadprogress monitor)
    this.activePair = pairKey;
    const creating = this.createInstance(
      sourceLanguage,
      targetLanguage,
      pairKey,
      onDownloadProgress,
      signal,
    );
    this.createInFlight = creating;

    try {
      await creating;
    } catch (err) {
      if (this.activePair === pairKey) {
        this.activePair = null;
      }
      throw err;
    } finally {
      if (this.createInFlight === creating) {
        this.createInFlight = null;
      }
    }

    if (signal?.aborted) {
      await this.destroy();
      throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
    }
  }

  /**
   * Translate a single string serially through the active translator instance.
   */
  async translate(text: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
      throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
    }
    if (!this.isInstanceAlive()) {
      throw new ChromeTranslatorError('Chrome 翻译实例尚未初始化', 'FAILED');
    }

    const run = async (): Promise<string> => {
      if (signal?.aborted) {
        throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
      }
      if (!this.isInstanceAlive()) {
        throw new ChromeTranslatorError('Chrome 翻译实例已销毁', 'ABORTED');
      }
      if (this.backendMode === 'isolated' && this.isolatedInstance) {
        const out = await this.isolatedInstance.translate(text);
        if (signal?.aborted) {
          throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
        }
        return out;
      }
      if (this.backendMode === 'main' && this.mainReady) {
        const out = await mainChromeTranslatorTranslate(text);
        if (signal?.aborted) {
          throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
        }
        return out;
      }
      throw new ChromeTranslatorError('Chrome 翻译实例不可用', 'FAILED');
    };

    // Serialize calls so background sentence translation and word lookup never overlap
    const queued = this.serialQueue.then(run, run);
    this.serialQueue = queued.catch(() => {});
    return queued;
  }

  /**
   * Best-effort translation for word/phrase lookup using the same translator instance.
   * Never prompts model download and never throws (returns null on any failure).
   */
  async translateTermIfReady(
    term: string,
    rawSourceLang: string,
    rawTargetLang: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const cleaned = term.trim();
    if (!cleaned) return null;

    const src = mapChromeSourceLang(rawSourceLang);
    const tgt = mapChromeTargetLang(rawTargetLang);
    if (src === tgt) return null;

    try {
      await this.ensureReady({
        sourceLanguage: src,
        targetLanguage: tgt,
        allowDownload: false,
        signal,
      });
      const out = await this.translate(cleaned, signal);
      return out.trim() || null;
    } catch {
      return null;
    }
  }

  async destroy(): Promise<void> {
    this.activePair = null;
    if (this.isolatedInstance) {
      try {
        this.isolatedInstance.destroy?.();
      } catch {
        // ignore
      }
      this.isolatedInstance = null;
    }
    if (this.mainReady) {
      this.mainReady = false;
      await mainChromeTranslatorDestroy();
    }
  }

  private isInstanceAlive(): boolean {
    return (
      (this.backendMode === 'isolated' && this.isolatedInstance !== null) ||
      (this.backendMode === 'main' && this.mainReady)
    );
  }

  private async createInstance(
    sourceLanguage: string,
    targetLanguage: string,
    pairKey: string,
    onDownloadProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.backendMode === 'isolated') {
      const api = getIsolatedTranslatorApi();
      if (!api) {
        throw new ChromeTranslatorError('Chrome Translator API 不可用', 'UNSUPPORTED');
      }
      try {
        const inst = await api.create({
          sourceLanguage,
          targetLanguage,
          signal,
          monitor(m) {
            m.addEventListener('downloadprogress', (ev: Event) => {
              const loaded = (ev as Event & { loaded?: number }).loaded ?? 0;
              const pct = Math.min(100, Math.max(0, Math.round(loaded * 100)));
              onDownloadProgress?.(pct);
            });
          },
        });
        if (signal?.aborted || this.activePair !== pairKey) {
          try {
            inst.destroy?.();
          } catch {
            // ignore
          }
          throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
        }
        this.isolatedInstance = inst;
      } catch (err) {
        if (err instanceof ChromeTranslatorError) throw err;
        if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
        }
        throw new ChromeTranslatorError(
          `创建 Chrome 翻译器失败：${err instanceof Error ? err.message : String(err)}`,
          'FAILED',
        );
      }
      return;
    }

    // MAIN world fallback
    const unsubscribe = onMainTranslatorProgress((payload) => {
      if (payload.pairKey === pairKey) {
        const pct = Math.min(100, Math.max(0, Math.round(payload.loaded * 100)));
        onDownloadProgress?.(pct);
      }
    });

    try {
      await mainChromeTranslatorCreate(sourceLanguage, targetLanguage);
      if (signal?.aborted || this.activePair !== pairKey) {
        await mainChromeTranslatorDestroy();
        throw new ChromeTranslatorError('翻译已取消', 'ABORTED');
      }
      this.mainReady = true;
    } catch (err) {
      if (err instanceof ChromeTranslatorError) throw err;
      throw new ChromeTranslatorError(
        `创建 Chrome 翻译器失败：${err instanceof Error ? err.message : String(err)}`,
        'FAILED',
      );
    } finally {
      unsubscribe();
    }
  }
}
