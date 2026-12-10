import {
  LLM_LOOKUP_TIMEOUT_MS,
  LLM_TEST_TIMEOUT_MS,
  LLM_TRANSLATE_TIMEOUT_MS,
} from '../shared/constants';
import {
  extractOriginPattern,
  isLlmConfigured,
  normalizeChatCompletionsUrl,
} from '../shared/storage';
import type { LlmConfig, LookupResult, TranslationBatchItem } from '../shared/types';

export class LlmError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
  }
}

/**
 * Robustly extract a JSON object from LLM text output (handles ```json fences and prose wrappers).
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Try direct parse first
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // continue
  }

  // Strip ```json ... ``` code blocks
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // continue
    }
  }

  // Find outermost {...}
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // continue
    }
  }

  return null;
}

async function ensureHostPermission(baseUrl: string): Promise<void> {
  const originPattern = extractOriginPattern(baseUrl);
  if (!originPattern) {
    throw new LlmError('大模型接口地址格式无效，请填写有效的 http(s) URL', 'INVALID_URL');
  }
  const has = await chrome.permissions.contains({ origins: [originPattern] });
  if (!has) {
    throw new LlmError(
      `尚未授予接口域名 ${originPattern} 的访问权限，请在扩展设置页重新点击“保存并授权”。`,
      'PERMISSION_DENIED',
    );
  }
}

function classifyHttpError(status: number, bodySnippet: string): LlmError {
  const detail = bodySnippet ? `：${bodySnippet.slice(0, 140)}` : '';
  if (status === 401 || status === 403) {
    return new LlmError(`API Key 无效或无权访问 (HTTP ${status})${detail}`, 'AUTH_ERROR');
  }
  if (status === 429) {
    return new LlmError(`接口额度已用尽或请求过于频繁 (HTTP 429)${detail}`, 'RATE_LIMIT');
  }
  if (status === 404) {
    return new LlmError(`接口地址或模型不存在 (HTTP 404)${detail}`, 'NOT_FOUND');
  }
  if (status >= 500) {
    return new LlmError(`大模型服务端异常 (HTTP ${status})${detail}`, 'SERVER_ERROR');
  }
  return new LlmError(`大模型请求失败 (HTTP ${status})${detail}`, 'HTTP_ERROR');
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

async function callChatCompletions(
  config: LlmConfig,
  messages: ChatMessage[],
  signal?: AbortSignal,
  maxTokens?: number,
  timeoutMs = LLM_LOOKUP_TIMEOUT_MS,
): Promise<string> {
  if (!isLlmConfigured(config)) {
    throw new LlmError('请先在设置页填写大模型接口地址、API Key 和模型名', 'NOT_CONFIGURED');
  }

  await ensureHostPermission(config.baseUrl);
  const endpoint = normalizeChatCompletionsUrl(config.baseUrl);

  const body: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    temperature: 0.2,
  };
  if (maxTokens) {
    body.max_tokens = maxTokens;
  }

  if (signal?.aborted) {
    throw new LlmError('请求已取消', 'ABORTED');
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  const classifyAbortOrNetwork = (err: unknown): LlmError => {
    if (signal?.aborted) {
      return new LlmError('请求已取消', 'ABORTED');
    }
    if (timeoutSignal.aborted || (err instanceof DOMException && err.name === 'TimeoutError')) {
      const secs = Math.max(1, Math.round(timeoutMs / 1000));
      return new LlmError(`大模型请求超时（超过 ${secs} 秒未响应），请检查网络或接口地址`, 'TIMEOUT');
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      return new LlmError('请求已取消', 'ABORTED');
    }
    return new LlmError(
      `网络请求失败，请检查接口地址与网络连接 (${err instanceof Error ? err.message : String(err)})`,
      'NETWORK_ERROR',
    );
  };

  let resp: Response;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify(body),
      signal: combinedSignal,
    });
  } catch (err) {
    throw classifyAbortOrNetwork(err);
  }

  if (!resp.ok) {
    let snippet = '';
    try {
      const errText = await resp.text();
      try {
        const parsed = JSON.parse(errText) as { error?: { message?: string } };
        snippet = parsed?.error?.message || errText;
      } catch {
        snippet = errText;
      }
    } catch (err) {
      if (signal?.aborted || timeoutSignal.aborted) {
        throw classifyAbortOrNetwork(err);
      }
    }
    throw classifyHttpError(resp.status, snippet);
  }

  let json: { choices?: Array<{ message?: { content?: string } }> };
  try {
    json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
  } catch (err) {
    if (signal?.aborted || timeoutSignal.aborted) {
      throw classifyAbortOrNetwork(err);
    }
    throw new LlmError('接口返回了无效的 JSON 响应', 'INVALID_RESPONSE');
  }

  const content = json.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new LlmError('模型未返回有效内容', 'EMPTY_RESPONSE');
  }
  return content;
}

/**
 * Translate a batch of sentences using an OpenAI-compatible LLM, returning id -> translation.
 * Automatically retries once if JSON parsing fails.
 */
