// Tests for `sim-seed-carrying` (docs/tasks/sim-seed-carrying.md, #4940, design 56): seeds
// only from mature plants; planting under water or on rock is refused with a reason; records
// survive reload and replay.
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  GROVE_FULL_S,
  GROVE_SAPLING_S,
  type GrovePos,
  groveFit,
  groveLineage,
  groveLineages,
  grovePlants,
  materialAt,
  placePlants,
  type RingContext,
  ringContext,
} from '@arcward/worldgen';
import { beforeAll, describe, expect, it } from 'vitest';
import { RingSeedLog, replaySeedOps } from './log.ts';
import {
  MAX_PLANTINGS_PER_DAY,
  PLANTING_DAY_S,
  PLANTING_MIN_SPACING_M,
  SEED_POUCH_MAX_PER_SPECIES,
  SEED_POUCH_MAX_TOTAL,
  SEEDS_PER_GATHER,
  type SeedOp,
} from './types.ts';

const { spec } = ringSpecFromName('amber-hollow', presets.small) as { spec: RingSpec };
const ctx: RingContext = ringContext(spec);
// Ring time at real magnitudes: seconds since the ring epoch, about a year in.
const T0 = 30_000_000;
const DAY_S = 86_400;
const TILE_M = 256;

interface Tree {
  speciesIndex: number;
  pos: GrovePos;
}
/** Wild trees found on the ring, one per species where possible. */
const wild: Tree[] = [];
/** A place a tree fits well, with dry ground for 200 m along the ring. */
let good: { speciesIndex: number; pos: GrovePos };
let wet: GrovePos;
let rock: GrovePos;

const along = (pos: GrovePos, metres: number): GrovePos => {
  const sM = pos.ts0 * TILE_BASE_M + pos.s + metres;
  const ts0 = Math.floor(sM / TILE_BASE_M);
  return { ts0, s: sM - ts0 * TILE_BASE_M, u: pos.u };
};

beforeAll(() => {
  const around = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
  const seen = new Set<number>();
  for (let i = 0; i < 1500 && seen.size < 2; i++) {
    const key = {
      level: PLANT_TILE_LEVEL,
      ts: Math.floor(((i * 0.618034) % 1) * around),
      tu: (i % 7) - 3,
    };
    const tile = placePlants(ctx, key);
    for (let k = 0; k < tile.count; k++) {
      const o = k * PLANT_INSTANCE_FLOATS;
      const speciesIndex = tile.instances[o + PLANT_FIELD.species] as number;
      if (seen.has(speciesIndex)) continue;
      seen.add(speciesIndex);
      const sM = tile.key.ts * TILE_M + (tile.instances[o + PLANT_FIELD.ds] as number);
      const ts0 = Math.floor(sM / TILE_BASE_M);
      wild.push({
        speciesIndex,
        pos: {
          ts0,
          s: sM - ts0 * TILE_BASE_M,
          u: tile.key.tu * TILE_M + (tile.instances[o + PLANT_FIELD.du] as number),
        },
      });
    }
  }
  const ids = ctx.materialIds;
  const lineage = groveLineage(ctx, (wild[0] as Tree).speciesIndex);
  let bestScore = -1;
  for (let i = 0; i < 3000 && !(wet && rock && bestScore >= 0.9); i++) {
    const pos: GrovePos = {
      ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
      s: 9,
      u: (((i * 0.3819) % 1) * 1.8 - 0.9) * ctx.halfWidthM,
    };
    const mat = materialAt(ctx, pos.ts0, pos.s, pos.u);
    if (!wet && mat === ids.water) wet = pos;
    if (!rock && mat === ids.rock) rock = pos;
    const fit = groveFit(ctx, lineage, pos);
    if (fit.score > bestScore) {
      const dry = [40, 80, 120, 160, 200].every((m) => {
        const p = along(pos, m);
        const there = materialAt(ctx, p.ts0, p.s, p.u);
        return there !== ids.water && there !== ids.rock && there !== ids.foundation;
      });
      if (dry) {
        bestScore = fit.score;
        good = { speciesIndex: lineage.speciesIndex, pos };
      }
    }
  }
});

/** A log with `n` gatherings from the first wild tree already in the pouch. */
function stocked(n = 1): RingSeedLog {
  const log = new RingSeedLog(ctx);
  for (let i = 0; i < n; i++) log.gatherSeeds((wild[0] as Tree).pos, T0);
  return log;
}

describe('fixtures', () => {
  it('found wild trees, a good place, water and rock on the ring', () => {
    expect(wild.length).toBeGreaterThan(0);
    expect(good).toBeDefined();
    expect(wet).toBeDefined();
    expect(rock).toBeDefined();
  });
});

