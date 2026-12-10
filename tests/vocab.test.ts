import { describe, expect, it } from 'vitest';
import { buildVocabKey } from '../src/shared/hash';
import type { VocabItem } from '../src/shared/types';
import {
  buildVideoJumpUrl,
  exportVocabToAnkiTsv,
  exportVocabToCsv,
  filterVocabItems,
  matchesSavedVocab,
  neutralizeFormulaInjection,
} from '../src/shared/vocab';

const sampleItems: VocabItem[] = [
  {
    key: buildVocabKey('bank', 'We walked along the river bank.'),
    word: 'bank',
    wordLower: 'bank',
    phonetic: '/bæŋk/',
    pos: 'n.',
    meaning: 'n. 银行；河岸',
    contextMeaning: '河岸（河流旁的岸边）',
    sentence: 'We walked along the river bank.',
    translation: '我们沿着河岸散步。',
    videoId: 'M7lc1UVf-VE',
    videoTitle: 'River Walk, Part "1"',
    startTime: 42.8,
    createdAt: Date.UTC(2026, 11, 10, 8, 30, 0),
    source: 'llm',
  },
  {
    key: buildVocabKey('=cmd', 'Formula +test\nwith "quotes", comma\tand tab'),
    word: '=cmd',
    wordLower: '=cmd',
    meaning: '+SUM(A1:A2)\n-danger\n@handle',
    sentence: 'Formula +test\nwith "quotes", comma\tand tab',
    translation: '-译文测试',
    videoId: 'jNQXAC9IVRw',
    videoTitle: '@Title',
    startTime: 12.1,
    createdAt: Date.UTC(2026, 11, 10, 9, 0, 0),
    source: 'offline',
  },
];

describe('B2: Vocabulary book matching, keys, search, and jump links', () => {
  it('matches inflected forms against saved lemmas (went -> go, studies -> study)', () => {
    const saved = new Set(['go', 'study', 'give up']);
    expect(matchesSavedVocab('went', saved)).toBe(true);
    expect(matchesSavedVocab('Going', saved)).toBe(true);
    expect(matchesSavedVocab('goes', saved)).toBe(true);
    expect(matchesSavedVocab('studies', saved)).toBe(true);
    expect(matchesSavedVocab('studied', saved)).toBe(true);
    expect(matchesSavedVocab('apple', saved)).toBe(false);
  });

  it('produces distinct keys for the same word in different sentences', () => {
    const k1 = buildVocabKey('bank', 'We walked along the river bank.');
    const k2 = buildVocabKey('Bank', 'She opened a bank account.');
    expect(k1).not.toBe(k2);
    expect(k1.startsWith('bank::')).toBe(true);
    expect(k2.startsWith('bank::')).toBe(true);
  });

  it('filters vocabulary entries across word, meaning, sentence, and video title', () => {
    expect(filterVocabItems(sampleItems, '河岸')).toHaveLength(1);
    expect(filterVocabItems(sampleItems, 'river')).toHaveLength(1);
    expect(filterVocabItems(sampleItems, 'quotes')).toHaveLength(1);
    expect(filterVocabItems(sampleItems, '')).toHaveLength(2);
    expect(filterVocabItems(sampleItems, 'nonexistent')).toHaveLength(0);
  });

  it('builds exact YouTube jump URL with floored seconds', () => {
    expect(buildVideoJumpUrl('M7lc1UVf-VE', 42.8)).toBe(
      'https://www.youtube.com/watch?v=M7lc1UVf-VE&t=42s',
    );
  });
});

describe('B2: CSV (Excel) and Anki TSV export with escaping & formula-injection protection', () => {
  it('neutralizes leading =, +, -, @ characters', () => {
    expect(neutralizeFormulaInjection('=1+1')).toBe("'=1+1");
    expect(neutralizeFormulaInjection('+SUM(A1)')).toBe("'+SUM(A1)");
    expect(neutralizeFormulaInjection('-10')).toBe("'-10");
    expect(neutralizeFormulaInjection('@user')).toBe("'@user");
    expect(neutralizeFormulaInjection('normal')).toBe('normal');
  });

  it('exports UTF-8 BOM CSV with proper RFC-4180 escaping and formula neutralization', () => {
    const csv = exportVocabToCsv(sampleItems);

    // Must start with UTF-8 BOM for Excel Chinese support
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const body = csv.slice(1);
    const firstLine = body.split('\r\n')[0];
    expect(firstLine).toBe('单词,原形,音标,词性,释义,例句,例句译文,视频标题,视频链接,收藏时间');

    // Escapes commas and double quotes cleanly
    expect(body).toContain('"River Walk, Part ""1"""');
    expect(body).toContain('https://www.youtube.com/watch?v=M7lc1UVf-VE&t=42s');

    // Formula-injection cells start with leading apostrophe
    expect(body).toContain("'=cmd,");
    expect(body).toContain("'+SUM(A1:A2)");
    expect(body).toContain("'-译文测试");
    expect(body).toContain("'@Title");
    // Escapes quotes & newlines in sentence cell
    expect(body).toContain('"Formula +test\nwith ""quotes"", comma\tand tab"');
  });

  it('exports 2-column Anki TSV without broken lines or unescaped tabs', () => {
    const tsv = exportVocabToAnkiTsv(sampleItems);
    const lines = tsv.split('\n');
    expect(lines).toHaveLength(2);

    for (const line of lines) {
      const cols = line.split('\t');
      expect(cols).toHaveLength(2); // strictly Front \t Back
    }

    const [front0, back0] = lines[0].split('\t');
    expect(front0).toBe('bank<br>We walked along the river bank.');
    expect(back0).toContain('/bæŋk/ n.');
    expect(back0).toContain('语境：河岸（河流旁的岸边）');
    expect(back0).toContain('我们沿着河岸散步。');
    expect(back0).toContain('https://www.youtube.com/watch?v=M7lc1UVf-VE&t=42s');

    const [front1, back1] = lines[1].split('\t');
    expect(front1.startsWith("'=cmd<br>")).toBe(true);
    expect(front1).not.toContain('\t');
    expect(back1).toContain("'+SUM(A1:A2)");
  });
});
