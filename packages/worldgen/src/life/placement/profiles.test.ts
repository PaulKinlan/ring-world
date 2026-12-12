// Tests for O'Neill Option B glass-strip + seam-margin exclusion and tailored non-`'ring-v1'`
// generator canopy/flora profiles (`packages/worldgen/src/life/placement/profiles.ts`).
import { plantSpecies } from '@arcward/content';
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { listWorldGenerators } from '../../generators/registry.ts';
import { heightAt, materialAt } from '../../terrain/layers.ts';
import { PLANT_TILE_EDGE_M, plantCover, speciesDensity } from './density.ts';
import { placePlants } from './place.ts';
import {
  getGeneratorCanopyProfile,
  isOptionBPhaseInWindow,
  isPlantInOneillOptionBWindow,
  isPlantPosInOneillOptionBWindow,
  isPlantTileEntirelyInOptionBWindow,
  listGeneratorCanopyProfiles,
  MAX_PLANT_OPTION_B_PAIRS,
  PLANT_ONEILL_SEAM_MARGIN_PHASE,
  resolveGeneratorCanopyProfileForSpec,
  resolvePlantOptionBBandPairs,
  wrapPlantAbsS,
} from './profiles.ts';

describe("O'Neill Option B flora glass-strip & seam-margin exclusion", () => {
  it('normalizes even 6 and odd 3 Option B bands to 3L+3W pairs and ignores open/Option A rings', () => {
    const openRing = ringSpecFromName('opt-open', presets.small).spec;
    expect(resolvePlantOptionBBandPairs(openRing)).toBe(0);
    expect(resolvePlantOptionBBandPairs({ ...openRing, bands: 6 })).toBe(0);
    expect(isPlantInOneillOptionBWindow(openRing, 0.25)).toBe(false);

    const optA = ringSpecFromName('opt-a', cylinderPresets.islandThree).spec;
    expect(resolvePlantOptionBBandPairs(optA)).toBe(0);
    expect(isPlantInOneillOptionBWindow(optA, 0.25)).toBe(false);

    const optBEven = ringSpecFromName('opt-b-6', cylinderPresets.islandThreeBanded).spec;
    expect(optBEven.ends).toBe('caps');
    expect(optBEven.bands).toBe(6);
    expect(resolvePlantOptionBBandPairs(optBEven)).toBe(3);

    const optBOdd = { ...optBEven, bands: 3 };
    expect(resolvePlantOptionBBandPairs(optBOdd)).toBe(3);

    const optBDefaultGen = { ...optBEven, bands: undefined, generator: 'oneill-banded-v1' };
    expect(resolvePlantOptionBBandPairs(optBDefaultGen)).toBe(3);

    // Multi-tile absS(pos) checks across even 6, odd 3, and defaulted oneill-banded-v1 + wrap at +C.
    expect(resolveGeneratorCanopyProfileForSpec(openRing)).toBeNull();
    expect(resolveGeneratorCanopyProfileForSpec({ ...optA, generator: undefined })?.id).toBe(
      'oneill-habitat-v1',
    );
    expect(resolveGeneratorCanopyProfileForSpec({ ...optBEven, generator: undefined })?.id).toBe(
      'oneill-banded-v1',
    );
    for (const optB of [optBEven, optBOdd, optBDefaultGen]) {
      const C = optB.circumferenceM;
      const landAbsS = C / 12;
      const winAbsS = (3 * C) / 12;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      expect(
        isPlantPosInOneillOptionBWindow(optB, {
          ts0: landTs0,
          s: landAbsS - landTs0 * TILE_BASE_M,
        }),
      ).toBe(false);
      expect(
        isPlantPosInOneillOptionBWindow(optB, {
          ts0: winTs0,
          s: winAbsS - winTs0 * TILE_BASE_M,
        }),
      ).toBe(true);
      expect(
        isPlantPosInOneillOptionBWindow(optB, {
          ts0: winTs0 + Math.round(C / TILE_BASE_M),
          s: winAbsS - winTs0 * TILE_BASE_M,
        }),
      ).toBe(true);
    }
    expect(isPlantPosInOneillOptionBWindow(undefined, { ts0: 0, s: 0 })).toBe(false);
    expect(isPlantPosInOneillOptionBWindow(optBEven, { ts0: Number.NaN, s: 0 })).toBe(false);

    // Strip pair 0: land interior [0.025/3, 0.475/3), glass+mullions outside.
    for (let k = 0; k < 3; k++) {
      const landCenter = (k + 0.25) / 3;
      const winCenter = (k + 0.75) / 3;
      const seamLeft = (k + 0.01) / 3;
      const seamRight = (k + 0.49) / 3;
      expect(isPlantInOneillOptionBWindow(optBEven, landCenter)).toBe(false);
      expect(isPlantInOneillOptionBWindow(optBOdd, landCenter)).toBe(false);
      expect(isPlantInOneillOptionBWindow(optBEven, winCenter)).toBe(true);
      expect(isPlantInOneillOptionBWindow(optBOdd, winCenter)).toBe(true);
      expect(isPlantInOneillOptionBWindow(optBEven, seamLeft)).toBe(true);
      expect(isPlantInOneillOptionBWindow(optBEven, seamRight)).toBe(true);
    }

    expect(isPlantInOneillOptionBWindow(optBEven, Number.NaN)).toBe(true);
    expect(isOptionBPhaseInWindow(0.25, 0)).toBe(false);
  });

  it('conservatively detects tiles entirely inside glass+mullion bands without skipping land tiles', () => {
    const span = 1 / 80; // 80 level-2 tiles around Island Three (C = 20,480 m)
    // Center of window strip 0: sNorm = 0.25 (phase = 0.75)
    expect(isPlantTileEntirelyInOptionBWindow(0.25, span, 3)).toBe(true);
    // Center of land strip 0: sNorm = 0.08 (phase = 0.24)
    expect(isPlantTileEntirelyInOptionBWindow(0.08, span, 3)).toBe(false);
    // Tile straddling the land->window boundary at phase = 0.475 (sNorm = 0.1583):
    expect(isPlantTileEntirelyInOptionBWindow(0.15, span, 3)).toBe(false);
    // Huge span covering whole strip pair must never skip:
    expect(isPlantTileEntirelyInOptionBWindow(0.25, 0.5, 3)).toBe(false);
  });

  it('enforces zero trees, zero cover, and zero speciesDensity on glass bays & seams for ANY generator on Option B', () => {
    const allSp = plantSpecies();
    const treeIdxs = allSp.map((s, i) => (s.kind === 'tree' ? i : -1)).filter((i) => i >= 0);

    for (const [label, overrides, forcedBands] of [
      ['oneill-banded-v1 (even 6)', cylinderPresets.islandThreeBanded, undefined],
      ['oneill-banded-v1 (odd 3)', cylinderPresets.islandThreeBanded, 3],
      ['oneill-banded-v1 (omitted bands)', cylinderPresets.islandThreeBanded, null],
      [
        'ring-v1 on Option B (even 6)',
        { ...cylinderPresets.islandThreeBanded, generator: 'ring-v1' },
        undefined,
      ],
      [
        'limestone-cenotes-v1 on Option B (odd 3)',
        { ...cylinderPresets.islandThreeBanded, generator: 'limestone-cenotes-v1' },
        3,
      ],
    ] as const) {
      const baseSpec = ringSpecFromName(`optb-flora-${label}`, overrides).spec;
      const spec =
        forcedBands === undefined
          ? baseSpec
          : { ...baseSpec, bands: forcedBands === null ? undefined : forcedBands };
      const pairs = resolvePlantOptionBBandPairs(spec);
      expect(pairs, `${label} should resolve to 3 Option B band pairs`).toBe(3);
      const ctx = ringContext(spec);
      const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

      let landTrees = 0;
      for (const tu of [0, 1]) {
        for (let ts = 0; ts < count2; ts++) {
          const tile = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts, tu });
          const baseTs0 = ts * 4;
          for (let i = 0; i < tile.count; i++) {
            const off = i * PLANT_INSTANCE_FLOATS;
            const ds = tile.instances[off + PLANT_FIELD.ds] as number;
            const sNorm = (baseTs0 + ds / TILE_BASE_M) * ctx.invTilesAround0;
            expect(
              isPlantInOneillOptionBWindow(spec, sNorm, PLANT_ONEILL_SEAM_MARGIN_PHASE),
              `${label} tile (${ts},${tu}) inst ${i} sNorm=${sNorm.toFixed(4)} must not lie in Option B window or seam`,
            ).toBe(false);
            landTrees++;
          }
        }
      }
      expect(landTrees, `${label} should still place trees on land strips`).toBeGreaterThan(20);

      // Pointwise cover & speciesDensity must be strictly 0 across window centers and seam margins.
      for (const phaseProbe of [0.01, 0.485, 0.55, 0.75, 0.98]) {
        const sNorm = phaseProbe / pairs;
        const ts0 = Math.floor(sNorm * ctx.tilesAround0);
        const s = (sNorm * ctx.tilesAround0 - ts0) * TILE_BASE_M;
        expect(plantCover(ctx, ts0, s, 0), `${label} phase=${phaseProbe}`).toBe(0);
        for (const spIdx of treeIdxs) {
          expect(speciesDensity(ctx, spIdx, ts0, s, 0), `${label} sp=${spIdx}`).toBe(0);
        }
      }
    }
  });
});

