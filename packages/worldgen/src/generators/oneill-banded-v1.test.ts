import { TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, materialAt, sampleCoarse } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { resolveNonDefaultGenerator } from './dispatch.ts';
import {
  DEFAULT_BANDED_PAIRS,
  DEFAULT_BANDED_STRIPS,
  isWindowStrip,
  oneillBandedV1Generator,
  resolveCylinderBandPairs,
  sampleWindowBand,
  stripPhaseAt,
} from './oneill-banded-v1.ts';
import {
  generatorForSpec,
  hasWorldGenerator,
  listWorldGenerators,
  registerAllWorldGenerators,
} from './registry.ts';

describe("O'Neill Option B banded generator (`oneill-banded-v1`, #2219)", () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });
  it('registers oneill-banded-v1 and resolves cleanly from cylinderPresets.islandThreeBanded', () => {
    expect(hasWorldGenerator('oneill-banded-v1')).toBe(true);
    expect(listWorldGenerators().map((g) => g.id)).toContain('oneill-banded-v1');

    const { spec } = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded);
    expect(spec.ends).toBe('caps');
    expect(spec.bands).toBe(DEFAULT_BANDED_STRIPS); // 6 alternating 60-degree strips
    expect(generatorForSpec(spec)).toBe(oneillBandedV1Generator);
    expect(resolveCylinderBandPairs(spec)).toBe(DEFAULT_BANDED_PAIRS); // 3 land + 3 window pairs
  });

  it('stays strictly dormant on open rings and Option A continuous-land cylinders', () => {
    const openRing = ringSpecFromName('amber-hollow', presets.small).spec;
    const optionA = ringSpecFromName('island-three-a', cylinderPresets.islandThree).spec;
    const rama = ringSpecFromName('rama-prime', cylinderPresets.rama).spec;

    for (const spec of [openRing, optionA, rama]) {
      expect(resolveCylinderBandPairs(spec)).toBe(0);
      expect(isWindowStrip(spec, 0)).toBe(false);
      expect(isWindowStrip(spec, spec.circumferenceM * 0.25)).toBe(false);
      const sample = sampleWindowBand(spec, spec.circumferenceM * 0.25);
      expect(sample.active).toBe(false);
      expect(sample.bands).toBe(0);
      expect(sample.bandPairs).toBe(0);
      expect(sample.isWindow).toBe(false);
      expect(sample.windowMask).toBe(0);
    }

    // Defensive compatibility with odd pair counts (>= 3) as agreed across PR 4A & PR 4B.
    expect(
      resolveCylinderBandPairs({ ends: 'caps', bands: 3, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveCylinderBandPairs({ ends: 'caps', bands: 4, generator: 'oneill-banded-v1' }),
    ).toBe(2);
    expect(
      resolveCylinderBandPairs({ ends: 'caps', bands: undefined, generator: 'oneill-banded-v1' }),
    ).toBe(3);
  });

  it('matches exact shared Option B strip-phase convention across all 6 strips and s = 0 wrap', () => {
    const { spec } = ringSpecFromName('island-three-phase', cylinderPresets.islandThreeBanded);
    const C = spec.circumferenceM;

    // 6 alternating 60-degree strips: [0, 1/6) Land, [1/6, 2/6) Window, ..., [5/6, 1) Window.
    for (let strip = 0; strip < 6; strip++) {
      const f = (strip + 0.5) / 6;
      const sAbsM = f * C;
      const expectWindow = strip % 2 === 1;
      const sample = sampleWindowBand(spec, sAbsM);
      expect(sample.active).toBe(true);
      expect(sample.bands).toBe(6);
      expect(sample.bandPairs).toBe(3);
      expect(sample.isWindow).toBe(expectWindow);
      expect(isWindowStrip(spec, sAbsM)).toBe(expectWindow);
      expect(sample.stripIndex).toBe(Math.floor(strip / 2));
      expect(sample.windowMask).toBeCloseTo(expectWindow ? 1 : 0, 5);

      // Periodic wrap invariant: s + C and s - C produce identical results.
      expect(isWindowStrip(spec, sAbsM + C)).toBe(expectWindow);
      expect(isWindowStrip(spec, sAbsM - C)).toBe(expectWindow);
      expect(stripPhaseAt(C, sAbsM + C, 3)).toBeCloseTo(sample.phase, 10);
      expect(stripPhaseAt(C, sAbsM - C, 3)).toBeCloseTo(sample.phase, 10);
    }

    // Exact boundary behavior: p = 0.0 -> land, p = 0.5 -> window.
    expect(isWindowStrip(spec, 0)).toBe(false);
    expect(isWindowStrip(spec, C / 6)).toBe(true);
    expect(isWindowStrip(spec, C / 3)).toBe(false);
    expect(isWindowStrip(spec, C / 2)).toBe(true);
    expect(isWindowStrip(spec, (2 * C) / 3)).toBe(false);
    expect(isWindowStrip(spec, (5 * C) / 6)).toBe(true);
  });

  it('builds recessed glazing deck in window strips, beveled retaining-wall shoulders, and seam-free tiles', async () => {
    const { spec } = ringSpecFromName(
      'island-three-banded-home',
      cylinderPresets.islandThreeBanded,
    );
    const ctx = ringContext(spec);
    const C = spec.circumferenceM;
    expect(Number.isInteger(ctx.localPeriodS)).toBe(true);

    // 1. Window strip center (f = 0.25 -> phase = 0.75) has recessed glazing/spine & foundation material, no water.
    const winMidS = C * 0.22; // off the central spine rib, pure glazing deck
    const winTs0 = Math.floor(winMidS / TILE_BASE_M);
    const winLocalS = winMidS - winTs0 * TILE_BASE_M;
    const winH = oneillBandedV1Generator.heightAt(ctx, winTs0, winLocalS, 0);
    const winMat = oneillBandedV1Generator.materialAt(ctx, winTs0, winLocalS, 0, winH);
    expect(winH).toBeCloseTo(-8.0, 2);
    expect(winMat).toBe(ctx.materialIds.foundation);

    const winCoarse = oneillBandedV1Generator.sampleCoarse(ctx, 0.22, 0);
    expect(winCoarse.water).toBe(false);
    expect(winCoarse.material).toBe(ctx.materialIds.foundation);

    // 2. Boundary mullion/retaining-wall shoulder near p = 0.5 rises cleanly to sill height (~2.5 m).
    const edgeS = C / 6; // exact land/window boundary (p = 0.5)
    const edgeTs0 = Math.floor(edgeS / TILE_BASE_M);
    const edgeLocalS = edgeS - edgeTs0 * TILE_BASE_M;
    const edgeH = oneillBandedV1Generator.heightAt(ctx, edgeTs0, edgeLocalS, 0);
    expect(edgeH).toBeCloseTo(2.5, 1);
    expect(oneillBandedV1Generator.materialAt(ctx, edgeTs0, edgeLocalS, 0, edgeH)).toBe(
      ctx.materialIds.foundation,
    );

    // 3. Land strip interior (f = 1/12 -> p = 0.25) has organic bounded relief and rises cleanly toward end caps.
    const landMidS = C / 12;
    const landTs0 = Math.floor(landMidS / TILE_BASE_M);
    const landLocalS = landMidS - landTs0 * TILE_BASE_M;
    const landCenterH = oneillBandedV1Generator.heightAt(ctx, landTs0, landLocalS, 0);
    const landCapH = oneillBandedV1Generator.heightAt(
      ctx,
      landTs0,
      landLocalS,
      ctx.halfWidthM * 0.98,
    );
    expect(Number.isFinite(landCenterH)).toBe(true);
    expect(Math.abs(landCenterH)).toBeLessThan(spec.radiusM * 0.15);
    expect(landCapH).toBeGreaterThan(landCenterH + 30);

    // 4. Exact tile border equality across s = 0 wrap (tileLast col 65 === tileZero col 1).
    const lastTs0 = ctx.tilesAround0 - 1;
    const tileLast = oneillBandedV1Generator.generateTile(ctx, { level: 0, ts: lastTs0, tu: 0 });
    const tileZero = oneillBandedV1Generator.generateTile(ctx, { level: 0, ts: 0, tu: 0 });
    expect(tileLast.heights.length).toBe(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tileLast.material.length).toBe(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      const a = tileLast.heights[row * TILE_HEIGHT_SAMPLES + 65];
      const b = tileZero.heights[row * TILE_HEIGHT_SAMPLES + 1];
      expect(a).toBeCloseTo(b ?? 0, 4);
    }

    // 5. Overview & ground capsule sweep work cleanly across both land and window strips.
    const ov = oneillBandedV1Generator.generateOverview(ctx, 72, 16);
    expect(ov.albedo.length).toBe(72 * 16 * 4);
    expect(ov.heights.length).toBe(72 * 16);

    const ground = oneillBandedV1Generator.groundFor(ctx);
    const gh = ground.heightAt(landTs0, landLocalS, 0);
    const hit = ground.sweepCapsule(
      { ts0: landTs0, s: landLocalS, u: 0, h: gh + 2 },
      { ts0: landTs0, s: landLocalS, u: 0, h: gh - 2 },
      0.35,
      1.8,
    );
    expect(hit.hitNormal).toBeDefined();
    expect(hit.pos.h).toBeCloseTo(gh, 1);

    // 6. Rule-9 performance budget check: real L0 tile budget 4 ms -> 10x CI cap 40 ms.
    const m = await measureBudget(
      () => {
        oneillBandedV1Generator.generateTile(ctx, { level: 0, ts: landTs0, tu: 0 });
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `oneill-banded-v1 L0 tile: ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)} (real budget 4 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(40);
  });

  it('keeps end-cap retaining-wall seams continuous and coastlines water-consistent across bands = 2, 4, 6, 8, 12', () => {
    for (const bands of [2, 4, 6, 8, 12] as const) {
      // Simulate `?ends=caps&bands=N` without explicit generator: auto-dispatches to oneill-banded-v1.
      const { spec } = ringSpecFromName(`banded-seam-${bands}`, {
        ...cylinderPresets.islandThree,
        ends: 'caps',
        bands,
        generator: undefined,
        oceanFraction: 0.78,
      });
      const ctx = ringContext(spec);
      const C = spec.circumferenceM;
      const pairs = bands / 2;
      expect(resolveCylinderBandPairs(spec)).toBe(pairs);
      expect(resolveNonDefaultGenerator(spec)).toBe(oneillBandedV1Generator);

      // Check every land/window boundary from mid-cylinder (uNorm = 0) through the end-cap rim (uNorm = 1).
      const pairM = C / pairs;
      for (const uNorm of [0, 0.5, 0.88, 0.96, 1.0]) {
        const uM = uNorm * ctx.halfWidthM;
        for (const seamM of [0, 0.5 * pairM]) {
          const leftS = seamM - 1e-4;
          const rightS = seamM + 1e-4;
          const hL = heightAt(ctx, 0, leftS, uM);
          const hR = heightAt(ctx, 0, rightS, uM);
          expect(Math.abs(hL - hR)).toBeLessThan(0.05);
          expect(materialAt(ctx, 0, leftS, uM)).toBe(ctx.materialIds.foundation);
          expect(materialAt(ctx, 0, rightS, uM)).toBe(ctx.materialIds.foundation);
        }
      }

      // Check dry seawall curb and coastline water vs material consistency along a full strip pair.
      for (let i = 0; i < 64; i++) {
        const sNorm = (i + 0.5) / (64 * pairs);
        const sAbsM = sNorm * C;
        const wb = sampleWindowBand(spec, sAbsM);
        const ts0 = Math.floor(sAbsM / TILE_BASE_M);
        const localS = sAbsM - ts0 * TILE_BASE_M;
        const h = heightAt(ctx, ts0, localS, 0);
        const mat = materialAt(ctx, ts0, localS, 0);
        const coarse = sampleCoarse(ctx, sNorm, 0);
        if (!wb.isWindow && wb.edgeDistancePhase <= 0.0125) {
          // Foundation curb holds back ocean basins and never dips below sea level.
          expect(h).toBeGreaterThan(0);
          expect(mat).toBe(ctx.materialIds.foundation);
        } else if (!wb.isWindow && h <= 0) {
          // Submerged coastal terrain is always classified as water, never dry rock.
          expect(mat).toBe(ctx.materialIds.water);
          if (coarse.heightM <= 0) {
            expect(coarse.water).toBe(true);
            expect(coarse.material).toBe(ctx.materialIds.water);
          }
        }
      }
    }
  });

  it('wraps non-PoT coarse LOD tiles without aliasing and guards non-finite coordinates', () => {
    const { spec } = ringSpecFromName('banded-nonpot-lod', cylinderPresets.islandThreeBanded);
    const ctx = ringContext(spec);
    expect(ctx.tilesAround0).toBe(320);

    // Level 7 (step = 128, 320 % 128 = 64 != 0): ts = 2 starts at 256, ts = 5 wraps back to 0.
    const t0 = generateTile(ctx, { level: 7, ts: 0, tu: 0 });
    const t2 = generateTile(ctx, { level: 7, ts: 2, tu: 0 });
    const t3 = generateTile(ctx, { level: 7, ts: 3, tu: 0 });
    const t5 = generateTile(ctx, { level: 7, ts: 5, tu: 0 });
    const tNeg = generateTile(ctx, { level: 7, ts: -5, tu: 0 });
    expect(t2.heights).not.toEqual(t0.heights);
    expect(t5.heights).toEqual(t0.heights);
    expect(tNeg.heights).toEqual(t0.heights);
    for (let row = 1; row < TILE_HEIGHT_SAMPLES - 1; row++) {
      expect(t2.heights[row * TILE_HEIGHT_SAMPLES + 65]).toBeCloseTo(
        t3.heights[row * TILE_HEIGHT_SAMPLES + 1] ?? 0,
        4,
      );
    }

    // Large ts near float64 ceiling still wraps modulo tilesAround0 cleanly at level 12 (step = 4096).
    const bigTs = 320 * 3_000_000 + 3;
    const bigTile = generateTile(ctx, { level: 12, ts: bigTs, tu: 0 });
    const smallTile = generateTile(ctx, { level: 12, ts: 3, tu: 0 });
    expect(bigTile.heights).toEqual(smallTile.heights);
    expect(bigTile.material).toEqual(smallTile.material);

    // Huge ts0 preserves exact intra-tile precision in heightAt/materialAt.
    const hugeTs0 = 320 * 1_000_000_000_000 + 7;
    expect(heightAt(ctx, hugeTs0, 19.25, 420)).toBe(heightAt(ctx, 7, 19.25, 420));

    // Non-finite inputs return safe finite values instead of propagating NaN/Infinity.
    expect(
      Number.isFinite(
        oneillBandedV1Generator.heightAt(ctx, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN),
      ),
    ).toBe(true);
    const badOv = oneillBandedV1Generator.generateOverview(ctx, Number.NaN, Number.NaN);
    expect(badOv.width).toBe(1);
    expect(badOv.height).toBe(1);
    expect(Number.isFinite(badOv.heights[0])).toBe(true);
    const ground = oneillBandedV1Generator.groundFor(ctx);
    const nanHit = ground.sweepCapsule(
      { ts0: Number.NaN, s: Number.NaN, u: Number.NaN, h: Number.NaN },
      { ts0: Number.NaN, s: Number.NaN, u: Number.NaN, h: Number.NaN },
      0.35,
      1.8,
    );
    expect(Number.isFinite(nanHit.pos.u)).toBe(true);
    expect(Number.isFinite(nanHit.pos.h)).toBe(true);
  });
});
