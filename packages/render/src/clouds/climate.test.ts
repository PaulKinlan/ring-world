import { emptyViewState, type Quality, type RingSpec } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { SKY_PRESETS, skyPresetById, withLightKind } from '../sky/presets.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  applyCloudClimateToPass,
  applyWorkbenchClimateSettings,
  type CloudClimateInput,
  type CloudClimateMode,
  deriveCloudClimate,
  deriveCloudClimateInto,
  parseCloudsWorkbenchQuery,
  sampleTerrainReliefForClimate,
  scratchCloudClimateState,
} from './climate.ts';
import { STAND_IN_LAYER } from './model.ts';
import { weatherAtClimate, weatherAtStandIn } from './wgsl-common.ts';

function tunedSpec(seed = 0x51a7_c0de_1234n): RingSpec {
  const base = SKY_PRESETS.find((p) => p.id === 'tuned')?.spec;
  if (!base) throw new Error('missing tuned sky preset');
  return { ...structuredClone(base), seed };
}

function greatSquaresSpec(): RingSpec {
  const base = SKY_PRESETS.find((p) => p.id === 'great')?.spec;
  if (!base) throw new Error('missing great sky preset');
  return structuredClone(base);
}

function cylinderIsland3Spec(): RingSpec {
  const axisBase = withLightKind(skyPresetById('orbital').spec, 'artificial', {
    kind: 'axis-line',
    condition: 1,
  });
  return buildOneillCylinderRingSpec(axisBase, 'island-three');
}

