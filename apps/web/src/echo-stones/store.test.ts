import { RingEchoStoneLog } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createEchoStoneStore,
  ECHO_STONES_OPFS_DIR,
  echoStoneFileNameForRingKey,
  loadEchoPlaybackPolicy,
  MAX_ECHO_STONE_SNAPSHOT_BYTES,
  type OpfsDirectoryHandleLike,
  saveEchoPlaybackPolicy,
} from './store.ts';

const CIRC_M = 131_072;
const RING_A = 'v1:ringlet:amber-reach';

function makeMockOpfs() {
  const dirs = new Map<string, Map<string, string>>();
  let writeCount = 0;

  const makeDir = (name: string): OpfsDirectoryHandleLike => {
    let files = dirs.get(name);
    if (!files) {
      files = new Map();
      dirs.set(name, files);
    }
    const dirFiles = files;
    return {
      async getDirectoryHandle(subName: string) {
        return makeDir(`${name}/${subName}`);
      },
      async getFileHandle(fileName: string, options?: { create?: boolean }) {
        if (!dirFiles.has(fileName)) {
          if (!options?.create) {
            const err = new Error('not found');
            err.name = 'NotFoundError';
            throw err;
          }
          dirFiles.set(fileName, '');
        }
        return {
          async getFile() {
            return {
              async text() {
                return dirFiles.get(fileName) ?? '';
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
                writeCount++;
                dirFiles.set(fileName, buf);
              },
            };
          },
        };
      },
    };
  };

  const root = makeDir('root');
  return {
    root,
    dirs,
    getWriteCount: () => writeCount,
  };
}

