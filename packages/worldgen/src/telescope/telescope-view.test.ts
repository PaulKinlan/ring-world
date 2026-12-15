// Tests for `telescopeView` (idea G4, design 54): the arch telescope's picture fills the
// eyepiece, is centred on the aim, is the carved ground close in and the terrain function
// far out, and stays inside its time budget in a worker.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { evalBaseHeightNormalised, heightAt } from '../terrain/layers.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from '../water/carve/valley.ts';
import {
  TELESCOPE_COVER,
  TELESCOPE_VIEW_FINE_SIZE,
  TELESCOPE_VIEW_SIZE,
  type TelescopePlace,
  type TelescopeView,
  telescopeView,
} from './index.ts';
import { carveFineTelescopeBorder, carveFineTelescopeBorderWasm } from './view-carve.ts';
import { scrWasmBorder, scrWasmWater } from './view-carve-mask.ts';

const amber = ringContext(ringSpecFromName('amber-hollow', {}).spec);
const small = ringContext(ringSpecFromName('telescope-test', presets.small ?? {}).spec);

function texelAbsS(v: TelescopeView, i: number): number {
  const circ = v.tilesAround0 * TILE_BASE_M;
  return (v.origin.ts0 * TILE_BASE_M + v.origin.s + i * v.stepM) % circ;
}

