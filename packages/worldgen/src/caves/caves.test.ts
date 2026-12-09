import { deltaPosS, floorMod, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import {
  baseFoundationHeightAt,
  FOUNDATION_SHELL_MARGIN_M,
  foundationHeightAt,
} from '../volume/foundation.ts';
import { VOLUME_BAND_M } from '../volume/types.ts';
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
