import { ATLAS_VERSION, type AtlasEntry, type AtlasSnapshot, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachAtlasStore, bindAtlasChannel } from './boot.ts';
import { createAtlasStore, MAX_PENDING_RINGS } from './store.ts';
import {
  MAX_ATLAS_ENTRIES,
  MAX_ATLAS_WAYPOINT_LABEL_LEN,
  readRingSummary,
  validateAtlasRecord,
} from './validate.ts';

function makeSnapshot(ringKeyStr: string, entriesCount = 1, label = 'Camp'): AtlasSnapshot {
  const entries: AtlasEntry[] = [];
  for (let i = 0; i < entriesCount; i++) {
    entries.push({
      ref: { i, j: 0, id: i + 1 },
      kind: 'peak',
      nameSeed: i + 7,
      pos: { ts0: i, s: 1.5, u: -10, h: 25 },
      atMs: 1_700_000_000_000 + i * 100,
      how: 'arrived',
    });
  }
  return {
    ringKey: ringKeyStr,
    entries,
    waypoints: [
      {
        id: 1,
        pos: { ts0: 2, s: 3, u: 4, h: 5 },
        label,
      },
    ],
    sectorsVisited: entriesCount,
  };
}

interface DeferredTx {
  readonly recordKeys: string[];
  commit(): void;
  abort(): void;
}

function createControlledIdb(): {
  idb: IDBFactory;
  rows: Map<string, unknown>;
  pendingTxs: DeferredTx[];
  closedCount: () => number;
  setDeferWrites(defer: boolean): void;
  setThrowOnClose(shouldThrow: boolean): void;
} {
  const rows = new Map<string, unknown>();
  const pendingTxs: DeferredTx[] = [];
  let closed = 0;
  let deferWrites = false;
  let throwOnClose = false;

  const idb = {
    open() {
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
          closed += 1;
          if (throwOnClose) throw new Error('close boom');
        },
        transaction(_storeName: string, mode: string) {
          if (db.closed) throw new DOMException('Connection closed', 'InvalidStateError');
          const staged: Array<{ ringKey: string; record: unknown }> = [];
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
              getAll(): {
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
                  staged.push({ ringKey: rec.ringKey, record: rec });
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
                getAll() {
                  const allReq: {
                    result?: unknown;
                    onsuccess: (() => void) | null;
                    onerror: (() => void) | null;
                  } = {
                    result: [...rows.values()],
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => allReq.onsuccess?.());
                  return allReq;
                },
              };
            },
          };
          if (mode === 'readwrite') {
            if (deferWrites) {
              queueMicrotask(() => {
                pendingTxs.push({
                  recordKeys: staged.map((s) => s.ringKey),
                  commit() {
                    if (db.closed) {
                      tx.onabort?.();
                      return;
                    }
                    for (const item of staged) rows.set(item.ringKey, item.record);
                    tx.oncomplete?.();
                  },
                  abort() {
                    tx.onabort?.();
                  },
                });
              });
            } else {
              queueMicrotask(() => {
                if (db.closed) {
                  tx.onabort?.();
                  return;
                }
                for (const item of staged) rows.set(item.ringKey, item.record);
                tx.oncomplete?.();
              });
            }
          }
          return tx;
        },
      };
      req.result = db;
      queueMicrotask(() => req.onsuccess?.());
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    idb,
    rows,
    pendingTxs,
    closedCount: () => closed,
    setDeferWrites(defer: boolean) {
      deferWrites = defer;
    },
    setThrowOnClose(shouldThrow: boolean) {
      throwOnClose = shouldThrow;
    },
  };
}