export async function translateBatchWithLlm(params: {
  config: LlmConfig;
  targetLangName: string;
  items: TranslationBatchItem[];
  contextBefore: string[];
  contextAfter: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<Record<string, string>> {
  const {
    config,
    targetLangName,
    items,
    contextBefore,
    contextAfter,
    signal,
    timeoutMs = LLM_TRANSLATE_TIMEOUT_MS,
  } = params;
  if (items.length === 0) return {};

  const inputMap: Record<string, string> = {};
  for (const item of items) {
    inputMap[item.id] = item.text;
  }

  const systemPrompt = [
    `You are a professional subtitle translator.`,
    `Translate each numbered subtitle sentence into natural, fluent ${targetLangName}.`,
    `Return ONLY a valid JSON object where each key is the exact sentence id from the input and each value is the translated string.`,
    `Do NOT merge, split, omit, or rename any id. Do NOT wrap output in explanations.`,
  ].join(' ');

  const contextSection: string[] = [];
  if (contextBefore.length > 0) {
    contextSection.push(
      `Preceding context (reference only, do NOT include in output):\n${contextBefore.map((s) => `- ${s}`).join('\n')}`,
    );
  }
  if (contextAfter.length > 0) {
    contextSection.push(
      `Following context (reference only, do NOT include in output):\n${contextAfter.map((s) => `- ${s}`).join('\n')}`,
    );
  }

  const userPrompt = [
    ...contextSection,
    `Translate these subtitle sentences to ${targetLangName} and output ONLY a JSON object with the exact same keys:`,
    JSON.stringify(inputMap, null, 2),
  ].join('\n\n');

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  // Attempt up to 2 times (initial + 1 retry on JSON parse failure)
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) {
      throw new LlmError('请求已取消', 'ABORTED');
    }
    const retryMessages =
      attempt === 0
        ? messages
        : [
            ...messages,
            {
              role: 'user' as const,
              content:
                'Your previous response was not valid JSON with the requested keys. Output ONLY a strict JSON object mapping every input id to its translated string.',
            },
          ];

    const raw = await callChatCompletions(config, retryMessages, signal, undefined, timeoutMs);
    const parsed = extractJsonObject(raw);
    if (parsed) {
      const mapped: Record<string, string> = {};
      let hitCount = 0;
      for (const item of items) {
        const val = parsed[item.id];
        if (typeof val === 'string' && val.trim()) {
          mapped[item.id] = val.trim();
          hitCount++;
        }
      }
      if (hitCount > 0) {
        return mapped;
      }
    }
    lastError = new LlmError('模型返回的翻译结果不是有效的 JSON 格式', 'PARSE_ERROR');
  }

  throw lastError ?? new LlmError('翻译解析失败', 'PARSE_ERROR');
}

/**
 * Look up a word or phrase in context using the configured LLM.
 */
export async function lookupTermWithLlm(params: {
  config: LlmConfig;
  term: string;
  sentence: string;
  sourceLang: string;
  targetLangName: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<LookupResult> {
  const {
    config,
    term,
    sentence,
    sourceLang,
    targetLangName,
    signal,
    timeoutMs = LLM_LOOKUP_TIMEOUT_MS,
  } = params;

  const systemPrompt = [
    `You are a concise, accurate bilingual dictionary assistant.`,
    `Explain the selected word or phrase in ${targetLangName}, specifically taking its sentence context into account.`,
    `Return ONLY a strict JSON object with these exact keys:`,
    `{`,
    `  "word": "the canonical/lemma form or phrase",`,
    `  "phonetic": "IPA phonetic transcription if applicable, else empty string",`,
    `  "pos": "part of speech (e.g. n., v., adj., phr.)",`,
    `  "contextMeaning": "what this word/phrase specifically means in the given sentence, with a brief 1-sentence explanation in ${targetLangName}",`,
    `  "commonMeaning": "concise general dictionary meanings in ${targetLangName}"`,
    `}`,
  ].join('\n');

  const userPrompt = [
    `Source language: ${sourceLang || 'auto'}`,
    `Target language: ${targetLangName}`,
    `Selected word/phrase: "${term}"`,
    `Full sentence: "${sentence}"`,
  ].join('\n');

  const raw = await callChatCompletions(
    config,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    signal,
    400,
    timeoutMs,
  );

  const parsed = extractJsonObject(raw);
  if (!parsed) {
    throw new LlmError('模型返回的查词结果解析失败', 'PARSE_ERROR');
  }

  const pickStr = (...keys: string[]): string => {
    for (const k of keys) {
      const v = parsed[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };

  const wordVal = pickStr('word', '词条') || term;
  const phoneticVal = pickStr('phonetic', '音标');
  const posVal = pickStr('pos', '词性');
  const contextVal = pickStr('contextMeaning', '语境释义', '在本句中的意思');
  const commonVal = pickStr('commonMeaning', '常用释义', '释义') || contextVal || raw.trim();

  return {
    word: term,
    lemma: wordVal.toLowerCase() !== term.toLowerCase() ? wordVal : undefined,
    phonetic: phoneticVal || undefined,
    pos: posVal || undefined,
    contextMeaning: contextVal || undefined,
    commonMeaning: commonVal,
    source: 'llm',
    notFound: false,
  };
}

/**
 * Verify that the LLM configuration and credentials can complete a minimal request.
 */
export async function testLlmConnection(
  config: LlmConfig,
  timeoutMs = LLM_TEST_TIMEOUT_MS,
): Promise<string> {
  const reply = await callChatCompletions(
    config,
    [{ role: 'user', content: 'Reply with OK.' }],
    undefined,
    16,
    timeoutMs,
  );
  return reply.trim().slice(0, 60);
}
