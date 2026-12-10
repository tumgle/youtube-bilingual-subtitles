import { afterEach, describe, expect, it, vi } from 'vitest';
import { LlmError } from '../src/background/llm';
import { resolveTermLookup, type ResolveLookupDeps } from '../src/background/lookup';
import { sendBgMessage } from '../src/content/bridge';
import type { LlmConfig, LookupResult } from '../src/shared/types';

const validLlmConfig: LlmConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-valid-key',
  model: 'gpt-4o-mini',
};

const offlineBank: LookupResult = {
  word: 'bank',
  phonetic: '/bæŋk/',
  pos: 'n.',
  commonMeaning: 'n. 银行；河岸',
  source: 'offline',
  notFound: false,
};

const llmBank: LookupResult = {
  word: 'bank',
  phonetic: '/bæŋk/',
  pos: 'n.',
  contextMeaning: '河岸（指河边的岸）',
  commonMeaning: 'n. 银行；河岸',
  source: 'llm',
  notFound: false,
};

function makeDeps(overrides?: Partial<ResolveLookupDeps>) {
  const cache = new Map<string, LookupResult>();
  const deps: ResolveLookupDeps = {
    getLlmConfig: vi.fn(async () => validLlmConfig),
    getLookupCache: vi.fn(async (k: string) => cache.get(k) ?? null),
    setLookupCache: vi.fn(async (k: string, v: LookupResult) => {
      cache.set(k, v);
    }),
    lookupTermWithLlm: vi.fn(async () => llmBank),
    lookupOfflineEcdict: vi.fn(async () => offlineBank),
    ...overrides,
  };
  return { deps, cache };
}