describe('sky-valley cloud climate derivation (#6495)', () => {
  it('returns exact unchanged stand-in layer when mode is off', () => {
    const ring = tunedSpec();
    const out = deriveCloudClimate({
      ring,
      absSM: 100,
      uM: 0,
      timeS: ring.rotationS * 0.25,
      groundHeightM: 25,
      mode: 'off',
    });
    expect(out.layer.baseM).toBe(STAND_IN_LAYER.baseM);
    expect(out.layer.topM).toBe(STAND_IN_LAYER.topM);
    expect(out.layer.coverage).toBe(STAND_IN_LAYER.coverage);
    expect(out.layer.density).toBe(STAND_IN_LAYER.density);
    expect(out.typeModStrength).toBe(1);
    expect(out.ridgeBreak01).toBe(0);
    expect(out.wispStretch01).toBe(0);
    expect(out.plateBand01).toBe(0);
  });

  it('clears reused workbench diagnostics when switching from cylinder dusk to off', () => {
    const state = scratchCloudClimateState();
    const target = { layer: { ...STAND_IN_LAYER }, typeModStrength: 1 };
    const base = { ...STAND_IN_LAYER, coverage: 0.37 };
    const apply = (ring: RingSpec, time: number, mode: CloudClimateMode) =>
      applyWorkbenchClimateSettings(target, ring, 0, 0, time, mode, base, 'high', state);

    apply(cylinderIsland3Spec(), 0.73, 'source-cylinder');
    expect(state.sunVisible).toBeLessThan(1);
    expect(state.skyShadeSync).toBeGreaterThan(0);

    apply(greatSquaresSpec(), 0.5, 'off');
    expect(state).toEqual({ ...scratchCloudClimateState(), layer: base });
    expect(target).toEqual({ layer: base, typeModStrength: 1 });
  });

  it('is strictly deterministic for identical inputs across repeated and *Into calls', () => {
    const ring = tunedSpec(0x9988_7766n);
    const input: CloudClimateInput = {
      ring,
      absSM: 42_500,
      uM: -18_000,
      timeS: 19_200,
      groundHeightM: 120,
      ridgeProminence01: 0.35,
      valleyBasin01: 0.65,
      mode: 'auto',
      quality: 'high',
    };
    const a = deriveCloudClimate(input);
    const b = deriveCloudClimate(input);
    const scratch = scratchCloudClimateState();
    deriveCloudClimateInto(input, scratch);

    expect(a).toEqual(b);
    expect(scratch).toEqual(a);
    expect(Number.isFinite(a.layer.baseM)).toBe(true);
    expect(Number.isFinite(a.layer.topM)).toBe(true);
    expect(a.layer.topM).toBeGreaterThan(a.layer.baseM);
    expect(a.layer.coverage).toBeGreaterThanOrEqual(0);
    expect(a.layer.coverage).toBeLessThanOrEqual(1);
    expect(a.layer.density).toBeGreaterThan(0);
  });

  it('differentiates wet valleys (low broken banks) from dry ridges (high stretched wisps)', () => {
    const ring = tunedSpec();
    const noonS = ring.light.kind === 'squares' ? ring.rotationS * 0.025 : 0;

    const wetValley = deriveCloudClimate({
      ring,
      absSM: 1_200,
      uM: 0,
      timeS: noonS,
      groundHeightM: 18,
      ridgeProminence01: 0.15,
      valleyBasin01: 0.9,
      mode: 'wet-valley',
      quality: 'high',
    });

    const dryRidge = deriveCloudClimate({
      ring,
      absSM: 1_200,
      uM: 0,
      timeS: noonS,
      groundHeightM: 820,
      ridgeProminence01: 0.92,
      valleyBasin01: 0.05,
      mode: 'dry-ridge',
      quality: 'high',
    });

    expect(wetValley.regime).toBe('wet-valley');
    expect(dryRidge.regime).toBe('dry-ridge');
    // Wet valleys lower cloud base into damp basins while dry ridges lift to wispy upper cirrus heights.
    expect(wetValley.layer.baseM).toBeLessThan(STAND_IN_LAYER.baseM);
    expect(dryRidge.layer.baseM).toBeGreaterThan(wetValley.layer.baseM + 700);
    // Dry ridges reduce cumulus height-modulation and optical density toward stretched high wisps.
    expect(dryRidge.layer.density).toBeLessThan(wetValley.layer.density);
    expect(dryRidge.typeModStrength).toBeLessThan(wetValley.typeModStrength);
    expect(dryRidge.wispStretch01).toBeGreaterThan(0.5);
    expect(wetValley.ridgeBreak01).toBeGreaterThan(0);
  });

  it('interpolates continuously across the ring seam (s = 0 == s = circumferenceM == -circumferenceM)', () => {
    const ring = tunedSpec();
    const C = ring.circumferenceM;
    const t = 12_345;
    const atZero = deriveCloudClimate({
      ring,
      absSM: 0,
      uM: 4_000,
      timeS: t,
      groundHeightM: 90,
      mode: 'auto',
    });
    const atCirc = deriveCloudClimate({
      ring,
      absSM: C,
      uM: 4_000,
      timeS: t,
      groundHeightM: 90,
      mode: 'auto',
    });
    const atNegCirc = deriveCloudClimate({
      ring,
      absSM: -C,
      uM: 4_000,
      timeS: t,
      groundHeightM: 90,
      mode: 'auto',
    });

    expect(atCirc.layer.baseM).toBeCloseTo(atZero.layer.baseM, 9);
    expect(atCirc.layer.topM).toBeCloseTo(atZero.layer.topM, 9);
    expect(atCirc.layer.coverage).toBeCloseTo(atZero.layer.coverage, 9);
    expect(atCirc.layer.density).toBeCloseTo(atZero.layer.density, 9);
    expect(atCirc.skyShadeSync).toBeCloseTo(atZero.skyShadeSync, 9);
    expect(atNegCirc).toEqual(atZero);

    // Adjacent 50 m steps near the seam exhibit zero jump or flash.
    const justBefore = deriveCloudClimate({
      ring,
      absSM: C - 50,
      uM: 4_000,
      timeS: t,
      groundHeightM: 90,
      mode: 'auto',
    });
    expect(Math.abs(justBefore.layer.baseM - atZero.layer.baseM)).toBeLessThan(2);
    expect(Math.abs(justBefore.layer.coverage - atZero.layer.coverage)).toBeLessThan(0.01);
  });

  it('synchronizes plate crossing shade smoothly with actual occlusion without clock-reset pops', () => {
    const ring = greatSquaresSpec();
    const dayS = 108_000;

    // Sample across a full 30h shadow-plate cycle and verify smooth penumbra tracking + periodicity.
    const samples = Array.from({ length: 240 }, (_, i) =>
      deriveCloudClimate({
        ring,
        absSM: 100,
        uM: 0,
        timeS: (i / 240) * dayS,
        groundHeightM: 60,
        mode: 'auto',
      }),
    );

    const lit = samples.find((s) => s.sunVisible > 0.9);
    const penumbra = samples.find((s) => s.sunVisible > 0.1 && s.sunVisible < 0.9);
    const umbra = samples.find((s) => s.sunVisible < 0.05);
    expect(lit).toBeDefined();
    expect(penumbra).toBeDefined();
    expect(umbra).toBeDefined();
    if (!lit || !penumbra || !umbra) return;

    expect(lit.skyShadeSync).toBeLessThan(0.15);
    expect(penumbra.plateBand01).toBeGreaterThan(lit.plateBand01);
    expect(umbra.skyShadeSync).toBeGreaterThan(0.9);

    // Clock reset t = 0 matches t = periodS identically (zero brightness flash).
    const cycleS = ring.light.kind === 'squares' ? ring.light.plates.periodS : dayS;
    const t0 = deriveCloudClimate({ ring, absSM: 100, uM: 0, timeS: 0, mode: 'auto' });
    const tCycle = deriveCloudClimate({ ring, absSM: 100, uM: 0, timeS: cycleS, mode: 'auto' });
    expect(tCycle.layer).toEqual(t0.layer);
    expect(tCycle.skyShadeSync).toBeCloseTo(t0.skyShadeSync, 9);
    expect(tCycle.sunVisible).toBeCloseTo(t0.sunVisible, 9);
  });

  it('respects source-lit cylinder ceiling clearance and avoids baking external solar directions', () => {
    const cylinder = cylinderIsland3Spec();
    const out = deriveCloudClimate({
      ring: cylinder,
      absSM: 500,
      uM: 0,
      timeS: 4_000,
      groundHeightM: 30,
      mode: 'auto',
    });

    expect(out.isCylinderSource).toBe(true);
    expect(out.layer.topM).toBeLessThanOrEqual(cylinder.radiusM * 0.5 + 1e-3);
    expect(out.layer.baseM).toBeLessThan(out.layer.topM);
  });

  it('preserves clear weather (coverage = 0), vacuum rings, Low tier bounds, and non-finite fallbacks', () => {
    const ring = tunedSpec();

    const clear = deriveCloudClimate({
      ring,
      absSM: 0,
      uM: 0,
      timeS: 0,
      mode: 'wet-valley',
      baseLayer: { ...STAND_IN_LAYER, coverage: 0 },
    });
    expect(clear.layer.coverage).toBe(0);

    const vacuum: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0, haze: 0 },
    };
    const vacuumOut = deriveCloudClimate({
      ring: vacuum,
      absSM: 0,
      uM: 0,
      timeS: 0,
      mode: 'wet-valley',
    });
    expect(vacuumOut.layer.coverage).toBe(0);
    expect(vacuumOut.layer.density).toBe(0);

    const lowTier = deriveCloudClimate({
      ring,
      absSM: 2_000,
      uM: 500,
      timeS: 5_000,
      groundHeightM: 40,
      mode: 'wet-valley',
      quality: 'low' as Quality,
    });
    expect(lowTier.layer.coverage).toBeGreaterThanOrEqual(0);
    expect(lowTier.layer.coverage).toBeLessThanOrEqual(1);
    expect(lowTier.layer.density).toBeGreaterThan(0);

    const bad = deriveCloudClimate({
      ring,
      absSM: Number.NaN,
      uM: Number.POSITIVE_INFINITY,
      timeS: Number.NaN,
      groundHeightM: Number.NaN,
      ridgeProminence01: Number.NaN,
      valleyBasin01: Number.NaN,
      mode: 'auto',
    });
    expect(Number.isFinite(bad.layer.baseM)).toBe(true);
    expect(Number.isFinite(bad.layer.topM)).toBe(true);
    expect(Number.isFinite(bad.layer.coverage)).toBe(true);
    expect(Number.isFinite(bad.layer.density)).toBe(true);
  });

  it('keeps the deck from bobbing with local hillocks: <= 12 m base change per 50 m of flight across the seam', () => {
    const ring = tunedSpec();
    const C = ring.circumferenceM;
    let prevBase: number | null = null;
    let worst = 0;
    for (let s = C - 3_000; s <= C + 3_000; s += 50) {
      const relief = sampleTerrainReliefForClimate(ring, s, 0, (ts0, ls, u, stepM) =>
        syntheticHeightAt(ring, ts0, ls, u, stepM),
      );
      const c = deriveCloudClimate({ ring, absSM: s, uM: 0, timeS: 0, ...relief, mode: 'auto' });
      if (prevBase !== null) worst = Math.max(worst, Math.abs(c.layer.baseM - prevBase));
      prevBase = c.layer.baseM;
    }
    expect(worst).toBeLessThanOrEqual(12);
  });

  it('samples synthetic terrain relief continuously across tiled hills and valleys', () => {
    const ring = ringSpecFromSeed(0x4152_4357n, 'small').spec;
    const valleyLike = sampleTerrainReliefForClimate(ring, 100, 0, (ts0, localS, uM) =>
      syntheticHeightAt(ring, ts0, localS, uM, 64),
    );
    expect(Number.isFinite(valleyLike.groundHeightM)).toBe(true);
    expect(valleyLike.ridgeProminence01).toBeGreaterThanOrEqual(0);
    expect(valleyLike.ridgeProminence01).toBeLessThanOrEqual(1);
    expect(valleyLike.valleyBasin01).toBeGreaterThanOrEqual(0);
    expect(valleyLike.valleyBasin01).toBeLessThanOrEqual(1);
  });

  it('evaluates opt-in climate-warped weather cleanly without changing clear/overcast or stand-in parity', () => {
    const clear = weatherAtClimate(1_200, -400, 0, 0, 0, 77, 0.7, 0.1, 0.5);
    expect(clear.coverage).toBe(0);

    const overcast = weatherAtClimate(1_200, -400, 0, 0, 1, 77, 0.1, 0.8, 0.9);
    expect(overcast.coverage).toBe(1);

    const standIn = weatherAtStandIn(1_200, -400, 0, 0, 0.45, 77);
    const neutralClimate = weatherAtClimate(1_200, -400, 0, 0, 0.45, 77, 0, 0, 0);
    expect(neutralClimate.coverage).toBeCloseTo(standIn.coverage, 8);
    expect(neutralClimate.cloudType).toBeCloseTo(standIn.cloudType, 8);
    expect(neutralClimate.densityScale).toBeCloseTo(standIn.densityScale, 8);
  });

  it('parses workbench climate/play/camera URL controls and applies state to pass cleanly', () => {
    const parsed = parseCloudsWorkbenchQuery(
      new URLSearchParams('climate=dry-ridge&cam=ridge&s=100&u=-250&play=0'),
    );
    expect(parsed.climate).toBe<CloudClimateMode>('dry-ridge');
    expect(parsed.sM).toBe(100);
    expect(parsed.uM).toBe(-250);
    expect(parsed.movingWeather).toBe(false);
    expect(parsed.cameraPreset).toBe('ridge');

    const mockPass = {
      layer: { ...STAND_IN_LAYER },
      typeModStrength: 1,
      view: emptyViewState(),
    };
    const ring = tunedSpec();
    const state = deriveCloudClimate({
      ring,
      absSM: parsed.sM,
      uM: parsed.uM,
      timeS: ring.rotationS * 0.025,
      mode: parsed.climate,
    });
    applyCloudClimateToPass(mockPass, state);
    expect(mockPass.layer.baseM).toBe(state.layer.baseM);
    expect(mockPass.layer.topM).toBe(state.layer.topM);
    expect(mockPass.typeModStrength).toBe(state.typeModStrength);
  });
});
