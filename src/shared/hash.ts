import { SEGMENTATION_VERSION } from './constants';

/**
 * Fast deterministic 64-bit-ish hex hash (dual FNV-1a) for cache keys.
 */
export function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function buildTranslationCacheKey(
  videoId: string,
  trackKey: string,
  targetLang: string,
  model: string,
): string {
  return `tr::seg${SEGMENTATION_VERSION}::${videoId}::${trackKey}::${targetLang}::${model}`;
}

export function buildLookupCacheKey(
  term: string,
  sentence: string,
  targetLang: string,
  sourceBucket?: 'llm' | 'offline',
): string {
  const normTerm = term.trim().toLowerCase().replace(/\s+/g, ' ');
  const sentHash = hashString(sentence.trim());
  const suffix = sourceBucket ? `::${sourceBucket}` : '';
  return `lk::${normTerm}::${sentHash}::${targetLang}${suffix}`;
}

export function buildTimedtextCacheKey(
  videoId: string,
  vssId: string,
  tlang = '',
): string {
  return `tt::${videoId}::${vssId}::${tlang}`;
}

export function buildVocabKey(word: string, sentence: string): string {
  const normWord = word.trim().toLowerCase().replace(/\s+/g, ' ');
  const sentHash = hashString(sentence.trim());
  return `${normWord}::${sentHash}`;
}