describe('gathering', () => {
  it('finds the tree the player stands by, and nothing in open water', () => {
    const log = new RingSeedLog(ctx);
    const tree = wild[0] as Tree;
    const source = log.findSeedSource(along(tree.pos, 1.5), T0);
    expect(source).not.toBeNull();
    expect(source?.distanceM).toBeLessThanOrEqual(1.5 + 1e-3);
    expect(source?.wild).toBe(true);
    expect(source?.mature).toBe(true);
    expect(source?.speciesId).toBe(groveLineages(ctx)[source?.speciesIndex ?? -1]?.speciesId);
    expect(log.findSeedSource(wet, T0)).toBeNull();
    expect(log.gatherSeeds(wet, T0)).toMatchObject({ ok: false, reason: 'no-plant' });
  });

  it('takes seeds from a mature wild tree into the pouch', () => {
    const log = new RingSeedLog(ctx);
    const tree = wild[0] as Tree;
    const out = log.gatherSeeds(tree.pos, T0);
    expect(out).toMatchObject({ ok: true, gathered: SEEDS_PER_GATHER });
    expect(out.source?.speciesIndex).toBe(tree.speciesIndex);
    expect(log.pouch()).toEqual([
      {
        speciesIndex: tree.speciesIndex,
        speciesId: out.source?.speciesId,
        count: SEEDS_PER_GATHER,
      },
    ]);
    // A SeedSource works as the target too.
    const source = log.findSeedSource(tree.pos, T0);
    expect(source && log.gatherSeeds(source, T0).ok).toBe(true);
    expect(log.seedCount(tree.speciesIndex)).toBe(2 * SEEDS_PER_GATHER);
  });

  it('seeds only from mature plants: a planted sapling gives none until it has grown', () => {
    const log = stocked();
    const planted = log.plantSeeds(good.speciesIndex, good.pos, T0);
    expect(planted.ok).toBe(true);
    // Find one of the grove's own plants a week in: all are saplings.
    const week = T0 + GROVE_SAPLING_S;
    const key = {
      level: PLANT_TILE_LEVEL,
      ts: Math.floor((good.pos.ts0 * TILE_BASE_M + good.pos.s) / TILE_M),
      tu: Math.floor(good.pos.u / TILE_M),
    };
    let sapling: GrovePos | null = null;
    for (const dt of [0, -1, 1]) {
      const tile = grovePlants(ctx, log.plantings(), { ...key, ts: key.ts + dt }, week);
      if (tile.count === 0) continue;
      const sM = tile.key.ts * TILE_M + (tile.instances[PLANT_FIELD.ds] as number);
      const ts0 = Math.floor(sM / TILE_BASE_M);
      sapling = {
        ts0,
        s: sM - ts0 * TILE_BASE_M,
        u: tile.key.tu * TILE_M + (tile.instances[PLANT_FIELD.du] as number),
      };
      break;
    }
    expect(sapling).not.toBeNull();
    const at = sapling as GrovePos;
    const young = log.findSeedSource(at, week, 0.5);
    if (young && !young.wild) {
      expect(young.mature).toBe(false);
      const before = log.seedCount(good.speciesIndex);
      const out = log.gatherSeeds(at, week);
      // The nearest plant within full reach may be a wild tree; if it is the sapling, refuse.
      if (out.source && !out.source.wild) {
        expect(out).toMatchObject({ ok: false, reason: 'not-mature', gathered: 0 });
        expect(log.seedCount(good.speciesIndex)).toBe(before);
      }
    }
    // Half a year on the same plant is full size and gives seeds.
    const grown = log.findSeedSource(at, T0 + 180 * DAY_S, 0.5);
    expect(grown?.mature).toBe(true);
  });

  it('the pouch has a limit per plant and overall', () => {
    const log = new RingSeedLog(ctx);
    const tree = wild[0] as Tree;
    let last = log.gatherSeeds(tree.pos, T0);
    for (let i = 0; i < 10 && last.ok; i++) last = log.gatherSeeds(tree.pos, T0);
    expect(last).toMatchObject({ ok: false, reason: 'pouch-full' });
    expect(log.seedCount(tree.speciesIndex)).toBe(SEED_POUCH_MAX_PER_SPECIES);
    let total = 0;
    for (const t of wild) {
      for (let i = 0; i < 6; i++) log.gatherSeeds(t.pos, T0);
    }
    for (const e of log.pouch()) total += e.count;
    expect(total).toBeLessThanOrEqual(SEED_POUCH_MAX_TOTAL);
  });
});

