import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { RingMarkingLog, type WorldMarkingSnapshot } from './sim-mirror.ts';
import {
  createWorldMarkingStore,
  markingFileNameForRingKey,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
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
});
