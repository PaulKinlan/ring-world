import { plantSpecies } from '@arcward/content';
import { PLANT_TILE_LEVEL, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { seedFromName } from '@arcward/rng';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from './context/ring-context.ts';
import { createWasmIdleController } from './context/wasm-idle.ts';
import { createEcologyGrid } from './ecology/grid.ts';
import { createEcologyMigrationFlow, sampleMigrationFlowInto } from './ecology/migration.ts';
import { disposeMigrationWasmInstance } from './ecology/migration-wasm/runtime.ts';
import { createSeasonForcing } from './ecology/season.ts';
import { sectorFeatures } from './features/sector.ts';
import { disposeFeaturesWasmInstances } from './features/wasm/runtime.ts';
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
import { sampleVolumeInto } from './volume/field.ts';
import { createVolumeStore } from './volume/store.ts';
import { disposeVolumeWasmInstances } from './volume/wasm/runtime.ts';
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
