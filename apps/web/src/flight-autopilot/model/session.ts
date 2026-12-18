// Deterministic Flight Autopilot session lifecycle, preset engagement, and step integrator (`#6978`).
import { floorMod, normalisePos, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  createFlightAutopilotState,
  type FlightAutopilotHeightSampler,
  type FlightAutopilotMode,
  resetFlightAutopilotState,
  stepFlightAutopilot,
} from '@arcward/sim';
import { resolveOneillBandPairs, supportsLandStripGuard } from './corridor.ts';
import {
  clamp,
  clampAutopilotAltitudeM,
  FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
  FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_MIN_CLEARANCE_M,
  getFlightAutopilotPreset,
  INV_TILE_BASE,
  resolveOrbitalClimbTargetAltM,
  safeSampleHeight,
  wrapAngleRad,
  wrapAutopilotAbsS,
} from './presets.ts';
import type {
  FlightAutopilotCircuitPlan,
  FlightAutopilotPose,
  FlightAutopilotPresetId,
  FlightAutopilotSession,
} from './types.ts';

/** Forward lookahead horizon (s) for terrain-clearance crest clamping during autopilot steps. */
const TERRAIN_LOOKAHEAD_S = 1.5;

/** Creates an idle flight autopilot session anchored at the given initial pose. */
export function createFlightAutopilotSession(
  initialPose?: FlightAutopilotPose,
  stayOnLandStrip = true,
): FlightAutopilotSession {
  const pos: RingPos = initialPose?.pos ? { ...initialPose.pos } : { ts0: 0, s: 0, u: 0, h: 40 };
  const yawRad = Number.isFinite(initialPose?.look[0]) ? (initialPose?.look[0] ?? 0) : 0;
  const pitchRad = clamp(
    Number.isFinite(initialPose?.look[1]) ? (initialPose?.look[1] ?? 0) : 0,
    -1.2,
    1.2,
  );
  return {
    preset: 'off',
    pos,
    yawRad,
    pitchRad,
    speedMps: 0,
    verticalSpeedMps: 0,
    desiredHeadingRad: yawRad,
    altitudePresetId: null,
    targetAglOverrideM: null,
    headingSnapId: null,
    orbitTarget: null,
    stayOnLandStrip,
    contourFollow: true,
    contourTargetAglM: FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M,
    contourAglExplicit: false,
    circuitLoop: true,
    circuitPlan: null,
    guidance: createFlightAutopilotState('cruise'),
    lastGroundH: 0,
    craftEnvelope: null,
  };
}

/**
 * Engages (or disengages) an autopilot preset using the supplied scenic circuit builder when
 * `'circuit'` is selected.
 */
export function engageAutopilotPresetWithCircuit(
  session: FlightAutopilotSession,
  preset: FlightAutopilotPresetId,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  currentPose: FlightAutopilotPose,
  sampleHeightM: FlightAutopilotHeightSampler | null | undefined,
  buildCircuit: (aglM?: number) => FlightAutopilotCircuitPlan,
): FlightAutopilotSession {
  session.pos = { ...currentPose.pos };
  session.yawRad = wrapAngleRad(Number.isFinite(currentPose.look[0]) ? currentPose.look[0] : 0);
  session.pitchRad = clamp(
    Number.isFinite(currentPose.look[1]) ? currentPose.look[1] : 0,
    -1.2,
    1.2,
  );
  session.desiredHeadingRad = session.yawRad;
  session.altitudePresetId = null;
  session.targetAglOverrideM = null;
  session.headingSnapId = null;
  session.preset = preset;
  session.verticalSpeedMps = 0;

  if (preset === 'off') {
    session.speedMps = 0;
    session.orbitTarget = null;
    session.circuitPlan = null;
    resetFlightAutopilotState(session.guidance, 'cruise');
    return session;
  }

  const meta = getFlightAutopilotPreset(preset);
  session.speedMps = Math.max(24, meta.targetSpeedMps * 0.72);

  if (preset === 'orbit') {
    const orbitRadiusM = clamp(Math.min(320, spec.widthM * 0.14), 120, 420);
    // Place the orbit center slightly to the port side so the craft smoothly enters CCW orbit
    // along its current heading instead of snapping across the center.
    const centerYaw = session.yawRad + Math.PI * 0.5;
    const rawS = floorMod(
      wrapAutopilotAbsS(currentPose.pos, spec.circumferenceM) + Math.cos(centerYaw) * orbitRadiusM,
      spec.circumferenceM,
    );
    const ts0 = Math.floor(rawS * INV_TILE_BASE);
    const s = rawS - ts0 * TILE_BASE_M;
    const halfW = spec.widthM * 0.5;
    const maxU = spec.ends === 'caps' ? halfW * 0.72 : halfW * 0.88;
    const u = clamp(currentPose.pos.u + Math.sin(centerYaw) * orbitRadiusM, -maxU, maxU);
    const orbitH = Math.max(currentPose.pos.h, meta.targetAglM);
    session.orbitTarget = {
      pos: { ts0, s, u, h: orbitH },
      orbitRadiusM,
      orbitDirection: 1,
    };
    session.circuitPlan = null;
    resetFlightAutopilotState(session.guidance, 'orbit');
  } else if (preset === 'circuit') {
    session.orbitTarget = null;
    session.circuitPlan = buildCircuit(
      session.contourAglExplicit ? session.contourTargetAglM : undefined,
    );
    resetFlightAutopilotState(session.guidance, 'circuit');
  } else {
    session.orbitTarget = null;
    session.circuitPlan = null;
    resetFlightAutopilotState(session.guidance, 'cruise');
  }

  void sampleHeightM;
  return session;
}