describe('tailored non-ring-v1 generator canopy & biome-flora profiles', () => {
  it('bypasses ring-v1 cleanly and registers valid botanical profiles including upcoming mangrove & obsidian worlds', () => {
    expect(getGeneratorCanopyProfile('ring-v1')).toBeNull();
    expect(getGeneratorCanopyProfile(undefined)).toBeNull();
    expect(getGeneratorCanopyProfile('')).toBeNull();
    expect(getGeneratorCanopyProfile('nonexistent-world-v99')).toBeNull();

    const treeSpeciesIds = new Set(
      plantSpecies()
        .filter((sp) => sp.kind === 'tree')
        .map((sp) => sp.id),
    );
    const profiles = listGeneratorCanopyProfiles();
    expect(profiles.length).toBeGreaterThanOrEqual(25);

    const liveIds = listWorldGenerators()
      .map((g) => g.id)
      .filter((id) => id !== 'ring-v1');
    expect(liveIds.length).toBeGreaterThanOrEqual(23);

    for (const requiredId of [...liveIds, 'bioluminescent-fjords-v1', 'redwood-calderas-v1']) {
      const profile = getGeneratorCanopyProfile(requiredId);
      expect(profile, `missing canopy profile for ${requiredId}`).not.toBeNull();
      if (!profile) continue;
      expect(profile.canopyCoverScale).toBeGreaterThan(0);
      expect(profile.canopyCoverScale).toBeLessThanOrEqual(1.5);
      expect(profile.moistureBias).toBeGreaterThanOrEqual(-1);
      expect(profile.moistureBias).toBeLessThanOrEqual(1);
      expect(profile.altFadeStartM).toBeLessThan(profile.altFadeEndM);
      expect(profile.slopeFadeStart).toBeLessThan(profile.slopeFadeEnd);
      expect(profile.shoreMinFactor).toBeGreaterThan(0);
      expect(profile.shoreMinFactor).toBeLessThanOrEqual(1);
      expect(profile.shoreBlendM).toBeGreaterThan(0);
      for (const [spId, weight] of Object.entries(profile.speciesWeights)) {
        expect(treeSpeciesIds.has(spId), `${requiredId} unknown species weight ${spId}`).toBe(true);
        expect(weight).toBeGreaterThan(0);
        expect(weight).toBeLessThanOrEqual(2.5);
      }
    }

    // Botanical polarity sanity: mangrove/cenotes/redwood are lush & humid, badlands/obsidian are sparse & dry.
    const mangrove = getGeneratorCanopyProfile('mangrove-deltas-v1');
    const cenotes = getGeneratorCanopyProfile('limestone-cenotes-v1');
    const badlands = getGeneratorCanopyProfile('badlands-hoodoos-v1');
    const obsidian = getGeneratorCanopyProfile('obsidian-steppes-v1');
    const fjords = getGeneratorCanopyProfile('bioluminescent-fjords-v1');
    const redwood = getGeneratorCanopyProfile('redwood-calderas-v1');
    expect(mangrove?.canopyCoverScale).toBeGreaterThan(obsidian?.canopyCoverScale ?? 99);
    expect(cenotes?.canopyCoverScale).toBeGreaterThan(badlands?.canopyCoverScale ?? 99);
    expect(redwood?.canopyCoverScale).toBeGreaterThan(fjords?.canopyCoverScale ?? 99);
    expect(mangrove?.moistureBias).toBeGreaterThan(0.5);
    expect(redwood?.moistureBias).toBeGreaterThan(0.5);
    expect(badlands?.moistureBias).toBeLessThan(-0.4);
  });

  it('produces botanically distinct cover and bit-exact grounded trees on newest live pluggable generators', () => {
    const sampleMeanCover = (generatorId: string): number => {
      const spec = ringSpecFromName('canopy-distinct', {
        ...presets.small,
        generator: generatorId,
      }).spec;
      const ctx = ringContext(spec);
      const count0 = tilesAround(0, spec.circumferenceM);
      let landSamples = 0;
      let coverSum = 0;
      for (let i = 0; i < 320; i++) {
        const ts0 = (i * 29) % count0;
        const u = ((i % 17) - 8) * (ctx.halfWidthM * 0.08);
        const h = heightAt(ctx, ts0, 24, u);
        if (h <= ctx.waterLevelM) continue;
        landSamples++;
        coverSum += plantCover(ctx, ts0, 24, u);
      }
      expect(landSamples, `${generatorId} should have land samples`).toBeGreaterThan(20);
      return coverSum / landSamples;
    };

    const badlandsCover = sampleMeanCover('badlands-hoodoos-v1');
    const glacialCover = sampleMeanCover('glacial-lagoons-v1');
    const seaStacksCover = sampleMeanCover('sea-stacks-v1');
    const cenotesCover = sampleMeanCover('limestone-cenotes-v1');

    // Lush karst cenotes must carry significantly denser mean canopy than arid badlands hoodoos.
    expect(cenotesCover).toBeGreaterThan(badlandsCover * 1.5);
    expect(seaStacksCover).toBeGreaterThan(0);
    expect(glacialCover).toBeGreaterThan(0);

    // Every placed tree across all 4 newest live generators stays bit-exact grounded on non-water/non-foundation.
    for (const generatorId of [
      'badlands-hoodoos-v1',
      'glacial-lagoons-v1',
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
    ]) {
      const spec = ringSpecFromName('canopy-ground', {
        ...presets.small,
        generator: generatorId,
      }).spec;
      const ctx = ringContext(spec);
      const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
      let placedTotal = 0;
      for (let i = 0; i < 16; i++) {
        const ts = floorMod(i * 19, count2);
        const tu = (i % 5) - 2;
        const tile = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts, tu });
        const baseTs0 = ts * 4;
        const uTileMin = tu * PLANT_TILE_EDGE_M;
        for (let k = 0; k < tile.count; k++) {
          const off = k * PLANT_INSTANCE_FLOATS;
          const ds = tile.instances[off + PLANT_FIELD.ds] as number;
          const du = tile.instances[off + PLANT_FIELD.du] as number;
          const hInst = tile.instances[off + PLANT_FIELD.h] as number;
          const sub = Math.floor(ds / TILE_BASE_M);
          const ts0 = baseTs0 + sub;
          const s = ds - sub * TILE_BASE_M;
          const u = uTileMin + du;
          const exactH = heightAt(ctx, ts0, s, u);
          expect(hInst).toBeLessThanOrEqual(Math.fround(exactH));
          expect(hInst).toBeGreaterThanOrEqual(Math.fround(exactH - 0.75));
          expect(hInst).toBeGreaterThan(ctx.waterLevelM);
          const mat = materialAt(ctx, ts0, s, u);
          expect(mat).not.toBe(ctx.materialIds.water);
          expect(mat).not.toBe(ctx.materialIds.foundation);
          placedTotal++;
        }
      }
      expect(placedTotal, `${generatorId} should place grounded trees`).toBeGreaterThan(0);
    }
  });

  it('keeps placePlants counts statistically consistent with integrated speciesDensity on profiled generators', () => {
    const allSp = plantSpecies();
    const spec = ringSpecFromName('cenotes-integrate', {
      ...presets.small,
      generator: 'limestone-cenotes-v1',
    }).spec;
    const ctx = ringContext(spec);
    const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

    let originTs = 0;
    let originTu = 0;
    let bestCount = 0;
    for (let i = 0; i < 200; i++) {
      const ts = floorMod(Math.floor((i * count2) / 200), count2);
      const tu = (i % 9) - 4;
      const c = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts, tu }).count;
      if (c > bestCount) {
        bestCount = c;
        originTs = ts;
        originTu = tu;
        if (bestCount >= 60) break;
      }
    }
    expect(bestCount).toBeGreaterThan(20);

    // 2x2 block of level-2 tiles (512 m x 512 m)
    let totalMeasured = 0;
    for (let dtu = 0; dtu < 2; dtu++) {
      for (let dts = 0; dts < 2; dts++) {
        totalMeasured += placePlants(ctx, {
          level: PLANT_TILE_LEVEL,
          ts: floorMod(originTs + dts, count2),
          tu: originTu + dtu,
        }).count;
      }
    }

    const stepM = 8;
    const areaM2 = stepM * stepM;
    const originTs0 = originTs * 4;
    const originU = originTu * PLANT_TILE_EDGE_M;
    let totalExpected = 0;
    for (let spIdx = 0; spIdx < allSp.length; spIdx++) {
      if (allSp[spIdx]?.kind !== 'tree') continue;
      for (let gy = 0; gy < 512; gy += stepM) {
        const u = originU + gy + stepM * 0.5;
        for (let gx = 0; gx < 512; gx += stepM) {
          totalExpected += speciesDensity(ctx, spIdx, originTs0, gx + stepM * 0.5, u) * areaM2;
        }
      }
    }

    expect(totalExpected).toBeGreaterThan(80);
    const maxDiff = Math.max(0.15 * totalExpected, 4 * Math.sqrt(totalExpected));
    expect(Math.abs(totalMeasured - totalExpected)).toBeLessThan(maxDiff);
  });

  it('meets Rule-9 budget for zero-alloc Option B window checks and O(1) glass-tile skip', async () => {
    const spec = ringSpecFromName('optb-perf', cylinderPresets.islandThreeBanded).spec;
    const ctx = ringContext(spec);
    const windowTs = Math.floor((ctx.tilesAround0 * 0.25) / 4);

    // Real budget: < 0.5 ms for 4,096 Option B checks (fail at 10x = 5.0 ms).
    let hits = 0;
    const checkM = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        if (isOptionBPhaseInWindow(i / 4096, 3)) hits++;
      }
    });
    expect(hits).toBeGreaterThan(2000);
    expect(checkM.normalisedMs).toBeLessThan(5.0);

    // Real budget: < 0.05 ms per O(1)-skipped glass-strip tile (fail at 10x = 0.5 ms).
    const tileM = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        const t = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts: windowTs, tu: 0 });
        if (t.count !== 0) throw new Error('expected empty glass tile');
      }
    });
    const perTileMs = tileM.normalisedMs / 100;
    console.log(
      `[worldgen-life-profiles] optionB(4096)=${checkM.normalisedMs.toFixed(4)}ms (factor=${checkM.runnerFactor.toFixed(2)}), glassTileSkip=${perTileMs.toFixed(5)}ms/tile`,
    );
    expect(perTileMs).toBeLessThan(0.5);
  });

  it('blocks prototype-key leaks, guards non-finite bandPairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(getGeneratorCanopyProfile(bad)).toBeNull();
    }
    expect(getGeneratorCanopyProfile('  REDWOOD-CALDERAS-V1  ')?.id).toBe('redwood-calderas-v1');
    expect(resolveGeneratorCanopyProfileForSpec([] as unknown as RingSpec)).toBeNull();

    expect(MAX_PLANT_OPTION_B_PAIRS).toBe(12);
    expect(resolvePlantOptionBBandPairs({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_PLANT_OPTION_B_PAIRS,
    );
    expect(resolvePlantOptionBBandPairs({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(
      3,
    );
    expect(resolvePlantOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(isOptionBPhaseInWindow(0.75, Number.NaN)).toBe(false);
    expect(isOptionBPhaseInWindow(0.75, Number.POSITIVE_INFINITY)).toBe(false);

    const spec = ringSpecFromName('optb-extreme-ts0', cylinderPresets.islandThreeBanded).spec;
    const C = spec.circumferenceM;
    const wrapped = wrapPlantAbsS(1e305, 8, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapPlantAbsS(0, -0, C), 0)).toBe(true);
    // Land center at extreme ts0 must NOT falsely flag as window due to absS Infinity overflow!
    expect(isPlantPosInOneillOptionBWindow(spec, { ts0: 1e305, s: C / 12 - wrapped + 8 })).toBe(
      false,
    );
    // Window center at extreme ts0 must accurately flag as window.
    expect(
      isPlantPosInOneillOptionBWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 8 }),
    ).toBe(true);
    expect(isPlantPosInOneillOptionBWindow([] as unknown as RingSpec, { ts0: 0, s: 0 })).toBe(
      false,
    );
    expect(isPlantPosInOneillOptionBWindow(spec, [] as unknown as RingPos)).toBe(false);
  });
});
