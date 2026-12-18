// WASM slot packing & unpacking for `autopilot-kernel.wasm` (#736, #2219).
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  type AutopilotCorridorSample,
  resolveAutopilotBandPairs,
  resolveCruisePreset,
  sampleAutopilotCorridorInto,
  wrapAutopilotAbsS,
  wrapPosIntoScratch,
} from './geometry.ts';
import { clamp } from './math.ts';
import {
  CRUISE_AGL_PRESETS_M,
  CRUISE_SPEED_PRESETS_MPS,
  type FlightAutopilotInput,
  type FlightAutopilotMode,
  type FlightAutopilotState,
  type FlightAutopilotWaypoint,
} from './types.ts';

const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wp0Scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wp1Scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const corridorScratch: AutopilotCorridorSample = {
  h0: 0,
  h30: 0,
  h90: 0,
  h220: 0,
  weightedSurfaceH: 0,
};

const MODE_LIST: readonly FlightAutopilotMode[] = ['cruise', 'intercept', 'orbit', 'circuit'];

function modeToCode(mode: FlightAutopilotMode): number {
  if (mode === 'intercept') return 1;
  if (mode === 'orbit') return 2;
  if (mode === 'circuit') return 3;
  return 0;
}

export function packAutopilotSlot(
  f64: Float64Array,
  base: number,
  state: FlightAutopilotState,
  input: FlightAutopilotInput,
  dtS: number,
): void {
  const safeDt = Number.isFinite(dtS) ? clamp(dtS, 1e-4, 0.5) : 1 / 60;
  const spec = input.spec;
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 262_144;
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 100 ? spec.radiusM : 3_200;
  const W = Number.isFinite(spec.widthM) && spec.widthM > 100 ? spec.widthM : 32_000;
  const halfW = W * 0.5;
  const isCylinder = spec.ends === 'caps';
  const bandPairs = resolveAutopilotBandPairs(spec);
  const reduced = Boolean(input.reducedMotion);

  const yaw = Number.isFinite(input.yawRad) ? input.yawRad : 0;
  const speed = Number.isFinite(input.speedMps) ? Math.max(1, input.speedMps) : 40;
  const preset = resolveCruisePreset(input.altitudePreset);
  const targetAgl =
    typeof input.targetAglM === 'number' && Number.isFinite(input.targetAglM)
      ? Math.max(10, input.targetAglM)
      : CRUISE_AGL_PRESETS_M[preset];
  const targetSpeed =
    typeof input.targetSpeedMps === 'number' && Number.isFinite(input.targetSpeedMps)
      ? Math.max(8, input.targetSpeedMps)
      : CRUISE_SPEED_PRESETS_MPS[preset];
  const desiredHeading =
    typeof input.desiredHeadingRad === 'number' && Number.isFinite(input.desiredHeadingRad)
      ? input.desiredHeadingRad
      : yaw;

  const normPos = wrapPosIntoScratch(input.pos, C, posScratch);
  const posU = Number.isFinite(input.pos.u) ? input.pos.u : 0;
  const posH = Number.isFinite(input.pos.h) ? input.pos.h : targetAgl;
  const sampler = input.sampleHeightM ?? null;

  const corridor = sampleAutopilotCorridorInto(
    sampler,
    sampler !== null ? wrapAutopilotAbsS(normPos, C) : 0,
    posU,
    Math.cos(yaw),
    Math.sin(yaw),
    C,
    halfW,
    corridorScratch,
  );
  const h0 = corridor.h0;
  const h30 = corridor.h30;
  const h90 = corridor.h90;
  const h220 = corridor.h220;
  const weightedSurfaceH = corridor.weightedSurfaceH;

  let flagsIn = 0;
  if (isCylinder) flagsIn |= 1;
  if (reduced) flagsIn |= 2;
  if (input.stayOnLandStrip) flagsIn |= 4;
  if (sampler !== null) flagsIn |= 8;
  if (input.contourFollow === true) flagsIn |= 16;
  if (input.contourFollow === false) flagsIn |= 32;
  const loopCircuit = input.loop !== false;
  if (loopCircuit) flagsIn |= 64;

  const reqMode = modeToCode(input.mode);
  const waypoints = input.waypoints ?? null;
  const target = input.target ?? null;

  let wpCount = 0;
  let wp0Ts0 = 0;
  let wp0S = 0;
  let wp0U = 0;
  let wp0H = 0;
  let wp0ArrivalR = 0;
  let wp0OrbitR = 320;
  let wp0TargetAgl = 0;
  let wp0TargetSpeed = 0;
  let wp1Ts0 = 0;
  let wp1S = 0;
  let wp1U = 0;
  let wp1H = 0;
  let wp1TargetAgl = 0;
  let wp1TargetSpeed = 0;

  if (reqMode === 3 && waypoints && waypoints.length > 0) {
    wpCount = waypoints.length;
    const idx = state.waypointIndex < 0 || state.waypointIndex >= wpCount ? 0 : state.waypointIndex;
    const wp0 = waypoints[idx] as FlightAutopilotWaypoint | undefined;
    if (wp0?.pos) {
      flagsIn |= 256;
      const normWp0 = wrapPosIntoScratch(wp0.pos, C, wp0Scratch);
      wp0Ts0 = normWp0.ts0;
      wp0S = normWp0.s;
      wp0U = Number.isFinite(wp0.pos.u) ? wp0.pos.u : 0;
      if (Number.isFinite(wp0.pos.h) && wp0.pos.h > 0) {
        wp0H = wp0.pos.h;
        flagsIn |= 1024;
      }
      wp0ArrivalR =
        typeof wp0.arrivalRadiusM === 'number' && Number.isFinite(wp0.arrivalRadiusM)
          ? Math.max(25, wp0.arrivalRadiusM)
          : clamp(speed * 2.2, 90, 260);
      if (typeof wp0.targetAglM === 'number' && Number.isFinite(wp0.targetAglM)) {
        wp0TargetAgl = wp0.targetAglM;
        flagsIn |= 8192;
      }
      if (typeof wp0.targetSpeedMps === 'number' && Number.isFinite(wp0.targetSpeedMps)) {
        wp0TargetSpeed = wp0.targetSpeedMps;
        flagsIn |= 16384;
      }
      const nextIdx = idx + 1 < wpCount ? idx + 1 : loopCircuit ? 0 : -1;
      if (nextIdx >= 0) {
        const wp1 = waypoints[nextIdx] as FlightAutopilotWaypoint | undefined;
        if (wp1?.pos) {
          flagsIn |= 131072;
          const normWp1 = wrapPosIntoScratch(wp1.pos, C, wp1Scratch);
          wp1Ts0 = normWp1.ts0;
          wp1S = normWp1.s;
          wp1U = Number.isFinite(wp1.pos.u) ? wp1.pos.u : 0;
          if (Number.isFinite(wp1.pos.h) && wp1.pos.h > 0) {
            wp1H = wp1.pos.h;
            flagsIn |= 2048;
          }
          if (typeof wp1.targetAglM === 'number' && Number.isFinite(wp1.targetAglM)) {
            wp1TargetAgl = wp1.targetAglM;
            flagsIn |= 32768;
          }
          if (typeof wp1.targetSpeedMps === 'number' && Number.isFinite(wp1.targetSpeedMps)) {
            wp1TargetSpeed = wp1.targetSpeedMps;
            flagsIn |= 65536;
          }
        }
      }
    }
  } else if (target?.pos && reqMode !== 0 && reqMode !== 3) {
    flagsIn |= 128;
    if (target.orbitDirection === -1) flagsIn |= 512;
    const normTarget = wrapPosIntoScratch(target.pos, C, wp0Scratch);
    wp0Ts0 = normTarget.ts0;
    wp0S = normTarget.s;
    wp0U = Number.isFinite(target.pos.u) ? target.pos.u : 0;
    if (Number.isFinite(target.pos.h)) {
      wp0H = target.pos.h;
      flagsIn |= 4096;
    }
    const rawOrbitR =
      typeof target.orbitRadiusM === 'number' && Number.isFinite(target.orbitRadiusM)
        ? Math.max(60, target.orbitRadiusM)
        : 320;
    const cylOrbitR = isCylinder
      ? Math.min(rawOrbitR, Math.min(C * 0.12, halfW * 0.35))
      : rawOrbitR;
    wp0OrbitR = rawOrbitR;
    wp0ArrivalR =
      typeof target.arrivalRadiusM === 'number' && Number.isFinite(target.arrivalRadiusM)
        ? Math.max(40, target.arrivalRadiusM)
        : Math.max(120, cylOrbitR * 1.15);
  }

  let stateFlags = 0;
  if (state.contourFollowActive) stateFlags |= 1;
  if (state.circuitCompleted) stateFlags |= 2;
  if (state.cylinderCapGuardActive) stateFlags |= 4;
  if (state.cylinderCeilingGuardActive) stateFlags |= 8;
  if (state.landStripGuardActive) stateFlags |= 16;
  if (state.cliffAvoidanceActive) stateFlags |= 32;
  if (state.arrivedAtWaypoint) stateFlags |= 64;

  f64[base + 0] = safeDt;
  f64[base + 1] = C;
  f64[base + 2] = R;
  f64[base + 3] = W;
  f64[base + 4] = normPos.ts0;
  f64[base + 5] = normPos.s;
  f64[base + 6] = posU;
  f64[base + 7] = posH;
  f64[base + 8] = yaw;
  f64[base + 9] = speed;
  f64[base + 10] = targetAgl;
  f64[base + 11] = targetSpeed;
  f64[base + 12] = desiredHeading;
  f64[base + 13] = h0;
  f64[base + 14] = h30;
  f64[base + 15] = h90;
  f64[base + 16] = h220;
  f64[base + 17] = flagsIn;
  f64[base + 18] = bandPairs;
  f64[base + 19] = reqMode;
  f64[base + 20] = wpCount;
  f64[base + 21] = wp0Ts0;
  f64[base + 22] = wp0S;
  f64[base + 23] = wp0U;
  f64[base + 24] = wp0H;
  f64[base + 25] = wp0ArrivalR;
  f64[base + 26] = wp0OrbitR;
  f64[base + 27] = wp0TargetAgl;
  f64[base + 28] = wp0TargetSpeed;
  f64[base + 29] = wp1Ts0;
  f64[base + 30] = wp1S;
  f64[base + 31] = wp1U;
  f64[base + 32] = wp1H;
  f64[base + 33] = wp1TargetAgl;
  f64[base + 34] = wp1TargetSpeed;
  f64[base + 35] = modeToCode(state.activeMode);
  f64[base + 36] = state.commandedYawRateRadS;
  f64[base + 37] = state.commandedBankRad;
  f64[base + 38] = state.commandedPitchRad;
  f64[base + 39] = state.commandedClimbMps;
  f64[base + 40] = state.commandedThrottle01;
  f64[base + 41] = state.targetAltitudeM;
  f64[base + 42] = state.contourTargetAltM;
  f64[base + 43] = state.lookaheadMaxGroundM;
  f64[base + 44] = state.distanceToTargetM;
  f64[base + 45] = state.waypointIndex;
  f64[base + 46] = state.completedLaps;
  f64[base + 47] = stateFlags;
  f64[base + 48] = state.steps;
  f64[base + 49] = weightedSurfaceH;
}

