// Tests for `worldgen-planted-groves` (#4939, design 56): a perfect fit reaches the size limit
// in the stated time, a poor fit never does, and no planting means identical tiles to today.
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { getPlantContext, PLANT_TILE_CAP, PLANT_TILE_EDGE_M } from '../life/placement/density.ts';
import { placePlants } from '../life/placement/place.ts';
import {
  GROVE_FULL_S,
  GROVE_MATURE_S,
  GROVE_MAX_RADIUS_M,
  GROVE_SAPLING_S,
  GROVE_THRIVE_MIN_SCORE,
  GROVE_TILE_CAP,
  type GroveFit,
  type GrovePos,
  groveExtent,
  groveFit,
  groveLineage,
  groveLineages,
  grovePlantGrowth,
  grovePlants,
  type Planting,
  withGrovePlants,
} from './index.ts';

const DAY_S = 86_400;
const { spec } = ringSpecFromName('amber-hollow', presets.small) as { spec: RingSpec };
const ctx: RingContext = ringContext(spec);
const PERFECT: GroveFit = { score: 1, limitingFactor: 'none' };

function planting(speciesIndex: number, pos: GrovePos, plantedAtS = 0, id = 'p1'): Planting {
  return { id, speciesIndex, pos, plantedAtS };
}

function treeIndices(): number[] {
  return [...getPlantContext(ctx).treeIndices];
}

/** Scan the ring for the places each tree fits best and worst (deterministic lattice). */
interface Found {
  speciesIndex: number;
  pos: GrovePos;
  fit: GroveFit;
}
let scanCache: { best: Found; all: Found[] } | null = null;
function scan(): { best: Found; all: Found[] } {
  if (scanCache) return scanCache;
  const all: Found[] = [];
  let best: Found | null = null;
  const tiles0 = ctx.tilesAround0;
  for (let i = 0; i < 400; i++) {
    const ts0 = Math.floor(((i * 0.618034) % 1) * tiles0);
    const u = (((i * 0.3819) % 1) * 1.6 - 0.8) * ctx.halfWidthM;
    const pos: GrovePos = { ts0, s: 17, u };
    for (const speciesIndex of treeIndices()) {
      const fit = groveFit(ctx, groveLineage(ctx, speciesIndex), pos);
      const found = { speciesIndex, pos, fit };
      all.push(found);
      if (!best || fit.score > best.fit.score) best = found;
    }
  }
  scanCache = { best: best as Found, all };
  return scanCache;
}

function tileOf(pos: GrovePos): TileKey {
  const sM = pos.ts0 * TILE_BASE_M + pos.s;
  return {
    level: PLANT_TILE_LEVEL,
    ts: Math.floor(sM / PLANT_TILE_EDGE_M),
    tu: Math.floor(pos.u / PLANT_TILE_EDGE_M),
  };
}

function tilesAroundGrove(pos: GrovePos): TileKey[] {
  const c = tileOf(pos);
  const keys: TileKey[] = [];
  for (let dt = -1; dt <= 1; dt++) {
    for (let du = -1; du <= 1; du++) {
      keys.push({ level: PLANT_TILE_LEVEL, ts: c.ts + dt, tu: c.tu + du });
    }
  }
  return keys;
}

function countPlants(p: Planting, timeS: number): number {
  let n = 0;
  for (const key of tilesAroundGrove(p.pos)) n += grovePlants(ctx, [p], key, timeS).count;
  return n;
}