function makeMinimalSpec(seed: bigint): RingSpec {
  return {
    version: 1,
    seed,
    preset: 'standard',
    radiusM: 1_000_000,
    circumferenceM: 2 * Math.PI * 1_000_000,
    widthM: 100_000,
    gravityG: 1,
    dayLengthS: 86_400,
    light: { kind: 'sun', inclinationDeg: 0, dayLengthS: 86_400, phase: 0 },
    atmosphere: { pressureAtm: 1, haze: 0.1 },
    seaLevelM: 0,
    climate: { baseTempC: 15 },
    terrain: { reliefM: 2_000, roughness: 0.5 },
  } as unknown as RingSpec;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('atlas-store Node guards', () => {
  it('serializes concurrent flush() calls so dispose() waits for in-flight transactions and load() sees in-flight snapshots', async () => {
    const fake = createControlledIdb();
    const key = '1:1111111111111111:serial';
    const snap1 = makeSnapshot(key, 1, 'First');
    const snap2 = makeSnapshot(key, 2, 'Second');

    const store = createAtlasStore({
      indexedDB: fake.idb,
      debounceMs: 60_000,
      eventTarget: null,
      now: () => 1_700_000_000_000,
    });
    // Prime openDb handle.
    expect(await store.load(key)).toBeNull();

    fake.setDeferWrites(true);
    store.save(snap1);
    const flush1 = store.flush();
    // Wait a microtask so the deferred tx is registered while still uncommitted.
    await Promise.resolve();
    expect(fake.pendingTxs).toHaveLength(1);

    // Rapid ring switch / read while snap1 is drained & committing must still see snap1!
    expect(await store.load(key)).toEqual(snap1);

    // Queue snap2 while flush1 is in flight, then start teardown flush().finally(dispose).
    store.save(snap2);
    let disposedCalled = false;
    const teardown = store.flush().finally(() => {
      disposedCalled = true;
      store.dispose();
    });
    await Promise.resolve();
    // dispose() must NOT have closed the DB while tx1 is still in flight!
    expect(disposedCalled).toBe(false);
    expect(fake.closedCount()).toBe(0);

    // Commit tx1 -> triggers tx2 for snap2 before teardown resolves.
    fake.pendingTxs.shift()?.commit();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(disposedCalled).toBe(false);
    expect(fake.pendingTxs).toHaveLength(1);

    // Commit tx2 -> both flushes resolve and dispose() runs cleanly.
    fake.pendingTxs.shift()?.commit();
    await Promise.all([flush1, teardown]);
    expect(disposedCalled).toBe(true);
    expect(fake.closedCount()).toBe(1);

    // Both snapshots committed in order; snap2 is stored durably.
    const verifyStore = createAtlasStore({
      indexedDB: fake.idb,
      eventTarget: null,
    });
    expect(await verifyStore.load(key)).toEqual(snap2);
    verifyStore.dispose();
  });

  it('sanitizes non-finite or throwing now() clocks and isolates throwing onRejected / dispose hooks', async () => {
    const fake = createControlledIdb();
    const key = '1:2222222222222222:clock';
    const snap = makeSnapshot(key, 1, 'Safe timestamp');

    let badClockMode: 'nan' | 'throw' = 'nan';
    const store = createAtlasStore({
      indexedDB: fake.idb,
      debounceMs: 60_000,
      eventTarget: {
        addEventListener() {},
        removeEventListener() {
          throw new Error('removeEventListener boom');
        },
      },
      now: () => {
        if (badClockMode === 'throw') throw new Error('clock boom');
        return Number.NaN;
      },
    });
    store.save(snap);
    await store.flush();
    badClockMode = 'throw';
    store.save(snap);
    await store.flush();

    // Non-string ringKey / nullish snapshot do not throw.
    expect(await store.load(null as unknown as string)).toBeNull();
    store.save(null as unknown as AtlasSnapshot);

    // Stored record must remain valid despite broken now().
    const reader = createAtlasStore({ indexedDB: fake.idb, eventTarget: null });
    expect(await reader.load(key)).toEqual(snap);
    reader.dispose();

    // Throwing onRejected observer must not reject load().
    const corruptKey = '1:3333333333333333:corrupt';
    fake.rows.set(corruptKey, {
      version: Number.NaN,
      ringKey: corruptKey,
      savedAtMs: 123,
      snapshot: snap,
    });
    const events: Array<Record<string, unknown> | undefined> = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      if (name === 'atlas.store.rejected') events.push(data);
    });
    const observerStore = createAtlasStore({
      indexedDB: fake.idb,
      eventTarget: null,
      onRejected: () => {
        throw new Error('observer boom');
      },
    });
    expect(await observerStore.load(corruptKey)).toBeNull();
    // Non-finite foundVersion (NaN) must be omitted from telemetry.
    expect(events).toEqual([{ reason: 'unknown-version' }]);
    observerStore.dispose();

    // Throwing removeEventListener & db.close() must not leak uncaught exceptions.
    const beforeDispose = fake.closedCount();
    fake.setThrowOnClose(true);
    expect(() => store.dispose()).not.toThrow();
    expect(fake.closedCount()).toBe(beforeDispose + 1);
  });

  it('guards validateAtlasRecord against non-finite foundVersion, empty expectedRingKey, and backward clocks', async () => {
    const key = '1:4444444444444444:val';
    const snap = makeSnapshot(key, 6, 'Validated');

    // Non-finite version -> unknown-version without NaN/Infinity foundVersion.
    const nanVer = await validateAtlasRecord(
      { version: Number.POSITIVE_INFINITY, ringKey: key, savedAtMs: 10, snapshot: snap },
      key,
    );
    expect(nanVer).toEqual({ ok: false, info: { reason: 'unknown-version' } });

    // Empty / non-string expectedRingKey -> ring-key-mismatch.
    const badExpected = await validateAtlasRecord(
      { version: ATLAS_VERSION, ringKey: key, savedAtMs: 10, snapshot: snap },
      '',
    );
    expect(badExpected).toEqual({ ok: false, info: { reason: 'ring-key-mismatch' } });

    // Backward clock jump must rebase sliceStart so validation still yields when elapsed >= sliceBudgetMs.
    const times = [100, 50, 70, 90, 110, 130];
    let idx = 0;
    const valid = await validateAtlasRecord(
      { version: ATLAS_VERSION, ringKey: key, savedAtMs: 10, snapshot: snap },
      key,
      {
        sliceBudgetMs: 15,
        chunkSize: 2,
        now: () => times[Math.min(idx++, times.length - 1)] ?? 200,
      },
    );
    expect(valid.ok).toBe(true);
  });

  it('isolates bindAtlasChannel/attachAtlasStore throws, guards missing next.spec, and consumes initialSnapshots once', async () => {
    const fake = createControlledIdb();
    const specA = makeMinimalSpec(1n);
    const specB = makeMinimalSpec(2n);
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);
    const initSnapB = makeSnapshot(keyB, 1, 'Boot-time B');

    const sent: Array<AtlasSnapshot | null> = [];
    const atlasListeners = new Set<(msg: { snapshot: AtlasSnapshot }) => void>();
    const ringListeners = new Set<(next: { spec: RingSpec }) => void>();
    let throwOffRing = false;

    const sim = {
      on(type: string, fn: (msg: { snapshot: AtlasSnapshot }) => void) {
        if (type === 'atlas') atlasListeners.add(fn);
        return () => {
          atlasListeners.delete(fn);
        };
      },
      send(msg: { type: string; snapshot: AtlasSnapshot | null }) {
        if (msg.type === 'loadAtlas') sent.push(msg.snapshot);
      },
    };

    const stop = attachAtlasStore(
      {
        spec: specA,
        sim: sim as never,
        onRingChange: (fn: (next: { spec: RingSpec }) => void) => {
          ringListeners.add(fn);
          return () => {
            ringListeners.delete(fn);
            if (throwOffRing) throw new Error('offRing boom');
          };
        },
      } as never,
      {
        indexedDB: fake.idb,
        debounceMs: 60_000,
        eventTarget: null,
        initialSnapshots: new Map([[keyB, initSnapB]]),
      },
    );

    // Wait for initial load(keyA).
    await vi.waitFor(() => {
      expect(sent).toEqual([null]);
    });

    // Malformed ring-change payload (missing spec) must be ignored cleanly.
    for (const fn of ringListeners) fn({} as { spec: RingSpec });
    expect(sent).toEqual([null]);

    // Switch A -> B: consumes initialSnapshots.get(keyB) and saves it once load(B) returns null.
    for (const fn of ringListeners) fn({ spec: specB });
    await vi.waitFor(() => {
      expect(sent).toEqual([null, null]);
    });

    // Teardown isolates throwing offRing and still closes DB after flush.
    throwOffRing = true;
    expect(() => stop()).not.toThrow();
    await vi.waitFor(() => {
      expect(fake.closedCount()).toBe(1);
    });

    // Verify bindAtlasChannel never turns throwing sendLoadAtlas / nullish snapshot into unhandled rejection.
    const badBinding = bindAtlasChannel(
      {
        onAtlas(fn) {
          fn(null as unknown as AtlasSnapshot);
          return () => {
            throw new Error('off boom');
          };
        },
        sendLoadAtlas() {
          throw new Error('port closed');
        },
      },
      keyA,
      {
        load() {
          throw new Error('sync load boom');
        },
        save() {},
        rings: async () => [],
        flush: async () => {},
        dispose() {},
      },
      {
        wasRejected() {
          throw new Error('wasRejected boom');
        },
      },
    );
    await expect(badBinding.ready).resolves.toBeNull();
    expect(() => badBinding.stop()).not.toThrow();
  });

  it('enforces Object.hasOwn, array/label bounds, pending-map cap, and throwing eventTarget/onRingChange isolation', async () => {
    const key = '1:5555555555555555:hardening';
    const snap = makeSnapshot(key, 1, 'Clean');

    // Prototype-inherited top-level or nested fields must be rejected.
    const inheritedRec = Object.create({
      version: ATLAS_VERSION,
      ringKey: key,
      savedAtMs: 100,
      snapshot: snap,
    });
    expect(await validateAtlasRecord(inheritedRec, key)).toEqual({
      ok: false,
      info: { reason: 'unknown-version' },
    });
    expect(readRingSummary(inheritedRec)).toBeNull();

    const inheritedPos = Object.create({ ts0: 0, s: 1, u: 2, h: 3 });
    const badPosSnap = {
      ...snap,
      entries: [{ ...snap.entries[0], pos: inheritedPos }],
    };
    expect(
      await validateAtlasRecord(
        { version: ATLAS_VERSION, ringKey: key, savedAtMs: 100, snapshot: badPosSnap },
        key,
      ),
    ).toEqual({ ok: false, info: { reason: 'invalid-entry' } });

    // Oversized or control-char waypoint labels must be rejected.
    const longLabelSnap = makeSnapshot(key, 1, 'x'.repeat(MAX_ATLAS_WAYPOINT_LABEL_LEN + 1));
    expect(
      await validateAtlasRecord(
        { version: ATLAS_VERSION, ringKey: key, savedAtMs: 100, snapshot: longLabelSnap },
        key,
      ),
    ).toEqual({ ok: false, info: { reason: 'invalid-waypoint' } });

    const ctrlLabelSnap = makeSnapshot(key, 1, 'Camp\r\n\u0007');
    expect(
      await validateAtlasRecord(
        { version: ATLAS_VERSION, ringKey: key, savedAtMs: 100, snapshot: ctrlLabelSnap },
        key,
      ),
    ).toEqual({ ok: false, info: { reason: 'invalid-waypoint' } });

    // Oversized entries array exceeds MAX_ATLAS_ENTRIES and fails fast in validateAtlasRecord & readRingSummary.
    const fakeHugeEntries = new Array(MAX_ATLAS_ENTRIES + 1);
    const hugeRec = {
      version: ATLAS_VERSION,
      ringKey: key,
      savedAtMs: 100,
      snapshot: { ...snap, entries: fakeHugeEntries },
    };
    expect(await validateAtlasRecord(hugeRec, key)).toEqual({
      ok: false,
      info: { reason: 'invalid-snapshot' },
    });
    expect(readRingSummary(hugeRec)).toBeNull();

    // Throwing addEventListener, empty dbName fallback, array/inherited save(), and pending cap.
    const fake = createControlledIdb();
    const store = createAtlasStore({
      dbName: '   ',
      indexedDB: fake.idb,
      debounceMs: 60_000,
      eventTarget: {
        addEventListener() {
          throw new Error('addEventListener boom');
        },
        removeEventListener() {},
      },
    });
    store.save([] as unknown as AtlasSnapshot);
    store.save(Object.create({ ringKey: key }) as AtlasSnapshot);
    expect(await store.load(key)).toBeNull();

    // Evicts oldest pending entry beyond MAX_PENDING_RINGS.
    for (let i = 0; i < MAX_PENDING_RINGS + 5; i++) {
      store.save(makeSnapshot(`1:ring:${i}`, 1));
    }
    expect(await store.load('1:ring:0')).toBeNull();
    expect(await store.load(`1:ring:${MAX_PENDING_RINGS + 4}`)).not.toBeNull();
    store.dispose();

    // attachAtlasStore isolates throwing onRingChange registration and rejects array/inherited snapshots.
    const sent: Array<AtlasSnapshot | null> = [];
    const atlasListeners = new Set<(msg: { snapshot: AtlasSnapshot }) => void>();
    const specA = makeMinimalSpec(99n);
    const keyA = ringKey(specA);
    const stop = attachAtlasStore(
      {
        spec: specA,
        sim: {
          on(type: string, fn: (msg: { snapshot: AtlasSnapshot }) => void) {
            if (type === 'atlas') atlasListeners.add(fn);
            return () => atlasListeners.delete(fn);
          },
          send(msg: { type: string; snapshot: AtlasSnapshot | null }) {
            if (msg.type === 'loadAtlas') sent.push(msg.snapshot);
          },
        } as never,
        onRingChange() {
          throw new Error('onRingChange boom');
        },
      } as never,
      {
        indexedDB: fake.idb,
        debounceMs: 60_000,
        eventTarget: null,
        initialSnapshot: Object.create({ ringKey: keyA }) as AtlasSnapshot,
      },
    );
    await vi.waitFor(() => {
      expect(sent).toEqual([null]);
    });
    for (const fn of atlasListeners) {
      fn({ snapshot: Object.create({ ringKey: keyA }) as AtlasSnapshot });
      fn({ snapshot: [] as unknown as AtlasSnapshot });
    }
    expect(() => stop()).not.toThrow();

    // C1 control chars in waypoint labels & sparse array holes in entries/waypoints/visitedSectors rejected.
    const c1Snap = makeSnapshot(key, 1, 'Camp\u0085West');
    expect(
      await validateAtlasRecord(
        { version: ATLAS_VERSION, ringKey: key, savedAtMs: 100, snapshot: c1Snap },
        key,
      ),
    ).toEqual({ ok: false, info: { reason: 'invalid-waypoint' } });

    const sparseEntries = new Array(1);
    expect(
      await validateAtlasRecord(
        {
          version: ATLAS_VERSION,
          ringKey: key,
          savedAtMs: 100,
          snapshot: { ...snap, entries: sparseEntries },
        },
        key,
        null as unknown as Parameters<typeof validateAtlasRecord>[2],
      ),
    ).toEqual({ ok: false, info: { reason: 'invalid-entry' } });

    // Null/array opts & non-IDBFactory objects do not crash createAtlasStore, bindAtlasChannel, or attachAtlasStore.
    const nullOptsStore = createAtlasStore(
      null as unknown as Parameters<typeof createAtlasStore>[0],
    );
    expect(await nullOptsStore.load(key)).toBeNull();
    nullOptsStore.dispose();

    const badIdbStore = createAtlasStore({
      dbName: 'bad\u0007name',
      debounceMs: 1e15,
      indexedDB: {} as unknown as IDBFactory,
      eventTarget: null,
    });
    expect(await badIdbStore.rings()).toEqual([]);
    badIdbStore.dispose();

    const throwOnAtlasBinding = bindAtlasChannel(
      {
        onAtlas() {
          throw new Error('onAtlas boom');
        },
        sendLoadAtlas() {},
      },
      keyA,
      {
        load: async () => null,
        save() {},
        rings: async () => [],
        flush: async () => {},
        dispose() {},
      },
      null as unknown as Parameters<typeof bindAtlasChannel>[3],
    );
    await expect(throwOnAtlasBinding.ready).resolves.toBeNull();
    expect(() => throwOnAtlasBinding.stop()).not.toThrow();
  });
});
