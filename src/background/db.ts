import {
  TIMEDTEXT_CACHE_MAX_ENTRIES,
  TIMEDTEXT_CACHE_TTL_MS,
} from '../shared/constants';
import type { CacheStats, Json3Response, LookupResult, VocabItem } from '../shared/types';

export const DB_NAME = 'yt_bilingual_subtitle_db';
export const DB_VERSION = 2;

export const STORE_TRANSLATIONS = 'translations';
export const STORE_WORD_LOOKUPS = 'word_lookups';
export const STORE_ECDICT = 'ecdict';
export const STORE_ECDICT_LEMMAS = 'ecdict_lemmas';
export const STORE_META = 'meta';
// v2 stores (added non-destructively in onupgradeneeded)
export const STORE_TIMEDTEXT_CACHE = 'timedtext_cache';
export const STORE_VOCAB = 'vocab';

export interface TranslationRecord {
  key: string;
  items: Record<string, string>;
  updatedAt: number;
}

export interface LookupRecord {
  key: string;
  result: LookupResult;
  updatedAt: number;
}

export interface EcdictRecord {
  w: string;
  p: string; // phonetic
  t: string; // translation
}

export interface TimedtextCacheRecord {
  key: string;
  data: Json3Response;
  createdAt: number;
  lastAccessedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * Pure additive schema upgrade helper (exported for unit testing v1 -> v2 safety).
 * Never deletes or clears existing v1 object stores.
 */
export function applyDbUpgrade(db: Pick<IDBDatabase, 'objectStoreNames' | 'createObjectStore'>): void {
  if (!db.objectStoreNames.contains(STORE_TRANSLATIONS)) {
    db.createObjectStore(STORE_TRANSLATIONS, { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains(STORE_WORD_LOOKUPS)) {
    db.createObjectStore(STORE_WORD_LOOKUPS, { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains(STORE_ECDICT)) {
    db.createObjectStore(STORE_ECDICT, { keyPath: 'w' });
  }
  if (!db.objectStoreNames.contains(STORE_ECDICT_LEMMAS)) {
    db.createObjectStore(STORE_ECDICT_LEMMAS);
  }
  if (!db.objectStoreNames.contains(STORE_META)) {
    db.createObjectStore(STORE_META);
  }
  if (!db.objectStoreNames.contains(STORE_TIMEDTEXT_CACHE)) {
    db.createObjectStore(STORE_TIMEDTEXT_CACHE, { keyPath: 'key' });
  }
  if (!db.objectStoreNames.contains(STORE_VOCAB)) {
    db.createObjectStore(STORE_VOCAB, { keyPath: 'key' });
  }
}

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      applyDbUpgrade(req.result);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });

  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function getTranslationCache(cacheKey: string): Promise<Record<string, string>> {
  const db = await openDb();
  const tx = db.transaction(STORE_TRANSLATIONS, 'readonly');
  const rec = (await reqToPromise(tx.objectStore(STORE_TRANSLATIONS).get(cacheKey))) as
    | TranslationRecord
    | undefined;
  return rec?.items ?? {};
}

export async function mergeTranslationCache(
  cacheKey: string,
  partial: Record<string, string>,
): Promise<void> {
  if (Object.keys(partial).length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORE_TRANSLATIONS, 'readwrite');
  const store = tx.objectStore(STORE_TRANSLATIONS);
  const existing = (await reqToPromise(store.get(cacheKey))) as TranslationRecord | undefined;
  const merged: TranslationRecord = {
    key: cacheKey,
    items: {
      ...(existing?.items ?? {}),
      ...partial,
    },
    updatedAt: Date.now(),
  };
  store.put(merged);
  await txDone(tx);
}

export async function getLookupCache(cacheKey: string): Promise<LookupResult | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_WORD_LOOKUPS, 'readonly');
  const rec = (await reqToPromise(tx.objectStore(STORE_WORD_LOOKUPS).get(cacheKey))) as
    | LookupRecord
    | undefined;
  return rec?.result ?? null;
}

export async function setLookupCache(cacheKey: string, result: LookupResult): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_WORD_LOOKUPS, 'readwrite');
  tx.objectStore(STORE_WORD_LOOKUPS).put({
    key: cacheKey,
    result,
    updatedAt: Date.now(),
  } satisfies LookupRecord);
  await txDone(tx);
}

