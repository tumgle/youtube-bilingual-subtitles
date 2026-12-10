import { generateLemmaCandidates } from '../shared/lemmatizer';
import type { LookupResult } from '../shared/types';
import {
  bulkPutEcdict,
  getEcdictEntry,
  getEcdictLemma,
  getMeta,
  type EcdictRecord,
} from './db';

const EXPECTED_ECDICT_VERSION = '1.0.0';

interface EcdictBundle {
  version: string;
  entries: Record<string, [string, string]>;
  lemmas: Record<string, string>;
}

let inMemoryBundle: EcdictBundle | null = null;
let loadMemoryPromise: Promise<EcdictBundle> | null = null;
let idbReady = false;
let idbImportPromise: Promise<void> | null = null;

async function loadBundleIntoMemory(): Promise<EcdictBundle> {
  if (inMemoryBundle) return inMemoryBundle;
  if (loadMemoryPromise) return loadMemoryPromise;

  loadMemoryPromise = (async () => {
    const url = chrome.runtime.getURL('assets/ecdict-common.json');
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`无法加载离线词典资源 (HTTP ${resp.status})`);
    }
    const bundle = (await resp.json()) as EcdictBundle;
    inMemoryBundle = bundle;
    return bundle;
  })().catch((err) => {
    loadMemoryPromise = null;
    throw err;
  });

  return loadMemoryPromise;
}

/**
 * Ensure ECDICT is imported into IndexedDB on first offline use.
 * While the initial IndexedDB bulk write is running, lookups are served
 * instantaneously from memory so the very first click has near-zero latency.
 */
export async function ensureEcdictReady(): Promise<'idb' | 'memory'> {
  if (idbReady) return 'idb';

  const installedVer = await getMeta<string>('ecdict_version');
  if (installedVer === EXPECTED_ECDICT_VERSION) {
    idbReady = true;
    inMemoryBundle = null;
    return 'idb';
  }

  // Load bundle quickly into memory (~50ms) and kick off IndexedDB persistence in background
  const bundle = await loadBundleIntoMemory();
  if (!idbImportPromise) {
    idbImportPromise = bulkPutEcdict(
      bundle.entries,
      bundle.lemmas,
      bundle.version || EXPECTED_ECDICT_VERSION,
    )
      .then(() => {
        idbReady = true;
        // Free memory copy once persisted in IndexedDB
        inMemoryBundle = null;
        loadMemoryPromise = null;
      })
      .catch(() => {
        idbImportPromise = null;
      });
  }
  return 'memory';
}

async function fetchEntry(word: string, mode: 'idb' | 'memory'): Promise<EcdictRecord | undefined> {
  if (mode === 'memory' && inMemoryBundle) {
    const pair = inMemoryBundle.entries[word];
    return pair ? { w: word, p: pair[0], t: pair[1] } : undefined;
  }
  return getEcdictEntry(word);
}

async function fetchLemma(word: string, mode: 'idb' | 'memory'): Promise<string | undefined> {
  if (mode === 'memory' && inMemoryBundle) {
    return inMemoryBundle.lemmas[word];
  }
  return getEcdictLemma(word);
}

/**
 * Extract compact part-of-speech list (e.g. "n. / v.") from ECDICT translation lines.
 */
function extractPosFromTranslation(translation: string): string | undefined {
  const matches = new Set<string>();
  const re = /(?:^|\n)\s*([a-z]{1,5}\.)\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(translation)) !== null) {
    matches.add(m[1]);
  }
  return matches.size > 0 ? Array.from(matches).join(' / ') : undefined;
}

/**
 * Look up an English word or phrase in the offline ECDICT store (IndexedDB-backed),
 * applying both ECDICT's exchange lemma table and rule-based lemmatization.
 */
export async function lookupOfflineEcdict(rawTerm: string): Promise<LookupResult> {
  const mode = await ensureEcdictReady();

  const cleaned = rawTerm
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .replace(/\s+/g, ' ');

  if (!cleaned) {
    return {
      word: rawTerm.trim(),
      commonMeaning: '词典未收录，可配置大模型查询',
      source: 'offline',
      notFound: true,
    };
  }

  let matchedRecord: EcdictRecord | undefined;
  let matchedLemma: string | undefined;

  // 1. Direct lookup
  const direct = await fetchEntry(cleaned, mode);
  if (direct) {
    matchedRecord = direct;
    // If ECDICT also knows a base lemma for an inflected headword (e.g. "studies" -> "study"), surface it
    const knownBase = await fetchLemma(cleaned, mode);
    if (knownBase && knownBase !== cleaned) {
      matchedLemma = knownBase;
    }
  }

  // 2. Check ECDICT exchange lemma table (e.g. "went" -> "go")
  if (!matchedRecord) {
    const dbLemma = await fetchLemma(cleaned, mode);
    if (dbLemma) {
      const rec = await fetchEntry(dbLemma, mode);
      if (rec) {
        matchedRecord = rec;
        matchedLemma = dbLemma;
      }
    }
  }

  // 3. Rule-based + irregular lemmatization candidates (also handles inflected phrases like "gave up" -> "give up")
  if (!matchedRecord) {
    const candidates = generateLemmaCandidates(cleaned);
    for (const cand of candidates) {
      if (cand === cleaned) continue;
      const rec = await fetchEntry(cand, mode);
      if (rec) {
        matchedRecord = rec;
        matchedLemma = cand;
        break;
      }
      const chained = await fetchLemma(cand, mode);
      if (chained) {
        const chainedRec = await fetchEntry(chained, mode);
        if (chainedRec) {
          matchedRecord = chainedRec;
          matchedLemma = chained;
          break;
        }
      }
    }
  }

  // 4. Multi-word phrase fallback: strip leading articles / "to"
  if (!matchedRecord && cleaned.includes(' ')) {
    const stripped = cleaned.replace(/^(to|a|an|the)\s+/, '');
    if (stripped !== cleaned) {
      const rec = await fetchEntry(stripped, mode);
      if (rec) {
        matchedRecord = rec;
        matchedLemma = stripped;
      }
    }
  }

  if (!matchedRecord) {
    return {
      word: rawTerm.trim(),
      commonMeaning: '词典未收录，可配置大模型查询',
      source: 'offline',
      notFound: true,
    };
  }

  const pos = extractPosFromTranslation(matchedRecord.t);
  return {
    word: rawTerm.trim(),
    lemma: matchedLemma && matchedLemma !== cleaned ? matchedLemma : undefined,
    phonetic: matchedRecord.p ? `/${matchedRecord.p}/` : undefined,
    pos,
    commonMeaning: matchedRecord.t,
    source: 'offline',
    notFound: false,
  };
}
