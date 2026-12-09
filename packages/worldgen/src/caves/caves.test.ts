import { deltaPosS, floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import {
  baseFoundationHeightAt,
  FOUNDATION_SHELL_MARGIN_M,
  foundationHeightAt,
} from '../volume/foundation.ts';
import { VOLUME_BAND_M } from '../volume/types.ts';
import { sampleEntranceCylinderAt } from './entrances.ts';
import {
  applyCavesToDensity,
  type CaveEntrance,
  type CaveKind,
  type CaveTheme,
  caveEntrancesNear,
  caveSampleInto,
  createCaveSample,
  NATURAL_CAVES_FLAG,
} from './index.ts';
import { caveSampleIntoTs, evalCaveColumnDensitiesInto } from './sdf.ts';
import {
  caveProfileForProvinceId,
  getCaveContext,
  normaliseCaveTS,
  type ProvinceCaveProfile,
  wrapCellCoord,
} from './types.ts';

// Pass-through terrain mock: identical to the real `heightAt` unless a hardening test installs
// an override to simulate a non-finite terrain probe inside entrance evaluation.
const terrainOverride = vi.hoisted(() => ({
  fn: null as null | ((real: number, ts0: number, s: number, u: number) => number),
}));
vi.mock('../terrain/layers.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../terrain/layers.ts')>();
  return {
    ...real,
    heightAt: (...args: Parameters<typeof real.heightAt>): number => {
      const h = real.heightAt(...args);
      const fn = terrainOverride.fn;
      return fn === null ? h : fn(h, args[1], args[2], args[3]);
    },
  };
});

// Captured on origin/main before the #1644 guards landed (valid inputs only).
const EXPECTED_VALID_DIGEST: Record<string, number> = {
  'small:samples': 1707399265,
  'small:entrances': 2019046538,
  'small:helpers': 366306366,
  'tuned:samples': 2115587464,
  'tuned:entrances': 3121364931,
  'tuned:helpers': 807203390,
  'great:samples': 925907173,
  'great:entrances': 1937465116,
  'great:helpers': 2694261140,
};

function horizontalDistSq(
  a: { ts0: number; s: number; u: number; h: number },
  b: { ts0: number; s: number; u: number; h: number },
  circumferenceM: number,
): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = a.u - b.u;
  return ds * ds + du * du;
}

