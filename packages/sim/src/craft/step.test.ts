import { deltaPosS, type Ground, TILE_BASE_M, type Water } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createFlatGround, createHeightFieldGround } from '../player/capsule.ts';
import { craftAirThicknessM, ringOmegaRadS } from './physics.ts';
import {
  createCraftState,
  resetCraftAux,
  stepCraft,
  stepCraftTrajectory,
  stepCraftTs,
} from './step.ts';
import {
  DEFAULT_CRAFT_TUNING,
  MAX_COMFORT_ROLL_RAD,
  MIN_AXIS_CLEARANCE_M,
  RIM_MARGIN_M,
  SHIP_MIN_SPEED_CAP_MPS,
  SHIP_SPIN_SPEED_CAP_FACTOR,
} from './tuning.ts';
import type { CraftControls } from './types.ts';

const DT = 1 / 60;

function controls(overrides: Partial<CraftControls> = {}): CraftControls {
  return {
    forward: 0,
    strafe: 0,
    ascend: false,
    descend: false,
    boost: false,
    boostPressed: false,
    yaw: 0,
    pitch: 0,
    reducedMotion: false,
    ...overrides,
  };
}

describe('stepCraft — ballistic conservation, seam wrap, hover, ship, and performance', () => {
  it('conserves specific angular momentum and kinetic energy on a bishop vacuum ballistic arc (< 1e-4)', () => {
    const base = ringSpecFromName('craft-bishop-vac', presets.bishop).spec;
    const spec = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const R = spec.radiusM;
    const omega = ringOmegaRadS(spec);
    const vSpin = omega * R;

    const state = createCraftState(
      { ts0: 10, s: 12, u: 0, h: 50_000 },
      spec.circumferenceM,
      'ship',
    );
    state.velS = -0.5 * vSpin;
    state.velU = 75;
    state.velH = 200;

    const r0 = R - state.pos.h;
    const vt0 = omega * r0 + state.velS;
    const L0 = r0 * vt0;
    const E0 = 0.5 * (vt0 * vt0 + state.velU * state.velU + state.velH * state.velH);

    const idle = controls();
    for (let i = 0; i < 600; i++) {
      stepCraft(state, spec, null, null, idle, DT);
    }

    const r1 = R - state.pos.h;
    const vt1 = omega * r1 + state.velS;
    const L1 = r1 * vt1;
    const E1 = 0.5 * (vt1 * vt1 + state.velU * state.velU + state.velH * state.velH);

    const relL = Math.abs(L1 - L0) / Math.abs(L0);
    const relE = Math.abs(E1 - E0) / Math.abs(E0);
    console.info(
      `craft bishop 600-tick vacuum drift: relL=${relL.toExponential(3)}, relE=${relE.toExponential(3)}`,
    );
    expect(relL).toBeLessThan(1e-4);
    expect(relE).toBeLessThan(1e-4);
    expect(state.airDensity).toBe(0);
    expect(state.effectiveG).toBeLessThan(0.4); // anti-spinward unloading
  });

  it('wraps cleanly across ts0 = 0 in +s and -s and stays accurate far from origin on great rings', () => {
    const base = ringSpecFromName('craft-great', presets.great).spec;
    const spec = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const C = spec.circumferenceM;
    const tiles = C / TILE_BASE_M;
    const lastTs0 = tiles - 1;
    const idle = controls();

    // Forward across ts0 = 0.
    const fwd = createCraftState({ ts0: lastTs0, s: 60, u: 0, h: 50_000 }, C, 'ship');
    fwd.velS = 600;
    const fwdStart = { ...fwd.pos };
    for (let i = 0; i < 60; i++) stepCraft(fwd, spec, null, null, idle, DT);
    expect(fwd.pos.ts0).toBeGreaterThanOrEqual(0);
    expect(fwd.pos.ts0).toBeLessThan(tiles);
    expect(fwd.pos.s).toBeGreaterThanOrEqual(0);
    expect(fwd.pos.s).toBeLessThan(TILE_BASE_M);
    expect(deltaPosS(fwdStart, fwd.pos, C)).toBeCloseTo(600, 0);

    // Backward across ts0 = 0.
    const back = createCraftState({ ts0: 0, s: 4, u: 0, h: 50_000 }, C, 'ship');
    back.velS = -600;
    const backStart = { ...back.pos };
    for (let i = 0; i < 60; i++) stepCraft(back, spec, null, null, idle, DT);
    expect(back.pos.ts0).toBe(lastTs0 - 9);
    expect(back.pos.s).toBeGreaterThanOrEqual(0);
    expect(back.pos.s).toBeLessThan(TILE_BASE_M);
    expect(deltaPosS(backStart, back.pos, C)).toBeCloseTo(-600, 0);

    // Far from origin on a great ring (ts0 = 1.5e10 ~ 9.6e11 m).
    const far = createCraftState({ ts0: 1.5e10, s: 10, u: 0, h: 50_000 }, C, 'ship');
    far.velS = 300;
    const farStart = { ...far.pos };
    for (let i = 0; i < 60; i++) stepCraft(far, spec, null, null, idle, DT);
    expect(far.pos.s).toBeGreaterThanOrEqual(0);
    expect(far.pos.s).toBeLessThan(TILE_BASE_M);
    expect(deltaPosS(farStart, far.pos, C)).toBeCloseTo(300, 0);
    expect(Number.isFinite(far.velS)).toBe(true);
    expect(Number.isFinite(far.velH)).toBe(true);
  });

  it('enforces rim-wall axial clamping, narrow-width fallback, and axis clearance ceiling', () => {
    const base = ringSpecFromName('craft-env', presets.bishop).spec;
    const spec = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const maxU = spec.widthM * 0.5 - RIM_MARGIN_M;
    const maxH = spec.radiusM - MIN_AXIS_CLEARANCE_M;

    const s = createCraftState(
      { ts0: 0, s: 0, u: maxU - 10, h: maxH - 10 },
      spec.circumferenceM,
      'ship',
    );
    s.velU = 5_000;
    s.velH = 5_000;
    stepCraft(s, spec, null, null, controls({ ascend: true }), DT);
    expect(s.pos.u).toBeLessThanOrEqual(maxU);
    expect(s.velU).toBe(0);
    expect(s.pos.h).toBeLessThanOrEqual(maxH);
    expect(s.velH).toBe(0);

    // Negative rim clamp.
    s.pos.u = -maxU + 5;
    s.velU = -5_000;
    stepCraft(s, spec, null, null, controls(), DT);
    expect(s.pos.u).toBeGreaterThanOrEqual(-maxU);
    expect(s.velU).toBe(0);

    // Degenerate narrow ring width <= 2 * RIM_MARGIN_M clamps cleanly to u = 0.
    const narrow = { ...spec, widthM: 80 };
    const nState = createCraftState({ ts0: 0, s: 0, u: 25, h: 100 }, narrow.circumferenceM, 'ship');
    stepCraft(nState, narrow, null, null, controls(), DT);
    expect(nState.pos.u).toBe(0);
  });

  it('hovers flycycle over stepped terrain and surface water while ignoring groundwater, with hop, boost, and comfort roll', () => {
    const { spec } = ringSpecFromName('craft-flycycle', presets.small);
    const C = spec.circumferenceM;
    // Terrain steps up from 0 m to 5 m at s >= 20 m, with a sunken river/lake bed (-10 m) for s >= 50 m.
    const ground = createHeightFieldGround((ts0, s) => {
      const x = ts0 * TILE_BASE_M + s;
      if (x >= 50) return -10;
      if (x >= 20) return 5;
      return 0;
    }, C);
    const water: Water = {
      waterAt(ts0, s) {
        const x = ts0 * TILE_BASE_M + s;
        if (x >= 120) {
          return { kind: 'river', surfaceM: 6, depthM: 16, flowS: 2, flowU: 0 };
        }
        if (x >= 50) {
          return { kind: 'lake', surfaceM: 4, depthM: 14, flowS: 0, flowU: 0 };
        }
        return { kind: 'groundwater', surfaceM: 2, depthM: 5, flowS: 0, flowU: 0 };
      },
    };

    const st = createCraftState({ ts0: 0, s: 5, u: 0, h: 1.8 }, C, 'flycycle');

    // Over dry ground with non-surface groundwater: ignores groundwater, hovers near 1.8 m above 0 m.
    for (let i = 0; i < 60; i++) stepCraft(st, spec, ground, water, controls(), DT);
    expect(st.overWater).toBe(false);
    expect(st.pos.h).toBeCloseTo(DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM, 1);
    expect(st.rollRad).toBe(0);

    // Ride forward over the 5 m step and out onto the 4 m lake surface.
    for (let i = 0; i < 180; i++) {
      stepCraft(st, spec, ground, water, controls({ forward: 1 }), DT);
    }
    expect(st.pos.ts0 * TILE_BASE_M + st.pos.s).toBeGreaterThan(50);
    expect(st.overWater).toBe(true);
    expect(st.pos.h).toBeGreaterThan(4 + DEFAULT_CRAFT_TUNING.flycycle.minClearanceM);
    expect(st.pos.h).toBeCloseTo(4 + DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM, 0);

    // Continue across the 6 m river surface as well.
    for (let i = 0; i < 180; i++) {
      stepCraft(st, spec, ground, water, controls({ forward: 1 }), DT);
    }
    expect(st.pos.ts0 * TILE_BASE_M + st.pos.s).toBeGreaterThan(120);
    expect(st.overWater).toBe(true);
    expect(st.pos.h).toBeCloseTo(6 + DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM, 0);

    // Flycycle repulsor hover also works on vacuum rings (atmosphere.density === 0).
    const vacSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    const vacCycle = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
    for (let i = 0; i < 60; i++) {
      stepCraft(vacCycle, vacSpec, createFlatGround(C, 0), null, controls(), DT);
    }
    expect(vacCycle.airDensity).toBe(0);
    expect(vacCycle.pos.h).toBeCloseTo(DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM, 1);

    // Ridge-hop impulse lifts craft clearly above hover target.
    const preHopH = st.pos.h;
    stepCraft(st, spec, ground, water, controls({ ascend: true }), DT);
    let peakH = st.pos.h;
    for (let i = 0; i < 30; i++) {
      stepCraft(st, spec, ground, water, controls({ ascend: false }), DT);
      if (st.pos.h > peakH) peakH = st.pos.h;
    }
    expect(peakH).toBeGreaterThan(preHopH + 1.0);

    // Boost drains capacitor, accelerates past cruise speed, then delays and recharges.
    const boostState = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
    const flat = createFlatGround(C, 0);
    for (let i = 0; i < 120; i++) {
      stepCraft(boostState, spec, flat, null, controls({ forward: 1, boost: true }), DT);
    }
    expect(boostState.velS).toBeGreaterThan(DEFAULT_CRAFT_TUNING.flycycle.cruiseSpeedMps + 25);
    expect(boostState.energy).toBeLessThan(0.6);
    const afterBoostEnergy = boostState.energy;
    // During rechargeDelayS, energy does not rise.
    stepCraft(boostState, spec, flat, null, controls({ forward: 0, boost: false }), DT);
    expect(boostState.energy).toBe(afterBoostEnergy);
    // After delay expires, energy recharges back toward 1.
    for (let i = 0; i < 180; i++) {
      stepCraft(boostState, spec, flat, null, controls({ forward: 0, boost: false }), DT);
    }
    expect(boostState.energy).toBeGreaterThan(afterBoostEnergy + 0.3);

    // Comfort banking roll: positive into right turn, capped <= 0.22 rad, attenuated under reducedMotion.
    const normalRoll = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
    const reducedRoll = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
    normalRoll.velS = 30;
    reducedRoll.velS = 30;
    for (let i = 0; i < 30; i++) {
      const yaw = i * 0.04; // turning right (+yaw)
      stepCraft(normalRoll, spec, flat, null, controls({ forward: 1, strafe: 0.8, yaw }), DT);
      stepCraft(
        reducedRoll,
        spec,
        flat,
        null,
        controls({ forward: 1, strafe: 0.8, yaw, reducedMotion: true }),
        DT,
      );
    }
    expect(normalRoll.rollRad).toBeGreaterThan(0.05);
    expect(Math.abs(normalRoll.rollRad)).toBeLessThanOrEqual(MAX_COMFORT_ROLL_RAD + 1e-9);
    expect(reducedRoll.rollRad).toBeGreaterThan(0);
    expect(Math.abs(reducedRoll.rollRad)).toBeLessThan(Math.abs(normalRoll.rollRad));
    expect(Math.abs(reducedRoll.rollRad)).toBeLessThanOrEqual(MAX_COMFORT_ROLL_RAD);
  });

  it('transitions personal ship from drag-limited atmosphere to drag-free ballistic acceleration and speed cap', () => {
    const base = ringSpecFromName('craft-ship', presets.small).spec;
    const spec = { ...base, atmosphere: { ...base.atmosphere, density: 1 } };
    const C = spec.circumferenceM;
    const flat = createFlatGround(C, 0);

    // Sea-level atmosphere (rho ~ 1): cruise saturates near 250 m/s.
    const atmo = createCraftState({ ts0: 0, s: 0, u: 0, h: 200 }, C, 'ship');
    for (let i = 0; i < 60 * 60; i++) {
      stepCraft(atmo, spec, flat, null, controls({ forward: 1 }), DT);
    }
    expect(atmo.airDensity).toBeGreaterThan(0.95);
    expect(atmo.velS).toBeGreaterThan(240);
    expect(atmo.velS).toBeLessThanOrEqual(270);

    // Above atmosphere top (rho = 0): same cruise thrust accelerates straight past 250 m/s without drag.
    const topM = craftAirThicknessM(spec);
    const exo = createCraftState({ ts0: 0, s: 0, u: 0, h: topM + 5_000 }, C, 'ship');
    for (let i = 0; i < 60 * 15; i++) {
      stepCraft(exo, spec, flat, null, controls({ forward: 1 }), DT);
    }
    expect(exo.airDensity).toBe(0);
    expect(exo.velS).toBeGreaterThan(400);

    // Vacuum ring: immediate drag-free thrust near datum, climbs cleanly out of 2.5 g well, and clamps at hard cap.
    const vacBase = ringSpecFromName('craft-vac-heavy', {
      ...presets.bishop,
      gravityG: 2.5,
    }).spec;
    const vacHeavy = { ...vacBase, atmosphere: { ...vacBase.atmosphere, density: 0 } };
    const climber = createCraftState(
      { ts0: 0, s: 0, u: 0, h: 10 },
      vacHeavy.circumferenceM,
      'ship',
    );
    for (let i = 0; i < 120; i++) {
      stepCraft(climber, vacHeavy, null, null, controls({ ascend: true }), DT);
    }
    expect(climber.airDensity).toBe(0);
    expect(climber.pos.h).toBeGreaterThan(30);

    const speedCap = Math.max(
      SHIP_MIN_SPEED_CAP_MPS,
      SHIP_SPIN_SPEED_CAP_FACTOR * ringOmegaRadS(vacHeavy) * vacHeavy.radiusM,
    );
    climber.velS = speedCap * 2;
    stepCraft(climber, vacHeavy, null, null, controls(), DT);
    expect(Math.hypot(climber.velS, climber.velU, climber.velH)).toBeLessThanOrEqual(
      speedCap + 1e-6,
    );
  });

  it('meets stepCraft per-tick CPU budget for flycycle and ship (budget < 0.10 ms, 10x CI cap 1.0 ms)', async () => {
    const { spec } = ringSpecFromName('craft-perf', presets.small);
    const C = spec.circumferenceM;
    const flat = createFlatGround(C, 0);
    const fc = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
    const sh = createCraftState({ ts0: 0, s: 0, u: 0, h: 500 }, C, 'ship');
    const cFly = controls({ forward: 1, strafe: 0.3, yaw: 0.2 });
    const cShip = controls({ forward: 1, pitch: 0.1, yaw: 0.1 });

    // Warm up JIT.
    for (let i = 0; i < 500; i++) {
      stepCraft(fc, spec, flat, null, cFly, DT);
      stepCraft(sh, spec, flat, null, cShip, DT);
    }

    const N = 3_000;
    const fcM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraft(fc, spec, flat, null, cFly, DT);
      },
      { rounds: 3, warmups: 0 },
    );
    const fcMs = fcM.normalisedMs / N;

    const shM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) stepCraft(sh, spec, flat, null, cShip, DT);
      },
      { rounds: 3, warmups: 0 },
    );
    const shMs = shM.normalisedMs / N;

    console.info(
      `stepCraft ticks mean: flycycle=${(fcMs * 1000).toFixed(2)} us (factor ${fcM.runnerFactor.toFixed(2)}), ship=${(shMs * 1000).toFixed(2)} us (factor ${shM.runnerFactor.toFixed(2)}, budget 100 us)`,
    );
    // Real budget: < 0.10 ms (100 us) per tick inside FRAME_BUDGET_MS.sim = 2 ms; fail at 10x = 1.0 ms (AGENTS.md Rule 9).
    expect(fcMs).toBeLessThan(1.0);
    expect(shMs).toBeLessThan(1.0);
  });

  it('guards non-finite or negative hoverTargetM in resetCraftAux without poisoning flycycle hover (#845)', () => {
    const { spec } = ringSpecFromName('craft-aux-guard', presets.small);
    const C = spec.circumferenceM;
    const flat = createFlatGround(C, 0);
    for (const badTarget of [Number.NaN, Number.POSITIVE_INFINITY, -3]) {
      const fc = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
      resetCraftAux(fc, badTarget);
      for (let i = 0; i < 120; i++) {
        stepCraft(fc, spec, flat, null, controls(), DT);
      }
      expect(Number.isFinite(fc.pos.h)).toBe(true);
      expect(fc.grounded).toBe(true);
      expect(fc.altAglM).toBeCloseTo(DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM, 1);
    }
  });

  it('guards non-finite sweepCapsule hit.pos, overflowed hitNormal, and extreme/non-finite enforceEnvelopes velocities (#946)', () => {
    const { spec } = ringSpecFromName('craft-step-guards', presets.small);

    // 1. Suit sweepCapsule returning NaN pos and overflowed hitNormal ([1e200, 0, 0]).
    const badGround: Ground = {
      heightAt: () => 0,
      sweepCapsule: () => ({
        pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: 0, h: 10 },
        hitNormal: [1e200, 0, 0],
      }),
    };
    const suit = createCraftState({ ts0: 1, s: 10, u: 0, h: 12 }, spec.circumferenceM, 'suit');
    suit.grounded = false;
    suit.velS = 20;
    suit.velH = 4;
    stepCraft(suit, spec, badGround, null, controls({ forward: 1 }), DT);
    expect(Number.isFinite(suit.pos.ts0)).toBe(true);
    expect(Number.isFinite(suit.pos.s)).toBe(true);
    expect(Number.isFinite(suit.pos.u)).toBe(true);
    expect(Number.isFinite(suit.pos.h)).toBe(true);
    expect(Number.isFinite(suit.velS)).toBe(true);
    expect(Number.isFinite(suit.velU)).toBe(true);
    expect(Number.isFinite(suit.velH)).toBe(true);

    // 2. Ship velocity magnitude exceeding sqrt(Number.MAX_VALUE) (~1e200) clamps without Infinity/NaN.
    const ship = createCraftState({ ts0: 0, s: 0, u: 0, h: 500 }, spec.circumferenceM, 'ship');
    ship.velS = 1e200;
    ship.velU = 1e200;
    stepCraft(ship, spec, createFlatGround(spec.circumferenceM, 0), null, controls(), DT);
    expect(Number.isFinite(ship.velS)).toBe(true);
    expect(Number.isFinite(ship.velU)).toBe(true);
    expect(Number.isFinite(ship.velH)).toBe(true);
    expect(Number.isFinite(ship.pos.h)).toBe(true);
  });

  it('feathers flycycle ground-effect cushion smoothly and anticipates rising slopes at boost speed (#331)', () => {
    const { spec } = ringSpecFromName('craft-flycycle-slope', presets.small);
    const C = spec.circumferenceM;
    const flat = createFlatGround(C, 0);

    // 1. Smooth vertical acceleration across the cushion feather zone (no hard snap at +4.0 m).
    const samples: number[] = [];
    for (let h = 3.5; h <= 9.0; h += 0.25) {
      const st = createCraftState({ ts0: 0, s: 0, u: 0, h }, C, 'flycycle');
      stepCraft(st, spec, flat, null, controls(), DT);
      samples.push(st.velH / DT);
    }
    for (let i = 1; i < samples.length; i++) {
      // Max acceleration step between adjacent 0.25 m altitudes must be smooth (< 2.5 m/s^2), not a ~10 m/s^2 snap.
      expect(Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0))).toBeLessThan(2.5);
    }

    // 2. Predictive upslope anticipation: boosting at 80 m/s into a 10 m ramp clears minClearanceM smoothly.
    const ramp = createHeightFieldGround((ts0, s) => {
      const x = ts0 * TILE_BASE_M + s;
      if (x <= 30) return 0;
      if (x >= 70) return 10;
      return ((x - 30) / 40) * 10;
    }, C);
    const rider = createCraftState({ ts0: 0, s: 0, u: 0, h: 1.8 }, C, 'flycycle');
    rider.velS = 75;
    let minAgl = Infinity;
    for (let i = 0; i < 80; i++) {
      stepCraft(rider, spec, ramp, null, controls({ forward: 1, boost: true }), DT);
      minAgl = Math.min(minAgl, rider.altAglM);
    }
    expect(rider.pos.ts0 * TILE_BASE_M + rider.pos.s).toBeGreaterThan(70);
    // Clears the ramp comfortably above the hard 0.5 m floor clamp.
    expect(minAgl).toBeGreaterThan(DEFAULT_CRAFT_TUNING.flycycle.minClearanceM + 0.3);
  });

  it('holds personal ship steady in hands-off atmospheric VTOL hover, descends on crouch, and stays purely ballistic in vacuum (#331)', () => {
    const base = ringSpecFromName('craft-ship-vtol', presets.small).spec;
    const atmoSpec = { ...base, atmosphere: { ...base.atmosphere, density: 1 } };
    const vacSpec = { ...base, atmosphere: { ...base.atmosphere, density: 0 } };
    const C = atmoSpec.circumferenceM;
    const flat = createFlatGround(C, 0);

    // Hands-off in atmosphere (rho ~ 1): holds altitude smoothly and damps initial vertical drift.
    const vtol = createCraftState({ ts0: 0, s: 0, u: 0, h: 200 }, C, 'ship');
    vtol.velH = -6;
    for (let i = 0; i < 120; i++) {
      stepCraft(vtol, atmoSpec, flat, null, controls(), DT);
    }
    expect(Math.abs(vtol.velH)).toBeLessThan(0.2);
    expect(vtol.pos.h).toBeGreaterThan(195);
    expect(vtol.pos.h).toBeLessThan(201);

    // Holding descend in atmosphere releases VTOL hold and descends cleanly.
    const preDescendH = vtol.pos.h;
    for (let i = 0; i < 60; i++) {
      stepCraft(vtol, atmoSpec, flat, null, controls({ descend: true }), DT);
    }
    expect(vtol.pos.h).toBeLessThan(preDescendH - 12);

    // Hands-off in vacuum (rho === 0): zero VTOL stabilizers — pure rotating-frame freefall.
    const freefall = createCraftState({ ts0: 0, s: 0, u: 0, h: 500 }, C, 'ship');
    for (let i = 0; i < 120; i++) {
      stepCraft(freefall, vacSpec, flat, null, controls(), DT);
    }
    expect(freefall.pos.h).toBeLessThan(485);
    expect(freefall.velH).toBeLessThan(-15);
  });

  it('engages ring-scaled Exospheric Pulse Drive on vacuum ship boost while preserving atmospheric boost equilibrium and ballistic conservation (#331)', () => {
    const base = ringSpecFromName('craft-ship-pulse', presets.small).spec;
    const spec = { ...base, atmosphere: { ...base.atmosphere, density: 1 } };
    const C = spec.circumferenceM;
    const flat = createFlatGround(C, 0);

    // 1. Sea-level boost stays drag-limited near 900 m/s (pulse drive stays 0 in atmosphere).
    const atmoBoost = createCraftState({ ts0: 0, s: 0, u: 0, h: 300 }, C, 'ship');
    for (let i = 0; i < 60; i++) {
      stepCraft(atmoBoost, spec, flat, null, controls({ forward: 1, boost: true }), DT);
    }
    expect(atmoBoost.airDensity).toBeGreaterThan(0.9);
    expect(atmoBoost.velS).toBeGreaterThan(80);
    expect(atmoBoost.velS).toBeLessThan(125); // ~108 m/s^2 minus drag over 1 s

    // 2. Above atmosphere top (rho === 0): anti-spin pulse boost rapidly accelerates into orbital float
    //    (effectiveG < 0.05) on a single capacitor burn, then conserves L & E on release.
    const topM = craftAirThicknessM(spec);
    const pulse = createCraftState({ ts0: 0, s: 0, u: 0, h: topM + 5_000 }, C, 'ship');
    const antiSpinYaw = Math.PI; // -s anti-spinward
    for (let i = 0; i < 60 * 9; i++) {
      stepCraft(
        pulse,
        spec,
        flat,
        null,
        controls({ forward: 1, boost: true, yaw: antiSpinYaw }),
        DT,
      );
    }
    expect(pulse.airDensity).toBe(0);
    expect(pulse.velS).toBeLessThan(-3_500);
    expect(pulse.effectiveG).toBeLessThan(0.05);
    expect(pulse.energy).toBeGreaterThan(0.15); // exospheric reduced drain keeps charge reserve

    // Release boost & thrust: pure rotating-frame angular momentum conservation (< 1e-4).
    const R = spec.radiusM;
    const omega = ringOmegaRadS(spec);
    const r0 = R - pulse.pos.h;
    const L0 = r0 * (omega * r0 + pulse.velS);
    for (let i = 0; i < 180; i++) {
      stepCraft(pulse, spec, flat, null, controls(), DT);
    }
    const r1 = R - pulse.pos.h;
    const L1 = r1 * (omega * r1 + pulse.velS);
    expect(Math.abs(L1 - L0) / Math.max(1, Math.abs(L0))).toBeLessThan(1e-4);
  });

  it('guards nullish state/pos/controls/tuning and throwing ground/water providers in stepCraft', () => {
    const spec = ringSpecFromName('craft-null-guards', presets.small).spec;
    const st = createCraftState(
      null as unknown as Parameters<typeof createCraftState>[0],
      spec.circumferenceM,
      'suit',
    );
    const throwingGround = {
      heightAt: () => {
        throw new Error('height boom');
      },
      sweepCapsule: () => {
        throw new Error('sweep boom');
      },
    };
    const throwingWater = {
      waterAt: () => {
        throw new Error('water boom');
      },
    };
    expect(() =>
      stepCraft(
        st,
        spec,
        throwingGround,
        throwingWater,
        null as unknown as Parameters<typeof stepCraft>[4],
        DT,
      ),
    ).not.toThrow();
    expect(Number.isFinite(st.pos.h)).toBe(true);
    expect(() =>
      stepCraft(
        null as unknown as Parameters<typeof stepCraft>[0],
        null as unknown as Parameters<typeof stepCraft>[1],
        null,
        null,
        controls(),
        DT,
      ),
    ).not.toThrow();
    expect(() =>
      stepCraftTrajectory(
        null as unknown as Parameters<typeof stepCraftTrajectory>[0],
        null as unknown as Parameters<typeof stepCraftTrajectory>[1],
        controls(),
        DT,
        10,
      ),
    ).not.toThrow();
  });

  it('prevents high-speed personal ship from tunneling through a narrow ridge between tick endpoints (WASM & TS parity)', () => {
    const spec = ringSpecFromName('ship-ridge-sweep', presets.small).spec;
    const ridge = createHeightFieldGround((ts0, s) => {
      const absS = ts0 * 64 + s;
      return absS >= 15 && absS <= 20 ? 55 : 0;
    }, spec.circumferenceM);

    const stWasm = createCraftState({ ts0: 0, s: 10, u: 0, h: 15 }, spec.circumferenceM, 'ship');
    stWasm.velS = 900; // 15 m/tick -> steps from s=10 to s=25 right across the 15..20 ridge!
    const stTs = createCraftState({ ts0: 0, s: 10, u: 0, h: 15 }, spec.circumferenceM, 'ship');
    stTs.velS = 900;

    stepCraft(stWasm, spec, ridge, null, controls({ forward: 1, boost: true }), DT);
    stepCraftTs(stTs, spec, ridge, null, controls({ forward: 1, boost: true }), DT);

    const minClearance = DEFAULT_CRAFT_TUNING.ship.minClearanceM;
    expect(stWasm.pos.h).toBeGreaterThanOrEqual(55 + minClearance - 1e-6);
    expect(stTs.pos.h).toBeGreaterThanOrEqual(55 + minClearance - 1e-6);
    expect(stWasm.pos.h).toBeCloseTo(stTs.pos.h, 9);
    expect(stWasm.pos.s).toBeCloseTo(stTs.pos.s, 9);
  });
});