// =============================================================================
// Timedtext Cache (7-day TTL + 300-entry LRU eviction)
// =============================================================================

export interface TimedtextCacheStorage {
  get(key: string): Promise<TimedtextCacheRecord | undefined>;
  getAll(): Promise<TimedtextCacheRecord[]>;
  put(rec: TimedtextCacheRecord): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Pure TTL + LRU policy manager over any TimedtextCacheStorage (IndexedDB or in-memory for tests).
 */
export class TimedtextCachePolicy {
  private readonly store: TimedtextCacheStorage;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly nowFn: () => number;

  constructor(
    store: TimedtextCacheStorage,
    opts?: { ttlMs?: number; maxEntries?: number; now?: () => number },
  ) {
    this.store = store;
    this.ttlMs = opts?.ttlMs ?? TIMEDTEXT_CACHE_TTL_MS;
    this.maxEntries = opts?.maxEntries ?? TIMEDTEXT_CACHE_MAX_ENTRIES;
    this.nowFn = opts?.now ?? (() => Date.now());
  }

  async get(key: string): Promise<Json3Response | null> {
    const rec = await this.store.get(key);
    if (!rec) return null;

    const now = this.nowFn();
    if (now - rec.createdAt > this.ttlMs) {
      await this.store.delete(key);
      return null;
    }

    // Touch lastAccessedAt for true LRU tracking
    await this.store.put({
      ...rec,
      lastAccessedAt: now,
    });
    return rec.data;
  }

  async set(key: string, data: Json3Response): Promise<void> {
    const now = this.nowFn();
    await this.store.put({
      key,
      data,
      createdAt: now,
      lastAccessedAt: now,
    });

    const all = await this.store.getAll();
    if (all.length <= this.maxEntries) return;

    // Evict expired first, then least-recently-used entries until <= maxEntries
    const expired: string[] = [];
    const active: TimedtextCacheRecord[] = [];
    for (const r of all) {
      if (now - r.createdAt > this.ttlMs) {
        expired.push(r.key);
      } else {
        active.push(r);
      }
    }

    for (const expKey of expired) {
      await this.store.delete(expKey);
    }

    if (active.length <= this.maxEntries) return;
    active.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    const overflow = active.length - this.maxEntries;
    for (let i = 0; i < overflow; i++) {
      await this.store.delete(active[i].key);
    }
  }
}

function createIdbTimedtextStorage(): TimedtextCacheStorage {
  return {
    async get(key) {
      const db = await openDb();
      const tx = db.transaction(STORE_TIMEDTEXT_CACHE, 'readonly');
      return (await reqToPromise(tx.objectStore(STORE_TIMEDTEXT_CACHE).get(key))) as
        | TimedtextCacheRecord
        | undefined;
    },
    async getAll() {
      const db = await openDb();
      const tx = db.transaction(STORE_TIMEDTEXT_CACHE, 'readonly');
      return (await reqToPromise(
        tx.objectStore(STORE_TIMEDTEXT_CACHE).getAll(),
      )) as TimedtextCacheRecord[];
    },
    async put(rec) {
      const db = await openDb();
      const tx = db.transaction(STORE_TIMEDTEXT_CACHE, 'readwrite');
      tx.objectStore(STORE_TIMEDTEXT_CACHE).put(rec);
      await txDone(tx);
    },
    async delete(key) {
      const db = await openDb();
      const tx = db.transaction(STORE_TIMEDTEXT_CACHE, 'readwrite');
      tx.objectStore(STORE_TIMEDTEXT_CACHE).delete(key);
      await txDone(tx);
    },
  };
}

const idbTimedtextPolicy = new TimedtextCachePolicy(createIdbTimedtextStorage());

export async function getTimedtextCache(cacheKey: string): Promise<Json3Response | null> {
  return idbTimedtextPolicy.get(cacheKey);
}

export async function setTimedtextCache(cacheKey: string, data: Json3Response): Promise<void> {
  await idbTimedtextPolicy.set(cacheKey, data);
}

// =============================================================================
// Vocabulary Store (v2)
// =============================================================================

export async function listVocabItems(): Promise<VocabItem[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_VOCAB, 'readonly');
  const items = (await reqToPromise(tx.objectStore(STORE_VOCAB).getAll())) as VocabItem[];
  items.sort((a, b) => b.createdAt - a.createdAt);
  return items;
}

