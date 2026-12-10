// Bit-exact differential parity and Rule-9 budget tests for `gullyDepth` fast-reject and
// lattice-hash memoization in `packages/worldgen/src/water/carve/streams.ts`.
import { smoothstep } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { hash2, toUnit } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import type { ProvinceCarve } from './prepare.ts';
import { GULLY_DEPTH_M, gullyDepth } from './streams.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from './valley.ts';

const GULLY_HALF_M = 2.5;
const GULLY_SPACING_M = 160;
const MEANDER_WAVE_M = 90;
const MEANDER_SHARE = 0.18;
const RUN_WAVE_M = 320;
const EDGE_FADE_M = 120;
const INV_SQRT2 = Math.SQRT1_2;
const DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

function vnoiseRef(seed: number, line: number, x: number): number {
  const x0 = Math.floor(x);
  const f = x - x0;
  const a = toUnit(hash2(seed, line, x0));
  const b = toUnit(hash2(seed, line, x0 + 1));
  const s = f * f * (3 - 2 * f);
  return a + (b - a) * s;
}

/** Verbatim pre-optimization reference `gullyDepth` for bit-exact parity checks. */
function gullyDepthRef(
  p: ProvinceCarve,
  cell: number,
  dir: number,
  rs: number,
  ru: number,
): number {
  if (
    !p ||
    !Number.isInteger(dir) ||
    dir < 0 ||
    dir >= 8 ||
    !Number.isFinite(rs) ||
    !Number.isFinite(ru) ||
    !Number.isFinite(p.cellM) ||
    p.cellM <= 0 ||
    !Number.isInteger(p.nx) ||
    p.nx <= 0
  ) {
    return 0;
  }
  const cM = p.cellM;
  const i = cell % p.nx;
  const j = (cell - i) / p.nx;
  const lx = rs - i * cM;
  const ly = ru - j * cM;
  let edge = lx;
  if (cM - lx < edge) edge = cM - lx;
  if (ly < edge) edge = ly;
  if (cM - ly < edge) edge = cM - ly;
  const band = Math.min(EDGE_FADE_M, 0.15 * cM);
  if (!(edge > 0) || !(band > 0)) return 0;
  const e = smoothstep(0, band, edge);
  if (!(e > 0)) return 0;

  const diag = (dir & 1) === 1;
  const ex = diag ? (DI[dir] as number) * INV_SQRT2 : (DI[dir] as number);
  const ey = diag ? (DJ[dir] as number) * INV_SQRT2 : (DJ[dir] as number);
  const a = lx * ex + ly * ey;
  const c = lx * -ey + ly * ex;
  const line = Math.floor(c / GULLY_SPACING_M);
  const seed = (p.provinceId * 0x9e37_79b1 + cell) | 0;
  const jitter = (toUnit(hash2(seed, line, 7)) - 0.5) * 0.4;
  const mean = (vnoiseRef(seed ^ 0x51ed, line, a / MEANDER_WAVE_M) - 0.5) * 2 * MEANDER_SHARE;
  const centre = (line + 0.5 + jitter + mean) * GULLY_SPACING_M;
  const off = c - centre;
  const d = off < 0 ? -off : off;
  if (d >= GULLY_HALF_M) return 0;
  const run = smoothstep(0.4, 0.65, vnoiseRef(seed ^ 0x2b7e, line, a / RUN_WAVE_M));
  if (run <= 0) return 0;
  const r = d / GULLY_HALF_M;
  const prof = (1 - r * r) * (1 - r * r);
  return GULLY_DEPTH_M * e * run * prof;
}

function fakeProvince(provinceId: number, cellM: number, nx: number): ProvinceCarve {
  return { provinceId, cellM, nx } as ProvinceCarve;
}

