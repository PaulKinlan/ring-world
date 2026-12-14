// The .arcward format over a fake localStorage (Node): round trip, refusals that leave
// storage untouched, old versions, ring-only files, rollback and a fuzz test.
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  createGameSaveRegistry,
  createSaveRegistry,
  defineStorageSave,
  type SaveDefinition,
  type SaveEnv,
  type SaveRegistry,
  type StorageSaveSpec,
} from '../../save-registry/index.ts';
import { WorldFileError } from './errors.ts';
import { exportWorld, recordRing } from './export.ts';
import { frame, jsonFrame, recordFrame } from './frames.ts';
import { importWorld, readWorldFile, WorldRecoveryError } from './import.ts';
import {
  FRAME_END,
  FRAME_HEADER,
  FRAME_RECORD,
  FRAME_SECTION,
  MAX_FRAME_BYTES,
  WORLD_FILE_MAGIC,
} from './limits.ts';
import { decodeValue, encodeValue } from './value-codec.ts';

function fakeStorage(initial: Record<string, string> = {}): Storage & { snapshot(): string } {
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
    snapshot: () => JSON.stringify([...map].sort()),
  } as Storage & { snapshot(): string };
}

const SPECS: StorageSaveSpec[] = [
  {
    name: 'building',
    version: 1,
    kind: 'world',
    owner: 'apps/web/src/building',
    holds: 'test structures',
    perRing: true,
    holdsText: true,
    locations: [{ area: 'local', name: 'arcward:building:', match: 'prefix' }],
  },
  {
    name: 'options',
    version: 1,
    kind: 'settings',
    owner: 'packages/ui/src/panels/options',
    holds: 'test options',
    locations: [{ area: 'local', name: 'arcward.options.v1' }],
  },
  {
    name: 'quality-preset',
    version: 1,
    kind: 'device',
    owner: 'apps/web/src',
    holds: 'test device fact',
    locations: [{ area: 'local', name: 'arcward.quality-preset.v1' }],
  },
];

function world(initial: Record<string, string>, specs = SPECS) {
  const local = fakeStorage(initial);
  const env: SaveEnv = { local, session: null, idb: null, opfsRoot: null, caches: null };
  const registry: SaveRegistry = createSaveRegistry();
  for (const spec of specs) registry.registerSave(defineStorageSave(spec, env));
  return { local, registry };
}

const MINE = {
  'arcward:building:amber-hollow': JSON.stringify({ ringKey: 'amber-hollow', parts: [1, 2, 3] }),
  'arcward:building:tessaly-dawn': JSON.stringify({ ringKey: 'tessaly-dawn', parts: ['wall'] }),
  'arcward.options.v1': JSON.stringify({ fov: 80, note: 'héllo ✓' }),
  'arcward.quality-preset.v1': 'low',
};

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** A stream that hands the bytes over in small uneven pieces, as a real file read can. */
function streamOf(bytes: Uint8Array, piece = 7): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.byteLength) return controller.close();
      const size = Math.max(1, (piece * (1 + (at % 5))) | 0);
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  return bytesOf(
    streamOf(bytes, 4096).pipeThrough(
      new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    ),
  );
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  return bytesOf(
    streamOf(bytes, 4096).pipeThrough(
      new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    ),
  );
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

const prefix = (version = 1, packing = 1): Uint8Array => {
  const out = new Uint8Array(12);
  out.set(WORLD_FILE_MAGIC);
  new DataView(out.buffer).setUint16(8, version, true);
  new DataView(out.buffer).setUint16(10, packing, true);
  return out;
};

/** Builds a file from raw frames, to make files the exporter never would. */
const fileOf = async (frames: Uint8Array[], version = 1): Promise<Uint8Array> =>
  concat(prefix(version), await gzip(concat(...frames)));

const header = (sections: string[], extra: object = {}) =>
  jsonFrame(FRAME_HEADER, {
    app: 'arcward',
    format: 1,
    build: 'test',
    savedAt: '2026-12-11T00:00:00.000Z',
    sections,
    ...extra,
  });
const section = (name: string, records: number, version = 1) =>
  jsonFrame(FRAME_SECTION, { name, version, records });
const end = (sections: number, records: number) => jsonFrame(FRAME_END, { sections, records });
const building = (ring: string, value = JSON.stringify({ ringKey: ring })) =>
  recordFrame({ area: 'local', key: `arcward:building:${ring}`, value });