export async function putVocabItem(item: VocabItem): Promise<VocabItem> {
  const db = await openDb();
  const tx = db.transaction(STORE_VOCAB, 'readwrite');
  tx.objectStore(STORE_VOCAB).put(item);
  await txDone(tx);
  return item;
}

export async function deleteVocabItems(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORE_VOCAB, 'readwrite');
  const store = tx.objectStore(STORE_VOCAB);
  for (const key of keys) {
    store.delete(key);
  }
  await txDone(tx);
}

// =============================================================================
// ECDICT & Meta
// =============================================================================

export async function getMeta<T = string>(key: string): Promise<T | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readonly');
  return (await reqToPromise(tx.objectStore(STORE_META).get(key))) as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put(value, key);
  await txDone(tx);
}

export async function getEcdictEntry(word: string): Promise<EcdictRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_ECDICT, 'readonly');
  return (await reqToPromise(tx.objectStore(STORE_ECDICT).get(word))) as EcdictRecord | undefined;
}

export async function getEcdictLemma(word: string): Promise<string | undefined> {
  const db = await openDb();
  const tx = db.transaction(STORE_ECDICT_LEMMAS, 'readonly');
  return (await reqToPromise(tx.objectStore(STORE_ECDICT_LEMMAS).get(word))) as string | undefined;
}

export async function bulkPutEcdict(
  entries: Record<string, [string, string]>,
  lemmas: Record<string, string>,
  version: string,
): Promise<void> {
  const db = await openDb();

  const entryKeys = Object.keys(entries);
  const CHUNK = 4000;
  for (let i = 0; i < entryKeys.length; i += CHUNK) {
    const tx = db.transaction(STORE_ECDICT, 'readwrite');
    const store = tx.objectStore(STORE_ECDICT);
    const slice = entryKeys.slice(i, i + CHUNK);
    for (const w of slice) {
      const [p, t] = entries[w];
      store.put({ w, p, t } satisfies EcdictRecord);
    }
    await txDone(tx);
  }

  const lemmaKeys = Object.keys(lemmas);
  for (let i = 0; i < lemmaKeys.length; i += CHUNK) {
    const tx = db.transaction(STORE_ECDICT_LEMMAS, 'readwrite');
    const store = tx.objectStore(STORE_ECDICT_LEMMAS);
    const slice = lemmaKeys.slice(i, i + CHUNK);
    for (const k of slice) {
      store.put(lemmas[k], k);
    }
    await txDone(tx);
  }

  await setMeta('ecdict_version', version);
}

export async function getCacheStats(): Promise<CacheStats> {
  const db = await openDb();
  const tx = db.transaction(
    [STORE_TRANSLATIONS, STORE_WORD_LOOKUPS, STORE_TIMEDTEXT_CACHE, STORE_ECDICT, STORE_META],
    'readonly',
  );
  const [translationEntries, lookupEntries, timedtextEntries, ecdictEntries, ver] =
    await Promise.all([
      reqToPromise(tx.objectStore(STORE_TRANSLATIONS).count()),
      reqToPromise(tx.objectStore(STORE_WORD_LOOKUPS).count()),
      reqToPromise(tx.objectStore(STORE_TIMEDTEXT_CACHE).count()),
      reqToPromise(tx.objectStore(STORE_ECDICT).count()),
      reqToPromise(tx.objectStore(STORE_META).get('ecdict_version')),
    ]);
  return {
    translationEntries,
    lookupEntries,
    timedtextEntries,
    ecdictEntries,
    ecdictReady: Boolean(ver && ecdictEntries > 0),
  };
}

/**
 * Clears user translation, word lookup, and timedtext caches while preserving
 * both the offline ECDICT dictionary and the user's vocabulary book (`vocab`).
 */
export async function clearUserCaches(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(
    [STORE_TRANSLATIONS, STORE_WORD_LOOKUPS, STORE_TIMEDTEXT_CACHE],
    'readwrite',
  );
  tx.objectStore(STORE_TRANSLATIONS).clear();
  tx.objectStore(STORE_WORD_LOOKUPS).clear();
  tx.objectStore(STORE_TIMEDTEXT_CACHE).clear();
  await txDone(tx);
}
