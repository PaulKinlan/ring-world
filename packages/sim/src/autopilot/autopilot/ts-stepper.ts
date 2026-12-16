// Pure-TS deterministic fallback for `stepFlightAutopilot` (0-ULP bit-identical to `autopilot-kernel.wat`, #331, #2219).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  resolveAutopilotBandPairs,
  resolveCruisePreset,
  sampleHeightAtAbs,
  wrapAutopilotAbsS,
  wrapPosIntoScratch,
} from './geometry.ts';
import {
  clamp,
  detAtan2,
  detHypot2,
  G0_MPS2,
  HALF_PI,
  smoothstep,
  wrapAngleDelta,
} from './math.ts';
import {
  CRUISE_AGL_PRESETS_M,
  CRUISE_SPEED_PRESETS_MPS,
  CYLINDER_CAP_CORRIDOR_LIMIT_FRAC,
  CYLINDER_CAP_TURN_START_FRAC,
  CYLINDER_MAX_ALTITUDE_FRAC,
  type FlightAutopilotInput,
  type FlightAutopilotState,
  type FlightAutopilotWaypoint,
} from './types.ts';

const posScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wp0Scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wp1Scratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/**
 * Pure-TS deterministic fallback for `stepFlightAutopilot` (0-ULP bit-identical to `autopilot-kernel.wat`).
 */
