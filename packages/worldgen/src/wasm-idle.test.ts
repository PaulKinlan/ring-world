import { plantSpecies } from '@arcward/content';
import { PLANT_TILE_LEVEL, type RingSpec, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { seedFromName } from '@arcward/rng';
import { describe, expect, it, vi } from 'vitest';
import { caveSampleIntoWithWasm } from './caves/sdf.ts';
import { createCaveSample } from './caves/types.ts';
import { disposeCavesWasmInstance, hasCavesWasmInstanceForTests } from './caves/wasm/runtime.ts';
import { climateAt, climateInto, createClimateSample, ringClimate } from './climate/climate.ts';
import {
  disposeClimateWasmInstance,
  hasClimateWasmInstanceForTests,
} from './climate/wasm/index.ts';
import { ringContext } from './context/ring-context.ts';
import { createWasmIdleController } from './context/wasm-idle.ts';
import { createEcologyGrid, stepEcologyCols } from './ecology/grid.ts';
import { createEcologyMigrationFlow, sampleMigrationFlowInto } from './ecology/migration.ts';
import { disposeMigrationWasmInstance } from './ecology/migration-wasm/runtime.ts';
import { createSeasonForcing } from './ecology/season.ts';
import {
  disposeEcologyWasmInstance,
  hasEcologyWasmInstanceForTests,
} from './ecology/wasm/runtime.ts';
import { sectorFeatures } from './features/sector.ts';
import { disposeFeaturesWasmInstances } from './features/wasm/runtime.ts';
import {
  disposeJourneysWasmInstances,
  evalBaseMaybeWaterWasm,
  evalBasePairWasm,
  hasJourneysWasmInstancesForTests,
} from './journeys/wasm/runtime.ts';
import { evalSpeciesHabitatBatch } from './life/placement/density.ts';
import { placePlants } from './life/placement/place.ts';
import { growTree } from './life/shapes/grow.ts';
import { disposeShapesWasmInstances } from './life/shapes/wasm/runtime.ts';
import { generateTreeOfLife } from './life/tree-of-life/assemblage.ts';
import { disposeTreeOfLifeWasmInstances } from './life/tree-of-life/wasm/runtime.ts';
import { disposeLifePass2WasmInstance, getLifePass2WasmModule } from './life/wasm/runtime.ts';
import { applyInlandWater, createOverviewInlandWater } from './overview/inland-water.ts';
import { generateOverview } from './overview/overview.ts';
import { disposeInlandWaterWasmInstance } from './overview/preview/wasm/index.ts';
import { disposeOverviewWasmInstance } from './overview/wasm/runtime.ts';
import { clearTelescopeCache, telescopePatch } from './telescope/patch.ts';
import { disposeTelescopeWasmInstances } from './telescope/wasm/runtime.ts';
import { heightAt } from './terrain/layers.ts';
import {
  disposeTerrainWasmInstance,
  fillTileBaseHeightsWasm,
  hasTerrainWasmInstanceForTests,
} from './terrain/wasm/runtime.ts';
import {
  disposeTerrainScalarWasmInstance,
  evalBaseHeightScalarWasm,
  hasTerrainScalarWasmInstanceForTests,
} from './terrain/wasm/scalar-runtime.ts';
import {
  disposeTerrainV2WasmInstance,
  fillTileBaseHeightsV2Wasm,
  hasTerrainV2WasmInstanceForTests,
} from './terrain/wasm/v2-runtime.ts';
import { sampleVolumeInto } from './volume/field.ts';
import { baseFoundationHeightAt } from './volume/foundation.ts';
import { createVolumeStore } from './volume/store.ts';
import { disposeVolumeWasmInstances } from './volume/wasm/runtime.ts';
import { provinceIdAt } from './water/network/province.ts';
import { buildTree } from './water/network/tree.ts';
import {
  disposeWaterFloodWasmInstance,
  disposeWaterGridWasmInstance,
  fillProvinceMaskWasm,
  hasWaterFloodWasmInstanceForTests,
  hasWaterGridWasmInstanceForTests,
} from './water/network/wasm/flood.ts';
import {
  disposeWaterNetworkWasmInstance,
  hasWaterNetworkWasmInstanceForTests,
  nearestCellWasm,
} from './water/network/wasm/index.ts';
import {
  disposeWaterGroundWasmInstance,
  fillWaterBaseGridWasm,
  hasWaterGroundWasmInstanceForTests,
} from './water/wasm/runtime.ts';
import { sampleWeatherBand } from './weather/field.ts';
import { disposeWeatherBandWasmInstance } from './weather/wasm/runtime.ts';

describe('Tier-1 WASM idle-instance disposal & lazy life-pass2 gating (#5374, #6410)', () => {
  it('fires idle disposal automatically after inactivity and resets on touch/clear', () => {
    vi.useFakeTimers();
    try {
      let disposed = 0;
      const ctrl = createWasmIdleController(() => {
        disposed++;
      }, 250);
      ctrl.touch();
      vi.advanceTimersByTime(150);
      expect(disposed).toBe(0);
      ctrl.touch();
      vi.advanceTimersByTime(150);
      expect(disposed).toBe(0);
      vi.advanceTimersByTime(150);
      expect(disposed).toBe(1);

      ctrl.touch();
      ctrl.clear();
      vi.advanceTimersByTime(500);
      expect(disposed).toBe(1);

      ctrl.dispose();
      expect(disposed).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not instantiate life-pass2-kernel when pass2-batch handles placePlants', () => {
    disposeLifePass2WasmInstance();
    const pass2Mod = getLifePass2WasmModule();
    expect(pass2Mod).not.toBeNull();

    const OrigInstance = WebAssembly.Instance;
    let pass2InstCount = 0;
    const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
      mod: WebAssembly.Module,
      imports?: WebAssembly.Imports,
    ) {
      if (mod === pass2Mod) pass2InstCount++;
      return new OrigInstance(mod, imports);
    } as unknown as typeof WebAssembly.Instance);

    try {
      const spec = ringSpecFromName('lazy-pass2', presets.small).spec as RingSpec;
      const ctx = ringContext(spec);
      const tile = placePlants(ctx, {
        level: PLANT_TILE_LEVEL,
        ts: Math.floor(ctx.tilesAround0 * 0.25) >>> PLANT_TILE_LEVEL,
        tu: 0,
      });
      expect(tile.count).toBeGreaterThanOrEqual(0);
      expect(pass2InstCount).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('preserves bit-exact 0-ULP output across dispose + re-instantiation for all Tier-1 modules', () => {
    const spec = ringSpecFromName('tier1-dispose', presets.small).spec as RingSpec;
    const ctx = ringContext(spec);
    const midTs0 = Math.floor(ctx.tilesAround0 * 0.25);

    // 1. life-pass2-kernel (fallback/habitat batch)
    const habIn = new Float64Array([120, 0.1, 400, 1, 0.8, 1, 1, 20]);
    const habA = new Float64Array(1);
    const habB = new Float64Array(1);
    evalSpeciesHabitatBatch(ctx, 0, habIn, 1, habA);
    disposeLifePass2WasmInstance();
    evalSpeciesHabitatBatch(ctx, 0, habIn, 1, habB);
    expect(habB).toEqual(habA);

    // 2. telescope (base + compose)
    clearTelescopeCache();
    const telA = telescopePatch(ctx, { ts0: midTs0, s: 18, u: 0 }, 8000, 120);
    clearTelescopeCache();
    disposeTelescopeWasmInstances();
    const telB = telescopePatch(ctx, { ts0: midTs0, s: 18, u: 0 }, 8000, 120);
    expect(telB.heights).toEqual(telA.heights);
    expect(telB.albedo).toEqual(telA.albedo);

    // 3. life/shapes (shapes + frond)
    const allSpecies = plantSpecies();
    const frondIdx = allSpecies.findIndex((s) => s.id === 'turquoise-frond');
    const safeIdx = Math.max(frondIdx, 0);
    const frondSp = allSpecies[safeIdx];
    if (frondSp && frondSp.kind === 'tree') {
      const seed = seedFromName('tier1-frond');
      const mA = growTree(frondSp, safeIdx, seed, 0);
      disposeShapesWasmInstances();
      const mB = growTree(frondSp, safeIdx, seed, 0);
      expect(mB.positions).toEqual(mA.positions);
      expect(mB.indices).toEqual(mA.indices);
    }

    // 4. features (grid + probe)
    const fA = sectorFeatures(ctx, 4, 0);
    disposeFeaturesWasmInstances();
    const fB = sectorFeatures(ctx, 4, 0);
    expect(fB.features).toEqual(fA.features);

    // 5. tree-of-life (species + lineage + assemblage)
    const tolA = generateTreeOfLife(spec);
    disposeTreeOfLifeWasmInstances();
    const tolB = generateTreeOfLife(spec);
    expect(tolB.species.map((s) => s.id)).toEqual(tolA.species.map((s) => s.id));

    // 6. overview + inland-water
    const ovA = generateOverview(ctx, 256, 32);
    disposeOverviewWasmInstance();
    const ovB = generateOverview(ctx, 256, 32);
    expect(ovB.albedo).toEqual(ovA.albedo);
    expect(ovB.heights).toEqual(ovA.heights);

    const iwA = createOverviewInlandWater(ctx, 256, 32);
    const iwB = createOverviewInlandWater(ctx, 256, 32);
    const ovCopyA = {
      ...ovA,
      albedo: new Uint8Array(ovA.albedo),
      heights: new Float32Array(ovA.heights),
    };
    const ovCopyB = {
      ...ovA,
      albedo: new Uint8Array(ovA.albedo),
      heights: new Float32Array(ovA.heights),
    };
    applyInlandWater(iwA, ovCopyA);
    disposeInlandWaterWasmInstance();
    applyInlandWater(iwB, ovCopyB);
    expect(ovCopyB.albedo).toEqual(ovCopyA.albedo);

    // 7. volume (base + volume)
    const store = createVolumeStore(ctx);
    const volA = { densityM: 0, material: 0 };
    const volB = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, midTs0, 18, 600, 12, volA);
    disposeVolumeWasmInstances();
    sampleVolumeInto(ctx, store, midTs0, 18, 600, 12, volB);
    expect(volB).toEqual(volA);

    // 8. weather-band
    const cA = new Uint8Array(256 * 32);
    const pA = new Uint8Array(256 * 32);
    const cB = new Uint8Array(256 * 32);
    const pB = new Uint8Array(256 * 32);
    sampleWeatherBand(ctx, 256, 32, 120, cA, pA);
    disposeWeatherBandWasmInstance();
    sampleWeatherBand(ctx, 256, 32, 120, cB, pB);
    expect(cB).toEqual(cA);
    expect(pB).toEqual(pA);

    // 9. ecology/migration
    const grid = createEcologyGrid(ctx, tolA, { maxCells: 256 });
    const season = createSeasonForcing();
    const flA = createEcologyMigrationFlow();
    const flB = createEcologyMigrationFlow();
    sampleMigrationFlowInto(grid, grid.layout.circumferenceM * 0.25, 0, flA, {
      seasonForcing: season,
    });
    disposeMigrationWasmInstance();
    sampleMigrationFlowInto(grid, grid.layout.circumferenceM * 0.25, 0, flB, {
      seasonForcing: season,
    });
    expect(flB).toEqual(flA);
  });
});

describe('100% worldgen WASM idle-instance disposal (#5374, #6826)', () => {
  function disposeAllFinal12Kernels(): void {
    disposeCavesWasmInstance();
    disposeClimateWasmInstance();
    disposeEcologyWasmInstance();
    disposeJourneysWasmInstances();
    disposeTerrainWasmInstance();
    disposeTerrainScalarWasmInstance();
    disposeTerrainV2WasmInstance();
    disposeWaterNetworkWasmInstance();
    disposeWaterFloodWasmInstance();
    disposeWaterGridWasmInstance();
    disposeWaterGroundWasmInstance();
  }

  function expectAllFinal12Live(expected: boolean): void {
    expect(hasCavesWasmInstanceForTests(), 'caves').toBe(expected);
    expect(hasClimateWasmInstanceForTests(), 'climate').toBe(expected);
    expect(hasEcologyWasmInstanceForTests(), 'ecology').toBe(expected);
    expect(hasJourneysWasmInstancesForTests(), 'journeys').toEqual({
      probe: expected,
      pair: expected,
    });
    expect(hasTerrainWasmInstanceForTests(), 'terrain').toBe(expected);
    expect(hasTerrainScalarWasmInstanceForTests(), 'terrain-scalar').toBe(expected);
    expect(hasTerrainV2WasmInstanceForTests(), 'terrain-v2').toBe(expected);
    expect(hasWaterNetworkWasmInstanceForTests(), 'water-network').toBe(expected);
    expect(hasWaterFloodWasmInstanceForTests(), 'water-flood').toBe(expected);
    expect(hasWaterGridWasmInstanceForTests(), 'water-grid').toBe(expected);
    expect(hasWaterGroundWasmInstanceForTests(), 'water-ground').toBe(expected);
  }

  it('auto-disposes all 12 final kernels after 1,000 ms idle and re-instantiates without recompiling', () => {
    const specV1 = ringSpecFromName('final12-v1', presets.small, { terrainVersion: 1 }).spec;
    const specV2 = ringSpecFromName('final12-v2', presets.small, { terrainVersion: 2 }).spec;
    const ctxV1 = ringContext(specV1);
    const ctxV2 = ringContext(specV2);
    const midTs0 = Math.floor(ctxV1.tilesAround0 * 0.25);

    const tol = generateTreeOfLife(specV1);
    const ecoGrid = createEcologyGrid(ctxV1, tol, { maxCells: 64 });
    ringClimate(ctxV1);
    const surfH = heightAt(ctxV1, midTs0, 0, 12.25);
    const foundH = baseFoundationHeightAt(ctxV1, midTs0, 0, 12.25, surfH);
    const caveOut = createCaveSample();
    const climateOut = createClimateSample();
    const pairOut = new Float64Array(2);
    const colTs0 = Float64Array.from({ length: TILE_HEIGHT_SAMPLES }, (_, i) => midTs0 + i);
    const colS = new Float64Array(TILE_HEIGHT_SAMPLES);
    const provSx = Float64Array.from({ length: 25 }, (_, i) => ((i % 5) - 2) * 1000);
    const provSy = Float64Array.from({ length: 25 }, (_, i) => (Math.floor(i / 5) - 2) * 1000);
    const provFlags = new Uint8Array(64);
    const waterMask = new Uint8Array(64).fill(1);
    const waterOut = new Float64Array(64);
    const ncOut = { cx: 0, cy: 0, d2: 0 };
    const pid = provinceIdAt(ctxV1, midTs0, 0, 0);
    let pairTs0 = midTs0;
    for (let k = 0; k < 64; k++) {
      const probeTs0 = Math.floor((ctxV1.tilesAround0 * (k + 0.5)) / 64);
      if (evalBasePairWasm(ctxV1, probeTs0, 12, 0, probeTs0, 13, 0, pairOut)) {
        pairTs0 = probeTs0;
        break;
      }
    }

    const invokeAll12 = (): void => {
      caveSampleIntoWithWasm(ctxV1, midTs0, 0, 12.25, foundH + 1, surfH, foundH, caveOut);
      climateInto(ctxV1, 0.25, 0.1, climateOut);
      stepEcologyCols(ecoGrid, 0, 1);
      evalBaseMaybeWaterWasm(ctxV1, pairTs0, 12, 0, Number.NEGATIVE_INFINITY, -1, -1);
      evalBasePairWasm(ctxV1, pairTs0, 12, 0, pairTs0, 13, 0, pairOut);
      fillTileBaseHeightsWasm(ctxV1, colTs0, colS, 0, 1, 12);
      evalBaseHeightScalarWasm(ctxV1, midTs0, 12, 0, 12);
      fillTileBaseHeightsV2Wasm(ctxV2, midTs0, 0, 1, 12);
      nearestCellWasm(0x12345678, 64, 12.5, 3.25, ncOut);
      fillProvinceMaskWasm(
        8,
        8,
        -500,
        -500,
        125,
        ctxV1.halfWidthM,
        5000,
        2000,
        12,
        provSx,
        provSy,
        provFlags,
      );
      fillWaterBaseGridWasm(ctxV1, 0, 0, 64, 8, 8, 5, waterMask, waterOut);
      buildTree(ctxV1, pid);
    };

    // Warm up compiled modules before enabling fake timers + constructor spies.
    invokeAll12();
    expectAllFinal12Live(true);

    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');
    try {
      // Re-touch every kernel under fake timers so each registers a 1,000 ms timeout.
      invokeAll12();
      expectAllFinal12Live(true);

      vi.advanceTimersByTime(999);
      expectAllFinal12Live(true);

      vi.advanceTimersByTime(1);
      expectAllFinal12Live(false);

      modSpy.mockClear();
      instSpy.mockClear();

      invokeAll12();
      expectAllFinal12Live(true);
      expect(modSpy).toHaveBeenCalledTimes(0);
      expect(instSpy).toHaveBeenCalledTimes(12);

      disposeAllFinal12Kernels();
      expectAllFinal12Live(false);
      vi.advanceTimersByTime(2000);
      expectAllFinal12Live(false);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('preserves bit-exact 0-ULP output across dispose + re-instantiation for all 12 final kernels', () => {
    const specV1 = ringSpecFromName('final12-ulp-v1', presets.small, { terrainVersion: 1 }).spec;
    const specV2 = ringSpecFromName('final12-ulp-v2', presets.small, { terrainVersion: 2 }).spec;
    const ctxV1 = ringContext(specV1);
    const ctxV2 = ringContext(specV2);
    const midTs0 = Math.floor(ctxV1.tilesAround0 * 0.25);

    // 1. caves
    const surfH = heightAt(ctxV1, midTs0, 0, 12.25);
    const foundH = baseFoundationHeightAt(ctxV1, midTs0, 0, 12.25, surfH);
    const caveA = createCaveSample();
    const caveB = createCaveSample();
    caveSampleIntoWithWasm(ctxV1, midTs0, 0, 12.25, foundH + 1, surfH, foundH, caveA);
    disposeCavesWasmInstance();
    caveSampleIntoWithWasm(ctxV1, midTs0, 0, 12.25, foundH + 1, surfH, foundH, caveB);
    expect(caveB).toEqual(caveA);

    // 2. climate (grid build + march/blur + sample)
    const ctxClA = ringContext(specV1);
    const gridClA = ringClimate(ctxClA);
    const sampleClA = climateAt(ctxClA, 0.25, 0.1);
    disposeClimateWasmInstance();
    const ctxClB = ringContext(specV1);
    const gridClB = ringClimate(ctxClB);
    const sampleClB = climateAt(ctxClB, 0.25, 0.1);
    const sampleClARe = climateAt(ctxClA, 0.25, 0.1);
    expect(gridClB.rain).toEqual(gridClA.rain);
    expect(gridClB.heightM).toEqual(gridClA.heightM);
    expect(sampleClB).toEqual(sampleClA);
    expect(sampleClARe).toEqual(sampleClA);

    // 3. ecology
    const tol = generateTreeOfLife(specV1);
    const ecoA = createEcologyGrid(ctxV1, tol, { maxCells: 64 });
    const ecoB = createEcologyGrid(ctxV1, tol, { maxCells: 64 });
    stepEcologyCols(ecoA, 0, 1);
    disposeEcologyWasmInstance();
    stepEcologyCols(ecoB, 0, 1);
    expect(ecoB.next).toEqual(ecoA.next);

    // 4-5. journeys (probe + pair)
    const pairA = new Float64Array(2);
    const pairB = new Float64Array(2);
    let pairTs0 = midTs0;
    for (let k = 0; k < 64; k++) {
      const probeTs0 = Math.floor((ctxV1.tilesAround0 * (k + 0.5)) / 64);
      if (evalBasePairWasm(ctxV1, probeTs0, 12, 0, probeTs0, 13, 0, pairA)) {
        pairTs0 = probeTs0;
        break;
      }
    }
    const probeA = evalBaseMaybeWaterWasm(ctxV1, pairTs0, 12, 0, Number.NEGATIVE_INFINITY, -1, -1);
    expect(probeA).not.toBeNull();
    expect(evalBasePairWasm(ctxV1, pairTs0, 12, 0, pairTs0, 13, 0, pairA)).toBe(true);
    disposeJourneysWasmInstances();
    const probeB = evalBaseMaybeWaterWasm(ctxV1, pairTs0, 12, 0, Number.NEGATIVE_INFINITY, -1, -1);
    expect(evalBasePairWasm(ctxV1, pairTs0, 12, 0, pairTs0, 13, 0, pairB)).toBe(true);
    expect(Object.is(probeB, probeA)).toBe(true);
    expect(pairB).toEqual(pairA);

    // 6-8. terrain (terrain + scalar + v2)
    const colTs0 = Float64Array.from({ length: TILE_HEIGHT_SAMPLES }, (_, i) => midTs0 + i);
    const colS = new Float64Array(TILE_HEIGHT_SAMPLES);
    const tTileA = fillTileBaseHeightsWasm(ctxV1, colTs0, colS, 0, 1, 12)?.slice();
    const tScalarA = evalBaseHeightScalarWasm(ctxV1, midTs0, 12, 0, 12);
    const tV2A = fillTileBaseHeightsV2Wasm(ctxV2, midTs0, 0, 1, 12)?.slice();
    disposeTerrainWasmInstance();
    disposeTerrainScalarWasmInstance();
    disposeTerrainV2WasmInstance();
    const tTileB = fillTileBaseHeightsWasm(ctxV1, colTs0, colS, 0, 1, 12)?.slice();
    const tScalarB = evalBaseHeightScalarWasm(ctxV1, midTs0, 12, 0, 12);
    const tV2B = fillTileBaseHeightsV2Wasm(ctxV2, midTs0, 0, 1, 12)?.slice();
    expect(tTileA).toBeInstanceOf(Float64Array);
    expect(tTileB).toEqual(tTileA);
    expect(Object.is(tScalarB, tScalarA)).toBe(true);
    expect(tV2A).toBeInstanceOf(Float64Array);
    expect(tV2B).toEqual(tV2A);

    // 9-12. water (network + flood + grid + ground)
    const ncA = { cx: 0, cy: 0, d2: 0 };
    const ncB = { cx: 0, cy: 0, d2: 0 };
    expect(nearestCellWasm(0x12345678, 64, 12.5, 3.25, ncA)).toBe(true);
    disposeWaterNetworkWasmInstance();
    expect(nearestCellWasm(0x12345678, 64, 12.5, 3.25, ncB)).toBe(true);
    expect(ncB).toEqual(ncA);

    const provSx = Float64Array.from({ length: 25 }, (_, i) => ((i % 5) - 2) * 1000);
    const provSy = Float64Array.from({ length: 25 }, (_, i) => (Math.floor(i / 5) - 2) * 1000);
    const provA = new Uint8Array(64);
    const provB = new Uint8Array(64);
    expect(
      fillProvinceMaskWasm(
        8,
        8,
        -500,
        -500,
        125,
        ctxV1.halfWidthM,
        5000,
        2000,
        12,
        provSx,
        provSy,
        provA,
      ),
    ).toBe(true);
    disposeWaterGridWasmInstance();
    expect(
      fillProvinceMaskWasm(
        8,
        8,
        -500,
        -500,
        125,
        ctxV1.halfWidthM,
        5000,
        2000,
        12,
        provSx,
        provSy,
        provB,
      ),
    ).toBe(true);
    expect(provB).toEqual(provA);

    const waterMask = new Uint8Array(64).fill(1);
    const waterA = new Float64Array(64);
    const waterB = new Float64Array(64);
    expect(fillWaterBaseGridWasm(ctxV1, 0, 0, 64, 8, 8, 5, waterMask, waterA)).toBe(true);
    disposeWaterGroundWasmInstance();
    expect(fillWaterBaseGridWasm(ctxV1, 0, 0, 64, 8, 8, 5, waterMask, waterB)).toBe(true);
    expect(waterB).toEqual(waterA);

    const pid = provinceIdAt(ctxV1, midTs0, 0, 0);
    const treeA = buildTree(ctxV1, pid);
    disposeWaterFloodWasmInstance();
    disposeWaterGridWasmInstance();
    disposeWaterNetworkWasmInstance();
    disposeWaterGroundWasmInstance();
    const treeB = buildTree(ctxV1, pid);
    expect(treeB.terminal).toBe(treeA.terminal);
    expect(treeB.cascadeCell).toBe(treeA.cascadeCell);
    expect(treeB.build.flags).toEqual(treeA.build.flags);
    expect(treeB.build.down).toEqual(treeA.build.down);
    expect(treeB.build.ground).toEqual(treeA.build.ground);
    expect(treeB.build.level).toEqual(treeA.build.level);
    expect(treeB.build.q).toEqual(treeA.build.q);
  });
});
