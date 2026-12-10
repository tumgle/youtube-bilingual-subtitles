import { describe, expect, it } from 'vitest';
import { alignTranslatedJson3 } from '../src/shared/aligner';
import {
  segmentByCueBoundaries,
  segmentIntoSentences,
  segmentSubtitles,
} from '../src/shared/segmenter';
import type { Json3Response, Sentence } from '../src/shared/types';

describe('segmentByCueBoundaries & exact tStartMs alignment', () => {
  it('never splits inside a json3 event containing both sentence end and next sentence start, and aligns translated events cleanly without bleed', () => {
    // Event 1 contains both the end of sentence 1 and the beginning of sentence 2
    const orig: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Welcome back to our channel.' }] },
        {
          tStartMs: 3200,
          dDurationMs: 2600,
          segs: [{ utf8: 'Yesterday we fixed a bug. Today we ship' }],
        },
        {
          tStartMs: 5900,
          dDurationMs: 2100,
          segs: [{ utf8: 'the brand new release!' }],
        },
      ],
    };

    // YouTube tlang translates each original event 1-to-1 (with minor ±60ms timestamp jitter)
    const translated: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: '欢迎回到我们的频道。' }] },
        {
          tStartMs: 3240, // +40ms within ±60ms tolerance
          dDurationMs: 2600,
          segs: [{ utf8: '昨天我们修复了一个漏洞。今天我们发布' }],
        },
        {
          tStartMs: 5860, // -40ms within ±60ms tolerance
          dDurationMs: 2100,
          segs: [{ utf8: '全新的版本！' }],
        },
      ],
    };

    const rows = segmentByCueBoundaries(orig, 'en');
    // Manual captions: keep each original json3 event intact as its own row without merging or splitting inside an event
    expect(rows).toHaveLength(3);
    expect(rows[0].text).toBe('Welcome back to our channel.');
    expect(rows[0].cueStartsMs).toEqual([1000]);
    expect(rows[1].text).toBe('Yesterday we fixed a bug. Today we ship');
    expect(rows[1].cueStartsMs).toEqual([3200]);
    expect(rows[2].text).toBe('the brand new release!');
    expect(rows[2].cueStartsMs).toEqual([5900]);

    const aligned = alignTranslatedJson3(translated, rows, 'zh-Hans');
    expect(aligned[rows[0].id]).toBe('欢迎回到我们的频道。');
    expect(aligned[rows[1].id]).toBe('昨天我们修复了一个漏洞。今天我们发布');
    expect(aligned[rows[2].id]).toBe('全新的版本！');
  });

  it('keeps an oversized single json3 event intact without splitting it', () => {
    const longText = Array.from({ length: 38 }, (_, i) => `token${i}`).join(' ');
    const orig: Json3Response = {
      events: [
        { tStartMs: 0, dDurationMs: 18000, segs: [{ utf8: longText }] },
        { tStartMs: 18500, dDurationMs: 2000, segs: [{ utf8: 'Short ending.' }] },
      ],
    };

    const rows = segmentByCueBoundaries(orig, 'en');
    expect(rows).toHaveLength(2);
    expect(rows[0].text).toBe(longText);
    expect(rows[0].cueStartsMs).toEqual([0]);
    expect(rows[1].text).toBe('Short ending.');
    expect(rows[1].cueStartsMs).toEqual([18500]);
  });

  it('falls back to whole-track temporal overlap alignment when ASR exact match ratio is below 70%', () => {
    const origAsr: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'first line of speech' }] },
        { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: 'finishes right here.' }] },
        { tStartMs: 5500, dDurationMs: 2000, segs: [{ utf8: 'second thought starts' }] },
        { tStartMs: 7500, dDurationMs: 2000, segs: [{ utf8: 'and wraps up cleanly.' }] },
      ],
    };

    // Translated ASR cues have completely different tStartMs (> ±60ms off from all 4 original cues -> 0% exact match)
    const translatedAsr: Json3Response = {
      events: [
        { tStartMs: 1300, dDurationMs: 3400, segs: [{ utf8: '第一句语音到这里结束。' }] },
        { tStartMs: 5800, dDurationMs: 3500, segs: [{ utf8: '第二个想法开始并圆满结束。' }] },
      ],
    };

    const rows = segmentByCueBoundaries(origAsr, 'en', true);
    expect(rows).toHaveLength(2);
    expect(rows[0].cueStartsMs).toEqual([1000, 3000]);
    expect(rows[1].cueStartsMs).toEqual([5500, 7500]);

    const aligned = alignTranslatedJson3(translatedAsr, rows, 'zh-Hans');
    expect(aligned[rows[0].id]).toBe('第一句语音到这里结束。');
    expect(aligned[rows[1].id]).toBe('第二个想法开始并圆满结束。');
  });

  it('uses exact tStartMs matching when >= 70% match and falls back only leftover unmatched cues to overlap', () => {
    const orig: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 1800, segs: [{ utf8: 'One.' }] },
        { tStartMs: 3000, dDurationMs: 1800, segs: [{ utf8: 'Two.' }] },
        { tStartMs: 5000, dDurationMs: 1800, segs: [{ utf8: 'Three.' }] },
        { tStartMs: 7000, dDurationMs: 1800, segs: [{ utf8: 'Four.' }] },
      ],
    };

    // 3 out of 4 match within ±60ms (75% >= 70%); 4th is shifted by 200ms and falls back by overlap
    const translated: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 1800, segs: [{ utf8: '一。' }] },
        { tStartMs: 3010, dDurationMs: 1800, segs: [{ utf8: '二。' }] },
        { tStartMs: 4990, dDurationMs: 1800, segs: [{ utf8: '三。' }] },
        { tStartMs: 7200, dDurationMs: 1500, segs: [{ utf8: '四。' }] },
      ],
    };

    const rows = segmentByCueBoundaries(orig, 'en');
    const aligned = alignTranslatedJson3(translated, rows, 'zh-Hans');
    expect(aligned.s_0).toBe('一。');
    expect(aligned.s_1).toBe('二。');
    expect(aligned.s_2).toBe('三。');
    expect(aligned.s_3).toBe('四。');
  });

  it('switches segmentation strategy based solely on translationSource (youtube vs llm/chrome)', () => {
    const raw: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: 'Sentence A ends. Sentence B starts' }] },
        { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: 'and finishes here.' }] },
      ],
    };

    const ytRows = segmentSubtitles(raw, 'en', 'youtube');
    const llmRows = segmentSubtitles(raw, 'en', 'llm');
    const chromeRows = segmentSubtitles(raw, 'en', 'chrome');
    const directSentenceRows = segmentIntoSentences(raw, 'en');

    // YouTube mode: cue-boundary segmentation keeps Event 0 intact and never merges manual events
    expect(ytRows).toHaveLength(2);
    expect(ytRows[0].text).toBe('Sentence A ends. Sentence B starts');
    expect(ytRows[0].cueStartsMs).toEqual([1000]);
    expect(ytRows[1].text).toBe('and finishes here.');
    expect(ytRows[1].cueStartsMs).toEqual([4000]);

    // LLM & Chrome modes: splits internal '.' inside Event 0 while keeping Event 1 as its own manual block
    expect(llmRows).toEqual(directSentenceRows);
    expect(chromeRows).toEqual(directSentenceRows);
    expect(llmRows).toHaveLength(3);
    expect(llmRows[0].text).toBe('Sentence A ends.');
    expect(llmRows[1].text).toBe('Sentence B starts');
    expect(llmRows[2].text).toBe('and finishes here.');
    expect(llmRows[0].cueStartsMs).toBeUndefined();
  });

  it('still supports overlap alignment for plain Sentence[] without cueStartsMs', () => {
    const sentences: Sentence[] = [
      { id: 's_0', index: 0, start: 0, end: 4, text: 'Welcome to this channel.' },
      { id: 's_1', index: 1, start: 4, end: 8, text: 'Today we build a Chrome extension.' },
      { id: 's_2', index: 2, start: 8.5, end: 12, text: 'Let us get started.' },
    ];

    const translated: Json3Response = {
      events: [
        { tStartMs: 100, dDurationMs: 1900, segs: [{ utf8: '欢迎来到' }] },
        { tStartMs: 2000, dDurationMs: 2100, segs: [{ utf8: '这个频道。' }] },
        { tStartMs: 4100, dDurationMs: 3800, segs: [{ utf8: '今天我们来开发一个Chrome扩展。' }] },
        { tStartMs: 8600, dDurationMs: 3000, segs: [{ utf8: '让我们开始吧。' }] },
      ],
    };

    const aligned = alignTranslatedJson3(translated, sentences, 'zh-Hans');
    expect(aligned.s_0).toBe('欢迎来到这个频道。');
    expect(aligned.s_1).toBe('今天我们来开发一个Chrome扩展。');
    expect(aligned.s_2).toBe('让我们开始吧。');
  });
});
