import {
  ASR_CLAUSE_FLUSH_CJK_CHARS,
  ASR_CLAUSE_FLUSH_WORDS,
  ASR_MAX_CJK_CHARS,
  ASR_MAX_DURATION_SEC,
  ASR_MAX_WORDS,
  ASR_MICRO_PAUSE_GAP_SEC,
  ASR_MIN_PAUSE_CJK_CHARS,
  ASR_MIN_PAUSE_WORDS,
  ASR_PAUSE_GAP_SEC,
  MANUAL_MAX_CJK_CHARS,
  MANUAL_MAX_DURATION_SEC,
  MANUAL_MAX_WORDS,
  MAX_ORPHAN_CJK_CHARS,
  MAX_ORPHAN_WORDS,
  MIN_CLAUSE_BREAK_CJK_CHARS,
  MIN_CLAUSE_BREAK_WORDS,
  SILENCE_GAP_SEC,
} from './constants';
import type { Json3Response, Sentence, TranslationSource, WordToken } from './types';

export interface TimedPiece {
  text: string;
  start: number; // seconds
  end: number; // seconds
  /** True when `end` was synthetically stretched to the next ASR word's tOffsetMs. */
  inferredEndFromNextOffset?: boolean;
}

interface RowCap {
  maxDurationSec: number;
  maxWords: number;
  maxCjkChars: number;
}

const MANUAL_CAP: RowCap = {
  maxDurationSec: MANUAL_MAX_DURATION_SEC,
  maxWords: MANUAL_MAX_WORDS,
  maxCjkChars: MANUAL_MAX_CJK_CHARS,
};

const ASR_CAP: RowCap = {
  maxDurationSec: ASR_MAX_DURATION_SEC,
  maxWords: ASR_MAX_WORDS,
  maxCjkChars: ASR_MAX_CJK_CHARS,
};

export interface EventCue {
  tStartMs: number;
  start: number; // seconds
  end: number; // seconds
  text: string;
}

const ABBREVIATIONS = new Set([
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'prof.',
  'sr.',
  'jr.',
  'st.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'fig.',
  'no.',
  'vol.',
  'inc.',
  'ltd.',
  'co.',
  'corp.',
  'u.s.',
  'u.k.',
  'u.s.a.',
  'a.m.',
  'p.m.',
  'ph.d.',
  'm.d.',
  'b.c.',
  'a.d.',
  'jan.',
  'feb.',
  'mar.',
  'apr.',
  'aug.',
  'sep.',
  'sept.',
  'oct.',
  'nov.',
  'dec.',
]);

const CJK_LANG_RE = /^(zh|ja|ko|th|lo|km|my)/i;
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const SENTENCE_END_PUNCT_RE = /[.?!。？！]$/;
const CLAUSE_PUNCT_RE = /[,;，；、:：—–]$/;
const LEADING_CLOSING_PUNCT_RE = /^[,.;:?!。，、；：？！)\]}]/;
const STAGE_ANNOTATION_RE =
  /^(?:\([^)]{1,40}\)|\[[^\]]{1,40}\]|（[^）]{1,40}）|【[^】]{1,40}】|♪[^♪]{1,60}♪)$/;
const SPEAKER_CHANGE_LINE_RE = /^(?:-\s+|>>)/;
const CLAUSE_STARTERS = new Set([
  'and',
  'but',
  'so',
  'because',
  'when',
  'while',
  'if',
  'which',
  'that',
  'who',
  'where',
  'then',
  'or',
  'although',
  'though',
  'until',
  'since',
  'after',
  'before',
]);

export function isCjkLanguage(langCode: string): boolean {
  return CJK_LANG_RE.test(langCode || '');
}

export function isAnnotationText(text: string): boolean {
  return STAGE_ANNOTATION_RE.test(text.trim());
}

/**
 * Detect whether a json3 payload comes from an auto-generated (ASR) track
 * when explicit track.kind is not passed by the caller.
 */
export function isAsrJson3(data: Json3Response): boolean {
  const events = data.events ?? [];
  let nonEmptyEvents = 0;
  let totalWords = 0;
  let totalCjkChars = 0;
  let hasNewline = false;
  let hasSentencePunct = false;
  let hasAnnotation = false;

  for (const ev of events) {
    if (!ev || typeof ev.tStartMs !== 'number') continue;
    if (ev.aAppend === 1) return true;
    if (!Array.isArray(ev.segs) || ev.segs.length === 0) continue;

    for (const seg of ev.segs) {
      if (typeof seg.tOffsetMs === 'number' && seg.tOffsetMs > 0) return true;
      if (typeof seg.acAsrConf === 'number') return true;
    }

    const rawText = decodeHtmlEntities(ev.segs.map((s) => s.utf8 ?? '').join('')).replace(
      /\u200b/g,
      '',
    );
    const trimmed = rawText.trim();
    if (!trimmed) continue;

    nonEmptyEvents++;
    if (/\r?\n/.test(trimmed)) hasNewline = true;
    if (/[.?!。？！]/.test(trimmed)) hasSentencePunct = true;
    if (isAnnotationText(trimmed)) hasAnnotation = true;

    const cleaned = trimmed.replace(/\s+/g, ' ');
    totalWords += cleaned.split(/\s+/).length;
    totalCjkChars += cleaned.replace(/\s+/g, '').length;
  }

  // Fallback for synthetic unpunctuated word-by-word streams without explicit tOffsetMs
  if (nonEmptyEvents >= 6 && !hasNewline && !hasSentencePunct && !hasAnnotation) {
    const avgWords = totalWords / nonEmptyEvents;
    const avgChars = totalCjkChars / nonEmptyEvents;
    if (avgWords <= 1.5 || avgChars <= 2.5) {
      return true;
    }
  }

  return false;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ');
}

function cleanCueText(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/\r?\n/g, ' ')
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Flatten YouTube json3 events into fine-grained timed pieces (preserving word-level tOffsetMs when available).
 */
