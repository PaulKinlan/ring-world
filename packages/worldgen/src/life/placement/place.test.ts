import { plantSpecies } from '@arcward/content';
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  TILE_BASE_M,
  type TileKey,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { hash3 } from '@arcward/rng';
import { describe, expect, it, vi } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { heightAt, materialAt } from '../../terrain/layers.ts';
import {
  getPlantContext,
  PLANT_CELL_SIZE_M,
  PLANT_CELLS_PER_TILE,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  speciesDensity,
} from './density.ts';
import { placePlants } from './place.ts';
import * as pass2BatchRuntime from './wasm/pass2-batch/runtime.ts';

function slopeAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  const dhds = (heightAt(ctx, ts0, s + 1, u) - heightAt(ctx, ts0, s - 1, u)) * 0.5;
  const dhdu = (heightAt(ctx, ts0, s, u + 1) - heightAt(ctx, ts0, s, u - 1)) * 0.5;
  return Math.sqrt(dhds * dhds + dhdu * dhdu);
}

function posFromInstance(
  ctx: RingContext,
  key: TileKey,
  ds: number,
  du: number,
): { ts0: number; s: number; u: number } {
  const count2 = tilesAround(PLANT_TILE_LEVEL, ctx.spec.circumferenceM);
  const baseTs0 = floorMod(key.ts, count2) * 4;
  const sub = Math.floor(ds / TILE_BASE_M);
  return {
    ts0: floorMod(baseTs0 + sub, ctx.tilesAround0),
    s: ds - sub * TILE_BASE_M,
    u: key.tu * PLANT_TILE_EDGE_M + du,
  };
}

/** Find a forested 256 m tile on `ctx` with at least `minPlants` trees. */
function findForestedTile(ctx: RingContext, minPlants = 80): TileKey {
  const count2 = tilesAround(PLANT_TILE_LEVEL, ctx.spec.circumferenceM);
  const maxTu = Math.max(0, Math.floor((ctx.spec.widthM * 0.45) / PLANT_TILE_EDGE_M));
  for (let i = 0; i < 600; i++) {
    const ts = floorMod(i * 17, count2);
    const tu = maxTu === 0 ? 0 : ((i * 7) % (2 * maxTu + 1)) - maxTu;
    const key = { level: PLANT_TILE_LEVEL, ts, tu };
    const tile = placePlants(ctx, key);
    if (tile.count >= minPlants) return key;
  }
  throw new Error(`could not find a forested tile with >= ${minPlants} plants`);
}

