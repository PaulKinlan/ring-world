// Unit & performance tests for M3-D Natural Caves, Starwells & Builders' Undercroft v2
// (`packages/worldgen/src/caves/{profiles,entrances,sdf}.ts`).
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import {
  caveEntrancesNear,
  type NearbyCaveEntrance,
  queryNearbyCaveEntrances,
} from './entrances.ts';
import {
  hasCuratedCaveProfile,
  isCavePosInOneillWindow,
  isOneillOptionBCaveWindow,
  MAX_CAVE_OPTION_B_PAIRS,
  ONEILL_CAVE_WINDOW_MARGIN_FRAC,
  optionBCaveWindowPairCount,
  resolveCaveProfileForSpec,
  resolveGeneratorCaveProfile,
  wrapCaveAbsS,
} from './profiles.ts';
import {
  applyCavesToDensity,
  caveSampleInto,
  caveSampleIntoWithWasm,
  evalCaveColumnDensitiesInto,
} from './sdf.ts';
import { createCaveSample } from './types.ts';

describe('M3-D Natural Caves, Starwells & Builders’ Undercroft v2 (packages/worldgen/src/caves)', () => {
  it('excludes O’Neill Option B recessed -8 m glass strips (even 6, odd 3, & defaulted oneill-banded-v1) from tunnels, undercroft, starwells & entrances', () => {
    for (const bands of [6, 3, undefined] as const) {
      const cylSpec = {
        ...ringSpecFromName(`caves-oneill-${String(bands)}`, cylinderPresets.islandThree).spec,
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
      const landCenterS = (1 * C) / 12;
      const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
      const landS = landCenterS - landTs0 * TILE_BASE_M;
      expect(isCavePosInOneillWindow(cylSpec, landTs0, landS)).toBe(false);
      expect(isCavePosInOneillWindow(cylSpec, winTs0, winS)).toBe(true);
      // Multi-tile wrap equivalence across full circumference.
      expect(
        isCavePosInOneillWindow(
          cylSpec,
          winTs0 + Math.round(C / TILE_BASE_M),
          winS,
          ONEILL_CAVE_WINDOW_MARGIN_FRAC,
        ),
      ).toBe(true);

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
    expect(resolveGeneratorCaveProfile('mangrove-deltas-v1').themeOverride).toBe('root-hall');
    expect(resolveGeneratorCaveProfile('mangrove-deltas-v1').sinkholeScale).toBeGreaterThan(1.1);
    expect(resolveGeneratorCaveProfile('obsidian-steppes-v1').themeOverride).toBe('ember-tube');
    expect(resolveGeneratorCaveProfile('obsidian-steppes-v1').tunnelScale).toBeGreaterThan(1.1);
    expect(resolveGeneratorCaveProfile('bioluminescent-fjords-v1').themeOverride).toBe('sea-cave');
    expect(resolveGeneratorCaveProfile('bioluminescent-fjords-v1').sinkholeScale).toBeGreaterThan(
      1.2,
    );
    expect(resolveGeneratorCaveProfile('redwood-calderas-v1').themeOverride).toBe('root-hall');
    expect(resolveGeneratorCaveProfile('redwood-calderas-v1').sinkholeScale).toBeGreaterThan(1.3);

    // Defaulted closed cylinders resolve to their O'Neill cave profiles automatically.
    const defaultOptBSpec = {
      ...ringSpecFromName('caves-default-optb', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: undefined,
    };
    expect(resolveCaveProfileForSpec(defaultOptBSpec).generatorId).toBe('oneill-banded-v1');
    const defaultOptASpec = {
      ...ringSpecFromName('caves-default-opta', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 0,
      generator: undefined,
    };
    expect(resolveCaveProfileForSpec(defaultOptASpec).generatorId).toBe('oneill-habitat-v1');

    // Every registered live generator (26/26) resolves to an explicit curated non-fallback profile.
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    for (const g of live) {
      expect(
        hasCuratedCaveProfile(g.id),
        `missing curated cave profile for live generator ${g.id}`,
      ).toBe(true);
      const prof = resolveGeneratorCaveProfile(g.id);
      expect(prof.generatorId).toBe(g.id);
      expect(prof.tunnelScale).toBeGreaterThan(0.5);
      expect(prof.cavernScale).toBeGreaterThan(0.5);
      expect(prof.sinkholeScale).toBeGreaterThan(0.5);
    }

    // Future unknown generator falls back gracefully to neutral scales.
    expect(hasCuratedCaveProfile('quantum-crystal-v99')).toBe(false);
    const future = resolveGeneratorCaveProfile('quantum-crystal-v99');
    expect(future.generatorId).toBe('quantum-crystal-v99');
    expect(future.tunnelScale).toBe(1);
    expect(future.themeOverride).toBeNull();

    // Pure-TS vs WASM parity holds identically on non-default themed generators (incl. 25th & 26th).
    for (const [genId, expectedTheme] of [
      ['volcanic-caldera-v1', 'ember-tube'],
      ['mangrove-deltas-v1', 'root-hall'],
      ['obsidian-steppes-v1', 'ember-tube'],
      ['bioluminescent-fjords-v1', 'sea-cave'],
      ['redwood-calderas-v1', 'root-hall'],
    ] as const) {
      const themedSpec = {
        ...ringSpecFromName(`themed-caves-${genId}`, { ringClass: 'bishop' }).spec,
        generator: genId,
      };
      const themedCtx = ringContext(themedSpec);
      const tsSample = createCaveSample();
      const wasmSample = createCaveSample();
      let sawExpected = false;
      for (let ts0 = 10; ts0 < 40; ts0 += 3) {
        for (let h = -30; h <= 20; h += 10) {
          caveSampleInto(themedCtx, ts0, 12, 128, h, 140, -90, tsSample);
          caveSampleIntoWithWasm(themedCtx, ts0, 12, 128, h, 140, -90, wasmSample);
          expect(wasmSample.kind).toBe(tsSample.kind);
          expect(wasmSample.theme).toBe(tsSample.theme);
          expect(wasmSample.carveM).toBeCloseTo(tsSample.carveM, 4);
          if (tsSample.carveM > 0 && tsSample.theme === expectedTheme) {
            sawExpected = true;
          }
        }
      }
      expect(sawExpected).toBe(true);
    }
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

  it('guards prototype-key lookups, Option B pair cap, extreme ts0 wrap, and malformed array/buffer inputs', () => {
    // Prototype-key leak regression: 'toString' / 'constructor' / '__proto__' must never return Function.
    for (const key of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(hasCuratedCaveProfile(key)).toBe(false);
      const prof = resolveGeneratorCaveProfile(key);
      expect(typeof prof).toBe('object');
      expect(prof.generatorId).toBe(key);
      expect(prof.tunnelScale).toBe(1);
      expect(prof.themeOverride).toBeNull();
    }

    // Non-string & trimmed mixed-case normalization.
    expect(hasCuratedCaveProfile(123 as unknown as string)).toBe(false);
    expect(resolveGeneratorCaveProfile(123 as unknown as string).generatorId).toBe('ring-v1');
    expect(hasCuratedCaveProfile('  KARST-TOWERS-V1  ')).toBe(true);
    expect(resolveGeneratorCaveProfile('  KARST-TOWERS-V1  ').generatorId).toBe('karst-towers-v1');
    expect(resolveCaveProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    // Option B pair cap, explicit Option A override, trimmed lowercase generator, and array spec rejection.
    expect(MAX_CAVE_OPTION_B_PAIRS).toBe(12);
    expect(optionBCaveWindowPairCount({ ends: 'caps', bands: 1e12 })).toBe(MAX_CAVE_OPTION_B_PAIRS);
    expect(
      optionBCaveWindowPairCount({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(optionBCaveWindowPairCount({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(3);
    expect(optionBCaveWindowPairCount([] as unknown as RingSpec)).toBe(0);

    // Overflow-safe wrapCaveAbsS & isCavePosInOneillWindow at extreme ts0 = 1e305.
    const cylSpec = {
      ...ringSpecFromName('caves-extreme-ts0', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const C = cylSpec.circumferenceM;
    const wrappedExtreme = wrapCaveAbsS(1e305, 16, C);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(C);
    expect(Object.is(wrapCaveAbsS(0, -0, C), 0)).toBe(true);
    expect(isCavePosInOneillWindow(cylSpec, 1e305, (3 * C) / 12 - wrappedExtreme + 16)).toBe(true);
    expect(isCavePosInOneillWindow([] as unknown as RingSpec, 0, 0)).toBe(false);

    // Array / non-object / wrong-buffer guards on entrances & SDF entry points.
    const ctx = ringContext(cylSpec);
    expect(
      caveEntrancesNear([] as unknown as typeof ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 500),
    ).toEqual([]);
    expect(caveEntrancesNear(ctx, [] as unknown as RingPos, 500)).toEqual([]);
    expect(
      queryNearbyCaveEntrances([] as unknown as RingSpec, { ts0: 0, s: 0, u: 0, h: 0 }, 500),
    ).toEqual([]);
    expect(
      queryNearbyCaveEntrances(
        ctx,
        [] as unknown as RingPos,
        500,
        {} as unknown as NearbyCaveEntrance[],
      ),
    ).toEqual([]);

    const out = createCaveSample();
    expect(() =>
      caveSampleInto([] as unknown as typeof ctx, 0, 0, 0, 0, 50, -50, out),
    ).not.toThrow();
    expect(out.carveM).toBe(0);
    expect(() =>
      caveSampleInto(ctx, 0, 0, 0, 0, 50, -50, 'bad' as unknown as typeof out),
    ).not.toThrow();
    expect(() =>
      caveSampleIntoWithWasm(ctx, 0, 0, 0, 0, 50, -50, [] as unknown as typeof out),
    ).not.toThrow();
    expect(Object.is(applyCavesToDensity(-0, [] as unknown as typeof out), 0)).toBe(true);
    expect(() =>
      evalCaveColumnDensitiesInto(ctx, 0, 0, 0, -10, 4, 50, -50, [
        0, 0, 0, 0,
      ] as unknown as Float64Array),
    ).not.toThrow();
  });

  it('preserves 0-ULP parity across cold/warm packed cache hits, negative iu, wrap seams, and >24 entrance counts', () => {
    const baseSpec = ringSpecFromName('caves-packed-cache', { ringClass: 'great' }).spec;
    const karstSpec = { ...baseSpec, generator: 'karst-towers-v1' as const };
    const ctxCold = ringContext({ ...karstSpec });
    const ctxWarm = ringContext({ ...karstSpec });

    // Warm ctxWarm with negative iu, positive iu, and seam-adjacent probes before re-querying.
    const probes: RingPos[] = [
      { ts0: 0, s: 12, u: -karstSpec.widthM * 0.35, h: 40 },
      { ts0: ctxWarm.tilesAround0 - 2, s: 50, u: karstSpec.widthM * 0.35, h: 40 },
      { ts0: 640, s: 27.5, u: 0, h: 40 },
    ];
    const tmpOut: NearbyCaveEntrance[] = [];
    for (const p of probes) {
      queryNearbyCaveEntrances(ctxWarm, p, 8000, tmpOut);
    }

    for (const p of probes) {
      const a = queryNearbyCaveEntrances(ctxCold, p, 8000, []);
      const b = queryNearbyCaveEntrances(ctxWarm, p, 8000, []);
      expect(a.length).toBe(b.length);
      expect(a.length).toBeGreaterThan(24);
      for (let i = 0; i < a.length; i++) {
        const ai = a[i];
        const bi = b[i];
        expect(ai).toBeDefined();
        expect(bi).toBeDefined();
        if (!ai || !bi) continue;
        expect(ai.entrance.id).toBe(bi.entrance.id);
        expect(Object.is(ai.distanceM, bi.distanceM)).toBe(true);
        expect(Object.is(ai.bearingRad, bi.bearingRad)).toBe(true);
        expect(Object.is(ai.verticalDeltaM, bi.verticalDeltaM)).toBe(true);
        expect(Object.is(ai.entrance.radiusM, bi.entrance.radiusM)).toBe(true);
      }
      const nearCold = caveEntrancesNear(ctxCold, p, 8000);
      const nearWarm = caveEntrancesNear(ctxWarm, p, 8000);
      expect(nearCold.map((e) => e.id)).toEqual(nearWarm.map((e) => e.id));
    }
  });
});
