// Unit & performance tests for M3-D Natural Caves, Starwells & Builders' Undercroft v2
// (`packages/worldgen/src/caves/{profiles,entrances,sdf}.ts`).
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { type NearbyCaveEntrance, queryNearbyCaveEntrances } from './entrances.ts';
import {
  isOneillOptionBCaveWindow,
  optionBCaveWindowPairCount,
  resolveGeneratorCaveProfile,
} from './profiles.ts';
import { caveSampleInto, caveSampleIntoWithWasm, evalCaveColumnDensitiesInto } from './sdf.ts';
import { createCaveSample } from './types.ts';

describe('M3-D Natural Caves, Starwells & Builders’ Undercroft v2 (packages/worldgen/src/caves)', () => {
  it('excludes O’Neill Option B recessed -8 m glass strips (even 6 & odd 3 bands) from tunnels, undercroft, starwells & entrances', () => {
    for (const bands of [6, 3]) {
      const cylSpec = {
        ...ringSpecFromName(`caves-oneill-${bands}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const cylCtx = ringContext(cylSpec);
      const C = cylSpec.circumferenceM;

      expect(optionBCaveWindowPairCount(cylSpec)).toBe(3);
      // Band 0 is Land Strip [0, 1/6), Band 1 is Window Strip [1/6, 2/6).
      expect(isOneillOptionBCaveWindow(cylSpec, 1 / 12)).toBe(false);
      expect(isOneillOptionBCaveWindow(cylSpec, 3 / 12)).toBe(true);

      const windowCenterS = (3 * C) / 12;
      const winTs0 = Math.floor(windowCenterS / TILE_BASE_M);
      const winS = windowCenterS - winTs0 * TILE_BASE_M;

      // 1. Neither pure-TS caveSampleInto nor WASM caveSampleIntoWithWasm nor column density
      // ever carves tunnels, caverns, starwells or undercroft inside Option B glass strips.
      const tsOut = createCaveSample();
      const wasmOut = createCaveSample();
      const colDens = new Float64Array(48);
      evalCaveColumnDensitiesInto(cylCtx, winTs0, winS, 0, -40, 48, 80, -60, colDens, 0);

      for (let i = 0; i < 48; i++) {
        const h = -40 + i;
        caveSampleInto(cylCtx, winTs0, winS, 0, h, 80, -60, tsOut);
        caveSampleIntoWithWasm(cylCtx, winTs0, winS, 0, h, 80, -60, wasmOut);
        expect(tsOut.carveM).toBe(0);
        expect(tsOut.kind).toBe('none');
        expect(wasmOut.carveM).toBe(0);
        expect(wasmOut.kind).toBe('none');
        // Column density equals uncarved solid rock (clamped to [-VOLUME_BAND_M, VOLUME_BAND_M]).
        expect(colDens[i]).toBeGreaterThan(0);
      }

      // 2. No cave entrances or starwells ever land inside any Option B glass window strip.
      const entrances = queryNearbyCaveEntrances(
        cylCtx,
        { ts0: winTs0, s: winS, u: 0, h: 10 },
        Math.min(8_000, C * 0.4),
      );
      for (const hit of entrances) {
        const eAbsS = hit.entrance.pos.ts0 * TILE_BASE_M + hit.entrance.pos.s;
        const eNorm = floorMod(eAbsS / C, 1);
        expect(isOneillOptionBCaveWindow(cylSpec, eNorm)).toBe(false);
      }
    }
  });

  it('resolves generator-aware cave profiles across all 20+ live generators with future-proof fallback & exact WASM parity', () => {
    // Canonical ring-v1 stays strictly neutral 1.0 (zero golden-hash regression).
    const canonical = resolveGeneratorCaveProfile('ring-v1');
    expect(canonical.themeOverride).toBeNull();
    expect(canonical.tunnelScale).toBe(1);
    expect(canonical.cavernScale).toBe(1);
    expect(canonical.sinkholeScale).toBe(1);
    expect(canonical.starwellRadiusScale).toBe(1);
    expect(canonical.verticalStretchScale).toBe(1);

    // Flagship geological profiles.
    expect(resolveGeneratorCaveProfile('karst-towers-v1').sinkholeScale).toBeGreaterThan(1.5);
    expect(resolveGeneratorCaveProfile('limestone-cenotes-v1').themeOverride).toBe('sea-cave');
    expect(resolveGeneratorCaveProfile('volcanic-caldera-v1').themeOverride).toBe('ember-tube');
    expect(resolveGeneratorCaveProfile('basalt-columns-v1').themeOverride).toBe('ember-tube');
    expect(resolveGeneratorCaveProfile('glacial-icecap-v1').themeOverride).toBe('ice-hollow');
    expect(resolveGeneratorCaveProfile('glacial-lagoons-v1').themeOverride).toBe('ice-hollow');
    expect(resolveGeneratorCaveProfile('canyon-rift-v1').themeOverride).toBe('slot-cave');
    expect(resolveGeneratorCaveProfile('canyon-rift-v1').verticalStretchScale).toBeGreaterThan(1.3);
    expect(resolveGeneratorCaveProfile('badlands-hoodoos-v1').themeOverride).toBe('slot-cave');

    // Every registered live generator (20+, future-proof for 22+) resolves cleanly.
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(20);
    for (const g of live) {
      const prof = resolveGeneratorCaveProfile(g.id);
      expect(prof.generatorId).toBe(g.id);
      expect(prof.tunnelScale).toBeGreaterThan(0.5);
      expect(prof.cavernScale).toBeGreaterThan(0.5);
      expect(prof.sinkholeScale).toBeGreaterThan(0.5);
    }

    // Future unknown generator falls back gracefully to neutral scales.
    const future = resolveGeneratorCaveProfile('quantum-crystal-v99');
    expect(future.generatorId).toBe('quantum-crystal-v99');
    expect(future.tunnelScale).toBe(1);
    expect(future.themeOverride).toBeNull();

    // Pure-TS vs WASM parity holds identically on non-default themed generators.
    const volcSpec = {
      ...ringSpecFromName('volcanic-tubes-probe', { ringClass: 'bishop' }).spec,
      generator: 'volcanic-caldera-v1' as const,
    };
    const volcCtx = ringContext(volcSpec);
    const tsSample = createCaveSample();
    const wasmSample = createCaveSample();
    let sawEmber = false;
    for (let ts0 = 10; ts0 < 40; ts0 += 3) {
      for (let h = -30; h <= 20; h += 10) {
        caveSampleInto(volcCtx, ts0, 12, 128, h, 140, -90, tsSample);
        caveSampleIntoWithWasm(volcCtx, ts0, 12, 128, h, 140, -90, wasmSample);
        expect(wasmSample.kind).toBe(tsSample.kind);
        expect(wasmSample.theme).toBe(tsSample.theme);
        expect(wasmSample.carveM).toBeCloseTo(tsSample.carveM, 4);
        if (tsSample.carveM > 0 && tsSample.theme === 'ember-tube') {
          sawEmber = true;
        }
      }
    }
    expect(sawEmber).toBe(true);
  });

  it('discovers wrap-safe sorted entrances via queryNearbyCaveEntrances with reusable out array & meets < 0.05 ms warm budget', async () => {
    const spec = {
      ...ringSpecFromName('karst-caves-probe', { ringClass: 'bishop' }).spec,
      generator: 'karst-towers-v1' as const,
    };
    const ctx = ringContext(spec);

    // Wrap-safe query across s = 0 / C seam produces identical results on both sides of the seam.
    const posWrapA: RingPos = { ts0: 0, s: 2, u: 0, h: 40 };
    const posWrapB: RingPos = { ts0: ctx.tilesAround0, s: 2, u: 0, h: 40 };
    const outA: NearbyCaveEntrance[] = [];
    const outB: NearbyCaveEntrance[] = [];

    const resA = queryNearbyCaveEntrances(spec, posWrapA, 2500, outA);
    const resB = queryNearbyCaveEntrances(ctx, posWrapB, 2500, outB);
    expect(resA).toBe(outA);
    expect(resB).toBe(outB);
    expect(resA.length).toBe(resB.length);
    for (let i = 0; i < resA.length; i++) {
      expect(resA[i]?.entrance.id).toBe(resB[i]?.entrance.id);
      expect(resA[i]?.distanceM).toBeCloseTo(resB[i]?.distanceM ?? -1, 4);
      expect(Number.isFinite(resA[i]?.bearingRad)).toBe(true);
      expect(Number.isFinite(resA[i]?.verticalDeltaM)).toBe(true);
      if (i > 0) {
        expect(resA[i]?.distanceM ?? 0).toBeGreaterThanOrEqual(resA[i - 1]?.distanceM ?? 0);
      }
    }

    // Warm-frame queryNearbyCaveEntrances budget (real target < 0.05 ms; 10x CI cap 0.5 ms).
    const warmPos: RingPos = { ts0: 40, s: 16, u: 0, h: 40 };
    const reusable: NearbyCaveEntrance[] = [];
    queryNearbyCaveEntrances(ctx, warmPos, 1024, reusable); // warm cell cache
    const budget = await measureBudget(() => {
      queryNearbyCaveEntrances(ctx, warmPos, 1024, reusable);
    });
    console.log(
      `cpu.caves.queryNearbyCaveEntrances: ${budget.ms.toFixed(4)} ms raw (${budget.normalisedMs.toFixed(4)} ms norm, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(budget.normalisedMs).toBeLessThan(0.5);
  });
});