export function extractTimedPieces(data: Json3Response): TimedPiece[] {
  const events = data.events ?? [];
  const pieces: TimedPiece[] = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs) || ev.segs.length === 0) {
      continue;
    }

    const eventStartMs = ev.tStartMs;
    let nextEventStartMs: number | undefined;
    for (let j = i + 1; j < events.length; j++) {
      const next = events[j];
      if (next && typeof next.tStartMs === 'number' && Array.isArray(next.segs) && next.segs.length > 0) {
        nextEventStartMs = next.tStartMs;
        break;
      }
    }

    const rawDurationMs = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 2500;
    const eventEndMs =
      nextEventStartMs !== undefined && nextEventStartMs > eventStartMs
        ? Math.min(eventStartMs + rawDurationMs, nextEventStartMs + 250)
        : eventStartMs + rawDurationMs;

    const validSegs = ev.segs.filter((s) => typeof s.utf8 === 'string' && s.utf8.length > 0);
    if (validSegs.length === 0) continue;

    // Check if segs have explicit tOffsetMs timings (typical of ASR json3)
    const hasWordOffsets = validSegs.some((s) => typeof s.tOffsetMs === 'number' && s.tOffsetMs > 0);

    if (hasWordOffsets) {
      for (let k = 0; k < validSegs.length; k++) {
        const seg = validSegs[k];
        const text = cleanCueText(seg.utf8 ?? '');
        if (!text.trim()) continue;

        const segStartMs = eventStartMs + (typeof seg.tOffsetMs === 'number' ? seg.tOffsetMs : 0);
        let segEndMs = eventEndMs;
        let inferredEndFromNextOffset = false;
        for (let m = k + 1; m < validSegs.length; m++) {
          const nextSeg = validSegs[m];
          if (typeof nextSeg.tOffsetMs === 'number') {
            segEndMs = Math.max(segStartMs + 60, eventStartMs + nextSeg.tOffsetMs);
            inferredEndFromNextOffset = true;
            break;
          }
        }
        pieces.push({
          text,
          start: segStartMs / 1000,
          end: Math.max(segStartMs / 1000 + 0.05, segEndMs / 1000),
          ...(inferredEndFromNextOffset ? { inferredEndFromNextOffset: true } : {}),
        });
      }
    } else {
      const combined = cleanCueText(validSegs.map((s) => s.utf8 ?? '').join(''));
      if (!combined.trim()) continue;
      pieces.push({
        text: combined,
        start: eventStartMs / 1000,
        end: Math.max(eventStartMs / 1000 + 0.05, eventEndMs / 1000),
      });
    }
  }

  return pieces;
}

/**
 * Extract whole YouTube json3 events as indivisible cues (never splits inside an event).
 */
export function extractEventCues(data: Json3Response): EventCue[] {
  const events = data.events ?? [];
  const cues: EventCue[] = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs) || ev.segs.length === 0) {
      continue;
    }

    const rawText = ev.segs.map((s) => s.utf8 ?? '').join('');
    const cleaned = cleanCueText(rawText).trim();
    if (!cleaned) continue;

    const eventStartMs = ev.tStartMs;
    let nextEventStartMs: number | undefined;
    for (let j = i + 1; j < events.length; j++) {
      const next = events[j];
      if (next && typeof next.tStartMs === 'number' && Array.isArray(next.segs) && next.segs.length > 0) {
        const nextText = cleanCueText(next.segs.map((s) => s.utf8 ?? '').join('')).trim();
        if (nextText) {
          nextEventStartMs = next.tStartMs;
          break;
        }
      }
    }

    const rawDurationMs = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 2500;
    const eventEndMs =
      nextEventStartMs !== undefined && nextEventStartMs > eventStartMs
        ? Math.min(eventStartMs + rawDurationMs, nextEventStartMs + 250)
        : eventStartMs + rawDurationMs;

    cues.push({
      tStartMs: eventStartMs,
      start: eventStartMs / 1000,
      end: Math.max(eventStartMs / 1000 + 0.05, eventEndMs / 1000),
      text: cleaned,
    });
  }

  return cues;
}

/**
 * Split a single timed piece into sub-pieces if it contains internal sentence boundaries
 * (common in manual subtitles where one caption block has two sentences).
 */
function splitPieceByInternalPunctuation(piece: TimedPiece): TimedPiece[] {
  const text = piece.text.trim();
  if (!text) return [];

  // Find candidate split indices right after sentence-ending punctuation
  const splitPoints: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '.' && ch !== '?' && ch !== '!' && ch !== '。' && ch !== '？' && ch !== '！') {
      continue;
    }
    // Consume consecutive closing quotes/brackets or repeated punctuation (e.g. "?!", "...")
    let endIdx = i;
    while (
      endIdx + 1 < text.length &&
      /[.?!。？！"'”’)\]]/.test(text[endIdx + 1])
    ) {
      endIdx++;
    }

    const isCjkPunct = ch === '。' || ch === '？' || ch === '！';
    const nextChar = text[endIdx + 1];

    // If at very end of piece, handled by caller
    if (nextChar === undefined) {
      i = endIdx;
      continue;
    }

    if (!isCjkPunct) {
      // Must be followed by whitespace for Western punctuation
      if (!/\s/.test(nextChar)) {
        i = endIdx;
        continue;
      }
      if (ch === '.' && isFalsePeriod(text.slice(0, endIdx + 1), text.slice(endIdx + 1))) {
        i = endIdx;
        continue;
      }
    }

    splitPoints.push(endIdx + 1);
    i = endIdx;
  }

  if (splitPoints.length === 0) {
    return [piece];
  }

  const parts: string[] = [];
  let prev = 0;
  for (const pt of splitPoints) {
    const sub = text.slice(prev, pt).trim();
    if (sub) parts.push(sub);
    prev = pt;
  }
  const tail = text.slice(prev).trim();
  if (tail) parts.push(tail);

  if (parts.length <= 1) return [piece];

  const totalLen = parts.reduce((sum, p) => sum + p.length, 0) || 1;
  const dur = Math.max(0.05, piece.end - piece.start);
  let cursor = piece.start;
  return parts.map((part, idx) => {
    const frac = part.length / totalLen;
    const partStart = cursor;
    const partEnd = idx === parts.length - 1 ? piece.end : cursor + dur * frac;
    cursor = partEnd;
    return { text: part, start: partStart, end: partEnd };
  });
}

