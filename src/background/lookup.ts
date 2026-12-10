import { buildLookupCacheKey } from '../shared/hash';
import { isLlmConfigured } from '../shared/storage';
import type { LlmConfig, LookupResult, TranslationSource } from '../shared/types';
import { LlmError } from './llm';

export interface ResolveLookupDeps {
  getLlmConfig: () => Promise<LlmConfig>;
  getLookupCache: (cacheKey: string) => Promise<LookupResult | null>;
  setLookupCache: (cacheKey: string, result: LookupResult) => Promise<void>;
  lookupTermWithLlm: (params: {
    config: LlmConfig;
    term: string;
    sentence: string;
    sourceLang: string;
    targetLangName: string;
    signal?: AbortSignal;
  }) => Promise<LookupResult>;
  lookupOfflineEcdict: (term: string) => Promise<LookupResult>;
}

export interface ResolveLookupInput {
  term: string;
  sentence: string;
  sourceLang: string;
  targetLang: string;
  targetLangName: string;
  translationSource: TranslationSource;
  signal?: AbortSignal;
}

function summarizeLlmFailure(err: unknown): string {
  if (err instanceof LlmError) {
    switch (err.code) {
      case 'TIMEOUT':
        return '请求超时';
      case 'AUTH_ERROR':
        return 'API Key 无效或无权限';
      case 'RATE_LIMIT':
        return '额度超限或请求频繁';
      case 'PERMISSION_DENIED':
        return '接口域名未授权';
      case 'NETWORK_ERROR':
        return '网络连接失败';
      case 'NOT_FOUND':
        return '接口地址或模型不存在';
      default:
        return err.message.slice(0, 48);
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, 48) || '未知错误';
}

/**
 * Resolve word/phrase lookup respecting the panel's selected translationSource:
 * - 'youtube': strictly uses offline dictionary & offline cache (never calls LLM).
 * - 'llm': uses LLM if configured; on non-abort LLM errors, automatically falls back
 *   to offline ECDICT and attaches a user-visible fallbackNotice.
 */
export async function resolveTermLookup(
  input: ResolveLookupInput,
  deps: ResolveLookupDeps,
): Promise<LookupResult> {
  const {
    term,
    sentence,
    sourceLang,
    targetLang,
    targetLangName,
    translationSource,
    signal,
  } = input;

  const lookupOfflineWithCache = async (): Promise<LookupResult> => {
    const offlineKey = buildLookupCacheKey(term, sentence, targetLang, 'offline');
    const cachedOffline = await deps.getLookupCache(offlineKey);
    if (cachedOffline) {
      return { ...cachedOffline, cached: true };
    }
    const offlineResult = await deps.lookupOfflineEcdict(term);
    if (!offlineResult.notFound) {
      await deps.setLookupCache(offlineKey, offlineResult);
    }
    return offlineResult;
  };

  // In YouTube auto-translate mode, NEVER call LLM (even if API key is saved in storage)
  if (translationSource !== 'llm') {
    return lookupOfflineWithCache();
  }

  const config = await deps.getLlmConfig();
  if (!isLlmConfigured(config)) {
    return lookupOfflineWithCache();
  }

  const llmKey = buildLookupCacheKey(term, sentence, targetLang, 'llm');
  const cachedLlm = await deps.getLookupCache(llmKey);
  if (cachedLlm) {
    return { ...cachedLlm, cached: true };
  }

  try {
    const llmResult = await deps.lookupTermWithLlm({
      config,
      term,
      sentence,
      sourceLang,
      targetLangName,
      signal,
    });
    await deps.setLookupCache(llmKey, llmResult);
    return llmResult;
  } catch (err) {
    // Do NOT fall back if caller explicitly cancelled the request
    if (signal?.aborted || (err instanceof LlmError && err.code === 'ABORTED')) {
      throw err;
    }

    const reason = summarizeLlmFailure(err);
    const offlineResult = await deps.lookupOfflineEcdict(term);
    return {
      ...offlineResult,
      fallbackNotice: `大模型查询失败（${reason}），已显示离线词典结果`,
    };
  }
}
