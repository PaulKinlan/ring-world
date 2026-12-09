import { ATLAS_VERSION, type AtlasEntry, type AtlasSnapshot } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AtlasSimLink, bindAtlasChannel } from './boot.ts';
import { ATLAS_STORE_NAME, type AtlasStore, createAtlasStore } from './store.ts';

const createdDbs: string[] = [];
const activeStores: AtlasStore[] = [];

function freshDbName(tag: string): string {
  const name = `arcward-atlas-test-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  createdDbs.push(name);
  return name;
}

function track(store: AtlasStore): AtlasStore {
  activeStores.push(store);
  return store;
}

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = globalThis.indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

function putRawRecord(dbName: string, record: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = globalThis.indexedDB.open(dbName, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(ATLAS_STORE_NAME)) {
        db.createObjectStore(ATLAS_STORE_NAME, { keyPath: 'ringKey' });
      }
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(ATLAS_STORE_NAME, 'readwrite');
      tx.objectStore(ATLAS_STORE_NAME).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

function getRawRecord(dbName: string, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const open = globalThis.indexedDB.open(dbName, 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(ATLAS_STORE_NAME, 'readonly');
      const req = tx.objectStore(ATLAS_STORE_NAME).get(key);
      req.onsuccess = () => {
        db.close();
        resolve(req.result);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    };
  });
}

function sampleSnapshot(ringKey: string, count = 2, label = 'Overlook camp'): AtlasSnapshot {
  const kinds: AtlasEntry['kind'][] = [
    'peak',
    'ridge',
    'canyon',
    'basin',
    'vista',
    'shore',
    'waterfall',
  ];
  const entries: AtlasEntry[] = [];
  for (let idx = 0; idx < count; idx++) {
    entries.push({
      ref: { i: idx % 97, j: (idx % 11) - 5, id: idx + 1 },
      kind: kinds[idx % kinds.length] ?? 'peak',
      nameSeed: (idx * 2654435761) >>> 0,
      pos: {
        ts0: idx * 4,
        s: (idx * 0.37) % 64,
        u: (idx - count / 2) * 12.5,
        h: 42.25 + idx * 0.1,
      },
      atMs: 1_700_000_000_000 + idx * 1000,
      how: idx % 2 === 0 ? 'arrived' : 'surveyed',
    });
  }
  return {
    ringKey,
    entries,
    waypoints: [
      {
        id: 1,
        pos: { ts0: 12, s: 8.5, u: -320, h: 115 },
        label,
        feature: { i: 0, j: -5, id: 1 },
      },
      {
        id: 2,
        pos: { ts0: 20, s: 1.25, u: 640, h: 12 },
        label: 'Plain pin',
      },
    ],
    sectorsVisited: Math.max(1, Math.min(count, 19)),
  };
}

function createFakeSimLink(): {
  link: AtlasSimLink;
  loaded: Array<AtlasSnapshot | null>;
  emitAtlas(snapshot: AtlasSnapshot): void;
} {
  const listeners = new Set<(snapshot: AtlasSnapshot) => void>();
  const loaded: Array<AtlasSnapshot | null> = [];
  return {
    link: {
      onAtlas(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      sendLoadAtlas(snapshot) {
        loaded.push(snapshot);
      },
    },
    loaded,
    emitAtlas(snapshot) {
      for (const fn of listeners) fn(snapshot);
    },
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of activeStores.splice(0)) store.dispose();
  for (const name of createdDbs.splice(0)) await deleteDb(name);
});

describe('createAtlasStore (IndexedDB)', () => {
  it('debounces saves, flushes on pagehide, and round-trips snapshots across store instances', async () => {
    const dbName = freshDbName('roundtrip');
    const target = new EventTarget();
    const key = '1:0123456789abcdef:ring-alpha';
    const first = sampleSnapshot(key, 1, 'First camp');
    const second = sampleSnapshot(key, 3, 'Updated camp');

    const writer = track(
      createAtlasStore({
        dbName,
        debounceMs: 15,
        eventTarget: target,
        now: () => 1_700_000_123_456,
      }),
    );
    const reader = track(createAtlasStore({ dbName, eventTarget: null }));

    // Empty database returns null and seeds open connection cleanly.
    expect(await writer.load(key)).toBeNull();

    // Coalesces multiple rapid saves: nothing persisted immediately to another store instance.
    writer.save(first);
    writer.save(second);
    expect(await reader.load(key)).toBeNull();
    // Same instance observes the latest queued snapshot before the write fires.
    expect(await writer.load(key)).toEqual(second);

    await vi.waitFor(
      async () => {
        expect(await reader.load(key)).toEqual(second);
      },
      { timeout: 2_000, interval: 5 },
    );

    // A later update queued under a long debounce writes synchronously when pagehide fires.
    const longWriter = track(createAtlasStore({ dbName, debounceMs: 60_000, eventTarget: target }));
    await longWriter.load(key);
    const third = sampleSnapshot(key, 4, 'Pagehide camp');
    longWriter.save(third);
    target.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(
      async () => {
        expect(await reader.load(key)).toEqual(third);
      },
      { timeout: 2_000, interval: 5 },
    );
  });

  it('keeps separate atlases per ring key and summarizes them via rings()', async () => {
    const dbName = freshDbName('multi-ring');
    let clock = 1_000;
    const keyA = '1:aaaaaaaaaaaaaaaa:alpha';
    const keyB = '1:bbbbbbbbbbbbbbbb:beta';
    const snapA = sampleSnapshot(keyA, 2, 'Alpha ridge');
    const snapB = sampleSnapshot(keyB, 5, 'Beta canyon');

    const store = track(createAtlasStore({ dbName, debounceMs: 5_000, now: () => (clock += 500) }));
    store.save(snapA);
    await store.flush();
    store.save(snapB);
    await store.flush();

    const reopened = track(createAtlasStore({ dbName, eventTarget: null }));
    expect(await reopened.load(keyA)).toEqual(snapA);
    expect(await reopened.load(keyB)).toEqual(snapB);

    const list = (await reopened.rings()).sort((a, b) => a.ringKey.localeCompare(b.ringKey));
    expect(list).toEqual([
      { ringKey: keyA, entries: 2, savedAtMs: 1_500 },
      { ringKey: keyB, entries: 5, savedAtMs: 2_000 },
    ]);
  });

  it('leaves corrupt and unknown-version records in place and emits atlas.store.rejected without atlas data', async () => {
    const events: Array<{ name: string; data?: Record<string, unknown> }> = [];
    const eventSpy = vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      if (name === 'atlas.store.rejected') events.push({ name, data });
    });
    try {
      const dbName = freshDbName('corrupt');
      const futureKey = '1:cccccccccccccccc:future';
      const badEntryKey = '1:dddddddddddddddd:bad-entry';
      const mismatchKey = '1:eeeeeeeeeeeeeeee:mismatch';

      const futureRecord = {
        version: ATLAS_VERSION + 98,
        ringKey: futureKey,
        savedAtMs: 42_000,
        snapshot: sampleSnapshot(futureKey, 1, 'Secret waypoint'),
      };
      const badEntryRecord = {
        version: ATLAS_VERSION,
        ringKey: badEntryKey,
        savedAtMs: 43_000,
        snapshot: {
          ringKey: badEntryKey,
          sectorsVisited: 1,
          waypoints: [],
          entries: [{ ref: { i: 0, j: 0, id: 1 }, kind: 'volcano', nameSeed: 1 }],
        },
      };
      const mismatchRecord = {
        version: ATLAS_VERSION,
        ringKey: mismatchKey,
        savedAtMs: 44_000,
        snapshot: sampleSnapshot('1:ffffffffffffffff:other', 1, 'Other secret'),
      };

      await putRawRecord(dbName, futureRecord);
      await putRawRecord(dbName, badEntryRecord);
      await putRawRecord(dbName, mismatchRecord);

      const store = track(createAtlasStore({ dbName, eventTarget: null }));
      expect(await store.load(futureKey)).toBeNull();
      expect(await store.load(badEntryKey)).toBeNull();
      expect(await store.load(mismatchKey)).toBeNull();

      // Corrupt records remain untouched in IndexedDB and are omitted from rings().
      expect(await getRawRecord(dbName, futureKey)).toEqual(futureRecord);
      expect(await getRawRecord(dbName, badEntryKey)).toEqual(badEntryRecord);
      expect(await getRawRecord(dbName, mismatchKey)).toEqual(mismatchRecord);
      expect(await store.rings()).toEqual([]);

      expect(events).toHaveLength(3);
      const reasons = events.map((e) => e.data?.reason);
      expect(reasons).toEqual(['unknown-version', 'invalid-entry', 'ring-key-mismatch']);
      expect(events[0]?.data?.foundVersion).toBe(ATLAS_VERSION + 98);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain(futureKey);
      expect(serialized).not.toContain(badEntryKey);
      expect(serialized).not.toContain('Secret waypoint');
      expect(serialized).not.toContain('Other secret');
    } finally {
      eventSpy.mockRestore();
    }
  });

  it('degrades silently when IndexedDB is unavailable, throws, or fails to open and still boots', async () => {
    const key = '1:1111111111111111:private';
    const snap = sampleSnapshot(key, 2);

    const noIdb = track(createAtlasStore({ indexedDB: null, eventTarget: null }));
    noIdb.save(snap);
    await noIdb.flush();
    expect(await noIdb.load(key)).toBeNull();
    expect(await noIdb.rings()).toEqual([]);

    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        throw new DOMException('Opaque origin', 'SecurityError');
      },
    });
    try {
      const throwingGetter = track(createAtlasStore({ eventTarget: null }));
      throwingGetter.save(snap);
      await throwingGetter.flush();
      expect(await throwingGetter.load(key)).toBeNull();
      expect(await throwingGetter.rings()).toEqual([]);
    } finally {
      if (origDesc) Object.defineProperty(globalThis, 'indexedDB', origDesc);
    }

    const throwingIdb = {
      open() {
        throw new DOMException('Storage disabled', 'SecurityError');
      },
    } as unknown as IDBFactory;
    const blocked = track(createAtlasStore({ indexedDB: throwingIdb, eventTarget: null }));
    blocked.save(snap);
    await blocked.flush();
    expect(await blocked.load(key)).toBeNull();
    expect(await blocked.rings()).toEqual([]);

    const erroringIdb = {
      open() {
        const req = {} as IDBOpenDBRequest;
        queueMicrotask(() => {
          req.onerror?.call(req, new Event('error'));
        });
        return req;
      },
    } as unknown as IDBFactory;
    const failed = track(createAtlasStore({ indexedDB: erroringIdb, eventTarget: null }));
    const sim = createFakeSimLink();
    const binding = bindAtlasChannel(sim.link, key, failed);
    await binding.ready;
    expect(sim.loaded).toEqual([null]);
    sim.emitAtlas(snap);
    await failed.flush();
    binding.stop();
  });

  it('wires loadAtlas on boot, persists atlas messages, and avoids overwriting a rejected record with an empty echo', async () => {
    const dbName = freshDbName('boot');
    const key = '1:2222222222222222:boot-ring';
    const saved = sampleSnapshot(key, 3, 'Beacon peak');

    const store1 = track(createAtlasStore({ dbName, debounceMs: 5_000, eventTarget: null }));
    const sim1 = createFakeSimLink();
    const b1 = bindAtlasChannel(sim1.link, key, store1);
    await b1.ready;
    expect(sim1.loaded).toEqual([null]);
    sim1.emitAtlas(saved);
    await store1.flush();
    b1.stop();

    const store2 = track(createAtlasStore({ dbName, debounceMs: 5_000, eventTarget: null }));
    const sim2 = createFakeSimLink();
    const b2 = bindAtlasChannel(sim2.link, key, store2);
    await b2.ready;
    expect(sim2.loaded).toEqual([saved]);
    b2.stop();

    // Future-version record must stay untouched if sim echoes an empty atlas after loadAtlas(null).
    const corruptKey = '1:3333333333333333:future-boot';
    const futureRecord = {
      version: ATLAS_VERSION + 1,
      ringKey: corruptKey,
      savedAtMs: 99_000,
      snapshot: sampleSnapshot(corruptKey, 1),
    };
    await putRawRecord(dbName, futureRecord);
    let rejected = false;
    const store3 = track(
      createAtlasStore({
        dbName,
        debounceMs: 5_000,
        eventTarget: null,
        onRejected: (rk) => {
          if (rk === corruptKey) rejected = true;
        },
      }),
    );
    const sim3 = createFakeSimLink();
    const b3 = bindAtlasChannel(sim3.link, corruptKey, store3, {
      wasRejected: () => rejected,
    });
    await b3.ready;
    expect(rejected).toBe(true);
    expect(sim3.loaded).toEqual([null]);
    // Both empty echo, sectorsVisited-only progress, and new discoveries keep rejected record intact for the visit.
    sim3.emitAtlas({ ringKey: corruptKey, entries: [], waypoints: [], sectorsVisited: 0 });
    sim3.emitAtlas({ ringKey: corruptKey, entries: [], waypoints: [], sectorsVisited: 1 });
    sim3.emitAtlas(sampleSnapshot(corruptKey, 2, 'New visit camp'));
    await store3.flush();
    expect(await getRawRecord(dbName, corruptKey)).toEqual(futureRecord);
    b3.stop();

    // Delayed load + early sim atlas update + mid-load teardown must NOT overwrite the saved atlas.
    let releaseLoad: (snap: AtlasSnapshot | null) => void = () => {};
    const backing = track(createAtlasStore({ dbName, debounceMs: 5_000, eventTarget: null }));
    const delayedStore: AtlasStore = {
      ...backing,
      load: () =>
        new Promise<AtlasSnapshot | null>((resolve) => {
          releaseLoad = resolve;
        }),
    };
    const simDelayed = createFakeSimLink();
    const bDelayed = bindAtlasChannel(simDelayed.link, key, delayedStore);
    simDelayed.emitAtlas({ ringKey: key, entries: [], waypoints: [], sectorsVisited: 1 });
    bDelayed.stop();
    await backing.flush();
    releaseLoad(saved);
    await bDelayed.ready;
    expect(simDelayed.loaded).toEqual([]);
    expect(await backing.load(key)).toEqual(saved);

    // Early sim update during delayed load of a genuinely empty ring is persisted once load returns null.
    const emptyKey = '1:5555555555555555:early-empty';
    const earlySnap = sampleSnapshot(emptyKey, 1, 'Early find');
    let releaseEmpty: (snap: AtlasSnapshot | null) => void = () => {};
    const delayedEmpty: AtlasStore = {
      ...backing,
      load: () =>
        new Promise<AtlasSnapshot | null>((resolve) => {
          releaseEmpty = resolve;
        }),
    };
    const simEmpty = createFakeSimLink();
    const bEmpty = bindAtlasChannel(simEmpty.link, emptyKey, delayedEmpty);
    simEmpty.emitAtlas(earlySnap);
    releaseEmpty(null);
    await bEmpty.ready;
    await backing.flush();
    expect(simEmpty.loaded).toEqual([null]);
    expect(await backing.load(emptyKey)).toEqual(earlySnap);
    bEmpty.stop();
  });

  it('loads a 10,000-entry atlas intact within budget and emits zero network calls', async () => {
    const dbName = freshDbName('large-10k');
    const key = '1:4444444444444444:ten-thousand';
    const large = sampleSnapshot(key, 10_000, 'Grand survey');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const beaconSpy =
      typeof navigator.sendBeacon === 'function' ? vi.spyOn(navigator, 'sendBeacon') : null;

    const writer = track(createAtlasStore({ dbName, debounceMs: 5_000, eventTarget: null }));
    writer.save(large);
    await writer.flush();

    const reader = track(createAtlasStore({ dbName, eventTarget: null }));
    const loaded = await reader.load(key);
    const m = await measureBudget(() => reader.load(key), { rounds: 5, warmups: 1, pauseMs: 5 });
    console.log(
      `atlas-store 10,000-entry load best=${m.ms.toFixed(2)} ms, normalised=${m.normalisedMs.toFixed(2)} ms (factor ${m.runnerFactor.toFixed(2)}, budget 50 ms)`,
    );

    expect(loaded).not.toBeNull();
    expect(loaded?.entries.length).toBe(10_000);
    expect(loaded?.entries[9_999]).toEqual(large.entries[9_999]);
    expect(loaded?.waypoints).toEqual(large.waypoints);
    // Real budget is < 50 ms per main-thread task (docs/tasks/app-atlas-store.md);
    // AGENTS.md rule 9 sets the CI assertion ceiling at 10x (500 ms), corrected for a busy runner.
    expect(m.normalisedMs).toBeLessThan(500);
    expect(fetchSpy).not.toHaveBeenCalled();
    if (beaconSpy) expect(beaconSpy).not.toHaveBeenCalled();
  });

  it('recovers and reopens IndexedDB after an unexpected db.onclose event and guards NaN debounceMs', async () => {
    const key = '1:5555555555555555:reopen';
    const snap = sampleSnapshot(key, 1, 'After close');
    let opens = 0;
    interface FakeDbHandle {
      onversionchange: (() => void) | null;
      onclose: (() => void) | null;
      closed: boolean;
    }
    const openedDbs: FakeDbHandle[] = [];
    const rows = new Map<string, unknown>();

    const fakeIdb = {
      open() {
        opens += 1;
        const req: {
          result?: unknown;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
          onblocked: (() => void) | null;
        } = {
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        const db = {
          onversionchange: null as (() => void) | null,
          onclose: null as (() => void) | null,
          closed: false,
          close() {
            db.closed = true;
          },
          transaction(_storeName: string, _mode: string) {
            if (db.closed) throw new DOMException('Connection closed', 'InvalidStateError');
            const tx: {
              oncomplete: (() => void) | null;
              onerror: (() => void) | null;
              onabort: (() => void) | null;
              objectStore(): {
                put(rec: { ringKey: string }): void;
                get(k: string): {
                  result?: unknown;
                  onsuccess: (() => void) | null;
                  onerror: (() => void) | null;
                };
              };
            } = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore() {
                return {
                  put(rec) {
                    rows.set(rec.ringKey, rec);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  get(k) {
                    const getReq: {
                      result?: unknown;
                      onsuccess: (() => void) | null;
                      onerror: (() => void) | null;
                    } = {
                      result: rows.get(k),
                      onsuccess: null,
                      onerror: null,
                    };
                    queueMicrotask(() => getReq.onsuccess?.());
                    return getReq;
                  },
                };
              },
            };
            return tx;
          },
        };
        openedDbs.push(db);
        req.result = db;
        queueMicrotask(() => req.onsuccess?.());
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const store = track(
      createAtlasStore({ indexedDB: fakeIdb, debounceMs: Number.NaN, eventTarget: null }),
    );
    store.save(snap);
    await store.flush();
    expect(opens).toBe(1);

    // Simulate browser forcibly closing the IDB connection (eviction / clear site data).
    const firstDb = openedDbs[0];
    expect(firstDb).toBeDefined();
    if (firstDb) {
      firstDb.closed = true;
      firstDb.onclose?.();
    }

    const loaded = await store.load(key);
    expect(opens).toBe(2);
    expect(loaded).toEqual(snap);
  });

  it('round-trips visitedSectors, accepts legacy records without it, and rejects corrupt visitedSectors (#681)', async () => {
    const events: Array<{ name: string; data?: Record<string, unknown> }> = [];
    const eventSpy = vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      if (name === 'atlas.store.rejected') events.push({ name, data });
    });
    try {
      const dbName = freshDbName('visited-sectors');
      const okKey = '1:5555555555555555:visited-ok';
      const legacyKey = '1:6666666666666666:visited-legacy';
      const badTypeKey = '1:7777777777777777:visited-bad-type';
      const badKeyFormat = '1:8888888888888888:visited-bad-key';

      const withVisited: AtlasSnapshot = {
        ...sampleSnapshot(okKey, 2, 'Visited camp'),
        sectorsVisited: 3,
        visitedSectors: ['0/0', '1/0', '-2/3'],
      };
      const legacySnap = sampleSnapshot(legacyKey, 1, 'Legacy camp');
      expect(legacySnap.visitedSectors).toBeUndefined();

      const store = track(createAtlasStore({ dbName, debounceMs: 5_000, eventTarget: null }));
      store.save(withVisited);
      await store.flush();
      store.save(legacySnap);
      await store.flush();

      const badTypeRecord = {
        version: ATLAS_VERSION,
        ringKey: badTypeKey,
        savedAtMs: 50_000,
        snapshot: { ...sampleSnapshot(badTypeKey, 1), visitedSectors: '0/0' },
      };
      const badKeyRecord = {
        version: ATLAS_VERSION,
        ringKey: badKeyFormat,
        savedAtMs: 51_000,
        snapshot: { ...sampleSnapshot(badKeyFormat, 1), visitedSectors: ['0/0', '01/2'] },
      };
      await putRawRecord(dbName, badTypeRecord);
      await putRawRecord(dbName, badKeyRecord);

      const reader = track(createAtlasStore({ dbName, eventTarget: null }));
      expect(await reader.load(okKey)).toEqual(withVisited);
      expect(await reader.load(legacyKey)).toEqual(legacySnap);
      expect(await reader.load(badTypeKey)).toBeNull();
      expect(await reader.load(badKeyFormat)).toBeNull();

      // Corrupt records remain untouched in IndexedDB and are omitted from rings() where header fails.
      expect(await getRawRecord(dbName, badTypeKey)).toEqual(badTypeRecord);
      expect(await getRawRecord(dbName, badKeyFormat)).toEqual(badKeyRecord);

      expect(events.map((e) => e.data?.reason)).toEqual(['invalid-snapshot', 'invalid-snapshot']);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain('01/2');
      expect(serialized).not.toContain(badTypeKey);
      expect(serialized).not.toContain(badKeyFormat);
    } finally {
      eventSpy.mockRestore();
    }
  });

  it('returns newer snapshot queued by save() while load() is mid-flight awaiting IndexedDB (#1054)', async () => {
    const dbName = freshDbName('load-save-race');
    const key = '1:7777777777777777:race';
    const older = sampleSnapshot(key, 1, 'Older camp');
    const newer = sampleSnapshot(key, 5, 'Newer camp');

    const seed = track(createAtlasStore({ dbName, debounceMs: 5_000, eventTarget: null }));
    seed.save(older);
    await seed.flush();

    const store = track(createAtlasStore({ dbName, debounceMs: 60_000, eventTarget: null }));
    // Start load() while DB is cold (pending is empty), then immediately queue save(newer) before IDB finishes.
    const loadPromise = store.load(key);
    store.save(newer);
    const loaded = await loadPromise;
    expect(loaded).toEqual(newer);
  });

  it('waits for in-flight flush transactions before dispose() and preserves queued saves across concurrent flushes', async () => {
    const dbName = freshDbName('concurrent-flush');
    const key = '1:8888888888888888:concurrent';
    const first = sampleSnapshot(key, 2, 'First flush');
    const second = sampleSnapshot(key, 4, 'Second flush');

    const writer = track(createAtlasStore({ dbName, debounceMs: 60_000, eventTarget: null }));
    expect(await writer.load(key)).toBeNull();

    writer.save(first);
    const f1 = writer.flush();
    // Immediately queue a newer snapshot while f1 is committing, then run teardown flush().finally(dispose).
    writer.save(second);
    const f2 = writer.flush().finally(() => writer.dispose());
    await Promise.all([f1, f2]);

    const reader = track(createAtlasStore({ dbName, eventTarget: null }));
    expect(await reader.load(key)).toEqual(second);
  });
});
