import {
  type Feature,
  type Ground,
  INPUT_BUTTONS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
  type Water,
} from '@arcward/core';
import {
  createLightSample,
  dayLengthS,
  duskDurationS,
  lightAtInto,
  timeForDayFraction,
} from '@arcward/light';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { startPath } from '../core/path.ts';
import { stepWorld, TICK_S } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import type { World } from '../core/types.ts';
import { createWorld, DEFAULT_FOV_RAD, setMode, setRing, teleport } from '../core/world.ts';
import { isGliderControllingView } from '../craft/control.ts';
import { craftAirThicknessM, ringOmegaRadS, rotatingFrameAccel } from '../craft/physics.ts';
import { setCraftTier } from '../craft/state.ts';
import { CRAFT_FLAG } from '../craft/types.ts';
import {
  createFlatGround,
  createHeightFieldGround,
  EYE_HEIGHT_M,
  STANDARD_GRAVITY_MPS2,
} from '../player/capsule.ts';
import { getPlayerState, setPlayerGround } from '../player/system.ts';
import { TRAVERSAL_FEEL_FLAG } from '../player/traversal-feel.ts';
import { setWorldWater, sharedRingContext } from '../water/state.ts';
import {
  clearThermalFeatureCache,
  createThermalFeatureCache,
  queryCachedThermalFeatures,
} from './feature-cache.ts';
import {
  collectThermalColumns,
  conditionStrengthFactor,
  createThermalSample,
  evaluateTerminatorThermal,
  evaluateThermalField,
  isThermalPosInOneillWindow,
  MAX_THERMAL_OPTION_B_PAIRS,
  resolveThermalOptionBBandPairs,
  resolveThermalOptionBLandNudgeDir,
  wrapThermalAbsS,
  wrapThermalDeltaS,
} from './field.ts';
import { createGliderState, GLIDER_OPTION_B_WINDOW_FLOOR_M, stepThermalGlide } from './glide.ts';
import {
  getGliderState,
  getThermalState,
  setThermalsFeatureSource,
  setThermalsGround,
  setThermalsReducedMotion,
} from './state.ts';
import { system as thermalsSystem } from './system.ts';
import { DEFAULT_THERMAL_TUNING } from './tuning.ts';
import {
  type GliderControls,
  RING_THERMALS_FLAG,
  type ThermalColumn,
  type ThermalSample,
} from './types.ts';
import { setForceThermalsTsFallback } from './wasm/index.ts';

/** Finds sample times in [0, dayLength) for dawn, noon, dusk, and midnight using `@arcward/light`. */
function findLightPhases(
  spec: RingSpec,
  absS: number,
  u = 0,
  repairedMask = 0,
): { dawnT: number; noonT: number; duskT: number; midnightT: number } {
  const dayS = dayLengthS(spec);
  const duskS = Math.max(1, duskDurationS(spec));
  const dt = Math.max(1, Math.min(duskS * 0.05, 60));
  const sPrev = createLightSample();
  const sCur = createLightSample();
  const sNext = createLightSample();

  const refineTransition = (seedT: number, wantPositive: boolean): number => {
    const windowS = Math.max(duskS * 4, dayS * 0.2);
    const probes = 240;
    let bestT = seedT;
    let bestScore = -1;
    for (let i = 0; i <= probes; i++) {
      const t = seedT - windowS * 0.5 + (i / probes) * windowS;
      lightAtInto(spec, absS, u, t, sCur, repairedMask);
      lightAtInto(spec, absS, u, t - dt, sPrev, repairedMask);
      lightAtInto(spec, absS, u, t + dt, sNext, repairedMask);
      const penumbra = 4 * sCur.sunVisible * (1 - sCur.sunVisible);
      const dv = sNext.sunVisible - sPrev.sunVisible;
      const signed = wantPositive ? dv : -dv;
      if (penumbra > 0.25 && signed > 0 && penumbra * signed > bestScore) {
        bestScore = penumbra * signed;
        bestT = t;
      }
    }
    return bestT;
  };

  const dawnSeed = timeForDayFraction(spec, absS, 0.25);
  const duskSeed = timeForDayFraction(spec, absS, 0.75);
  const noonT = timeForDayFraction(spec, absS, 0.5);
  const midnightT = timeForDayFraction(spec, absS, 0.0);

  return {
    dawnT: refineTransition(dawnSeed, true),
    noonT,
    duskT: refineTransition(duskSeed, false),
    midnightT,
  };
}

describe('sim-ring-thermals — terminator field across all 3 light schemes (#173)', () => {
  it('produces dawn updraft + surge, dusk sink, and zero at steady noon/midnight across squares, orbital, and artificial', () => {
    const squaresSpec = ringSpecFromName('term-squares', presets.great).spec;
    const orbitalSpec = ringSpecFromName('term-orbital', presets.orbital).spec;
    const baseSmall = ringSpecFromName('term-artificial', presets.small).spec;
    const artificialSpec: RingSpec = {
      ...baseSmall,
      light: {
        kind: 'artificial',
        artificial: { kind: 'track-sun', dayLengthS: 3600, phase: 0, condition: 1 },
      },
    };

    const out = createThermalSample();
    for (const spec of [squaresSpec, orbitalSpec, artificialSpec]) {
      const { dawnT, noonT, duskT, midnightT } = findLightPhases(spec, 10_000, 0);

      evaluateTerminatorThermal(spec, 10_000, 0, 200, 200, dawnT, 0, out);
      expect(out.terminatorPhase, `${spec.light.kind} dawn phase`).toBe('dawn');
      expect(out.terminatorLiftMps, `${spec.light.kind} dawn lift`).toBeGreaterThan(1.0);
      expect(out.surgeS, `${spec.light.kind} dawn surge`).toBeGreaterThan(0);
      expect(out.surgeS).toBeLessThanOrEqual(DEFAULT_THERMAL_TUNING.terminatorMaxSurgeMps);

      evaluateTerminatorThermal(spec, 10_000, 0, 200, 200, duskT, 0, out);
      expect(out.terminatorPhase, `${spec.light.kind} dusk phase`).toBe('dusk');
      expect(out.terminatorLiftMps, `${spec.light.kind} dusk sink`).toBeLessThan(-0.2);
      expect(out.surgeS, `${spec.light.kind} dusk surge`).toBe(0);

      evaluateTerminatorThermal(spec, 10_000, 0, 200, 200, noonT, 0, out);
      expect(out.terminatorPhase, `${spec.light.kind} noon phase`).toBe('none');
      expect(out.terminatorLiftMps, `${spec.light.kind} noon lift`).toBe(0);
      expect(out.surgeS).toBe(0);

      evaluateTerminatorThermal(spec, 10_000, 0, 200, 200, midnightT, 0, out);
      expect(out.terminatorPhase, `${spec.light.kind} midnight phase`).toBe('none');
      expect(out.terminatorLiftMps, `${spec.light.kind} midnight lift`).toBe(0);
      expect(out.surgeS).toBe(0);
    }

    // Artificial scheme scales by condition and honours repairedMask when condition === 0.
    const deadArtificial: RingSpec = {
      ...artificialSpec,
      light: {
        kind: 'artificial',
        artificial: { kind: 'track-sun', dayLengthS: 3600, phase: 0, condition: 0 },
      },
    };
    const { dawnT: artDawn } = findLightPhases(artificialSpec, 10_000, 0, 0xffffff);
    evaluateTerminatorThermal(deadArtificial, 10_000, 0, 200, 200, artDawn, 0, out);
    expect(out.terminatorLiftMps).toBe(0);
    expect(out.terminatorPhase).toBe('none');

    evaluateTerminatorThermal(deadArtificial, 10_000, 0, 200, 200, artDawn, 0xffffff, out);
    expect(out.terminatorLiftMps).toBeGreaterThan(0.5);
    expect(out.terminatorPhase).toBe('dawn');

    // Weathered/flickering artificial ring stays exact 0 at noon/midnight and suppresses dead-rail embers.
    const weatheredArtificial: RingSpec = {
      ...artificialSpec,
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 3600, phase: 0, condition: 0.5 },
      },
    };
    const { noonT: artNoon, midnightT: artMidnight } = findLightPhases(
      weatheredArtificial,
      10_000,
      0,
      0,
    );
    evaluateTerminatorThermal(weatheredArtificial, 10_000, 0, 200, 200, artNoon, 0, out);
    expect(out.terminatorLiftMps).toBe(0);
    expect(out.terminatorPhase).toBe('none');
    evaluateTerminatorThermal(weatheredArtificial, 10_000, 0, 200, 200, artMidnight, 0, out);
    expect(out.terminatorLiftMps).toBe(0);
    expect(out.terminatorPhase).toBe('none');

    // Partial repair on dead axis-line ring restores repaired segment 0 while keeping dead segment 12 at 0.
    const deadAxisLine: RingSpec = {
      ...artificialSpec,
      light: {
        kind: 'artificial',
        artificial: { kind: 'axis-line', dayLengthS: 3600, phase: 0, condition: 0 },
      },
    };
    const seg0S = deadAxisLine.circumferenceM * (0.5 / 24);
    const seg12S = deadAxisLine.circumferenceM * (12.5 / 24);
    const { dawnT: axisDawn } = findLightPhases(deadAxisLine, seg0S, 0, 1);
    evaluateTerminatorThermal(deadAxisLine, seg0S, 0, 200, 200, axisDawn, 1, out);
    expect(out.terminatorPhase).toBe('dawn');
    expect(out.terminatorLiftMps).toBeGreaterThan(0.5);
    evaluateTerminatorThermal(deadAxisLine, seg12S, 0, 200, 200, axisDawn, 1, out);
    expect(out.terminatorPhase).toBe('none');
    expect(out.terminatorLiftMps).toBe(0);
  });

  it('returns exact 0 on vacuum rings and at/above craftAirThicknessM, and guards s=0 wrap, huge/negative timeS, and NaN', () => {
    const { spec } = ringSpecFromName('term-vac', presets.small);
    const { dawnT } = findLightPhases(spec, 0, 0);
    const out = createThermalSample();

    const vacuumSpec: RingSpec = {
      ...spec,
      atmosphere: { ...spec.atmosphere, density: 0 },
    };
    evaluateTerminatorThermal(vacuumSpec, 0, 0, 150, 150, dawnT, 0, out);
    expect(out.airDensity).toBe(0);
    expect(out.terminatorLiftMps).toBe(0);
    expect(out.surgeS).toBe(0);

    const topM = craftAirThicknessM(spec);
    evaluateTerminatorThermal(spec, 0, 0, topM, topM, dawnT, 0, out);
    expect(out.airDensity).toBe(0);
    expect(out.terminatorLiftMps).toBe(0);

    // Exact wrap across s = 0 and huge/negative timeS without NaN.
    const sAt0 = createThermalSample();
    const sAtC = createThermalSample();
    evaluateTerminatorThermal(spec, 0, 0, 200, 200, dawnT, 0, sAt0);
    evaluateTerminatorThermal(spec, spec.circumferenceM, 0, 200, 200, dawnT, 0, sAtC);
    expect(sAtC.terminatorLiftMps).toBeCloseTo(sAt0.terminatorLiftMps, 6);

    for (const weirdT of [-1e9, 1e15, Number.NaN, Number.POSITIVE_INFINITY]) {
      evaluateTerminatorThermal(
        spec,
        Number.NaN,
        Number.NaN,
        Number.NaN,
        Number.NaN,
        weirdT,
        0,
        out,
      );
      expect(Number.isFinite(out.terminatorLiftMps)).toBe(true);
      expect(Number.isFinite(out.surgeS)).toBe(true);
      expect(Number.isFinite(out.surgeU)).toBe(true);
      expect(Number.isFinite(out.airDensity)).toBe(true);
    }
  });
});