export function unpackAutopilotSlot(
  f64: Float64Array,
  base: number,
  state: FlightAutopilotState,
): void {
  const modeIdx = (f64[base + 35] ?? 0) | 0;
  state.activeMode = MODE_LIST[modeIdx] ?? 'cruise';
  state.commandedYawRateRadS = f64[base + 36] ?? 0;
  state.commandedBankRad = f64[base + 37] ?? 0;
  state.commandedPitchRad = f64[base + 38] ?? 0;
  state.commandedClimbMps = f64[base + 39] ?? 0;
  state.commandedThrottle01 = f64[base + 40] ?? 0.5;
  state.targetAltitudeM = f64[base + 41] ?? 0;
  state.contourTargetAltM = f64[base + 42] ?? 0;
  state.lookaheadMaxGroundM = f64[base + 43] ?? 0;
  state.distanceToTargetM = f64[base + 44] ?? 0;
  state.waypointIndex = (f64[base + 45] ?? 0) | 0;
  state.completedLaps = f64[base + 46] ?? 0;
  const stateFlags = (f64[base + 47] ?? 0) | 0;
  state.contourFollowActive = (stateFlags & 1) !== 0;
  state.circuitCompleted = (stateFlags & 2) !== 0;
  state.cylinderCapGuardActive = (stateFlags & 4) !== 0;
  state.cylinderCeilingGuardActive = (stateFlags & 8) !== 0;
  state.landStripGuardActive = (stateFlags & 16) !== 0;
  state.cliffAvoidanceActive = (stateFlags & 32) !== 0;
  state.arrivedAtWaypoint = (stateFlags & 64) !== 0;
  state.steps = f64[base + 48] ?? 0;
}