describe('telescopeView', () => {
  it('is centred on the place asked for and exactly as wide as asked, far out', () => {
    const centre = { ts0: 9_000_000, s: 17.5, u: 1_234_567 };
    const v = telescopeView(amber, centre, 2_000_000, 0);
    expect(v.size).toBe(TELESCOPE_VIEW_SIZE);
    expect(v.carved).toBe(false);
    expect(v.widthM).toBeCloseTo(2_000_000, 3);
    expect(v.stepM).toBeCloseTo(2_000_000 / 256, 6);
    // The picture's middle (between texels 127 and 128) is the asked place.
    const mid = (texelAbsS(v, 127) + texelAbsS(v, 128)) / 2;
    expect(mid).toBeCloseTo(centre.ts0 * TILE_BASE_M + centre.s, 0);
    expect(v.origin.u + 127.5 * v.stepM).toBeCloseTo(centre.u, 3);
    expect(v.heights).toHaveLength(256 * 256);
    expect(v.albedo).toHaveLength(256 * 256 * 4);
  });

  it('close in is the carved ground itself, texel for texel', () => {
    const centre = { ts0: 9_000_000, s: 3, u: 40_000 };
    const v = telescopeView(amber, centre, 4_000, 0);
    expect(v.size).toBe(TELESCOPE_VIEW_FINE_SIZE);
    expect(v.carved).toBe(true);
    for (const [i, j] of [
      [0, 0],
      [64, 64],
      [127, 3],
      [10, 120],
    ] as const) {
      const abs = texelAbsS(v, i);
      const ts0 = Math.floor(abs / TILE_BASE_M);
      const h = heightAt(amber, ts0, abs - ts0 * TILE_BASE_M, v.origin.u + j * v.stepM);
      expect(v.heights[j * v.size + i]).toBeCloseTo(h, 2);
    }
  });

  it('shows where the ring ends as off the ring', () => {
    const edge = small.halfWidthM;
    const v = telescopeView(small, { ts0: 100, s: 0, u: edge }, small.halfWidthM, 0);
    expect(v.cover[0]).not.toBe(TELESCOPE_COVER.offRing);
    expect(v.cover[(v.size - 1) * v.size]).toBe(TELESCOPE_COVER.offRing);
  });

  it('gives the same picture for the same request', () => {
    const c = { ts0: 5_000_000, s: 1, u: -300_000 };
    const a = telescopeView(amber, c, 500_000, 100);
    const b = telescopeView(amber, c, 500_000, 100);
    expect(b.heights).toEqual(a.heights);
    expect(b.albedo).toEqual(a.albedo);
    expect(b.cloud).toEqual(a.cloud);
  });

  it('is quick enough for a worker: far views well under a quarter second', async () => {
    let k = 0;
    const budget = await measureBudget(
      () => {
        k++;
        return telescopeView(
          amber,
          { ts0: 1_000_000 + k * 7_919_000, s: 0, u: (k % 4) * 100_000 },
          900_000,
          0,
        ).size;
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    // Real budget: about 100 ms a far view in a worker; Rule-9 CI guard 10x would be 1 s, kept at 250 ms normalised.
    expect(budget.normalisedMs).toBeLessThan(250);
  });

  it('carveFineTelescopeBorder matches per-texel carveInSet bit-for-bit (0 ULP) across presets, lakes, rivers, seams & rims (#6153)', () => {
    const N = TELESCOPE_VIEW_FINE_SIZE;
    const W = N + 2;
    const cases: [string, TelescopePlace, number][] = [
      ['small', { ts0: 50_000, s: 120, u: 0 }, 4_000],
      ['small', { ts0: 0, s: 1, u: 0 }, 60],
      ['small', { ts0: 100, s: 0, u: small.halfWidthM }, 4_000],
      ['small', { ts0: 100, s: 0, u: -small.halfWidthM }, 4_000],
      ['small', { ts0: 12_345, s: 64, u: 1_500 }, 2_000],
      ['amber-hollow', { ts0: 9_000_000, s: 3, u: 40_000 }, 4_000],
      ['bishop', { ts0: 50_000, s: 120, u: 0 }, 4_000],
      ['orbital', { ts0: 250_000, s: 80, u: 12_000 }, 4_000],
      ['tuned', { ts0: 500_000, s: 120, u: 0 }, 4_000],
      ['great', { ts0: 1_000_000, s: 50, u: -200_000 }, 4_000],
    ];

    const colSAbs = new Float64Array(W);
    const rowU = new Float64Array(W);
    const rowValid = new Uint8Array(W);
    const baseBorder = new Float64Array(W * W);
    const fastBorder = new Float64Array(W * W);
    const fastWater = new Uint8Array(W * W);
    const refBorder = new Float64Array(W * W);
    const refWater = new Uint8Array(W * W);
    const fastBits = new BigUint64Array(fastBorder.buffer);
    const refBits = new BigUint64Array(refBorder.buffer);
    const set = createCarveSet();
    const info = emptyWaterInfo();

    for (const [preset, centre, widthM] of cases) {
      const ctx =
        preset === 'amber-hollow'
          ? amber
          : preset === 'small'
            ? small
            : ringContext(ringSpecFromName('amber-hollow', presets[preset] ?? {}).spec);
      const circM = ctx.tilesAround0 * TILE_BASE_M;
      const step = widthM / N;
      const centreAbs = floorMod(centre.ts0 * TILE_BASE_M + centre.s, circM);
      const s0 = centreAbs + (0.5 - N / 2) * step;
      const u0 = centre.u + (0.5 - N / 2) * step;
      const limit = ctx.halfWidthM + step;

      for (let c = 0; c < W; c++) {
        const sAbs = floorMod(s0 + (c - 1) * step, circM);
        let ts0 = Math.floor(sAbs / TILE_BASE_M);
        if (ts0 >= ctx.tilesAround0) ts0 = 0;
        const sRem = sAbs - ts0 * TILE_BASE_M;
        colSAbs[c] = ts0 * TILE_BASE_M + sRem;
      }
      for (let r = 0; r < W; r++) {
        const u = u0 + (r - 1) * step;
        if (u <= limit && u >= -limit) {
          rowValid[r] = 1;
          rowU[r] = Math.max(-ctx.halfWidthM, Math.min(ctx.halfWidthM, u));
        } else {
          rowValid[r] = 0;
          rowU[r] = 0;
        }
      }
      for (let r = 0; r < W; r++) {
        if (rowValid[r] === 0) {
          baseBorder.fill(0, r * W, (r + 1) * W);
          continue;
        }
        const uc = rowU[r] as number;
        for (let c = 0; c < W; c++) {
          const sAbs = colSAbs[c] as number;
          const ts0 = Math.floor(sAbs / TILE_BASE_M);
          baseBorder[r * W + c] = evalBaseHeightNormalised(
            ctx,
            ts0,
            sAbs - ts0 * TILE_BASE_M,
            uc,
            TERRAIN_OCTAVES,
          );
        }
      }

      fastBorder.set(baseBorder);
      refBorder.set(baseBorder);
      fastWater.fill(99);
      refWater.fill(99);

      const halfS = (N / 2 + 2) * step;
      const uMin = Math.max(-ctx.halfWidthM, u0 - step);
      const uMax = Math.min(ctx.halfWidthM, u0 + (N + 1) * step);
      gatherRegion(ctx, centreAbs, halfS, uMin, uMax, set);

      carveFineTelescopeBorder(ctx, set, W, colSAbs, rowU, rowValid, fastBorder, fastWater);

      for (let r = 0; r < W; r++) {
        const row = r * W;
        if (rowValid[r] === 0) {
          refWater.fill(0, row, row + W);
          continue;
        }
        const uc = rowU[r] as number;
        for (let c = 0; c < W; c++) {
          refBorder[row + c] = carveInSet(
            set,
            colSAbs[c] as number,
            uc,
            refBorder[row + c] as number,
            true,
            info,
          );
          refWater[row + c] = info.kind;
        }
      }

      for (let i = 0; i < W * W; i++) {
        expect(fastBits[i], `${preset} width=${widthM} idx=${i} height bits`).toBe(refBits[i]);
        expect(fastWater[i], `${preset} width=${widthM} idx=${i} water kind`).toBe(refWater[i]);
      }

      const wasmBorderCopy = new Float64Array(baseBorder);
      const wasmWaterCopy = new Uint8Array(W * W).fill(99);
      const usedWasm = carveFineTelescopeBorderWasm(
        ctx,
        set,
        W,
        s0,
        u0,
        step,
        colSAbs,
        rowU,
        rowValid,
        wasmBorderCopy,
        wasmWaterCopy,
      );
      if (usedWasm) {
        for (let i = 0; i < W * W; i++) {
          expect(
            Math.fround(scrWasmBorder[i] as number),
            `${preset} width=${widthM} idx=${i} wasm f32 height`,
          ).toBe(Math.fround(refBorder[i] as number));
          expect(scrWasmWater[i], `${preset} width=${widthM} idx=${i} wasm water kind`).toBe(
            refWater[i],
          );
        }
      } else {
        for (let i = 0; i < W * W; i++) {
          expect(wasmBorderCopy[i], `${preset} width=${widthM} idx=${i} fallback height`).toBe(
            refBorder[i],
          );
          expect(wasmWaterCopy[i], `${preset} width=${widthM} idx=${i} fallback water kind`).toBe(
            refWater[i],
          );
        }
      }
    }
  });
});