/**
 * Advances an engaged autopilot session by `dtS` seconds using `@arcward/sim`'s
 * `stepFlightAutopilot`, returning the updated `FlightAutopilotPose` (or `null` when `'off'`).
 */
export function stepAutopilotSession(
  session: FlightAutopilotSession,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  dtS: number,
  sampleHeightM: FlightAutopilotHeightSampler | null | undefined,
  reducedMotion = false,
): FlightAutopilotPose | null {
  if (session.preset === 'off') return null;

  const safeDt = clamp(Number.isFinite(dtS) ? dtS : 1 / 60, 0.001, 0.2);
  const meta = getFlightAutopilotPreset(session.preset);
  const targetSpeed = meta.targetSpeedMps * (reducedMotion ? 0.65 : 1);
  const isOrbitalClimb = session.preset === 'orbital-climb';
  const baseAgl =
    session.targetAglOverrideM !== null
      ? session.targetAglOverrideM
      : isOrbitalClimb
        ? resolveOrbitalClimbTargetAltM(spec)
        : session.contourFollow && session.contourAglExplicit
          ? session.contourTargetAglM
          : meta.targetAglM;
  const effectiveTargetAglM = clampAutopilotAltitudeM(baseAgl, spec);
  const mode: FlightAutopilotMode =
    session.preset === 'orbit' ? 'orbit' : session.preset === 'circuit' ? 'circuit' : 'cruise';
  const stripGuard = session.stayOnLandStrip && supportsLandStripGuard(spec);
  const effectivePairs = resolveOneillBandPairs(spec);
  const guidanceSpec =
    effectivePairs > 0 && !(typeof spec.bands === 'number' && Number.isFinite(spec.bands))
      ? { ...spec, bands: effectivePairs * 2 }
      : spec;

  const guardedSampler: FlightAutopilotHeightSampler | null = sampleHeightM
    ? (ts0, s, u) => safeSampleHeight(sampleHeightM, ts0, s, u)
    : null;
  const wrappedOriginS = wrapAutopilotAbsS(session.pos, spec.circumferenceM);
  const guidancePos: RingPos =
    Math.abs(session.pos.ts0) < 1e11
      ? session.pos
      : {
          ts0: Math.floor(wrappedOriginS * INV_TILE_BASE),
          s: wrappedOriginS - Math.floor(wrappedOriginS * INV_TILE_BASE) * TILE_BASE_M,
          u: Number.isFinite(session.pos.u) ? session.pos.u : 0,
          h: Number.isFinite(session.pos.h) ? session.pos.h : 0,
        };

  const guidance = stepFlightAutopilot(
    session.guidance,
    {
      spec: guidanceSpec,
      pos: guidancePos,
      yawRad: session.yawRad,
      speedMps: Math.max(12, session.speedMps),
      verticalSpeedMps: session.verticalSpeedMps,
      mode,
      altitudePreset:
        !isOrbitalClimb &&
        session.targetAglOverrideM === null &&
        !(session.contourFollow && session.contourAglExplicit)
          ? meta.altitudePreset
          : undefined,
      targetAglM: effectiveTargetAglM,
      targetSpeedMps: targetSpeed,
      desiredHeadingRad: session.desiredHeadingRad,
      target: session.orbitTarget,
      waypoints: mode === 'circuit' ? (session.circuitPlan?.waypoints ?? null) : null,
      loop: session.circuitLoop,
      contourFollow: isOrbitalClimb ? false : session.contourFollow,
      stayOnLandStrip: stripGuard,
      reducedMotion,
      sampleHeightM: guardedSampler,
    },
    safeDt,
  );

  // Smooth airspeed toward target cruise speed modulated by throttle command.
  const speedAlpha = clamp(safeDt * 2.2, 0, 1);
  const throttleScale = clamp(0.75 + guidance.commandedThrottle01 * 0.45, 0.7, 1.2);
  const desiredSpeed = targetSpeed * throttleScale;
  session.speedMps = clamp(
    session.speedMps + (desiredSpeed - session.speedMps) * speedAlpha,
    18,
    meta.targetSpeedMps * 1.25,
  );

  // Integrate heading yaw smoothly.
  session.yawRad = wrapAngleRad(session.yawRad + guidance.commandedYawRateRadS * safeDt);
  // Keep desiredHeadingRad anchored unless a corridor safety guard is turning us back inside;
  // when an end-cap or land-strip guard finishes banking us inward, keep cruising cleanly along
  // the new safe heading so we don't oscillate straight back into the cap/window.
  if (guidance.cylinderCapGuardActive || guidance.landStripGuardActive) {
    session.desiredHeadingRad = session.yawRad;
    session.headingSnapId = null;
  }

  // Integrate horizontal (s, u) wrap-safely around circumference C.
  const distM = session.speedMps * safeDt;
  const ds = Math.cos(session.yawRad) * distM;
  const du = Math.sin(session.yawRad) * distM;
  const rawS = floorMod(
    wrapAutopilotAbsS(session.pos, spec.circumferenceM) + ds,
    spec.circumferenceM,
  );
  const ts0 = Math.floor(rawS * INV_TILE_BASE);
  const s = rawS - ts0 * TILE_BASE_M;

  const halfW = spec.widthM * 0.5;
  const maxU = spec.ends === 'caps' ? halfW * 0.94 : halfW * 0.96;
  const u = clamp(session.pos.u + du, -maxU, maxU);

  // Integrate vertical climb with vertical acceleration smoothing, ground-floor & cylinder-ceiling safety.
  if (isOrbitalClimb) {
    const orbitalMaxClimbMps = reducedMotion ? 160 : 480;
    const altErr = effectiveTargetAglM - session.pos.h;
    const desiredOrbitalClimb = clamp(altErr * 0.55, -32, orbitalMaxClimbMps);
    const climbAlpha = clamp(safeDt * (reducedMotion ? 2.5 : 4.5), 0, 1);
    session.verticalSpeedMps += (desiredOrbitalClimb - session.verticalSpeedMps) * climbAlpha;
  } else {
    const maxVertAccel = guidance.cliffAvoidanceActive
      ? reducedMotion
        ? 24
        : 48
      : reducedMotion
        ? 6
        : 12;
    const maxDv = maxVertAccel * safeDt;
    const dv = clamp(guidance.commandedClimbMps - session.verticalSpeedMps, -maxDv, maxDv);
    session.verticalSpeedMps += dv;
  }
  const safeGroundH = safeSampleHeight(sampleHeightM, ts0, s, u);
  session.lastGroundH = safeGroundH;

  let peakGroundH = safeGroundH;
  if (sampleHeightM) {
    const lookDistM = Math.max(24, session.speedMps * TERRAIN_LOOKAHEAD_S);
    const lookRawS = floorMod(rawS + Math.cos(session.yawRad) * lookDistM, spec.circumferenceM);
    const lookTs0 = Math.floor(lookRawS * INV_TILE_BASE);
    const lookS = lookRawS - lookTs0 * TILE_BASE_M;
    const lookU = clamp(u + Math.sin(session.yawRad) * lookDistM, -maxU, maxU);
    const lookH = safeSampleHeight(sampleHeightM, lookTs0, lookS, lookU);
    if (lookH > peakGroundH) {
      peakGroundH = lookH;
    }
  }

  let nextH = session.pos.h + session.verticalSpeedMps * safeDt;
  const minFloorH = Math.max(0, peakGroundH) + FLIGHT_AUTOPILOT_MIN_CLEARANCE_M;
  if (nextH < minFloorH) {
    nextH = minFloorH;
    if (session.verticalSpeedMps < 0) session.verticalSpeedMps = 0;
  }
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderH = Math.floor(spec.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC);
    if (nextH > maxCylinderH) {
      nextH = maxCylinderH;
      if (session.verticalSpeedMps > 0) session.verticalSpeedMps = 0;
    }
  }

  const nextPos = normalisePos({ ts0, s, u, h: nextH }, spec.circumferenceM);
  session.pos = nextPos;

  // Calm scenic horizon pitch (or smooth nose-up ascent during orbital climb).
  const targetLookPitch = isOrbitalClimb
    ? clamp(Math.atan2(session.verticalSpeedMps, Math.max(30, session.speedMps)) * 0.65, -0.2, 0.42)
    : clamp(guidance.commandedPitchRad * 0.35 - 0.05, -0.28, 0.28);
  session.pitchRad += (targetLookPitch - session.pitchRad) * clamp(safeDt * 2.0, 0, 1);

  return {
    pos: nextPos,
    look: [session.yawRad, session.pitchRad],
  };
}
