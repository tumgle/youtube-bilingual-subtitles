import { describe, expect, it } from 'vitest';
import { clampOverlayBottomPercent, findStrictSentenceAtTime } from '../src/content/overlay';
import type { Sentence } from '../src/shared/types';

const sentences: Sentence[] = [
  { id: 's_0', index: 0, start: 2.0, end: 5.0, text: 'First sentence.' },
  { id: 's_1', index: 1, start: 8.0, end: 11.5, text: 'Second sentence.' },
];

describe('B1: Video overlay strict sentence visibility & position clamping', () => {
  it('returns active sentence inside [start, end] and null during inter-sentence gaps', () => {
    expect(findStrictSentenceAtTime(sentences, 0.5)).toBeNull();
    expect(findStrictSentenceAtTime(sentences, 2.5)?.id).toBe('s_0');
    expect(findStrictSentenceAtTime(sentences, 6.2)).toBeNull(); // gap between 5.0 and 8.0 -> hide overlay!
    expect(findStrictSentenceAtTime(sentences, 9.0)?.id).toBe('s_1');
    expect(findStrictSentenceAtTime(sentences, 13.0)).toBeNull();
  });

  it('clamps overlay bottom percentage to safe visible bounds [4, 75]', () => {
    expect(clampOverlayBottomPercent(-10)).toBe(4);
    expect(clampOverlayBottomPercent(8)).toBe(8);
    expect(clampOverlayBottomPercent(42.6)).toBe(43);
    expect(clampOverlayBottomPercent(95)).toBe(75);
    expect(clampOverlayBottomPercent(Number.NaN)).toBe(8);
  });
});
