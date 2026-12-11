// Registry rules and the storage-layer dump/restore, with a fake localStorage (Node).
import { describe, expect, it } from 'vitest';
import { createSaveRegistry } from './registry.ts';
import { approxBytes, defineStorageSave, observeBrowserStorage } from './storage.ts';
import { createGameSaveRegistry, SAVE_SPECS } from './stores.ts';
import { isExportedKind, type SaveEnv, type SaveRecord } from './types.ts';

function fakeStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  } as Storage;
}

const envWith = (local: Storage): SaveEnv => ({
  local,
  session: null,
  idb: null,
  opfsRoot: null,
  caches: null,
});

const spec = (over: object = {}) => ({
  name: 'building',
  version: 1,
  kind: 'world' as const,
  owner: 'apps/web/src/building',
  holds: 'test',
  locations: [{ area: 'local' as const, name: 'arcward:building:', match: 'prefix' as const }],
  perRing: true,
  ...over,
});

describe('createSaveRegistry', () => {
  it('lists what was registered, sorted, and finds owners', () => {
    const r = createSaveRegistry();
    r.registerSave(defineStorageSave(spec()));
    r.registerSave(
      defineStorageSave(
        spec({
          name: 'a11y',
          kind: 'settings',
          locations: [{ area: 'local', name: 'arcward.a11y.v1' }],
        }),
      ),
    );
    r.registerSave(
      defineStorageSave(
        spec({ name: 'tiles', kind: 'cache', locations: [{ area: 'opfs', name: 'tiles' }] }),
      ),
    );
    expect(r.listSaves().map((d) => d.name)).toEqual(['a11y', 'building', 'tiles']);
    expect(r.listSaves({ exportedOnly: true }).map((d) => d.name)).toEqual(['a11y', 'building']);
    expect(r.ownerOf('local', 'arcward:building:tessaly-dawn')?.name).toBe('building');
    expect(r.ownerOf('session', 'arcward:building:tessaly-dawn')).toBeUndefined();
    expect(
      r.findUnregistered([
        { area: 'local', name: 'arcward.a11y.v1' },
        { area: 'idb', name: 'arcward-new-thing' },
      ]),
    ).toEqual([{ area: 'idb', name: 'arcward-new-thing' }]);
  });

  it('refuses duplicates, overlapping claims and incomplete definitions', () => {
    const r = createSaveRegistry();
    r.registerSave(defineStorageSave(spec()));
    expect(() => r.registerSave(defineStorageSave(spec()))).toThrow(/already there/);
    expect(() =>
      r.registerSave(
        defineStorageSave(
          spec({ name: 'other', locations: [{ area: 'local', name: 'arcward:building:x' }] }),
        ),
      ),
    ).toThrow(/already claims/);
    expect(() => r.registerSave(defineStorageSave(spec({ name: 'Bad Name' })))).toThrow(/bad name/);
    expect(() => r.registerSave(defineStorageSave(spec({ name: 'v0', version: 0 })))).toThrow(
      /version/,
    );
    expect(() => r.registerSave(defineStorageSave(spec({ name: 'none', locations: [] })))).toThrow(
      /no location/,
    );
    expect(() =>
      r.registerSave(
        defineStorageSave(spec({ name: 'db', locations: [{ area: 'idb', name: 'some-db' }] })),
      ),
    ).toThrow(/no schema/);
  });
});