describe('planting', () => {
  it('creates a record and uses one seed', () => {
    const log = stocked();
    const out = log.plantSeeds(good.speciesIndex, good.pos, T0);
    expect(out.ok).toBe(true);
    expect(out.planting).toMatchObject({
      id: 'grove-1',
      speciesIndex: good.speciesIndex,
      plantedAtS: T0,
      author: 'local',
      seq: 1,
    });
    expect(out.fit?.score).toBeGreaterThan(0);
    expect(log.seedCount(good.speciesIndex)).toBe(SEEDS_PER_GATHER - 1);
    expect(log.plantings()).toEqual([out.planting]);
    expect(log.getPlanting('grove-1')).toBe(out.planting);
  });

  it('is refused with a reason under water and on rock', () => {
    const log = stocked();
    expect(log.plantSeeds(good.speciesIndex, wet, T0)).toMatchObject({
      ok: false,
      reason: 'under-water',
      planting: null,
    });
    expect(log.plantSeeds(good.speciesIndex, rock, T0)).toMatchObject({
      ok: false,
      reason: 'on-rock',
      planting: null,
    });
    expect(log.plantings()).toEqual([]);
    expect(log.seedCount(good.speciesIndex)).toBe(SEEDS_PER_GATHER);
  });

  it('is refused without seeds, off the ring, or with bad input', () => {
    const empty = new RingSeedLog(ctx);
    expect(empty.plantSeeds(good.speciesIndex, good.pos, T0).reason).toBe('no-seeds');
    const log = stocked();
    const off = { ...good.pos, u: ctx.halfWidthM * 1.5 };
    expect(log.plantSeeds(good.speciesIndex, off, T0).reason).toBe('out-of-bounds');
    expect(log.plantSeeds(-1, good.pos, T0).reason).toBe('unknown-plant');
    expect(log.plantSeeds(good.speciesIndex, good.pos, Number.NaN).reason).toBe('invalid-time');
    expect(log.plantSeeds(good.speciesIndex, good.pos, T0, '').reason).toBe('invalid-author');
    const nowhere = { ts0: Number.NaN, s: 0, u: 0 };
    expect(log.plantSeeds(good.speciesIndex, nowhere, T0).reason).toBe('invalid-pos');
  });

  it('keeps plantings apart and to a few a day', () => {
    const log = stocked(4);
    expect(log.plantSeeds(good.speciesIndex, good.pos, T0).ok).toBe(true);
    const near = along(good.pos, PLANTING_MIN_SPACING_M - 2);
    expect(log.plantSeeds(good.speciesIndex, near, T0 + 60).reason).toBe('too-close');
    for (let i = 1; i < MAX_PLANTINGS_PER_DAY; i++) {
      expect(log.plantSeeds(good.speciesIndex, along(good.pos, 40 * i), T0 + 60 * i).ok).toBe(true);
    }
    const next = along(good.pos, 40 * MAX_PLANTINGS_PER_DAY);
    expect(log.plantSeeds(good.speciesIndex, next, T0 + 3600).reason).toBe('daily-limit');
    // Another author has their own count; a day later the first can plant again.
    expect(log.plantSeeds(good.speciesIndex, next, T0 + 3600, 'someone-else').ok).toBe(true);
    const later = along(good.pos, 40 * (MAX_PLANTINGS_PER_DAY + 1));
    expect(log.plantSeeds(good.speciesIndex, later, T0 + PLANTING_DAY_S + 600).ok).toBe(true);
  });

  it('only the planter removes a planting', () => {
    const log = stocked();
    const id = log.plantSeeds(good.speciesIndex, good.pos, T0).planting?.id as string;
    expect(log.removePlanting(id, 'someone-else').reason).toBe('not-yours');
    expect(log.removePlanting('grove-99').reason).toBe('unknown-planting');
    expect(log.removePlanting(id).ok).toBe(true);
    expect(log.plantings()).toEqual([]);
  });
});

describe('survey readout', () => {
  it('says fit, limiting factor and age, and the grove grows with time', () => {
    const log = stocked();
    const id = log.plantSeeds(good.speciesIndex, good.pos, T0).planting?.id as string;
    const day = log.plantingReadout(id, T0 + DAY_S);
    const month = log.plantingReadout(id, T0 + GROVE_FULL_S);
    expect(day?.ageS).toBe(DAY_S);
    expect(month?.ageS).toBe(GROVE_FULL_S);
    expect(day?.fit).toBeGreaterThan(0);
    expect(day?.fit).toBe(month?.fit);
    expect(typeof day?.limitingFactor).toBe('string');
    expect(month?.radiusM ?? 0).toBeGreaterThan(day?.radiusM ?? 0);
    expect(month?.radiusM).toBeCloseTo(month?.limitRadiusM ?? -1, 6);
    expect(log.plantingReadout('grove-99', T0)).toBeNull();
    expect(log.readouts(T0 + DAY_S)).toEqual([day]);
    // The survey finds it from inside the grove, not from far away.
    expect(log.surveyPlanting(along(good.pos, 3), T0 + DAY_S)?.planting.id).toBe(id);
    expect(log.surveyPlanting(along(good.pos, 500), T0 + GROVE_FULL_S)).toBeNull();
  });
});

