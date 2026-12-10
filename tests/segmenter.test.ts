import { describe, expect, it } from 'vitest';
import { SEGMENTATION_VERSION } from '../src/shared/constants';
import { buildTranslationCacheKey } from '../src/shared/hash';
import {
  findActiveSentenceIndex,
  formatTimestamp,
  segmentByCueBoundaries,
  segmentIntoSentences,
  segmentSubtitles,
  tokenizeSentence,
} from '../src/shared/segmenter';
import type { Json3Response } from '../src/shared/types';

describe('segmentIntoSentences', () => {
  it('merges fragmented ASR cues into punctuated sentences with accurate timestamps', () => {
    const asr: Json3Response = {
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 2500,
          segs: [
            { utf8: 'Hello', tOffsetMs: 0 },
            { utf8: ' everyone,', tOffsetMs: 400 },
            { utf8: ' welcome', tOffsetMs: 900 },
            { utf8: ' back.', tOffsetMs: 1500 },
          ],
        },
        {
          tStartMs: 3600,
          dDurationMs: 2200,
          segs: [
            { utf8: 'Today', tOffsetMs: 0 },
            { utf8: ' we', tOffsetMs: 500 },
            { utf8: ' are', tOffsetMs: 900 },
          ],
        },
        {
          tStartMs: 5800,
          dDurationMs: 2000,
          segs: [
            { utf8: 'going', tOffsetMs: 0 },
            { utf8: ' to', tOffsetMs: 400 },
            { utf8: ' test', tOffsetMs: 800 },
            { utf8: ' this!', tOffsetMs: 1300 },
          ],
        },
      ],
    };

    const sentences = segmentIntoSentences(asr, 'en');
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toMatchObject({
      id: 's_0',
      start: 1,
      text: 'Hello everyone, welcome back.',
    });
    expect(sentences[1]).toMatchObject({
      id: 's_1',
      start: 3.6,
      text: 'Today we are going to test this!',
    });
  });

  it('does not split on abbreviations or decimal numbers', () => {
    const manual: Json3Response = {
      events: [
        {
          tStartMs: 0,
          dDurationMs: 5000,
          segs: [{ utf8: 'Dr. Smith measured 3.14 meters in the U.S. lab. Then he left.' }],
        },
      ],
    };

    const sentences = segmentIntoSentences(manual, 'en');
    expect(sentences).toHaveLength(2);
    expect(sentences[0].text).toBe('Dr. Smith measured 3.14 meters in the U.S. lab.');
    expect(sentences[1].text).toBe('Then he left.');
  });

  it('caps unpunctuated ASR streams by loose duration and word limit (15 words / 7s)', () => {
    const events = Array.from({ length: 45 }, (_, i) => ({
      tStartMs: i * 800,
      dDurationMs: 750,
      segs: [{ utf8: `word${i}` }],
    }));

    const sentences = segmentIntoSentences({ events }, 'en');
    expect(sentences.length).toBeGreaterThanOrEqual(5);
    for (const s of sentences) {
      expect(s.end - s.start).toBeLessThanOrEqual(7);
      expect(s.text.split(/\s+/).length).toBeLessThanOrEqual(15);
    }

    // Fast unpunctuated stream hits the 15-word cap before the 7s cap
    const fastEvents = Array.from({ length: 36 }, (_, i) => ({
      tStartMs: i * 180,
      dDurationMs: 160,
      segs: [{ utf8: `tok${i}` }],
    }));
    const fastSentences = segmentIntoSentences({ events: fastEvents }, 'en');
    expect(fastSentences.length).toBeGreaterThanOrEqual(3);
    for (const s of fastSentences) {
      expect(s.end - s.start).toBeLessThanOrEqual(7);
      expect(s.text.split(/\s+/).length).toBeLessThanOrEqual(15);
    }
  });

  it('breaks unpunctuated ASR streams naturally on word pauses with varying row lengths', () => {
    // Intra-event tOffsetMs pauses after word 4 ("morning") and word 11 ("yesterday")
    const segs = [
      { utf8: 'Good', tOffsetMs: 0 },
      { utf8: ' morning', tOffsetMs: 220 },
      { utf8: ' everyone', tOffsetMs: 520 },
      { utf8: ' here', tOffsetMs: 850 },
      // ~0.95s pause before next phrase
      { utf8: 'today', tOffsetMs: 1850 },
      { utf8: ' we', tOffsetMs: 2150 },
      { utf8: ' are', tOffsetMs: 2350 },
      { utf8: ' going', tOffsetMs: 2600 },
      { utf8: ' to', tOffsetMs: 2880 },
      { utf8: ' talk', tOffsetMs: 3080 },
      { utf8: ' about', tOffsetMs: 3350 },
      // ~1.0s pause before next phrase
      { utf8: 'how', tOffsetMs: 4400 },
      { utf8: ' people', tOffsetMs: 4650 },
      { utf8: ' procrastinate', tOffsetMs: 4950 },
      { utf8: ' on', tOffsetMs: 5500 },
      { utf8: ' big', tOffsetMs: 5720 },
      { utf8: ' projects', tOffsetMs: 5980 },
    ];
    const asr: Json3Response = {
      events: [{ tStartMs: 1000, dDurationMs: 6500, segs }],
    };

    const rows = segmentIntoSentences(asr, 'en');
    expect(rows).toHaveLength(3);
    expect(rows[0].text).toBe('Good morning everyone here');
    expect(rows[1].text).toBe('today we are going to talk about');
    expect(rows[2].text).toBe('how people procrastinate on big projects');
    // Lengths naturally vary (4, 7, 6) rather than fixed equal-size chunks
    expect(rows.map((r) => r.text.split(/\s+/).length)).toEqual([4, 7, 6]);
  });

  it('splits a long ASR sentence at a comma instead of cutting mid-phrase', () => {
    const words = [
      'After',
      'we',
      'finished',
      'the',
      'long',
      'morning',
      'meeting,',
      'everyone',
      'walked',
      'down',
      'to',
      'the',
      'new',
      'coffee',
      'shop.',
    ];
    const asr: Json3Response = {
      events: [
        {
          tStartMs: 0,
          dDurationMs: 4500,
          segs: words.map((w, i) => ({ utf8: i === 0 ? w : ` ${w}`, tOffsetMs: i * 280 })),
        },
      ],
    };

    const sentences = segmentIntoSentences(asr, 'en');
    expect(sentences).toHaveLength(2);
    expect(sentences[0].text).toBe('After we finished the long morning meeting,');
    expect(sentences[1].text).toBe('everyone walked down to the new coffee shop.');
    for (const s of sentences) {
      expect(s.text.split(/\s+/).length).toBeLessThanOrEqual(15);
      expect(s.end - s.start).toBeLessThanOrEqual(7);
    }
  });

  it('splits a long ASR sentence before a conjunction when no eligible comma exists', () => {
    const words = [
      'We',
      'waited',
      'outside',
      'the',
      'crowded',
      'train',
      'station',
      'for',
      'twenty',
      'minutes',
      'because',
      'the',
      'last',
      'express',
      'train',
      'had',
      'already',
      'left.',
    ];
    const asr: Json3Response = {
      events: [
        {
          tStartMs: 1000,
          dDurationMs: 5600,
          segs: words.map((w, i) => ({ utf8: i === 0 ? w : ` ${w}`, tOffsetMs: i * 300 })),
        },
      ],
    };

    const sentences = segmentIntoSentences(asr, 'en');
    expect(sentences).toHaveLength(2);
    expect(sentences[0].text).toBe('We waited outside the crowded train station for twenty minutes');
    expect(sentences[1].text).toBe('because the last express train had already left.');
    for (const s of sentences) {
      expect(s.text.split(/\s+/).length).toBeLessThanOrEqual(15);
      expect(s.end - s.start).toBeLessThanOrEqual(7);
    }
  });

  it('splits the real ASR example naturally without breaking after a 3-word opener', () => {
    const words = [
      'To',
      'be',
      'honest,',
      'I',
      'had',
      'no',
      'idea',
      'where',
      'we',
      'were',
      'going',
      'when',
      'we',
      'got',
      'in',
      'the',
      'car.',
    ];
    const asr: Json3Response = {
      events: [
        {
          tStartMs: 72000,
          dDurationMs: 5000,
          segs: words.map((w, i) => ({ utf8: i === 0 ? w : ` ${w}`, tOffsetMs: i * 280 })),
        },
      ],
    };

    const sentences = segmentIntoSentences(asr, 'en');
    expect(sentences).toHaveLength(2);
    expect(sentences[0].text).not.toBe('To be honest,');
    expect(
      sentences[1].text.startsWith('where ') || sentences[1].text.startsWith('when '),
    ).toBe(true);
    expect(sentences.map((s) => s.text).join(' ')).toBe(
      'To be honest, I had no idea where we were going when we got in the car.',
    );
    for (const s of sentences) {
      expect(s.text.split(/\s+/).length).toBeLessThanOrEqual(15);
      expect(s.end - s.start).toBeLessThanOrEqual(7);
    }
  });

  it('matches Language Reactor natural manual segmentation on TED arj7oStGLkU excerpt', () => {
    // Real first 20 manual events from TED talk arj7oStGLkU ("Inside the mind of a master procrastinator")
    const tedExcerpt: Json3Response = {
      events: [
        { tStartMs: 12645, dDurationMs: 1370, segs: [{ utf8: 'So in college,' }] },
        { tStartMs: 15349, dDurationMs: 1564, segs: [{ utf8: 'I was a government major,' }] },
        { tStartMs: 16937, dDurationMs: 2462, segs: [{ utf8: 'which means I had to write\na lot of papers.' }] },
        { tStartMs: 19423, dDurationMs: 2048, segs: [{ utf8: 'Now, when a normal student writes a paper,' }] },
        { tStartMs: 21495, dDurationMs: 2373, segs: [{ utf8: 'they might spread the work out\na little like this.' }] },
        { tStartMs: 23892, dDurationMs: 1151, segs: [{ utf8: 'So, you know --' }] },
        { tStartMs: 25067, dDurationMs: 1657, segs: [{ utf8: '(Laughter)' }] },
        { tStartMs: 26748, dDurationMs: 1827, segs: [{ utf8: 'you get started maybe a little slowly,' }] },
        { tStartMs: 28599, dDurationMs: 1968, segs: [{ utf8: 'but you get enough done in the first week' }] },
        { tStartMs: 30591, dDurationMs: 1831, segs: [{ utf8: 'that, with some heavier days later on,' }] },
        { tStartMs: 32446, dDurationMs: 2157, segs: [{ utf8: 'everything gets done, things stay civil.' }] },
        { tStartMs: 34627, dDurationMs: 1202, segs: [{ utf8: '(Laughter)' }] },
        { tStartMs: 35853, dDurationMs: 2271, segs: [{ utf8: 'And I would want to do that like that.' }] },
        { tStartMs: 38148, dDurationMs: 1194, segs: [{ utf8: 'That would be the plan.' }] },
        { tStartMs: 39366, dDurationMs: 2490, segs: [{ utf8: 'I would have it all ready to go,' }] },
        { tStartMs: 41880, dDurationMs: 2494, segs: [{ utf8: 'but then, actually, the paper\nwould come along,' }] },
        { tStartMs: 44398, dDurationMs: 1941, segs: [{ utf8: 'and then I would kind of do this.' }] },
        { tStartMs: 46363, dDurationMs: 2370, segs: [{ utf8: '(Laughter)' }] },
        { tStartMs: 48757, dDurationMs: 2143, segs: [{ utf8: 'And that would happen every single paper.' }] },
        { tStartMs: 51638, dDurationMs: 3882, segs: [{ utf8: 'But then came my 90-page senior thesis,' }] },
      ],
    };

    const expectedTed20 = [
      'So in college,',
      'I was a government major,',
      'which means I had to write a lot of papers.',
      'Now, when a normal student writes a paper,',
      'they might spread the work out a little like this.',
      'So, you know --',
      '(Laughter)',
      'you get started maybe a little slowly,',
      'but you get enough done in the first week',
      'that, with some heavier days later on,',
      'everything gets done, things stay civil.',
      '(Laughter)',
      'And I would want to do that like that.',
      'That would be the plan.',
      'I would have it all ready to go,',
      'but then, actually, the paper would come along,',
      'and then I would kind of do this.',
      '(Laughter)',
      'And that would happen every single paper.',
      'But then came my 90-page senior thesis,',
    ];

    // LLM / Chrome mode: joins display-wrap \n into space, never merges adjacent blocks or (Laughter)
    const llmRows = segmentIntoSentences(tedExcerpt, 'en', false);
    expect(llmRows).toHaveLength(20);
    expect(llmRows.map((r) => r.text)).toEqual(expectedTed20);
    expect(llmRows.filter((r) => r.text === '(Laughter)')).toHaveLength(3);
    for (const r of llmRows) {
      expect(r.text.split(/\s+/).length).toBeLessThanOrEqual(12);
    }

    // YouTube auto-translate mode: identical 20 rows with 1:1 cueStartsMs for tlang alignment
    const ytRows = segmentByCueBoundaries(tedExcerpt, 'en', false);
    expect(ytRows).toHaveLength(20);
    expect(ytRows.map((r) => r.text)).toEqual(expectedTed20);
    expect(ytRows[0].cueStartsMs).toEqual([12645]);
    expect(ytRows[6].cueStartsMs).toEqual([25067]);
  });

  it('splits manual caption newlines only on speaker-change markers ("- " or ">>") with proportional timing', () => {
    const manualDialogue: Json3Response = {
      events: [
        { tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: '- Are you ready?\n- Yes, let us go.' }] },
        {
          tStartMs: 4200,
          dDurationMs: 4000,
          segs: [{ utf8: '>> Host: Welcome back\n>> Guest: Happy to be here' }],
        },
        {
          tStartMs: 8400,
          dDurationMs: 2500,
          segs: [{ utf8: 'Ordinary display wrap\nstays in one row.' }],
        },
      ],
    };

    const rows = segmentIntoSentences(manualDialogue, 'en', false);
    expect(rows.map((r) => r.text)).toEqual([
      '- Are you ready?',
      '- Yes, let us go.',
      '>> Host: Welcome back',
      '>> Guest: Happy to be here',
      'Ordinary display wrap stays in one row.',
    ]);
    // Proportional timing on speaker-change split [1.0, 4.0]
    expect(rows[0].start).toBe(1);
    expect(rows[1].end).toBe(4);
    expect(rows[0].end).toBeCloseTo(rows[1].start, 2);
    expect(rows[0].end).toBeGreaterThan(2.0);
    expect(rows[0].end).toBeLessThan(3.0);
  });

  it('splits an oversized manual caption event (> 20 words or > 8s) with proportional timing', () => {
    const manualText =
      'This single manual caption block has far more than twenty words packed into one continuous line, so it needs to be split cleanly at the comma.';
    const manual: Json3Response = {
      events: [
        {
          tStartMs: 10000,
          dDurationMs: 10000,
          segs: [{ utf8: manualText }],
        },
      ],
    };

    const sentences = segmentIntoSentences(manual, 'en');
    expect(sentences).toHaveLength(2);
    expect(sentences[0].text).toBe(
      'This single manual caption block has far more than twenty words packed into one continuous line,',
    );
    expect(sentences[1].text).toBe('so it needs to be split cleanly at the comma.');

    // Verify proportional timing across [10s, 20s]
    expect(sentences[0].start).toBe(10);
    expect(sentences[1].end).toBe(20);
    expect(sentences[0].end).toBeGreaterThan(15.5);
    expect(sentences[0].end).toBeLessThan(18.0);
    expect(sentences[1].start).toBeCloseTo(sentences[0].end, 2);

    for (const s of sentences) {
      expect(s.text.split(/\s+/).length).toBeLessThanOrEqual(20);
      expect(s.end - s.start).toBeLessThanOrEqual(8);
    }
  });

  it('avoids 1-2 word orphan rows in ASR while keeping short manual lines and annotations standalone', () => {
    // 16-word ASR sentence (> 15 cap): earlier comma avoids leaving "and left." (2 words) as an orphan tail
    const commaWords = [
      'I',
      'went',
      'down',
      'to',
      'the',
      'corner',
      'store,',
      'bought',
      'some',
      'fresh',
      'fruit',
      'and',
      'green',
      'vegetables,',
      'and',
      'left.',
    ];
    const commaAsr: Json3Response = {
      events: [
        {
          tStartMs: 0,
          dDurationMs: 4800,
          segs: commaWords.map((w, i) => ({ utf8: i === 0 ? w : ` ${w}`, tOffsetMs: i * 280 })),
        },
      ],
    };
    const commaRows = segmentIntoSentences(commaAsr, 'en');
    expect(commaRows).toHaveLength(2);
    expect(commaRows[0].text).toBe('I went down to the corner store,');
    expect(commaRows[1].text).toBe('bought some fresh fruit and green vegetables, and left.');
    for (const r of commaRows) {
      expect(r.text.split(/\s+/).length).toBeGreaterThanOrEqual(3);
      expect(r.text.split(/\s+/).length).toBeLessThanOrEqual(15);
    }

    // Hard-cut 16-word unpunctuated ASR sentence rebalances so "dog." is not a 1-word orphan
    const plainWords = [
      'The',
      'quick',
      'brown',
      'fox',
      'jumped',
      'high',
      'over',
      'the',
      'very',
      'lazy',
      'tired',
      'brown',
      'sleeping',
      'gentle',
      'old',
      'dog.',
    ];
    const plainAsr: Json3Response = {
      events: [
        {
          tStartMs: 0,
          dDurationMs: 4800,
          segs: plainWords.map((w, i) => ({ utf8: i === 0 ? w : ` ${w}`, tOffsetMs: i * 280 })),
        },
      ],
    };
    const plainRows = segmentIntoSentences(plainAsr, 'en');
    expect(plainRows).toHaveLength(2);
    for (const r of plainRows) {
      expect(r.text.split(/\s+/).length).toBeGreaterThanOrEqual(3);
      expect(r.text.split(/\s+/).length).toBeLessThanOrEqual(15);
    }

    // Manual short lines & stage annotations like (Applause) remain standalone
    const manualAnnotations: Json3Response = {
      events: [
        { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi.' }] },
        { tStartMs: 1100, dDurationMs: 1200, segs: [{ utf8: '(Applause)' }] },
        { tStartMs: 2400, dDurationMs: 1500, segs: [{ utf8: 'Welcome back.' }] },
      ],
    };
    const distinctRows = segmentIntoSentences(manualAnnotations, 'en');
    expect(distinctRows.map((r) => r.text)).toEqual(['Hi.', '(Applause)', 'Welcome back.']);
  });

  it('caps oversized CJK manual captions (> 36 chars or > 8s) and prefers CJK clause punctuation', () => {
    const zh: Json3Response = {
      events: [
        {
          tStartMs: 0,
          dDurationMs: 10000,
          segs: [
            {
              utf8: '今天天气真的非常好，我们一起去市中心的大公园里慢慢散步，顺便再去路边新开的店买一杯热咖啡吧。',
            },
          ],
        },
      ],
    };
    const rows = segmentIntoSentences(zh, 'zh-Hans');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].text.endsWith('，')).toBe(true);
    for (const r of rows) {
      expect(r.text.replace(/\s+/g, '').length).toBeLessThanOrEqual(36);
      expect(r.end - r.start).toBeLessThanOrEqual(8);
    }
  });

  it('in cue-boundary mode never splits an event, keeps manual cues unmerged, and breaks ASR at clause boundaries', () => {
    // ASR cue-boundary mode: prefer comma at event boundary over hard-cutting mid-phrase
    const commaAsrEvents: Json3Response = {
      events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'When we arrived at the central station,' }] },
        { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: 'we suddenly saw the late express train' }] },
        { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: 'pulling away quickly from the far platform.' }] },
      ],
    };
    const commaRows = segmentByCueBoundaries(commaAsrEvents, 'en', true);
    expect(commaRows).toHaveLength(2);
    expect(commaRows[0].text).toBe('When we arrived at the central station,');
    expect(commaRows[0].cueStartsMs).toEqual([0]);
    expect(commaRows[1].text).toBe(
      'we suddenly saw the late express train pulling away quickly from the far platform.',
    );
    expect(commaRows[1].cueStartsMs).toEqual([2000, 4000]);

    // ASR cue-boundary mode: prefer conjunction at event boundary when exceeding 15-word cap
    const conjAsrEvents: Json3Response = {
      events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'I honestly had no real idea at all' }] },
        { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: 'where all of us were going' }] },
        { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: 'inside that noisy old red car.' }] },
      ],
    };
    const conjRows = segmentByCueBoundaries(conjAsrEvents, 'en', true);
    expect(conjRows).toHaveLength(2);
    expect(conjRows[0].text).toBe('I honestly had no real idea at all');
    expect(conjRows[0].cueStartsMs).toEqual([0]);
    expect(conjRows[1].text).toBe('where all of us were going inside that noisy old red car.');
    expect(conjRows[1].cueStartsMs).toEqual([2000, 4000]);

    // Manual cue-boundary mode: never merges adjacent manual events and never splits oversized events
    const singleLong =
      'This single caption event has way more than twenty words in one block, and it must stay completely intact in YouTube cue-boundary mode.';
    const oversized: Json3Response = {
      events: [
        { tStartMs: 0, dDurationMs: 9000, segs: [{ utf8: singleLong }] },
        { tStartMs: 9200, dDurationMs: 1200, segs: [{ utf8: 'So in college,' }] },
        { tStartMs: 10500, dDurationMs: 1500, segs: [{ utf8: '(Laughter)' }] },
      ],
    };
    const oversizedRows = segmentByCueBoundaries(oversized, 'en', false);
    expect(oversizedRows).toHaveLength(3);
    expect(oversizedRows[0].text).toBe(singleLong);
    expect(oversizedRows[0].cueStartsMs).toEqual([0]);
    expect(oversizedRows[1].text).toBe('So in college,');
    expect(oversizedRows[1].cueStartsMs).toEqual([9200]);
    expect(oversizedRows[2].text).toBe('(Laughter)');
    expect(oversizedRows[2].cueStartsMs).toEqual([10500]);
  });

  it('tokenizes English and Japanese cleanly with Intl.Segmenter', () => {
    const enTokens = tokenizeSentence('We should never give up!', 'en');
    const enWords = enTokens.filter((t) => t.isWord).map((t) => t.text);
    expect(enWords).toEqual(['We', 'should', 'never', 'give', 'up']);

    const jaTokens = tokenizeSentence('今日はいい天気ですね。', 'ja');
    const jaWords = jaTokens.filter((t) => t.isWord).map((t) => t.text);
    expect(jaWords.length).toBeGreaterThanOrEqual(4);
  });

  it('finds active sentence index and formats timestamps', () => {
    const sentences = [
      { id: 's_0', index: 0, start: 2, end: 5, text: 'A' },
      { id: 's_1', index: 1, start: 5.5, end: 9, text: 'B' },
      { id: 's_2', index: 2, start: 10, end: 14, text: 'C' },
    ];
    expect(findActiveSentenceIndex(sentences, 0.5)).toBe(-1);
    expect(findActiveSentenceIndex(sentences, 2.1)).toBe(0);
    expect(findActiveSentenceIndex(sentences, 7.2)).toBe(1);
    expect(findActiveSentenceIndex(sentences, 12.0)).toBe(2);

    expect(formatTimestamp(65)).toBe('1:05');
    expect(formatTimestamp(3661)).toBe('1:01:01');
  });

  it('routes ASR tracks to sentence segmentation even when translationSource is youtube (SRluyg698u4 excerpt)', () => {
    // Punctuated ASR events from Luke's English Podcast (SRluyg698u4), where cue boundaries fall mid-sentence
    const punctuatedAsr: Json3Response = {
      events: [
        {
          tStartMs: 80,
          dDurationMs: 3200,
          segs: [
            { utf8: 'Hello' },
            { utf8: ' listeners,', tOffsetMs: 240 },
            { utf8: ' welcome', tOffsetMs: 720 },
            { utf8: ' to', tOffsetMs: 880 },
            { utf8: ' this', tOffsetMs: 1040 },
            { utf8: ' new', tOffsetMs: 1200 },
          ],
        },
        { tStartMs: 1429, dDurationMs: 1851, segs: [{ utf8: '\n' }], aAppend: 1 },
        {
          tStartMs: 1439,
          dDurationMs: 4241,
          segs: [
            { utf8: 'episode.' },
            { utf8: ' Uh,', tOffsetMs: 481 },
            { utf8: ' this', tOffsetMs: 720 },
            { utf8: ' one', tOffsetMs: 881 },
            { utf8: ' is', tOffsetMs: 1041 },
            { utf8: ' called', tOffsetMs: 1201 },
            { utf8: ' How', tOffsetMs: 1441 },
            { utf8: ' to', tOffsetMs: 1681 },
          ],
        },
        { tStartMs: 3270, dDurationMs: 2410, segs: [{ utf8: '\n' }], aAppend: 1 },
        {
          tStartMs: 3280,
          dDurationMs: 5120,
          segs: [
            { utf8: 'Learn' },
            { utf8: ' English', tOffsetMs: 240 },
            { utf8: ' with', tOffsetMs: 480 },
            { utf8: ' my', tOffsetMs: 800 },
            { utf8: ' podcast.', tOffsetMs: 1039 },
            { utf8: ' People', tOffsetMs: 2080 },
          ],
        },
        { tStartMs: 5670, dDurationMs: 2730, segs: [{ utf8: '\n' }], aAppend: 1 },
        {
          tStartMs: 5680,
          dDurationMs: 4500,
          segs: [
            { utf8: 'keep' },
            { utf8: ' asking', tOffsetMs: 240 },
            { utf8: ' how', tOffsetMs: 520 },
            { utf8: ' they', tOffsetMs: 760 },
            { utf8: ' can', tOffsetMs: 960 },
            { utf8: ' learn', tOffsetMs: 1200 },
            { utf8: ' English', tOffsetMs: 1520 },
            { utf8: ' with', tOffsetMs: 1840 },
            { utf8: ' my', tOffsetMs: 2080 },
            { utf8: ' podcast.', tOffsetMs: 2320 },
          ],
        },
      ],
    };

    const ytModeRows = segmentSubtitles(punctuatedAsr, 'en', 'youtube', 'asr');
    const chromeModeRows = segmentSubtitles(punctuatedAsr, 'en', 'chrome', 'asr');

    expect(ytModeRows).toEqual(chromeModeRows);
    expect(ytModeRows.map((r) => r.text)).toEqual([
      'Hello listeners, welcome to this new episode.',
      'Uh, this one is called How to Learn English with my podcast.',
      'People keep asking how they can learn English with my podcast.',
    ]);
    for (const r of ytModeRows) {
      // Never crosses a sentence-ending period inside a row
      expect(r.text).not.toMatch(/[.?!]\s+\S/);
      expect(r.text.split(/\s+/).length).toBeLessThanOrEqual(15);
      expect(r.end - r.start).toBeLessThanOrEqual(7);
      expect(r.cueStartsMs).toBeUndefined();
    }
  });

  it('versions translation cache keys with SEGMENTATION_VERSION = 3 so old caches are not hit', () => {
    expect(SEGMENTATION_VERSION).toBe(3);
    const key = buildTranslationCacheKey('vid123', 'en_asr_.en', 'zh-Hans', 'gpt-4o-mini');
    const oldFormatKey = 'tr::vid123::en_asr_.en::zh-Hans::gpt-4o-mini';
    const v2Key = 'tr::seg2::vid123::en_asr_.en::zh-Hans::gpt-4o-mini';

    expect(key).toContain(`seg${SEGMENTATION_VERSION}`);
    expect(key).toBe('tr::seg3::vid123::en_asr_.en::zh-Hans::gpt-4o-mini');
    expect(key).not.toBe(oldFormatKey);
    expect(key).not.toBe(v2Key);
  });
});
