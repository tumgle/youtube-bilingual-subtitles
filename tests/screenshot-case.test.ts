import { describe, expect, it } from 'vitest';
import { segmentByCueBoundaries } from '../src/shared/segmenter';
import { alignTranslatedJson3 } from '../src/shared/aligner';

// Reproduces the user's screenshot: ASR cue boundary falls after "Okay," mid-sentence.
const words = (startMs: number, ws: string[], stepMs = 300) =>
  ws.map((w, i) => ({ utf8: i === 0 ? w : ` ${w}`, tOffsetMs: i * stepMs }));

const original = {
  events: [
    { tStartMs: 72000, dDurationMs: 5000, segs: words(72000, ['To', 'be', 'honest,', 'I', 'had', 'no', 'idea', 'where', 'we', 'were', 'going', 'when', 'we', 'got', 'in', 'the', 'car.', 'Okay,']) },
    { tStartMs: 77200, dDurationMs: 3500, segs: words(77200, ['now', "we're", 'going', 'to', 'play', 'it', 'again', 'and', 'just', 'copy', 'me.']) },
  ],
};
const translated = {
  events: [
    { tStartMs: 72000, dDurationMs: 5000, segs: [{ utf8: '说实话，我们上车的时候，我根本不知道我们要去哪里。好了' }] },
    { tStartMs: 77200, dDurationMs: 3500, segs: [{ utf8: '，现在我们再来一遍，你只要跟着我做就行' }] },
  ],
};

describe('screenshot case: YT auto-translate on ASR track', () => {
  it('keeps each translated cue with the row containing its original cue', () => {
    const rows = segmentByCueBoundaries(original as never, 'en');
    const map = alignTranslatedJson3(translated as never, rows, 'zh-Hans');
    const out = rows.map((r) => [r.text, map[r.id]]);
    console.log(JSON.stringify(out, null, 1));
    const okayRow = rows.find((r) => r.text.includes('Okay'))!;
    expect(map[okayRow.id]).toContain('好了');
    const nowRow = rows.find((r) => r.text.includes('copy me'))!;
    expect(map[nowRow.id]).toContain('再来一遍');
    // No row should mix "好了" with a row that doesn't contain "Okay"
    for (const r of rows) {
      if (map[r.id]?.includes('好了')) expect(r.text).toContain('Okay');
    }
  });
});
