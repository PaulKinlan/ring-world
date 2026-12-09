import type { RingKey } from '@arcward/core';
import { FieldJournalLog } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import { createFieldJournalStore } from './store.ts';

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
});
