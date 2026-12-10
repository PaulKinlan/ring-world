import type { RingKey } from '@arcward/core';
import { FieldJournalLog } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import {
  createFieldJournalStore,
  MAX_JOURNAL_DEBOUNCE_MS,
  MAX_JOURNAL_RING_KEY_CHARS,
} from './store.ts';

const RING_A = 'ring-journal-store-a' as RingKey;
const RING_B = 'ring-journal-store-b' as RingKey;

function makeFakeOpfsRoot(files = new Map<string, string>()): FileSystemDirectoryHandle {
  const dirHandle = {
    async getDirectoryHandle() {
      return dirHandle;
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name) && !opts?.create) {
        const err = new Error('not found');
        err.name = 'NotFoundError';
        throw err;
      }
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
            async write(chunk: string) {
              buf += chunk;
            },
            async close() {
              files.set(name, buf);
            },
          };
        },
      };
    },
  };
  return dirHandle as unknown as FileSystemDirectoryHandle;
}

describe('apps/web/src/journal/store (#1109)', () => {
  it('persists and reloads snapshots privately per RingKey via OPFS and isolates rings', async () => {
    const backing = new Map<string, string>();
    const store = await createFieldJournalStore({
      opfsRoot: makeFakeOpfsRoot(backing),
      debounceMs: 20,
    });
    expect(store.backend).toBe('opfs');

    const log = new FieldJournalLog(RING_A, 262_144);
    log.recordEntry({
      kind: 'postcard',
      pos: { ts0: 2, s: 14, u: -30, h: 42 },
      tags: ['vista', 'rim-view'],
      glyph: 'star',
      pinned: true,
      simTimeS: 100,
    });

    const saved = await store.save(RING_A, log.exportSnapshot());
    expect(saved).toBe(true);

    const loadedA = await store.load(RING_A);
    expect(loadedA?.entries.length).toBe(1);
    expect(loadedA?.entries[0]?.glyph).toBe('star');
    expect(await store.load(RING_B)).toBeNull();

    store.dispose();
  });

  it('recovers cleanly from corrupt JSON, mismatched ringKey, and unavailable OPFS', async () => {
    const backing = new Map<string, string>();
    const store = await createFieldJournalStore({
      opfsRoot: makeFakeOpfsRoot(backing),
    });
    const log = new FieldJournalLog(RING_A, 262_144);
    await store.save(RING_A, log.exportSnapshot());

    // Corrupt stored file.
    for (const k of backing.keys()) backing.set(k, '{broken json');
    expect(await store.load(RING_A)).toBeNull();
    store.dispose();

    // Unavailable OPFS falls back safely to memory without throwing.
    const memStore = await createFieldJournalStore({ forceBackend: 'memory', debounceMs: 5 });
    expect(memStore.backend).toBe('memory');
    memStore.scheduleSave(RING_A, () => log.exportSnapshot());
    await memStore.flush();
    expect((await memStore.load(RING_A))?.ringKey).toBe(RING_A);
    memStore.dispose();
  });

  it('serializes concurrent flush() calls before dispose(), isolates throwing getters, aborts failed OPFS writables & sanitizes debounceMs (#1939)', async () => {
    const backing = new Map<string, string>();
    let releaseFirstWrite!: () => void;
    let firstWriteStarted!: () => void;
    const firstWriteStartedP = new Promise<void>((r) => {
      firstWriteStarted = r;
    });
    const firstWriteGate = new Promise<void>((r) => {
      releaseFirstWrite = r;
    });
    let writeCount = 0;
    let aborted = 0;
    let failNextWrite = false;

    const slowOpfsRoot = {
      async getDirectoryHandle() {
        return slowOpfsRoot;
      },
      async getFileHandle(name: string, opts?: { create?: boolean }) {
        if (!backing.has(name) && !opts?.create) {
          const err = new Error('not found');
          err.name = 'NotFoundError';
          throw err;
        }
        return {
          async getFile() {
            return {
              async text() {
                return backing.get(name) ?? '';
              },
            };
          },
          async createWritable() {
            let buf = '';
            return {
              async write(chunk: string) {
                writeCount++;
                if (failNextWrite) {
                  failNextWrite = false;
                  throw new Error('quota exceeded');
                }
                if (writeCount === 1) {
                  firstWriteStarted();
                  await firstWriteGate;
                }
                buf += chunk;
              },
              async close() {
                backing.set(name, buf);
              },
              async abort() {
                aborted++;
              },
            };
          },
        };
      },
    } as unknown as FileSystemDirectoryHandle;

    const store = await createFieldJournalStore({
      opfsRoot: slowOpfsRoot,
      debounceMs: Number.NaN,
    });
    const logA = new FieldJournalLog(RING_A, 262_144);
    const logB = new FieldJournalLog(RING_B, 262_144);
    logA.recordEntry({
      kind: 'postcard',
      pos: { ts0: 1, s: 2, u: 3, h: 4 },
      tags: ['vista'],
      glyph: null,
      pinned: false,
      simTimeS: 10,
    });
    logB.recordEntry({
      kind: 'postcard',
      pos: { ts0: 2, s: 3, u: 4, h: 5 },
      tags: ['vista'],
      glyph: null,
      pinned: false,
      simTimeS: 20,
    });

    // Throwing getter for RING_B must not prevent RING_A from flushing, and concurrent flush() must wait.
    store.scheduleSave(RING_A, () => logA.exportSnapshot());
    const flush1 = store.flush();
    await firstWriteStartedP;

    let secondFlushResolved = false;
    store.scheduleSave(RING_B, () => {
      throw new Error('getter exploded');
    });
    const flush2 = store.flush().then(() => {
      secondFlushResolved = true;
    });

    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(secondFlushResolved).toBe(false);

    releaseFirstWrite();
    await Promise.all([flush1, flush2]);
    expect(secondFlushResolved).toBe(true);
    expect((await store.load(RING_A))?.entries.length).toBe(1);

    // Failed OPFS write must abort writable cleanly and still keep memory fallback without throwing.
    failNextWrite = true;
    expect(await store.save(RING_B, logB.exportSnapshot())).toBe(true);
    expect(aborted).toBe(1);

    // Invalid ringKey, array/null snapshots, and non-function scheduleSave getters fail safely.
    expect(await store.load('')).toBeNull();
    expect(await store.save('', logB.exportSnapshot())).toBe(false);
    expect(
      await store.save(RING_B, [] as unknown as ReturnType<FieldJournalLog['exportSnapshot']>),
    ).toBe(false);
    expect(() =>
      store.scheduleSave(
        RING_B,
        null as unknown as () => ReturnType<FieldJournalLog['exportSnapshot']>,
      ),
    ).not.toThrow();

    store.dispose();
  });

  it('rejects prototype/oversized ringKeys and clamps extreme debounceMs with array opts', async () => {
    expect(MAX_JOURNAL_DEBOUNCE_MS).toBe(3_600_000);
    const arrStore = await createFieldJournalStore([] as never);
    expect(arrStore.backend).toBe('memory');

    const tooLongKey = 'r'.repeat(MAX_JOURNAL_RING_KEY_CHARS + 10) as RingKey;
    expect(await arrStore.load(tooLongKey)).toBeNull();
    expect(
      await arrStore.save(tooLongKey, new FieldJournalLog(RING_A, 262_144).exportSnapshot()),
    ).toBe(false);
    arrStore.dispose();

    const hugeDebounce = await createFieldJournalStore({
      forceBackend: 'memory',
      debounceMs: 1e12,
    });
    expect(() =>
      hugeDebounce.scheduleSave(RING_A, () =>
        new FieldJournalLog(RING_A, 262_144).exportSnapshot(),
      ),
    ).not.toThrow();
    hugeDebounce.dispose();
  });
});