describe('sim-ring-thermals — spires, waterfalls, rim cascades, seam wrap & custom classes', () => {
  it('collects eligible spires, waterfalls, and condition/ocean-gated rim cascades without ringClass branching', () => {
    const base = ringSpecFromName('col-test', presets.small).spec;
    const customSpec: RingSpec = {
      ...base,
      ringClass: 'custom-halo-99',
      condition: 'pristine',
      oceanFraction: 0.4,
    };

    const features: Feature[] = [
      {
        id: 1,
        kind: 'peak',
        pos: { ts0: 10, s: 12, u: 0, h: 400 },
        score: 0.9,
        sizeM: 90,
        nameSeed: 1,
      },
      {
        id: 2,
        kind: 'ridge',
        pos: { ts0: 12, s: 0, u: 100, h: 250 },
        score: 0.55,
        sizeM: 120,
        nameSeed: 2,
      },
      {
        id: 3,
        kind: 'peak',
        pos: { ts0: 10, s: 20, u: 20, h: 50 },
        score: 0.3, // below spireMinScore -> ignored
        sizeM: 40,
        nameSeed: 3,
      },
      {
        id: 4,
        kind: 'waterfall',
        pos: { ts0: 11, s: 8, u: -80, h: 100 },
        score: 0.8,
        sizeM: 60,
        nameSeed: 4,
      },
      {
        id: 5,
        kind: 'basin',
        pos: { ts0: 10, s: 4, u: 0, h: 0 },
        score: 0.95,
        sizeM: 200,
        nameSeed: 5,
      },
    ];

    const centerPos: RingPos = { ts0: 10, s: 12, u: 0, h: 600 };
    const cols: ThermalColumn[] = [];
    collectThermalColumns(
      customSpec,
      null,
      centerPos,
      1_500,
      cols,
      DEFAULT_THERMAL_TUNING,
      features,
    );

    const spires = cols.filter((c) => c.kind === 'spire');
    const waterfalls = cols.filter((c) => c.kind === 'waterfall');
    expect(spires).toHaveLength(2);
    expect(waterfalls).toHaveLength(1);
    for (const s of spires) {
      expect(s.radiusM).toBeGreaterThanOrEqual(DEFAULT_THERMAL_TUNING.spireMinRadiusM);
      expect(s.radiusM).toBeLessThanOrEqual(DEFAULT_THERMAL_TUNING.spireMaxRadiusM);
      expect(s.heightM).toBeGreaterThanOrEqual(DEFAULT_THERMAL_TUNING.spireMinHeightM);
      expect(s.heightM).toBeLessThanOrEqual(DEFAULT_THERMAL_TUNING.spireMaxHeightM);
      expect(s.peakLiftMps).toBeGreaterThanOrEqual(DEFAULT_THERMAL_TUNING.spireMinLiftMps);
      expect(s.peakLiftMps).toBeLessThanOrEqual(DEFAULT_THERMAL_TUNING.spireMaxLiftMps);
    }
    expect(waterfalls[0]?.radiusM).toBeGreaterThanOrEqual(45);
    expect(waterfalls[0]?.radiusM).toBeLessThanOrEqual(140);

    // Evaluate inside spire core at +400 m above peak crest -> strong spire uplift.
    const { noonT } = findLightPhases(customSpec, 10 * TILE_BASE_M + 12, 0);
    const sample = createThermalSample();
    evaluateThermalField(customSpec, { ts0: 10, s: 12, u: 0, h: 800 }, 400, noonT, cols, 0, sample);
    expect(sample.dominantSource).toBe('spire');
    expect(sample.spireLiftMps).toBeGreaterThan(5);
    expect(sample.liftMps).toBeGreaterThan(5);

    // Evaluate inside waterfall mist -> dominantSource === 'waterfall'.
    evaluateThermalField(
      customSpec,
      { ts0: 11, s: 8, u: -80, h: 200 },
      100,
      noonT,
      cols,
      0,
      sample,
    );
    expect(sample.dominantSource).toBe('waterfall');
    expect(sample.cascadeLiftMps).toBeGreaterThan(2);

    // Rim-cascade belt near +widthM/2: gated by oceanFraction and attenuated by spec.condition.
    const nearRim: RingPos = { ts0: 20, s: 0, u: customSpec.widthM * 0.5 - 500, h: 400 };
    const rimColsPristine: ThermalColumn[] = [];
    collectThermalColumns(customSpec, null, nearRim, 4_000, rimColsPristine);
    const cascades = rimColsPristine.filter((c) => c.kind === 'cascade');
    expect(cascades.length).toBeGreaterThan(0);

    // Determinism: collecting twice gives identical ids & positions.
    const rimColsAgain: ThermalColumn[] = [];
    collectThermalColumns(customSpec, null, nearRim, 4_000, rimColsAgain);
    expect(rimColsAgain).toEqual(rimColsPristine);

    // Dry ring (oceanFraction < 0.02) produces zero rim cascades.
    const drySpec: RingSpec = { ...customSpec, oceanFraction: 0.0 };
    const dryCols: ThermalColumn[] = [];
    collectThermalColumns(drySpec, null, nearRim, 4_000, dryCols);
    expect(dryCols.filter((c) => c.kind === 'cascade')).toHaveLength(0);

    // Condition scaling monotonicity: pristine > weathered > failing > wrecked.
    expect(conditionStrengthFactor('pristine')).toBeGreaterThan(
      conditionStrengthFactor('weathered'),
    );
    expect(conditionStrengthFactor('weathered')).toBeGreaterThan(
      conditionStrengthFactor('failing'),
    );
    expect(conditionStrengthFactor('failing')).toBeGreaterThan(conditionStrengthFactor('wrecked'));

    const wreckedSpec: RingSpec = { ...customSpec, condition: 'wrecked' };
    const rimColsWrecked: ThermalColumn[] = [];
    collectThermalColumns(wreckedSpec, null, nearRim, 4_000, rimColsWrecked);
    const samplePristine = createThermalSample();
    const sampleWrecked = createThermalSample();
    const targetCol = cascades[0] as ThermalColumn;
    const probePos: RingPos = { ...targetCol.pos, h: 400 };
    evaluateThermalField(customSpec, probePos, 400, noonT, rimColsPristine, 0, samplePristine);
    evaluateThermalField(wreckedSpec, probePos, 400, noonT, rimColsWrecked, 0, sampleWrecked);
    expect(samplePristine.dominantSource).toBe('cascade');
    expect(samplePristine.cascadeLiftMps).toBeGreaterThan(sampleWrecked.cascadeLiftMps * 2);
  });

  it('wraps thermal columns exactly across s = 0 at great-ring scale and returns 0 lift in vacuum', () => {
    const { spec } = ringSpecFromName('great-seam', presets.great);
    const lastTs0 = tilesAround(0, spec.circumferenceM) - 1;
    const seamCol: ThermalColumn = {
      id: 'spire:peak:seam',
      kind: 'spire',
      pos: { ts0: lastTs0, s: 56, u: 0, h: 100 },
      radiusM: 120,
      heightM: 2_500,
      peakLiftMps: 14,
      conditionScale: 1,
    };
    const interiorCol: ThermalColumn = {
      ...seamCol,
      id: 'spire:peak:interior',
      pos: { ts0: 500, s: 56, u: 0, h: 100 },
    };

    const { noonT } = findLightPhases(spec, 0, 0);
    const outSeam = createThermalSample();
    const outInterior = createThermalSample();
    // 12 m spinward across s = 0 (lastTs0, s=56 -> ts0=0, s=4).
    evaluateThermalField(spec, { ts0: 0, s: 4, u: 0, h: 500 }, 400, noonT, [seamCol], 0, outSeam);
    evaluateThermalField(
      spec,
      { ts0: 501, s: 4, u: 0, h: 500 },
      400,
      noonT,
      [interiorCol],
      0,
      outInterior,
    );
    expect(outSeam.spireLiftMps).toBeGreaterThan(8);
    expect(outSeam.spireLiftMps).toBeCloseTo(outInterior.spireLiftMps, 6);

    // Vacuum ring returns exact 0 lift even inside the core of a strong spire.
    const vacSpec: RingSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    const outVac = createThermalSample();
    evaluateThermalField(vacSpec, { ts0: 0, s: 4, u: 0, h: 500 }, 400, noonT, [seamCol], 0, outVac);
    expect(outVac.liftMps).toBe(0);
    expect(outVac.spireLiftMps).toBe(0);
    expect(outVac.dominantSource).toBe('none');

    // Real @arcward/worldgen RingContext integration executes deterministically without error.
    const smallSpec = ringSpecFromName('worldgen-thermal', presets.small).spec;
    const wgCtx = ringContext(smallSpec);
    const wgCols: ThermalColumn[] = [];
    collectThermalColumns(smallSpec, wgCtx, { ts0: 100, s: 0, u: 0, h: 300 }, 1_500, wgCols);
    for (const c of wgCols) {
      expect(Number.isFinite(c.radiusM) && c.radiusM > 0).toBe(true);
      expect(Number.isFinite(c.heightM) && c.heightM > 0).toBe(true);
      expect(Number.isFinite(c.peakLiftMps) && c.peakLiftMps > 0).toBe(true);
    }
  });
});

