import { describe, expect, it } from 'vitest';
import { extractJsonObject } from '../src/background/llm';

describe('extractJsonObject', () => {
  it('parses direct JSON object', () => {
    expect(extractJsonObject('{"s_0":"你好","s_1":"世界"}')).toEqual({
      s_0: '你好',
      s_1: '世界',
    });
  });

  it('extracts JSON inside markdown fences', () => {
    const raw = 'Here is the translation:\n```json\n{"s_0": "测试"}\n```';
    expect(extractJsonObject(raw)).toEqual({ s_0: '测试' });
  });

  it('extracts outermost JSON object surrounded by prose', () => {
    const raw = 'Sure! {"word": "bank", "contextMeaning": "河岸"} Hope this helps.';
    expect(extractJsonObject(raw)).toEqual({ word: 'bank', contextMeaning: '河岸' });
  });

  it('returns null on invalid JSON', () => {
    expect(extractJsonObject('not json at all')).toBeNull();
  });
});
