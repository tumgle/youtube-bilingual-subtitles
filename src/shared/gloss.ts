const POS_PREFIX_RE = /^(?:[a-z]{1,6}\.(?:\s*[&/]\s*[a-z]{1,6}\.)*\s*)+/i;
const DOMAIN_TAG_RE = /\s*\[[^\]\n]{1,16}\]\s*/g;
const INFLECTION_NOTE_RE =
  /[（(][^）)\n]*(?:复数|过去式|过去分词|现在分词|比较级|最高级|第三人称|变形|形式|简称|缩写)[^）)\n]*[）)]/g;
const PURE_INFLECTION_LINE_RE =
  /^[a-zA-Z' -]*的?(?:复数|过去式|过去分词|现在分词|比较级|最高级|第三人称单数)(?:和(?:过去分词|过去式))?(?:形式)?$/;

/**
 * Split a translation line by top-level sense delimiters (comma / semicolon / ideographic comma),
 * keeping delimiters inside parentheses intact.
 */
function splitTopLevelSenses(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '(' || ch === '（') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === '）') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (depth === 0 && (ch === ',' || ch === '，' || ch === ';' || ch === '；' || ch === '、')) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * Format a raw ECDICT translation string into a concise hover gloss:
 * - Uses only the first part-of-speech line
 * - Strips part-of-speech prefixes (e.g. `n.`, `vt.`), domain tags (e.g. `[计]`, `[医]`),
 *   and parenthetical inflection notes (e.g. `（pound复数形式）`)
 * - Returns up to `maxSenses` (default 3) unique senses joined by `", "`
 * - Returns null if no usable gloss remains
 */
export function formatShortOfflineGloss(rawTranslation: string | undefined | null, maxSenses = 3): string | null {
  if (!rawTranslation) return null;

  const lines = rawTranslation
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const rawLine of lines) {
    let cleaned = rawLine.replace(DOMAIN_TAG_RE, ' ').trim();
    cleaned = cleaned.replace(POS_PREFIX_RE, '').trim();
    cleaned = cleaned.replace(DOMAIN_TAG_RE, ' ').trim();
    cleaned = cleaned.replace(INFLECTION_NOTE_RE, '').trim();
    if (!cleaned) continue;

    const senses: string[] = [];
    for (const part of splitTopLevelSenses(cleaned)) {
      const s = part
        .replace(DOMAIN_TAG_RE, ' ')
        .replace(INFLECTION_NOTE_RE, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!s || PURE_INFLECTION_LINE_RE.test(s)) continue;
      if (!senses.includes(s)) {
        senses.push(s);
      }
      if (senses.length >= maxSenses) break;
    }

    if (senses.length > 0) {
      return senses.join(', ');
    }
  }

  return null;
}
