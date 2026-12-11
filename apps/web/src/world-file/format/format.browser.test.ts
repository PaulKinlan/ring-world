// The .arcward format in Chromium against real IndexedDB, the real private file system and
// real localStorage, in stores of this test's own (test files share one browser profile,
// so the game's real stores are left alone).
import { afterAll, describe, expect, it } from 'vitest';
import {
  createSaveRegistry,
  defineStorageSave,
  type SaveRecord,
} from '../../save-registry/index.ts';
import { WorldFileError } from './errors.ts';
import { exportWorld } from './export.ts';
import { importWorld, readWorldFile } from './import.ts';

const ID = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const DB = `arcward-world-file-test-${ID}`;
const DIR = `arcward-world-file-test-${ID}`;
const KEY = `arcward.world-file-test-${ID}.`;

const registry = createSaveRegistry();
registry.registerSave(
  defineStorageSave({
    name: 'test-world',
    version: 1,
    kind: 'world',
    owner: 'apps/web/src/world-file/format',
    holds: 'test records in a database and in files',
    perRing: true,
    locations: [
      {
        area: 'idb',
        name: DB,
        idb: { version: 1, stores: [{ name: 'rings', keyPath: 'ringKey' }] },
      },
      { area: 'opfs', name: DIR },
    ],
  }),
);
registry.registerSave(
  defineStorageSave({
    name: 'test-settings',
    version: 1,
    kind: 'settings',
    owner: 'apps/web/src/world-file/format',
    holds: 'test settings in local storage',
    locations: [{ area: 'local', name: KEY, match: 'prefix' }],
  }),
);

const encoder = new TextEncoder();
const RECORDS: SaveRecord[] = [
  {
    area: 'idb',
    db: DB,
    store: 'rings',
    key: 'amber-hollow',
    value: {
      ringKey: 'amber-hollow',
      cells: new Uint8Array([1, 2, 3, 250]),
      heights: new Float32Array([0.5, -8]),
      visited: new Date(1_797_000_000_000),
      note: 'Cairn by the río ✓',
    },
  },
  {
    area: 'idb',
    db: DB,
    store: 'rings',
    key: 'tessaly-dawn',
    value: { ringKey: 'tessaly-dawn', cells: new Uint8Array(0) },
  },
  {
    area: 'opfs',
    path: `${DIR}/0a1b2c3d.json`,
    bytes: encoder.encode('{"ringKey":"amber-hollow","edits":[1,2]}'),
  },
];
const SETTINGS: SaveRecord[] = [{ area: 'local', key: `${KEY}options`, value: '{"fov":80}' }];

const world = () =>
  registry.getSave('test-world') as NonNullable<ReturnType<typeof registry.getSave>>;
const settings = () =>
  registry.getSave('test-settings') as NonNullable<ReturnType<typeof registry.getSave>>;

async function wipe(): Promise<void> {
  await world().restore([], 'replace');
  await settings().restore([], 'replace');
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(DIR, { recursive: true }).catch(() => {});
}

afterAll(wipe);

async function fileBytes(): Promise<Uint8Array> {
  return new Uint8Array(
    await new Response(exportWorld({ registry, build: 'browser-test' })).arrayBuffer(),
  );
}

describe('.arcward in the browser', () => {
  it('writes real stores to a file and reads them back exactly', async () => {
    await world().restore(RECORDS, 'replace');
    await settings().restore(SETTINGS, 'replace');
    const file = await fileBytes();

    await wipe();
    expect(await world().dump()).toEqual([]);
    expect(localStorage.getItem(`${KEY}options`)).toBeNull();

    // A Blob stream is what the file picker and a file input hand over.
    const report = await importWorld(new Blob([file as BlobPart]).stream(), {
      mode: 'replace',
      registry,
    });
    expect(report.records).toBe(4);
    expect(report.header.build).toBe('browser-test');
    expect(await world().dump()).toEqual(RECORDS);
    expect(await settings().dump()).toEqual(SETTINGS);
  });

  it('a damaged file changes nothing in real storage', async () => {
    await world().restore(RECORDS, 'replace');
    await settings().restore(SETTINGS, 'replace');
    const file = await fileBytes();
    await world().restore([RECORDS[1] as SaveRecord], 'replace');
    const before = await world().dump();

    const cut = file.slice(0, file.byteLength - 9);
    await expect(
      importWorld(new Blob([cut as BlobPart]).stream(), { mode: 'replace', registry }),
    ).rejects.toBeInstanceOf(WorldFileError);
    const flipped = file.slice();
    const mid = Math.floor(flipped.byteLength / 2);
    flipped[mid] = (flipped[mid] as number) ^ 0x10;
    await expect(
      importWorld(new Blob([flipped as BlobPart]).stream(), { mode: 'replace', registry }),
    ).rejects.toBeInstanceOf(WorldFileError);
    await expect(
      readWorldFile(new Blob(['not a world file at all']).stream()),
    ).rejects.toMatchObject({ code: 'not-a-world-file' });
    expect(await world().dump()).toEqual(before);
  });

  it('merge adds the ring the player lacks and keeps the one they have', async () => {
    await world().restore(RECORDS, 'replace');
    const file = await fileBytes();
    const mine: SaveRecord = {
      area: 'idb',
      db: DB,
      store: 'rings',
      key: 'amber-hollow',
      value: { ringKey: 'amber-hollow', cells: new Uint8Array([7]) },
    };
    await world().restore([mine], 'replace');
    const report = await importWorld(new Blob([file as BlobPart]).stream(), {
      mode: 'merge',
      registry,
    });
    expect(report.sections.find((s) => s.name === 'test-world')).toMatchObject({
      mode: 'merge',
      written: 2,
      kept: 1,
    });
    const now = await world().dump();
    expect(now).toContainEqual(mine);
    expect(now).toContainEqual(RECORDS[1]);
  });
});