export function stepFlightAutopilotTs(
  state: FlightAutopilotState,
  input: FlightAutopilotInput,
  dtS: number,
): FlightAutopilotState {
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
  let targetAgl =
    typeof input.targetAglM === 'number' && Number.isFinite(input.targetAglM)
      ? Math.max(10, input.targetAglM)
      : CRUISE_AGL_PRESETS_M[preset];
  let targetSpeed =
    typeof input.targetSpeedMps === 'number' && Number.isFinite(input.targetSpeedMps)
      ? Math.max(8, input.targetSpeedMps)
      : CRUISE_SPEED_PRESETS_MPS[preset];

  const normPos = wrapPosIntoScratch(input.pos, C, posScratch);
  const posAbsS = wrapAutopilotAbsS(normPos, C);
  const posU = Number.isFinite(input.pos.u) ? input.pos.u : 0;
  const posH = Number.isFinite(input.pos.h) ? input.pos.h : targetAgl;

  // 1. Sync active mode (preserve automatic 'intercept' -> 'orbit' transition once arrived).
  if (input.mode === 'cruise') {
    state.activeMode = 'cruise';
    state.arrivedAtWaypoint = false;
    state.circuitCompleted = false;
  } else if (input.mode === 'orbit') {
    state.activeMode = 'orbit';
  } else if (input.mode === 'circuit') {
    state.activeMode = 'circuit';
  } else if (state.activeMode !== 'orbit' || !state.arrivedAtWaypoint) {
    state.activeMode = 'intercept';
  }

  // 2. Terrain-following 3-probe forward lookahead along current heading (`30 / 90 / 220 m`).
  const fwdS = Math.cos(yaw);
  const fwdU = Math.sin(yaw);
  const sampler = input.sampleHeightM ?? null;
  const h0 = sampleHeightAtAbs(sampler, posAbsS, posU, C, halfW);
  const h30 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 30, posU + fwdU * 30, C, halfW);
  const h90 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 90, posU + fwdU * 90, C, halfW);
  const h220 = sampleHeightAtAbs(sampler, posAbsS + fwdS * 220, posU + fwdU * 220, C, halfW);

  const lookaheadMax = Math.max(h0, Math.max(h30, Math.max(h90, h220)));
  state.lookaheadMaxGroundM = lookaheadMax;

  // Ocean-surface floor guard (`max(groundH, 0) + targetAglM`) ensures deep ocean trenches never
  // pull a terrain-following craft below sea level + target AGL.
  const surfaceH0 = Math.max(0, h0);
  const surfaceAheadMax = Math.max(0, lookaheadMax);

  // 3. Determine nominal desired heading & altitude from active mode.
  let desiredYaw =
    typeof input.desiredHeadingRad === 'number' && Number.isFinite(input.desiredHeadingRad)
      ? input.desiredHeadingRad
      : yaw;
  let desiredAlt = Math.max(
    surfaceH0 + targetAgl,
    surfaceAheadMax + Math.max(25, targetAgl * 0.68),
  );
  state.distanceToTargetM = 0;

  const waypoints = input.waypoints ?? null;
  if (state.activeMode === 'circuit' && waypoints && waypoints.length > 0) {
    const count = waypoints.length;
    if (state.waypointIndex < 0 || state.waypointIndex >= count) {
      state.waypointIndex = 0;
    }
    const loopCircuit = input.loop !== false;
    let wp = waypoints[state.waypointIndex] as FlightAutopilotWaypoint | undefined;
    if (wp?.pos) {
      let normWp = wrapPosIntoScratch(wp.pos, C, wp0Scratch);
      let ds = deltaPosS(normPos, normWp, C);
      let du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
      let dist = detHypot2(ds, du);
      const arrivalR =
        typeof wp.arrivalRadiusM === 'number' && Number.isFinite(wp.arrivalRadiusM)
          ? Math.max(25, wp.arrivalRadiusM)
          : clamp(speed * 2.2, 90, 260);

      if (!state.circuitCompleted && dist <= arrivalR) {
        if (state.waypointIndex + 1 < count) {
          state.waypointIndex += 1;
          wp = waypoints[state.waypointIndex] as FlightAutopilotWaypoint | undefined;
          if (wp?.pos) {
            normWp = wrapPosIntoScratch(wp.pos, C, wp1Scratch);
            ds = deltaPosS(normPos, normWp, C);
            du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
            dist = detHypot2(ds, du);
          }
        } else if (loopCircuit) {
          state.waypointIndex = 0;
          state.completedLaps += 1;
          wp = waypoints[0] as FlightAutopilotWaypoint | undefined;
          if (wp?.pos) {
            normWp = wrapPosIntoScratch(wp.pos, C, wp1Scratch);
            ds = deltaPosS(normPos, normWp, C);
            du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - posU;
            dist = detHypot2(ds, du);
          }
        } else {
          state.circuitCompleted = true;
          state.arrivedAtWaypoint = true;
        }
      }

      if (wp?.pos) {
        state.distanceToTargetM = dist;
        if (typeof wp.targetAglM === 'number' && Number.isFinite(wp.targetAglM)) {
          targetAgl = Math.max(10, wp.targetAglM);
        }
        if (typeof wp.targetSpeedMps === 'number' && Number.isFinite(wp.targetSpeedMps)) {
          targetSpeed = Math.max(8, wp.targetSpeedMps);
        }

        const wpFloorAlt = Math.max(
          surfaceH0 + targetAgl,
          surfaceAheadMax + Math.max(25, targetAgl * 0.68),
        );
        const wpExplicitH = Number.isFinite(wp.pos.h) && wp.pos.h > 0 ? wp.pos.h : wpFloorAlt;
        desiredAlt =
          input.contourFollow === false
            ? Math.max(wpExplicitH, surfaceAheadMax + 25)
            : Math.max(wpFloorAlt, wpExplicitH);

        if (state.circuitCompleted) {
          // Smooth orbit loiter around final waypoint when loop === false.
          const orbitR = isCylinder
            ? Math.min(clamp(arrivalR * 1.1, 140, 320), Math.min(C * 0.12, halfW * 0.35))
            : clamp(arrivalR * 1.1, 140, 320);
          const radialAngle = dist > 1e-3 ? detAtan2(-du, -ds) : 0;
          const tangentYaw = radialAngle + HALF_PI;
          const radialError = dist - orbitR;
          const convergeAngle = detAtan2(radialError, Math.max(40, orbitR * 0.65));
          desiredYaw = tangentYaw + convergeAngle;
        } else if (dist > 1) {
          desiredYaw = detAtan2(du, ds);
        }
      }
    }
  }

  const target = input.target ?? null;
  if (target?.pos && (state.activeMode === 'intercept' || state.activeMode === 'orbit')) {
    const normTarget = wrapPosIntoScratch(target.pos, C, wp0Scratch);
    const ds = deltaPosS(normPos, normTarget, C);
    const du = (Number.isFinite(target.pos.u) ? target.pos.u : 0) - posU;
    const dist = detHypot2(ds, du);
    state.distanceToTargetM = dist;

    const rawOrbitR =
      typeof target.orbitRadiusM === 'number' && Number.isFinite(target.orbitRadiusM)
        ? Math.max(60, target.orbitRadiusM)
        : 320;
    const orbitR = isCylinder ? Math.min(rawOrbitR, Math.min(C * 0.12, halfW * 0.35)) : rawOrbitR;
    const arrivalR =
      typeof target.arrivalRadiusM === 'number' && Number.isFinite(target.arrivalRadiusM)
        ? Math.max(40, target.arrivalRadiusM)
        : Math.max(120, orbitR * 1.15);

    if (state.activeMode === 'intercept' && dist <= arrivalR) {
      state.activeMode = 'orbit';
      state.arrivedAtWaypoint = true;
    }

    const targetH = Number.isFinite(target.pos.h) ? target.pos.h : surfaceH0 + targetAgl;
    desiredAlt = Math.max(targetH, surfaceAheadMax + Math.max(25, targetAgl * 0.5));

    if (state.activeMode === 'intercept') {
      if (dist > 1) {
        desiredYaw = detAtan2(du, ds);
      }
    } else {
      // Vector-field circular orbit loiter around target center.
      const dir = target.orbitDirection === -1 ? -1 : 1;
      // Vector from target center to craft: (-ds, -du).
      const radialAngle = dist > 1e-3 ? detAtan2(-du, -ds) : 0;
      const tangentYaw = radialAngle + dir * HALF_PI;
      // Positive radialError (outside circle) turns inward (-dir); negative turns outward (+dir).
      const radialError = dist - orbitR;
      const convergeAngle = detAtan2(radialError, Math.max(40, orbitR * 0.65));
      desiredYaw = tangentYaw + dir * convergeAngle;
    }
  }

  // 3b. Smooth Terrain-Contour Following: climbs immediately over rising ridges/mesas/tepuis
  // while smoothly gliding down into descending valleys/fjords without vertical oscillation.
  const contourFollowEnabled =
    sampler !== null &&
    (input.contourFollow === true ||
      (input.contourFollow !== false &&
        (state.activeMode === 'cruise' || state.activeMode === 'circuit')));
  state.contourFollowActive = contourFollowEnabled;
  if (contourFollowEnabled) {
    if (state.steps === 0) {
      state.contourTargetAltM = desiredAlt;
    } else if (desiredAlt >= state.contourTargetAltM) {
      // Rising terrain: raise target altitude immediately so cliff/mesa clearance never lags.
      state.contourTargetAltM = desiredAlt;
    } else {
      // Descending terrain: smooth exponential contour follow down to valley / sea-level floor.
      const contourAlpha = clamp(safeDt * (reduced ? 1.2 : 2.2), 0, 1);
      state.contourTargetAltM += (desiredAlt - state.contourTargetAltM) * contourAlpha;
    }
    desiredAlt = state.contourTargetAltM;
  } else {
    state.contourTargetAltM = desiredAlt;
  }

  // 4. O'Neill Cylinder Corridor Safety Guards (`ends === 'caps'`).
  state.cylinderCeilingGuardActive = false;
  state.cylinderCapGuardActive = false;
  state.landStripGuardActive = false;

  if (isCylinder) {
    const ceilingM = R * CYLINDER_MAX_ALTITUDE_FRAC;
    if (desiredAlt > ceilingM) {
      desiredAlt = ceilingM;
      state.contourTargetAltM = Math.min(state.contourTargetAltM, ceilingM);
      state.cylinderCeilingGuardActive = true;
    }

    // Softly bank away from hemispherical end caps before reaching ±0.42 * W.
    const absU = Math.abs(posU);
    const turnStartU = W * CYLINDER_CAP_TURN_START_FRAC;
    const limitU = W * CYLINDER_CAP_CORRIDOR_LIMIT_FRAC;
    if (absU > turnStartU) {
      const capUrgency = smoothstep(turnStartU, limitU, absU);
      const inwardYaw = posU > 0 ? -HALF_PI : HALF_PI;
      const dYawCap = wrapAngleDelta(inwardYaw - desiredYaw);
      desiredYaw += dYawCap * capUrgency;
      state.cylinderCapGuardActive = true;
    }

    // Optional Option B land-strip corridor guard (`bands >= 2`): steer gently back toward the
    // nearest land-strip center (phase 0.25) whenever approaching or entering a window strip.
    if (input.stayOnLandStrip && bandPairs > 0) {
      const f = posAbsS / C;
      const p = floorMod(f * bandPairs, 1);
      // Safe interior land band is p in [0.10, 0.40]. Window band is [0.50, 1.00).
      if (p < 0.1 || p > 0.4) {
        const steerSign = p >= 0.75 || p < 0.1 ? 1 : -1;
        // Blend strongly toward spinward (+0) or anti-spinward (pi) to re-enter the land strip.
        const returnYaw = steerSign > 0 ? 0 : Math.PI;
        const urgency = p >= 0.48 && p <= 0.98 ? 1 : 0.72;
        desiredYaw += wrapAngleDelta(returnYaw - desiredYaw) * urgency;
        state.landStripGuardActive = true;
      }
    }
  }

  state.targetAltitudeM = desiredAlt;

  // 5. Rate-limited heading, bank, climb, pitch, and throttle commands.
  const maxBankRad = reduced ? 0.28 : 0.56;
  const maxYawRate = reduced ? 0.45 : 0.95;
  const maxClimbMps = reduced ? 14 : 32;
  const maxPitchRad = reduced ? 0.22 : 0.42;

  const headingErr = wrapAngleDelta(desiredYaw - yaw);
  const rawYawRate = clamp(headingErr * 1.4, -maxYawRate, maxYawRate);
  // Smooth yaw-rate slewing for graceful banking turns.
  const slewAlpha = clamp(safeDt * (reduced ? 3.5 : 6.0), 0, 1);
  state.commandedYawRateRadS += (rawYawRate - state.commandedYawRateRadS) * slewAlpha;

  // Coordinated turn bank angle: atan2(v * omega_yaw, g0), clamped to comfort bank.
  const targetBank = clamp(
    detAtan2(speed * state.commandedYawRateRadS, G0_MPS2),
    -maxBankRad,
    maxBankRad,
  );
  state.commandedBankRad += (targetBank - state.commandedBankRad) * slewAlpha;

  // Altitude & cliff-avoidance climb control.
  const altErr = desiredAlt - posH;
  const aheadMax = Math.max(h30, Math.max(h90, h220));
  state.cliffAvoidanceActive =
    aheadMax > h0 + 10 && aheadMax > posH - Math.max(20, Math.min(80, targetAgl));
  const effectiveMaxClimb = state.cliffAvoidanceActive
    ? Math.max(maxClimbMps, Math.min(speed * 1.6, reduced ? 28 : 85))
    : maxClimbMps;
  const climbGain = state.cliffAvoidanceActive ? 1.25 : 0.38;
  const slopeFeedforward = state.cliffAvoidanceActive
    ? Math.max(0, ((aheadMax - h0) * speed) / 140)
    : 0;
  const targetClimb = clamp(
    altErr * climbGain + slopeFeedforward,
    -maxClimbMps * 0.7,
    effectiveMaxClimb,
  );
  const climbAlpha = state.cliffAvoidanceActive ? clamp(safeDt * 14, 0, 1) : slewAlpha;
  state.commandedClimbMps += (targetClimb - state.commandedClimbMps) * climbAlpha;

  const targetPitch = clamp(detAtan2(state.commandedClimbMps, speed), -maxPitchRad, maxPitchRad);
  state.commandedPitchRad += (targetPitch - state.commandedPitchRad) * slewAlpha;

  // Proportional throttle around nominal cruise speed + climb power compensation.
  const speedErr = targetSpeed - speed;
  const climbFeedforward = Math.max(0, state.commandedClimbMps) * 0.012;
  state.commandedThrottle01 = clamp(0.55 + speedErr * 0.015 + climbFeedforward, 0.1, 1.0);

  state.steps += 1;
  return state;
}
