import { RingEchoStoneLog } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createEchoStoneStore,
  ECHO_STONES_OPFS_DIR,
  echoStoneFileNameForRingKey,
  loadEchoPlaybackPolicy,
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
});