describe('groveExtent', () => {
  const p = planting(0, { ts0: 0, s: 0, u: 0 }, 1000);

  it('is nothing before planting', () => {
    expect(groveExtent(p, PERFECT, 1000).radiusM).toBe(0);
    expect(groveExtent(p, PERFECT, 0).density).toBe(0);
    expect(groveExtent(p, PERFECT, Number.NaN).radiusM).toBe(0);
  });

  it('a perfect fit reaches the size limit in the stated time and stays there', () => {
    const week = groveExtent(p, PERFECT, 1000 + GROVE_SAPLING_S);
    expect(week.radiusM).toBeGreaterThan(0);
    expect(week.radiusM).toBeLessThan(GROVE_MAX_RADIUS_M);
    expect(week.stage).toBe('saplings');
    const month = groveExtent(p, PERFECT, 1000 + GROVE_FULL_S);
    expect(month.radiusM).toBe(GROVE_MAX_RADIUS_M);
    expect(month.density).toBe(1);
    expect(month.stage).toBe('grove');
    const year = groveExtent(p, PERFECT, 1000 + 365 * DAY_S);
    expect(year.radiusM).toBe(GROVE_MAX_RADIUS_M);
    expect(year.stage).toBe('mature');
  });

  it('a poor fit never reaches the size limit', () => {
    for (const score of [0, 0.1, 0.24, 0.3, 0.6, 0.99]) {
      const fit: GroveFit = { score, limitingFactor: 'too-dry' };
      for (const days of [1, 7, 30, 90, 365, 3650]) {
        expect(groveExtent(p, fit, 1000 + days * DAY_S).radiusM).toBeLessThan(GROVE_MAX_RADIUS_M);
      }
    }
  });

  it('a failing fit sprouts, then dies back to nothing', () => {
    const fit: GroveFit = { score: GROVE_THRIVE_MIN_SCORE * 0.5, limitingFactor: 'too-cold' };
    const week = groveExtent(p, fit, 1000 + GROVE_SAPLING_S);
    expect(week.stage).toBe('stunted');
    expect(week.density).toBeGreaterThan(0);
    const month = groveExtent(p, fit, 1000 + GROVE_FULL_S);
    expect(month.stage).toBe('failed');
    expect(month.radiusM).toBe(0);
    expect(month.density).toBe(0);
  });

  it('never shrinks while it thrives, and grows with the fit', () => {
    let last = 0;
    for (let d = 0; d <= 120; d++) {
      const r = groveExtent(p, { score: 0.8, limitingFactor: 'too-wet' }, 1000 + d * DAY_S).radiusM;
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    expect(last).toBeCloseTo(GROVE_MAX_RADIUS_M * 0.8, 6);
  });

  it('plants at the centre are older than plants at the edge', () => {
    const e = groveExtent(p, PERFECT, 1000 + GROVE_FULL_S);
    expect(grovePlantGrowth(e, 0)).toBe(1);
    expect(grovePlantGrowth(e, e.radiusM)).toBe(0);
    expect(grovePlantGrowth(e, e.radiusM + 1)).toBe(0);
    const later = groveExtent(p, PERFECT, 1000 + GROVE_FULL_S + GROVE_MATURE_S);
    expect(grovePlantGrowth(later, later.radiusM)).toBe(1);
  });
});

describe('groveLineage and groveFit', () => {
  it('gives every plant species a lineage with sane comfort bands', () => {
    const all = groveLineages(ctx);
    expect(all.length).toBe(getPlantContext(ctx).species.length);
    for (const l of all) {
      expect(l.comfortTempC[0]).toBeLessThan(l.comfortTempC[1]);
      expect(l.comfortWetness[0]).toBeLessThan(l.comfortWetness[1]);
      expect(groveLineage(ctx, l.speciesIndex)).toBe(l);
    }
    expect(() => groveLineage(ctx, -1)).toThrow(RangeError);
  });

  it('is pure and in range, and finds both good and bad places on a ring', () => {
    const { best, all } = scan();
    let zero = 0;
    for (const f of all) {
      expect(f.fit.score).toBeGreaterThanOrEqual(0);
      expect(f.fit.score).toBeLessThanOrEqual(1);
      if (f.fit.score === 0) zero++;
      if (f.fit.score < 1) expect(f.fit.limitingFactor).not.toBe('none');
      else expect(f.fit.limitingFactor).toBe('none');
    }
    expect(best.fit.score).toBeGreaterThan(0.9);
    expect(zero).toBeGreaterThan(0);
    const again = groveFit(ctx, groveLineage(ctx, best.speciesIndex), best.pos);
    expect(again).toEqual(best.fit);
  });

  it('names the reason: under water, off the ring', () => {
    const { all } = scan();
    const reasons = new Set(all.map((f) => f.fit.limitingFactor));
    expect(reasons.has('under-water')).toBe(true);
    const l = groveLineage(ctx, treeIndices()[0] as number);
    expect(groveFit(ctx, l, { ts0: 0, s: 0, u: ctx.halfWidthM * 2 })).toEqual({
      score: 0,
      limitingFactor: 'off-world',
    });
    expect(groveFit(ctx, l, { ts0: Number.NaN, s: 0, u: 0 }).limitingFactor).toBe('off-world');
  });
});

describe('grovePlants', () => {
  it('no planting means identical tiles to today', () => {
    const { best } = scan();
    const key = tileOf(best.pos);
    const wild = placePlants(ctx, key);
    const none = grovePlants(ctx, [], key, 1e9);
    expect(none.count).toBe(0);
    expect(none.instances.length).toBe(0);
    expect(withGrovePlants(wild, none)).toBe(wild);
    // A planting far away, or not yet planted, changes nothing either.
    const far = planting(best.speciesIndex, { ...best.pos, ts0: best.pos.ts0 + 40 });
    expect(grovePlants(ctx, [far], key, GROVE_FULL_S).count).toBe(0);
    const future = planting(best.speciesIndex, best.pos, 5000);
    expect(grovePlants(ctx, [future], key, 5000).count).toBe(0);
    expect(placePlants(ctx, key).instances).toEqual(wild.instances);
  });

  it('grows from a few saplings to a grove of full-size plants', () => {
    const { best } = scan();
    const p = planting(best.speciesIndex, best.pos);
    const week = countPlants(p, GROVE_SAPLING_S);
    const month = countPlants(p, GROVE_FULL_S);
    const season = countPlants(p, 90 * DAY_S);
    expect(week).toBeGreaterThan(0);
    expect(month).toBeGreaterThan(week * 2);
    expect(season).toBe(month);

    const scaleAt = (timeS: number): number => {
      let max = 0;
      for (const key of tilesAroundGrove(p.pos)) {
        const t = grovePlants(ctx, [p], key, timeS);
        for (let i = 0; i < t.count; i++) {
          const s = t.instances[i * PLANT_INSTANCE_FLOATS + PLANT_FIELD.scale] as number;
          if (s > max) max = s;
        }
      }
      return max;
    };
    expect(scaleAt(GROVE_SAPLING_S)).toBeLessThan(0.5);
    expect(scaleAt(90 * DAY_S)).toBeGreaterThan(0.75);
  });

  it('keeps every plant inside its tile, inside the grove, on dry ground, where it sprouted', () => {
    const { best } = scan();
    const p = planting(best.speciesIndex, best.pos);
    const centreS = best.pos.ts0 * TILE_BASE_M + best.pos.s;
    const seen = new Map<string, number>();
    for (const timeS of [GROVE_SAPLING_S, GROVE_FULL_S, 90 * DAY_S]) {
      const extent = groveExtent(p, best.fit, timeS);
      const now = new Set<string>();
      for (const key of tilesAroundGrove(p.pos)) {
        const t = grovePlants(ctx, [p], key, timeS);
        expect(t.instances.length).toBe(t.count * PLANT_INSTANCE_FLOATS);
        expect(t.key.level).toBe(PLANT_TILE_LEVEL);
        for (let i = 0; i < t.count; i++) {
          const o = i * PLANT_INSTANCE_FLOATS;
          const ds = t.instances[o + PLANT_FIELD.ds] as number;
          const du = t.instances[o + PLANT_FIELD.du] as number;
          expect(ds).toBeGreaterThanOrEqual(0);
          expect(ds).toBeLessThan(PLANT_TILE_EDGE_M);
          expect(du).toBeGreaterThanOrEqual(0);
          expect(du).toBeLessThan(PLANT_TILE_EDGE_M);
          expect(t.instances[o + PLANT_FIELD.species]).toBe(best.speciesIndex);
          expect(t.instances[o + PLANT_FIELD.h] as number).toBeGreaterThan(ctx.waterLevelM);
          const dx = t.key.ts * PLANT_TILE_EDGE_M + ds - centreS;
          const dy = t.key.tu * PLANT_TILE_EDGE_M + du - best.pos.u;
          expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(extent.radiusM + 0.01);
          const id = `${t.key.ts}/${t.key.tu}/${ds}/${du}`;
          now.add(id);
          // A plant never shrinks as the grove spreads.
          const scale = t.instances[o + PLANT_FIELD.scale] as number;
          expect(scale).toBeGreaterThanOrEqual(seen.get(id) ?? 0);
          seen.set(id, scale);
        }
      }
      // Nothing that had sprouted has gone.
      for (const id of seen.keys()) expect(now.has(id)).toBe(true);
    }
  });

  it('is deterministic and does not depend on the order of the records', () => {
    const { best } = scan();
    const a = planting(best.speciesIndex, best.pos, 0, 'a');
    const b = planting(best.speciesIndex, { ...best.pos, s: best.pos.s + 40 }, 0, 'b');
    const key = tileOf(best.pos);
    const ab = grovePlants(ctx, [a, b], key, GROVE_FULL_S);
    const ba = grovePlants(ctx, [b, a], key, GROVE_FULL_S);
    expect(ab.count).toBeGreaterThan(0);
    expect([...ab.instances].sort()).toEqual([...ba.instances].sort());
    expect(grovePlants(ctx, [a, b], key, GROVE_FULL_S).instances).toEqual(ab.instances);
  });

  it('a planting that cannot live there places nothing', () => {
    const { all } = scan();
    const bad = all.find((f) => f.fit.score === 0) as Found;
    const p = planting(bad.speciesIndex, bad.pos);
    for (const days of [1, 7, 30, 90]) expect(countPlants(p, days * DAY_S)).toBe(0);
  });

  it('lays over a wild tile so that every prefix thins both evenly', () => {
    const { best } = scan();
    const key = tileOf(best.pos);
    const wild = placePlants(ctx, key);
    const groves = grovePlants(ctx, [planting(best.speciesIndex, best.pos)], key, 90 * DAY_S);
    expect(groves.count).toBeGreaterThan(0);
    expect(groves.count).toBeLessThanOrEqual(GROVE_TILE_CAP);
    const merged = withGrovePlants(wild, groves);
    expect(merged.count).toBe(Math.min(PLANT_TILE_CAP, wild.count + groves.count));
    const half = Math.floor(merged.count / 2);
    // The first half holds about half of each (grove plants are found by exact match).
    const groveKeys = new Set<string>();
    for (let i = 0; i < groves.count; i++) {
      const o = i * PLANT_INSTANCE_FLOATS;
      groveKeys.add(`${groves.instances[o]}/${groves.instances[o + 1]}`);
    }
    let grovesInHalf = 0;
    for (let i = 0; i < half; i++) {
      const o = i * PLANT_INSTANCE_FLOATS;
      if (groveKeys.has(`${merged.instances[o]}/${merged.instances[o + 1]}`)) grovesInHalf++;
    }
    expect(Math.abs(grovesInHalf - groves.count / 2)).toBeLessThanOrEqual(2);
  });

  it('adds under 0.3 ms a tile with 8 groves touching it (fails at 10x)', async () => {
    const { best } = scan();
    const key = tileOf(best.pos);
    const s0 = key.ts * PLANT_TILE_EDGE_M;
    const u0 = key.tu * PLANT_TILE_EDGE_M;
    const eight: Planting[] = [];
    for (let k = 0; k < 8; k++) {
      const sM = s0 + 32 + (k % 4) * 64;
      const ts0 = Math.floor(sM / TILE_BASE_M);
      eight.push(
        planting(
          best.speciesIndex,
          { ts0, s: sM - ts0 * TILE_BASE_M, u: u0 + 64 + Math.floor(k / 4) * 128 },
          0,
          `g${k}`,
        ),
      );
    }
    let sink = 0;
    for (let w = 0; w < 50; w++) sink += grovePlants(ctx, eight, key, 90 * DAY_S).count;
    const runs = 20;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < runs; i++) sink += grovePlants(ctx, eight, key, 90 * DAY_S).count;
      },
      { rounds: 5, warmups: 0, pauseMs: 20 },
    );
    const perTileMs = m.normalisedMs / runs;
    const plants = grovePlants(ctx, eight, key, 90 * DAY_S).count;
    console.log(
      `[groves] grovePlants, 8 groves on a tile: ${(m.ms / runs).toFixed(3)} ms best, ${perTileMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (${plants} plants; budget 0.3 ms)`,
    );
    expect(sink).toBeGreaterThan(0);
    // Real budget: 0.3 ms a tile (task file). Fails only at 10x (AGENTS.md rule 9).
    expect(perTileMs).toBeLessThan(3);
  });
});