async function refused(
  file: Uint8Array,
  code: string,
  target = world({ 'arcward.options.v1': '{"mine":true}' }),
): Promise<WorldFileError> {
  const before = target.local.snapshot();
  const err = await importWorld(streamOf(file), {
    mode: 'replace',
    registry: target.registry,
  }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected a ${code} refusal`).toBeInstanceOf(WorldFileError);
  expect((err as WorldFileError).code).toBe(code);
  expect(target.local.snapshot(), 'storage must be untouched').toBe(before);
  return err as WorldFileError;
}

describe('round trip', () => {
  it('reads back exactly what was written, and leaves device facts out', async () => {
    const mine = world(MINE);
    const progress: string[] = [];
    const file = await bytesOf(
      exportWorld({
        registry: mine.registry,
        build: 'abc1234',
        now: () => new Date('2026-12-11T12:00:00Z'),
        onProgress: (p) => progress.push(`${p.index}/${p.total} ${p.section}`),
      }),
    );
    expect([...file.subarray(0, 8)]).toEqual([...WORLD_FILE_MAGIC]);
    expect(progress).toEqual(['1/2 building', '2/2 options']);

    const contents = await readWorldFile(streamOf(file));
    expect(contents.header).toEqual({
      app: 'arcward',
      format: 1,
      build: 'abc1234',
      savedAt: '2026-12-11T12:00:00.000Z',
      sections: ['building', 'options'],
    });
    expect(contents.sections.map((s) => [s.name, s.records.length])).toEqual([
      ['building', 2],
      ['options', 1],
    ]);

    const theirs = world({ 'arcward.quality-preset.v1': 'ultra', 'arcward:building:old': '{}' });
    const report = await importWorld(streamOf(file), {
      mode: 'replace',
      registry: theirs.registry,
    });
    expect(report.records).toBe(3);
    expect(report.sections).toEqual([
      { name: 'building', mode: 'replace', holdsText: true, written: 2, kept: 0, removed: 1 },
      { name: 'options', mode: 'replace', holdsText: false, written: 1, kept: 0, removed: 0 },
    ]);
    const expected = { ...MINE, 'arcward.quality-preset.v1': 'ultra' };
    expect(theirs.local.snapshot()).toBe(fakeStorage(expected).snapshot());

    // Exporting what was imported gives the same sections again.
    const again = await readWorldFile(
      streamOf(await bytesOf(exportWorld({ registry: theirs.registry }))),
    );
    expect(again.sections).toEqual(contents.sections);
  });

  it('merge keeps what the player has, adds the rest, and replaces settings', async () => {
    const file = await bytesOf(exportWorld({ registry: world(MINE).registry }));
    const kept = JSON.stringify({ ringKey: 'amber-hollow', parts: ['mine'] });
    const theirs = world({
      'arcward:building:amber-hollow': kept,
      'arcward.options.v1': '{"fov":60}',
    });
    const report = await importWorld(streamOf(file), { mode: 'merge', registry: theirs.registry });
    expect(report.sections.map((s) => [s.name, s.mode, s.written, s.kept])).toEqual([
      ['building', 'merge', 1, 1],
      ['options', 'replace', 1, 0],
    ]);
    expect(theirs.local.getItem('arcward:building:amber-hollow')).toBe(kept);
    expect(theirs.local.getItem('arcward:building:tessaly-dawn')).toBe(
      MINE['arcward:building:tessaly-dawn'],
    );
    expect(theirs.local.getItem('arcward.options.v1')).toBe(MINE['arcward.options.v1']);
  });

  it('merges every progress store by record and preserves existing atlas data (#5974)', async () => {
    const key = 'arcward.atlas.v1';
    const game = (local: Storage) =>
      createGameSaveRegistry({ local, session: null, idb: null, opfsRoot: null, caches: null });
    const local = fakeStorage({ [key]: '["mine"]' });
    const registry = game(local);
    const incoming = fakeStorage();
    const file = () => exportWorld({ registry: game(incoming) });
    const merge = () => importWorld(file(), { mode: 'merge', registry });
    const empty = await merge();
    expect(local.getItem(key)).toBe('["mine"]');
    for (const save of registry.listSaves({ exportedOnly: true })) {
      if (save.kind !== 'progress') continue;
      expect(
        empty.sections.find((section) => section.name === save.name),
        save.name,
      ).toMatchObject({ mode: 'merge', removed: 0 });
    }
    incoming.setItem(key, '["theirs"]');
    incoming.setItem('arcward.fasttravel.v1', '[]');
    const conflict = await merge();
    expect(
      conflict.sections.find((section) => section.name === 'ring-atlas-bookmarks'),
    ).toMatchObject({ written: 0, kept: 1, removed: 0 });
    expect(local.getItem(key)).toBe('["mine"]');
    expect(local.getItem('arcward.fasttravel.v1')).toBe('[]');
    await importWorld(file(), { mode: 'replace', registry });
    expect(local.getItem(key)).toBe('["theirs"]');
  });

  it('include leaves sections out on the way in and on the way out', async () => {
    const notSettings = (s: SaveDefinition) => s.kind !== 'settings';
    const file = await bytesOf(exportWorld({ registry: world(MINE).registry }));
    const theirs = world({ 'arcward.options.v1': '{"fov":60}' });
    const report = await importWorld(streamOf(file), {
      mode: 'replace',
      registry: theirs.registry,
      include: notSettings,
    });
    expect(report.excluded).toEqual(['options']);
    expect(theirs.local.getItem('arcward.options.v1')).toBe('{"fov":60}');
    const slim = await readWorldFile(
      streamOf(
        await bytesOf(exportWorld({ registry: world(MINE).registry, include: notSettings })),
      ),
    );
    expect(slim.header.sections).toEqual(['building']);
  });

  it('a ring-only file holds that ring only and never wipes other rings', async () => {
    const file = await bytesOf(
      exportWorld({ registry: world(MINE).registry, rings: ['tessaly-dawn'] }),
    );
    const contents = await readWorldFile(streamOf(file));
    expect(contents.header.rings).toEqual(['tessaly-dawn']);
    expect(contents.header.sections).toEqual(['building']);
    expect(contents.sections[0]?.records).toEqual([
      {
        area: 'local',
        key: 'arcward:building:tessaly-dawn',
        value: MINE['arcward:building:tessaly-dawn'],
      },
    ]);
    const theirs = world({ 'arcward:building:their-ring': '{"ringKey":"their-ring"}' });
    const report = await importWorld(streamOf(file), {
      mode: 'replace',
      registry: theirs.registry,
    });
    expect(report.sections[0]?.mode).toBe('merge');
    expect(theirs.local.getItem('arcward:building:their-ring')).not.toBeNull();
    expect(theirs.local.getItem('arcward:building:tessaly-dawn')).not.toBeNull();
    expect(() => exportWorld({ registry: world(MINE).registry, rings: [] })).toThrow(
      WorldFileError,
    );
  });

  it('recordRing reads the ring from the record or from the end of its key', () => {
    const save = world({}).registry.getSave('building') as SaveDefinition;
    expect(
      recordRing(save, { area: 'local', key: 'arcward:building:a', value: '{"ringKey":"inside"}' }),
    ).toBe('inside');
    expect(recordRing(save, { area: 'local', key: 'arcward:building:a', value: '[1]' })).toBe('a');
    expect(
      recordRing(save, { area: 'idb', db: 'd', store: 's', key: 'k', value: { ringKey: 'r' } }),
    ).toBe('r');
    expect(
      recordRing(save, {
        area: 'opfs',
        path: 'd/f.json',
        bytes: new TextEncoder().encode('{"ringKey":"o"}'),
      }),
    ).toBe('o');
    expect(
      recordRing(save, { area: 'opfs', path: 'd/f.json', bytes: new Uint8Array([1]) }),
    ).toBeUndefined();
  });

  it('skips a section this game does not know and says so', async () => {
    const file = await fileOf([
      header(['building', 'retired-store']),
      section('building', 1),
      building('a'),
      section('retired-store', 1),
      recordFrame({ area: 'local', key: 'whatever', value: 'x' }),
      end(2, 2),
    ]);
    const target = world({});
    const report = await importWorld(streamOf(file), {
      mode: 'replace',
      registry: target.registry,
    });
    expect(report.skipped).toEqual(['retired-store']);
    expect(target.local.getItem('whatever')).toBeNull();
    expect(target.local.getItem('arcward:building:a')).toBe('{"ringKey":"a"}');
  });
});

describe('files that are refused, with storage untouched', () => {
  const good = async () => bytesOf(exportWorld({ registry: world(MINE).registry }));

  it('not a world file', async () => {
    await refused(
      new TextEncoder().encode('{"hello":"world"} this is some other file'),
      'not-a-world-file',
    );
    await refused(new Uint8Array(0), 'not-a-world-file');
    await refused(new Uint8Array([0x41, 0x52]), 'not-a-world-file');
  });

  it('cut short, at every length', async () => {
    const file = await good();
    for (let n = 8; n < file.byteLength; n += Math.max(1, Math.floor(file.byteLength / 40))) {
      await refused(file.slice(0, n), 'damaged');
    }
    await refused(file.slice(0, file.byteLength - 1), 'damaged');
  });

  it('extra bytes after the end', async () => {
    await refused(concat(await good(), new Uint8Array([1, 2, 3, 4])), 'damaged');
    const twoEndings = await fileOf([header([]), end(0, 0), end(0, 0)]);
    await refused(twoEndings, 'damaged');
  });

  it('a newer format version, with a clear message', async () => {
    const file = await good();
    const newer = file.slice();
    new DataView(newer.buffer).setUint16(8, 2, true);
    const err = await refused(newer, 'newer-version');
    expect(err.message).toContain('newer version of the game');
    const unknownPacking = file.slice();
    new DataView(unknownPacking.buffer).setUint16(10, 9, true);
    await refused(unknownPacking, 'damaged');
    await refused(
      await fileOf([header(['building']), section('building', 0, 2), end(1, 0)]),
      'newer-version',
    );
  });

  it('oversized: a frame, a record, a small file that unpacks huge', async () => {
    const huge = new Uint8Array(5);
    huge[0] = FRAME_RECORD;
    new DataView(huge.buffer).setUint32(1, MAX_FRAME_BYTES + 1, true);
    await refused(await fileOf([header(['building']), section('building', 1), huge]), 'too-large');

    // Larger than the store's own cap (1 MiB by default).
    const big = building('a', JSON.stringify({ ringKey: 'a', pad: 'x'.repeat(1_100_000) }));
    await refused(
      await fileOf([header(['building']), section('building', 1), big, end(1, 1)]),
      'invalid',
    );

    // 300 MiB of zeros packs to a few hundred KiB.
    const zeros = new Uint8Array(4 * 1024 * 1024);
    let sent = 0;
    const bomb = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 75) return controller.close();
        sent += 1;
        controller.enqueue(zeros);
      },
    }).pipeThrough(
      new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    );
    const packed = await bytesOf(bomb);
    expect(packed.byteLength).toBeLessThan(2 * 1024 * 1024);
    await refused(concat(prefix(), packed), 'damaged');
    // One section larger than the per-section limit, made of records of legal size.
    const pad = recordFrame({
      area: 'opfs',
      path: 'arcward-pad/zeros.bin',
      bytes: new Uint8Array(30 * 1024 * 1024),
    });
    await refused(
      await fileOf([header(['building']), section('building', 3), pad, pad, pad]),
      'too-large',
    );
  }, 120_000);

  it('breaks the layout rules', async () => {
    const cases: [string, Uint8Array[]][] = [
      ['no header', [section('building', 0), end(1, 0)]],
      ['record outside a section', [header(['building']), building('a'), end(0, 1)]],
      [
        'fewer records than promised',
        [header(['building']), section('building', 2), building('a'), end(1, 1)],
      ],
      [
        'more records than promised',
        [header(['building']), section('building', 0), building('a'), end(1, 1)],
      ],
      ['section not in the header', [header(['options']), section('building', 0), end(1, 0)]],
      ['section missing', [header(['building', 'options']), section('building', 0), end(1, 0)]],
      [
        'section listed twice',
        [
          header(['building', 'building']),
          section('building', 0),
          section('building', 0),
          end(2, 0),
        ],
      ],
      ['totals wrong', [header(['building']), section('building', 1), building('a'), end(1, 5)]],
      ['unknown frame', [header([]), frame(9, new Uint8Array(3)), end(0, 0)]],
      ['no ending', [header(['building']), section('building', 1), building('a')]],
      [
        'another program',
        [
          jsonFrame(FRAME_HEADER, {
            app: 'other',
            format: 1,
            build: '',
            savedAt: '',
            sections: [],
          }),
          end(0, 0),
        ],
      ],
      [
        'versions disagree',
        [
          jsonFrame(FRAME_HEADER, {
            app: 'arcward',
            format: 7,
            build: '',
            savedAt: '',
            sections: [],
          }),
          end(0, 0),
        ],
      ],
      ['header not JSON', [frame(FRAME_HEADER, new Uint8Array([0xff, 0xfe])), end(0, 0)]],
      [
        'record with no key',
        [
          header(['building']),
          section('building', 1),
          frame(FRAME_RECORD, new Uint8Array([2, 0, 0, 0, 0x7b, 0x7d])),
          end(1, 1),
        ],
      ],
      [
        'record cut short',
        [
          header(['building']),
          section('building', 1),
          frame(FRAME_RECORD, new Uint8Array([9])),
          end(1, 1),
        ],
      ],
    ];
    for (const [why, frames] of cases) {
      const err = await refused(await fileOf(frames), 'damaged');
      expect(err.message, why).toContain('damaged');
    }
  });

  it('breaks a store’s own rules (schema)', async () => {
    const cases: Uint8Array[][] = [
      // A key the store does not use: an attempt to write somewhere else.
      [
        header(['building']),
        section('building', 1),
        recordFrame({ area: 'local', key: 'arcward.options.v1', value: '{}' }),
        end(1, 1),
      ],
      // Not JSON where the store holds JSON.
      [
        header(['building']),
        section('building', 1),
        building('a', '<script>alert(1)</script>'),
        end(1, 1),
      ],
      // The same record twice.
      [header(['building']), section('building', 2), building('a'), building('a'), end(1, 2)],
      // A file path that climbs out of the store's folder.
      [
        header(['building']),
        section('building', 1),
        recordFrame({ area: 'opfs', path: '../../etc/passwd', bytes: new Uint8Array(1) }),
        end(1, 1),
      ],
      // A good section followed by a bad one: the good one must not be written either.
      [
        header(['building', 'options']),
        section('building', 1),
        building('a'),
        section('options', 1),
        recordFrame({ area: 'local', key: 'arcward.options.v1', value: '{oops' }),
        end(2, 2),
      ],
    ];
    for (const frames of cases) await refused(await fileOf(frames), 'invalid');
  });

  it('never loads a device fact, a cache or a session mark', async () => {
    const file = await fileOf([
      header(['quality-preset']),
      section('quality-preset', 1),
      recordFrame({ area: 'local', key: 'arcward.quality-preset.v1', value: '"ultra"' }),
      end(1, 1),
    ]);
    const target = world({ 'arcward.quality-preset.v1': 'low' });
    const report = await importWorld(streamOf(file), {
      mode: 'replace',
      registry: target.registry,
    });
    expect(report.skipped).toEqual(['quality-preset']);
    expect(target.local.getItem('arcward.quality-preset.v1')).toBe('low');
  });
});

describe('versions', () => {
  it('a file from an older format version loads through its upgrader', async () => {
    // There is only one format version so far. This reads today's file as "the old one"
    // with a reader that treats 2 as current, to prove the path older files will take.
    const file = await bytesOf(exportWorld({ registry: world(MINE).registry }));
    const target = world({});
    const seen: number[] = [];
    const report = await importWorld(streamOf(file), {
      mode: 'replace',
      registry: target.registry,
      formatVersion: 2,
      upgraders: {
        1: (old) => {
          seen.push(old.formatVersion);
          return { ...old, header: { ...old.header, format: 2 } };
        },
      },
    });
    expect(seen).toEqual([1]);
    expect(report.header.format).toBe(2);
    expect(target.local.getItem('arcward.options.v1')).toBe(MINE['arcward.options.v1']);
    // With no upgrader for it, an old file is refused instead of guessed at.
    await expect(
      readWorldFile(streamOf(file), { formatVersion: 2, upgraders: {} }),
    ).rejects.toMatchObject({ code: 'damaged' });
  });

  it('refuses a section older than the store when there is no way to bring it forward', async () => {
    const specs = SPECS.map((s) => (s.name === 'building' ? { ...s, version: 2 } : s));
    const file = await fileOf([
      header(['building']),
      section('building', 1, 1),
      building('a'),
      end(1, 1),
    ]);
    await refused(file, 'invalid', world({}, specs));
  });
});

describe('writing fails part-way', () => {
  it.each(['throw', 'ignore'])(
    'detects rollback writes that %s and retains a retry',
    async (failure) => {
      const target = world({ 'arcward:building:mine': '{"ringKey":"mine"}' });
      const before = target.local.snapshot();
      const set = target.local.setItem;
      target.local.setItem = (k, v) => {
        if (k === 'arcward.options.v1') throw new Error('quota');
        if (k !== 'arcward:building:mine') return set(k, v);
        if (failure === 'throw') throw new Error('still full');
      };
      const result = importWorld(exportWorld({ registry: world(MINE).registry }), {
        mode: 'replace',
        registry: target.registry,
      });
      await expect(result).rejects.toMatchObject({ code: 'recovery-failed' });
      expect(target.local.snapshot()).not.toBe(before);
      const error = await result.catch((e: unknown) => e);
      if (!(error instanceof WorldRecoveryError)) throw new Error('missing recovery');
      expect(await error.retry()).toBe(false);
      target.local.setItem = set;
      expect(await error.retry()).toBe(true);
      expect(target.local.snapshot()).toBe(before);
    },
  );

  it('puts back the stores already written', async () => {
    const file = await bytesOf(exportWorld({ registry: world(MINE).registry }));
    const target = world({
      'arcward:building:mine': '{"ringKey":"mine"}',
      'arcward.options.v1': '{"fov":60}',
    });
    const before = target.local.snapshot();
    const setItem = target.local.setItem.bind(target.local);
    let fail = true;
    target.local.setItem = (k: string, v: string) => {
      if (fail && k === 'arcward.options.v1') {
        fail = false;
        throw new DOMException('quota', 'QuotaExceededError');
      }
      setItem(k, v);
    };
    await expect(
      importWorld(streamOf(file), { mode: 'replace', registry: target.registry }),
    ).rejects.toMatchObject({ code: 'write-failed' });
    expect(target.local.snapshot()).toBe(before);
  });
});

describe('stored values', () => {
  it('round trip binary, dates, maps, sets and odd numbers', () => {
    const value = {
      ringKey: 'a',
      cells: new Uint8Array([0, 1, 255]),
      heights: new Float32Array([1.5, -2.25]),
      big: new BigUint64Array([2n ** 60n]),
      raw: new Uint8Array([9, 8]).buffer,
      when: new Date(1_700_000_000_000),
      seen: new Map<unknown, unknown>([['k', new Set([1, 2])]]),
      odd: [Number.NaN, Number.POSITIVE_INFINITY, -0, undefined, 12n],
      $arc: 'a plain field that uses the tag name',
      nested: { $arc: 'u8', v: 'not binary, just data' },
    };
    const wire = JSON.parse(JSON.stringify(encodeValue(value)));
    const back = decodeValue(wire) as typeof value;
    expect(back).toEqual(value);
    expect(Object.is((back.odd as unknown[])[2], -0)).toBe(true);
    expect(back.cells).toBeInstanceOf(Uint8Array);
  });

  it('refuse what cannot be carried or trusted', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    for (const v of [loop, () => 1, new (class Thing {})(), Symbol('s')]) {
      expect(() => encodeValue(v)).toThrow(WorldFileError);
    }
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = [deep];
    const hostile: unknown[] = [
      { $arc: 'nope' },
      { $arc: 'u8', v: '!!!' },
      { $arc: 'f64', v: 'AAAA' },
      { $arc: 'map', v: [[1]] },
      { $arc: 'big', v: '1e9' },
      JSON.parse('{"__proto__":{"polluted":true}}'),
      JSON.parse('{"a":{"__proto__":{"polluted":true}}}'),
      deep,
    ];
    for (const v of hostile) expect(() => decodeValue(v)).toThrow(WorldFileError);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });
});

describe('fuzz', () => {
  // A small deterministic generator, so a failure can be replayed from the seed.
  function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
      s ^= s >>> 13;
      return (s >>> 0) / 0x1_0000_0000;
    };
  }

  async function attempt(
    file: Uint8Array,
    label: string,
    expected: string,
  ): Promise<'refused' | 'loaded'> {
    const target = world({
      'arcward:building:mine': '{"ringKey":"mine"}',
      'arcward.options.v1': '{"fov":60}',
    });
    const before = target.local.snapshot();
    try {
      await importWorld(streamOf(file, 64), { mode: 'replace', registry: target.registry });
    } catch (e) {
      expect(e, label).toBeInstanceOf(WorldFileError);
      expect(target.local.snapshot(), `${label}: a refused file changed storage`).toBe(before);
      return 'refused';
    }
    if (expected) expect(target.local.snapshot(), `${label}: loaded something else`).toBe(expected);
    // Whatever was loaded, every store still accepts its own contents.
    for (const save of target.registry.listSaves({ exportedOnly: true })) {
      expect(save.validate(await save.dump()).ok, label).toBe(true);
    }
    return 'loaded';
  }

  it('random byte flips in the file: refused cleanly, or loaded exactly', async () => {
    const file = await bytesOf(exportWorld({ registry: world(MINE).registry }));
    const clean = world({});
    await importWorld(streamOf(file), { mode: 'replace', registry: clean.registry });
    const expected = clean.local.snapshot();
    const random = rng(0xa5c3);
    let refusedCount = 0;
    for (let i = 0; i < 300; i++) {
      const copy = file.slice();
      const flips = 1 + Math.floor(random() * 3);
      for (let f = 0; f < flips; f++) {
        const at = Math.floor(random() * copy.byteLength);
        copy[at] = (copy[at] as number) ^ (1 << Math.floor(random() * 8));
      }
      // The gzip checksum means a flipped file either fails or carries the same content
      // (a flip in gzip's own unused header fields).
      if ((await attempt(copy, `flip ${i}`, expected)) === 'refused') refusedCount += 1;
    }
    expect(refusedCount).toBeGreaterThan(250);
  });

  it('random byte flips under the checksum: never crashes, never half-writes', async () => {
    const file = await bytesOf(exportWorld({ registry: world(MINE).registry }));
    const frames = await gunzip(file.subarray(12));
    const random = rng(0x51ed);
    const outcomes = { refused: 0, loaded: 0 };
    for (let i = 0; i < 300; i++) {
      const copy = frames.slice();
      const at = Math.floor(random() * copy.byteLength);
      copy[at] = (copy[at] as number) ^ (1 << Math.floor(random() * 8));
      outcomes[await attempt(concat(prefix(), await gzip(copy)), `inner flip ${i} at ${at}`, '')] +=
        1;
    }
    // Most flips land in a length, a name or JSON punctuation and are refused; a flip in
    // the middle of a text value loads as different text, which is allowed.
    expect(outcomes.refused).toBeGreaterThan(30);
    expect(outcomes.refused + outcomes.loaded).toBe(300);
  });
});

describe('speed', () => {
  it('exports and imports a large save quickly', async () => {
    // Budget (task file): export of an hour-long save in under 5 s on the laptop reference.
    // This fails only at ten times that (AGENTS.md rule 9); the number is printed.
    const big: Record<string, string> = {};
    let seed = 1;
    for (let ring = 0; ring < 20; ring++) {
      const parts: number[] = [];
      for (let i = 0; i < 40_000; i++) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        parts.push(seed % 100_000);
      }
      big[`arcward:building:ring-${ring}`] = JSON.stringify({ ringKey: `ring-${ring}`, parts });
    }
    const source = world(big);
    const size = Object.values(big).reduce((n, v) => n + v.length, 0);
    let file: Uint8Array = new Uint8Array(0);
    const exported = await measureBudget(
      async () => {
        file = await bytesOf(exportWorld({ registry: source.registry }));
      },
      { warmups: 0, rounds: 3 },
    );
    const target = world({});
    const imported = await measureBudget(
      async () => {
        await importWorld(streamOf(file, 16_384), { mode: 'replace', registry: target.registry });
      },
      { warmups: 0, rounds: 3 },
    );
    console.info(
      `[world-file] ${(size / 1048576).toFixed(1)} MiB of saves -> ${(file.byteLength / 1048576).toFixed(1)} MiB file, ` +
        `export ${exported.ms.toFixed(0)} ms, import ${imported.ms.toFixed(0)} ms (budget: export under 5000 ms, 10x cap 50000 ms)`,
    );
    expect(target.local.snapshot()).toBe(source.local.snapshot());
    expect(exported.normalisedMs).toBeLessThan(50_000);
  }, 120_000);
});
