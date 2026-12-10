import { describe, expect, it, vi } from 'vitest';
import {
  applyDbUpgrade,
  STORE_ECDICT,
  STORE_ECDICT_LEMMAS,
  STORE_META,
  STORE_TIMEDTEXT_CACHE,
  STORE_TRANSLATIONS,
  STORE_VOCAB,
  STORE_WORD_LOOKUPS,
  TimedtextCachePolicy,
  type TimedtextCacheRecord,
  type TimedtextCacheStorage,
} from '../src/background/db';
import type { Json3Response } from '../src/shared/types';

function createMemoryTimedtextStorage(): {
  storage: TimedtextCacheStorage;
  map: Map<string, TimedtextCacheRecord>;
} {
  const map = new Map<string, TimedtextCacheRecord>();
  return {
    map,
    storage: {
      async get(key) {
        return map.get(key);
      },
      async getAll() {
        return Array.from(map.values());
      },
      async put(rec) {
        map.set(rec.key, rec);
      },
      async delete(key) {
        map.delete(key);
      },
    },
  };
}

function makeJson3(text: string): Json3Response {
  return {
    events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: text }] }],
  };
}

describe('A2: TimedtextCachePolicy (hit, 7-day TTL expiry, 300-entry LRU eviction)', () => {
  it('returns cached json3 on hit and updates lastAccessedAt', async () => {
    let clock = 1_000_000;
    const { storage, map } = createMemoryTimedtextStorage();
    const policy = new TimedtextCachePolicy(storage, { now: () => clock });

    const sample = makeJson3('Hello world.');
    await policy.set('tt::vid1::.en::', sample);

    clock += 60_000;
    const hit = await policy.get('tt::vid1::.en::');
    expect(hit).toEqual(sample);
    expect(map.get('tt::vid1::.en::')?.lastAccessedAt).toBe(1_060_000);
  });

  it('expires entries older than 7 days and deletes them', async () => {
    let clock = 10_000;
    const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;
    const { storage, map } = createMemoryTimedtextStorage();
    const policy = new TimedtextCachePolicy(storage, { ttlMs: SEVEN_DAYS, now: () => clock });

    await policy.set('tt::vid_exp::.en::zh-Hans', makeJson3('你好'));
    expect(await policy.get('tt::vid_exp::.en::zh-Hans')).not.toBeNull();

    // Advance past 7 days
    clock += SEVEN_DAYS + 1;
    expect(await policy.get('tt::vid_exp::.en::zh-Hans')).toBeNull();
    expect(map.has('tt::vid_exp::.en::zh-Hans')).toBe(false);
  });

  it('evicts least-recently-used entries when exceeding maxEntries (300)', async () => {
    let clock = 1000;
    const { storage, map } = createMemoryTimedtextStorage();
    const policy = new TimedtextCachePolicy(storage, { maxEntries: 3, now: () => clock });

    await policy.set('k1', makeJson3('one'));
    clock += 10;
    await policy.set('k2', makeJson3('two'));
    clock += 10;
    await policy.set('k3', makeJson3('three'));

    // Touch k1 so k2 becomes the least recently used!
    clock += 10;
    expect(await policy.get('k1')).not.toBeNull();

    // Insert k4 -> k2 should be evicted, k1/k3/k4 kept
    clock += 10;
    await policy.set('k4', makeJson3('four'));

    expect(map.size).toBe(3);
    expect(map.has('k2')).toBe(false);
    expect(map.has('k1')).toBe(true);
    expect(map.has('k3')).toBe(true);
    expect(map.has('k4')).toBe(true);
  });
});

describe('IndexedDB v1 -> v2 upgrade safety', () => {
  it('only adds v2 stores (timedtext_cache, vocab) without touching existing v1 stores', () => {
    const existing = new Set<string>([
      STORE_TRANSLATIONS,
      STORE_WORD_LOOKUPS,
      STORE_ECDICT,
      STORE_ECDICT_LEMMAS,
      STORE_META,
    ]);
    const created: string[] = [];

    const mockDb = {
      objectStoreNames: {
        contains: (name: string) => existing.has(name),
      } as unknown as DOMStringList,
      createObjectStore: vi.fn((name: string) => {
        existing.add(name);
        created.push(name);
        return {} as IDBObjectStore;
      }),
    };

    applyDbUpgrade(mockDb);

    expect(created).toEqual([STORE_TIMEDTEXT_CACHE, STORE_VOCAB]);
    expect(existing.has(STORE_TRANSLATIONS)).toBe(true);
    expect(existing.has(STORE_WORD_LOOKUPS)).toBe(true);
    expect(existing.has(STORE_ECDICT)).toBe(true);
    expect(existing.has(STORE_ECDICT_LEMMAS)).toBe(true);
    expect(existing.has(STORE_META)).toBe(true);
  });
});
