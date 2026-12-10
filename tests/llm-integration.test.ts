import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmError, lookupTermWithLlm, translateBatchWithLlm } from '../src/background/llm';
import type { LlmConfig } from '../src/shared/types';

describe('LLM OpenAI-compatible integration (batch translate, retry, auth error, context lookup)', () => {
  let server: http.Server;
  let baseUrl = '';
  let requestCount = 0;
  let forceBadJsonOnce = false;

  beforeAll(async () => {
    // Provide minimal chrome.permissions mock for Node test environment
    (globalThis as unknown as { chrome: unknown }).chrome = {
      permissions: {
        contains: vi.fn(async () => true),
      },
    };

    server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/hang/')) {
        // Intentionally never respond to test request timeout handling
        return;
      }
      if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
        res.writeHead(404);
        res.end();
        return;
      }

      let rawBody = '';
      req.on('data', (chunk) => (rawBody += chunk));
      req.on('end', () => {
        requestCount++;
        const auth = req.headers.authorization || '';
        if (auth !== 'Bearer valid-key-123') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
          return;
        }

        const payload = JSON.parse(rawBody) as {
          messages: Array<{ role: string; content: string }>;
        };
        const sys = payload.messages.find((m) => m.role === 'system')?.content || '';
        const user = payload.messages.find((m) => m.role === 'user')?.content || '';

        if (forceBadJsonOnce) {
          forceBadJsonOnce = false;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: 'NOT VALID JSON OUTPUT' } }] }));
          return;
        }

        if (sys.includes('dictionary assistant')) {
          const term = user.match(/Selected word\/phrase:\s*"([^"]+)"/)?.[1] || '';
          const sentence = user.match(/Full sentence:\s*"([^"]+)"/)?.[1] || '';
          const isRiver = /river|water|shore|boat/i.test(sentence);
          const content = JSON.stringify({
            word: term,
            phonetic: '/bæŋk/',
            pos: 'n.',
            contextMeaning: isRiver
              ? '河岸；堤岸（指河流边缘的陆地）'
              : '银行；金融机构（指存取款或贷款的机构）',
            commonMeaning: 'n. 银行；河岸；堤',
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content } }] }));
          return;
        }

        const start = user.indexOf('{');
        const end = user.lastIndexOf('}');
        const map = JSON.parse(user.slice(start, end + 1)) as Record<string, string>;
        const out: Record<string, string> = {};
        for (const [id, text] of Object.entries(map)) {
          out[id] = `译:${text}`;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}/v1`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    requestCount = 0;
    forceBadJsonOnce = false;
  });

  it('translates a batch of sentences by id and retries once on invalid JSON', async () => {
    const config: LlmConfig = { baseUrl, apiKey: 'valid-key-123', model: 'gpt-4o-mini' };
    forceBadJsonOnce = true;

    const res = await translateBatchWithLlm({
      config,
      targetLangName: 'Simplified Chinese (简体中文)',
      items: [
        { id: 's_0', text: 'Hello world.' },
        { id: 's_1', text: 'How are you?' },
      ],
      contextBefore: ['Welcome!'],
      contextAfter: ['See you soon.'],
    });

    expect(requestCount).toBe(2); // 1 failed JSON + 1 automatic retry
    expect(res).toEqual({
      s_0: '译:Hello world.',
      s_1: '译:How are you?',
    });
  });

  it('returns clear AUTH_ERROR when API key is invalid', async () => {
    const badConfig: LlmConfig = { baseUrl, apiKey: 'wrong-key', model: 'gpt-4o-mini' };
    await expect(
      translateBatchWithLlm({
        config: badConfig,
        targetLangName: 'Simplified Chinese (简体中文)',
        items: [{ id: 's_0', text: 'Test' }],
        contextBefore: [],
        contextAfter: [],
      }),
    ).rejects.toThrow(/API Key 无效/);

    try {
      await translateBatchWithLlm({
        config: badConfig,
        targetLangName: 'Simplified Chinese (简体中文)',
        items: [{ id: 's_0', text: 'Test' }],
        contextBefore: [],
        contextAfter: [],
      });
    } catch (err) {
      expect(err).toBeInstanceOf(LlmError);
      expect((err as LlmError).code).toBe('AUTH_ERROR');
    }
  });

  it('gives distinct contextual meanings for polysemous word "bank" in different sentences', async () => {
    const config: LlmConfig = { baseUrl, apiKey: 'valid-key-123', model: 'gpt-4o-mini' };

    const riverRes = await lookupTermWithLlm({
      config,
      term: 'bank',
      sentence: 'We walked along the river bank at sunset.',
      sourceLang: 'en',
      targetLangName: 'Simplified Chinese (简体中文)',
    });
    const financeRes = await lookupTermWithLlm({
      config,
      term: 'bank',
      sentence: 'She opened a savings account at the local bank.',
      sourceLang: 'en',
      targetLangName: 'Simplified Chinese (简体中文)',
    });

    expect(riverRes.source).toBe('llm');
    expect(riverRes.contextMeaning).toContain('河岸');
    expect(financeRes.contextMeaning).toContain('银行');
    expect(riverRes.contextMeaning).not.toBe(financeRes.contextMeaning);
  });

  it('aborts cleanly when AbortSignal triggers (video switch cancellation)', async () => {
    const config: LlmConfig = { baseUrl, apiKey: 'valid-key-123', model: 'gpt-4o-mini' };
    const ctrl = new AbortController();
    ctrl.abort();

    await expect(
      translateBatchWithLlm({
        config,
        targetLangName: 'Simplified Chinese (简体中文)',
        items: [{ id: 's_0', text: 'Cancelled' }],
        contextBefore: [],
        contextAfter: [],
        signal: ctrl.signal,
      }),
    ).rejects.toThrow(/取消/);
  });

  it('throws LlmError with code TIMEOUT when server hangs past timeoutMs', async () => {
    const hangUrl = baseUrl.replace('/v1', '/hang/v1');
    const config: LlmConfig = { baseUrl: hangUrl, apiKey: 'valid-key-123', model: 'gpt-4o-mini' };

    await expect(
      lookupTermWithLlm({
        config,
        term: 'bank',
        sentence: 'At the bank.',
        sourceLang: 'en',
        targetLangName: 'Simplified Chinese (简体中文)',
        timeoutMs: 120,
      }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'TIMEOUT',
      message: expect.stringContaining('超时'),
    });

    await expect(
      translateBatchWithLlm({
        config,
        targetLangName: 'Simplified Chinese (简体中文)',
        items: [{ id: 's_0', text: 'Slow batch.' }],
        contextBefore: [],
        contextAfter: [],
        timeoutMs: 120,
      }),
    ).rejects.toMatchObject({
      name: 'LlmError',
      code: 'TIMEOUT',
      message: expect.stringContaining('超时'),
    });
  });
});
