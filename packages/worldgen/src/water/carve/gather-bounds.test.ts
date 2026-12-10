// Bit-exact parity, off-ring zero-build, and Rule-9 CPU budget tests for O(1) province lattice
// bounds pre-filtering in `gatherRegion` (`water/carve/valley.ts` + `water/network/tree.ts`).
import { floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { hash2 } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import { generateTile } from '../../terrain/tile.ts';
import {
  PROVINCE_ROW_MAX,
  PROVINCE_ROW_MIN,
  provinceIdOf,
  unitS,
  unitU,
} from '../network/province.ts';
import {
  latticeCellM,
  type ProvinceLatticeBounds,
  provinceLatticeBoundsInto,
} from '../network/tree.ts';
import { clearProvinceCarveCache, gatherRadiusM, provinceCarve } from './prepare.ts';
import { createCarveSet, gatherRegion } from './valley.ts';

const JITTER_SCALE = 0.5 / 1024;

/** Pre-optimization reference: builds `provinceCarve` for every Voronoi candidate before filtering. */
function gatherRegionRefIds(
  ctx: RingContext,
  sMid: number,
  halfS: number,
  u0: number,
  u1: number,
): number[] {
  const C = ctx.spec.circumferenceM;
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const minUnit = Math.min(Ls, Lu);
  const halfU = (u1 - u0) * 0.5;
  const uMid = u0 + halfU;
  const rUnits = (Math.sqrt(halfS * halfS + halfU * halfU) + gatherRadiusM(ctx)) / minUnit;
  const x = floorMod(sMid, C) / Ls;
  const half = ctx.halfWidthM;
  const y = (uMid < -half ? -half : Math.min(uMid, half)) / Lu;
  const k = 1 + Math.ceil(rUnits);
  const ix = Math.floor(x);
  const iy = Math.floor(y);

  const sxA: number[] = [];
  const syA: number[] = [];
  const sidA: number[] = [];
  let best = Number.POSITIVE_INFINITY;
  let ai = -1;
  for (let cy = iy - k; cy <= iy + k; cy++) {
    if (cy < PROVINCE_ROW_MIN || cy > PROVINCE_ROW_MAX) continue;
    for (let cx = ix - k; cx <= ix + k; cx++) {
      const wx = floorMod(cx, ctx.provincePeriodS);
      const h = hash2(ctx.provinceSeed, wx, cy);
      const sx = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
      const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
      const d2 = (x - sx) * (x - sx) + (y - sy) * (y - sy);
      if (d2 < best) {
        best = d2;
        ai = sxA.length;
      }
      sxA.push(sx);
      syA.push(sy);
      sidA.push(provinceIdOf(wx, cy));
    }
  }
  if (ai < 0) return [];
  const ax = sxA[ai] as number;
  const ay = syA[ai] as number;
  const cands: number[] = [];
  for (let i = 0; i < sxA.length; i++) {
    if (i !== ai) {
      const bx = sxA[i] as number;
      const by = syA[i] as number;
      const ab = Math.hypot(bx - ax, by - ay);
      if (ab === 0) continue;
      if (((x - bx) * (x - bx) + (y - by) * (y - by) - best) / (2 * ab) >= rUnits) continue;
    }
    const id = sidA[i] as number;
    if (!cands.includes(id)) cands.push(id);
  }
  cands.sort((a, b) => a - b);

  const kept: number[] = [];
  for (const id of cands) {
    const p = provinceCarve(ctx, id);
    let rs = sMid - p.originS;
    if (rs > (p.spanS + C) * 0.5) rs -= C;
    else if (rs < (p.spanS - C) * 0.5) rs += C;
    const cM = p.cellM;
    if (
      Math.floor((rs + halfS) / cM) < -1 ||
      Math.floor((rs - halfS) / cM) > p.nx ||
      Math.floor((u1 - p.originU) / cM) < -1 ||
      Math.floor((u0 - p.originU) / cM) > p.ny
    ) {
      continue;
    }
    kept.push(id);
  }
  return kept;
}

describe('water/carve/valley gatherRegion O(1) lattice-bounds pre-filter', () => {
  it('matches built ProvinceCarve lattice bounds bit-for-bit across all rows on small & bishop rings', () => {
    const scratch: ProvinceLatticeBounds = {
      originS: 0,
      originU: 0,
      nx: 0,
      ny: 0,
      cellM: 0,
      spanS: 0,
    };

    for (const presetName of ['small', 'bishop'] as const) {
      const ctx = ringContext(ringSpecFromName('amber-hollow', presets[presetName]).spec);
      const half = ctx.halfWidthM;
      const cM = latticeCellM(ctx);
      const minOriginU = Math.floor(-half / cM) * cM;
      const maxEndU = Math.ceil(half / cM) * cM;

      for (const col of [0, Math.floor(ctx.provincePeriodS / 3), ctx.provincePeriodS - 1]) {
        for (let row = PROVINCE_ROW_MIN; row <= PROVINCE_ROW_MAX; row++) {
          const id = provinceIdOf(col, row);
          const b = provinceLatticeBoundsInto(ctx, id, scratch);
          const p = provinceCarve(ctx, id);
          expect(Object.is(b.originS, p.originS), `${presetName}#${id} originS`).toBe(true);
          expect(Object.is(b.originU, p.originU), `${presetName}#${id} originU`).toBe(true);
          expect(Object.is(b.nx, p.nx), `${presetName}#${id} nx`).toBe(true);
          expect(Object.is(b.ny, p.ny), `${presetName}#${id} ny`).toBe(true);
          expect(Object.is(b.cellM, p.cellM), `${presetName}#${id} cellM`).toBe(true);
          expect(Object.is(b.spanS, p.spanS), `${presetName}#${id} spanS`).toBe(true);
          // Verify ring-wide u fast-exit invariant holds strictly for every province row.
          expect(b.originU).toBeGreaterThanOrEqual(minOriginU);
          expect(b.originU + b.ny * b.cellM).toBeLessThanOrEqual(maxEndU);
        }
      }
    }
  });

  it('returns the exact same sorted province ids as the unpruned reference across L0..L12, wrap seams, rims, and off-ring tiles', () => {
    const set = createCarveSet();
    for (const presetName of ['small', 'bishop'] as const) {
      const ctx = ringContext(ringSpecFromName('amber-hollow', presets[presetName]).spec);
      const half = ctx.halfWidthM;
      const cM = latticeCellM(ctx);

      // Edge-hugging u bands near -half - cM, -half, +half, +half + cM, plus wrap seam s = 0.
      const probes: Array<[number, number, number, number]> = [
        [0, 16_384, -half - 3 * cM, -half - 1.5 * cM],
        [0, 16_384, -half - 1.5 * cM, -half - 0.5 * cM],
        [ctx.spec.circumferenceM - 1_024, 32_768, -half - cM, -half + 2 * cM],
        [ctx.spec.circumferenceM * 0.5, 65_536, half - 2 * cM, half + cM],
        [100_000, 65_536, half + 0.5 * cM, half + 1.5 * cM],
        [100_000, 65_536, half + 1.5 * cM, half + 3 * cM],
      ];

      // Multi-level tile sweeps including off-ring L10/L12 tiles.
      for (const level of [0, 8, 10, 12]) {
        const step = 1 << level;
        const tilesAround = Math.max(1, Math.floor(ctx.tilesAround0 / step));
        for (let i = 0; i < 6; i++) {
          const ts = (i * 19 + 1) % tilesAround;
          const tu = (i % 5) - 2;
          probes.push([
            ts * step * 64 + 32 * step,
            33 * step,
            (tu * 64 - 1) * step,
            (tu * 64 + 65) * step,
          ]);
        }
      }

      for (const [sMid, halfS, u0, u1] of probes) {
        gatherRegion(ctx, sMid, halfS, u0, u1, set);
        const got = set.provinces.map((p) => p.provinceId);
        const want = gatherRegionRefIds(ctx, sMid, halfS, u0, u1);
        expect(got, `${presetName} s=${sMid} u=[${u0},${u1}]`).toEqual(want);
      }
    }
  });

  it('skips off-ring L12 province builds and eliminates LRU cache thrashing on small-ring L12 sweeps (Rule-9 budget)', async () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.small).spec);
    const step = 1 << 12;
    const tilesAround = Math.floor(ctx.tilesAround0 / step);
    const set = createCarveSet();

    // 1. Off-ring L12 tiles on a completely cold cache must return 0 provinces with zero tree builds.
    clearProvinceCarveCache(ctx);
    const offRing = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) {
          const ts = (i * 5) % tilesAround;
          const tu = i % 2 === 0 ? -2 : 1;
          gatherRegion(
            ctx,
            ts * step * 64 + 32 * step,
            33 * step,
            (tu * 64 - 1) * step,
            (tu * 64 + 65) * step,
            set,
          );
          if (set.provinces.length !== 0) {
            throw new Error(`expected 0 provinces off-ring, got ${set.provinces.length}`);
          }
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    // Real budget: < 0.05 ms for 20 off-ring gathers; 10x CI cap: 0.50 ms.
    expect(offRing.normalisedMs).toBeLessThan(0.5);

    // 2. Mixed 10-tile L12 sweep (tu in [-2..2]): previously thrashed MAX_PREPARED=192 (~126 ms/tile warm).
    const keys = Array.from({ length: 10 }, (_, i) => ({
      level: 12 as const,
      ts: (i * 37 + 11) % tilesAround,
      tu: (i % 5) - 2,
    }));
    clearProvinceCarveCache(ctx);
    for (const k of keys) generateTile(ctx, k); // warm

    const warmL12 = await measureBudget(
      () => {
        for (const k of keys) generateTile(ctx, k);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTileNorm = warmL12.normalisedMs / keys.length;
    console.log(
      `[worldgen small L12] offRing20=${offRing.ms.toFixed(4)} ms (norm=${offRing.normalisedMs.toFixed(4)} ms) | warmGenTile10=${(warmL12.ms / keys.length).toFixed(3)} ms/tile (norm=${perTileNorm.toFixed(3)} ms/tile, factor=${warmL12.runnerFactor.toFixed(2)})`,
    );
    // Real budget: <= 3.0 ms/tile warm on small L12 (was ~126 ms/tile thrashing!); 10x CI cap: 30 ms/tile.
    expect(perTileNorm).toBeLessThan(30);
  });
});
