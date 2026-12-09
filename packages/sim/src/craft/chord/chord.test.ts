import { deltaPosS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { STANDARD_GRAVITY_MPS2 } from '../../player/capsule.ts';
import { airDensityAt, craftAirThicknessM, ringOmegaRadS } from '../physics.ts';
import { createCraftState } from '../step.ts';
import { MIN_AXIS_CLEARANCE_M, RIM_MARGIN_M } from '../tuning.ts';
import type { CraftControls } from '../types.ts';
import {
  type BallisticLaunchVel,
  createChordArcSamples,
  createChordHopPlan,
  maxChordSpeedMps,
  offsetPosSInPlace,
  planChordHop,
  solveBallisticChord,
} from './solver.ts';
import {
  abortChordDrive,
  applyChordDriveToCraft,
  createChordDriveState,
  engageChordDrive,
  stepChordDrive,
} from './step.ts';
import {
  CHORD_ARC_SAMPLES,
  CHORD_DRIVE_FLAG,
  CHORD_REENTRY_HANDOFF_AGL_M,
  type ChordDriveState,
} from './types.ts';
import { setChordWasmDisabledForTest } from './wasm/index.ts';

function idleControls(): CraftControls {
  return {
    forward: 0,
    strafe: 0,
    ascend: false,
    descend: false,
    boost: false,
    boostPressed: false,
    yaw: 0,
    pitch: 0,
  };
}

function makePresetSpec(id: string): RingSpec {
  const overrides = presets[id];
  if (!overrides) throw new Error(`Missing ring preset: ${id}`);
  return ringSpecFromName(`chord-${id}`, { ...overrides, gravityG: 1 }).spec;
}

describe('sim-suborbital-chord-drive — rotating-frame ballistic chord solver & stepper', () => {
  it('exports the stable chord-drive flag token and 32-sample preview count', () => {
    expect(CHORD_DRIVE_FLAG).toBe('chord-drive');
    expect(CHORD_ARC_SAMPLES).toBe(32);
    expect(CHORD_REENTRY_HANDOFF_AGL_M).toBe(150);
  });

  it('produces exact zero-gravity anti-spinward chords across all 5 ring classes', () => {
    const classes = ['bishop', 'small', 'tuned', 'orbital', 'great'] as const;
    const coastTimeS = 40;

    for (const id of classes) {
      const ring = makePresetSpec(id);
      const omega = ringOmegaRadS(ring);
      const airTopM = craftAirThicknessM(ring);
      const rEff = ring.radiusM - airTopM;
      const start = fromAbsS(100_000, ring.circumferenceM, 0, airTopM);

      // Exact anti-spinward inertial drift distance over coastTimeS: Delta s = -omega * R * T.
      const antiSpinDistM = omega * ring.radiusM * coastTimeS;
      const target = fromAbsS(100_000 - antiSpinDistM, ring.circumferenceM, 0, airTopM);

      const plan = planChordHop(ring, start, target, { flightTimeS: coastTimeS });
      expect(plan.valid).toBe(true);
      expect(plan.flightTimeS).toBeCloseTo(coastTimeS, 9);
      expect(plan.launchVelS).toBeCloseTo(-omega * rEff, 5);
      expect(Math.abs(plan.launchVelH)).toBeLessThan(1e-5);
      expect(plan.minEffectiveG).toBeLessThan(1e-11);
      expect(plan.samples.length).toBe(CHORD_ARC_SAMPLES);

      for (const sample of plan.samples) {
        expect(sample.effectiveG).toBeLessThan(1e-11);
        expect(airDensityAt(ring, sample.pos.h)).toBe(0);
      }

      // Advance in ballistic coast from exact launch velocity: effectiveG stays 0 throughout coast.
      const state = createChordDriveState(start, ring.circumferenceM, 0);
      state.velS = plan.launchVelS;
      state.velU = plan.launchVelU;
      state.velH = plan.launchVelH;
      engageChordDrive(ring, state, plan, 0);
      expect(state.phase).toBe('ballistic-coast');

      const ctrl = idleControls();
      const dt = 1 / 60;
      for (let i = 0; i < 600; i++) {
        stepChordDrive(ring, state, ctrl, dt, state);
        if (state.phase === 'ballistic-coast') {
          expect(state.effectiveG).toBeLessThan(1e-9);
          expect(state.airDensity).toBe(0);
          expect(state.discontinuity).toBe(false);
        }
      }
    }
  });

  it('auto-selects weightless anti-spinward chords when natural zero-g coast falls inside 15–90 s', () => {
    for (const id of ['bishop', 'small', 'tuned'] as const) {
      const ring = makePresetSpec(id);
      const omega = ringOmegaRadS(ring);
      const airTopM = craftAirThicknessM(ring);
      const naturalT = 40;
      const start = fromAbsS(500_000, ring.circumferenceM, 0, airTopM);
      const target = fromAbsS(
        500_000 - omega * ring.radiusM * naturalT,
        ring.circumferenceM,
        0,
        airTopM,
      );

      const plan = planChordHop(ring, start, target);
      expect(plan.valid).toBe(true);
      expect(plan.flightTimeS).toBeGreaterThanOrEqual(15);
      expect(plan.flightTimeS).toBeLessThanOrEqual(90);
      expect(plan.minEffectiveG).toBeLessThan(1e-9);
    }
  });

  it('keeps regional 50–2,000 km hops within 15–90 s with visible curvature across all 5 ring classes', () => {
    const classes = ['bishop', 'small', 'tuned', 'orbital', 'great'] as const;
    const distancesM = [50_000, 500_000, 2_000_000];

    for (const id of classes) {
      const ring = makePresetSpec(id);
      const airTopM = craftAirThicknessM(ring);
      const start = fromAbsS(250_000, ring.circumferenceM, 0, airTopM);
      const vCap = maxChordSpeedMps(ring);
      expect(vCap).toBeGreaterThanOrEqual(25_000);

      for (const distM of distancesM) {
        // Spinward regional hop.
        const target = fromAbsS(250_000 + distM, ring.circumferenceM, 10_000, 0);
        const plan = planChordHop(ring, start, target);
        expect(plan.valid).toBe(true);
        expect(plan.flightTimeS).toBeGreaterThanOrEqual(15);
        expect(plan.flightTimeS).toBeLessThanOrEqual(90);
        expect(plan.apexAltM).toBeGreaterThan(plan.launchPos.h);
        expect(plan.apexAltM).toBeLessThan(ring.radiusM - MIN_AXIS_CLEARANCE_M);
        expect(plan.peakMachApprox).toBeGreaterThan(1);
        expect(plan.samples.length).toBe(CHORD_ARC_SAMPLES);
        expect(plan.samples[0]?.tNorm).toBe(0);
        expect(plan.samples[CHORD_ARC_SAMPLES - 1]?.tNorm).toBe(1);
        expect(plan.samples[CHORD_ARC_SAMPLES - 1]?.timeS).toBeCloseTo(plan.flightTimeS, 9);
      }
    }
  });

  it('lands within < 50 m across the Great Ring s = 0 seam (9.6e11 m) without terrain impact or discontinuities', () => {
    const ring = makePresetSpec('great');
    const C = ring.circumferenceM;
    expect(C).toBeGreaterThan(9e11);
    const airTopM = craftAirThicknessM(ring);
    const targetGroundH = 850;

    // Spinward hop crossing s = 0 seam (C - 250 km -> +250 km, total 500 km + 120 km axial).
    const cases: Array<{ startS: number; targetS: number; targetU: number }> = [
      { startS: C - 250_000, targetS: 250_000, targetU: 120_000 },
      { startS: 250_000, targetS: C - 250_000, targetU: -95_000 },
    ];

    for (const tc of cases) {
      const start = fromAbsS(tc.startS, C, 0, airTopM + 2_000);
      const target = fromAbsS(tc.targetS, C, tc.targetU, targetGroundH);
      const plan = planChordHop(ring, start, target);
      expect(plan.valid).toBe(true);
      expect(Math.abs(Math.abs(plan.deltaS_m) - 500_000)).toBeLessThan(1);

      const state = createChordDriveState(start, C, targetGroundH);
      engageChordDrive(ring, state, plan, targetGroundH);
      expect(state.phase).toBe('pulse-climb');

      const ctrl = idleControls();
      const dt = 1 / 60;
      let sawCoast = false;
      let sawFlare = false;
      let maxTicks = 12_000;
      while (state.phase !== 'handoff' && maxTicks-- > 0) {
        stepChordDrive(ring, state, ctrl, dt, state);
        expect(state.discontinuity).toBe(false);
        expect(Number.isFinite(state.pos.ts0)).toBe(true);
        expect(Number.isFinite(state.pos.s)).toBe(true);
        expect(Number.isFinite(state.pos.u)).toBe(true);
        expect(Number.isFinite(state.pos.h)).toBe(true);
        expect(state.pos.h).toBeGreaterThanOrEqual(
          targetGroundH + CHORD_REENTRY_HANDOFF_AGL_M - 1e-6,
        );
        expect(state.pos.h).toBeLessThanOrEqual(ring.radiusM - MIN_AXIS_CLEARANCE_M);
        if (state.phase === 'ballistic-coast') sawCoast = true;
        if (state.phase === 'reentry-flare') sawFlare = true;
      }

      expect(sawCoast).toBe(true);
      expect(sawFlare).toBe(true);
      expect(state.phase).toBe('handoff');
      expect(state.etaS).toBe(0);
      expect(Math.abs(deltaPosS(state.pos, target, C))).toBeLessThan(50);
      expect(Math.abs(state.pos.u - target.u)).toBeLessThan(50);
      expect(state.altAglM).toBeGreaterThanOrEqual(CHORD_REENTRY_HANDOFF_AGL_M - 1e-6);
      expect(Math.hypot(state.velS, state.velU, state.velH)).toBeLessThan(1);
    }
  });

  it('accurately integrates strongly curved Bishop-ring 1,500 km chords via RK2 rotatingFrameAccel', () => {
    const ring = makePresetSpec('bishop');
    const C = ring.circumferenceM;
    const airTopM = craftAirThicknessM(ring);
    const start = fromAbsS(C - 750_000, C, -20_000, airTopM);
    const target = fromAbsS(750_000, C, 35_000, 200);

    const plan = planChordHop(ring, start, target);
    expect(plan.valid).toBe(true);
    // Significant radial inward rise on 1,000 km radius ring (> 200 km apex).
    expect(plan.apexAltM).toBeGreaterThan(200_000);
    expect(plan.apexAltM).toBeLessThan(ring.radiusM - MIN_AXIS_CLEARANCE_M);

    const state = createChordDriveState(start, C, 200);
    engageChordDrive(ring, state, plan, 200);
    const ctrl = idleControls();
    let ticks = 0;
    while (state.phase !== 'handoff' && ticks < 15_000) {
      stepChordDrive(ring, state, ctrl, 1 / 60, state);
      expect(state.discontinuity).toBe(false);
      ticks++;
    }
    expect(state.phase).toBe('handoff');
    expect(Math.abs(deltaPosS(state.pos, target, C))).toBeLessThan(50);
    expect(Math.abs(state.pos.u - target.u)).toBeLessThan(50);
    expect(state.altAglM).toBeGreaterThanOrEqual(CHORD_REENTRY_HANDOFF_AGL_M - 1e-6);
  });

  it('is bit-for-bit deterministic and supports zero-allocation scratch buffers', () => {
    const ring = makePresetSpec('tuned');
    const C = ring.circumferenceM;
    const airTopM = craftAirThicknessM(ring);
    const start = fromAbsS(1_000_000, C, -50_000, airTopM);
    const target = fromAbsS(2_250_000, C, 80_000, 120);

    const planA = planChordHop(ring, start, target);
    const planB = planChordHop(ring, start, target);
    expect(planA).toEqual(planB);

    const scratchPlan = createChordHopPlan();
    const scratchSamples = createChordArcSamples();
    const planC = planChordHop(ring, start, target, {
      out: scratchPlan,
      samplesOut: scratchSamples,
    });
    expect(planC).toBe(scratchPlan);
    expect(planC.samples).toBe(scratchSamples);
    expect(planC).toEqual(planA);

    // Stepping in-place matches immutable stepping bit-for-bit.
    const sInPlace = createChordDriveState(start, C, 120);
    engageChordDrive(ring, sInPlace, planA, 120);
    let sImmut: ChordDriveState = createChordDriveState(start, C, 120);
    engageChordDrive(ring, sImmut, planA, 120);

    const ctrl = idleControls();
    for (let i = 0; i < 300; i++) {
      const ret = stepChordDrive(ring, sInPlace, ctrl, 1 / 60, sInPlace);
      expect(ret).toBe(sInPlace);
      sImmut = stepChordDrive(ring, sImmut, ctrl, 1 / 60);
    }
    expect(sInPlace).toEqual(sImmut);
  });

  it('guards non-finite inputs, rim bounds, MIN_AXIS_CLEARANCE_M, and clean mid-flight abort', () => {
    const ring = makePresetSpec('bishop');
    const C = ring.circumferenceM;
    const airTopM = craftAirThicknessM(ring);
    const goodStart = fromAbsS(10_000, C, 0, airTopM);
    const goodTarget = fromAbsS(210_000, C, 0, 0);

    // Invalid ring.
    const badRing = { ...ring, radiusM: MIN_AXIS_CLEARANCE_M * 0.5 };
    const rBadRing = planChordHop(badRing, goodStart, goodTarget);
    expect(rBadRing.valid).toBe(false);
    expect(rBadRing.rejectReason).toBe('invalid-ring');

    // Non-finite coordinates.
    const nanPos: RingPos = { ts0: 0, s: Number.NaN, u: 0, h: airTopM };
    const rNan = planChordHop(ring, nanPos, goodTarget);
    expect(rNan.valid).toBe(false);
    expect(rNan.rejectReason).toBe('invalid-pos');

    const infTarget: RingPos = { ts0: 0, s: 10, u: Number.POSITIVE_INFINITY, h: 0 };
    const rInf = planChordHop(ring, goodStart, infTarget);
    expect(rInf.valid).toBe(false);
    expect(rInf.rejectReason).toBe('invalid-pos');

    // Outside rim margin.
    const pastRim = fromAbsS(210_000, C, ring.widthM * 0.5 - RIM_MARGIN_M + 10, 0);
    const rRim = planChordHop(ring, goodStart, pastRim);
    expect(rRim.valid).toBe(false);
    expect(rRim.rejectReason).toBe('target-out-of-bounds');

    // Too close.
    const rClose = planChordHop(ring, goodStart, goodStart);
    expect(rClose.valid).toBe(false);
    expect(rClose.rejectReason).toBe('target-too-close');

    // Start/target violating MIN_AXIS_CLEARANCE_M.
    const tooHigh = fromAbsS(210_000, C, 0, ring.radiusM - MIN_AXIS_CLEARANCE_M + 100);
    const rHigh = planChordHop(ring, goodStart, tooHigh);
    expect(rHigh.valid).toBe(false);
    expect(rHigh.rejectReason).toBe('axis-clearance');
    expect(rHigh.apexAltM).toBeLessThan(ring.radiusM - MIN_AXIS_CLEARANCE_M);

    // Exact antipodal chord forced straight through the spin axis (Phi === pi).
    const omega = ringOmegaRadS(ring);
    const antipodalT = 30;
    const antipodalDeltaS = (Math.PI - omega * antipodalT) * ring.radiusM;
    const antipodalTarget = fromAbsS(10_000 + antipodalDeltaS, C, 0, airTopM);
    const rAxis = planChordHop(ring, goodStart, antipodalTarget, { flightTimeS: antipodalT });
    expect(rAxis.valid).toBe(false);
    expect(rAxis.rejectReason).toBe('axis-clearance');
    expect(rAxis.apexAltM).toBeLessThan(ring.radiusM - MIN_AXIS_CLEARANCE_M);

    // Clean mid-flight emergency abort (both helper and descend+boostPressed trigger).
    const validPlan = planChordHop(ring, goodStart, goodTarget);
    expect(validPlan.valid).toBe(true);
    const state = createChordDriveState(goodStart, C, 0);
    engageChordDrive(ring, state, validPlan, 0);
    const ctrl = idleControls();
    for (let i = 0; i < 200; i++) stepChordDrive(ring, state, ctrl, 1 / 60, state);
    expect(state.phase).toBe('ballistic-coast');

    const prevVelS = state.velS;
    const aborted = stepChordDrive(
      ring,
      state,
      { ...ctrl, descend: true, boostPressed: true },
      1 / 60,
      state,
    );
    expect(aborted.phase).toBe('aborted');
    expect(aborted.plan).toBeNull();
    expect(aborted.etaS).toBe(0);
    expect(aborted.discontinuity).toBe(false);
    expect(aborted.velS).toBe(prevVelS);

    // Handoff helper transfers cleanly into a ship CraftState.
    const craft = createCraftState(goodStart, C, 'ship');
    applyChordDriveToCraft(aborted, craft, ring);
    expect(craft.tier).toBe('ship');
    expect(craft.mounted).toBe(true);
    expect(craft.velS).toBe(aborted.velS);
    expect(craft.discontinuity).toBe(false);

    // Explicit abortChordDrive during pulse-climb and NaN dtS guard.
    const s2 = createChordDriveState(goodStart, C, 0);
    engageChordDrive(ring, s2, validPlan, 0);
    stepChordDrive(ring, s2, ctrl, Number.NaN, s2);
    expect(Number.isFinite(s2.pos.s)).toBe(true);
    expect(Number.isFinite(s2.velS)).toBe(true);
    abortChordDrive(s2, s2);
    expect(s2.phase).toBe('aborted');
    expect(s2.plan).toBeNull();
  });

  it('matches analytical target within < 5 m under pure unforced RK2 rotatingFrameAccel coast across Great Ring s = 0 seam and curved Bishop ring', () => {
    for (const id of ['bishop', 'great'] as const) {
      const ring = makePresetSpec(id);
      const C = ring.circumferenceM;
      const airTopM = craftAirThicknessM(ring);
      const halfDist = id === 'bishop' ? 750_000 : 500_000;
      const start = fromAbsS(C - halfDist, C, -15_000, airTopM);
      const target = fromAbsS(halfDist, C, 25_000, airTopM);
      const plan = planChordHop(ring, start, target);
      expect(plan.valid).toBe(true);

      // Force pure unforced RK2 coast all the way to plan.flightTimeS (no flare override).
      const state = createChordDriveState(start, C, 0);
      state.velS = plan.launchVelS;
      state.velU = plan.launchVelU;
      state.velH = plan.launchVelH;
      engageChordDrive(ring, state, plan, 0);
      expect(state.phase).toBe('ballistic-coast');
      state.coastStopS = plan.flightTimeS;

      const ctrl = idleControls();
      const dt = 1 / 60;
      const maxSteps = Math.ceil(plan.flightTimeS / dt) + 2;
      for (let i = 0; i < maxSteps && state.phase === 'ballistic-coast'; i++) {
        const rem = state.coastStopS - state.coastElapsedS;
        stepChordDrive(ring, state, ctrl, Math.min(dt, rem), state);
      }

      // Immediately upon coast completion, pure RK2 rotatingFrameAccel lands within < 5 m of target!
      const errS = Math.abs(deltaPosS(state.pos, target, C));
      const errU = Math.abs(state.pos.u - target.u);
      const errH = Math.abs(state.pos.h - airTopM);
      expect(errS).toBeLessThan(5);
      expect(errU).toBeLessThan(5);
      expect(errH).toBeLessThan(5);
    }
  });

  it('meets planChordHop (< 0.05 ms) and stepChordDrive (< 0.01 ms) CPU budgets via measureBudget', async () => {
    const ring = makePresetSpec('great');
    const C = ring.circumferenceM;
    const airTopM = craftAirThicknessM(ring);
    const start = fromAbsS(C - 250_000, C, 0, airTopM);
    const target = fromAbsS(250_000, C, 80_000, 100);

    const scratchPlan = createChordHopPlan();
    const scratchSamples = createChordArcSamples();

    // Real budget: planChordHop < 0.05 ms (CI 10x cap: 0.5 ms).
    const PLAN_ITERS = 200;
    const planBudget = await measureBudget(
      () => {
        for (let i = 0; i < PLAN_ITERS; i++) {
          planChordHop(ring, start, target, { out: scratchPlan, samplesOut: scratchSamples });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const planPerCallMs = planBudget.normalisedMs / PLAN_ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[chord-drive] planChordHop normalised=${planPerCallMs.toFixed(5)} ms/call (raw=${(planBudget.ms / PLAN_ITERS).toFixed(5)} ms, factor=${planBudget.runnerFactor.toFixed(2)}, budget=0.05 ms)`,
    );
    expect(planPerCallMs).toBeLessThan(0.05 * 10);

    // Real budget: stepChordDrive < 0.01 ms (CI 10x cap: 0.1 ms).
    const plan = planChordHop(ring, start, target);
    const state = createChordDriveState(start, C, 100);
    state.velS = plan.launchVelS;
    state.velU = plan.launchVelU;
    state.velH = plan.launchVelH;
    engageChordDrive(ring, state, plan, 100);
    const ctrl = idleControls();

    const STEP_ITERS = 1_000;
    const stepBudget = await measureBudget(
      () => {
        for (let i = 0; i < STEP_ITERS; i++) {
          state.phase = 'ballistic-coast';
          state.coastElapsedS = 5;
          state.pos.ts0 = start.ts0;
          state.pos.s = start.s;
          state.pos.u = start.u;
          state.pos.h = airTopM;
          state.velS = plan.launchVelS;
          state.velU = plan.launchVelU;
          state.velH = plan.launchVelH;
          stepChordDrive(ring, state, ctrl, 1 / 60, state);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const stepPerCallMs = stepBudget.normalisedMs / STEP_ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[chord-drive] stepChordDrive normalised=${stepPerCallMs.toFixed(5)} ms/call (raw=${(stepBudget.ms / STEP_ITERS).toFixed(5)} ms, factor=${stepBudget.runnerFactor.toFixed(2)}, budget=0.01 ms)`,
    );
    expect(stepPerCallMs).toBeLessThan(0.01 * 10);

    // Sanity check gravity reference matches STANDARD_GRAVITY_MPS2.
    expect(STANDARD_GRAVITY_MPS2).toBeCloseTo(9.80665, 5);
  });

  it('guards nullish/degenerate inputs, extreme ts0/d2 overflow, and throwing ground samplers', () => {
    const outPos: RingPos = { ts0: 1, s: 2, u: 3, h: 4 };
    offsetPosSInPlace(null as unknown as RingPos, 10, 5, 6, 6400, outPos);
    expect(outPos).toEqual({ ts0: 0, s: 0, u: 5, h: 6 });

    // Subnormal circumferenceM (`tilesAround <= 0`) and extreme `ts0`/`deltaSM` stay finite.
    offsetPosSInPlace({ ts0: 1, s: 2, u: 0, h: 0 }, 10, 1, 2, 1e-323, outPos);
    expect(Number.isFinite(outPos.ts0) && Number.isFinite(outPos.s)).toBe(true);
    offsetPosSInPlace({ ts0: 1e307, s: 10, u: 0, h: 0 }, 1e307, 1, 2, 64_000, outPos);
    expect(Number.isFinite(outPos.ts0) && Number.isFinite(outPos.s)).toBe(true);

    expect(maxChordSpeedMps(null)).toBeGreaterThan(0);
    expect(createChordArcSamples(Number.NaN)).toEqual([]);
    expect(createChordArcSamples(-4)).toEqual([]);
    expect(createChordArcSamples(Number.POSITIVE_INFINITY)).toEqual([]);

    const velOut: BallisticLaunchVel = {
      velS: 1,
      velU: 1,
      velH: 1,
      phi: 1,
      dx: 1,
      dy: 1,
      rMin: 1,
      apexAltM: 1,
    };
    solveBallisticChord(1e6, 1e-4, 50_000, 0, 100, 100, 0, velOut);
    expect(velOut.velS).toBe(0);
    expect(velOut.apexAltM).toBe(0);

    // Huge displacement must not overflow `dx^2 + dy^2` when solving `tauStar`.
    solveBallisticChord(1e160, 0, 1e159, 0, 0, 0, 100, velOut);
    expect(Number.isFinite(velOut.rMin)).toBe(true);
    expect(Number.isFinite(velOut.apexAltM)).toBe(true);

    const ring = makePresetSpec('great');
    const subnormalRing = { ...ring, circumferenceM: 1e-323 };
    const badPlan = planChordHop(
      subnormalRing,
      { ts0: 0, s: 0, u: 0, h: 10 },
      { ts0: 100, s: 0, u: 0, h: 10 },
      null as unknown as undefined,
    );
    expect(badPlan.valid).toBe(false);
    expect(badPlan.rejectReason).toBe('invalid-ring');

    const idle = createChordDriveState(null as unknown as RingPos, 1e-323, Number.NaN);
    expect(Number.isFinite(idle.pos.ts0) && Number.isFinite(idle.pos.s)).toBe(true);
    expect(() => engageChordDrive(ring, null as unknown as ChordDriveState, badPlan)).not.toThrow();
    expect(() => abortChordDrive(null as unknown as ChordDriveState)).not.toThrow();
    expect(() =>
      applyChordDriveToCraft(
        null as unknown as ChordDriveState,
        createCraftState(idle.pos, ring.circumferenceM, 'ship'),
        ring,
      ),
    ).not.toThrow();
    expect(() =>
      stepChordDrive(ring, null as unknown as ChordDriveState, idleControls(), 1 / 60),
    ).not.toThrow();

    // Throwing ground sampler stays isolated during active step.
    const start: RingPos = { ts0: 0, s: 0, u: 0, h: craftAirThicknessM(ring) + 500 };
    const target = fromAbsS(200_000, ring.circumferenceM);
    const plan = planChordHop(ring, start, { ts0: target.ts0, s: target.s, u: 0, h: 100 });
    expect(plan.valid).toBe(true);
    const active = createChordDriveState(start, ring.circumferenceM, 100);
    engageChordDrive(ring, active, plan, 100);
    const throwingGround = {
      heightAt() {
        throw new Error('ground offline');
      },
      normalAt() {
        return [0, 0, 1] as const;
      },
    };
    const next = stepChordDrive(
      ring,
      active,
      idleControls(),
      1 / 60,
      active,
      throwingGround as never,
    );
    expect(Number.isFinite(next.pos.h)).toBe(true);
    expect(Number.isFinite(next.altAglM)).toBe(true);
  });

  it('matches chord-kernel.wat analyticalMinG & tauStar closely on finite inputs while guarding R=1e160 overflow', () => {
    const { spec: great } = ringSpecFromName('chord-parity-great', presets.great);
    const { spec: bishop } = ringSpecFromName('chord-parity-bishop', presets.bishop);
    for (const ring of [great, bishop]) {
      const start = fromAbsS(0, ring.circumferenceM, 0, craftAirThicknessM(ring) + 1_000);
      const target = fromAbsS(ring.circumferenceM * 0.2, ring.circumferenceM, 15_000, 200);
      try {
        setChordWasmDisabledForTest(false);
        const wPlan = planChordHop(ring, start, target);
        setChordWasmDisabledForTest(true);
        const tPlan = planChordHop(ring, start, target);
        expect(wPlan.valid).toBe(true);
        expect(tPlan.valid).toBe(true);
        expect(Math.abs(wPlan.minEffectiveG - tPlan.minEffectiveG)).toBeLessThan(1e-13);
        expect(Math.abs(wPlan.apexAltM - tPlan.apexAltM)).toBeLessThan(1e-6);
      } finally {
        setChordWasmDisabledForTest(false);
      }
    }

    // Overflow fallback for huge R = 1e160 where d2 overflows float64.
    const hugeOut: BallisticLaunchVel = {
      velS: 0,
      velU: 0,
      velH: 0,
      phi: 0,
      dx: 0,
      dy: 0,
      rMin: 0,
      apexAltM: 0,
    };
    solveBallisticChord(1e160, 0, 1e159, 0, 0, 0, 100, hugeOut);
    expect(Number.isFinite(hugeOut.rMin)).toBe(true);
    expect(Number.isFinite(hugeOut.apexAltM)).toBe(true);
    expect(hugeOut.apexAltM).toBeGreaterThanOrEqual(0);
  });
});