function makeSampleSnapshot(rk = RING_A) {
  const log = new RingEchoStoneLog(rk);
  log.applyPlace(
    { ts0: 2, s: 12, u: 4, h: 1 },
    'crystal',
    'beacon',
    { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
    42,
    CIRC_M,
  );
  return log.exportSnapshot();
}

describe('apps/web/src/echo-stones/store', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists snapshots in OPFS with 5 s debounce coalescing and pagehide flush', async () => {
    vi.useFakeTimers();
    const opfs = makeMockOpfs();
    const target = new EventTarget();
    const store = createEchoStoneStore({
      debounceMs: 5_000,
      getOpfsRoot: async () => opfs.root,
      indexedDB: null,
      eventTarget: target,
    });

    try {
      expect(store.backend()).toBe('opfs');
      const snap = makeSampleSnapshot();
      store.save(snap);
      store.save(snap);
      expect(opfs.getWriteCount()).toBe(0);

      // pagehide triggers immediate flush
      target.dispatchEvent(new Event('pagehide'));
      await vi.runAllTimersAsync();
      expect(opfs.getWriteCount()).toBe(1);

      // Fresh store reads back persisted snapshot from OPFS
      const store2 = createEchoStoneStore({
        getOpfsRoot: async () => opfs.root,
        indexedDB: null,
        eventTarget: null,
      });
      const loaded = await store2.load(RING_A, CIRC_M);
      expect(loaded?.stones.length).toBe(1);
      expect(loaded?.stones[0]?.timbre).toBe('crystal');
      expect(loaded?.stones[0]?.cadence).toBe('beacon');
      store2.dispose();
    } finally {
      store.dispose();
    }
  });

  it('rejects corrupt JSON and tampered snapshots safely without throwing', async () => {
    const opfs = makeMockOpfs();
    const fileMap = new Map<string, string>();
    const fileName = echoStoneFileNameForRingKey(RING_A);
    fileMap.set(fileName, '{not valid json');
    opfs.dirs.set(`root/${ECHO_STONES_OPFS_DIR}`, fileMap);

    const rejected: string[] = [];
    const store = createEchoStoneStore({
      getOpfsRoot: async () => opfs.root,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => rejected.push(info.reason),
    });

    try {
      expect(await store.load(RING_A, CIRC_M)).toBeNull();
      expect(rejected).toEqual(['parse-error']);

      // Valid JSON but invalid timbre (prototype pollution attempt)
      fileMap.set(
        fileName,
        JSON.stringify({
          version: 1,
          ringKey: RING_A,
          nextSeq: 2,
          stones: [
            {
              id: 'echo-1',
              pos: { ts0: 0, s: 1, u: 0, h: 0 },
              timbre: '__proto__',
              cadence: 'beacon',
              phrase: { direction: 'here', subject: 'water', distance: 'near', glyph: 'wave' },
              author: 'local',
              createdSimS: 1,
              seq: 1,
            },
          ],
          ops: [],
        }),
      );
      expect(await store.load(RING_A, CIRC_M)).toBeNull();
      expect(rejected).toEqual(['parse-error', 'invalid-snapshot']);
    } finally {
      store.dispose();
    }
  });

  it('falls back gracefully to in-memory storage when OPFS and IndexedDB fail', async () => {
    const store = createEchoStoneStore({
      getOpfsRoot: async () => {
        throw new Error('SecurityError');
      },
      indexedDB: null,
      eventTarget: null,
    });
    try {
      const snap = makeSampleSnapshot();
      store.save(snap);
      await store.flush();
      expect(store.backend()).toBe('memory');
      const loaded = await store.load(RING_A, CIRC_M);
      expect(loaded?.stones.length).toBe(1);
    } finally {
      store.dispose();
    }
  });

  it('defaults playback policy strictly to manual and handles throwing localStorage cleanly', () => {
    const map = new Map<string, string>();
    const okStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
    expect(loadEchoPlaybackPolicy(okStorage)).toBe('manual');
    saveEchoPlaybackPolicy('auto', okStorage);
    expect(loadEchoPlaybackPolicy(okStorage)).toBe('auto');
    saveEchoPlaybackPolicy('manual', okStorage);
    expect(loadEchoPlaybackPolicy(okStorage)).toBe('manual');

    const badStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadEchoPlaybackPolicy(badStorage)).toBe('manual');
    expect(() => saveEchoPlaybackPolicy('auto', badStorage)).not.toThrow();
  });

  it('returns newer pending snapshot if save() races an in-flight OPFS load()', async () => {
    const staleSnap = makeSampleSnapshot(RING_A);
    const newerLog = new RingEchoStoneLog(RING_A);
    newerLog.applyPlace(
      { ts0: 2, s: 12, u: 4, h: 1 },
      'crystal',
      'beacon',
      { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
      42,
      CIRC_M,
    );
    newerLog.applyPlace(
      { ts0: 2, s: 20, u: 4, h: 1 },
      'reed',
      'mystery',
      { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
      84,
      CIRC_M,
    );
    const newerSnap = newerLog.exportSnapshot();

    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const opfs = makeMockOpfs();
    const fileMap = new Map<string, string>();
    fileMap.set(echoStoneFileNameForRingKey(RING_A), JSON.stringify(staleSnap));
    opfs.dirs.set(`root/${ECHO_STONES_OPFS_DIR}`, fileMap);

    const delayedRoot: OpfsDirectoryHandleLike = {
      async getDirectoryHandle(name, options) {
        await readGate;
        return opfs.root.getDirectoryHandle(name, options);
      },
      getFileHandle: (name, options) => opfs.root.getFileHandle(name, options),
    };

    const store = createEchoStoneStore({
      debounceMs: 5_000,
      getOpfsRoot: async () => delayedRoot,
      indexedDB: null,
      eventTarget: null,
    });
    try {
      const loadPromise = store.load(RING_A, CIRC_M);
      store.save(newerSnap);
      releaseRead();
      const loaded = await loadPromise;
      expect(loaded?.stones.length).toBe(2);
      expect(loaded?.stones[1]?.timbre).toBe('reed');
    } finally {
      store.dispose();
    }
  });

  it('serializes concurrent flush() calls, serves in-flight snapshots to load(), aborts failed OPFS writes, and guards invalid inputs (#2018)', async () => {
    let releaseFirstWrite!: () => void;
    const firstWriteGate = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    let closeCount = 0;
    let abortCount = 0;
    let failNextWrite = false;
    const committed = new Map<string, string>();

    const root: OpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return root;
      },
      async getFileHandle(fileName: string) {
        return {
          async getFile() {
            return {
              async text() {
                return committed.get(fileName) ?? '';
              },
            };
          },
          async createWritable() {
            let buf = '';
            return {
              async write(data: string) {
                activeWrites++;
                maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
                try {
                  if (failNextWrite) {
                    failNextWrite = false;
                    throw new Error('disk full');
                  }
                  if (closeCount === 0) await firstWriteGate;
                  buf += data;
                } finally {
                  activeWrites--;
                }
              },
              async close() {
                closeCount++;
                committed.set(fileName, buf);
              },
              async abort() {
                abortCount++;
              },
            };
          },
        };
      },
    };

    const store = createEchoStoneStore({
      debounceMs: 5_000,
      getOpfsRoot: async () => root,
      indexedDB: null,
      eventTarget: null,
    });
    try {
      const snap1 = makeSampleSnapshot(RING_A);
      store.save(snap1);
      const flush1 = store.flush();

      // While flush1 is in flight, load() returns the committing snapshot and a second flush() awaits flush1.
      let flush2Done = false;
      const flush2 = store.flush().then(() => {
        flush2Done = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(flush2Done).toBe(false);
      const midFlushLoad = await store.load(RING_A, CIRC_M);
      expect(midFlushLoad?.stones.length).toBe(1);

      releaseFirstWrite();
      await Promise.all([flush1, flush2]);
      expect(flush2Done).toBe(true);
      expect(maxConcurrentWrites).toBe(1);
      expect(closeCount).toBe(1);

      // Failed OPFS write aborts writable instead of calling close().
      failNextWrite = true;
      store.save(snap1);
      await store.flush();
      expect(abortCount).toBe(1);
      expect(closeCount).toBe(1);

      // Guard invalid load/save arguments cleanly.
      expect(await store.load(RING_A, 0)).toBeNull();
      expect(await store.load(RING_A, Number.NaN)).toBeNull();
      expect(await store.load(null as unknown as string, CIRC_M)).toBeNull();
      expect(() => store.save(null as unknown as typeof snap1)).not.toThrow();
    } finally {
      store.dispose();
    }

    // Throwing onRejected callback is isolated.
    const badOpfs = makeMockOpfs();
    const badMap = new Map<string, string>();
    badMap.set(echoStoneFileNameForRingKey(RING_A), '{bad');
    badOpfs.dirs.set(`root/${ECHO_STONES_OPFS_DIR}`, badMap);
    const storeBadCb = createEchoStoneStore({
      getOpfsRoot: async () => badOpfs.root,
      indexedDB: null,
      eventTarget: null,
      onRejected: () => {
        throw new Error('observer boom');
      },
    });
    try {
      expect(await storeBadCb.load(RING_A, CIRC_M)).toBeNull();
    } finally {
      storeBadCb.dispose();
    }
  });

  it('rejects oversized OPFS snapshots before JSON.parse and guards IDB wrapper own-property unwrap', async () => {
    const opfs = makeMockOpfs();
    const fileMap = new Map<string, string>();
    const fileName = echoStoneFileNameForRingKey(RING_A);
    // Exceed MAX_ECHO_STONE_SNAPSHOT_BYTES with valid-looking padding; JSON.parse must never run.
    const huge = `{"pad":"${'a'.repeat(MAX_ECHO_STONE_SNAPSHOT_BYTES + 16)}"}`;
    fileMap.set(fileName, huge);
    opfs.dirs.set(`root/${ECHO_STONES_OPFS_DIR}`, fileMap);

    const parseSpy = vi.spyOn(JSON, 'parse');
    const rejected: string[] = [];
    const store = createEchoStoneStore({
      getOpfsRoot: async () => opfs.root,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => rejected.push(info.reason),
    });

    try {
      expect(await store.load(RING_A, CIRC_M)).toBeNull();
      expect(parseSpy).not.toHaveBeenCalled();
      expect(rejected).toEqual(['invalid-snapshot']);

      // Multi-byte UTF-8 payload under char limit but over byte limit is also rejected pre-parse.
      const multiByte = 'é'.repeat(Math.floor(MAX_ECHO_STONE_SNAPSHOT_BYTES / 2) + 8);
      expect(multiByte.length).toBeLessThanOrEqual(MAX_ECHO_STONE_SNAPSHOT_BYTES);
      fileMap.set(fileName, multiByte);
      expect(await store.load(RING_A, CIRC_M)).toBeNull();
      expect(parseSpy).not.toHaveBeenCalled();
      expect(rejected).toEqual(['invalid-snapshot', 'invalid-snapshot']);
    } finally {
      parseSpy.mockRestore();
      store.dispose();
    }

    // Inherited-prototype `snapshot` property on an IDB record must NOT be unwrapped.
    const validSnap = makeSampleSnapshot(RING_A);
    const protoRecord = Object.create({ snapshot: validSnap });
    const fakeIdb = {
      open() {
        const req = {
          result: {
            objectStoreNames: { contains: () => true },
            transaction() {
              return {
                objectStore() {
                  return {
                    get() {
                      const getReq = {
                        result: protoRecord,
                        onsuccess: null as (() => void) | null,
                        onerror: null as (() => void) | null,
                      };
                      queueMicrotask(() => getReq.onsuccess?.());
                      return getReq;
                    },
                  };
                },
                oncomplete: null as (() => void) | null,
                onerror: null as (() => void) | null,
                onabort: null as (() => void) | null,
              };
            },
            close() {},
          },
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onupgradeneeded: null as (() => void) | null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    } as unknown as IDBFactory;

    const idbRejected: string[] = [];
    const idbStore = createEchoStoneStore({
      getOpfsRoot: null,
      indexedDB: fakeIdb,
      eventTarget: null,
      onRejected: (_rk, info) => idbRejected.push(info.reason),
    });
    try {
      expect(await idbStore.load(RING_A, CIRC_M)).toBeNull();
      expect(idbRejected).toEqual(['invalid-snapshot']);
    } finally {
      idbStore.dispose();
    }
  });
});
