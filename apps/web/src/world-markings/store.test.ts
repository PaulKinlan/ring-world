import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { RingMarkingLog, type WorldMarkingSnapshot } from '@arcward/sim';
import {
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
  type WorldMarkingsPanelDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachWorldMarkings, shouldIgnoreMarkingsHotkey } from './boot.ts';
import {
  createWorldMarkingStore,
  markingFileNameForRingKey,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type WorldMarkingStore,
} from './store.ts';

function makeMockOpfs(): {
  files: Map<string, string>;
  getRoot: () => Promise<OpfsDirectoryHandleLike>;
} {
  const files = new Map<string, string>();
  const dir: OpfsDirectoryHandleLike = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name, options) {
      if (!options?.create && !files.has(name)) {
        const err = new Error('File not found');
        err.name = 'NotFoundError';
        throw err;
      }
      const fh: OpfsFileHandleLike = {
        async getFile() {
          return {
            async text() {
              return files.get(name) ?? '';
            },
          };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(data: string) {
              buf += data;
            },
            async close() {
              files.set(name, buf);
            },
          };
        },
      };
      return fh;
    },
  };
  return { files, getRoot: async () => dir };
}

function makeMockIdb(): { records: Map<string, unknown>; factory: IDBFactory } {
  const records = new Map<string, unknown>();
  const factory = {
    open() {
      const req: Partial<IDBOpenDBRequest> = {};
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        close: () => {},
        transaction(_storeName: string, mode: string) {
          const tx: Partial<IDBTransaction> = {};
          const store = {
            put(value: { ringKey: string }) {
              records.set(value.ringKey, structuredClone(value));
              queueMicrotask(() => {
                (tx.oncomplete as ((ev: Event) => void) | null | undefined)?.(
                  new Event('complete'),
                );
              });
            },
            get(key: string) {
              const getReq: Partial<IDBRequest> = {};
              queueMicrotask(() => {
                (getReq as { result: unknown }).result = records.get(key);
                (getReq.onsuccess as ((ev: Event) => void) | null | undefined)?.(
                  new Event('success'),
                );
              });
              return getReq as IDBRequest;
            },
          };
          void mode;
          return Object.assign(tx, { objectStore: () => store }) as unknown as IDBTransaction;
        },
      } as unknown as IDBDatabase;
      queueMicrotask(() => {
        (req as { result: IDBDatabase }).result = db;
        (req.onsuccess as ((ev: Event) => void) | null | undefined)?.(new Event('success'));
      });
      return req as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
  return { records, factory };
}

function makeSnapshot(rk: string, circumferenceM: number): WorldMarkingSnapshot {
  const log = new RingMarkingLog(rk);
  log.applyStamp(
    { ts0: 2, s: 14, u: -120, h: 5 },
    [0, 0, 1],
    [1, 0, 0],
    0.75,
    'glyph-star',
    'spore-ink',
    true,
    420,
    circumferenceM,
    'local',
  );
  return log.exportSnapshot();
}

describe('apps/web/world-markings/store', () => {
  it('writes and reloads validated snapshots via private OPFS and flushes on pagehide', async () => {
    const opfs = makeMockOpfs();
    const target = new EventTarget();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);

    const store = createWorldMarkingStore({
      debounceMs: 5_000,
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: target,
    });
    expect(store.backend()).toBe('opfs');

    store.save(snap);
    const fileName = markingFileNameForRingKey(key);
    expect(opfs.files.has(fileName)).toBe(false);

    target.dispatchEvent(new Event('pagehide'));
    await new Promise((r) => setTimeout(r, 10));
    expect(opfs.files.has(fileName)).toBe(true);
    store.dispose();

    const store2 = createWorldMarkingStore({
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: null,
    });
    const loaded = await store2.load(key, spec.circumferenceM, spec.widthM * 0.5);
    expect(loaded).toEqual(snap);
    store2.dispose();
  });

  it('recovers cleanly from corrupt JSON and tampered snapshots without throwing', async () => {
    const opfs = makeMockOpfs();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const fileName = markingFileNameForRingKey(key);

    const reasons: string[] = [];
    const store = createWorldMarkingStore({
      getOpfsRoot: opfs.getRoot,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => reasons.push(info.reason),
    });

    opfs.files.set(fileName, '{not-valid-json');
    expect(await store.load(key, spec.circumferenceM, spec.widthM * 0.5)).toBeNull();
    expect(reasons).toEqual(['parse-error']);

    const tampered = makeSnapshot(key, spec.circumferenceM);
    const first = tampered.markings[0];
    expect(first).toBeDefined();
    if (first) {
      (first as unknown as Record<string, string>).stampId = 'arbitrary-freehand';
    }
    opfs.files.set(fileName, JSON.stringify(tampered));
    expect(await store.load(key, spec.circumferenceM, spec.widthM * 0.5)).toBeNull();
    expect(reasons).toEqual(['parse-error', 'invalid-snapshot']);
    store.dispose();
  });

  it('falls back from OPFS to IndexedDB and then to memory without throwing', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);

    const idb = makeMockIdb();
    const idbStore = createWorldMarkingStore({
      debounceMs: 0,
      getOpfsRoot: async () => {
        throw new Error('SecurityError: OPFS blocked');
      },
      indexedDB: idb.factory,
      eventTarget: null,
    });
    idbStore.save(snap);
    await idbStore.flush();
    expect(idbStore.backend()).toBe('idb');
    expect(idb.records.has(key)).toBe(true);
    idbStore.dispose();

    const idbStore2 = createWorldMarkingStore({
      getOpfsRoot: null,
      indexedDB: idb.factory,
      eventTarget: null,
    });
    expect(await idbStore2.load(key, spec.circumferenceM, spec.widthM * 0.5)).toEqual(snap);
    idbStore2.dispose();

    const memStore = createWorldMarkingStore({
      debounceMs: 0,
      getOpfsRoot: async () => {
        throw new Error('OPFS unavailable');
      },
      indexedDB: null,
      eventTarget: null,
    });
    memStore.save(snap);
    await memStore.flush();
    expect(memStore.backend()).toBe('memory');
    expect(await memStore.load(key, spec.circumferenceM, spec.widthM * 0.5)).toEqual(snap);
    memStore.dispose();
  });

  it('coalesces rapid saves within the debounce window', async () => {
    vi.useFakeTimers();
    try {
      const opfs = makeMockOpfs();
      const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
      const key = ringKey(spec);
      const snap = makeSnapshot(key, spec.circumferenceM);

      const store = createWorldMarkingStore({
        debounceMs: 5_000,
        getOpfsRoot: opfs.getRoot,
        indexedDB: null,
        eventTarget: null,
      });

      store.save(snap);
      store.save(snap);
      expect(opfs.files.size).toBe(0);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(opfs.files.size).toBe(1);
      store.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes concurrent flush() calls so a second flush awaits the in-flight write (#1965)', async () => {
    const files = new Map<string, string>();
    let releaseClose!: () => void;
    let closeStarted = false;
    const dir: OpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return dir;
      },
      async getFileHandle(name) {
        return {
          async getFile() {
            return {
              async text() {
                return files.get(name) ?? '';
              },
            };
          },
          async createWritable() {
            let buf = '';
            return {
              async write(data: string) {
                buf += data;
              },
              async close() {
                closeStarted = true;
                await new Promise<void>((r) => {
                  releaseClose = r;
                });
                files.set(name, buf);
              },
            };
          },
        };
      },
    };

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const snap = makeSnapshot(key, spec.circumferenceM);
    const store = createWorldMarkingStore({
      debounceMs: 5_000,
      getOpfsRoot: async () => dir,
      indexedDB: null,
      eventTarget: null,
    });

    store.save(snap);
    const flush1 = store.flush();
    await vi.waitFor(() => {
      expect(closeStarted).toBe(true);
    });

    let flush2Resolved = false;
    const flush2 = store.flush().then(() => {
      flush2Resolved = true;
    });
    // load() while flush1 is in flight must return the in-flight snapshot rather than stale disk data.
    const midFlushLoaded = await store.load(key, spec.circumferenceM);
    expect(midFlushLoaded?.markings).toHaveLength(1);
    expect(await store.load(key, 0)).toBeNull();
    expect(await store.load(key, Number.NaN)).toBeNull();
    await Promise.resolve();
    expect(flush2Resolved).toBe(false);

    releaseClose();
    await Promise.all([flush1, flush2]);
    expect(flush2Resolved).toBe(true);
    expect(files.has(markingFileNameForRingKey(key))).toBe(true);
    store.dispose();
  });

  it('merges pre-load stamps when async loadRing resolves, guards NaN live.tick, and clears departing ringKey on swap (#1965)', async () => {
    const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('pale-span', { ringClass: 'great' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);
    const persistedSnap = makeSnapshot(keyA, specA.circumferenceM);

    let resolveLoad!: (snap: WorldMarkingSnapshot | null) => void;
    const savedSnaps: WorldMarkingSnapshot[] = [];
    const slowStore: WorldMarkingStore = {
      load: () =>
        new Promise<WorldMarkingSnapshot | null>((r) => {
          resolveLoad = r;
        }),
      save: (snap) => savedSnaps.push(snap),
      flush: async () => {},
      backend: () => 'memory',
      dispose: () => {},
    };

    const doc = new EventTarget();
    const win = new EventTarget();
    const events: WorldMarkingsPanelDetail[] = [];
    doc.addEventListener(WORLD_MARKINGS_EVENT, (ev) => {
      events.push((ev as CustomEvent<WorldMarkingsPanelDetail>).detail);
    });

    const clearedKeys: Array<string | undefined> = [];
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app = {
      spec: specA,
      address: { ring: specA.name, overrides: {}, flags: ['world-markings'] },
      readLiveView: () => ({
        tick: Number.NaN,
        pos: { ts0: 5, s: 10, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => null,
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
      exitPointerLock: () => {},
      sim: { on: () => () => {} },
    } as unknown as App;

    const ctrl = attachWorldMarkings(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store: slowStore,
      featureSource: null,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 10 },
      renderSender: {
        send: () => {},
        clear: (rk) => clearedKeys.push(rk),
        close: () => {},
      },
      sampleSurface: () => ({
        hit: true,
        rejectedWater: false,
        pos: { ts0: 5, s: 11, u: 0, h: 10 },
        normal: [0, 0, 1] as const,
        tangent: [1, 0, 0] as const,
        sheltered: false,
        distM: 1,
        material: 3,
      }),
    });

    // Stamp before async store.load resolves (with live.tick = NaN).
    doc.dispatchEvent(
      new CustomEvent(WORLD_MARKINGS_ACTION_EVENT, {
        detail: {
          type: 'stamp',
          stampId: 'glyph-star',
          pigment: 'spore-ink',
          radiusM: 0.6,
          rollDeg: 0,
        },
      }),
    );
    expect(events.at(-1)?.counts?.ringCount).toBe(1);

    // Async load resolves with 1 persisted marking -> merged total must be 2!
    resolveLoad(persistedSnap);
    await ctrl.ready;
    expect(events.at(-1)?.counts?.ringCount).toBe(2);
    expect(savedSnaps.at(-1)?.markings).toHaveLength(2);

    // Ring switch must clear departing keyA BEFORE keyB.
    clearedKeys.length = 0;
    for (const cb of ringListeners) {
      cb({
        spec: specB,
        address: { ring: specB.name, overrides: {}, flags: ['world-markings'] },
        spawn: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: specA.ringClass,
        toClass: specB.ringClass,
        keepView: false,
      });
    }
    expect(clearedKeys[0]).toBe(keyA);
    expect(clearedKeys[1]).toBe(keyB);

    // Invalid pigment reports invalid-pigment (not invalid-stamp).
    doc.dispatchEvent(
      new CustomEvent(WORLD_MARKINGS_ACTION_EVENT, {
        detail: {
          type: 'stamp',
          stampId: 'glyph-star',
          pigment: 'not-a-pigment',
          radiusM: 0.6,
          rollDeg: 0,
        },
      }),
    );
    expect(events.at(-1)?.statusMessage?.text).toBe('Choose a mineral pigment from the palette.');

    ctrl.stop();
  });

  it('guards non-string keys, array snapshots, IME composition, Shadow DOM inputs, and visible aria-modal hotkeys', async () => {
    expect(markingFileNameForRingKey(null as unknown as string)).toMatch(/^[0-9a-f]{16}\.json$/);
    const store = createWorldMarkingStore({
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
    });
    expect(await store.load(null as unknown as string, 1000)).toBeNull();
    store.save([] as unknown as WorldMarkingSnapshot);
    await store.flush();
    store.dispose();

    const makeModalDoc = (visible: boolean) =>
      ({
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) =>
          sel === '[aria-modal="true"]:not([hidden])' && visible ? {} : null,
      }) as unknown as Document;

    expect(
      shouldIgnoreMarkingsHotkey(
        {
          code: 'KeyX',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: true,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreMarkingsHotkey(
        {
          code: 'KeyX',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' } as unknown as EventTarget],
          target: { tagName: 'SHADOW-HOST' } as unknown as EventTarget,
        } as unknown as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreMarkingsHotkey(
        {
          code: 'KeyX',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(true),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreMarkingsHotkey(
        {
          code: 'KeyX',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(false);
  });
});
