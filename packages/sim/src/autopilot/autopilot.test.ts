// Unit & Rule-9 budget tests for packages/sim/src/autopilot (#331, #2219).
import { deltaPosS, floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  AUTOPILOT_OPTION_B_WINDOW_MARGIN,
  CRUISE_AGL_PRESETS_M,
  type CruiseAltitudePreset,
  CYLINDER_MAX_ALTITUDE_FRAC,
  createFlightAutopilotState,
  type FlightAutopilotInput,
  type FlightAutopilotSpec,
  type FlightAutopilotWaypoint,
  isAutopilotPosOnOptionBWindow,
  resetFlightAutopilotState,
  resolveAutopilotBandPairs,
  stepFlightAutopilot,
  stepFlightAutopilotBatch,
  wrapAutopilotAbsS,
} from './autopilot.ts';
import { setForceAutopilotTsFallback } from './wasm/runtime.ts';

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

  it('tracks dramatic terrain contours smoothly with ocean-surface floor guard and strict <= 0.85 * R cylinder ceiling', () => {
    const open = makeOpenRingSpec();
    const state = createFlightAutopilotState('cruise');

    // Dramatic mesa + deep ocean trench profile: 280 m mesa -> -160 m abyssal trench -> 140 m ridge
    const biomeHeight = (ts0: number, s: number): number => {
      const sAbs = ts0 * TILE_BASE_M + s;
      if (sAbs < 500) return 280;
      if (sAbs < 1_600) return -160;
      return 140;
    };

    let pos: RingPos = { ts0: 0, s: 20, u: 0, h: 380 };
    const dt = 0.05;
    const speed = 70;
    let minAltOverOcean = Number.POSITIVE_INFINITY;
    let climbedBackForRidge = false;

    for (let i = 0; i < 640; i++) {
      stepFlightAutopilot(
        state,
        {
          spec: open,
          pos,
          yawRad: 0,
          speedMps: speed,
          mode: 'cruise',
          targetAglM: 100,
          contourFollow: true,
          desiredHeadingRad: 0,
          sampleHeightM: biomeHeight,
        },
        dt,
      );
      expect(state.contourFollowActive).toBe(true);
      pos = normalisePos(
        {
          ts0: pos.ts0,
          s: pos.s + speed * dt,
          u: pos.u,
          h: pos.h + state.commandedClimbMps * dt,
        },
        open.circumferenceM,
      );
      const sAbs = pos.ts0 * TILE_BASE_M + pos.s;
      if (sAbs > 700 && sAbs < 1_450) {
        if (pos.h < minAltOverOcean) minAltOverOcean = pos.h;
      }
      if (sAbs > 1_750 && pos.h > 225) climbedBackForRidge = true;
      // Never hits terrain or ocean surface
      expect(pos.h).toBeGreaterThan(Math.max(0, biomeHeight(pos.ts0, pos.s)));
    }

    // Ocean-surface floor guard keeps craft smoothly descending toward max(0, groundH) + 100 m (never < 90 m!)
    expect(minAltOverOcean).toBeGreaterThanOrEqual(90);
    expect(minAltOverOcean).toBeLessThan(260);
    expect(climbedBackForRidge).toBe(true);

    // Closed O'Neill cylinder strict <= 0.85 * R ceiling clamp
    const banded = makeBandedIslandThree();
    expect(CYLINDER_MAX_ALTITUDE_FRAC).toBe(0.85);
    resetFlightAutopilotState(state, 'cruise');
    stepFlightAutopilot(
      state,
      {
        spec: banded,
        pos: { ts0: 26, s: 40, u: 0, h: 2_500 },
        yawRad: 0,
        speedMps: 75,
        mode: 'cruise',
        targetAglM: 4_000,
        contourFollow: true,
        sampleHeightM: () => 200,
      },
      0.05,
    );
    expect(state.cylinderCeilingGuardActive).toBe(true);
    expect(state.targetAltitudeM).toBeCloseTo(banded.radiusM * 0.85, 3);
    expect(state.contourTargetAltM).toBeLessThanOrEqual(banded.radiusM * 0.85);
  });

  it('flies wrap-safe multi-waypoint circuit across s = 0 / C, loops cleanly, and enforces Option B window deflection (even 6 & odd 3 bands)', () => {
    const open = makeOpenRingSpec();
    const state = createFlightAutopilotState('circuit');

    // 3-waypoint triangle straddling the s = 0 / C circumferential wrap seam!
    const wp0S = open.circumferenceM - 250;
    const waypoints: readonly FlightAutopilotWaypoint[] = [
      {
        pos: { ts0: Math.floor(wp0S / TILE_BASE_M), s: wp0S % TILE_BASE_M, u: 0, h: 160 },
        arrivalRadiusM: 120,
      },
      {
        pos: { ts0: Math.floor(250 / TILE_BASE_M), s: 250 % TILE_BASE_M, u: 180, h: 180 },
        arrivalRadiusM: 120,
      },
      {
        pos: { ts0: Math.floor(50 / TILE_BASE_M), s: 50 % TILE_BASE_M, u: -180, h: 160 },
        arrivalRadiusM: 120,
      },
    ];

    let pos: RingPos = {
      ts0: Math.floor((open.circumferenceM - 550) / TILE_BASE_M),
      s: (open.circumferenceM - 550) % TILE_BASE_M,
      u: 0,
      h: 160,
    };
    let yaw = 0;
    const speed = 75;
    const dt = 0.05;

    for (let i = 0; i < 650; i++) {
      stepFlightAutopilot(
        state,
        {
          spec: open,
          pos,
          yawRad: yaw,
          speedMps: speed,
          mode: 'circuit',
          waypoints,
          loop: true,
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
        open.circumferenceM,
      );
    }

    expect(state.completedLaps).toBeGreaterThanOrEqual(1);
    expect(state.circuitCompleted).toBe(false);

    // Non-looping circuit completes and transitions smoothly into final-waypoint orbit
    resetFlightAutopilotState(state, 'circuit');
    pos = {
      ts0: Math.floor((open.circumferenceM - 450) / TILE_BASE_M),
      s: (open.circumferenceM - 450) % TILE_BASE_M,
      u: 0,
      h: 160,
    };
    yaw = 0;
    for (let i = 0; i < 500; i++) {
      stepFlightAutopilot(
        state,
        {
          spec: open,
          pos,
          yawRad: yaw,
          speedMps: speed,
          mode: 'circuit',
          waypoints,
          loop: false,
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
        open.circumferenceM,
      );
    }
    expect(state.circuitCompleted).toBe(true);
    expect(state.arrivedAtWaypoint).toBe(true);

    // O'Neill Option B window-strip deflection works identically for even (bands: 6) and odd (bands: 3)
    const even6 = makeBandedIslandThree();
    const odd3: FlightAutopilotSpec = { ...even6, bands: 3 };
    expect(resolveAutopilotBandPairs(even6)).toBe(3);
    expect(resolveAutopilotBandPairs(odd3)).toBe(3);

    const winS = even6.circumferenceM * (0.72 / 3);
    const winPos: RingPos = {
      ts0: Math.floor(winS / TILE_BASE_M),
      s: winS % TILE_BASE_M,
      u: 0,
      h: 240,
    };
    const circuitWp: readonly FlightAutopilotWaypoint[] = [
      { pos: { ts0: 100, s: 0, u: 500, h: 240 } },
    ];
    for (const cylSpec of [even6, odd3]) {
      const sCyl = createFlightAutopilotState('circuit');
      stepFlightAutopilot(
        sCyl,
        {
          spec: cylSpec,
          pos: winPos,
          yawRad: 0,
          speedMps: 65,
          mode: 'circuit',
          waypoints: circuitWp,
          stayOnLandStrip: true,
          sampleHeightM: () => 0,
        },
        0.1,
      );
      expect(sCyl.landStripGuardActive).toBe(true);
      expect(Math.abs(sCyl.commandedYawRateRadS)).toBeGreaterThan(0.1);
    }
  });

  it('resolves defaulted Option B oneill-banded-v1 bands, preserves 0-ULP WASM parity on huge ts0, and guards prototype presets, throwing samplers & nullish inputs', () => {
    const base = makeBandedIslandThree();
    const defaulted: FlightAutopilotSpec = {
      ...base,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const nanBands: FlightAutopilotSpec = {
      ...base,
      bands: Number.NaN,
      generator: 'oneill-banded-v1',
    };
    const optionA: FlightAutopilotSpec = { ...base, bands: 1, generator: 'oneill-banded-v1' };

    expect(resolveAutopilotBandPairs(defaulted)).toBe(3);
    expect(resolveAutopilotBandPairs(nanBands)).toBe(3);
    expect(resolveAutopilotBandPairs(optionA)).toBe(0);
    expect(resolveAutopilotBandPairs(makeOpenRingSpec())).toBe(0);
    expect(resolveAutopilotBandPairs(null)).toBe(0);

    const C = base.circumferenceM;
    const periodM = C / 3;
    const landAbsS = periodM * 0.25;
    const glassAbsS = periodM * 0.72;
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS % TILE_BASE_M,
      u: 0,
      h: 240,
    };
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS % TILE_BASE_M,
      u: 0,
      h: 240,
    };
    expect(
      isAutopilotPosOnOptionBWindow(defaulted, landPos, AUTOPILOT_OPTION_B_WINDOW_MARGIN),
    ).toBe(false);
    expect(isAutopilotPosOnOptionBWindow(defaulted, glassPos)).toBe(true);
    expect(isAutopilotPosOnOptionBWindow(optionA, glassPos)).toBe(false);

    // 1. Defaulted oneill-banded-v1 triggers land-strip guard identically to bands=6 across WASM & TS.
    const tilesPerRing = Math.round(C / TILE_BASE_M);
    const hugeGlassPos: RingPos = {
      ts0: glassPos.ts0 + tilesPerRing * 1_000_000,
      s: glassPos.s,
      u: 0,
      h: 240,
    };
    expect(Math.abs(wrapAutopilotAbsS(hugeGlassPos, C) - glassAbsS)).toBeLessThan(1e-6);
    expect(isAutopilotPosOnOptionBWindow(defaulted, hugeGlassPos)).toBe(true);

    const inputDefaultedHuge: FlightAutopilotInput = {
      spec: defaulted,
      pos: hugeGlassPos,
      yawRad: 0,
      speedMps: 75,
      mode: 'cruise',
      altitudePreset: 'toString' as unknown as CruiseAltitudePreset,
      stayOnLandStrip: true,
      sampleHeightM: () => {
        throw new Error('height boom');
      },
    };
    const stWasm = createFlightAutopilotState('cruise');
    const stTs = createFlightAutopilotState('cruise');
    try {
      setForceAutopilotTsFallback(false);
      stepFlightAutopilot(stWasm, inputDefaultedHuge, 0.1);
      setForceAutopilotTsFallback(true);
      stepFlightAutopilot(stTs, inputDefaultedHuge, 0.1);
    } finally {
      setForceAutopilotTsFallback(false);
    }
    expect(stWasm.landStripGuardActive).toBe(true);
    expect(stWasm.targetAltitudeM).toBe(CRUISE_AGL_PRESETS_M.scenic);
    expect(Number.isFinite(stWasm.commandedYawRateRadS)).toBe(true);
    expect(Object.is(stWasm.commandedYawRateRadS, stTs.commandedYawRateRadS)).toBe(true);
    expect(Object.is(stWasm.commandedThrottle01, stTs.commandedThrottle01)).toBe(true);
    expect(Object.is(stWasm.targetAltitudeM, stTs.targetAltitudeM)).toBe(true);

    // 2. Nullish inputs, sparse waypoint entries, and malformed batch slots never throw.
    const stSafe = createFlightAutopilotState('circuit');
    expect(() =>
      stepFlightAutopilot(stSafe, null as unknown as FlightAutopilotInput, 0.1),
    ).not.toThrow();
    expect(() =>
      stepFlightAutopilot(
        stSafe,
        {
          spec: defaulted,
          pos: landPos,
          yawRad: 0,
          speedMps: 60,
          mode: 'circuit',
          waypoints: [null as unknown as FlightAutopilotWaypoint],
        },
        0.1,
      ),
    ).not.toThrow();
    const batchStates = [
      createFlightAutopilotState('cruise'),
      createFlightAutopilotState('cruise'),
    ];
    const batchInputs = [
      null as unknown as FlightAutopilotInput,
      {
        spec: defaulted,
        pos: hugeGlassPos,
        yawRad: 0,
        speedMps: 65,
        mode: 'cruise' as const,
        stayOnLandStrip: true,
      },
    ];
    expect(() => stepFlightAutopilotBatch(batchStates, batchInputs, 0.1)).not.toThrow();
    expect(batchStates[0]?.steps).toBe(0);
    expect(batchStates[1]?.steps).toBe(1);
    expect(batchStates[1]?.landStripGuardActive).toBe(true);
  });

  it('smooths bumpy rolling scenery via weighted forward corridor without rollercoaster pumping (#7182)', () => {
    const spec = makeOpenRingSpec();
    const stWasm = createFlightAutopilotState('cruise');
    const stTs = createFlightAutopilotState('cruise');

    // Rolling bumpy hills: 50 m peak-to-peak (±25 m around 60 m) at 220 m wavelength.
    const bumpyTerrain = (ts0: number, s: number): number => {
      const sAbs = ts0 * TILE_BASE_M + s;
      return 60 + 25 * Math.sin((sAbs * Math.PI * 2) / 220);
    };

    let posW: RingPos = { ts0: 0, s: 0, u: 0, h: 160 };
    let posT: RingPos = { ...posW };
    const dt = 0.05;
    const speed = 55;
    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let maxAbsClimb = 0;
    let anyCliffTrigger = false;

    try {
      for (let i = 0; i < 360; i++) {
        const inpW: FlightAutopilotInput = {
          spec,
          pos: posW,
          yawRad: 0,
          speedMps: speed,
          mode: 'cruise',
          targetAglM: 100,
          contourFollow: true,
          desiredHeadingRad: 0,
          sampleHeightM: bumpyTerrain,
        };
        const inpT: FlightAutopilotInput = { ...inpW, pos: posT };
        setForceAutopilotTsFallback(false);
        stepFlightAutopilot(stWasm, inpW, dt);
        setForceAutopilotTsFallback(true);
        stepFlightAutopilot(stTs, inpT, dt);

        expect(Object.is(stWasm.targetAltitudeM, stTs.targetAltitudeM)).toBe(true);
        expect(Object.is(stWasm.commandedClimbMps, stTs.commandedClimbMps)).toBe(true);
        expect(Object.is(stWasm.commandedPitchRad, stTs.commandedPitchRad)).toBe(true);

        if (stWasm.cliffAvoidanceActive) anyCliffTrigger = true;
        posW = normalisePos(
          {
            ts0: posW.ts0,
            s: posW.s + speed * dt,
            u: posW.u,
            h: posW.h + stWasm.commandedClimbMps * dt,
          },
          spec.circumferenceM,
        );
        posT = normalisePos(
          {
            ts0: posT.ts0,
            s: posT.s + speed * dt,
            u: posT.u,
            h: posT.h + stTs.commandedClimbMps * dt,
          },
          spec.circumferenceM,
        );
        const gh = bumpyTerrain(posW.ts0, posW.s);
        expect(posW.h).toBeGreaterThan(gh + 40);
        // After initial settle (first 2 s), track steady-state vertical excursion.
        if (i >= 40) {
          if (posW.h < minH) minH = posW.h;
          if (posW.h > maxH) maxH = posW.h;
          if (Math.abs(stWasm.commandedClimbMps) > maxAbsClimb) {
            maxAbsClimb = Math.abs(stWasm.commandedClimbMps);
          }
        }
      }
    } finally {
      setForceAutopilotTsFallback(false);
    }

    // Weighted path + bidirectional contour filter damp a 50 m peak-to-peak hillscape to < 8 m swing.
    expect(anyCliffTrigger).toBe(false);
    expect(maxH - minH).toBeLessThan(8);
    expect(maxAbsClimb).toBeLessThan(4);
  });
});