describe('placePlants', () => {
  it('returns byte-identical buffers for identical inputs and throws on wrong tile level', () => {
    const { spec } = ringSpecFromName('place-det', presets.tuned);
    const ctx = ringContext(spec);
    const key = findForestedTile(ctx, 40);

    const a = placePlants(ctx, key);
    const b = placePlants(ctx, key);
    expect(a.count).toBeGreaterThan(0);
    expect(a.key).toEqual(key);
    expect(a.ringKey).toBe(ctx.ringKey);
    expect(a.instances).toHaveLength(a.count * PLANT_INSTANCE_FLOATS);
    expect(new Uint8Array(a.instances.buffer)).toEqual(new Uint8Array(b.instances.buffer));

    expect(() => placePlants(ctx, { level: 0, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => placePlants(ctx, { level: 3, ts: 0, tu: 0 })).toThrow(RangeError);
  });

  it('never places plants in water, on foundation, outside species slope/altitude/materials, or outside tile bounds', () => {
    const allSp = plantSpecies();
    const spec = {
      ...ringSpecFromName('tessaly-dawn', presets.small).spec,
      condition: 'wrecked' as const,
    };
    const ctx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

    let totalChecked = 0;
    for (let i = 0; i < 600; i++) {
      const key = {
        level: PLANT_TILE_LEVEL,
        ts: (i * 13) % count2,
        tu: (i % 15) - 7,
      };
      const tile = placePlants(ctx, key);
      for (let p = 0; p < tile.count; p++) {
        const base = p * PLANT_INSTANCE_FLOATS;
        const ds = tile.instances[base + PLANT_FIELD.ds] as number;
        const du = tile.instances[base + PLANT_FIELD.du] as number;
        const hInst = tile.instances[base + PLANT_FIELD.h] as number;
        const yaw = tile.instances[base + PLANT_FIELD.yaw] as number;
        const scale = tile.instances[base + PLANT_FIELD.scale] as number;
        const spIdx = tile.instances[base + PLANT_FIELD.species] as number;
        const variant = tile.instances[base + PLANT_FIELD.variant] as number;
        const tint = tile.instances[base + PLANT_FIELD.tint] as number;

        // Every plant lies strictly inside its 256 m tile and inside the ring's rim bounds.
        expect(ds).toBeGreaterThanOrEqual(0);
        expect(ds).toBeLessThan(PLANT_TILE_EDGE_M);
        expect(du).toBeGreaterThanOrEqual(0);
        expect(du).toBeLessThan(PLANT_TILE_EDGE_M);
        expect(yaw).toBeGreaterThanOrEqual(0);
        expect(yaw).toBeLessThan(2 * Math.PI + 1e-5);
        expect(scale).toBeGreaterThanOrEqual(0.75);
        expect(scale).toBeLessThanOrEqual(1.25);
        expect(Number.isInteger(variant) && variant >= 0 && variant < 4).toBe(true);
        expect(tint).toBeGreaterThanOrEqual(0);
        expect(tint).toBeLessThanOrEqual(1);

        const sp = allSp[spIdx];
        expect(sp?.kind).toBe('tree');
        if (!sp) throw new Error('missing species');

        const pos = posFromInstance(ctx, key, ds, du);
        expect(Math.abs(pos.u)).toBeLessThanOrEqual(ctx.halfWidthM);

        const exactH = heightAt(ctx, pos.ts0, pos.s, pos.u);
        expect(hInst).toBeLessThanOrEqual(Math.fround(exactH));
        expect(hInst).toBeGreaterThanOrEqual(Math.fround(exactH - 0.75));
        expect(hInst).toBeGreaterThan(ctx.waterLevelM);
        expect(exactH).toBeGreaterThan(ctx.waterLevelM);
        expect(exactH).toBeGreaterThanOrEqual(sp.altitudeM[0]);
        expect(exactH).toBeLessThanOrEqual(sp.altitudeM[1]);

        const sl = slopeAt(ctx, pos.ts0, pos.s, pos.u);
        const slopeDeg = (Math.atan(sl) * 180) / Math.PI;
        expect(slopeDeg).toBeLessThanOrEqual(sp.slopeMaxDeg + 1e-6);

        const mat = materialAt(ctx, pos.ts0, pos.s, pos.u);
        expect(mat).not.toBe(ctx.materialIds.water);
        expect(mat).not.toBe(ctx.materialIds.foundation);
        const matKey = ctx.materialsById[mat]?.key ?? '';
        expect(sp.materials).toContain(matKey);

        totalChecked++;
      }
    }
    expect(totalChecked).toBeGreaterThan(500);
  });

  it('never places plants of neighbouring tiles (including across ts = 0 wrap) closer than 0.5 m', () => {
    const { spec } = ringSpecFromName('place-edges', presets.small);
    const ctx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

    // Search near the wrap boundary ts = count2 - 1 / 0 for populated seam pairs, and also
    // check populated interior neighbour pairs along both s and u.
    const seamPairs: Array<{ a: TileKey; b: TileKey; dTileS: number; dTileU: number }> = [];
    for (let tu = -6; tu <= 6; tu++) {
      seamPairs.push({
        a: { level: PLANT_TILE_LEVEL, ts: count2 - 1, tu },
        b: { level: PLANT_TILE_LEVEL, ts: 0, tu },
        dTileS: PLANT_TILE_EDGE_M,
        dTileU: 0,
      });
    }
    const forest = findForestedTile(ctx, 80);
    seamPairs.push(
      {
        a: forest,
        b: { level: PLANT_TILE_LEVEL, ts: (forest.ts + 1) % count2, tu: forest.tu },
        dTileS: PLANT_TILE_EDGE_M,
        dTileU: 0,
      },
      {
        a: forest,
        b: { level: PLANT_TILE_LEVEL, ts: forest.ts, tu: forest.tu + 1 },
        dTileS: 0,
        dTileU: PLANT_TILE_EDGE_M,
      },
    );

    let pairsChecked = 0;
    let wrapTreesFound = 0;
    for (const pair of seamPairs) {
      const ta = placePlants(ctx, pair.a);
      const tb = placePlants(ctx, pair.b);
      if (pair.a.ts === count2 - 1) wrapTreesFound += ta.count + tb.count;
      if (ta.count === 0 || tb.count === 0) continue;

      for (let i = 0; i < ta.count; i++) {
        const as = ta.instances[i * PLANT_INSTANCE_FLOATS + PLANT_FIELD.ds] as number;
        const au = ta.instances[i * PLANT_INSTANCE_FLOATS + PLANT_FIELD.du] as number;
        for (let j = 0; j < tb.count; j++) {
          const bs =
            (tb.instances[j * PLANT_INSTANCE_FLOATS + PLANT_FIELD.ds] as number) + pair.dTileS;
          const bu =
            (tb.instances[j * PLANT_INSTANCE_FLOATS + PLANT_FIELD.du] as number) + pair.dTileU;
          const dist = Math.hypot(as - bs, au - bu);
          expect(dist).toBeGreaterThanOrEqual(0.5 - 1e-4);
          pairsChecked++;
        }
      }
    }
    expect(wrapTreesFound).toBeGreaterThan(0);
    expect(pairsChecked).toBeGreaterThan(1000);
  });

  it('rejects non-integer or non-finite tile coordinates in placePlants (#659)', () => {
    const { spec } = ringSpecFromName('place-bad-key', presets.small);
    const ctx = ringContext(spec);
    expect(() => placePlants(ctx, { level: PLANT_TILE_LEVEL, ts: Number.NaN, tu: 0 })).toThrow(
      RangeError,
    );
    expect(() => placePlants(ctx, { level: PLANT_TILE_LEVEL, ts: 0.5, tu: 0 })).toThrow(RangeError);
    expect(() =>
      placePlants(ctx, { level: PLANT_TILE_LEVEL, ts: 0, tu: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
    expect(() => placePlants(ctx, null as unknown as TileKey)).toThrow(RangeError);

    const degenCtx = {
      ...ctx,
      tilesAround0: 0,
      halfWidthM: 0,
      invHalfWidthM: Number.POSITIVE_INFINITY,
      spec: { ...ctx.spec, circumferenceM: 0, widthM: 0 },
    };
    const empty = placePlants(degenCtx, { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 });
    expect(empty.count).toBe(0);
    expect(empty.instances.length).toBe(0);
    expect(Number.isFinite(empty.key.ts)).toBe(true);
  });

  it('agrees within 10% between measured placed count and integrated speciesDensity over a 1 km square', () => {
    const allSp = plantSpecies();
    const { spec } = ringSpecFromName('place-integrate', presets.tuned);
    const ctx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

    // Find a 4x4 block of level-2 tiles (1,024 m x 1,024 m) with forested land across presets.tuned.
    const seedKey = findForestedTile(ctx, 180);
    const originKey: TileKey = {
      level: PLANT_TILE_LEVEL,
      ts: seedKey.ts,
      tu: seedKey.tu,
    };

    // Sum placed plants in [0, 1000) x [0, 1000) m from the 4x4 tile block starting at originKey.
    const countsBySpecies = new Float64Array(allSp.length);
    for (let dtu = 0; dtu < 4; dtu++) {
      for (let dts = 0; dts < 4; dts++) {
        const tile = placePlants(ctx, {
          level: PLANT_TILE_LEVEL,
          ts: floorMod(originKey.ts + dts, count2),
          tu: originKey.tu + dtu,
        });
        for (let i = 0; i < tile.count; i++) {
          const base = i * PLANT_INSTANCE_FLOATS;
          const gs = dts * PLANT_TILE_EDGE_M + (tile.instances[base + PLANT_FIELD.ds] as number);
          const gu = dtu * PLANT_TILE_EDGE_M + (tile.instances[base + PLANT_FIELD.du] as number);
          if (gs < 1000 && gu < 1000) {
            const spIdx = tile.instances[base + PLANT_FIELD.species] as number;
            countsBySpecies[spIdx] = (countsBySpecies[spIdx] ?? 0) + 1;
          }
        }
      }
    }

    // Numerically integrate speciesDensity over the same 1,000 m x 1,000 m square at 8 m midpoint
    // quadrature (125 x 125 = 15,625 points, cell area = 64 m^2).
    const stepM = 8;
    const areaM2 = stepM * stepM;
    const expectedBySpecies = new Float64Array(allSp.length);
    const originTs0 = originKey.ts * 4;
    const originU = originKey.tu * PLANT_TILE_EDGE_M;

    for (let spIdx = 0; spIdx < allSp.length; spIdx++) {
      if (allSp[spIdx]?.kind !== 'tree') continue;
      let sum = 0;
      for (let gy = 0; gy < 1000; gy += stepM) {
        const u = originU + gy + stepM * 0.5;
        for (let gx = 0; gx < 1000; gx += stepM) {
          const s = gx + stepM * 0.5;
          sum += speciesDensity(ctx, spIdx, originTs0, s, u) * areaM2;
        }
      }
      expectedBySpecies[spIdx] = sum;
    }

    let totalMeasured = 0;
    let totalExpected = 0;
    let checkedSpecies = 0;
    for (let spIdx = 0; spIdx < allSp.length; spIdx++) {
      const m = countsBySpecies[spIdx] ?? 0;
      const e = expectedBySpecies[spIdx] ?? 0;
      totalMeasured += m;
      totalExpected += e;
      if (e >= 250) {
        // Per-cell acceptance is Bernoulli with variance <= e (Poisson upper bound sigma = sqrt(e)).
        // At e = 250, 10% is only 1.58 sigma (~11.4% false-fail rate when terrain/water shifts the
        // sampled square; #449). Floor the tolerance at 3.5 sigma (< 0.05% false-fail rate) while
        // enforcing strict 10% once e >= 1,225 and on the combined total below.
        const maxDiff = Math.max(0.1 * e, 3.5 * Math.sqrt(e));
        expect(
          Math.abs(m - e),
          `species ${spIdx} (measured=${m}, expected=${e.toFixed(1)})`,
        ).toBeLessThan(maxDiff);
        checkedSpecies++;
      }
    }
    expect(checkedSpecies).toBeGreaterThan(0);
    expect(totalExpected).toBeGreaterThan(500);
    expect(Math.abs(totalMeasured - totalExpected) / totalExpected).toBeLessThan(0.1);
  });

  it('spreads any rank-sorted prefix evenly across quadrants relative to the full tile', () => {
    const { spec } = ringSpecFromName('place-prefix', presets.tuned);
    const ctx = ringContext(spec);
    const key = findForestedTile(ctx, 200);
    const tile = placePlants(ctx, key);
    expect(tile.count).toBeGreaterThanOrEqual(200);

    const quadrants = (limit: number): [number, number, number, number] => {
      const q: [number, number, number, number] = [0, 0, 0, 0];
      const half = PLANT_TILE_EDGE_M * 0.5;
      for (let i = 0; i < limit; i++) {
        const ds = tile.instances[i * PLANT_INSTANCE_FLOATS + PLANT_FIELD.ds] as number;
        const du = tile.instances[i * PLANT_INSTANCE_FLOATS + PLANT_FIELD.du] as number;
        const idx = (ds >= half ? 1 : 0) | (du >= half ? 2 : 0);
        q[idx] = (q[idx] ?? 0) + 1;
      }
      return q;
    };

    const fullQ = quadrants(tile.count);
    for (const frac of [0.25, 0.5]) {
      const prefixN = Math.floor(tile.count * frac);
      const prefQ = quadrants(prefixN);
      for (let q = 0; q < 4; q++) {
        const fullCount = fullQ[q] ?? 0;
        if (fullCount < 20) continue;
        const expected = fullCount * frac;
        const actual = prefQ[q] ?? 0;
        // Within generous Poisson sampling tolerance (~3.5 sigma) around uniform prefix thinning.
        const sigma = Math.sqrt(fullCount * frac * (1 - frac));
        expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(4, 3.8 * sigma));
      }
    }
  });

  it('caps output at 4,096 trees per tile keeping the lowest-rank plants in sorted order', () => {
    const { spec } = ringSpecFromName('place-cap', presets.tuned);
    const baseCtx = ringContext(spec);
    const key = findForestedTile(baseCtx, 200);
    const baseTile = placePlants(baseCtx, key);
    const dominantSp = baseTile.instances[PLANT_FIELD.species] as number;

    // Boost species density on an isolated RingContext so > 4,096 trees survive in one tile.
    const capCtx = ringContext(spec);
    const capPctx = getPlantContext(capCtx);
    const count2 = tilesAround(PLANT_TILE_LEVEL, capCtx.spec.circumferenceM);
    const baseCellS = floorMod(key.ts, count2) * PLANT_CELLS_PER_TILE;
    const baseCellU = key.tu * PLANT_CELLS_PER_TILE;

    // First saturate only the dominant species (`< 4,096` cells) to record uncapped candidates & ranks.
    const boosted = [...capPctx.treeIndices];
    for (const si of boosted) {
      const sp = capPctx.species[si] as {
        densityPerM2: number;
        maxCellProb: number;
        allowedProv: Uint8Array;
      };
      if (si === dominantSp) {
        sp.densityPerM2 = 0.1;
        sp.maxCellProb = 2.0;
      } else {
        sp.densityPerM2 = 0;
        sp.maxCellProb = 0;
      }
    }
    const singleTile = placePlants(capCtx, key);
    expect(singleTile.count).toBeGreaterThan(200);
    expect(singleTile.count).toBeLessThan(PLANT_TILE_CAP);

    const rankOf = (ds: number, du: number, spIdx: number): number => {
      const cx = Math.floor(ds / PLANT_CELL_SIZE_M);
      const cy = Math.floor(du / PLANT_CELL_SIZE_M);
      return hash3(capPctx.placeSeed, (baseCellS + cx) | 0, baseCellU + cy, spIdx) >>> 0;
    };

    const singleRanks = new Map<string, number>();
    for (let i = 0; i < singleTile.count; i++) {
      const base = i * PLANT_INSTANCE_FLOATS;
      const ds = singleTile.instances[base + PLANT_FIELD.ds] as number;
      const du = singleTile.instances[base + PLANT_FIELD.du] as number;
      const spIdx = singleTile.instances[base + PLANT_FIELD.species] as number;
      singleRanks.set(`${ds},${du},${spIdx}`, rankOf(ds, du, spIdx));
    }

    // Now saturate all tree species across the tile's provinces so surviving candidates >> 4,096.
    for (const si of boosted) {
      const sp = capPctx.species[si] as {
        densityPerM2: number;
        maxCellProb: number;
        allowedProv: Uint8Array;
      };
      sp.densityPerM2 = si === dominantSp ? 0.1 : 0.4;
      sp.maxCellProb = si === dominantSp ? 2.0 : 8.0;
      sp.allowedProv.fill(1);
    }
    const capped = placePlants(capCtx, key);
    expect(capped.count).toBe(PLANT_TILE_CAP);
    expect(capped.instances).toHaveLength(PLANT_TILE_CAP * PLANT_INSTANCE_FLOATS);

    let prevRank = 0;
    const keptSet = new Set<string>();
    for (let i = 0; i < capped.count; i++) {
      const base = i * PLANT_INSTANCE_FLOATS;
      const ds = capped.instances[base + PLANT_FIELD.ds] as number;
      const du = capped.instances[base + PLANT_FIELD.du] as number;
      const spIdx = capped.instances[base + PLANT_FIELD.species] as number;
      const r = rankOf(ds, du, spIdx);
      expect(r).toBeGreaterThanOrEqual(prevRank);
      prevRank = r;
      keptSet.add(`${ds},${du},${spIdx}`);
    }

    // Cutoff rank must lie strictly below the top of Uint32 since many > 4,096 candidates existed,
    // and any higher-rank plant from `singleTile` above the cutoff must be evicted.
    expect(prevRank).toBeLessThan(0xc000_0000);
    let evictedAboveCutoff = 0;
    for (const [id, r] of singleRanks) {
      if (r > prevRank) {
        expect(keptSet.has(id)).toBe(false);
        evictedAboveCutoff++;
      }
    }
    expect(evictedAboveCutoff).toBeGreaterThan(20);
  });

  it('preserves 64-bit tile indices on great rings (ts > 2^31) without truncation', () => {
    const { spec } = ringSpecFromName('place-great-hi', presets.great);
    const ctx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
    expect(count2).toBeGreaterThan(0x8000_0000);

    let highKey: TileKey | null = null;
    for (let i = 0; i < 400; i++) {
      const candidate: TileKey = {
        level: PLANT_TILE_LEVEL,
        ts: 3_000_000_000 + i * 17,
        tu: (i % 9) - 4,
      };
      if (placePlants(ctx, candidate).count >= 20) {
        highKey = candidate;
        break;
      }
    }
    if (!highKey) throw new Error('expected populated high-index tile on great ring');

    const tile = placePlants(ctx, highKey);
    expect(tile.key.ts).toBe(highKey.ts);
    expect(tile.key.ts).toBeGreaterThan(0x7fff_ffff);
    expect(tile.count).toBeGreaterThanOrEqual(20);

    const allSp = plantSpecies();
    for (let i = 0; i < tile.count; i++) {
      const base = i * PLANT_INSTANCE_FLOATS;
      const ds = tile.instances[base + PLANT_FIELD.ds] as number;
      const du = tile.instances[base + PLANT_FIELD.du] as number;
      const hInst = tile.instances[base + PLANT_FIELD.h] as number;
      const spIdx = tile.instances[base + PLANT_FIELD.species] as number;
      const pos = posFromInstance(ctx, highKey, ds, du);
      const exactH = heightAt(ctx, pos.ts0, pos.s, pos.u);
      expect(hInst).toBeLessThanOrEqual(Math.fround(exactH));
      expect(hInst).toBeGreaterThanOrEqual(Math.fround(exactH - 0.75));
      expect(hInst).toBeGreaterThan(ctx.waterLevelM);
      const mat = materialAt(ctx, pos.ts0, pos.s, pos.u);
      expect(allSp[spIdx]?.materials).toContain(ctx.materialsById[mat]?.key ?? '');
    }

    const wrapped = placePlants(ctx, { ...highKey, ts: highKey.ts + count2 });
    expect(wrapped.key.ts).toBe(highKey.ts);
    expect(new Uint8Array(wrapped.instances.buffer)).toEqual(new Uint8Array(tile.instances.buffer));
  });

  it('prevents a blocked mid-rank candidate from deleting higher-rank trees in the same 4 m cell', () => {
    const { spec } = ringSpecFromName('place-cell-suppress', presets.small);
    const baseCtx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
    let key: { level: typeof PLANT_TILE_LEVEL; ts: number; tu: number } | undefined;
    for (let i = 0; i < 400; i++) {
      const cand = {
        level: PLANT_TILE_LEVEL as typeof PLANT_TILE_LEVEL,
        ts: floorMod(i * 17, count2),
        tu: (i % 13) - 6,
      };
      const t = placePlants(baseCtx, cand);
      if (t.count >= 1 && t.count <= 40) {
        key = cand;
        break;
      }
    }
    if (!key) {
      throw new Error('Could not find sparse forested tile (1..40 trees) on presets.small');
    }
    const allSp = plantSpecies();

    // Saturate all tree species so many 4 m cells receive >= 3 surviving candidates and test
    // whether an intermediate-rank blocked candidate ever breaks a lower+higher pair (>= 0.5 m).
    const testCtx = ringContext(spec);
    const pctx = getPlantContext(testCtx);
    const baseCellS = floorMod(key.ts, count2) * PLANT_CELLS_PER_TILE;
    const baseCellU = key.tu * PLANT_CELLS_PER_TILE;
    const boosted = [...pctx.treeIndices];
    for (const si of boosted) {
      const sp = pctx.species[si] as {
        densityPerM2: number;
        maxCellProb: number;
        allowedProv: Uint8Array;
      };
      sp.densityPerM2 = 1.0;
      sp.maxCellProb = 16.0;
      sp.allowedProv.fill(1);
    }
    const multiTile = placePlants(testCtx, key);
    expect(multiTile.count).toBeLessThan(PLANT_TILE_CAP);

    // Every emitted pair in the same 4 m cell must remain >= 0.5 m apart, and adding a species
    // whose candidate is blocked by a lower-rank tree cannot remove a 3rd tree >= 0.5 m away.
    const byCell = new Map<number, Array<{ ds: number; du: number; sp: number; rank: number }>>();
    for (let i = 0; i < multiTile.count; i++) {
      const base = i * PLANT_INSTANCE_FLOATS;
      const ds = multiTile.instances[base + PLANT_FIELD.ds] as number;
      const du = multiTile.instances[base + PLANT_FIELD.du] as number;
      const spIdx = multiTile.instances[base + PLANT_FIELD.species] as number;
      const cx = Math.floor(ds / PLANT_CELL_SIZE_M);
      const cy = Math.floor(du / PLANT_CELL_SIZE_M);
      const cellIdx = cy * PLANT_CELLS_PER_TILE + cx;
      const rank = hash3(pctx.placeSeed, (baseCellS + cx) | 0, baseCellU + cy, spIdx) >>> 0;
      const list = byCell.get(cellIdx) ?? [];
      for (const prev of list) {
        const d2 = (ds - prev.ds) ** 2 + (du - prev.du) ** 2;
        expect(d2).toBeGreaterThanOrEqual(0.25 - 1e-6);
        expect(rank).toBeGreaterThanOrEqual(prev.rank);
      }
      list.push({ ds, du, sp: spIdx, rank });
      byCell.set(cellIdx, list);
    }

    // Also isolate single-species placements to collect all valid candidates per cell, locate
    // an actual 3-candidate chain `A (low rank) <-[<0.5 m]- C (mid rank) -[<0.5 m]-> B (high rank)`
    // with `dist(A, B) >= 0.5 m`, and assert BOTH A and B survive together in `multiTile`.
    const singleSurvivorsByCell = new Map<
      number,
      Array<{ ds: number; du: number; sp: number; rank: number }>
    >();
    for (const targetSp of boosted) {
      const isoCtx = ringContext(spec);
      const isoPctx = getPlantContext(isoCtx);
      for (const si of isoPctx.treeIndices) {
        const sp = isoPctx.species[si] as {
          densityPerM2: number;
          maxCellProb: number;
          allowedProv: Uint8Array;
        };
        if (si === targetSp) {
          sp.densityPerM2 = 1.0;
          sp.maxCellProb = 16.0;
          sp.allowedProv.fill(1);
        } else {
          sp.densityPerM2 = 0;
          sp.maxCellProb = 0;
        }
      }
      const solo = placePlants(isoCtx, key);
      for (let i = 0; i < solo.count; i++) {
        const base = i * PLANT_INSTANCE_FLOATS;
        const ds = solo.instances[base + PLANT_FIELD.ds] as number;
        const du = solo.instances[base + PLANT_FIELD.du] as number;
        const spIdx = solo.instances[base + PLANT_FIELD.species] as number;
        const cx = Math.floor(ds / PLANT_CELL_SIZE_M);
        const cy = Math.floor(du / PLANT_CELL_SIZE_M);
        const cellIdx = cy * PLANT_CELLS_PER_TILE + cx;
        const rank = hash3(pctx.placeSeed, (baseCellS + cx) | 0, baseCellU + cy, spIdx) >>> 0;
        const list = singleSurvivorsByCell.get(cellIdx) ?? [];
        list.push({ ds, du, sp: spIdx, rank });
        singleSurvivorsByCell.set(cellIdx, list);
      }
    }

    const multiSet = new Set<string>();
    for (let i = 0; i < multiTile.count; i++) {
      const base = i * PLANT_INSTANCE_FLOATS;
      multiSet.add(
        `${multiTile.instances[base + PLANT_FIELD.ds]},${multiTile.instances[base + PLANT_FIELD.du]},${multiTile.instances[base + PLANT_FIELD.species]}`,
      );
    }

    let chainCellsVerified = 0;
    for (const cands of singleSurvivorsByCell.values()) {
      if (cands.length < 3) continue;
      cands.sort((x, y) => x.rank - y.rank || x.sp - y.sp);
      const winners: typeof cands = [];
      for (const cand of cands) {
        if (winners.every((w) => (cand.ds - w.ds) ** 2 + (cand.du - w.du) ** 2 >= 0.25)) {
          winners.push(cand);
        }
      }
      for (let m = 0; m < cands.length; m++) {
        const mid = cands[m];
        if (!mid || winners.includes(mid)) continue;
        const blockedHigh = winners.find(
          (w) =>
            w.rank > mid.rank &&
            w.sp < mid.sp &&
            (mid.ds - w.ds) ** 2 + (mid.du - w.du) ** 2 < 0.25,
        );
        const lowBlocker = winners.find(
          (w) =>
            w.rank < mid.rank &&
            w.sp < mid.sp &&
            (mid.ds - w.ds) ** 2 + (mid.du - w.du) ** 2 < 0.25,
        );
        if (blockedHigh && lowBlocker) {
          expect(multiSet.has(`${lowBlocker.ds},${lowBlocker.du},${lowBlocker.sp}`)).toBe(true);
          expect(multiSet.has(`${blockedHigh.ds},${blockedHigh.du},${blockedHigh.sp}`)).toBe(true);
          expect(multiSet.has(`${mid.ds},${mid.du},${mid.sp}`)).toBe(false);
          chainCellsVerified++;
        }
      }
    }
    expect(allSp.length).toBeGreaterThan(0);
    expect(chainCellsVerified).toBeGreaterThan(0);
  });

  it('exposes 4 m cell constant matching the 4,096 per-tile cap', () => {
    expect(PLANT_CELL_SIZE_M).toBe(4);
    expect(PLANT_TILE_EDGE_M).toBe(256);
  });

  it('embeds trunks slightly downward on steep slopes and convex ridges while keeping flat ground exact (#5432)', () => {
    const { spec } = ringSpecFromName('place-slope-embed', presets.tuned);
    const ctx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
    let flatVerified = 0;
    let slopeVerified = 0;

    for (let i = 0; i < 400 && (flatVerified < 20 || slopeVerified < 20); i++) {
      const key = {
        level: PLANT_TILE_LEVEL,
        ts: (i * 19) % count2,
        tu: (i % 9) - 4,
      };
      const tile = placePlants(ctx, key);
      for (let p = 0; p < tile.count; p++) {
        const base = p * PLANT_INSTANCE_FLOATS;
        const ds = tile.instances[base + PLANT_FIELD.ds] as number;
        const du = tile.instances[base + PLANT_FIELD.du] as number;
        const hInst = tile.instances[base + PLANT_FIELD.h] as number;
        const pos = posFromInstance(ctx, key, ds, du);
        const h = heightAt(ctx, pos.ts0, pos.s, pos.u);
        const hpS = heightAt(ctx, pos.ts0, pos.s + 1, pos.u);
        const hmS = heightAt(ctx, pos.ts0, pos.s - 1, pos.u);
        const hpU = heightAt(ctx, pos.ts0, pos.s, pos.u + 1);
        const hmU = heightAt(ctx, pos.ts0, pos.s, pos.u - 1);
        const dhds = (hpS - hmS) * 0.5;
        const dhdu = (hpU - hmU) * 0.5;
        const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
        const lapS = Math.max(0, h - (hpS + hmS) * 0.5);
        const lapU = Math.max(0, h - (hpU + hmU) * 0.5);
        const ridgeDrop = (lapS + lapU) * 0.5;

        if (slope <= 0.15 && ridgeDrop <= 0.05) {
          expect(hInst).toBe(Math.fround(h));
          flatVerified++;
        } else if (slope > 0.35 && h > ctx.waterLevelM + 2) {
          expect(hInst).toBeLessThan(Math.fround(h));
          expect(h - hInst).toBeGreaterThanOrEqual((slope - 0.15) * 0.45 - 1e-3);
          expect(h - hInst).toBeLessThanOrEqual(0.75 + 1e-3);
          slopeVerified++;
        }
      }
    }
    expect(flatVerified).toBeGreaterThan(0);
    expect(slopeVerified).toBeGreaterThan(0);
  });

  it('hydrates Pass-2 scalar scratch cleanly when runPass2BatchWasm falls back to null (#7011)', () => {
    const ctxPrior = ringContext({
      ...ringSpecFromName('place-prior-dirty', presets.tuned).spec,
      terrainVersion: 2,
    });
    const keyPrior = findForestedTile(ctxPrior, 40);
    const ctxTarget = ringContext(ringSpecFromName('place-fallback-target', presets.small).spec);
    const keyTarget = findForestedTile(ctxTarget, 40);

    const expected = placePlants(ctxTarget, keyTarget);
    expect(expected.count).toBeGreaterThan(0);

    // Dirty module-level Pass-1 -> Pass-2 scratch via a prior tile that uses the non-batch Pass-1 path.
    const v2Spy = vi.spyOn(pass2BatchRuntime, 'canUsePass2BatchV2').mockReturnValueOnce(false);
    const priorTile = placePlants(ctxPrior, keyPrior);
    expect(priorTile.count).toBeGreaterThan(0);
    v2Spy.mockRestore();

    // Now force runPass2BatchWasm to fall back to null after Pass 1 already skipped coordinate scratch.
    const batchSpy = vi.spyOn(pass2BatchRuntime, 'runPass2BatchWasm').mockReturnValueOnce(null);
    const actual = placePlants(ctxTarget, keyTarget);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    batchSpy.mockRestore();

    expect(actual.count).toBe(expected.count);
    expect(new Uint8Array(actual.instances.buffer)).toEqual(
      new Uint8Array(expected.instances.buffer),
    );
  });
});
