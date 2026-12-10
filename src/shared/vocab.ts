import { generateLemmaCandidates } from './lemmatizer';
import type { VocabItem } from './types';

/**
 * Returns true if `tokenText` (or any of its lemmatized base forms, e.g. went -> go,
 * studies -> study) exists in the saved vocabulary word/lemma set.
 */
export function matchesSavedVocab(
  tokenText: string,
  savedWords: ReadonlySet<string>,
): boolean {
  if (savedWords.size === 0 || !tokenText) return false;
  const candidates = generateLemmaCandidates(tokenText);
  for (const c of candidates) {
    if (savedWords.has(c)) return true;
  }
  return false;
}

export function buildVideoJumpUrl(videoId: string, startTimeSec: number): string {
  const sec = Math.max(0, Math.floor(startTimeSec));
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${sec}s`;
}

export function filterVocabItems(items: VocabItem[], rawQuery: string): VocabItem[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return items;
  return items.filter((it) => {
    const haystack = [
      it.word,
      it.lemma || '',
      it.meaning,
      it.contextMeaning || '',
      it.sentence,
      it.translation,
      it.videoTitle,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Neutralize spreadsheet formula injection: cells starting with =, +, -, or @ get a leading apostrophe.
 */
export function neutralizeFormulaInjection(value: string): string {
  if (!value) return '';
  if (/^[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

function escapeCsvCell(raw: string): string {
  const safe = neutralizeFormulaInjection(raw);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatMeaningForExport(item: VocabItem): string {
  if (item.contextMeaning && item.meaning && item.contextMeaning !== item.meaning) {
    return `语境：${item.contextMeaning}\n常用：${item.meaning}`;
  }
  return item.contextMeaning || item.meaning || '';
}

function formatIsoTime(ts: number): string {
  try {
    return new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
  } catch {
    return '';
  }
}

/**
 * Export vocabulary items to RFC-4180 CSV with UTF-8 BOM (opens cleanly in Excel without mojibake).
 * Columns: 单词,原形,音标,词性,释义,例句,例句译文,视频标题,视频链接,收藏时间
 */
export function exportVocabToCsv(items: VocabItem[]): string {
  const headers = [
    '单词',
    '原形',
    '音标',
    '词性',
    '释义',
    '例句',
    '例句译文',
    '视频标题',
    '视频链接',
    '收藏时间',
  ];

  const rows: string[] = [headers.map(escapeCsvCell).join(',')];

  for (const item of items) {
    const cols = [
      item.word,
      item.lemma || '',
      item.phonetic || '',
      item.pos || '',
      formatMeaningForExport(item),
      item.sentence,
      item.translation,
      item.videoTitle,
      buildVideoJumpUrl(item.videoId, item.startTime),
      formatIsoTime(item.createdAt),
    ];
    rows.push(cols.map(escapeCsvCell).join(','));
  }

  return '\uFEFF' + rows.join('\r\n');
}

function escapeTsvCell(raw: string): string {
  const safe = neutralizeFormulaInjection(raw);
  return safe
    .replace(/\t/g, ' ')
    .replace(/\r?\n/g, '<br>')
    .trim();
}

/**
 * Export vocabulary items to Anki-importable 2-column TSV:
 * - Front: 单词 + 例句
 * - Back: 音标、释义、例句译文、视频链接
 */
export function exportVocabToAnkiTsv(items: VocabItem[]): string {
  const lines: string[] = [];

  for (const item of items) {
    const frontParts = [item.word];
    if (item.sentence) frontParts.push(item.sentence);
    const front = escapeTsvCell(frontParts.join('\n'));

    const backParts: string[] = [];
    const headerLine = [item.phonetic || '', item.pos || ''].filter(Boolean).join(' ');
    if (headerLine) backParts.push(headerLine);
    const meaning = formatMeaningForExport(item);
    if (meaning) backParts.push(meaning);
    if (item.translation) backParts.push(item.translation);
    backParts.push(buildVideoJumpUrl(item.videoId, item.startTime));
    const back = escapeTsvCell(backParts.join('\n'));

    lines.push(`${front}\t${back}`);
  }

  return lines.join('\n');
}