describe('sim-ring-thermals — MV2 glider aerodynamics, rotating frame, and touchdown', () => {
  it('maintains ~10:1 glide ratio in still air, climbs in +8 m/s thermal, and rides terminator tailwind surge', () => {
    const { spec } = ringSpecFromName('glide-aero', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const calm = createThermalSample();
    calm.airDensity = 1;
    calm.effectiveG = spec.gravityG;

    const glider = createGliderState({ ts0: 10, s: 0, u: 0, h: 500 }, spec.circumferenceM);
    glider.active = true;
    glider.velS = DEFAULT_THERMAL_TUNING.gliderCruiseSpeedMps;
    glider.velH = -1.8;

    const controls: GliderControls = {
      forward: 0,
      strafe: 0,
      flare: false,
      dive: false,
      yaw: 0,
      pitch: 0,
    };

    for (let i = 0; i < 180; i++) {
      stepThermalGlide(glider, spec, ground, null, calm, controls, TICK_S);
    }
    expect(glider.active).toBe(true);
    expect(glider.airspeedMps).toBeGreaterThanOrEqual(DEFAULT_THERMAL_TUNING.gliderMinSpeedMps);
    expect(glider.airspeedMps).toBeLessThanOrEqual(DEFAULT_THERMAL_TUNING.gliderMaxSpeedMps);
    const ld = glider.airspeedMps / Math.max(0.01, -glider.velH);
    expect(ld).toBeGreaterThan(8);
    expect(ld).toBeLessThan(12);

    // Entering a +8 m/s dawn terminator thermal with +10 m/s spinward surge climbs smoothly and accelerates ground speed.
    const startH = glider.pos.h;
    const thermal = createThermalSample();
    thermal.airDensity = 1;
    thermal.liftMps = 8.0;
    thermal.terminatorLiftMps = 8.0;
    thermal.surgeS = 10.0;
    thermal.dominantSource = 'terminator';
    thermal.terminatorPhase = 'dawn';

    for (let i = 0; i < 120; i++) {
      stepThermalGlide(glider, spec, ground, null, thermal, controls, TICK_S);
    }
    expect(glider.velH).toBeGreaterThan(3.0);
    expect(glider.pos.h).toBeGreaterThan(startH + 5);
    expect(glider.velS).toBeGreaterThan(DEFAULT_THERMAL_TUNING.gliderCruiseSpeedMps + 5);
  });

  it('matches rotatingFrameAccel effectiveG unloading, climb Coriolis deflection, and reducedMotion roll scaling', () => {
    const { spec } = ringSpecFromName('glide-bishop', presets.bishop);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const omega = ringOmegaRadS(spec);
    const expectedRot = { aS: 0, aU: 0, aH: 0 };

    // Anti-spinward gliding (yaw = PI, velS < 0) lowers apparent gravity exactly per rotatingFrameAccel.
    const antiSpin = createGliderState({ ts0: 10, s: 0, u: 0, h: 400 }, spec.circumferenceM);
    antiSpin.active = true;
    antiSpin.velS = -22;
    const calm = createThermalSample();
    calm.airDensity = 1;
    const antiControls: GliderControls = {
      forward: 1,
      strafe: 0,
      flare: false,
      dive: true,
      yaw: Math.PI,
      pitch: 0,
    };
    for (let i = 0; i < 60; i++) {
      stepThermalGlide(antiSpin, spec, ground, null, calm, antiControls, TICK_S);
    }
    rotatingFrameAccel(
      spec.radiusM,
      omega,
      antiSpin.pos.h,
      antiSpin.velS,
      antiSpin.velH,
      expectedRot,
    );
    const expectedG = -expectedRot.aH / STANDARD_GRAVITY_MPS2;
    expect(antiSpin.effectiveG).toBeLessThan(spec.gravityG);
    expect(antiSpin.effectiveG).toBeCloseTo(expectedG, 5);

    // Climbing (+velH) induces spinward (+s) Coriolis deflection relative to descending (-velH).
    const climber = createGliderState({ ts0: 20, s: 0, u: 0, h: 400 }, spec.circumferenceM);
    climber.active = true;
    climber.velU = 18;
    const descender = createGliderState({ ts0: 20, s: 0, u: 0, h: 400 }, spec.circumferenceM);
    descender.active = true;
    descender.velU = 18;

    const liftThermal = createThermalSample();
    liftThermal.airDensity = 1;
    liftThermal.liftMps = 12;
    const sinkThermal = createThermalSample();
    sinkThermal.airDensity = 1;
    sinkThermal.liftMps = -4;
    const acrossControls: GliderControls = {
      forward: 0,
      strafe: 0,
      flare: false,
      dive: false,
      yaw: Math.PI / 2,
      pitch: 0,
    };
    for (let i = 0; i < 60; i++) {
      stepThermalGlide(climber, spec, ground, null, liftThermal, acrossControls, TICK_S);
      stepThermalGlide(descender, spec, ground, null, sinkThermal, acrossControls, TICK_S);
    }
    expect(climber.velS).toBeGreaterThan(descender.velS);

    // reducedMotion scales comfort bank rollRad by 0.25.
    const normalBank = createGliderState({ ts0: 10, s: 0, u: 0, h: 300 }, spec.circumferenceM);
    normalBank.active = true;
    normalBank.velS = 18;
    const reducedBank = createGliderState({ ts0: 10, s: 0, u: 0, h: 300 }, spec.circumferenceM);
    reducedBank.active = true;
    reducedBank.velS = 18;
    for (let i = 0; i < 90; i++) {
      stepThermalGlide(
        normalBank,
        spec,
        ground,
        null,
        calm,
        {
          forward: 0,
          strafe: 1,
          flare: false,
          dive: false,
          yaw: 0,
          pitch: 0,
          reducedMotion: false,
        },
        TICK_S,
      );
      stepThermalGlide(
        reducedBank,
        spec,
        ground,
        null,
        calm,
        { forward: 0, strafe: 1, flare: false, dive: false, yaw: 0, pitch: 0, reducedMotion: true },
        TICK_S,
      );
    }
    expect(Math.abs(normalBank.rollRad)).toBeGreaterThan(0.12);
    expect(Math.abs(normalBank.rollRad)).toBeLessThanOrEqual(
      DEFAULT_THERMAL_TUNING.gliderMaxComfortRollRad + 1e-6,
    );
    expect(Math.abs(reducedBank.rollRad)).toBeLessThanOrEqual(
      DEFAULT_THERMAL_TUNING.gliderMaxComfortRollRad *
        DEFAULT_THERMAL_TUNING.gliderReducedMotionRollScale +
        1e-6,
    );
    expect(Math.abs(reducedBank.rollRad)).toBeCloseTo(Math.abs(normalBank.rollRad) * 0.25, 2);
  });

  it('disengages cleanly on ground and water touchdown without bounce or NaN', () => {
    const { spec } = ringSpecFromName('glide-land', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 10);
    const calm = createThermalSample();
    calm.airDensity = 1;

    const lander = createGliderState({ ts0: 5, s: 0, u: 0, h: 12 }, spec.circumferenceM);
    lander.active = true;
    lander.velS = 18;
    lander.velH = -3;
    for (let i = 0; i < 120 && lander.active; i++) {
      stepThermalGlide(
        lander,
        spec,
        ground,
        null,
        calm,
        { forward: 0, strafe: 0, flare: false, dive: true, yaw: 0, pitch: 0 },
        TICK_S,
      );
    }
    expect(lander.active).toBe(false);
    expect(lander.velH).toBe(0);
    expect(lander.rollRad).toBe(0);
    expect(lander.pos.h).toBeCloseTo(10, 2);

    // Water touchdown disengages cleanly at surface without NaN.
    const deepBed = createFlatGround(spec.circumferenceM, -10);
    const lake: Water = {
      waterAt: () => ({ kind: 'lake', surfaceM: 5, depthM: 15, flowS: 0, flowU: 0 }),
    };
    const splasher = createGliderState({ ts0: 5, s: 0, u: 0, h: 6.5 }, spec.circumferenceM);
    splasher.active = true;
    splasher.velS = 16;
    splasher.velH = -2.5;
    for (let i = 0; i < 120 && splasher.active; i++) {
      stepThermalGlide(
        splasher,
        spec,
        deepBed,
        lake,
        calm,
        { forward: 0, strafe: 0, flare: false, dive: true, yaw: 0, pitch: 0 },
        TICK_S,
      );
    }
    expect(splasher.active).toBe(false);
    expect(Number.isFinite(splasher.pos.h)).toBe(true);
    expect(splasher.pos.h).toBeGreaterThanOrEqual(4.5);

    // Non-finite inputs never poison glider state with NaN.
    const nanGlider = createGliderState({ ts0: 5, s: 0, u: 0, h: 300 }, spec.circumferenceM);
    nanGlider.active = true;
    const nanThermal = createThermalSample();
    nanThermal.liftMps = Number.NaN;
    nanThermal.surgeS = Number.POSITIVE_INFINITY;
    nanThermal.surgeU = Number.NEGATIVE_INFINITY;
    stepThermalGlide(
      nanGlider,
      spec,
      ground,
      null,
      nanThermal,
      {
        forward: Number.NaN,
        strafe: Number.NaN,
        flare: false,
        dive: false,
        yaw: Number.NaN,
        pitch: Number.NaN,
      },
      TICK_S,
    );
    expect(Number.isFinite(nanGlider.pos.s)).toBe(true);
    expect(Number.isFinite(nanGlider.pos.u)).toBe(true);
    expect(Number.isFinite(nanGlider.pos.h)).toBe(true);
    expect(Number.isFinite(nanGlider.velS)).toBe(true);
    expect(Number.isFinite(nanGlider.velU)).toBe(true);
    expect(Number.isFinite(nanGlider.velH)).toBe(true);
    expect(Number.isFinite(nanGlider.rollRad)).toBe(true);
    expect(Number.isFinite(nanGlider.airspeedMps)).toBe(true);
  });
});

describe('sim-ring-thermals — auto-discovered system (order: 125), isolation, & budget', () => {
  it('auto-discovers at order 125 and is completely inert when ?flags=ring-thermals is absent', () => {
    const systems = discoverSystems();
    const names = systems.map((s) => s.name);
    expect(names).toContain('thermals');
    const playerIdx = names.indexOf('player');
    const craftIdx = names.indexOf('craft');
    const thermalsIdx = names.indexOf('thermals');
    const surveyIdx = names.indexOf('survey');
    expect(playerIdx).toBeLessThan(craftIdx);
    expect(craftIdx).toBeLessThan(thermalsIdx);
    expect(thermalsIdx).toBeLessThan(surveyIdx);
    expect(systems[thermalsIdx]?.order).toBe(125);

    const { spec } = ringSpecFromName('sys-inert', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);

    const wWith = createWorld([]);
    const wWithout = createWorld([]);
    setPlayerGround(wWith, ground);
    setPlayerGround(wWithout, ground);
    setRing(wWith, spec, { ts0: 5, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setRing(wWithout, spec, { ts0: 5, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);

    const systemsWithout = systems.filter((s) => s.name !== 'thermals');
    const cWith = { x: 0, y: 0 };
    const cWithout = { x: 0, y: 0 };
    for (let i = 0; i < 30; i++) {
      const inp = input({ moveY: 1, buttons: i === 2 ? INPUT_BUTTONS.jump : 0 });
      stepWorld(wWith, systems, inp, cWith, TICK_S);
      stepWorld(wWithout, systemsWithout, inp, cWithout, TICK_S);
    }
    expect(getThermalState(wWith)).toBeNull();
    expect(getGliderState(wWith)).toBeNull();
    expect(wWith.view.pos).toEqual(wWithout.view.pos);
  });

  it('yields to fly mode, scripted paths, and mounted craft while keeping thermal telemetry live', () => {
    const systems = discoverSystems();
    const { spec } = ringSpecFromName('sys-yield', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);

    const world = createWorld([RING_THERMALS_FLAG, CRAFT_FLAG]);
    setPlayerGround(world, ground);
    setThermalsGround(world, ground);
    setRing(world, spec, { ts0: 5, s: 0, u: 0, h: 40 }, [0, 0]);
    const consumed = { x: 0, y: 0 };

    // Fly mode: yields glider, still samples thermal field.
    setMode(world, 'fly');
    stepWorld(world, systems, input(), consumed, TICK_S);
    expect(getThermalState(world)).not.toBeNull();
    expect(getGliderState(world)?.active).toBe(false);

    // Mounted craft: yields glider cleanly, thermal state remains live.
    setMode(world, 'walk');
    setCraftTier(world, 'flycycle');
    stepWorld(world, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.jump }), consumed, TICK_S);
    expect(getGliderState(world)?.active).toBe(false);
    expect(getThermalState(world)).not.toBeNull();

    // Scripted path: yields glider cleanly.
    setCraftTier(world, 'none');
    startPath(world, [
      { atS: 0, pos: { ts0: 5, s: 0, u: 0, h: 20 }, look: [0, 0] },
      { atS: 1, pos: { ts0: 5, s: 20, u: 0, h: 20 }, look: [0, 0] },
    ]);
    stepWorld(world, systems, input({ buttons: INPUT_BUTTONS.jump }), consumed, TICK_S);
    expect(getGliderState(world)?.active).toBe(false);
  });

  it('deploys glider on airborne double-jump without player velocity wipe, climbs in spire thermal, and disengages on teleport/touchdown', () => {
    const systems = discoverSystems();
    const { spec } = ringSpecFromName('sys-glide', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const world = createWorld([RING_THERMALS_FLAG]);
    setPlayerGround(world, ground);
    setThermalsGround(world, ground);
    setThermalsReducedMotion(world, true);
    setThermalsFeatureSource(world, () => [
      {
        id: 77,
        kind: 'peak',
        pos: { ts0: 5, s: 10, u: 0, h: 0 },
        score: 0.95,
        sizeM: 120,
        nameSeed: 77,
      },
    ]);

    // Start airborne 25 m above flat ground so a mid-air jump deploys the glider cleanly.
    setRing(world, spec, { ts0: 5, s: 0, u: 0, h: 25 + EYE_HEIGHT_M }, [0, 0]);
    const consumed = { x: 0, y: 0 };

    // Tick 0-2: fall airborne so `wasAirborne` arms cleanly.
    stepWorld(world, systems, input(), consumed, TICK_S);
    stepWorld(world, systems, input(), consumed, TICK_S);
    expect(getGliderState(world)?.active).toBe(false);

    // Tick 3: press jump in mid-air -> glider deploys!
    stepWorld(
      world,
      systems,
      input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
      consumed,
      TICK_S,
    );
    expect(getGliderState(world)?.active).toBe(true);
    const hAfterDeploy = world.view.pos.h;

    // Fly forward into the spire thermal across 60 ticks: player/system.ts must NOT wipe glider velocity, and glider climbs!
    for (let i = 0; i < 60; i++) {
      stepWorld(world, systems, input({ moveY: 0, moveX: 0.5, jumpPresses: 1 }), consumed, TICK_S);
    }
    const gState = getGliderState(world);
    expect(gState?.active).toBe(true);
    expect(gState?.airspeedMps).toBeGreaterThanOrEqual(DEFAULT_THERMAL_TUNING.gliderMinSpeedMps);
    expect(world.view.pos.h).toBeGreaterThan(hAfterDeploy + 2);
    expect(Math.abs(gState?.rollRad ?? 0)).toBeLessThanOrEqual(
      DEFAULT_THERMAL_TUNING.gliderMaxComfortRollRad *
        DEFAULT_THERMAL_TUNING.gliderReducedMotionRollScale +
        1e-6,
    );

    // External teleport disengages gliding immediately.
    teleport(world, { ts0: 20, s: 0, u: 0, h: 50 }, [0, 0]);
    stepWorld(world, systems, input({ jumpPresses: 1 }), consumed, TICK_S);
    expect(getGliderState(world)?.active).toBe(false);
  });

  it('meets steady-state per-tick CPU budget (< 0.05 ms real budget; 10x CI cap 0.5 ms per AGENTS.md rule 9)', async () => {
    const { spec } = ringSpecFromName('sys-budget', presets.great);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const sample = createThermalSample();
    const cols: ThermalColumn[] = [];
    collectThermalColumns(
      spec,
      null,
      { ts0: 100, s: 0, u: spec.widthM * 0.5 - 500, h: 400 },
      DEFAULT_THERMAL_TUNING.spireQueryRadiusM,
      cols,
      DEFAULT_THERMAL_TUNING,
      [
        {
          id: 1,
          kind: 'peak',
          pos: { ts0: 100, s: 20, u: spec.widthM * 0.5 - 500, h: 100 },
          score: 0.9,
          sizeM: 120,
          nameSeed: 1,
        },
      ],
    );
    const glider = createGliderState(
      { ts0: 100, s: 0, u: spec.widthM * 0.5 - 500, h: 500 },
      spec.circumferenceM,
    );
    glider.active = true;
    glider.velS = 18;
    const controls: GliderControls = {
      forward: 0,
      strafe: 0.2,
      flare: false,
      dive: false,
      yaw: 0,
      pitch: 0,
    };

    const iters = 1_000;
    const m = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        evaluateThermalField(spec, glider.pos, glider.pos.h, i * TICK_S, cols, 0, sample);
        stepThermalGlide(glider, spec, ground, null, sample, controls, TICK_S);
        if (!glider.active) {
          glider.pos.h = 500;
          glider.active = true;
        }
      }
    });
    const perTickMs = m.normalisedMs / iters;
    console.log(
      `[sim-ring-thermals] steady-state evaluateThermalField + stepThermalGlide (${iters} ticks/round): ${(perTickMs * 1000).toFixed(2)} us/tick after runner factor ${m.runnerFactor.toFixed(2)} (real budget 50 us)`,
    );
    // Real budget: 0.05 ms (50 us); test fails only at 10x = 0.5 ms per AGENTS.md rule 9.
    expect(perTickMs).toBeLessThan(0.5);
  });

  it('isolates cross-ring & flag-disable glider state, guards 1e200 velocities from NaN/Infinity, and emits water splashdown reason (#1549)', () => {
    const systems = discoverSystems();
    const { spec: ringA } = ringSpecFromName('therm-a', presets.small);
    const { spec: ringB } = ringSpecFromName('therm-b', presets.tuned);
    const groundA = createFlatGround(ringA.circumferenceM, 0);
    const groundB = createFlatGround(ringB.circumferenceM, 0);

    const flags = new Set<string>([RING_THERMALS_FLAG]);
    const world = createWorld(flags);
    setPlayerGround(world, groundA);
    setThermalsGround(world, groundA);
    setThermalsFeatureSource(world, () => [
      {
        id: 1,
        kind: 'peak',
        pos: { ts0: 10, s: 0, u: 0, h: 0 },
        score: 0.95,
        sizeM: 200,
        nameSeed: 1,
      },
    ]);
    setRing(world, ringA, { ts0: 10, s: 0, u: 0, h: 40 + EYE_HEIGHT_M }, [0, 0]);
    const consumed = { x: 0, y: 0 };

    // Deploy glider on Ring A above a spire thermal.
    stepWorld(world, systems, input(), consumed, TICK_S);
    stepWorld(world, systems, input(), consumed, TICK_S);
    stepWorld(
      world,
      systems,
      input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
      consumed,
      TICK_S,
    );
    expect(getGliderState(world)?.active).toBe(true);
    expect(getThermalState(world)?.dominantSource).toBe('spire');

    // 1. Immediately after setRing(world, ringB, ...), getters MUST return null (zero cross-ring leak).
    const events: Array<{ name: string; data?: Record<string, unknown> }> = [];
    const spy = vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });
    try {
      setRing(world, ringB, { ts0: 10, s: 0, u: 0, h: 40 + EYE_HEIGHT_M }, [0, 0]);
      expect(getThermalState(world)).toBeNull();
      expect(getGliderState(world)).toBeNull();

      // Stepping on Ring B inside a spire thermal must re-emit 'thermals.source.enter' (reset lastDominantSource).
      setPlayerGround(world, groundB);
      setThermalsGround(world, groundB);
      stepWorld(world, systems, input({ jumpPresses: 1 }), consumed, TICK_S);
      expect(getGliderState(world)?.active).toBe(false);
      expect(
        events.some((e) => e.name === 'thermals.source.enter' && e.data?.source === 'spire'),
      ).toBe(true);

      // 2. Removing RING_THERMALS_FLAG mid-glide disengages active glider cleanly on tick.
      stepWorld(world, systems, input({ jumpPresses: 1 }), consumed, TICK_S);
      stepWorld(
        world,
        systems,
        input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }),
        consumed,
        TICK_S,
      );
      expect(getGliderState(world)?.active).toBe(true);
      (world.flags as Set<string>).delete(RING_THERMALS_FLAG);
      stepWorld(world, systems, input({ jumpPresses: 2 }), consumed, TICK_S);
      expect(getGliderState(world)).toBeNull();
      (world.flags as Set<string>).add(RING_THERMALS_FLAG);
      stepWorld(world, systems, input({ jumpPresses: 2 }), consumed, TICK_S);
      expect(getGliderState(world)?.active).toBe(false);

      // 3. Descending onto deep sea emits reason: 'water' instead of 'touchdown'.
      const deepSea: Water = {
        waterAt: () => ({ kind: 'sea', surfaceM: 10, depthM: 25, flowS: 0, flowU: 0 }),
      };
      setWorldWater(world, deepSea);
      setThermalsFeatureSource(world, () => []);
      teleport(world, { ts0: 10, s: 0, u: 0, h: 16 + EYE_HEIGHT_M }, [0, 0]);
      stepWorld(world, systems, input({ jumpPresses: 2 }), consumed, TICK_S);
      stepWorld(world, systems, input({ jumpPresses: 2 }), consumed, TICK_S);
      stepWorld(
        world,
        systems,
        input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 3 }),
        consumed,
        TICK_S,
      );
      expect(getGliderState(world)?.active).toBe(true);
      events.length = 0;
      for (let i = 0; i < 400 && getGliderState(world)?.active; i++) {
        stepWorld(
          world,
          systems,
          input({ buttons: INPUT_BUTTONS.crouch, jumpPresses: 3 }),
          consumed,
          TICK_S,
        );
      }
      expect(getGliderState(world)?.active).toBe(false);
      expect(
        events.some((e) => e.name === 'thermals.glide.end' && e.data?.reason === 'water'),
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }

    // 4. Extreme 1e200 velocities in stepThermalGlide must remain strictly finite (zero NaN/Infinity).
    const glider = createGliderState({ ts0: 10, s: 0, u: 0, h: 500 }, ringA.circumferenceM);
    glider.active = true;
    glider.velS = 1e200;
    glider.velU = -1e200;
    glider.velH = 1e200;
    const sample = createThermalSample();
    sample.airDensity = 1;
    stepThermalGlide(
      glider,
      ringA,
      groundA,
      null,
      sample,
      { forward: 1, strafe: 0, flare: false, dive: false, yaw: 0, pitch: 0 },
      TICK_S,
    );
    expect(Number.isFinite(glider.pos.ts0)).toBe(true);
    expect(Number.isFinite(glider.pos.s)).toBe(true);
    expect(Number.isFinite(glider.pos.u)).toBe(true);
    expect(Number.isFinite(glider.pos.h)).toBe(true);
    expect(Number.isFinite(glider.velS)).toBe(true);
    expect(Number.isFinite(glider.velU)).toBe(true);
    expect(Number.isFinite(glider.velH)).toBe(true);
    expect(Number.isFinite(glider.effectiveG)).toBe(true);
    expect(Number.isFinite(glider.airspeedMps)).toBe(true);

    // 5. NaN / Infinity velocities must reset to 0 (never clamp to -MAX_GLIDER_VEL_MPS).
    const nanGlider = createGliderState({ ts0: 10, s: 0, u: 0, h: 500 }, ringA.circumferenceM);
    nanGlider.active = true;
    nanGlider.velS = Number.NaN;
    nanGlider.velU = Number.POSITIVE_INFINITY;
    nanGlider.velH = Number.NaN;
    stepThermalGlide(
      nanGlider,
      ringA,
      groundA,
      null,
      sample,
      { forward: 0, strafe: 0, flare: false, dive: false, yaw: 0, pitch: 0 },
      TICK_S,
    );
    expect(nanGlider.active).toBe(true);
    expect(Math.abs(nanGlider.velS)).toBeLessThan(50);
    expect(Math.abs(nanGlider.velU)).toBeLessThan(50);
    expect(Math.abs(nanGlider.velH)).toBeLessThan(50);
  });

  it('resets runtime on degenerate ring dimensions, guards ts0/dtS overflow, and skips Infinity columns (#1803)', () => {
    const ring = ringSpecFromName('amber-reach', presets.small).spec;
    const flat = createFlatGround(ring.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    // 1. Switching from an active gliding ring to a degenerate ring (widthM = 0) resets glider & sample cleanly.
    const world = createWorld([RING_THERMALS_FLAG, 'no-sim-water']);
    setRing(world, ring, { ts0: 10, s: 0, u: 0, h: 40 + EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(world, flat);
    setThermalsGround(world, flat);
    stepWorld(world, systems, input({ jumpPresses: 0 }), consumed, TICK_S);
    stepWorld(
      world,
      systems,
      input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
      consumed,
      TICK_S,
    );
    expect(getGliderState(world)?.active).toBe(true);

    world.ring = { ...ring, widthM: 0 };
    stepWorld(world, systems, input({ jumpPresses: 1 }), consumed, TICK_S);
    expect(getGliderState(world)).toBeNull();
    expect(getThermalState(world)).toBeNull();

    // Switching back to a valid ring starts cleanly without stale active glide.
    setRing(world, ring, { ts0: 10, s: 0, u: 0, h: 40 + EYE_HEIGHT_M }, [0, 0]);
    stepWorld(world, systems, input({ jumpPresses: 1 }), consumed, TICK_S);
    expect(getGliderState(world)?.active).toBe(false);

    // 2. Extreme ts0 (1e308) and Infinity column fields stay strictly finite in evaluateThermalField.
    const out = createThermalSample();
    evaluateThermalField(
      ring,
      { ts0: 1e308, s: 12, u: 0, h: 200 },
      200,
      1000,
      [
        {
          id: 'inf-col',
          kind: 'spire',
          pos: { ts0: 0, s: 0, u: 0, h: 0 },
          radiusM: Number.POSITIVE_INFINITY,
          heightM: Number.POSITIVE_INFINITY,
          peakLiftMps: Number.POSITIVE_INFINITY,
          conditionScale: 1,
        },
      ],
      0,
      out,
    );
    expect(Number.isFinite(out.liftMps)).toBe(true);
    expect(Number.isFinite(out.terminatorLiftMps)).toBe(true);
    expect(Number.isFinite(out.spireLiftMps)).toBe(true);
    expect(out.spireLiftMps).toBe(0);

    // 3. Huge dtS (1e308) in stepThermalGlide does not overflow glider pos to NaN.
    const glider = createGliderState({ ts0: 10, s: 0, u: 0, h: 500 }, ring.circumferenceM);
    glider.active = true;
    glider.velS = 20;
    glider.velU = 5;
    glider.velH = 2;
    const sample = createThermalSample();
    sample.airDensity = 1;
    stepThermalGlide(
      glider,
      ring,
      flat,
      null,
      sample,
      { forward: 0, strafe: 0, flare: false, dive: false, yaw: 0, pitch: 0 },
      1e308,
    );
    expect(Number.isFinite(glider.pos.ts0)).toBe(true);
    expect(Number.isFinite(glider.pos.s)).toBe(true);
    expect(Number.isFinite(glider.pos.u)).toBe(true);
    expect(Number.isFinite(glider.pos.h)).toBe(true);
    expect(Number.isFinite(glider.effectiveG)).toBe(true);
  });

  it('guards extreme ts0 cascade collection, nullish inputs, overflow column radii, and throwing ground/water/feature providers', () => {
    const smallPreset = presets.small;
    if (!smallPreset) throw new Error('missing small preset');
    const ring = ringSpecFromName('thermals-hardening-seed', smallPreset).spec;

    // 1. Extreme ts0 (1e307) in collectThermalColumns wraps cleanly without NaN centerCell.
    const cols: ThermalColumn[] = [];
    collectThermalColumns(
      ring,
      null,
      { ts0: 1e307, s: 12, u: ring.widthM * 0.5 - 500, h: 100 },
      30_000,
      cols,
      DEFAULT_THERMAL_TUNING,
      [null as unknown as Feature],
    );
    expect(cols.every((c) => Number.isFinite(c.pos.ts0) && Number.isFinite(c.pos.s))).toBe(true);

    // 2. Huge queryRadiusM bounds cascade scan cleanly without hanging.
    const bounded = collectThermalColumns(
      ring,
      null,
      { ts0: 0, s: 0, u: ring.widthM * 0.5 - 500, h: 100 },
      1e12,
      [],
      DEFAULT_THERMAL_TUNING,
      null,
    );
    expect(Array.isArray(bounded)).toBe(true);

    // 3. Nullish spec/light/out/columns holes & huge radiusM stay strictly finite in evaluateThermalField.
    const noLightRing = { ...ring, light: null as unknown as RingSpec['light'] };
    const sample = evaluateThermalField(noLightRing, { ts0: 0, s: 0, u: 0, h: 100 }, 100, 1000, [
      null as unknown as ThermalColumn,
      {
        id: 'huge-r',
        kind: 'spire',
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        radiusM: 1e200,
        heightM: 1000,
        peakLiftMps: 5,
        conditionScale: 1,
      },
    ]);
    expect(Number.isFinite(sample.liftMps)).toBe(true);
    expect(sample.spireLiftMps).toBeGreaterThan(0);
    expect(
      evaluateThermalField(
        null as unknown as RingSpec,
        null as unknown as RingPos,
        0,
        0,
        null as unknown as ThermalColumn[],
      ).liftMps,
    ).toBe(0);

    // 4. Nullish state/pos/controls & throwing ground/water in glide & state/system stay isolated.
    const g0 = createGliderState(null as unknown as RingPos, ring.circumferenceM);
    g0.active = true;
    const throwingGround: Ground = {
      heightAt: () => {
        throw new Error('height boom');
      },
      sweepCapsule: () => {
        throw new Error('sweep boom');
      },
    };
    const throwingWater: Water = {
      waterAt: () => {
        throw new Error('water boom');
      },
    };
    expect(() =>
      stepThermalGlide(
        g0,
        ring,
        throwingGround,
        throwingWater,
        null as unknown as ThermalSample,
        null as unknown as Parameters<typeof stepThermalGlide>[5],
        TICK_S,
      ),
    ).not.toThrow();
    expect(Number.isFinite(g0.pos.h)).toBe(true);
    expect(Number.isFinite(g0.altAglM)).toBe(true);

    expect(getThermalState(null as unknown as World)).toBeNull();
    expect(getGliderState(null as unknown as World)).toBeNull();
    expect(() => setThermalsGround(null as unknown as World, null)).not.toThrow();
    expect(() => setThermalsReducedMotion(null as unknown as World, true)).not.toThrow();
    expect(() => setThermalsFeatureSource(null as unknown as World, null)).not.toThrow();
    expect(() => thermalsSystem.tick(null as unknown as World, TICK_S)).not.toThrow();

    const w = createWorld([RING_THERMALS_FLAG, 'no-sim-water']);
    setRing(w, ring, { ts0: 1, s: 0, u: 0, h: 100 }, [0, 0]);
    setThermalsGround(w, throwingGround);
    setThermalsFeatureSource(w, () => {
      throw new Error('feature boom');
    });
    expect(() => thermalsSystem.tick(w, TICK_S)).not.toThrow();
    expect(getThermalState(w)).not.toBeNull();
  });

  it('wraps collectThermalColumns rim cascades at ts0=1e308, guards partial light/tuning/ground holes, and passes 64-trial fuzz', () => {
    function makePrng(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
    }

    // 1. collectThermalColumns must preserve rim cascades even at pos.ts0 = 1e308.
    const oceanSpec: RingSpec = {
      ...ringSpecFromName('amber-reach', presets.small).spec,
      oceanFraction: 0.9,
    };
    const rimU = oceanSpec.widthM * 0.49;
    const hugeTs0 = 1e308;
    const tilesPerRing = oceanSpec.circumferenceM / TILE_BASE_M;
    const wrappedTs0 = ((hugeTs0 % tilesPerRing) + tilesPerRing) % tilesPerRing;
    const colsHuge = collectThermalColumns(
      oceanSpec,
      null,
      { ts0: hugeTs0, s: 12, u: rimU, h: 120 },
      12_000,
    );
    const colsWrap = collectThermalColumns(
      oceanSpec,
      null,
      { ts0: wrappedTs0, s: 12, u: rimU, h: 120 },
      12_000,
    );
    expect(colsHuge.length).toBeGreaterThan(0);
    expect(colsHuge.length).toBe(colsWrap.length);
    for (const c of colsHuge) {
      expect(Number.isFinite(c.pos.ts0)).toBe(true);
      expect(Number.isFinite(c.peakLiftMps)).toBe(true);
    }

    // 2. Partial spec.light, null feature holes, NaN tuning, and undefined sweepCapsule return do not throw/NaN.
    const brokenSpec: RingSpec = {
      ...oceanSpec,
      light: { kind: 'artificial' } as unknown as RingSpec['light'],
    };
    const nanTuning = {
      ...DEFAULT_THERMAL_TUNING,
      spireRadiusScale: Number.NaN,
      gliderCruiseSpeedMps: Number.NaN,
      gliderNominalLD: 0,
      minTotalLiftMps: Number.NaN,
      maxTotalLiftMps: Number.NaN,
      gliderMaxComfortRollRad: Number.NaN,
    };
    const outSample = createThermalSample();
    evaluateThermalField(
      brokenSpec,
      { ts0: 5, s: 10, u: 0, h: 100 },
      50,
      1000,
      [undefined as unknown as ThermalColumn],
      0,
      outSample,
      nanTuning,
    );
    expect(Number.isFinite(outSample.liftMps)).toBe(true);
    expect(Number.isFinite(outSample.airDensity)).toBe(true);

    const flatBase = createFlatGround(oceanSpec.circumferenceM, 0);
    const undefGround: typeof flatBase = {
      ...flatBase,
      sweepCapsule: (() => undefined) as unknown as typeof flatBase.sweepCapsule,
    };
    const gState = createGliderState({ ts0: 10, s: 0, u: 0, h: 300 }, oceanSpec.circumferenceM);
    gState.active = true;
    gState.velS = 18;
    stepThermalGlide(
      gState,
      brokenSpec,
      undefGround,
      null,
      outSample,
      { forward: 0.4, strafe: -0.2, flare: false, dive: false, yaw: 0, pitch: 0 },
      TICK_S,
      nanTuning,
    );
    expect(Number.isFinite(gState.pos.s)).toBe(true);
    expect(Number.isFinite(gState.rollRad)).toBe(true);
    expect(Number.isFinite(gState.effectiveG)).toBe(true);

    // 3. Matching wrapped view.prev (extreme ts0) vs view.pos must not false-abort active glider.
    const w = createWorld([RING_THERMALS_FLAG, 'no-sim-water']);
    const flat = createFlatGround(oceanSpec.circumferenceM, 0);
    setRing(w, oceanSpec, { ts0: 10, s: 0, u: 0, h: 80 + EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, flat);
    setThermalsGround(w, flat);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    stepWorld(w, systems, input({ jumpPresses: 0 }), consumed, TICK_S);
    stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), consumed, TICK_S);
    expect(getGliderState(w)?.active).toBe(true);
    // Simulate wrapped equality even if prev.ts0 had an unwrapped huge integer alias.
    w.view.prev.ts0 = w.view.pos.ts0 + tilesPerRing;
    stepWorld(w, systems, input({ jumpPresses: 0 }), consumed, TICK_S);
    expect(getGliderState(w)?.active).toBe(true);

    // 4. 64-trial deterministic fuzz of field & glider across extreme positions, dtS, and null/partial tuning.
    const nextRand = makePrng(0x7e401234);
    for (let trial = 0; trial < 64; trial++) {
      const fPos: RingPos = {
        ts0: trial % 7 === 0 ? 1e308 : trial % 9 === 0 ? Number.NaN : nextRand() * 1000,
        s: nextRand() * 64,
        u: (nextRand() - 0.5) * oceanSpec.widthM * 1.4,
        h: trial % 5 === 0 ? Number.POSITIVE_INFINITY : nextRand() * 4000,
      };
      const cols = collectThermalColumns(oceanSpec, null, fPos, 4_000, []);
      evaluateThermalField(
        trial % 3 === 0 ? brokenSpec : oceanSpec,
        fPos,
        nextRand() * 400,
        nextRand() * 86_400,
        cols,
        nextRand() * 30 - 10,
        outSample,
        trial % 4 === 0 ? nanTuning : DEFAULT_THERMAL_TUNING,
      );
      expect(Number.isFinite(outSample.liftMps)).toBe(true);
      expect(Number.isFinite(outSample.effectiveG)).toBe(true);
      expect(Number.isFinite(outSample.surgeS)).toBe(true);
      expect(Number.isFinite(outSample.surgeU)).toBe(true);

      gState.active = true;
      gState.velS = 22;
      gState.pos.ts0 = trial % 11 === 0 ? 1e308 : gState.pos.ts0;
      stepThermalGlide(
        gState,
        oceanSpec,
        flat,
        null,
        outSample,
        {
          forward: nextRand() * 2 - 1,
          strafe: nextRand() * 2 - 1,
          flare: trial % 13 === 0,
          dive: trial % 17 === 0,
          yaw: nextRand() * 6.28,
          pitch: nextRand() - 0.5,
        },
        trial % 10 === 0 ? 1e308 : trial % 6 === 0 ? Number.NaN : 1 / 60,
      );
      expect(Number.isFinite(gState.pos.ts0)).toBe(true);
      expect(Number.isFinite(gState.pos.s)).toBe(true);
      expect(Number.isFinite(gState.pos.u)).toBe(true);
      expect(Number.isFinite(gState.pos.h)).toBe(true);
    }

    // 5. Partial NaN tuning across terminator ceiling & spire/waterfall/cascade preserves finite results.
    const nanFields = {
      ...DEFAULT_THERMAL_TUNING,
      terminatorCeilingScaleH: Number.NaN,
      terminatorMinCeilingM: Number.NaN,
      terminatorMaxCeilingM: Number.NaN,
      terminatorMaxSurgeMps: Number.NaN,
      spireMinScore: Number.NaN,
      spireMinRadiusM: Number.NaN,
      spireMaxRadiusM: Number.NaN,
      spireMinHeightM: Number.NaN,
      spireMaxHeightM: Number.NaN,
      spireMinLiftMps: Number.NaN,
      spireMaxLiftMps: Number.NaN,
      waterfallRadiusScale: Number.NaN,
      waterfallMinRadiusM: Number.NaN,
      waterfallMaxRadiusM: Number.NaN,
      waterfallHeightM: Number.NaN,
      waterfallPeakLiftMps: Number.NaN,
      rimCascadeMaxHeightM: Number.NaN,
      rimCascadePeakLiftMps: Number.NaN,
    };
    const dawnTimeS = timeForDayFraction(oceanSpec, 0, 0.25);
    const nanFeatures: Feature[] = [
      {
        id: 1,
        kind: 'peak',
        pos: { ts0: 2, s: 10, u: 0, h: 100 },
        score: 0.95,
        sizeM: 200,
        nameSeed: 1,
      },
      {
        id: 2,
        kind: 'waterfall',
        pos: { ts0: 2, s: 20, u: 50, h: 120 },
        score: 0.9,
        sizeM: 120,
        nameSeed: 2,
      },
    ];
    const nanCols = collectThermalColumns(
      oceanSpec,
      null,
      { ts0: 2, s: 10, u: oceanSpec.widthM * 0.5 - 200, h: 150 },
      8_000,
      [],
      nanFields,
      nanFeatures,
    );
    expect(nanCols.length).toBeGreaterThanOrEqual(2);
    for (const c of nanCols) {
      expect(Number.isFinite(c.radiusM) && c.radiusM > 0).toBe(true);
      expect(Number.isFinite(c.heightM) && c.heightM > 0).toBe(true);
      expect(Number.isFinite(c.peakLiftMps) && c.peakLiftMps > 0).toBe(true);
    }
    const nanEval = evaluateThermalField(
      oceanSpec,
      { ts0: 2, s: 10, u: 0, h: 150 },
      50,
      dawnTimeS,
      nanCols,
      0,
      createThermalSample(),
      nanFields,
    );
    expect(nanEval.terminatorLiftMps).toBeGreaterThan(0);
    expect(Number.isFinite(nanEval.liftMps)).toBe(true);
    expect(Number.isFinite(nanEval.intensity)).toBe(true);
  });

  it('enforces defaulted O’Neill Option B 3L+3W glass-bay thermal honesty, glider floor cushion & Land Strip guidance (#5531)', () => {
    const base = ringSpecFromName('oneill-thermals', presets.small).spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      oceanFraction: 0.5,
      generator: 'oneill-banded-v1',
      // A cylinder spins to give its own gravity: the exact frame honours the ring's spin, so the
      // fixture must spin at `sqrt(g R)` and not keep the small ring class's.
      spinMps: Math.sqrt(withoutBands.gravityG * 9.80665 * 3_259),
    };
    const oneillOptionA: RingSpec = {
      ...oneillDefaulted,
      bands: 1,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveThermalOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveThermalOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveThermalOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);
    expect(resolveThermalOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveThermalOptionBBandPairs(base)).toBe(0);

    // Multi-tile glass bay position (ts0 > 100) vs solid Land Strip position.
    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS % TILE_BASE_M,
      u: 0,
      h: 40,
    };
    const landAbsS = oneillDefaulted.circumferenceM * (1.25 / 3);
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS % TILE_BASE_M,
      u: 0,
      h: 40,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    expect(isThermalPosInOneillWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isThermalPosInOneillWindow(oneillDefaulted, landPos)).toBe(false);
    expect(isThermalPosInOneillWindow(oneillOptionA, glassPos)).toBe(false);
    // 1.72/3 => phase 3.44 (closer to Land Strip 2, direction -1); 1.85/3 => phase 3.70 (closer to Land Strip 3, direction +1).
    expect(resolveThermalOptionBLandNudgeDir(oneillDefaulted, glassPos)).toBe(-1);
    const glassRightAbsS = oneillDefaulted.circumferenceM * (1.85 / 3);
    const glassRightPos: RingPos = {
      ts0: Math.floor(glassRightAbsS / TILE_BASE_M),
      s: glassRightAbsS % TILE_BASE_M,
      u: 0,
      h: 40,
    };
    expect(resolveThermalOptionBLandNudgeDir(oneillDefaulted, glassRightPos)).toBe(1);
    expect(resolveThermalOptionBLandNudgeDir(oneillDefaulted, landPos)).toBe(0);

    // 1. Closed O'Neill cylinder emits zero open-rim cascades and filters feature columns over glass bays.
    const testFeatures: Feature[] = [
      { id: 1, kind: 'peak', pos: glassPos, score: 0.95, sizeM: 200, nameSeed: 1 },
      { id: 2, kind: 'peak', pos: landPos, score: 0.95, sizeM: 200, nameSeed: 2 },
    ];
    const cols = collectThermalColumns(
      oneillDefaulted,
      null,
      { ...landPos, u: oneillDefaulted.widthM * 0.5 - 100 },
      12_000,
      [],
      DEFAULT_THERMAL_TUNING,
      testFeatures,
    );
    expect(cols.some((c) => c.kind === 'cascade')).toBe(false);
    expect(cols.some((c) => c.id === 'spire:peak:1')).toBe(false);
    expect(cols.some((c) => c.id === 'spire:peak:2')).toBe(true);

    // 2. Over Option B glass bay: surface lift is exact 0 while airDensity & effectiveG remain physically honest.
    const { dawnT } = findLightPhases(oneillDefaulted, glassAbsS, 0);
    const glassSample = evaluateThermalField(
      oneillDefaulted,
      glassPos,
      40,
      dawnT,
      cols,
      0,
      createThermalSample(),
    );
    expect(glassSample.airDensity).toBeGreaterThan(0.5);
    expect(glassSample.effectiveG).toBeGreaterThan(0);
    expect(glassSample.liftMps).toBe(0);
    expect(glassSample.dominantSource).toBe('none');

    // 3. Low glider descending over Option B glass bay receives safety floor cushion + gentle Land Strip nudge.
    const flatGlass = createFlatGround(oneillDefaulted.circumferenceM, 0);
    const glider = createGliderState(
      { ...glassPos, h: GLIDER_OPTION_B_WINDOW_FLOOR_M - 0.8 },
      oneillDefaulted.circumferenceM,
    );
    glider.active = true;
    glider.velS = 0;
    glider.velU = 12;
    glider.velH = -2.5;
    const calmControls: GliderControls = {
      forward: 0,
      strafe: 0,
      flare: false,
      dive: false,
      yaw: Math.PI / 2,
      pitch: 0,
    };
    for (let t = 0; t < 30; t++) {
      stepThermalGlide(glider, oneillDefaulted, flatGlass, null, glassSample, calmControls, TICK_S);
    }
    expect(glider.active).toBe(true);
    expect(glider.pos.h).toBeGreaterThan(1.5);
    expect(glider.velS).toBeLessThan(-0.5);
  });

  it('clears stale player velocity on touchdown, resets dynamic FOV on yield/flag-disable, and releases view control on invalid ring (#5531)', () => {
    const { spec } = ringSpecFromName('thermals-clean-exit', presets.small);
    const flat = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    // 1. Deploy glider with stale downward player velocity, then land -> playerState velocity zeroed & FOV restored.
    const w = createWorld([RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG, 'no-sim-water']);
    setRing(w, spec, { ts0: 2, s: 10, u: 0, h: 12 + EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, flat);
    setThermalsGround(w, flat);

    // Tick 1 airborne to arm deploy, inject stale pre-glide fall velocity, then press Space to deploy.
    stepWorld(w, systems, input({ moveY: 1 }), consumed, TICK_S);
    const ps = getPlayerState(w) as { velS: number; velU: number; velH: number } | null;
    expect(ps).not.toBeNull();
    if (ps) {
      ps.velS = 14;
      ps.velH = -11;
    }
    stepWorld(
      w,
      systems,
      input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
      consumed,
      TICK_S,
    );
    expect(getGliderState(w)?.active).toBe(true);
    for (let t = 0; t < 15; t++) {
      stepWorld(w, systems, input({ moveY: 1, jumpPresses: 1 }), consumed, TICK_S);
    }
    expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + 0.01);

    // Dive cleanly to touchdown -> glider disengages, stale player velocity is zeroed, FOV resets cleanly.
    for (let t = 0; t < 600 && getGliderState(w)?.active; t++) {
      stepWorld(
        w,
        systems,
        input({ moveY: 1, buttons: INPUT_BUTTONS.crouch, jumpPresses: 1 }),
        consumed,
        TICK_S,
      );
    }
    expect(getGliderState(w)?.active).toBe(false);
    expect(isGliderControllingView(w)).toBe(false);
    expect(ps?.velS).toBe(0);
    expect(ps?.velU).toBe(0);
    expect(ps?.velH).toBe(0);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);

    // 2. Yield to fly mode & invalid ring geometry both release view control and restore FOV cleanly.
    teleport(w, { ts0: 2, s: 10, u: 0, h: 40 + EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, systems, input({ moveY: 1, jumpPresses: 1 }), consumed, TICK_S);
    stepWorld(
      w,
      systems,
      input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }),
      consumed,
      TICK_S,
    );
    expect(getGliderState(w)?.active).toBe(true);
    for (let t = 0; t < 15; t++) {
      stepWorld(w, systems, input({ moveY: 1, jumpPresses: 2 }), consumed, TICK_S);
    }
    expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + 0.01);
    setMode(w, 'fly');
    stepWorld(w, systems, input({ jumpPresses: 2 }), consumed, TICK_S);
    expect(getGliderState(w)?.active).toBe(false);
    expect(isGliderControllingView(w)).toBe(false);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);

    // 3. Invalid ring geometry while glider is active releases isGliderControllingView cleanly.
    setMode(w, 'walk');
    teleport(w, { ts0: 2, s: 10, u: 0, h: 40 + EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, systems, input({ moveY: 1, jumpPresses: 2 }), consumed, TICK_S);
    stepWorld(
      w,
      systems,
      input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 3 }),
      consumed,
      TICK_S,
    );
    expect(isGliderControllingView(w)).toBe(true);
    w.ring = { ...spec, circumferenceM: Number.NaN };
    thermalsSystem.tick(w, TICK_S);
    expect(isGliderControllingView(w)).toBe(false);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);
  });

  it('caps pathological Option B bands, normalizes mixed-case generator, and wraps extreme ts0/s without overflow', () => {
    const base = ringSpecFromName('oneill-thermals-edge', presets.small).spec;
    const oneillMixed: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: ' ONEILL-BANDED-V1 ',
    };

    // Trimmed mixed-case generator defaults to 3 pairs; huge `bands` is capped at MAX_THERMAL_OPTION_B_PAIRS (12).
    expect(resolveThermalOptionBBandPairs(oneillMixed)).toBe(3);
    expect(resolveThermalOptionBBandPairs({ ...oneillMixed, bands: 1e9 })).toBe(
      MAX_THERMAL_OPTION_B_PAIRS,
    );
    expect(resolveThermalOptionBBandPairs({ ...oneillMixed, bands: 99 })).toBe(
      MAX_THERMAL_OPTION_B_PAIRS,
    );
    expect(resolveThermalOptionBBandPairs({ ...oneillMixed, bands: 1 })).toBe(0);

    // Extreme ts0 = 1e308 and s = 1e308 stay finite and preserve glass-bay detection & Land Strip nudges.
    const C = oneillMixed.circumferenceM;
    const baseHuge = wrapThermalAbsS({ ts0: 1e308, s: 0, u: 0, h: 10 }, C);
    expect(Number.isFinite(baseHuge)).toBe(true);
    expect(baseHuge).toBeGreaterThanOrEqual(0);
    expect(baseHuge).toBeLessThan(C);

    const desiredGlassS = C * (1.72 / 3);
    const offsetS = (((desiredGlassS - baseHuge) % C) + C) % C;
    const hugeGlassPos: RingPos = { ts0: 1e308, s: offsetS, u: 0, h: 10 };
    expect(isThermalPosInOneillWindow(oneillMixed, hugeGlassPos)).toBe(true);
    expect(resolveThermalOptionBLandNudgeDir(oneillMixed, hugeGlassPos)).toBe(-1);

    const deltaHuge = wrapThermalDeltaS(
      { ts0: 1e308, s: 10, u: 0, h: 10 },
      { ts0: 1e308, s: 35, u: 0, h: 10 },
      C,
    );
    expect(Number.isFinite(deltaHuge)).toBe(true);
    expect(deltaHuge).toBeCloseTo(25, 6);

    // Array / nullish pos safely rejected.
    expect(isThermalPosInOneillWindow(oneillMixed, [] as never)).toBe(false);
    expect(resolveThermalOptionBLandNudgeDir(oneillMixed, [] as never)).toBe(0);
    expect(Number.isNaN(wrapThermalAbsS([] as never, C))).toBe(true);
    expect(Number.isNaN(wrapThermalDeltaS(null, hugeGlassPos, C))).toBe(true);
  });

  it('prevents an ascending glider (velH > 0) from clipping underground into a rising hillside', () => {
    const spec = ringSpecFromName('glider-slope-clip', presets.small).spec;
    const steepHill = createHeightFieldGround(
      (ts0, s) => Math.max(0, (ts0 * 64 + s - 10) * 6),
      spec.circumferenceM,
    );
    const glider = createGliderState({ ts0: 0, s: 10, u: 0, h: 1 }, spec.circumferenceM);
    glider.active = true;
    glider.velS = 20;
    glider.velU = 0;
    glider.velH = 1.5; // climbing slowly while hillside rises 6 m per m horizontally!

    const thermal = createThermalSample();
    thermal.liftMps = 4;
    thermal.airDensity = 1;

    for (let i = 0; i < 30; i++) {
      stepThermalGlide(
        glider,
        spec,
        steepHill,
        null,
        thermal,
        {
          forward: 1,
          strafe: 0,
          flare: false,
          dive: false,
          yaw: 0,
          pitch: 0,
          reducedMotion: false,
        },
        TICK_S,
      );
      const gh = steepHill.heightAt(glider.pos.ts0, glider.pos.s, glider.pos.u);
      expect(glider.pos.h).toBeGreaterThanOrEqual(gh - 1e-6);
    }
  });

  it('reuses pooled ThermalColumn & RingPos slots in place with exact parity across WASM, TS fallback, and O’Neill Option B (#6090)', () => {
    const { spec } = ringSpecFromName('pool-parity-ring', {
      ...presets.small,
      oceanFraction: 0.65,
    });
    const ctx = ringContext(spec);
    const pooled: ThermalColumn[] = [];
    const posA: RingPos = { ts0: 100, s: 12, u: spec.widthM * 0.5 - 300, h: 120 };
    const posB: RingPos = { ts0: 160, s: 28, u: 120, h: 120 };

    try {
      for (const fallback of [false, true]) {
        setForceThermalsTsFallback(fallback);
        collectThermalColumns(spec, ctx, posA, DEFAULT_THERMAL_TUNING.spireQueryRadiusM, pooled);
        expect(pooled.length).toBeGreaterThan(0);
        const firstColRef = pooled[0];
        const firstPosRef = pooled[0]?.pos;
        const freshA = collectThermalColumns(
          spec,
          ctx,
          posA,
          DEFAULT_THERMAL_TUNING.spireQueryRadiusM,
          [],
        );
        expect(pooled).toEqual(freshA);

        collectThermalColumns(spec, ctx, posB, DEFAULT_THERMAL_TUNING.spireQueryRadiusM, pooled);
        expect(pooled.length).toBeGreaterThan(0);
        // Slot 0 object wrapper and its RingPos must be reused in-place (zero new allocations).
        expect(pooled[0]).toBe(firstColRef);
        expect(pooled[0]?.pos).toBe(firstPosRef);
        const freshB = collectThermalColumns(
          spec,
          ctx,
          posB,
          DEFAULT_THERMAL_TUNING.spireQueryRadiusM,
          [],
        );
        expect(pooled).toEqual(freshB);
      }
    } finally {
      setForceThermalsTsFallback(false);
    }

    // O'Neill Option B skylight compaction must keep pool SoA slots aligned.
    const oneillSpec = {
      ...spec,
      ends: 'caps' as const,
      oneillWindowCount: 3,
      oneillWindowWidthFraction: 0.45,
    };
    const oneillPool: ThermalColumn[] = [];
    const syntheticFeatures: Feature[] = [
      {
        id: 1,
        kind: 'peak',
        pos: { ts0: 10, s: 0, u: 0, h: 0 },
        score: 0.9,
        sizeM: 120,
        nameSeed: 1,
      },
      {
        id: 2,
        kind: 'waterfall',
        pos: { ts0: 10, s: 10, u: 400, h: 0 },
        score: 0.85,
        sizeM: 90,
        nameSeed: 2,
      },
    ];
    collectThermalColumns(
      oneillSpec,
      null,
      { ts0: 10, s: 0, u: 0, h: 200 },
      1_500,
      oneillPool,
      DEFAULT_THERMAL_TUNING,
      syntheticFeatures,
    );
    const oneillFresh = collectThermalColumns(
      oneillSpec,
      null,
      { ts0: 10, s: 0, u: 0, h: 200 },
      1_500,
      [],
      DEFAULT_THERMAL_TUNING,
      syntheticFeatures,
    );
    expect(oneillPool).toEqual(oneillFresh);
  });

  it('maintains strict thermal field parity across cell-boundary crossings, seam wraps, and ring switches (#6090)', () => {
    const { spec: ringA } = ringSpecFromName('cache-parity-a', {
      ...presets.small,
      oceanFraction: 0.65,
    });
    const { spec: ringB } = ringSpecFromName('cache-parity-b', {
      ...presets.tuned,
      oceanFraction: 0.25,
    });
    const ctxA = sharedRingContext(ringA);
    const ctxB = sharedRingContext(ringB);
    const groundA = createFlatGround(ringA.circumferenceM, 0);
    const groundB = createFlatGround(ringB.circumferenceM, 0);

    const world = createWorld(new Set([RING_THERMALS_FLAG]));
    setMode(world, 'fly');
    setThermalsGround(world, groundA);
    setPlayerGround(world, groundA);

    const tilesA = Math.floor(ringA.circumferenceM / TILE_BASE_M);
    const refCols: ThermalColumn[] = [];
    const refSample = createThermalSample();
    const cachedSampleCopy = createThermalSample();

    try {
      for (const fallback of [false, true]) {
        setForceThermalsTsFallback(fallback);
        setRing(world, ringA, { ts0: tilesA - 12, s: 16, u: 0, h: 120 + EYE_HEIGHT_M }, [0, 0]);

        // Cross s=0 wrap seam and ~40 consecutive 64 m tile boundaries.
        for (let step = 0; step < 44; step++) {
          const ts0 = (tilesA - 12 + step) % tilesA;
          const u = ((step & 7) - 3) * 120;
          const pos: RingPos = { ts0, s: 16, u, h: 120 + EYE_HEIGHT_M };
          world.view.pos.ts0 = pos.ts0;
          world.view.pos.s = pos.s;
          world.view.pos.u = pos.u;
          world.view.pos.h = pos.h;
          if (world.clock) world.clock.timeS = step * TICK_S;

          thermalsSystem.tick(world, TICK_S);
          const got = getThermalState(world);
          expect(got).not.toBeNull();
          if (!got) continue;
          Object.assign(cachedSampleCopy, got);

          const feetPos: RingPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
          collectThermalColumns(
            ringA,
            ctxA,
            feetPos,
            DEFAULT_THERMAL_TUNING.spireQueryRadiusM,
            refCols,
          );
          evaluateThermalField(
            ringA,
            feetPos,
            feetPos.h,
            world.clock?.timeS ?? 0,
            refCols,
            0,
            refSample,
          );

          expect(cachedSampleCopy.liftMps).toBeCloseTo(refSample.liftMps, 10);
          expect(cachedSampleCopy.spireLiftMps).toBeCloseTo(refSample.spireLiftMps, 10);
          expect(cachedSampleCopy.cascadeLiftMps).toBeCloseTo(refSample.cascadeLiftMps, 10);
          expect(cachedSampleCopy.terminatorLiftMps).toBeCloseTo(refSample.terminatorLiftMps, 10);
          expect(cachedSampleCopy.surgeS).toBeCloseTo(refSample.surgeS, 10);
          expect(cachedSampleCopy.dominantSource).toBe(refSample.dominantSource);
          expect(cachedSampleCopy.airDensity).toBeCloseTo(refSample.airDensity, 12);
          expect(cachedSampleCopy.effectiveG).toBeCloseTo(refSample.effectiveG, 12);
        }
      }
    } finally {
      setForceThermalsTsFallback(false);
    }

    // Ring switch must invalidate cached columns and feature windows immediately (#6076).
    setRing(world, ringB, { ts0: 25, s: 8, u: 0, h: 140 + EYE_HEIGHT_M }, [0, 0]);
    expect(getThermalState(world)).toBeNull();
    setThermalsGround(world, groundB);
    setPlayerGround(world, groundB);
    thermalsSystem.tick(world, TICK_S);
    const gotB = getThermalState(world);
    expect(gotB).not.toBeNull();
    if (gotB) {
      const feetB: RingPos = { ts0: 25, s: 8, u: 0, h: 140 + EYE_HEIGHT_M };
      collectThermalColumns(ringB, ctxB, feetB, DEFAULT_THERMAL_TUNING.spireQueryRadiusM, refCols);
      evaluateThermalField(ringB, feetB, feetB.h, world.clock?.timeS ?? 0, refCols, 0, refSample);
      expect(gotB.liftMps).toBeCloseTo(refSample.liftMps, 10);
      expect(gotB.spireLiftMps).toBeCloseTo(refSample.spireLiftMps, 10);
    }

    // Switching custom feature source on and back off must invalidate cached worldgen features cleanly.
    const cache = createThermalFeatureCache();
    const initialFeatures = queryCachedThermalFeatures(
      cache,
      ringB,
      ctxB,
      { ts0: 25, s: 8, u: 0, h: 0 },
      490,
    );
    expect(Array.isArray(initialFeatures)).toBe(true);
    clearThermalFeatureCache(cache);
    expect(cache.windows).toHaveLength(0);

    setThermalsFeatureSource(world, () => [
      {
        id: 999,
        kind: 'peak',
        pos: { ts0: 25, s: 8, u: 0, h: 0 },
        score: 0.99,
        sizeM: 180,
        nameSeed: 99,
      },
    ]);
    thermalsSystem.tick(world, TICK_S);
    expect(getThermalState(world)?.spireLiftMps).toBeGreaterThan(2);

    setThermalsFeatureSource(world, null);
    thermalsSystem.tick(world, TICK_S);
    const restored = getThermalState(world);
    expect(restored).not.toBeNull();
    if (restored) {
      expect(restored.liftMps).toBeCloseTo(refSample.liftMps, 10);
    }
  });
});