describe('the game list', () => {
  it('registers every entry of SAVE_SPECS without a clash', () => {
    const r = createGameSaveRegistry(envWith(fakeStorage()));
    expect(r.listSaves()).toHaveLength(SAVE_SPECS.length);
    for (const def of r.listSaves()) {
      expect(def.owner, def.name).toMatch(/^(apps|packages)\//);
      expect(def.holds.length, def.name).toBeGreaterThan(8);
      if (!isExportedKind(def.kind)) expect(def.canMerge, def.name).toBe(false);
    }
  });

  it('never exports or restores caches, device facts or session marks', async () => {
    const local = fakeStorage({ 'arcward.quality-preset.v1': 'low' });
    const r = createGameSaveRegistry(envWith(local));
    const quality = r.getSave('quality-preset');
    expect(await quality?.dump()).toEqual([]);
    await expect(
      quality?.restore(
        [{ area: 'local', key: 'arcward.quality-preset.v1', value: '"low"' }],
        'replace',
      ),
    ).rejects.toThrow(/never loaded/);
    expect(local.getItem('arcward.quality-preset.v1')).toBe('low');
  });
});

describe('dump and restore over localStorage', () => {
  const a = JSON.stringify({ ringKey: 'a', parts: [1] });
  const b = JSON.stringify({ ringKey: 'b', parts: [2] });

  it('dumps only its own keys and restores them exactly', async () => {
    const local = fakeStorage({
      'arcward:building:a': a,
      'arcward:building:b': b,
      'arcward.a11y.v1': '{}',
    });
    const def = defineStorageSave(spec(), envWith(local));
    const records = await def.dump();
    expect(records).toEqual([
      { area: 'local', key: 'arcward:building:a', value: a },
      { area: 'local', key: 'arcward:building:b', value: b },
    ]);
    const fresh = fakeStorage({ 'arcward.a11y.v1': '{"keep":1}' });
    const target = defineStorageSave(spec(), envWith(fresh));
    expect(await target.restore(records, 'replace')).toEqual({ written: 2, kept: 0, removed: 0 });
    expect(await target.dump()).toEqual(records);
    expect(fresh.getItem('arcward.a11y.v1')).toBe('{"keep":1}');
  });

  it('replace removes what the file does not have; merge keeps what the player has', async () => {
    const mine = JSON.stringify({ ringKey: 'a', parts: [9] });
    const incoming: SaveRecord[] = [
      { area: 'local', key: 'arcward:building:a', value: a },
      { area: 'local', key: 'arcward:building:b', value: b },
    ];
    const merged = fakeStorage({ 'arcward:building:a': mine, 'arcward:building:c': '{}' });
    const def = defineStorageSave(spec(), envWith(merged));
    expect(def.canMerge).toBe(true);
    expect(await def.restore(incoming, 'merge')).toEqual({ written: 1, kept: 1, removed: 0 });
    expect(merged.getItem('arcward:building:a')).toBe(mine);
    expect(merged.getItem('arcward:building:b')).toBe(b);
    expect(merged.getItem('arcward:building:c')).toBe('{}');

    expect(await def.restore(incoming, 'replace')).toEqual({ written: 2, kept: 0, removed: 1 });
    expect(merged.getItem('arcward:building:a')).toBe(a);
    expect(merged.getItem('arcward:building:c')).toBeNull();
  });

  it('refuses bad records and writes nothing', async () => {
    const local = fakeStorage({ 'arcward:building:a': a });
    const def = defineStorageSave(spec({ maxRecordBytes: 64, maxRecords: 2 }), envWith(local));
    const good: SaveRecord = { area: 'local', key: 'arcward:building:b', value: b };
    const bad: [string, SaveRecord[]][] = [
      [
        'key this store does not use',
        [good, { area: 'local', key: 'arcward.a11y.v1', value: '{}' }],
      ],
      ['not valid JSON', [good, { area: 'local', key: 'arcward:building:c', value: '{oops' }]],
      [
        'larger than',
        [good, { area: 'local', key: 'arcward:building:c', value: `"${'x'.repeat(80)}"` }],
      ],
      ['appears twice', [good, good]],
      ['the limit is', [good, good, good]],
      [
        'not text',
        [good, { area: 'local', key: 'arcward:building:c', value: 5 as unknown as string }],
      ],
      ['does not use', [good, { area: 'opfs', path: '../etc', bytes: new Uint8Array(1) }]],
      ['does not use', [good, { area: 'idb', db: 'x', store: 'rings', key: 'a', value: {} }]],
      [
        'key this store does not use',
        [good, { area: 'local', key: 'arcward:building:\u0000', value: '{}' }],
      ],
    ];
    for (const [why, records] of bad) {
      expect(def.validate(records).problems.join(' '), why).toContain(why);
      await expect(def.restore(records, 'replace')).rejects.toThrow(/was not restored/);
    }
    expect(def.validate(null as unknown as SaveRecord[]).ok).toBe(false);
    expect(await def.dump()).toEqual([{ area: 'local', key: 'arcward:building:a', value: a }]);
    await expect(
      defineStorageSave(spec({ canMerge: false }), envWith(local)).restore([good], 'merge'),
    ).rejects.toThrow(/cannot be merged/);
  });

  it('accepts plain text where the store says so', () => {
    const def = defineStorageSave(
      spec({
        name: 'audio-mute',
        kind: 'settings',
        perRing: false,
        text: 'text',
        locations: [{ area: 'local', name: 'arcward.audio.muted.v1' }],
      }),
      envWith(fakeStorage()),
    );
    expect(def.canMerge).toBe(false);
    expect(
      def.validate([{ area: 'local', key: 'arcward.audio.muted.v1', value: 'muted' }]).ok,
    ).toBe(true);
  });
});

describe('helpers', () => {
  it('observeBrowserStorage lists keys by area', async () => {
    const seen = await observeBrowserStorage({
      local: fakeStorage({ one: '1' }),
      session: fakeStorage({ two: '2' }),
      idb: null,
      opfsRoot: null,
      caches: null,
    });
    expect(seen).toEqual([
      { area: 'local', name: 'one' },
      { area: 'session', name: 'two' },
    ]);
  });

  it('approxBytes counts strings, binary and nesting, and survives cycles', () => {
    expect(approxBytes('abcd')).toBe(8);
    expect(approxBytes(new Uint8Array(100))).toBe(100);
    const loop: Record<string, unknown> = { a: [1, 2] };
    loop.self = loop;
    expect(approxBytes(loop)).toBeGreaterThan(16);
    expect(approxBytes({ big: 'x'.repeat(1000) }, 10)).toBeGreaterThan(10);
  });
});