function isFalsePeriod(beforeWithDot: string, afterText: string): boolean {
  const trimmed = beforeWithDot.trimEnd();
  // Ellipsis followed by lowercase continuation (e.g., "well... I think" vs "wait... and then")
  if (trimmed.endsWith('...') && /^\s+[a-z]/.test(afterText)) {
    return true;
  }
  // Check last word token (include apostrophes so possessives like "L's." are not mistaken for initials)
  const match = trimmed.match(/([A-Za-z0-9.'’]+)$/);
  if (!match) return false;
  const token = match[1].toLowerCase();
  if (ABBREVIATIONS.has(token)) return true;
  // Single capital letter initial like "J." in "J. K. Rowling"
  if (/^[a-z]\.$/.test(token)) return true;
  // Decimal or version number like "3." followed by digits
  if (/^\d+\.$/.test(token) && /^\d/.test(afterText)) return true;
  return false;
}

function endsSentence(text: string): boolean {
  const trimmed = text.trimEnd().replace(/["'”’)\]]+$/, '');
  if (!trimmed) return false;
  if (/[。？！?!]$/.test(trimmed)) return true;
  if (trimmed.endsWith('.')) {
    if (trimmed.endsWith('...')) return false;
    return !isFalsePeriod(trimmed, '');
  }
  return false;
}

function appendText(base: string, addition: string, cjk: boolean): string {
  const a = base.trimEnd();
  const b = addition.trimStart();
  if (!a) return b;
  if (!b) return a;
  // No space before punctuation
  if (/^[,.;:?!。，、；：？！)\]}'"”’]/.test(b)) {
    return a + b;
  }
  // No space between CJK chars
  if (cjk || (CJK_CHAR_RE.test(a[a.length - 1]) && CJK_CHAR_RE.test(b[0]))) {
    return a + b;
  }
  // No extra space after opening quotes/brackets
  if (/[([{"“‘]$/.test(a)) {
    return a + b;
  }
  return `${a} ${b}`;
}

function countLengthUnits(text: string, cjk: boolean): { words: number; cjkChars: number } {
  if (cjk) {
    const cjkChars = text.replace(/\s+/g, '').length;
    return { words: Math.ceil(cjkChars / 2), cjkChars };
  }
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { words, cjkChars: text.length };
}

function endsWithClausePunct(text: string): boolean {
  const trimmed = text.trimEnd().replace(/["'”’)\]]+$/, '');
  if (!trimmed) return false;
  return CLAUSE_PUNCT_RE.test(trimmed) || /(?:--|\s-)$/.test(trimmed) || trimmed === '-';
}

function startsWithClauseStarter(text: string): boolean {
  const match = text.trimStart().match(/^([A-Za-z']+)/);
  if (!match) return false;
  return CLAUSE_STARTERS.has(match[1].toLowerCase());
}

function hasMinClauseLength(words: number, cjkChars: number, cjk: boolean): boolean {
  return cjk ? cjkChars >= MIN_CLAUSE_BREAK_CJK_CHARS : words >= MIN_CLAUSE_BREAK_WORDS;
}

function isTinyUnits(words: number, cjkChars: number, cjk: boolean): boolean {
  return cjk
    ? cjkChars > 0 && cjkChars <= MAX_ORPHAN_CJK_CHARS
    : words > 0 && words <= MAX_ORPHAN_WORDS;
}

function exceedsCap(
  duration: number,
  words: number,
  cjkChars: number,
  cjk: boolean,
  cap: RowCap = ASR_CAP,
): boolean {
  return (
    duration > cap.maxDurationSec + 1e-6 ||
    (cjk ? cjkChars > cap.maxCjkChars : words > cap.maxWords)
  );
}

function splitPartsWithProportionalTiming(
  parts: string[],
  start: number,
  end: number,
): TimedPiece[] {
  const totalLen = parts.reduce((sum, p) => sum + p.length, 0) || 1;
  const safeDur = Math.max(0.05, end - start);
  let cursor = start;
  return parts.map((part, idx) => {
    const frac = part.length / totalLen;
    const partStart = cursor;
    const partEnd = idx === parts.length - 1 ? end : cursor + safeDur * frac;
    cursor = partEnd;
    return { text: part, start: partStart, end: partEnd };
  });
}

/**
 * Extract manual caption events:
 * - Treats ordinary internal `\n` as a display line wrap (joined cleanly into one block, like LR).
 * - Splits on internal `\n` only when the next line starts with a speaker-change marker (`"- "` or `">>"`),
 *   allocating timestamps proportionally by character length.
 */
function extractManualPieces(data: Json3Response, cjk: boolean): TimedPiece[] {
  const events = data.events ?? [];
  const pieces: TimedPiece[] = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev.tStartMs !== 'number' || !Array.isArray(ev.segs) || ev.segs.length === 0) {
      continue;
    }

    const rawText = decodeHtmlEntities(ev.segs.map((s) => s.utf8 ?? '').join('')).replace(
      /\u200b/g,
      '',
    );
    const lines = rawText
      .split(/\r?\n+/)
      .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const groups: string[] = [lines[0]];
    for (let k = 1; k < lines.length; k++) {
      const line = lines[k];
      if (SPEAKER_CHANGE_LINE_RE.test(line)) {
        groups.push(line);
      } else {
        groups[groups.length - 1] = appendText(groups[groups.length - 1], line, cjk);
      }
    }

    const eventStartMs = ev.tStartMs;
    let nextEventStartMs: number | undefined;
    for (let j = i + 1; j < events.length; j++) {
      const next = events[j];
      if (next && typeof next.tStartMs === 'number' && Array.isArray(next.segs) && next.segs.length > 0) {
        const nextText = cleanCueText(next.segs.map((s) => s.utf8 ?? '').join('')).trim();
        if (nextText) {
          nextEventStartMs = next.tStartMs;
          break;
        }
      }
    }

    const rawDurationMs = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 2500;
    const eventEndMs =
      nextEventStartMs !== undefined && nextEventStartMs > eventStartMs
        ? Math.min(eventStartMs + rawDurationMs, nextEventStartMs + 250)
        : eventStartMs + rawDurationMs;

    const start = eventStartMs / 1000;
    const end = Math.max(start + 0.05, eventEndMs / 1000);

    if (groups.length === 1) {
      pieces.push({ text: groups[0], start, end });
    } else {
      pieces.push(...splitPartsWithProportionalTiming(groups, start, end));
    }
  }

  return pieces;
}

/**
 * Compute the speech pause (seconds) between two consecutive timed items.
 * For ASR word pieces whose `end` was synthetically extended to the next word's `tOffsetMs`,
 * also infer pause duration from word-onset delta minus estimated spoken duration.
 */
function computePauseGapSec(prev: TimedPiece, next: TimedPiece): number {
  const explicitGap = next.start - prev.end;
  if (!prev.inferredEndFromNextOffset) {
    return Math.max(0, explicitGap);
  }
  const prevLen = prev.text.trim().length;
  const estimatedSpeechSec = Math.min(0.65, Math.max(0.18, prevLen * 0.055));
  const onsetGap = next.start - prev.start - estimatedSpeechSec;
  return Math.max(0, explicitGap, onsetGap);
}

/**
 * Split a single oversized piece (e.g. a long manual caption event with no word offsets)
 * into word/token pieces with timing proportional to character length.
 * Used only in sentence mode (`segmentIntoSentences`), never in cue-boundary mode.
 */
function splitOversizedPiece(piece: TimedPiece, cjk: boolean, cap: RowCap): TimedPiece[] {
  const text = piece.text.trim();
  if (!text) return [];
  const dur = piece.end - piece.start;
  const { words, cjkChars } = countLengthUnits(text, cjk);
  if (!exceedsCap(dur, words, cjkChars, cjk, cap)) {
    return [piece];
  }

  let parts: string[];
  if (cjk) {
    const rawTokens =
      text.match(
        /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]|[^\s\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g,
      ) ?? [];
    parts = [];
    for (const tok of rawTokens) {
      if (parts.length > 0 && /^[,.;:?!。，、；：？！—–\-)\]}'"”’]+$/.test(tok)) {
        parts[parts.length - 1] += tok;
      } else {
        parts.push(tok);
      }
    }
  } else {
    parts = text.split(/\s+/).filter(Boolean);
  }

  if (parts.length <= 1) return [piece];

  return splitPartsWithProportionalTiming(parts, piece.start, piece.end);
}

interface MeasuredSpan {
  text: string;
  start: number;
  end: number;
  duration: number;
  words: number;
  cjkChars: number;
}

function measureItems<T extends TimedPiece>(items: readonly T[], cjk: boolean): MeasuredSpan {
  if (items.length === 0) {
    return { text: '', start: 0, end: 0, duration: 0, words: 0, cjkChars: 0 };
  }
  let text = '';
  const start = items[0].start;
  let end = items[0].end;
  for (const item of items) {
    text = appendText(text, item.text, cjk);
    if (item.end > end) end = item.end;
  }
  const { words, cjkChars } = countLengthUnits(text, cjk);
  return {
    text,
    start,
    end,
    duration: end - start,
    words,
    cjkChars,
  };
}

function inspectTailToBoundary<T extends TimedPiece>(
  buf: readonly T[],
  splitIdx: number,
  allItems: readonly T[],
  currentIdx: number,
  cjk: boolean,
  cap: RowCap,
  respectPauseGap = true,
): { tiny: boolean; fitsCap: boolean } {
  if (currentIdx >= allItems.length) {
    const rem = buf.slice(splitIdx);
    if (rem.length === 0) return { tiny: false, fitsCap: true };
    const remSpan = measureItems(rem, cjk);
    return {
      tiny: isTinyUnits(remSpan.words, remSpan.cjkChars, cjk),
      fitsCap: !exceedsCap(remSpan.duration, remSpan.words, remSpan.cjkChars, cjk, cap),
    };
  }

  const tail: T[] = [...buf.slice(splitIdx), allItems[currentIdx]];
  let tailSpan = measureItems(tail, cjk);

  if (exceedsCap(tailSpan.duration, tailSpan.words, tailSpan.cjkChars, cjk, cap)) {
    return { tiny: false, fitsCap: false };
  }

  let reachedBoundary = endsSentence(tailSpan.text) || isAnnotationText(tailSpan.text);
  if (!reachedBoundary) {
    for (let j = currentIdx + 1; j < allItems.length; j++) {
      const next = allItems[j];
      if (isAnnotationText(next.text)) {
        reachedBoundary = true;
        break;
      }
      const prev = tail[tail.length - 1];
      const pauseGap = computePauseGapSec(prev, next);
      const hasEnoughForSilence = cjk ? tailSpan.cjkChars >= 4 : tailSpan.words >= 2;
      if (pauseGap >= SILENCE_GAP_SEC && hasEnoughForSilence) {
        reachedBoundary = true;
        break;
      }
      if (respectPauseGap) {
        const hasEnoughForPause = cjk
          ? tailSpan.cjkChars >= ASR_MIN_PAUSE_CJK_CHARS
          : tailSpan.words >= ASR_MIN_PAUSE_WORDS;
        if (pauseGap >= ASR_PAUSE_GAP_SEC && hasEnoughForPause) {
          reachedBoundary = true;
          break;
        }
      }
      tail.push(next);
      tailSpan = measureItems(tail, cjk);
      if (exceedsCap(tailSpan.duration, tailSpan.words, tailSpan.cjkChars, cjk, cap)) {
        return { tiny: false, fitsCap: false };
      }
      if (endsSentence(tailSpan.text)) {
        reachedBoundary = true;
        break;
      }
    }
    if (!reachedBoundary) {
      reachedBoundary = true;
    }
  }

  return {
    tiny: reachedBoundary && isTinyUnits(tailSpan.words, tailSpan.cjkChars, cjk),
    fitsCap: true,
  };
}

/**
 * When adding `allItems[currentIdx]` to `buf` would exceed `cap`,
 * look back through `buf` (including the boundary right before `allItems[currentIdx]`)
 * for the latest natural break point:
 *   1. clause punctuation (, ; : dash) once left has >= ~5 words
 *   2. natural micro-pause between words/cues (when `usePauseBreaks` is true) once left has >= 4 words
 *   3. before a conjunction / clause starter once left has >= ~5 words
 *   4. hard cut at cap (rebalancing 1-2 words back if that avoids a tiny orphan tail)
 */
function findLookbackSplitIndex<T extends TimedPiece>(
  buf: readonly T[],
  allItems: readonly T[],
  currentIdx: number,
  cjk: boolean,
  cap: RowCap,
  usePauseBreaks = true,
): number {
  const clausePunctCandidates: number[] = [];
  const pauseCandidates: Array<{ idx: number; gap: number }> = [];
  const conjunctionCandidates: number[] = [];

  for (let splitIdx = buf.length; splitIdx >= 1; splitIdx--) {
    const leftSpan = measureItems(buf.slice(0, splitIdx), cjk);
    const hasMinForPause = cjk ? leftSpan.cjkChars >= 8 : leftSpan.words >= 4;
    const hasMinForClause = hasMinClauseLength(leftSpan.words, leftSpan.cjkChars, cjk);
    if (!hasMinForPause && !hasMinForClause) {
      break;
    }

    if (splitIdx < buf.length) {
      const rightSpan = measureItems([...buf.slice(splitIdx), allItems[currentIdx]], cjk);
      if (exceedsCap(rightSpan.duration, rightSpan.words, rightSpan.cjkChars, cjk, cap)) {
        break;
      }
    }

    const nextItem = splitIdx < buf.length ? buf[splitIdx] : allItems[currentIdx];
    const nextText = nextItem.text;
    if (LEADING_CLOSING_PUNCT_RE.test(nextText.trimStart())) {
      continue;
    }

    if (hasMinForClause && endsWithClausePunct(buf[splitIdx - 1].text)) {
      clausePunctCandidates.push(splitIdx);
    }
    if (usePauseBreaks && hasMinForPause) {
      const gap = computePauseGapSec(buf[splitIdx - 1], nextItem);
      if (gap >= ASR_MICRO_PAUSE_GAP_SEC) {
        pauseCandidates.push({ idx: splitIdx, gap });
      }
    }
    if (hasMinForClause && !cjk && startsWithClauseStarter(nextText)) {
      conjunctionCandidates.push(splitIdx);
    }
  }

  // Prefer clause punctuation, then clearest micro-pause, then conjunction, avoiding tiny orphan tails
  for (const idx of clausePunctCandidates) {
    if (!inspectTailToBoundary(buf, idx, allItems, currentIdx, cjk, cap, usePauseBreaks).tiny) {
      return idx;
    }
  }
  if (pauseCandidates.length > 0) {
    pauseCandidates.sort((a, b) => b.gap - a.gap || b.idx - a.idx);
    for (const cand of pauseCandidates) {
      if (!inspectTailToBoundary(buf, cand.idx, allItems, currentIdx, cjk, cap, usePauseBreaks).tiny) {
        return cand.idx;
      }
    }
  }
  for (const idx of conjunctionCandidates) {
    if (!inspectTailToBoundary(buf, idx, allItems, currentIdx, cjk, cap, usePauseBreaks).tiny) {
      return idx;
    }
  }
  if (clausePunctCandidates.length > 0) {
    return clausePunctCandidates[0];
  }
  if (pauseCandidates.length > 0) {
    return pauseCandidates[0].idx;
  }
  if (conjunctionCandidates.length > 0) {
    return conjunctionCandidates[0];
  }

  // Priority (d): hard cut at cap; if that would leave a 1-2 word orphan tail before a boundary,
  // shift back minimally so neither side is a tiny fragment.
  const hardTail = inspectTailToBoundary(buf, buf.length, allItems, currentIdx, cjk, cap, usePauseBreaks);
  if (hardTail.tiny) {
    for (let splitIdx = buf.length - 1; splitIdx >= 1; splitIdx--) {
      const leftSpan = measureItems(buf.slice(0, splitIdx), cjk);
      if (isTinyUnits(leftSpan.words, leftSpan.cjkChars, cjk)) {
        break;
      }
      const nextText = buf[splitIdx].text;
      if (LEADING_CLOSING_PUNCT_RE.test(nextText.trimStart())) {
        continue;
      }
      const rightImmediateSpan = measureItems([...buf.slice(splitIdx), allItems[currentIdx]], cjk);
      if (exceedsCap(rightImmediateSpan.duration, rightImmediateSpan.words, rightImmediateSpan.cjkChars, cjk, cap)) {
        break;
      }
      const tail = inspectTailToBoundary(buf, splitIdx, allItems, currentIdx, cjk, cap, usePauseBreaks);
      if (!tail.tiny && tail.fitsCap) {
        return splitIdx;
      }
    }
  }

  return buf.length;
}

/**
 * Avoid leaving tiny fragments (1-2 words / <= 4 CJK chars) as their own row in ASR streams
 * when merging with an adjacent row stays within cap and does not cross sentence ends,
 * speech pauses, or stage annotations like (Laughter).
 */
function mergeTinyOrphanRows(rows: Sentence[], cjk: boolean, cap: RowCap = ASR_CAP): Sentence[] {
  if (rows.length <= 1) return rows;

  const result: Sentence[] = rows.map((r) =>
    r.cueStartsMs ? { ...r, cueStartsMs: [...r.cueStartsMs] } : { ...r },
  );

  const canMerge = (a: Sentence, b: Sentence): boolean => {
    if (isAnnotationText(a.text) || isAnnotationText(b.text)) return false;
    if (endsSentence(a.text)) return false;
    if (b.start - a.end >= ASR_PAUSE_GAP_SEC) return false;
    const mergedText = appendText(a.text, b.text, cjk);
    const mergedDur = Math.max(a.end, b.end) - a.start;
    const { words, cjkChars } = countLengthUnits(mergedText, cjk);
    return !exceedsCap(mergedDur, words, cjkChars, cjk, cap);
  };

  const mergePair = (a: Sentence, b: Sentence): Sentence => ({
    id: a.id,
    index: a.index,
    start: a.start,
    end: Number(Math.max(a.end, b.end).toFixed(3)),
    text: appendText(a.text, b.text, cjk).replace(/\s+/g, ' ').trim(),
    ...(a.cueStartsMs && b.cueStartsMs
      ? { cueStartsMs: [...a.cueStartsMs, ...b.cueStartsMs] }
      : {}),
  });

  let i = 0;
  while (i < result.length) {
    const cur = result[i];
    if (isAnnotationText(cur.text)) {
      i++;
      continue;
    }
    const units = countLengthUnits(cur.text, cjk);
    if (!isTinyUnits(units.words, units.cjkChars, cjk)) {
      i++;
      continue;
    }

    const canPrev = i > 0 && canMerge(result[i - 1], cur);
    const canNext = i + 1 < result.length && canMerge(cur, result[i + 1]);

    if (canPrev && canNext) {
      const preferNext =
        !endsSentence(cur.text) &&
        endsWithClausePunct(result[i - 1].text) &&
        !endsWithClausePunct(cur.text);

      if (preferNext) {
        result[i] = mergePair(cur, result[i + 1]);
        result.splice(i + 1, 1);
      } else {
        result[i - 1] = mergePair(result[i - 1], cur);
        result.splice(i, 1);
        i = Math.max(0, i - 1);
      }
    } else if (canPrev) {
      result[i - 1] = mergePair(result[i - 1], cur);
      result.splice(i, 1);
      i = Math.max(0, i - 1);
    } else if (canNext) {
      result[i] = mergePair(cur, result[i + 1]);
      result.splice(i + 1, 1);
    } else {
      i++;
    }
  }

  for (let idx = 0; idx < result.length; idx++) {
    result[idx].id = `s_${idx}`;
    result[idx].index = idx;
  }

  return result;
}

function fixOverlappingTimestamps(rows: Sentence[]): void {
  for (let i = 0; i < rows.length - 1; i++) {
    if (rows[i].end > rows[i + 1].start) {
      rows[i].end = Math.max(rows[i].start + 0.05, rows[i + 1].start);
    }
  }
}

/**
 * Segment an array of fine-grained TimedPieces using pause-aware and punctuation-aware breaks
 * with a loose upper bound `cap`. Used for ASR streams and for splitting a single oversized manual cue.
 */
function segmentPiecesNaturally(
  pieces: TimedPiece[],
  cjk: boolean,
  cap: RowCap,
  usePauseBreaks: boolean,
): Sentence[] {
  if (pieces.length === 0) return [];

  const sentences: Sentence[] = [];
  let buf: TimedPiece[] = [];

  const flushItems = (items: TimedPiece[]) => {
    if (items.length === 0) return;
    const span = measureItems(items, cjk);
    const cleaned = span.text.replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const idx = sentences.length;
    sentences.push({
      id: `s_${idx}`,
      index: idx,
      start: Number(span.start.toFixed(3)),
      end: Number(Math.max(span.start + 0.1, span.end).toFixed(3)),
      text: cleaned,
    });
  };

  const flush = () => {
    flushItems(buf);
    buf = [];
  };

  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];

    // Standalone stage annotations like (Laughter), (Applause), [Music] always get their own row
    if (isAnnotationText(piece.text)) {
      flush();
      flushItems([piece]);
      continue;
    }

    // Detect long silence gap or natural ASR speech pause before appending this piece
    if (buf.length > 0 && !LEADING_CLOSING_PUNCT_RE.test(piece.text.trimStart())) {
      const curSpan = measureItems(buf, cjk);
      const pauseGap = computePauseGapSec(buf[buf.length - 1], piece);
      const hasEnoughForSilence = cjk ? curSpan.cjkChars >= 4 : curSpan.words >= 2;
      if (pauseGap >= SILENCE_GAP_SEC && hasEnoughForSilence) {
        flush();
      } else if (usePauseBreaks) {
        const hasEnoughForPause = cjk
          ? curSpan.cjkChars >= ASR_MIN_PAUSE_CJK_CHARS
          : curSpan.words >= ASR_MIN_PAUSE_WORDS;
        if (pauseGap >= ASR_PAUSE_GAP_SEC && hasEnoughForPause) {
          flush();
        }
      }
    }

    if (buf.length > 0) {
      const candSpan = measureItems([...buf, piece], cjk);
      if (exceedsCap(candSpan.duration, candSpan.words, candSpan.cjkChars, cjk, cap)) {
        const splitIdx = findLookbackSplitIndex(buf, pieces, i, cjk, cap, usePauseBreaks);
        flushItems(buf.slice(0, splitIdx));
        buf = [...buf.slice(splitIdx), piece];
      } else {
        buf.push(piece);
      }
    } else {
      buf.push(piece);
    }

    const curSpan = measureItems(buf, cjk);
    if (endsSentence(curSpan.text)) {
      flush();
      continue;
    }

    // For ASR with punctuation, allow natural clause breaks once row has >= ~6 words
    // without creating a tiny 1-2 word orphan right before a sentence/pause boundary
    if (usePauseBreaks && endsWithClausePunct(curSpan.text)) {
      const hasClauseFlushLen = cjk
        ? curSpan.cjkChars >= ASR_CLAUSE_FLUSH_CJK_CHARS
        : curSpan.words >= ASR_CLAUSE_FLUSH_WORDS;
      if (
        hasClauseFlushLen &&
        (i + 1 >= pieces.length ||
          !inspectTailToBoundary(buf, buf.length, pieces, i + 1, cjk, cap, true).tiny)
      ) {
        flush();
        continue;
      }
    }

    // If a single unsplittable piece itself already exceeds the cap, flush it intact
    if (exceedsCap(curSpan.duration, curSpan.words, curSpan.cjkChars, cjk, cap)) {
      flush();
    }
  }

  flush();

  const merged = mergeTinyOrphanRows(sentences, cjk, cap);
  fixOverlappingTimestamps(merged);
  return merged;
}

/**
 * Manual captions (LLM / Chrome mode):
 * Preserve each original caption block as one row (joining ordinary display-wrap newlines with space,
 * splitting only on speaker-change newlines starting with "- " or ">>").
 * Never merge adjacent manual blocks or stage annotations like (Laughter) / (Applause).
 * Only split a single block further if it contains internal sentence boundaries or exceeds
 * the loose manual cap (~20 words / 8s).
 */
function segmentManualIntoSentences(data: Json3Response, cjk: boolean): Sentence[] {
  const linePieces = extractManualPieces(data, cjk);
  if (linePieces.length === 0) return [];

  const sentences: Sentence[] = [];
  const pushRow = (text: string, start: number, end: number) => {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const idx = sentences.length;
    sentences.push({
      id: `s_${idx}`,
      index: idx,
      start: Number(start.toFixed(3)),
      end: Number(Math.max(start + 0.1, end).toFixed(3)),
      text: cleaned,
    });
  };

  for (const linePiece of linePieces) {
    if (isAnnotationText(linePiece.text)) {
      pushRow(linePiece.text, linePiece.start, linePiece.end);
      continue;
    }

    const subPieces = splitPieceByInternalPunctuation(linePiece);
    for (const sub of subPieces) {
      const { words, cjkChars } = countLengthUnits(sub.text, cjk);
      const dur = sub.end - sub.start;

      if (!exceedsCap(dur, words, cjkChars, cjk, MANUAL_CAP)) {
        pushRow(sub.text, sub.start, sub.end);
        continue;
      }

      const wordPieces = splitOversizedPiece(sub, cjk, MANUAL_CAP);
      if (wordPieces.length <= 1) {
        pushRow(sub.text, sub.start, sub.end);
        continue;
      }

      const subRows = segmentPiecesNaturally(wordPieces, cjk, MANUAL_CAP, false);
      for (const row of subRows) {
        pushRow(row.text, row.start, row.end);
      }
    }
  }

  fixOverlappingTimestamps(sentences);
  return sentences;
}

/**
 * Segment subtitles for LLM / Chrome translation modes:
 * - Manual captions: preserve original blocks, split internal newlines proportionally, never merge blocks.
 * - ASR captions: break naturally on speech pauses and punctuation with a loose ~15 word / 7s ceiling.
 */
export function segmentIntoSentences(
  data: Json3Response,
  langCode = 'en',
  isAsr?: boolean,
): Sentence[] {
  const cjk = isCjkLanguage(langCode);
  const asr = isAsr ?? isAsrJson3(data);

  if (!asr) {
    return segmentManualIntoSentences(data, cjk);
  }

  const rawPieces = extractTimedPieces(data);
  if (rawPieces.length === 0) return [];

  const pieces: TimedPiece[] = [];
  for (const p of rawPieces) {
    for (const sub of splitPieceByInternalPunctuation(p)) {
      for (const part of splitOversizedPiece(sub, cjk, ASR_CAP)) {
        const trimmed = part.text.trim();
        if (trimmed) {
          pieces.push({
            text: trimmed,
            start: part.start,
            end: part.end,
            ...(part.inferredEndFromNextOffset ? { inferredEndFromNextOffset: true } : {}),
          });
        }
      }
    }
  }

  return segmentPiecesNaturally(pieces, cjk, ASR_CAP, true);
}

/**
 * Segment subtitles strictly along original json3 event boundaries (never splits inside an event).
 * Used for YouTube auto-translation mode so each row maps cleanly onto YouTube's event-level tlang cues.
 * - Manual captions: keep each original json3 event as its own row without merging adjacent events.
 * - ASR captions: group event cues naturally by speech pauses & punctuation with a loose ~15 word / 7s cap.
 */
export function segmentByCueBoundaries(
  data: Json3Response,
  langCode = 'en',
  isAsr?: boolean,
): Sentence[] {
  const cues = extractEventCues(data);
  if (cues.length === 0) return [];

  const cjk = isCjkLanguage(langCode);
  const asr = isAsr ?? isAsrJson3(data);

  if (!asr) {
    const manualRows: Sentence[] = cues.map((cue, idx) => ({
      id: `s_${idx}`,
      index: idx,
      start: Number(cue.start.toFixed(3)),
      end: Number(Math.max(cue.start + 0.1, cue.end).toFixed(3)),
      text: cue.text.replace(/\s+/g, ' ').trim(),
      cueStartsMs: [cue.tStartMs],
    }));
    fixOverlappingTimestamps(manualRows);
    return manualRows;
  }

  const sentences: Sentence[] = [];
  let buf: EventCue[] = [];

  const flushItems = (items: EventCue[]) => {
    if (items.length === 0) return;
    const span = measureItems(items, cjk);
    const cleaned = span.text.replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const idx = sentences.length;
    sentences.push({
      id: `s_${idx}`,
      index: idx,
      start: Number(span.start.toFixed(3)),
      end: Number(Math.max(span.start + 0.1, span.end).toFixed(3)),
      text: cleaned,
      cueStartsMs: items.map((c) => c.tStartMs),
    });
  };

  const flush = () => {
    flushItems(buf);
    buf = [];
  };

  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];

    if (isAnnotationText(cue.text)) {
      flush();
      flushItems([cue]);
      continue;
    }

    // Speech pause or silence gap before this cue -> flush current row naturally
    if (buf.length > 0 && !LEADING_CLOSING_PUNCT_RE.test(cue.text.trimStart())) {
      const curSpan = measureItems(buf, cjk);
      const gap = Math.max(0, cue.start - curSpan.end);
      const hasEnoughForSilence = cjk ? curSpan.cjkChars >= 4 : curSpan.words >= 2;
      const hasEnoughForPause = cjk
        ? curSpan.cjkChars >= ASR_MIN_PAUSE_CJK_CHARS
        : curSpan.words >= ASR_MIN_PAUSE_WORDS;
      if (
        (gap >= SILENCE_GAP_SEC && hasEnoughForSilence) ||
        (gap >= ASR_PAUSE_GAP_SEC && hasEnoughForPause)
      ) {
        flush();
      }
    }

    if (buf.length > 0) {
      const candSpan = measureItems([...buf, cue], cjk);
      if (exceedsCap(candSpan.duration, candSpan.words, candSpan.cjkChars, cjk, ASR_CAP)) {
        const splitIdx = findLookbackSplitIndex(buf, cues, i, cjk, ASR_CAP, true);
        flushItems(buf.slice(0, splitIdx));
        buf = [...buf.slice(splitIdx), cue];
      } else {
        buf.push(cue);
      }
    } else {
      buf.push(cue);
    }

    const curSpan = measureItems(buf, cjk);
    if (endsSentence(curSpan.text)) {
      flush();
      continue;
    }

    if (endsWithClausePunct(curSpan.text)) {
      const hasClauseFlushLen = cjk
        ? curSpan.cjkChars >= ASR_CLAUSE_FLUSH_CJK_CHARS
        : curSpan.words >= ASR_CLAUSE_FLUSH_WORDS;
      if (
        hasClauseFlushLen &&
        (i + 1 >= cues.length ||
          !inspectTailToBoundary(buf, buf.length, cues, i + 1, cjk, ASR_CAP, true).tiny)
      ) {
        flush();
        continue;
      }
    }

    // Oversized single event -> flush intact (never split an event!)
    if (exceedsCap(curSpan.duration, curSpan.words, curSpan.cjkChars, cjk, ASR_CAP)) {
      flush();
    }
  }

  flush();

  const merged = mergeTinyOrphanRows(sentences, cjk, ASR_CAP);
  fixOverlappingTimestamps(merged);
  return merged;
}

/**
 * Choose segmentation mode based on track kind and translationSource:
 * - ASR tracks: always use sentence-level ASR segmentation regardless of translationSource
 *   (ASR translation uses Chrome Translator / LLM fallback rather than YouTube cue alignment).
 * - Manual tracks:
 *   - 'youtube': cue-boundary segmentation (keeps each json3 event intact for exact tlang alignment)
 *   - 'llm' | 'chrome': manual natural segmentation (keeps each block intact, splits speaker changes / >20w)
 */
export function segmentSubtitles(
  data: Json3Response,
  langCode: string,
  translationSource: TranslationSource,
  trackKind?: string,
): Sentence[] {
  const isAsr = trackKind !== undefined ? trackKind === 'asr' : isAsrJson3(data);
  if (isAsr) {
    return segmentIntoSentences(data, langCode, true);
  }
  return translationSource === 'youtube'
    ? segmentByCueBoundaries(data, langCode, false)
    : segmentIntoSentences(data, langCode, false);
}

/**
 * Tokenize a sentence into clickable word spans using Intl.Segmenter (supports English, CJK, etc.).
 */
export function tokenizeSentence(text: string, langCode = 'en'): WordToken[] {
  const tokens: WordToken[] = [];
  let wordCounter = 0;

  try {
    const locale = langCode ? langCode.split(/[-_]/)[0] : 'en';
    const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
    for (const seg of segmenter.segment(text)) {
      const isWord = Boolean(seg.isWordLike);
      tokens.push({
        text: seg.segment,
        isWord,
        startOffset: seg.index,
        endOffset: seg.index + seg.segment.length,
        wordIndex: isWord ? wordCounter++ : -1,
      });
    }
    if (tokens.length > 0) return tokens;
  } catch {
    // Fallback regex tokenizer if Intl.Segmenter rejects a locale
  }

  const re = /([\p{L}\p{N}'’]+|[^\p{L}\p{N}'’]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const seg = m[0];
    const isWord = /[\p{L}\p{N}]/u.test(seg);
    tokens.push({
      text: seg,
      isWord,
      startOffset: m.index,
      endOffset: m.index + seg.length,
      wordIndex: isWord ? wordCounter++ : -1,
    });
  }
  return tokens;
}

export function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const mm = hrs > 0 ? String(mins).padStart(2, '0') : String(mins);
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function findActiveSentenceIndex(sentences: Sentence[], currentTime: number): number {
  if (sentences.length === 0) return -1;
  let lo = 0;
  let hi = sentences.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].start <= currentTime + 0.08) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return -1;
  // If we're well past the sentence's end (e.g. > 4s gap before next), still keep it if next hasn't started
  return candidate;
}
