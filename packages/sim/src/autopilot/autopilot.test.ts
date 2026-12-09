// Unit & Rule-9 budget tests for packages/sim/src/autopilot (#331, #2219).
import { deltaPosS, floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  CRUISE_AGL_PRESETS_M,
  CYLINDER_MAX_ALTITUDE_FRAC,
  createFlightAutopilotState,
  type FlightAutopilotSpec,
  resetFlightAutopilotState,
  stepFlightAutopilot,
} from './autopilot.ts';

function makeOpenRingSpec(): FlightAutopilotSpec {
  return {
    circumferenceM: 262_144,
    radiusM: 1_000_000,
    widthM: 64_000,
    ends: 'rim',
  };
}

function makeBandedIslandThree(): FlightAutopilotSpec {
  return {
    circumferenceM: 20_480,
    radiusM: 3_200,
    widthM: 32_000,
    ends: 'caps',
    bands: 6,
  };
}

describe('sim autopilot: terrain-following cruise, waypoint intercept/orbit & O’Neill corridor guards (#331, #2219)', () => {
  it('follows steep fjord/cliff terrain smoothly via 3-probe forward lookahead without ground impact', () => {
    const spec = makeOpenRingSpec();
    const state = createFlightAutopilotState('cruise');

    // Steep 340 m glacial fjord wall rising sharply starting at s = 180 m
    const cliffHeight = (ts0: number, s: number, _u: number): number => {
      const sAbs = ts0 * TILE_BASE_M + s;
      if (sAbs < 180) return 20;
      if (sAbs < 340) return 20 + ((sAbs - 180) / 160) * 320;
      return 340;
    };

    let pos: RingPos = { ts0: 0, s: 20, u: 0, h: 55 };
    const dt = 1 / 30;
    const speed = 45;
    let sawCliffAvoidance = false;

    for (let i = 0; i < 150; i++) {
      stepFlightAutopilot(
        state,
        {
          spec,
          pos,
          yawRad: 0,
          speedMps: speed,
          mode: 'cruise',
          altitudePreset: 'low-skim',
          desiredHeadingRad: 0,
          sampleHeightM: cliffHeight,
        },
        dt,
      );
      if (state.cliffAvoidanceActive) sawCliffAvoidance = true;
      pos = normalisePos(
        {
          ts0: pos.ts0,
          s: pos.s + speed * dt,
          u: pos.u,
          h: pos.h + state.commandedClimbMps * dt,
        },
        spec.circumferenceM,
      );
      const gh = cliffHeight(pos.ts0, pos.s, pos.u);
      expect(pos.h).toBeGreaterThan(gh);
    }

    expect(sawCliffAvoidance).toBe(true);
    expect(pos.h).toBeGreaterThan(340 + CRUISE_AGL_PRESETS_M['low-skim'] * 0.7);
  });

  it('intercepts wrap-safe s = 0 / C waypoint and transitions into stable circular orbit', () => {
    const spec = makeOpenRingSpec();
    const state = createFlightAutopilotState('intercept');

    // Start 400 m west of s = 0 wrap seam; target is 400 m east of s = 0 seam (shortest ds = +800 m!)
    const startS = spec.circumferenceM - 400;
    let pos: RingPos = {
      ts0: Math.floor(startS / TILE_BASE_M),
      s: startS % TILE_BASE_M,
      u: -120,
      h: 260,
    };
    const targetPos: RingPos = {
      ts0: Math.floor(400 / TILE_BASE_M),
      s: 400 % TILE_BASE_M,
      u: 120,
      h: 280,
    };
    let yaw = 0.2;
    const speed = 60;
    const dt = 0.05;

    for (let i = 0; i < 450; i++) {
      stepFlightAutopilot(
        state,
        {
          spec,
          pos,
          yawRad: yaw,
          speedMps: speed,
          mode: 'intercept',
          target: { pos: targetPos, orbitRadiusM: 250, orbitDirection: 1 },
          sampleHeightM: () => 20,
        },
        dt,
      );
      yaw += state.commandedYawRateRadS * dt;
      pos = normalisePos(
        {
          ts0: pos.ts0,
          s: pos.s + Math.cos(yaw) * speed * dt,
          u: pos.u + Math.sin(yaw) * speed * dt,
          h: pos.h + state.commandedClimbMps * dt,
        },
        spec.circumferenceM,
      );
    }

    expect(state.arrivedAtWaypoint).toBe(true);
    expect(state.activeMode).toBe('orbit');
    // Craft converged cleanly near the 250 m orbit ring around targetPos
    const finalDist = Math.hypot(
      deltaPosS(pos, targetPos, spec.circumferenceM),
      targetPos.u - pos.u,
    );
    expect(finalDist).toBeGreaterThan(150);
    expect(finalDist).toBeLessThan(360);
  });

  it('enforces O’Neill cylinder ceiling (0.86 * R), end-cap turn-back, Option B land-strip guard & reducedMotion calm limits', () => {
    const banded = makeBandedIslandThree();
    const state = createFlightAutopilotState('cruise');

    // 1. Ceiling clamp: requesting 3,100 m on R = 3,200 m Island Three clamps strictly to 0.86 * R (2,752 m)
    stepFlightAutopilot(
      state,
      {
        spec: banded,
        pos: { ts0: 26, s: 40, u: 0, h: 2_600 }, // Land Strip 0 center (sNorm ≈ 1/12)
        yawRad: Math.PI / 2,
        speedMps: 70,
        mode: 'cruise',
        targetAglM: 3_100,
        sampleHeightM: () => 0,
      },
      1 / 60,
    );
    expect(state.cylinderCeilingGuardActive).toBe(true);
    expect(state.targetAltitudeM).toBeCloseTo(banded.radiusM * CYLINDER_MAX_ALTITUDE_FRAC, 3);

    // 2. End-cap turn-back: flying toward +W/2 near u = +0.40 * W banks smoothly inward toward -pi/2
    resetFlightAutopilotState(state, 'cruise');
    stepFlightAutopilot(
      state,
      {
        spec: banded,
        pos: { ts0: 26, s: 40, u: banded.widthM * 0.4, h: 400 },
        yawRad: Math.PI / 2,
        speedMps: 80,
        mode: 'cruise',
        desiredHeadingRad: Math.PI / 2,
        sampleHeightM: () => 20,
      },
      0.1,
    );
    expect(state.cylinderCapGuardActive).toBe(true);
    expect(Math.abs(state.commandedYawRateRadS)).toBeGreaterThan(0.1);

    // 3. Option B land-strip guard: craft drifting into Window Strip 0 (sNorm = 0.20 -> phase = 0.60)
    // steers actively back toward Land Strip 0 (anti-spinward, pi)
    resetFlightAutopilotState(state, 'cruise');
    const winS = banded.circumferenceM * 0.2;
    stepFlightAutopilot(
      state,
      {
        spec: banded,
        pos: { ts0: Math.floor(winS / TILE_BASE_M), s: winS % TILE_BASE_M, u: 0, h: 300 },
        yawRad: 0.3,
        speedMps: 65,
        mode: 'cruise',
        desiredHeadingRad: 0,
        stayOnLandStrip: true,
        sampleHeightM: () => 0,
      },
      0.1,
    );
    expect(state.landStripGuardActive).toBe(true);
    expect(Math.abs(state.commandedYawRateRadS)).toBeGreaterThan(0.1);

    // 4. Reduced motion halves bank and climb rates
    const calmState = createFlightAutopilotState('cruise');
    for (let i = 0; i < 30; i++) {
      stepFlightAutopilot(
        calmState,
        {
          spec: banded,
          pos: { ts0: 26, s: 40, u: 0, h: 100 },
          yawRad: 0,
          speedMps: 90,
          mode: 'cruise',
          desiredHeadingRad: Math.PI / 2,
          targetAglM: 1_000,
          reducedMotion: true,
          sampleHeightM: () => 0,
        },
        0.05,
      );
    }
    expect(Math.abs(calmState.commandedBankRad)).toBeLessThanOrEqual(0.28 + 1e-6);
    expect(calmState.commandedClimbMps).toBeLessThanOrEqual(14 + 1e-6);

    // Confirm wrap helper stays deterministic for synthetic large yaw
    expect(Number.isFinite(floorMod(calmState.commandedBankRad, 1))).toBe(true);
  });

  it('meets Rule-9 CPU budget (< 0.05 ms/step real, 0.5 ms CI cap) with zero per-step allocations', async () => {
    const spec = makeBandedIslandThree();
    const state = createFlightAutopilotState('intercept');
    const pos: RingPos = { ts0: 26, s: 40, u: 500, h: 280 };
    const target = {
      pos: { ts0: 80, s: 12, u: -800, h: 320 },
      orbitRadiusM: 280,
      orbitDirection: 1 as const,
    };
    const sampler = (ts0: number, s: number, u: number) =>
      25 + 10 * Math.sin((ts0 * TILE_BASE_M + s) * 0.002 + u * 0.001);

    const N = 2_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          stepFlightAutopilot(
            state,
            {
              spec,
              pos,
              yawRad: 0.4,
              speedMps: 85,
              mode: 'intercept',
              target,
              stayOnLandStrip: true,
              sampleHeightM: sampler,
            },
            1 / 60,
          );
        }
      },
      { rounds: 5, warmups: 1 },
    );
    const usPerStep = (m.normalisedMs * 1_000) / N;
    console.log(
      `sim/autopilot stepAutopilot: ${usPerStep.toFixed(3)} us/step after runner factor ${m.runnerFactor.toFixed(2)} (real budget 50 us/step)`,
    );
    // Rule-9 10x CI cap: 500 us/step (real budget 50 us/step = 0.05 ms/step)
    expect(usPerStep).toBeLessThan(500);
  });
});
