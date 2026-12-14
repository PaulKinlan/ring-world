// Tests for M3 Hydrology 26/26 curated generator profiles and O'Neill Option B (`3L+3W`)
// dry glass-bay honesty (`packages/worldgen/src/water/profiles.ts`).
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import {
  hasCuratedHydrologyProfile,
  isWaterPhaseInOptionBWindow,
  isWaterPosInOneillOptionBWindow,
  listGeneratorHydrologyProfiles,
  MAX_WATER_OPTION_B_PAIRS,
  resolveGeneratorHydrologyProfile,
  resolveHydrologyProfileForSpec,
  resolveWaterOptionBBandPairs,
  wrapWaterAbsS,
} from './profiles.ts';
import { createWater } from './water-at.ts';

describe("M3 Hydrology 26/26 curated profiles & O'Neill Option B (3L+3W) dry glass-bay honesty", () => {
  it('normalizes Option B band pairs (even 6, odd 3, defaulted oneill-banded-v1) and checks multi-tile RingPos cleanly', () => {
    const openRing = ringSpecFromName('water-open', presets.small).spec;
    expect(resolveWaterOptionBBandPairs(openRing)).toBe(0);
    expect(resolveWaterOptionBBandPairs({ ...openRing, bands: 6 })).toBe(0);
    expect(isWaterPosInOneillOptionBWindow(openRing, { ts0: 10, s: 12 })).toBe(false);

    const optA = ringSpecFromName('water-opt-a', cylinderPresets.islandThree).spec;
    expect(resolveWaterOptionBBandPairs(optA)).toBe(0);
    expect(isWaterPosInOneillOptionBWindow(optA, { ts0: 10, s: 12 })).toBe(false);

    const optBEven = ringSpecFromName('water-opt-b-6', cylinderPresets.islandThreeBanded).spec;
    expect(resolveWaterOptionBBandPairs(optBEven)).toBe(3);

    const optBOdd = { ...optBEven, bands: 3 };
    expect(resolveWaterOptionBBandPairs(optBOdd)).toBe(3);

    const optBDefault = { ...optBEven, bands: undefined, generator: 'oneill-banded-v1' };
    expect(resolveWaterOptionBBandPairs(optBDefault)).toBe(3);

    const C = optBEven.circumferenceM;
    const landAbs = (0.25 / 3) * C;
    const landTs0 = Math.floor(landAbs / TILE_BASE_M);
    const landS = landAbs - landTs0 * TILE_BASE_M;
    const winAbs = (0.75 / 3) * C;
    const winTs0 = Math.floor(winAbs / TILE_BASE_M);
    const winS = winAbs - winTs0 * TILE_BASE_M;

    expect(isWaterPosInOneillOptionBWindow(optBEven, { ts0: landTs0, s: landS })).toBe(false);
    expect(isWaterPosInOneillOptionBWindow(optBEven, { ts0: winTs0, s: winS })).toBe(true);
    expect(
      isWaterPosInOneillOptionBWindow(optBOdd, {
        ts0: winTs0 + Math.round(C / TILE_BASE_M),
        s: winS,
      }),
    ).toBe(true);
    expect(isWaterPosInOneillOptionBWindow(optBEven, null)).toBe(true);
    expect(isWaterPhaseInOptionBWindow(0.25, 0)).toBe(false);
  });

  it('exposes 26/26 curated hydrology profiles across all live generators with deterministic 27+ fallback', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    expect(listGeneratorHydrologyProfiles().length).toBeGreaterThanOrEqual(26);

    const canonical = resolveGeneratorHydrologyProfile('ring-v1');
    expect(canonical.freshwaterScale).toBe(1);
    expect(canonical.cascadeScale).toBe(1);
    expect(canonical.coastalExposure).toBe(1);

    for (const gen of live) {
      expect(
        hasCuratedHydrologyProfile(gen.id),
        `missing curated hydrology profile for live generator ${gen.id}`,
      ).toBe(true);
      const prof = resolveGeneratorHydrologyProfile(gen.id);
      expect(prof.generatorId).toBe(gen.id);
      expect(prof.freshwaterScale).toBeGreaterThan(0);
      expect(prof.freshwaterScale).toBeLessThanOrEqual(2);
      expect(prof.cascadeScale).toBeGreaterThanOrEqual(0);
      expect(prof.cascadeScale).toBeLessThanOrEqual(2);
      expect(prof.coastalExposure).toBeGreaterThanOrEqual(0);
      expect(prof.coastalExposure).toBeLessThanOrEqual(2);
      expect(prof.summary.length).toBeGreaterThan(16);
    }

    // Physical biome ordering sanity: desert-dunes << bioluminescent-fjords & mangrove-deltas.
    expect(resolveGeneratorHydrologyProfile('desert-dunes-v1').freshwaterScale).toBeLessThan(0.25);
    expect(resolveGeneratorHydrologyProfile('mangrove-deltas-v1').freshwaterScale).toBeGreaterThan(
      1.5,
    );
    expect(
      resolveGeneratorHydrologyProfile('bioluminescent-fjords-v1').cascadeScale,
    ).toBeGreaterThan(1.5);
    expect(resolveGeneratorHydrologyProfile('redwood-calderas-v1').regime).toBe('thermal-caldera');

    // Spec resolver infers O'Neill cylinder profiles while keeping open rings neutral.
    const openRing = ringSpecFromName('water-prof-open', presets.small).spec;
    expect(resolveHydrologyProfileForSpec({ ...openRing, generator: undefined }).generatorId).toBe(
      'ring-v1',
    );
    const optACyl = {
      ...ringSpecFromName('water-prof-opta', cylinderPresets.islandThree).spec,
      generator: undefined,
    };
    expect(resolveHydrologyProfileForSpec(optACyl).generatorId).toBe('oneill-habitat-v1');
    const optBCyl = {
      ...ringSpecFromName('water-prof-optb', cylinderPresets.islandThreeBanded).spec,
      generator: undefined,
    };
    expect(resolveHydrologyProfileForSpec(optBCyl).generatorId).toBe('oneill-banded-v1');

    // Prototype keys & future 27+ slugs fall back safely to neutral defaults.
    expect(hasCuratedHydrologyProfile('toString')).toBe(false);
    expect(resolveGeneratorHydrologyProfile('toString').freshwaterScale).toBe(1);
    expect(hasCuratedHydrologyProfile('quantum-sea-v99')).toBe(false);
    expect(resolveGeneratorHydrologyProfile('quantum-sea-v99').generatorId).toBe('quantum-sea-v99');
  });

  it('guarantees zero phantom water over Option B 3L+3W glass bays and wet water on fjords & calderas via createWater', () => {
    const baseOptB = ringSpecFromName('water-optb-live', cylinderPresets.islandThreeBanded).spec;
    for (const generatorId of [
      'oneill-banded-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
    ]) {
      const spec = { ...baseOptB, generator: generatorId };
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      const C = spec.circumferenceM;

      // Center of every Option B glass window strip must remain strictly dry (kind === 'none').
      for (let pair = 0; pair < 3; pair++) {
        const winAbs = ((pair + 0.75) / 3) * C;
        const ts0 = Math.floor(winAbs / TILE_BASE_M);
        const s = winAbs - ts0 * TILE_BASE_M;
        const sample = water.waterAt(ts0, s, 0);
        expect(sample.kind, `${generatorId} pair ${pair} glass bay must be dry`).toBe('none');
        expect(sample.depthM).toBe(0);
      }
    }

    // Open-ring bioluminescent-fjords-v1 & redwood-calderas-v1 both expose real wet water bodies.
    for (const generatorId of ['bioluminescent-fjords-v1', 'redwood-calderas-v1']) {
      const spec = ringSpecFromName(`water-wet-${generatorId}`, {
        ...presets.small,
        generator: generatorId,
      }).spec;
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      let sawWet = false;
      for (let i = 0; i < 64 && !sawWet; i++) {
        const ts0 = Math.floor((i * ctx.tilesAround0) / 64);
        for (const uFrac of [-0.4, 0, 0.4]) {
          const sample = water.waterAt(ts0, 16, uFrac * ctx.halfWidthM);
          if (sample.kind !== 'none' && sample.depthM > 0) {
            sawWet = true;
            break;
          }
        }
      }
      expect(sawWet, `${generatorId} should expose real wet water bodies`).toBe(true);
    }
  });

  it('meets Rule-9 budget for zero-alloc Option B hydrology checks via @arcward/perfkit', async () => {
    let hits = 0;
    const m = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        if (isWaterPhaseInOptionBWindow(i / 4096, 3)) hits++;
      }
    });
    expect(hits).toBeGreaterThan(2000);
    console.info(
      `[worldgen-water-profiles] optionB(4096)=${m.normalisedMs.toFixed(4)}ms (factor=${m.runnerFactor.toFixed(2)}, real budget 0.5ms, Rule-9 10x cap 5.0ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(5.0);
  });

  it('guards mixed-case/non-string generators, band-pair caps, ts0=1e305 wrap, and array ctx/spec/pos inputs', () => {
    const baseCyl = ringSpecFromName('water-guard', cylinderPresets.islandThree).spec;
    expect(resolveWaterOptionBBandPairs({ ...baseCyl, bands: 1e9 })).toBe(MAX_WATER_OPTION_B_PAIRS);
    expect(
      resolveWaterOptionBBandPairs({ ...baseCyl, bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveWaterOptionBBandPairs({
        ...baseCyl,
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(resolveWaterOptionBBandPairs([] as unknown as typeof baseCyl)).toBe(0);
    expect(isWaterPhaseInOptionBWindow(0.5, Number.NaN)).toBe(false);

    // Mixed-case & non-string generator IDs normalize/fallback safely without TypeError
    expect(resolveGeneratorHydrologyProfile('  DESERT-DUNES-V1  ').freshwaterScale).toBeLessThan(
      0.25,
    );
    expect(hasCuratedHydrologyProfile('  DESERT-DUNES-V1  ')).toBe(true);
    expect(resolveGeneratorHydrologyProfile(42 as unknown as string).generatorId).toBe('ring-v1');
    expect(hasCuratedHydrologyProfile(42 as unknown as string)).toBe(false);
    expect(resolveHydrologyProfileForSpec([] as unknown as typeof baseCyl).generatorId).toBe(
      'ring-v1',
    );

    // Overflow-safe multi-tile wrap at ts0 = 1e305 & array pos rejection
    const wrapped = wrapWaterAbsS(1e305, 16, baseCyl.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(baseCyl.circumferenceM);
    const optB = { ...baseCyl, bands: 6, generator: 'oneill-banded-v1' };
    expect(typeof isWaterPosInOneillOptionBWindow(optB, { ts0: 1e305, s: 16 })).toBe('boolean');
    expect(isWaterPosInOneillOptionBWindow(optB, [] as never)).toBe(true);
    expect(() => createWater([] as never)).toThrow(RangeError);
  });

  it('serves a curated topopolis-v1 hydrology profile distinct from oneill-habitat-v1', () => {
    expect(hasCuratedHydrologyProfile('topopolis-v1')).toBe(true);
    const topo = resolveGeneratorHydrologyProfile('topopolis-v1');
    const oneill = resolveGeneratorHydrologyProfile('oneill-habitat-v1');
    expect(topo.generatorId).toBe('topopolis-v1');
    expect(topo.regime).toBe('engineered-canal');
    expect(topo.freshwaterScale).toBe(1.75);
    expect(topo.cascadeScale).toBe(1.15);
    expect(topo.coastalExposure).toBe(0.35);
    expect(topo.summary.length).toBeGreaterThan(16);
    expect(topo).not.toEqual({ ...oneill, generatorId: 'topopolis-v1' });
  });
});
