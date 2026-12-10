import {
  extractEventCues,
  extractTimedPieces,
  isCjkLanguage,
  type EventCue,
} from './segmenter';
import type { Json3Response, Sentence } from './types';

const EXACT_MATCH_TOLERANCE_MS = 60;
const EXACT_MATCH_MIN_RATIO = 0.7;

function joinTranslatedParts(parts: string[], cjk: boolean): string {
  if (parts.length === 0) return '';
  return cjk
    ? parts.join('').replace(/\s+/g, ' ').trim()
    : parts.join(' ').replace(/\s+/g, ' ').trim();
}

function findBestOverlapSentence(
  pStart: number,
  pEnd: number,
  sentences: Sentence[],
): number {
  const safeEnd = Math.max(pStart + 0.05, pEnd);
  const pMid = (pStart + safeEnd) / 2;

  let bestIdx = -1;
  let bestOverlap = 0;

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (s.end < pStart - 0.5) continue;
    if (s.start > safeEnd + 0.5) break;

    const overlap = Math.min(safeEnd, s.end) - Math.max(pStart, s.start);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestIdx = i;
    } else if (overlap > 0 && overlap === bestOverlap && pMid >= s.start && pMid <= s.end) {
      bestIdx = i;
    }
  }

  if (bestIdx === -1) {
    let minDist = 0.6;
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      const dist = pMid < s.start ? s.start - pMid : pMid > s.end ? pMid - s.end : 0;
      if (dist < minDist) {
        minDist = dist;
        bestIdx = i;
      }
    }
  }

  return bestIdx;
}

function alignByTemporalOverlap(
  translatedData: Json3Response,
  sentences: Sentence[],
  targetLang: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  const pieces = extractTimedPieces(translatedData);
  const buckets: string[][] = sentences.map(() => []);
  const cjk = isCjkLanguage(targetLang);

  for (const piece of pieces) {
    const text = piece.text.trim();
    if (!text) continue;
    const bestIdx = findBestOverlapSentence(piece.start, piece.end, sentences);
    if (bestIdx !== -1) {
      buckets[bestIdx].push(text);
    }
  }

  for (let i = 0; i < sentences.length; i++) {
    result[sentences[i].id] = joinTranslatedParts(buckets[i], cjk);
  }
  return result;
}

/**
 * Align YouTube auto-translated json3 events onto segmented original sentences:
 * 1. When sentences carry `cueStartsMs` (cue-boundary mode), index translated events by `tStartMs`
 *    and match each original event within ±60ms tolerance.
 * 2. If exact match ratio across all original events is >= 70%, use exact cue matching and fall back
 *    only unmatched translated cues to maximum temporal overlap.
 * 3. If match ratio < 70% (e.g. ASR tracks whose translated cues do not align 1:1 with original cues),
 *    fall back the entire track to temporal overlap alignment.
 */
export function alignTranslatedJson3(
  translatedData: Json3Response,
  sentences: Sentence[],
  targetLang: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (sentences.length === 0) return result;

  const totalOrigCues = sentences.reduce((sum, s) => sum + (s.cueStartsMs?.length ?? 0), 0);
  if (totalOrigCues === 0) {
    return alignByTemporalOverlap(translatedData, sentences, targetLang);
  }

  const transCues = extractEventCues(translatedData);
  if (transCues.length === 0) {
    for (const s of sentences) result[s.id] = '';
    return result;
  }

  // Sort translated cues by tStartMs for deterministic nearest-timestamp lookup
  const sortedTrans: EventCue[] = [...transCues].sort((a, b) => a.tStartMs - b.tStartMs);
  const usedTrans = new Set<number>();
  const rowBuckets: EventCue[][] = sentences.map(() => []);
  let matchedOrigCues = 0;

  for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
    const cueStarts = sentences[sIdx].cueStartsMs ?? [];
    for (const origMs of cueStarts) {
      const matchIdx = findClosestUnusedCue(sortedTrans, usedTrans, origMs, EXACT_MATCH_TOLERANCE_MS);
      if (matchIdx !== -1) {
        usedTrans.add(matchIdx);
        rowBuckets[sIdx].push(sortedTrans[matchIdx]);
        matchedOrigCues++;
      }
    }
  }

  const matchRatio = matchedOrigCues / totalOrigCues;
  if (matchRatio < EXACT_MATCH_MIN_RATIO) {
    return alignByTemporalOverlap(translatedData, sentences, targetLang);
  }

  // Fallback ONLY unmatched translated cues to the sentence with largest temporal overlap
  for (let tIdx = 0; tIdx < sortedTrans.length; tIdx++) {
    if (usedTrans.has(tIdx)) continue;
    const cue = sortedTrans[tIdx];
    const bestSentenceIdx = findBestOverlapSentence(cue.start, cue.end, sentences);
    if (bestSentenceIdx !== -1) {
      rowBuckets[bestSentenceIdx].push(cue);
    }
  }

  const cjk = isCjkLanguage(targetLang);
  for (let i = 0; i < sentences.length; i++) {
    const bucket = rowBuckets[i];
    if (bucket.length === 0) {
      result[sentences[i].id] = '';
      continue;
    }
    bucket.sort((a, b) => a.tStartMs - b.tStartMs);
    result[sentences[i].id] = joinTranslatedParts(
      bucket.map((c) => c.text),
      cjk,
    );
  }

  return result;
}

function findClosestUnusedCue(
  sortedCues: EventCue[],
  used: Set<number>,
  targetMs: number,
  toleranceMs: number,
): number {
  // Binary search for insertion point of targetMs
  let lo = 0;
  let hi = sortedCues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sortedCues[mid].tStartMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Scan outward from lo within ±toleranceMs
  let bestIdx = -1;
  let bestDiff = toleranceMs + 1;

  for (let i = lo; i < sortedCues.length; i++) {
    const diff = sortedCues[i].tStartMs - targetMs;
    if (diff > toleranceMs) break;
    if (!used.has(i) && diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  for (let i = lo - 1; i >= 0; i--) {
    const diff = targetMs - sortedCues[i].tStartMs;
    if (diff > toleranceMs) break;
    if (!used.has(i) && diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }

  return bestIdx;
}