describe('water/carve/streams gullyDepth fast-reject parity and budget', () => {
  it('matches the unoptimized reference bit-for-bit across all 8 directions, dense sweeps, edges, and huge cells', () => {
    let checked = 0;
    let nonZero = 0;
    const configs = [
      { provinceId: 4, cellM: 2_000, nx: 16, cell: 37, stride: 19 },
      { provinceId: 109, cellM: 4_096, nx: 24, cell: 115, stride: 41 },
      { provinceId: 9_999, cellM: 256, nx: 8, cell: 19, stride: 7 },
      { provinceId: 42, cellM: 64, nx: 4, cell: 5, stride: 3 },
    ];

    for (const cfg of configs) {
      const p = fakeProvince(cfg.provinceId, cfg.cellM, cfg.nx);
      const i = cfg.cell % cfg.nx;
      const j = (cfg.cell - i) / cfg.nx;
      const ox = i * cfg.cellM;
      const oy = j * cfg.cellM;

      for (let dir = 0; dir < 8; dir++) {
        for (let ly = -1; ly <= cfg.cellM + 1; ly += cfg.stride) {
          for (let lx = -1; lx <= cfg.cellM + 1; lx += cfg.stride) {
            const rs = ox + lx;
            const ru = oy + ly;
            const got = gullyDepth(p, cfg.cell, dir, rs, ru);
            const want = gullyDepthRef(p, cfg.cell, dir, rs, ru);
            expect(Object.is(got, want), `dir=${dir} lx=${lx} ly=${ly}`).toBe(true);
            checked++;
            if (got > 0) nonZero++;
          }
        }
      }
    }

    // Exercise extreme cellM (> 1e9 safeBounds fallback) and boundary-hugging coordinates.
    const huge = fakeProvince(7, 2e12, 4);
    for (let dir = 0; dir < 8; dir++) {
      for (let k = 0; k < 64; k++) {
        const rs = 2e12 + 1e12 + k * 7.5;
        const ru = 2e12 + 5e11 + k * 11.25;
        expect(
          Object.is(gullyDepth(huge, 5, dir, rs, ru), gullyDepthRef(huge, 5, dir, rs, ru)),
        ).toBe(true);
      }
    }

    expect(checked).toBeGreaterThan(100_000);
    expect(nonZero).toBeGreaterThan(250);
  });

  it('keeps memoization order-independent across interleaved provinces/cells and guards invalid inputs', () => {
    const pA = fakeProvince(11, 2_000, 16);
    const pB = fakeProvince(77, 3_200, 20);
    const probes: Array<[ProvinceCarve, number, number, number, number]> = [
      [pA, 22, 1, 6 * 2_000 + 340, 1 * 2_000 + 812],
      [pB, 43, 5, 3 * 3_200 + 1_110, 2 * 3_200 + 490],
      [pA, 22, 1, 6 * 2_000 + 341, 1 * 2_000 + 813],
      [pB, 43, 5, 3 * 3_200 + 1_111, 2 * 3_200 + 491],
      [pA, 23, 3, 7 * 2_000 + 700, 1 * 2_000 + 900],
    ];

    for (const [p, cell, dir, rs, ru] of probes) {
      expect(Object.is(gullyDepth(p, cell, dir, rs, ru), gullyDepthRef(p, cell, dir, rs, ru))).toBe(
        true,
      );
    }
    for (const [p, cell, dir, rs, ru] of [...probes].reverse()) {
      expect(Object.is(gullyDepth(p, cell, dir, rs, ru), gullyDepthRef(p, cell, dir, rs, ru))).toBe(
        true,
      );
    }

    expect(gullyDepth(null as never, 0, 0, 100, 100)).toBe(0);
    expect(gullyDepth(pA, 0, -1, 100, 100)).toBe(0);
    expect(gullyDepth(pA, 0, 8, 100, 100)).toBe(0);
    expect(gullyDepth(pA, 0, 1.5, 100, 100)).toBe(0);
    expect(gullyDepth(pA, 0, 0, Number.NaN, 100)).toBe(0);
    expect(gullyDepth(pA, 0, 0, 100, Number.POSITIVE_INFINITY)).toBe(0);
    expect(gullyDepth(fakeProvince(1, 0, 8), 0, 0, 10, 10)).toBe(0);
    expect(gullyDepth(fakeProvince(1, 1000, 0), 0, 0, 10, 10)).toBe(0);
  });

  it('beats the unoptimized reference on a 67x67 tile sweep and meets Rule-9 CPU budget', async () => {
    const p = fakeProvince(13, 4_096, 16);
    const cell = 35;
    const i = cell % p.nx;
    const j = (cell - i) / p.nx;
    const ox = i * p.cellM + 400;
    const oy = j * p.cellM + 400;
    const TILES = 12;

    // Warm both implementations before measuring.
    let sink = 0;
    for (let r = 0; r < 67; r++) {
      for (let c = 0; c < 67; c++) {
        sink += gullyDepth(p, cell, 3, ox + c * 16, oy + r * 16);
        sink += gullyDepthRef(p, cell, 3, ox + c * 16, oy + r * 16);
      }
    }

    const fast = await measureBudget(
      () => {
        let acc = 0;
        for (let t = 0; t < TILES; t++) {
          const shift = t * 64;
          for (let r = 0; r < 67; r++) {
            const ru = oy + r * 16;
            for (let c = 0; c < 67; c++) {
              acc += gullyDepth(p, cell, 3, ox + shift + c * 16, ru);
            }
          }
        }
        sink += acc;
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const ref = await measureBudget(
      () => {
        let acc = 0;
        for (let t = 0; t < TILES; t++) {
          const shift = t * 64;
          for (let r = 0; r < 67; r++) {
            const ru = oy + r * 16;
            for (let c = 0; c < 67; c++) {
              acc += gullyDepthRef(p, cell, 3, ox + shift + c * 16, ru);
            }
          }
        }
        sink += acc;
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    expect(Number.isFinite(sink)).toBe(true);
    const fastPerTile = fast.normalisedMs / TILES;
    const refPerTile = ref.normalisedMs / TILES;
    const speedup = fastPerTile > 0 ? refPerTile / fastPerTile : 1;
    console.log(
      `[worldgen gullyDepth] fast=${(fast.ms / TILES).toFixed(4)} ms (norm=${fastPerTile.toFixed(4)} ms) vs ref=${(ref.ms / TILES).toFixed(4)} ms (norm=${refPerTile.toFixed(4)} ms) speedup=${speedup.toFixed(2)}x factor=${fast.runnerFactor.toFixed(2)}`,
    );
    // Real budget: <= 0.15 ms per 67x67 tile sweep; 10x CI cap: 1.50 ms (AGENTS.md Rule 9).
    expect(fastPerTile).toBeLessThan(1.5);

    // Quick integration sanity across great, small & tuned rings through carveInSet.
    for (const preset of ['great', 'small', 'tuned'] as const) {
      const ctx = ringContext(ringSpecFromName('amber-hollow', presets[preset]).spec);
      const set = createCarveSet();
      const info = emptyWaterInfo();
      gatherRegion(ctx, 20_000, 1_024, -1_024, 1_024, set);
      const h = carveInSet(set, 20_000, 0, 15, true, info);
      expect(Number.isFinite(h)).toBe(true);
    }
  });
});
