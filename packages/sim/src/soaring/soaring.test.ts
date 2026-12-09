import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  computeGlideReach,
  createCrossCountryState,
  createVariometerState,
  resetVariometerState,
  stepCrossCountrySession,
  stepVariometer,
} from './computer.ts';

describe('glider Total-Energy Variometer & Cross-Country Flight Computer (#331, #2219)', () => {
  it('compensates stick-thermal zoom climbs and produces distinct lift/zero/sink acoustic cues', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small);
    const vario = createVariometerState();
    const g = spec.gravityG * 9.80665;

    // 1. Initialize steady level flight at 20 m/s.
    stepVariometer(vario, spec, { altitudeM: 200, velHMps: 0, airspeedMps: 20, yawRad: 0 }, 0.1);
    expect(vario.cue.mode).toBe('zero');
    expect(vario.cue.beepOn).toBe(false);

    // 2. Pure stick-thermal zoom climb: trading airspeed for altitude (`v_h = +2 m/s`, `dv/dt = -g * 2 / 20`).
    // Total-energy climb rate should stay near 0 (not trigger false lift beeps!).
    const dvZoom = -(g * 2.0) / 19.5;
    let speed = 20;
    for (let i = 0; i < 6; i++) {
      speed += dvZoom * 0.1;
      stepVariometer(
        vario,
        spec,
        { altitudeM: 200 + i * 0.2, velHMps: 2.0, airspeedMps: speed, yawRad: 0 },
        0.1,
      );
    }
    expect(Math.abs(vario.teClimbMps)).toBeLessThan(0.25);

    // 3. True thermal updraft at constant airspeed (`v_h = +3.0 m/s`): rising pitch & pulsed cadence!
    resetVariometerState(vario);
    stepVariometer(vario, spec, { altitudeM: 200, velHMps: 0, airspeedMps: 16, yawRad: 0 }, 0.1);
    let sawBeepOn = false;
    let sawBeepOff = false;
    for (let i = 0; i < 20; i++) {
      stepVariometer(
        vario,
        spec,
        { altitudeM: 200 + i * 0.3, velHMps: 3.0, airspeedMps: 16, yawRad: 0 },
        0.1,
      );
      if (vario.cue.mode === 'lift') {
        if (vario.cue.beepOn) sawBeepOn = true;
        else sawBeepOff = true;
      }
    }
    expect(vario.cue.mode).toBe('lift');
    expect(vario.cue.pitchHz).toBeGreaterThan(750);
    expect(vario.cue.cadenceHz).toBeGreaterThan(2.0);
    expect(sawBeepOn && sawBeepOff).toBe(true);

    // reducedMotion disables rhythmic beep pulsing while keeping continuous pitch.
    stepVariometer(
      vario,
      spec,
      { altitudeM: 210, velHMps: 3.0, airspeedMps: 16, yawRad: 0, reducedMotion: true },
      0.1,
    );
    expect(vario.cue.cadenceHz).toBe(0);
    expect(vario.cue.beepOn).toBe(true);

    // 4. Sink air (`v_h = -2.5 m/s`): low continuous sink hum.
    resetVariometerState(vario);
    for (let i = 0; i < 20; i++) {
      stepVariometer(
        vario,
        spec,
        { altitudeM: 180, velHMps: -2.5, airspeedMps: 16, yawRad: 0 },
        0.1,
      );
    }
    expect(vario.cue.mode).toBe('sink');
    expect(vario.cue.pitchHz).toBeGreaterThanOrEqual(200);
    expect(vario.cue.pitchHz).toBeLessThan(340);
    expect(vario.cue.cadenceHz).toBe(0);
    expect(vario.cue.beepOn).toBe(true);
  });

  it('guides thermal-core centering left, right, centered, and search cleanly', () => {
    const { spec } = ringSpecFromName('amber-thermal', presets.small);
    const vario = createVariometerState();

    // Outside lift -> search.
    stepVariometer(vario, spec, { altitudeM: 150, velHMps: -0.5, airspeedMps: 16, yawRad: 0 }, 0.1);
    expect(vario.centeringHint).toBe('search');

    // Turning left (+yaw) while lift strengthens -> turn-left!
    let yaw = 0;
    for (let i = 0; i < 10; i++) {
      yaw += 0.08;
      stepVariometer(
        vario,
        spec,
        { altitudeM: 160, velHMps: 0.5 + i * 0.35, airspeedMps: 16, yawRad: yaw },
        0.1,
      );
    }
    expect(vario.centeringHint).toBe('turn-left');

    // Continuing left (+yaw) as lift weakens -> reverse to turn-right!
    for (let i = 0; i < 8; i++) {
      yaw += 0.08;
      stepVariometer(
        vario,
        spec,
        { altitudeM: 180, velHMps: Math.max(0.4, 3.5 - i * 0.45), airspeedMps: 16, yawRad: yaw },
        0.1,
      );
    }
    expect(vario.centeringHint).toBe('turn-right');

    // Steady strong lift -> centered!
    for (let i = 0; i < 40; i++) {
      stepVariometer(
        vario,
        spec,
        { altitudeM: 220, velHMps: 2.5, airspeedMps: 16, yawRad: yaw },
        0.1,
      );
    }
    expect(vario.centeringHint).toBe('centered');
  });

  it('computes wrap-safe final-glide reach and O’Neill Cylinder low-g L/D boost accurately', () => {
    const open = ringSpecFromName('open-glide', presets.small).spec;
    const island = ringSpecFromName('island-glide', cylinderPresets.islandThree).spec;

    // 1. Open ring wrap-safe across s = 0 seam: distance = 1,000 m, nominal L/D = 10 -> needs 100 m + 30 m margin = 130 m.
    const lastTs0 = Math.floor(open.circumferenceM / TILE_BASE_M) - 8; // ~512 m before seam
    const reachOpen = computeGlideReach(open, {
      from: { ts0: lastTs0, s: 12, u: 0, h: 250 },
      target: { ts0: 7, s: 52, u: 0, h: 0 }, // 1,000 m across seam!
      nominalLD: 10,
      cruiseSpeedMps: 16,
      safetyMarginM: 30,
    });
    expect(reachOpen.distanceM).toBeCloseTo(1_000, 1);
    expect(reachOpen.gravityRatio).toBe(1);
    expect(reachOpen.effectiveLD).toBeCloseTo(10, 6);
    expect(reachOpen.requiredAltitudeM).toBeCloseTo(130, 1);
    expect(reachOpen.altitudeMarginM).toBeCloseTo(120, 1);
    expect(reachOpen.reachable).toBe(true);
    expect(reachOpen.maxReachM).toBeCloseTo(2_200, 1);

    // Headwind reduces reach; tailwind boosts reach.
    const reachHeadwind = computeGlideReach(open, {
      from: { ts0: 0, s: 0, u: 0, h: 250 },
      target: { ts0: 0, s: 1_000, u: 0, h: 0 },
      headwindMps: 8,
    });
    expect(reachHeadwind.trackLD).toBeCloseTo(5, 6);
    expect(reachHeadwind.altitudeMarginM).toBeLessThan(reachOpen.altitudeMarginM);

    // 2. Inside O'Neill Island Three at h = 0.5 * R (~0.5g): effective L/D doubles to 20:1!
    const midH = island.radiusM * 0.5;
    const reachCyl = computeGlideReach(island, {
      from: { ts0: 0, s: 0, u: 0, h: midH },
      target: { ts0: 0, s: 2_000, u: 0, h: midH - 200 },
      nominalLD: 10,
      safetyMarginM: 30,
    });
    expect(reachCyl.gravityRatio).toBeCloseTo(0.5, 4);
    expect(reachCyl.effectiveLD).toBeCloseTo(20, 4);
    expect(reachCyl.requiredAltitudeM).toBeCloseTo(midH - 200 + 30 + 100, 1);
    expect(reachCyl.reachable).toBe(true);
  });

  it('tracks wrap-safe unpowered cross-country distance, resets on landing, and stays well inside CPU budget', async () => {
    const island = ringSpecFromName('island-xc', cylinderPresets.islandThree).spec;
    const C = island.circumferenceM;
    const lastTs0 = Math.floor(C / TILE_BASE_M) - 1;
    const xc = createCrossCountryState();

    // Flight 1: cross the s = 0 seam cleanly (`ts0 = lastTs0, s = 54` -> `ts0 = 0, s = 10` = +20 m!).
    stepCrossCountrySession(xc, { ts0: lastTs0, s: 54, u: 0, h: 120 }, C, true, 100, 1.5, 0.5);
    stepCrossCountrySession(xc, { ts0: 0, s: 10, u: 0, h: 145 }, C, true, 125, 2.4, 0.5);
    stepCrossCountrySession(xc, { ts0: 0, s: 40, u: 40, h: 160 }, C, true, 140, 1.8, 0.5);
    expect(xc.flightCount).toBe(1);
    expect(xc.currentFlightDistanceM).toBeCloseTo(70, 3); // 20 m + hypot(30, 40) = 70 m
    expect(xc.longestFlightDistanceM).toBeCloseTo(70, 3);
    expect(xc.maxAltitudeM).toBe(160);
    expect(xc.maxAglM).toBe(140);
    expect(xc.peakClimbMps).toBe(2.4);

    // Touchdown resets currentFlightDistanceM while preserving session longest!
    stepCrossCountrySession(xc, { ts0: 0, s: 40, u: 40, h: 0 }, C, false, 0, 0, 0.1);
    expect(xc.currentFlightDistanceM).toBe(0);
    expect(xc.longestFlightDistanceM).toBeCloseTo(70, 3);

    // Shorter Flight 2 does not overwrite longestFlightDistanceM.
    stepCrossCountrySession(xc, { ts0: 2, s: 0, u: 0, h: 50 }, C, true, 50, 0.5, 0.5);
    stepCrossCountrySession(xc, { ts0: 2, s: 15, u: 0, h: 48 }, C, true, 48, -0.2, 0.5);
    expect(xc.flightCount).toBe(2);
    expect(xc.currentFlightDistanceM).toBeCloseTo(15, 3);
    expect(xc.longestFlightDistanceM).toBeCloseTo(70, 3);
    expect(xc.totalDistanceM).toBeCloseTo(85, 3);

    // Rule-9 CPU budget check: < 5 us/eval real -> 50 us CI 10x cap.
    const vario = createVariometerState();
    const ITERS = 5_000;
    const from = { ts0: 2, s: 10, u: 0, h: 400 };
    const target = { ts0: 20, s: 10, u: 120, h: 50 };
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          stepVariometer(
            vario,
            island,
            { altitudeM: 400, velHMps: 1.4, airspeedMps: 16, yawRad: 0.01 * i },
            1 / 60,
          );
          computeGlideReach(island, { from, target });
        }
      },
      { rounds: 5, warmups: 1 },
    );
    const usPerEval = (m.normalisedMs * 1000) / ITERS;
    console.log(
      `soaring computer combined eval: ${usPerEval.toFixed(4)} us/eval (runner ${m.runnerFactor.toFixed(2)}, real budget 5 us)`,
    );
    expect(usPerEval).toBeLessThan(50);
  });
});
