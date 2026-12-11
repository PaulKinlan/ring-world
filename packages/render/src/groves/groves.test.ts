// Tests for planted groves in the render worker (#5133, design 56): the store works out which
// plant tiles a change touches, the job client asks worldgen for grove tiles only where a
// grove can reach, and the trees residency fetches a changed tile again while still drawing it.
import {
  type GenJob,
  type GenResult,
  GROVE_REACH_M,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type Planting,
  type PlantTile,
  type RingKey,
  TILE_BASE_M,
  tileKeyString,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { TileJobClient } from '../terrain/stream.ts';
import { PlantResidency, type SelectedPlantTile } from '../trees/residency.ts';
import { withGroveJobs } from './job-client.ts';
import { GroveStore, groveReachesTile, groveTileKeys } from './store.ts';

const RING: RingKey = 'ring-a';
const C = 256 * 1000; // 1000 plant tiles round
const DAY_S = 86_400;

function planting(id: string, sM: number, u: number, plantedAtS = 0): Planting {
  const ts0 = Math.floor(sM / TILE_BASE_M);
  return { id, speciesIndex: 1, pos: { ts0, s: sM - ts0 * TILE_BASE_M, u }, plantedAtS };
}

class FakeJobs implements TileJobClient {
  nextId = 1;
  readonly jobs: {
    id: number;
    job: GenJob;
    cancelled: boolean;
    resolve: (r: GenResult) => void;
  }[] = [];
  submit(job: GenJob): { id: number; result: Promise<GenResult> } {
    const id = this.nextId++;
    let resolve!: (r: GenResult) => void;
    const result = new Promise<GenResult>((r) => {
      resolve = r;
    });
    this.jobs.push({ id, job, cancelled: false, resolve });
    return { id, result };
  }
  reprioritise(): void {}
  cancel(id: number): void {
    const j = this.jobs.find((x) => x.id === id);
    if (j) j.cancelled = true;
  }
}

describe('grove tiles', () => {
  it('a grove in the middle of a tile reaches only that tile', () => {
    const keys = groveTileKeys([planting('a', 10 * 256 + 128, 128)], C);
    expect([...keys]).toEqual(['2/10/0']);
  });

  it('a grove near a corner reaches the four tiles round it, and wraps round the ring', () => {
    const keys = groveTileKeys([planting('a', 10 * 256 + 5, -5)], C);
    expect([...keys].sort()).toEqual(['2/10/-1', '2/10/0', '2/9/-1', '2/9/0']);
    const seam = groveTileKeys([planting('b', 3, 128)], C);
    expect([...seam].sort()).toEqual(['2/0/0', '2/999/0']);
  });

  it('reaches exactly the tiles within GROVE_REACH_M of the centre', () => {
    const p = planting('a', 10 * 256 + 128 + (128 - GROVE_REACH_M) + 1, 128);
    expect(groveReachesTile(p, { level: PLANT_TILE_LEVEL, ts: 11, tu: 0 }, C)).toBe(true);
    const q = planting('b', 10 * 256 + 128 + (128 - GROVE_REACH_M) - 1, 128);
    expect(groveReachesTile(q, { level: PLANT_TILE_LEVEL, ts: 11, tu: 0 }, C)).toBe(false);
    // A tile key past the seam names the same tile.
    expect(groveReachesTile(planting('c', 3, 128), { level: 2, ts: -1, tu: 0 }, C)).toBe(true);
  });
});

describe('GroveStore', () => {
  it('reports only added, removed and edited plantings while the time stays', () => {
    const store = new GroveStore();
    const seen: string[][] = [];
    store.subscribe((c) => seen.push(c.changed.map((p) => p.id)));
    const a = planting('a', 1000, 0);
    const b = planting('b', 5000, 0);
    store.set({ ringKey: RING, plantings: [a], ringTimeS: 100 });
    store.set({ ringKey: RING, plantings: [a, b], ringTimeS: 100 });
    store.set({ ringKey: RING, plantings: [a, b], ringTimeS: 100 });
    store.set({ ringKey: RING, plantings: [b], ringTimeS: 100 });
    expect(seen).toEqual([['a'], ['b'], ['a']]);
  });

  it('a new grow time touches every grove, and removed ones too', () => {
    const store = new GroveStore();
    const a = planting('a', 1000, 0);
    const b = planting('b', 5000, 0);
    store.set({ ringKey: RING, plantings: [a, b], ringTimeS: 100 });
    const c = store.set({ ringKey: RING, plantings: [a], ringTimeS: 100 + 3600 });
    expect(c.changed.map((p) => p.id).sort()).toEqual(['a', 'b']);
    expect(store.timeS(RING)).toBe(3700);
  });

  it('caps at 256 records and drops malformed ones', () => {
    const store = new GroveStore();
    const many = Array.from({ length: 300 }, (_, i) => planting(`p${i}`, i * 300, 0));
    const bad = { id: 'bad', speciesIndex: 1, pos: { ts0: Number.NaN, s: 0, u: 0 }, plantedAtS: 0 };
    store.set({ ringKey: RING, plantings: [bad as Planting, ...many], ringTimeS: 1 });
    expect(store.plantings(RING)).toHaveLength(255);
    expect(store.plantings(RING).some((p) => p.id === 'bad')).toBe(false);
  });
});

describe('withGroveJobs', () => {
  it('asks for genGrovePlants only for tiles a grove reaches, with only those plantings', () => {
    const store = new GroveStore();
    const near = planting('near', 10 * 256 + 128, 128, 0);
    const far = planting('far', 500 * 256 + 128, 128, 0);
    store.set({ ringKey: RING, plantings: [near, far], ringTimeS: 30 * DAY_S });
    const inner = new FakeJobs();
    const jobs = withGroveJobs(inner, { store, circumferenceM: () => C });
    jobs.submit({ kind: 'genPlants', ringKey: RING, key: { level: 2, ts: 10, tu: 0 } }, 1);
    jobs.submit({ kind: 'genPlants', ringKey: RING, key: { level: 2, ts: 11, tu: 0 } }, 1);
    jobs.submit({ kind: 'genPlants', ringKey: 'other', key: { level: 2, ts: 10, tu: 0 } }, 1);
    jobs.submit({ kind: 'genTreeMesh', ringKey: RING, species: 1, variant: 0 }, 1);
    expect(inner.jobs.map((j) => j.job)).toEqual([
      {
        kind: 'genGrovePlants',
        ringKey: RING,
        key: { level: 2, ts: 10, tu: 0 },
        plantings: [near],
        timeS: 30 * DAY_S,
      },
      { kind: 'genPlants', ringKey: RING, key: { level: 2, ts: 11, tu: 0 } },
      { kind: 'genPlants', ringKey: 'other', key: { level: 2, ts: 10, tu: 0 } },
      { kind: 'genTreeMesh', ringKey: RING, species: 1, variant: 0 },
    ]);
  });

  it('after removing the last planting, asks for the plain wild tile again', () => {
    const store = new GroveStore();
    store.set({ ringKey: RING, plantings: [planting('a', 10 * 256 + 128, 128)], ringTimeS: 9 });
    store.set({ ringKey: RING, plantings: [], ringTimeS: 9 });
    const inner = new FakeJobs();
    withGroveJobs(inner, { store, circumferenceM: () => C }).submit(
      { kind: 'genPlants', ringKey: RING, key: { level: 2, ts: 10, tu: 0 } },
      1,
    );
    expect(inner.jobs[0]?.job.kind).toBe('genPlants');
  });
});

function tile(ts: number, tu: number, count: number): PlantTile {
  const instances = new Float32Array(count * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < count; i++) {
    instances[i * PLANT_INSTANCE_FLOATS + PLANT_FIELD.scale] = 1;
  }
  return { key: { level: PLANT_TILE_LEVEL, ts, tu }, ringKey: RING, count, instances };
}

function selected(ts: number, dist: number): SelectedPlantTile {
  const key = { level: PLANT_TILE_LEVEL, ts, tu: 0 };
  return {
    key,
    keyStr: tileKeyString(key),
    originCamRelS: 0,
    originCamRelU: 0,
    minDistM: dist,
    maxDistM: dist + 256,
    inView: true,
  };
}

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('PlantResidency.refreshTiles', () => {
  it('fetches only the changed tile again and keeps drawing it until the new one lands', async () => {
    const pool = new FakeJobs();
    const residency = new PlantResidency(pool, { capacity: 8, maxOutstanding: 8 });
    const sel = [selected(10, 0), selected(11, 300)];
    const uploads: string[] = [];
    const onUpload = (slot: number, t: PlantTile) => {
      uploads.push(`${slot}:${t.key.ts}:${t.count}`);
      return undefined;
    };
    residency.update(sel, 2, RING, 1, 0, 1e9, onUpload);
    for (const j of pool.jobs) {
      if (j.job.kind === 'genPlants') {
        j.resolve({ kind: 'plants', data: tile(j.job.key.ts, j.job.key.tu, 5) });
      }
    }
    await flush();
    residency.update(sel, 2, RING, 2, 16, 1e9, onUpload);
    expect(uploads.map((u) => u.slice(u.indexOf(':') + 1)).sort()).toEqual(['10:5', '11:5']);
    const slotOf10 = residency.pool.getByString('2/10/0', RING)?.slot;
    const before = pool.jobs.length;

    // Nothing changed: no new requests.
    residency.update(sel, 2, RING, 3, 32, 1e9, onUpload);
    expect(pool.jobs.length).toBe(before);

    residency.refreshTiles(RING, ['2/10/0', '2/42/0']);
    let draws = residency.update(sel, 2, RING, 4, 48, 1e9, onUpload);
    expect(pool.jobs.length).toBe(before + 1);
    expect(pool.jobs.at(-1)?.job).toMatchObject({ kind: 'genPlants', key: { ts: 10, tu: 0 } });
    // Still drawn from the old content while the new tile is made.
    expect(draws.map((d) => d.slot.keyStr).sort()).toEqual(['2/10/0', '2/11/0']);

    pool.jobs.at(-1)?.resolve({ kind: 'plants', data: tile(10, 0, 9) });
    await flush();
    uploads.length = 0;
    draws = residency.update(sel, 2, RING, 5, 64, 1e9, onUpload);
    expect(uploads).toEqual([`${slotOf10}:10:9`]);
    expect(residency.pool.getByString('2/10/0', RING)?.count).toBe(9);

    // Settled: no further requests.
    residency.update(sel, 2, RING, 6, 80, 1e9, onUpload);
    expect(pool.jobs.length).toBe(before + 1);
  });

  it('ignores another ring', () => {
    const residency = new PlantResidency(new FakeJobs(), { capacity: 4, maxOutstanding: 4 });
    expect(() => residency.refreshTiles('nope', ['2/0/0'])).not.toThrow();
  });
});