describe('records survive reload and replay', () => {
  const ops = (): SeedOp[] => [
    { op: 'gather', at: (wild[0] as Tree).pos, nowS: T0 },
    { op: 'gather', at: (wild[0] as Tree).pos, nowS: T0 + 5 },
    { op: 'plant', speciesIndex: good.speciesIndex, pos: good.pos, nowS: T0 + 60 },
    { op: 'plant', speciesIndex: good.speciesIndex, pos: wet, nowS: T0 + 90 },
    { op: 'plant', speciesIndex: good.speciesIndex, pos: along(good.pos, 80), nowS: T0 + 120 },
    { op: 'remove', id: 'grove-1' },
    { op: 'plant', speciesIndex: good.speciesIndex, pos: along(good.pos, 160), nowS: T0 + 180 },
  ];

  it('reload: a snapshot through JSON gives the same pouch, plantings and readouts', () => {
    const log = new RingSeedLog(ctx);
    expect(replaySeedOps(log, ops())).toBe(6);
    const saved = JSON.parse(JSON.stringify(log.exportSnapshot()));
    const loaded = new RingSeedLog(ctx);
    expect(loaded.importSnapshot(saved)).toBe(true);
    expect(loaded.pouch()).toEqual(log.pouch());
    expect(loaded.plantings()).toEqual(log.plantings());
    expect(loaded.readouts(T0 + GROVE_FULL_S)).toEqual(log.readouts(T0 + GROVE_FULL_S));
    expect(loaded.exportSnapshot()).toEqual(log.exportSnapshot());
    // Ids carry on from where they were.
    loaded.gatherSeeds((wild[0] as Tree).pos, T0 + 2 * DAY_S);
    const next = loaded.plantSeeds(good.speciesIndex, along(good.pos, 240), T0 + 2 * DAY_S);
    expect(next.planting?.id).toBe('grove-4');
  });

  it('replay: the same calls on a fresh log give the same state', () => {
    const a = new RingSeedLog(ctx);
    const b = new RingSeedLog(ctx);
    replaySeedOps(a, ops());
    replaySeedOps(b, ops());
    expect(b.exportSnapshot()).toEqual(a.exportSnapshot());
    expect(a.plantings().map((p) => p.id)).toEqual(['grove-2', 'grove-3']);
    expect(replaySeedOps(a, [null as unknown as SeedOp])).toBe(0);
  });

  it('a damaged snapshot, or one for another ring, changes nothing', () => {
    const log = new RingSeedLog(ctx);
    replaySeedOps(log, ops());
    const before = log.exportSnapshot();
    const good1 = JSON.parse(JSON.stringify(before));
    const bad: unknown[] = [
      null,
      'x',
      { ...good1, version: 2 },
      { ...good1, ringKey: 'another:ring' },
      { ...good1, extra: 1 },
      { ...good1, nextSeq: 0 },
      { ...good1, pouch: [['no-such-plant', 99]] },
      { ...good1, pouch: [[good1.pouch[0][0], -1]] },
      { ...good1, plantings: [{ ...good1.plantings[0], note: 'hello' }] },
      { ...good1, plantings: [{ ...good1.plantings[0], seq: 99 }] },
      { ...good1, plantings: [{ ...good1.plantings[0], id: 'grove-x' }] },
      { ...good1, plantings: [{ ...good1.plantings[0], plantedAtS: 'now' }] },
      { ...good1, plantings: [{ ...good1.plantings[0], pos: { ts0: 1, s: 1, u: 1, h: 5 } }] },
      { ...good1, plantings: [good1.plantings[1], good1.plantings[0]] },
    ];
    for (const snap of bad) {
      expect(log.importSnapshot(snap)).toBe(false);
      expect(log.exportSnapshot()).toEqual(before);
    }
  });

  it('a plant the game no longer has is dropped, the rest is kept', () => {
    const log = new RingSeedLog(ctx);
    replaySeedOps(log, ops());
    const snap = JSON.parse(JSON.stringify(log.exportSnapshot()));
    snap.plantings[0].speciesId = 'gone-from-the-game';
    snap.pouch.push(['also-gone', 2]);
    const loaded = new RingSeedLog(ctx);
    expect(loaded.importSnapshot(snap)).toBe(true);
    expect(loaded.plantings().map((p) => p.id)).toEqual(['grove-3']);
    expect(loaded.pouch()).toEqual(log.pouch());
  });
});