describe('resolveTermLookup (source routing, caching, offline fallback)', () => {
  it('never calls LLM when translationSource is "youtube", even if LLM config is saved', async () => {
    const { deps } = makeDeps();

    const first = await resolveTermLookup(
      {
        term: 'bank',
        sentence: 'We sat on the river bank.',
        sourceLang: 'en',
        targetLang: 'zh-Hans',
        targetLangName: 'Simplified Chinese',
        translationSource: 'youtube',
      },
      deps,
    );

    expect(deps.lookupTermWithLlm).not.toHaveBeenCalled();
    expect(deps.lookupOfflineEcdict).toHaveBeenCalledTimes(1);
    expect(first.source).toBe('offline');
    expect(first.commonMeaning).toContain('银行');

    // Second lookup in YouTube mode hits offline cache directly, still zero LLM calls
    const second = await resolveTermLookup(
      {
        term: 'bank',
        sentence: 'We sat on the river bank.',
        sourceLang: 'en',
        targetLang: 'zh-Hans',
        targetLangName: 'Simplified Chinese',
        translationSource: 'youtube',
      },
      deps,
    );
    expect(deps.lookupTermWithLlm).not.toHaveBeenCalled();
    expect(deps.lookupOfflineEcdict).toHaveBeenCalledTimes(1);
    expect(second.cached).toBe(true);
    expect(second.source).toBe('offline');
  });

  it('uses LLM when translationSource is "llm" and configured, and caches independently from offline', async () => {
    const { deps } = makeDeps();

    // First look up in YouTube mode (populates offline cache)
    const ytRes = await resolveTermLookup(
      {
        term: 'bank',
        sentence: 'We sat on the river bank.',
        sourceLang: 'en',
        targetLang: 'zh-Hans',
        targetLangName: 'Simplified Chinese',
        translationSource: 'youtube',
      },
      deps,
    );
    expect(ytRes.source).toBe('offline');

    // Switch to LLM mode -> calls LLM and returns contextual result
    const llmRes = await resolveTermLookup(
      {
        term: 'bank',
        sentence: 'We sat on the river bank.',
        sourceLang: 'en',
        targetLang: 'zh-Hans',
        targetLangName: 'Simplified Chinese',
        translationSource: 'llm',
      },
      deps,
    );
    expect(deps.lookupTermWithLlm).toHaveBeenCalledTimes(1);
    expect(llmRes.source).toBe('llm');
    expect(llmRes.contextMeaning).toContain('河岸');

    // Switch back to YouTube mode -> hits offline cache, zero LLM calls
    const backToYt = await resolveTermLookup(
      {
        term: 'bank',
        sentence: 'We sat on the river bank.',
        sourceLang: 'en',
        targetLang: 'zh-Hans',
        targetLangName: 'Simplified Chinese',
        translationSource: 'youtube',
      },
      deps,
    );
    expect(deps.lookupTermWithLlm).toHaveBeenCalledTimes(1);
    expect(backToYt.source).toBe('offline');
    expect(backToYt.cached).toBe(true);
  });

  it('falls back to offline ECDICT with fallbackNotice when LLM fails (timeout / auth / rate limit / network)', async () => {
    const errors = [
      { err: new LlmError('大模型请求超时（超过 15 秒未响应）', 'TIMEOUT'), expectedReason: '请求超时' },
      { err: new LlmError('API Key 无效', 'AUTH_ERROR'), expectedReason: 'API Key 无效' },
      { err: new LlmError('额度超限', 'RATE_LIMIT'), expectedReason: '额度超限' },
      { err: new LlmError('网络失败', 'NETWORK_ERROR'), expectedReason: '网络连接失败' },
    ];

    for (const { err, expectedReason } of errors) {
      const { deps, cache } = makeDeps({
        lookupTermWithLlm: vi.fn(async () => {
          throw err;
        }),
      });

      const res = await resolveTermLookup(
        {
          term: 'bank',
          sentence: 'We sat on the river bank.',
          sourceLang: 'en',
          targetLang: 'zh-Hans',
          targetLangName: 'Simplified Chinese',
          translationSource: 'llm',
        },
        deps,
      );

      expect(res.source).toBe('offline');
      expect(res.commonMeaning).toContain('银行');
      expect(res.fallbackNotice).toContain('大模型查询失败');
      expect(res.fallbackNotice).toContain(expectedReason);
      expect(res.fallbackNotice).toContain('已显示离线词典结果');
      // Must NOT pollute LLM cache with a failed fallback result
      expect(cache.size).toBe(0);
    }
  });

  it('does NOT fall back to offline when LLM lookup is explicitly aborted', async () => {
    const ctrl = new AbortController();
    const { deps } = makeDeps({
      lookupTermWithLlm: vi.fn(async () => {
        ctrl.abort();
        throw new LlmError('请求已取消', 'ABORTED');
      }),
    });

    await expect(
      resolveTermLookup(
        {
          term: 'bank',
          sentence: 'We sat on the river bank.',
          sourceLang: 'en',
          targetLang: 'zh-Hans',
          targetLangName: 'Simplified Chinese',
          translationSource: 'llm',
          signal: ctrl.signal,
        },
        deps,
      ),
    ).rejects.toThrow(/取消/);
    expect(deps.lookupOfflineEcdict).not.toHaveBeenCalled();
  });
});

describe('sendBgMessage failsafe timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects with TIMEOUT error when background does not respond within timeoutMs', async () => {
    vi.useFakeTimers();
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: {
        id: 'test-ext',
        // Never resolves -> simulates hung service worker
        sendMessage: vi.fn(() => new Promise(() => {})),
      },
    };

    const promise = sendBgMessage(
      {
        type: 'LOOKUP_TERM',
        requestId: 'lk_hang',
        term: 'bank',
        sentence: 'A river bank.',
        sourceLang: 'en',
        targetLang: 'zh-Hans',
        targetLangName: 'Simplified Chinese',
        translationSource: 'youtube',
      },
      20_000,
    );

    const assertion = expect(promise).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: expect.stringContaining('超时'),
    });

    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;
  });
});
