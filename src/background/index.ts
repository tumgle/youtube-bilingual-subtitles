import { getLlmConfig, isLlmConfigured } from '../shared/storage';
import type { BgRequest, BgResponse, VocabHighlightIndex } from '../shared/types';
import {
  clearUserCaches,
  deleteVocabItems,
  getCacheStats,
  getLookupCache,
  getTimedtextCache,
  getTranslationCache,
  listVocabItems,
  mergeTranslationCache,
  putVocabItem,
  setLookupCache,
  setTimedtextCache,
} from './db';
import { lookupOfflineEcdict } from './ecdict';
import {
  LlmError,
  lookupTermWithLlm,
  testLlmConnection,
  translateBatchWithLlm,
} from './llm';
import { resolveTermLookup } from './lookup';

const activeControllers = new Map<string, AbortController>();

function registerController(requestId: string): AbortController {
  const existing = activeControllers.get(requestId);
  if (existing) {
    existing.abort();
  }
  const ctrl = new AbortController();
  activeControllers.set(requestId, ctrl);
  return ctrl;
}

function cleanupController(requestId: string): void {
  activeControllers.delete(requestId);
}

async function handleMessage(msg: BgRequest): Promise<BgResponse> {
  try {
    switch (msg.type) {
      case 'GET_TRANSLATION_CACHE': {
        const items = await getTranslationCache(msg.cacheKey);
        return { ok: true, data: items };
      }

      case 'SET_TRANSLATION_CACHE': {
        await mergeTranslationCache(msg.cacheKey, msg.translations);
        return { ok: true, data: true };
      }

      case 'GET_TIMEDTEXT_CACHE': {
        const data = await getTimedtextCache(msg.cacheKey);
        return { ok: true, data };
      }

      case 'SET_TIMEDTEXT_CACHE': {
        await setTimedtextCache(msg.cacheKey, msg.data);
        return { ok: true, data: true };
      }

      case 'VOCAB_LIST': {
        const items = await listVocabItems();
        return { ok: true, data: items };
      }

      case 'VOCAB_SAVE': {
        const saved = await putVocabItem(msg.item);
        return { ok: true, data: saved };
      }

      case 'VOCAB_DELETE': {
        await deleteVocabItems(msg.keys);
        return { ok: true, data: true };
      }

      case 'VOCAB_GET_INDEX': {
        const items = await listVocabItems();
        const wordSet = new Set<string>();
        const keys: string[] = [];
        for (const it of items) {
          keys.push(it.key);
          if (it.wordLower) wordSet.add(it.wordLower);
          if (it.lemma) wordSet.add(it.lemma.trim().toLowerCase());
        }
        const index: VocabHighlightIndex = {
          words: Array.from(wordSet),
          keys,
        };
        return { ok: true, data: index };
      }

      case 'CANCEL_REQUESTS': {
        for (const id of msg.requestIds) {
          const ctrl = activeControllers.get(id);
          if (ctrl) {
            ctrl.abort();
            activeControllers.delete(id);
          }
        }
        return { ok: true, data: true };
      }

      case 'LLM_TRANSLATE_BATCH': {
        const ctrl = registerController(msg.requestId);
        try {
          const config = await getLlmConfig();
          const result = await translateBatchWithLlm({
            config,
            targetLangName: msg.targetLangName,
            items: msg.items,
            contextBefore: msg.contextBefore,
            contextAfter: msg.contextAfter,
            signal: ctrl.signal,
          });
          await mergeTranslationCache(msg.cacheKey, result);
          return { ok: true, data: result };
        } finally {
          cleanupController(msg.requestId);
        }
      }

      case 'LOOKUP_TERM': {
        const ctrl = registerController(msg.requestId);
        try {
          const result = await resolveTermLookup(
            {
              term: msg.term,
              sentence: msg.sentence,
              sourceLang: msg.sourceLang,
              targetLang: msg.targetLang,
              targetLangName: msg.targetLangName,
              translationSource: msg.translationSource ?? 'youtube',
              signal: ctrl.signal,
            },
            {
              getLlmConfig,
              getLookupCache,
              setLookupCache,
              lookupTermWithLlm,
              lookupOfflineEcdict,
            },
          );
          return { ok: true, data: result };
        } finally {
          cleanupController(msg.requestId);
        }
      }

      case 'LLM_TEST_CONNECTION': {
        const reply = await testLlmConnection(msg.config);
        return { ok: true, data: reply };
      }

      case 'GET_CACHE_STATS': {
        const stats = await getCacheStats();
        return { ok: true, data: stats };
      }

      case 'CLEAR_CACHE': {
        await clearUserCaches();
        return { ok: true, data: true };
      }

      case 'OPEN_OPTIONS': {
        await chrome.runtime.openOptionsPage();
        return { ok: true, data: true };
      }

      case 'OPEN_VOCAB_PAGE': {
        const url = chrome.runtime.getURL('vocab.html');
        await chrome.tabs.create({ url });
        return { ok: true, data: true };
      }

      case 'HAS_LLM_CONFIG': {
        const cfg = await getLlmConfig();
        return { ok: true, data: isLlmConfigured(cfg) };
      }

      default:
        return { ok: false, error: '未知消息类型', code: 'UNKNOWN_MESSAGE' };
    }
  } catch (err) {
    if (err instanceof LlmError) {
      return { ok: false, error: err.message, code: err.code };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: 'INTERNAL_ERROR',
    };
  }
}

chrome.runtime.onMessage.addListener((message: BgRequest, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        code: 'UNHANDLED',
      } satisfies BgResponse);
    });
  return true; // keep channel open for async response
});