describe('worldgen-caves geometry, invariants, and budgets', () => {
  it('exports the expected opt-in flag constant', () => {
    expect(NATURAL_CAVES_FLAG).toBe('natural-caves');
  });

  it('guarantees foundation inviolability across 5,000 points (1,250 columns x 4 depths) across all 5 ring classes', () => {
    const out = createCaveSample();
    const classNames = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;

    for (const preset of classNames) {
      const { spec } = ringSpecFromName(`cave-found-${preset}`, presets[preset]);
      const ctx = ringContext(spec);
      const halfSafeU = ctx.halfWidthM * 0.7;

      for (let i = 0; i < 250; i++) {
        // Deterministic pseudo-random spread across circumference, dry land, deep heights, and floor
        const ts0 = floorMod(
          Math.floor(i * 197 + (i % 7) * 0.13 * ctx.tilesAround0),
          ctx.tilesAround0,
        );
        const s = (i * 13.37) % TILE_BASE_M;
        const u = (((i * 29) % 200) / 100 - 1) * halfSafeU;
        const surfH = heightAt(ctx, ts0, s, u);
        const foundH = baseFoundationHeightAt(ctx, ts0, s, u, surfH);
        const floorH = foundH + FOUNDATION_SHELL_MARGIN_M;

        // Test exact floor boundary and below-floor depths
        for (const h of [floorH, floorH - 0.01, floorH - 4, floorH - 20]) {
          caveSampleInto(ctx, ts0, s, u, h, surfH, foundH, out);
          expect(out.carveM).toBe(0);
          expect(out.kind).toBe('none');
          const baseDensity = surfH - h;
          const d = applyCavesToDensity(baseDensity, out);
          expect(d).toBe(clamp(baseDensity, -VOLUME_BAND_M, VOLUME_BAND_M));
          if (baseDensity >= 0) {
            expect(d).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });

  it('preserves surface integrity (carveM === 0 for h >= surfaceH - 4 m outside caveEntrancesNear radii)', () => {
    const { spec } = ringSpecFromName('cave-surface-tuned', presets.tuned);
    const ctx = ringContext(spec);
    const out = createCaveSample();

    let checked = 0;
    let sawEntranceCarve = 0;
    for (let i = 0; i < 600; i++) {
      const ts0 = (i * 37) % ctx.tilesAround0;
      const s = (i * 17.5) % TILE_BASE_M;
      const u = (((i * 19) % 100) / 50 - 1) * ctx.halfWidthM * 0.5;
      const surfH = heightAt(ctx, ts0, s, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, s, u, surfH);
      const h = surfH - (i % 40) * 0.1; // [surfH - 3.9, surfH]
      const pos = { ts0, s, u, h };
      const entrances = caveEntrancesNear(ctx, pos, 64);
      const insideEntrance = entrances.some(
        (e) => dsqrt(horizontalDistSq(pos, e.pos, spec.circumferenceM)) <= e.radiusM,
      );
      caveSampleInto(ctx, ts0, s, u, h, surfH, foundH, out);
      if (!insideEntrance) {
        expect(out.carveM).toBe(0);
      } else if (out.carveM > 0) {
        sawEntranceCarve++;
      }
      checked++;
    }
    expect(checked).toBe(600);
    expect(sawEntranceCarve).toBeGreaterThanOrEqual(0);
  });

  it('carves tunnels, deep caverns, sinkholes/mouths, undercroft corridors, starwells, and flooded passages', () => {
    const { spec } = ringSpecFromName('cave-variety-tuned', presets.tuned);
    const ctx = ringContext(spec);
    const out = createCaveSample();

    const kindsSeen = new Set<CaveKind>();
    const themesSeen = new Set<CaveTheme>();
    let sawFlooded = false;
    let sawSkylight = false;

    // 1. Scan deep grid across multiple longitudes to find tunnels, caverns, and flooded passages
    for (let i = 0; i < 4000; i++) {
      const ts0 = (i * 13) % ctx.tilesAround0;
      const s = ((i * 7) % 8) * 8 + 3;
      const u = ((i % 40) - 20) * 20_000 + (i % 17) * 7;
      const surfH = heightAt(ctx, ts0, s, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, s, u, surfH);
      const cover = surfH - foundH;
      if (cover < 20) continue;

      for (const hFrac of [0.2, 0.45, 0.7]) {
        const h = foundH + FOUNDATION_SHELL_MARGIN_M + (cover - 12) * hFrac;
        caveSampleInto(ctx, ts0, s, u, h, surfH, foundH, out);
        if (out.carveM > 0) {
          kindsSeen.add(out.kind);
          themesSeen.add(out.theme);
          if (out.flooded) sawFlooded = true;
        }
      }
    }

    // 2. Directly probe undercroft floor corridor on 512 m grid where cover >= 25 m
    for (let k = 0; k < 200; k++) {
      const ts0 = (k * 64) % ctx.tilesAround0; // ts0 & 7 === 0 -> on 512 m s-grid line
      const u = (k % 10) * 512 + 0.5;
      const surfH = heightAt(ctx, ts0, 0.5, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, 0.5, u, surfH);
      if (surfH - foundH >= 20) {
        const h = foundH + FOUNDATION_SHELL_MARGIN_M + 2;
        caveSampleInto(ctx, ts0, 0.5, u, h, surfH, foundH, out);
        if (out.carveM > 0) {
          kindsSeen.add(out.kind);
          themesSeen.add(out.theme);
        }
      }
    }

    // 3. Probe parent-owned entrances over dry land continents for sinkholes, mouths, and starwells
    const entrances: CaveEntrance[] = [];
    for (let k = 0; k < 40 && entrances.filter((e) => e.kind === 'starwell').length < 3; k++) {
      const probeTs0 = (k * 419) % ctx.tilesAround0;
      const probeU = ((k % 11) - 5) * 40_000;
      const probeSurf = heightAt(ctx, probeTs0, 12, probeU);
      const probeFound = baseFoundationHeightAt(ctx, probeTs0, 12, probeU, probeSurf);
      if (probeSurf <= ctx.waterLevelM + 4 || probeSurf - probeFound < 25) continue;
      const pos = { ts0: probeTs0, s: 12, u: probeU, h: probeSurf };
      for (const e of caveEntrancesNear(ctx, pos, 24_000)) {
        entrances.push(e);
        const surfH = heightAt(ctx, e.pos.ts0, e.pos.s, e.pos.u);
        const foundH = baseFoundationHeightAt(ctx, e.pos.ts0, e.pos.s, e.pos.u, surfH);
        const h = e.kind === 'starwell' ? foundH + FOUNDATION_SHELL_MARGIN_M + 1.5 : surfH - 2;
        caveSampleInto(ctx, e.pos.ts0, e.pos.s, e.pos.u, h, surfH, foundH, out);
        if (out.carveM > 0) {
          kindsSeen.add(out.kind);
          themesSeen.add(out.theme);
          if (out.skylightFactor > 0.1) sawSkylight = true;
        }
      }
    }

    expect(entrances.length).toBeGreaterThan(0);
    expect(kindsSeen.has('tunnel')).toBe(true);
    expect(kindsSeen.has('cavern')).toBe(true);
    expect(kindsSeen.has('undercroft')).toBe(true);
    expect(kindsSeen.has('sinkhole')).toBe(true);
    expect(kindsSeen.has('starwell')).toBe(true);
    expect(themesSeen.has('undercroft')).toBe(true);
    expect(sawSkylight).toBe(true);
    expect(sawFlooded).toBe(true);
  });

  it('is strictly seamless across the s = 0 wrap boundary on the great ring (< 1e-6 m)', () => {
    const { spec } = ringSpecFromName('cave-seam-great', presets.great);
    const ctx = ringContext(spec);
    const outA = createCaveSample();
    const outB = createCaveSample();

    for (let i = 0; i < 40; i++) {
      const u = ((i % 20) - 10) * 1500;
      const surfH = heightAt(ctx, 0, 12.34, u);
      const foundH = foundationHeightAt(ctx, 0, 12.34, u);
      const h = foundH + FOUNDATION_SHELL_MARGIN_M + Math.max(8, (surfH - foundH) * 0.45);

      // Exact period wrapping across ts0 = tilesAround0 <-> 0 and negative offsets
      caveSampleInto(ctx, ctx.tilesAround0, 12.34, u, h, surfH, foundH, outA);
      caveSampleInto(ctx, 0, 12.34, u, h, surfH, foundH, outB);
      expect(Math.abs(outA.carveM - outB.carveM)).toBeLessThan(1e-6);
      expect(outA.kind).toBe(outB.kind);
      expect(outA.theme).toBe(outB.theme);

      // Step directly across ts0 = tilesAround0 - 1, s = 63.999999 vs ts0 = 0, s = 0.000001
      const surfSeam = heightAt(ctx, 0, 0, u);
      const foundSeam = baseFoundationHeightAt(ctx, 0, 0, u, surfSeam);
      const hSeam =
        foundSeam + FOUNDATION_SHELL_MARGIN_M + Math.max(4, (surfSeam - foundSeam) * 0.5);
      caveSampleInto(
        ctx,
        ctx.tilesAround0 - 1,
        TILE_BASE_M - 1e-6,
        u,
        hSeam,
        surfSeam,
        foundSeam,
        outA,
      );
      caveSampleInto(ctx, 0, 1e-6, u, hSeam, surfSeam, foundSeam, outB);
      const dA = applyCavesToDensity(surfSeam - hSeam, outA);
      const dB = applyCavesToDensity(surfSeam - hSeam, outB);
      expect(Math.abs(dA - dB)).toBeLessThan(1e-5);
    }
  });

  it('guards non-finite coordinates cleanly and clamps applyCavesToDensity to [-VOLUME_BAND_M, VOLUME_BAND_M]', () => {
    const { spec } = ringSpecFromName('cave-guards', presets.small);
    const ctx = ringContext(spec);
    const out = createCaveSample();

    for (const [ts0, s, u, h, sH, fH] of [
      [Number.NaN, 0, 0, 10, 50, 0],
      [0, Number.NaN, 0, 10, 50, 0],
      [0, 0, Number.NaN, 10, 50, 0],
      [0, 0, 0, Number.NaN, 50, 0],
      [0, 0, 0, 10, Number.POSITIVE_INFINITY, 0],
      [0, 0, 0, 10, 50, Number.NEGATIVE_INFINITY],
    ] as const) {
      caveSampleInto(ctx, ts0, s, u, h, sH, fH, out);
      expect(out.carveM).toBe(0);
      expect(out.kind).toBe('none');
      expect(out.skylightFactor).toBe(0);
      expect(out.flooded).toBe(false);
    }

    expect(caveEntrancesNear(ctx, { ts0: Number.NaN, s: 0, u: 0, h: 10 }, 500)).toEqual([]);
    expect(caveEntrancesNear(ctx, { ts0: 0, s: 0, u: 0, h: 10 }, Number.NaN)).toEqual([]);

    expect(applyCavesToDensity(10, { ...createCaveSample(), carveM: 0 })).toBe(VOLUME_BAND_M);
    expect(applyCavesToDensity(10, { ...createCaveSample(), carveM: 1.25 })).toBe(-1.25);
    expect(applyCavesToDensity(10, { ...createCaveSample(), carveM: 9.0 })).toBe(-VOLUME_BAND_M);
    expect(applyCavesToDensity(-5, { ...createCaveSample(), carveM: 0 })).toBe(-VOLUME_BAND_M);
    expect(applyCavesToDensity(Number.NaN, createCaveSample())).toBe(0);
  });

  it('meets real CPU budgets for caveSampleInto (< 1.5 us real) and 18^3 chunk evaluation (< 2.5 ms real)', async () => {
    const { spec } = ringSpecFromName('cave-budget-tuned', presets.tuned);
    const ctx = ringContext(spec);
    const out = createCaveSample();

    // Find an elevated land column with deep cover (> 60 m) so the benchmark measures real cave math.
    let benchTs0 = 100;
    let benchU = 0;
    for (let ts = 0; ts < 500; ts += 5) {
      const h = heightAt(ctx, ts, 8, 1200);
      const f = baseFoundationHeightAt(ctx, ts, 8, 1200, h);
      if (h - f >= 80) {
        benchTs0 = ts;
        benchU = 1200;
        break;
      }
    }

    const baseSurf = heightAt(ctx, benchTs0, 8, benchU);
    const baseFound = baseFoundationHeightAt(ctx, benchTs0, 8, benchU, baseSurf);
    const baseH = baseFound + 30;

    let sink = 0;
    const sampleN = 2048;
    const mSample = await measureBudget(
      () => {
        for (let i = 0; i < sampleN; i++) {
          caveSampleInto(
            ctx,
            benchTs0,
            8 + (i & 31) * 0.9,
            benchU + ((i >> 5) & 31) * 0.9,
            baseH + (i & 15) * 1.1,
            baseSurf,
            baseFound,
            out,
          );
          sink += out.carveM;
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 40 },
    );
    const sampleUs = (mSample.normalisedMs * 1000) / sampleN;
    console.log(
      `[worldgen-caves] caveSampleInto: ${sampleUs.toFixed(3)} us/sample (raw ${((mSample.ms * 1000) / sampleN).toFixed(3)}, runner ${mSample.runnerFactor.toFixed(2)}, budget 1.5 us)`,
    );
    // Real budget: < 1.5 us/sample; fail only at 10x = 15 us (AGENTS.md rule 9).
    expect(sampleUs).toBeLessThan(15);

    // 18^3 padded chunk evaluation with early column-cover skip (5,832 voxels).
    const size = 18;
    const colSurf = new Float64Array(size * size);
    const colFound = new Float64Array(size * size);
    for (let lu = 0; lu < size; lu++) {
      for (let ls = 0; ls < size; ls++) {
        const sH = heightAt(ctx, benchTs0, ls, benchU + lu);
        const fH = baseFoundationHeightAt(ctx, benchTs0, ls, benchU + lu, sH);
        colSurf[lu * size + ls] = sH;
        colFound[lu * size + ls] = fH;
      }
    }
    const hStart = baseFound + 16;
    const densityOut = new Float64Array(size * size * size);

    const mChunk = await measureBudget(
      () => {
        let idx = 0;
        for (let lu = 0; lu < size; lu++) {
          const u = benchU + lu;
          for (let ls = 0; ls < size; ls++) {
            const ci = lu * size + ls;
            const sH = colSurf[ci] as number;
            const fH = colFound[ci] as number;
            const floorH = fH + FOUNDATION_SHELL_MARGIN_M;
            const cover = sH - floorH;
            // Column-cover skip when entire column lies above surface or below foundation floor.
            if (hStart >= sH + 2 || hStart + size - 1 <= floorH || cover <= 0) {
              for (let lh = 0; lh < size; lh++) {
                densityOut[idx++] = applyCavesToDensity(sH - (hStart + lh), createCaveSample());
              }
              continue;
            }
            for (let lh = 0; lh < size; lh++) {
              const h = hStart + lh;
              caveSampleInto(ctx, benchTs0, ls, u, h, sH, fH, out);
              densityOut[idx++] = applyCavesToDensity(sH - h, out);
            }
          }
        }
        sink += densityOut[0] as number;
      },
      { rounds: 6, warmups: 2, pauseMs: 40 },
    );
    console.log(
      `[worldgen-caves] 18^3 chunk (5,832 voxels): ${mChunk.normalisedMs.toFixed(3)} ms (raw ${mChunk.ms.toFixed(3)}, runner ${mChunk.runnerFactor.toFixed(2)}, budget 2.5 ms)`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: < 2.5 ms/chunk; fail only at 10x = 25 ms (AGENTS.md rule 9).
    expect(mChunk.normalisedMs).toBeLessThan(25);
  });
});

// ---------------------------------------------------------------------------
// Defensive hardening (#1644): every guard below may only early-out or fall back on
// NaN / Infinity / nullish / prototype-key / out-of-bounds / degenerate input. Valid
// finite input must stay bit-identical, which the digest test pins against the
// pre-hardening output captured on `main`.
// ---------------------------------------------------------------------------

const digestScratch = new DataView(new ArrayBuffer(8));

function fnvMix(hash: number, word: number): number {
  return Math.imul((hash ^ word) >>> 0, 0x0100_0193) >>> 0;
}

function fnvF64(hash: number, value: number): number {
  digestScratch.setFloat64(0, value, true);
  return fnvMix(fnvMix(hash, digestScratch.getUint32(0, true)), digestScratch.getUint32(4, true));
}

const KIND_IDS: Readonly<Record<CaveKind, number>> = {
  none: 0,
  tunnel: 1,
  cavern: 2,
  sinkhole: 3,
  undercroft: 4,
  starwell: 5,
};
const THEME_IDS: Readonly<Record<CaveTheme, number>> = {
  'root-hall': 0,
  'ember-tube': 1,
  'ice-hollow': 2,
  'sea-cave': 3,
  'slot-cave': 4,
  undercroft: 5,
};

/** Bit-level digest of caveSampleInto / caveEntrancesNear / helpers over valid finite input. */
function validOutputDigest(): Record<string, number> {
  const digests: Record<string, number> = {};
  const out = createCaveSample();
  const tsOut: [number, number] = [0, 0];
  for (const preset of ['small', 'tuned', 'great'] as const) {
    const { spec } = ringSpecFromName(`cave-hardening-digest-${preset}`, presets[preset]);
    const ctx = ringContext(spec);
    let hs = 0x811c_9dc5;
    let he = 0x811c_9dc5;
    let hh = 0x811c_9dc5;
    for (let i = 0; i < 160; i++) {
      const ts0 = (i * 131 + 7) % ctx.tilesAround0;
      const s = (i * 9.25) % TILE_BASE_M;
      const u = (((i * 37) % 160) / 80 - 1) * ctx.halfWidthM * 0.6;
      const surfH = heightAt(ctx, ts0, s, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, s, u, surfH);
      const span = surfH + 4 - foundH;
      for (let k = 0; k < 12; k++) {
        const h = foundH + (span * k) / 11;
        caveSampleInto(ctx, ts0, s, u, h, surfH, foundH, out);
        hs = fnvF64(hs, out.carveM);
        hs = fnvMix(hs, KIND_IDS[out.kind]);
        hs = fnvMix(hs, THEME_IDS[out.theme]);
        hs = fnvF64(hs, out.skylightFactor);
        hs = fnvMix(hs, out.flooded ? 1 : 0);
        hs = fnvF64(hs, applyCavesToDensity(surfH - h, out));
      }
      if (i % 8 === 0) {
        for (const e of caveEntrancesNear(ctx, { ts0, s, u, h: surfH }, 6_000)) {
          he = fnvMix(he, e.id);
          he = fnvMix(he, e.kind === 'starwell' ? 2 : e.kind === 'mouth' ? 1 : 0);
          he = fnvMix(he, THEME_IDS[e.theme]);
          he = fnvF64(he, e.pos.ts0);
          he = fnvF64(he, e.pos.s);
          he = fnvF64(he, e.pos.u);
          he = fnvF64(he, e.pos.h);
          he = fnvF64(he, e.radiusM);
          he = fnvF64(he, e.topHM);
          he = fnvF64(he, e.bottomHM);
          he = fnvF64(he, e.depthM);
        }
      }
      normaliseCaveTS(ctx.tilesAround0, ts0 - 3.75, s + 200.5, tsOut);
      hh = fnvF64(fnvF64(hh, tsOut[0]), tsOut[1]);
      wrapCellCoord(tsOut[0], tsOut[1], ctx.tilesAround0, 32, ctx.tilesAround0 * 2, tsOut);
      hh = fnvF64(fnvF64(hh, tsOut[0]), tsOut[1]);
    }
    const cctx = getCaveContext(ctx);
    for (const v of [
      cctx.tunnelPeriodS,
      cctx.cavernPeriodS,
      cctx.modPeriodS,
      cctx.entrancePeriodS,
      cctx.starwellPeriodS,
      cctx.maxSinkholeU32,
      cctx.provinceProfiles.length,
    ]) {
      hh = fnvF64(hh, v);
    }
    for (const p of cctx.provinceProfiles) {
      hh = fnvMix(hh, THEME_IDS[p.theme]);
      hh = fnvF64(fnvF64(fnvF64(hh, p.tunnelGain), p.cavernGain), p.sinkholeBias);
    }
    digests[`${preset}:samples`] = hs;
    digests[`${preset}:entrances`] = he;
    digests[`${preset}:helpers`] = hh;
  }
  return digests;
}

describe('worldgen-caves defensive hardening (#1644)', () => {
  it('keeps valid finite output bit-identical to the pre-hardening digest', () => {
    const digests = validOutputDigest();
    console.log(`[worldgen-caves] hardening digest ${JSON.stringify(digests)}`);
    expect(digests).toEqual(EXPECTED_VALID_DIGEST);
  });

  it('types.ts: caveProfileForProvinceId reads own keys only and rejects non-string ids', () => {
    const fallback = caveProfileForProvinceId('no-such-province');
    expect(fallback.theme).toBe('root-hall');
    for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(caveProfileForProvinceId(key)).toBe(fallback);
    }
    for (const bad of [undefined, null, 7, {}, ['redwold']]) {
      expect(caveProfileForProvinceId(bad as unknown as string)).toBe(fallback);
    }
    // Valid ids are untouched.
    expect(caveProfileForProvinceId('ember-breach').theme).toBe('ember-tube');
    expect(caveProfileForProvinceId('redwold').tunnelGain).toBe(1.08);
  });

  it('types.ts: getCaveContext survives non-finite tile counts and malformed province styles', () => {
    const { spec } = ringSpecFromName('cave-hardening-ctx', presets.small);
    const ctx = ringContext(spec);

    for (const tiles of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const cctx = getCaveContext({ ...ctx, tilesAround0: tiles } as typeof ctx);
      expect(cctx.tunnelPeriodS).toBe(1);
      expect(cctx.cavernPeriodS).toBe(1);
      expect(cctx.modPeriodS).toBe(1);
      expect(cctx.entrancePeriodS).toBe(1);
      expect(cctx.starwellPeriodS).toBe(1);
    }

    const notArray = getCaveContext({ ...ctx, provinceStyles: null } as unknown as typeof ctx);
    expect(notArray.provinceProfiles).toEqual([]);

    const fallback = caveProfileForProvinceId('no-such-province');
    const malformed = getCaveContext({
      ...ctx,
      provinceStyles: [undefined, { data: null }, { data: { id: 'constructor' } }, {}],
    } as unknown as typeof ctx);
    expect(malformed.provinceProfiles).toEqual([fallback, fallback, fallback, fallback]);

    // The valid context still maps its real styles exactly.
    const valid = getCaveContext(ctx);
    expect(valid.provinceProfiles.length).toBe(ctx.provinceStyles.length);
    expect(valid.provinceProfiles).toEqual(
      ctx.provinceStyles.map((e) => caveProfileForProvinceId(e.data.id)),
    );
  });

  it('sdf.ts: spec-less context early-outs and out-of-range profile indices are skipped', () => {
    const { spec } = ringSpecFromName('cave-hardening-sdf', presets.tuned);
    const ctx = ringContext(spec);
    const out = createCaveSample();

    // Find a deep column so the natural envelope (and ensureColumnProvince) is reached.
    let col = { ts0: 0, s: 3, u: 0, surfH: 0, foundH: 0 };
    for (let i = 0; i < 4000; i++) {
      const ts0 = (i * 13) % ctx.tilesAround0;
      const u = ((i % 40) - 20) * 20_000 + (i % 17) * 7;
      const surfH = heightAt(ctx, ts0, 3, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, 3, u, surfH);
      if (surfH - foundH >= 60) {
        col = { ts0, s: 3, u, surfH, foundH };
        break;
      }
    }
    expect(col.surfH - col.foundH).toBeGreaterThanOrEqual(60);
    const h = col.foundH + 6;

    out.carveM = 5;
    out.kind = 'tunnel';
    const specless = { ...ctx, spec: undefined } as unknown as typeof ctx;
    expect(() =>
      caveSampleIntoTs(specless, col.ts0, col.s, col.u, h, col.surfH, col.foundH, out),
    ).not.toThrow();
    expect(out.carveM).toBe(0);
    expect(out.kind).toBe('none');

    // Seed the cave-context cache from an empty style table, then restore the real styles so
    // the province blend yields indices past the end of `provinceProfiles`.
    const stale = { ...ctx, provinceStyles: [] } as unknown as { provinceStyles: unknown };
    getCaveContext(stale as typeof ctx);
    stale.provinceStyles = ctx.provinceStyles;
    expect(getCaveContext(stale as typeof ctx).provinceProfiles).toEqual([]);
    for (let k = 0; k < 24; k++) {
      expect(() =>
        caveSampleIntoTs(
          stale as typeof ctx,
          col.ts0,
          col.s,
          col.u,
          h + k * 2,
          col.surfH,
          col.foundH,
          out,
        ),
      ).not.toThrow();
      expect(Number.isFinite(out.carveM)).toBe(true);
      expect(out.carveM).toBeGreaterThanOrEqual(0);
    }
    // Sinkhole cells see the same empty table: sinkBias stays 0, so no sinkhole/mouth appears.
    const near = caveEntrancesNear(
      stale as typeof ctx,
      { ts0: col.ts0, s: col.s, u: col.u, h: col.surfH },
      20_000,
    );
    expect(near.every((e) => e.kind === 'starwell')).toBe(true);
  });

  it('sdf.ts: evalCaveColumnDensitiesInto refuses non-Float64Array outputs', () => {
    const { spec } = ringSpecFromName('cave-hardening-buf', presets.small);
    const ctx = ringContext(spec);
    const surfH = heightAt(ctx, 4, 0, 128);
    const foundH = baseFoundationHeightAt(ctx, 4, 0, 128, surfH);
    const plain = [9, 9, 9, 9];
    const f32 = new Float32Array([9, 9, 9, 9]);
    const fake = { length: 4 } as unknown as Float64Array;
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 4, surfH, foundH, plain as never, 0);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 4, surfH, foundH, f32 as never, 0);
    evalCaveColumnDensitiesInto(ctx, 4, 0, 128, foundH + 2, 4, surfH, foundH, fake, 0);
    expect(plain).toEqual([9, 9, 9, 9]);
    expect(Array.from(f32)).toEqual([9, 9, 9, 9]);
    expect(Object.keys(fake)).toEqual(['length']);
  });

  it('entrances.ts: sampleEntranceCylinderAt rejects missing contexts and non-finite coordinates', () => {
    const { spec } = ringSpecFromName('cave-hardening-cyl', presets.tuned);
    const ctx = ringContext(spec);
    const cctx = getCaveContext(ctx);
    const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const v of bad) {
      expect(sampleEntranceCylinderAt(ctx, cctx, v, 0, 0)).toBeNull();
      expect(sampleEntranceCylinderAt(ctx, cctx, 0, v, 0)).toBeNull();
      expect(sampleEntranceCylinderAt(ctx, cctx, 0, 0, v)).toBeNull();
      expect(
        sampleEntranceCylinderAt({ ...ctx, halfWidthM: v } as typeof ctx, cctx, 0, 0, 0),
      ).toBeNull();
    }
    expect(sampleEntranceCylinderAt(null as unknown as typeof ctx, cctx, 0, 0, 0)).toBeNull();
    expect(sampleEntranceCylinderAt(ctx, null as unknown as typeof cctx, 0, 0, 0)).toBeNull();

    // A valid query still finds the entrance it found before: scan for one real hit.
    const found = caveEntrancesNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 60_000).find(
      (e) => e.kind !== 'starwell',
    );
    expect(found).toBeDefined();
    if (found) {
      const hit = sampleEntranceCylinderAt(ctx, cctx, found.pos.ts0, found.pos.s, found.pos.u);
      expect(hit?.entrance).toEqual(found);
      expect(hit?.distHoriz).toBeLessThanOrEqual(found.radiusM);
    }
  });

  it('entrances.ts: caveEntrancesNear refuses non-finite inverse dims and never spins on huge bands', () => {
    const { spec } = ringSpecFromName('cave-hardening-band', presets.small);
    const ctx = ringContext(spec);
    const origin = { ts0: 0, s: 0, u: 0, h: 0 };
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      expect(caveEntrancesNear({ ...ctx, invTilesAround0: v } as typeof ctx, origin, 1000)).toEqual(
        [],
      );
      expect(caveEntrancesNear({ ...ctx, invHalfWidthM: v } as typeof ctx, origin, 1000)).toEqual(
        [],
      );
    }
    // Degenerate astronomically wide band centred at u = 1e300: before #1644 the `iu++` loop
    // could never pass 2^53 and hung forever.
    const huge = { ...ctx, halfWidthM: 1e300, invHalfWidthM: 1e-300 } as typeof ctx;
    expect(caveEntrancesNear(huge, { ts0: 0, s: 0, u: 1e300, h: 0 }, 1000)).toEqual([]);
    expect(caveEntrancesNear(huge, { ts0: 0, s: 0, u: -1e300, h: 0 }, 1000)).toEqual([]);
  });

  it('entrances.ts: NaN sinkhole bias, NaN surface and NaN slope probes never emit an entrance', () => {
    // 1. NaN sinkhole bias: poison the cached profiles of a private context.
    const { spec } = ringSpecFromName('cave-hardening-bias', presets.tuned);
    const centre = { ts0: 0, s: 0, u: 0, h: 0 };
    const clean = caveEntrancesNear(ringContext(spec), centre, 60_000);
    expect(clean.some((e) => e.kind !== 'starwell')).toBe(true);

    const biasCtx = { ...ringContext(spec) } as ReturnType<typeof ringContext>;
    const profiles = getCaveContext(biasCtx).provinceProfiles as ProvinceCaveProfile[];
    for (let i = 0; i < profiles.length; i++) {
      profiles[i] = { ...(profiles[i] as ProvinceCaveProfile), sinkholeBias: Number.NaN };
    }
    const biased = caveEntrancesNear(biasCtx, centre, 60_000);
    expect(biased.every((e) => e.kind === 'starwell')).toBe(true);

    // 2. NaN surface height: neither sinkholes nor starwells may be built.
    const surfCtx = { ...ringContext(spec) } as ReturnType<typeof ringContext>;
    terrainOverride.fn = () => Number.NaN;
    try {
      expect(caveEntrancesNear(surfCtx, centre, 60_000)).toEqual([]);
      expect(caveEntrancesNear(surfCtx, centre, 200_000)).toEqual([]);
    } finally {
      terrainOverride.fn = null;
    }

    // 3. Finite surface but NaN `u + 4` slope probe: no NaN-topped mouth may appear.
    const slopeCtx = { ...ringContext(spec) } as ReturnType<typeof ringContext>;
    // Probe order inside a sinkhole cell is surfH(ts0, s, u), hs(s + 4), hu(ts0, s, u + 4).
    const recent: Array<{ ts0: number; s: number; u: number }> = [];
    terrainOverride.fn = (real, ts0, s, u) => {
      const isSlopeU = recent.some((p) => p.ts0 === ts0 && p.s === s && u === p.u + 4);
      recent.push({ ts0, s, u });
      if (recent.length > 2) recent.shift();
      return isSlopeU ? Number.NaN : real;
    };
    try {
      const sloped = caveEntrancesNear(slopeCtx, centre, 60_000);
      expect(sloped.every((e) => e.kind === 'starwell')).toBe(true);
      for (const e of sloped) {
        expect(Number.isFinite(e.topHM)).toBe(true);
      }
    } finally {
      terrainOverride.fn = null;
    }
  });
});
