// Dump and restore against real IndexedDB and the real private file system, through a real
// store (the field journal), so the storage-layer route is proven to give the owner back
// what it saved.
import type { RingKey } from '@arcward/core';
import { FieldJournalLog } from '@arcward/sim';
import { afterEach, describe, expect, it } from 'vitest';
import { createFieldJournalStore } from '../journal/store.ts';
import { defineStorageSave, observeBrowserStorage } from './storage.ts';
import { createGameSaveRegistry } from './stores.ts';
import type { SaveRecord } from './types.ts';

const RING = 'save-registry-test-ring' as RingKey;
const JOURNAL_DB = 'arcward-field-journal-v1';
const JOURNAL_DIR = 'arcward-field-journal';
const TEST_DB = 'arcward-save-registry-test';

function journalSnapshot() {
  const log = new FieldJournalLog(RING, 262_144);
  log.recordEntry({
    kind: 'postcard',
    pos: { ts0: 2, s: 14, u: -30, h: 42 },
    tags: ['vista'],
    glyph: 'star',
    pinned: true,
    simTimeS: 100,
  });
  return log.exportSnapshot();
}

const deleteDb = (name: string) =>
  new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });

const dbExists = async (name: string) => (await indexedDB.databases()).some((d) => d.name === name);

async function removeJournalFile(): Promise<void> {
  // Only this test's own ring file: other test files may be using the journal folder.
  const records = await createGameSaveRegistry().getSave('field-journal')?.dump();
  const root = await navigator.storage.getDirectory();
  for (const r of records ?? []) {
    if (r.area !== 'opfs' || !new TextDecoder().decode(r.bytes).includes(RING)) continue;
    const [dir, file] = r.path.split('/') as [string, string];
    await (await root.getDirectoryHandle(dir)).removeEntry(file).catch(() => {});
  }
}

const mine = (records: SaveRecord[]) =>
  records.filter((r) =>
    r.area === 'opfs'
      ? new TextDecoder().decode(r.bytes).includes(RING)
      : JSON.stringify(r).includes(RING),
  );

afterEach(async () => {
  await deleteDb(TEST_DB);
  await removeJournalFile();
});

describe('the field journal, through the registry', () => {
  const journal = () => {
    const def = createGameSaveRegistry().getSave('field-journal');
    if (!def) throw new Error('field-journal is not registered');
    return def;
  };

  async function saveThenRestore(backend: 'idb' | 'opfs'): Promise<void> {
    const store = await createFieldJournalStore({ forceBackend: backend });
    expect(store.backend).toBe(backend);
    expect(await store.save(RING, journalSnapshot())).toBe(true);
    const saved = await store.load(RING);
    expect(saved?.entries.length).toBe(1);
    store.dispose();

    const records = mine(await journal().dump());
    expect(records.map((r) => r.area)).toEqual([backend]);
    expect(journal().validate(records).ok).toBe(true);

    // Lose it, then bring it back from the records alone.
    if (backend === 'idb') await deleteDb(JOURNAL_DB);
    else await removeJournalFile();
    expect(mine(await journal().dump())).toEqual([]);
    const report = await journal().restore(records, 'merge');
    expect(report.written).toBe(1);

    const again = await createFieldJournalStore({ forceBackend: backend });
    expect(await again.load(RING)).toEqual(saved);
    again.dispose();
    expect(mine(await journal().dump())).toEqual(records);
  }

  it('round trips through IndexedDB, recreating the database as its owner would', async () => {
    await saveThenRestore('idb');
    await deleteDb(JOURNAL_DB);
  });

  it('round trips through the private file system', async () => {
    await saveThenRestore('opfs');
  });

  it('is seen by observeBrowserStorage and claimed by the registry', async () => {
    const store = await createFieldJournalStore({ forceBackend: 'opfs' });
    await store.save(RING, journalSnapshot());
    store.dispose();
    const seen = await observeBrowserStorage();
    expect(seen).toContainEqual({ area: 'opfs', name: JOURNAL_DIR });
    expect(createGameSaveRegistry().ownerOf('opfs', JOURNAL_DIR)?.name).toBe('field-journal');
  });
});

describe('a per-ring database', () => {
  const def = () =>
    defineStorageSave({
      name: 'test-rings',
      version: 1,
      kind: 'world',
      owner: 'apps/web/src/save-registry',
      holds: 'test records',
      perRing: true,
      locations: [
        {
          area: 'idb',
          name: TEST_DB,
          idb: { version: 1, stores: [{ name: 'rings', keyPath: 'ringKey' }] },
        },
      ],
    });

  it('dumping a database that does not exist does not create it', async () => {
    await deleteDb(TEST_DB);
    expect(await def().dump()).toEqual([]);
    expect(await dbExists(TEST_DB)).toBe(false);
  });

  it('restores records with binary values, replaces and merges', async () => {
    const a: SaveRecord = {
      area: 'idb',
      db: TEST_DB,
      store: 'rings',
      key: 'a',
      value: { ringKey: 'a', cells: new Uint8Array([1, 2, 3]), note: 'héllo' },
    };
    const b: SaveRecord = { ...a, key: 'b', value: { ringKey: 'b', cells: new Uint8Array(0) } };
    expect(await def().restore([a, b], 'replace')).toEqual({ written: 2, kept: 0, removed: 0 });
    expect(await def().dump()).toEqual([a, b]);

    const a2: SaveRecord = { ...a, value: { ringKey: 'a', cells: new Uint8Array([9]) } };
    expect(await def().restore([a2], 'merge')).toEqual({ written: 0, kept: 1, removed: 0 });
    expect(await def().dump()).toEqual([a, b]);
    expect(await def().restore([a2], 'replace')).toEqual({ written: 1, kept: 0, removed: 1 });
    expect(await def().dump()).toEqual([a2]);
  });

  it('refuses a record that does not carry its own key, and one that is too large', async () => {
    const wrong: SaveRecord = {
      area: 'idb',
      db: TEST_DB,
      store: 'rings',
      key: 'a',
      value: { ringKey: 'b' },
    };
    const huge: SaveRecord = {
      ...wrong,
      value: { ringKey: 'a', cells: new Uint8Array(2 * 1024 * 1024) },
    };
    const other: SaveRecord = { ...wrong, store: 'elsewhere', value: { ringKey: 'a' } };
    expect(def().validate([wrong]).problems[0]).toContain('does not carry its own key');
    expect(def().validate([huge]).problems[0]).toContain('larger than');
    expect(def().validate([other]).problems[0]).toContain('does not use');
    await expect(def().restore([wrong], 'replace')).rejects.toThrow(/was not restored/);
    expect(await dbExists(TEST_DB)).toBe(false);
  });
});
