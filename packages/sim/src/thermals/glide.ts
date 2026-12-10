// Pure MV2 glider / thermal-soaring step with exact rotating-frame Coriolis & apparent-gravity
// unloading (docs/tasks/sim-ring-thermals.md, Refs #173). Zero per-tick heap allocations.
import type { Ground, RingPos, RingSpec, Water } from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import { airDensityAt, ringOmegaRadS, rotatingFrameAccel, safeGravityG } from '../craft/physics.ts';
import { MIN_AXIS_CLEARANCE_M, RIM_MARGIN_M } from '../craft/tuning.ts';
import {
  CYLINDER_G0_MPS2,
  coriolisAcceleration,
  effectiveGravityAt,
  isClosedCylinderPhysics,
} from '../cylinder-physics/physics.ts';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  isFiniteRingPos,
  STANDARD_GRAVITY_MPS2,
} from '../player/capsule.ts';
import { isSurfaceWater } from '../water/state.ts';
import { isThermalPosInOneillWindow, resolveThermalOptionBLandNudgeDir } from './field.ts';
import { DEFAULT_THERMAL_TUNING } from './tuning.ts';
import type { GliderControls, GliderState, ThermalSample, ThermalTuning } from './types.ts';

const rotScratch = { aS: 0, aU: 0, aH: 0 };
const fromScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const toScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

const HORIZ_AERO_RATE_PER_S = 2.2;
const VERT_AERO_RATE_PER_S = 3.5;
const ROLL_SMOOTH_RATE_PER_S = 6.0;
const TOUCHDOWN_TOLERANCE_M = 0.05;
/** Minimum aerodynamic cushion clearance (metres) held above O'Neill Option B glass bays unless diving. */
export const GLIDER_OPTION_B_WINDOW_FLOOR_M = 4.0;
/** Gentle hands-off circumferential drift acceleration (m/s^2) guiding gliders back to Land Strips. */
export const GLIDER_OPTION_B_WINDOW_NUDGE_MPS2 = 5.5;
/** Upper speed clamp guarding rotating-frame `velS * velS` against `Infinity`/`NaN` overflow. */
const MAX_GLIDER_VEL_MPS = 1e6;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function clampVel(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(Math.max(v, -MAX_GLIDER_VEL_MPS), MAX_GLIDER_VEL_MPS);
}

function sanitisePosInPlace(pos: RingPos): void {
  if (!Number.isFinite(pos.ts0)) pos.ts0 = 0;
  if (!Number.isFinite(pos.s)) pos.s = 0;
  if (!Number.isFinite(pos.u)) pos.u = 0;
  if (!Number.isFinite(pos.h)) pos.h = 0;
}

function safeGroundHeight(ground: Ground | null | undefined, pos: Readonly<RingPos>): number {
  if (!ground || typeof ground.heightAt !== 'function' || !isFiniteRingPos(pos)) return 0;
  try {
    const h = ground.heightAt(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

function safeWaterSurface(water: Water | null | undefined, pos: Readonly<RingPos>): number {
  if (!water || typeof water.waterAt !== 'function' || !isFiniteRingPos(pos)) {
    return Number.NEGATIVE_INFINITY;
  }
  try {
    const sample = water.waterAt(pos.ts0, pos.s, pos.u);
    if (
      sample != null &&
      isSurfaceWater(sample.kind) &&
      Number.isFinite(sample.depthM) &&
      sample.depthM > 0 &&
      Number.isFinite(sample.surfaceM)
    ) {
      return sample.surfaceM;
    }
  } catch {
    return Number.NEGATIVE_INFINITY;
  }
  return Number.NEGATIVE_INFINITY;
}

function isValidRing(ring: RingSpec | null | undefined): boolean {
  return (
    ring != null &&
    typeof ring === 'object' &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0
  );
}

function safeAgl(posH: number, surfaceH: number): number {
  const diff = posH - surfaceH;
  return Number.isFinite(diff) ? Math.max(0, diff) : 0;
}

/** Creates a fresh `GliderState` anchored at `pos` (sanitised and wrapped onto the ring). */
export function createGliderState(pos: RingPos, circumferenceM: number): GliderState {
  const clean: RingPos = {
    ts0: safeFinite(pos?.ts0),
    s: safeFinite(pos?.s),
    u: safeFinite(pos?.u),
    h: safeFinite(pos?.h),
  };
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    wrapPos(clean, circumferenceM);
  }
  return {
    active: false,
    pos: clean,
    velS: 0,
    velU: 0,
    velH: 0,
    airspeedMps: 0,
    altAglM: 0,
    rollRad: 0,
    liftMps: 0,
    dominantSource: 'none',
    effectiveG: 1,
    discontinuity: false,
  };
}

/**
 * Integrates one fixed tick of MV2 glider flight in place (zero per-tick heap allocations):
 * - Maintains 10-25 m/s airspeed with ~10:1 L/D polar sink scaled by apparent gravity `effectiveG`.
 * - Rides dawn terminator tailwind surge (`thermal.surgeS`) and climbs smoothly in updrafts.
 * - Applies exact rotating-frame Coriolis (`aS`) and apparent-gravity unloading (`rotatingFrameAccel`).
 * - Clamps bank angle to comfort ceiling (`0.25x` under `reducedMotion`), enforces rim & axis
 *   margins, and disengages cleanly (`active = false`) on terrain or water touchdown.
 */
export function stepThermalGlide(
  state: GliderState,
  ring: RingSpec,
  ground: Ground,
  water: Water | null,
  thermal: Readonly<ThermalSample>,
  controls: Readonly<GliderControls>,
  dtS: number,
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
): void {
  if (!state || typeof state !== 'object' || !state.pos || typeof state.pos !== 'object') {
    return;
  }
  const cfg = tuning ?? DEFAULT_THERMAL_TUNING;
  const liftSample = thermal?.liftMps;
  const dominantSource = thermal?.dominantSource ?? 'none';
  state.discontinuity = false;
  sanitisePosInPlace(state.pos);
  state.velS = clampVel(state.velS);
  state.velU = clampVel(state.velU);
  state.velH = clampVel(state.velH);
  if (!Number.isFinite(state.rollRad)) state.rollRad = 0;

  if (!isValidRing(ring) || !Number.isFinite(dtS) || dtS <= 0) {
    return;
  }

  const C = ring.circumferenceM;
  wrapPos(state.pos, C);
  const omega = ringOmegaRadS(ring);
  const gNom = Math.max(0.1, safeGravityG(ring));

  const closedCylinder = isClosedCylinderPhysics(ring);

  if (!state.active) {
    if (closedCylinder) {
      state.effectiveG = effectiveGravityAt(ring, state.pos.h, 0) / CYLINDER_G0_MPS2;
    } else {
      rotatingFrameAccel(ring.radiusM, omega, state.pos.h, 0, 0, rotScratch);
      const tdAH = Number.isFinite(rotScratch.aH) ? rotScratch.aH : -gNom * STANDARD_GRAVITY_MPS2;
      state.effectiveG = -tdAH / STANDARD_GRAVITY_MPS2;
    }
    const gH = safeGroundHeight(ground, state.pos);
    const wH = safeWaterSurface(water, state.pos);
    state.altAglM = safeAgl(state.pos.h, Math.max(gH, wH));
    state.liftMps = safeFinite(liftSample);
    state.dominantSource = dominantSource;
    state.airspeedMps = 0;
    state.rollRad = 0;
    return;
  }

  const rho = airDensityAt(ring, state.pos.h);
  const rhoFactor = clamp(rho, 0, 1);

  const yaw = safeFinite(controls?.yaw);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const fwd = clamp(safeFinite(controls?.forward), -1, 1);
  const strafe = clamp(safeFinite(controls?.strafe), -1, 1);
  const windS = safeFinite(thermal?.surgeS);
  const windU = safeFinite(thermal?.surgeU);

  // Target airspeed in [gliderMinSpeedMps, gliderMaxSpeedMps] driven by forward/dive/flare trim.
  const trim = clamp(fwd + (controls?.dive ? 1 : 0) - (controls?.flare ? 1 : 0), -1, 1);
  const cruise = safeFinite(cfg.gliderCruiseSpeedMps, DEFAULT_THERMAL_TUNING.gliderCruiseSpeedMps);
  const maxSpd = Math.max(
    cruise,
    safeFinite(cfg.gliderMaxSpeedMps, DEFAULT_THERMAL_TUNING.gliderMaxSpeedMps),
  );
  const minSpd = Math.max(
    0,
    Math.min(cruise, safeFinite(cfg.gliderMinSpeedMps, DEFAULT_THERMAL_TUNING.gliderMinSpeedMps)),
  );
  const targetAirspeed =
    trim >= 0 ? cruise + trim * (maxSpd - cruise) : cruise + trim * (cruise - minSpd);

  // Current rotating-frame Coriolis & apparent gravity at current velocity.
  let safeRotAH: number;
  let safeRotAS: number;
  let currentEffectiveG: number;
  if (closedCylinder) {
    // Closed O'Neill cylinder interior physics (#2219): smooth altitude taper to exact 0g near
    // the central axis + comfort-scaled Coriolis deflection (spinwardSpeedMps = 0 avoids double-counting).
    const baseDownMps2 = effectiveGravityAt(ring, state.pos.h, 0);
    const cor = coriolisAcceleration(ring, {
      vs: state.velS,
      vu: state.velU,
      vh: state.velH,
    });
    safeRotAS = cor.as;
    safeRotAH = -baseDownMps2 + cor.ah;
    currentEffectiveG = Math.max(0, -safeRotAH / CYLINDER_G0_MPS2);
  } else {
    rotatingFrameAccel(ring.radiusM, omega, state.pos.h, state.velS, state.velH, rotScratch);
    safeRotAH = Number.isFinite(rotScratch.aH) ? rotScratch.aH : -gNom * STANDARD_GRAVITY_MPS2;
    safeRotAS = Number.isFinite(rotScratch.aS) ? rotScratch.aS : 0;
    currentEffectiveG = -safeRotAH / STANDARD_GRAVITY_MPS2;
  }

  if (rhoFactor > 0) {
    // Desired air-relative horizontal velocity along heading with gentle lateral bank slip.
    const rawAirS = cy - strafe * 0.35 * sy;
    const rawAirU = sy + strafe * 0.35 * cy;
    const rawLen = Math.hypot(rawAirS, rawAirU);
    const invLen = rawLen > 1e-9 ? targetAirspeed / rawLen : 0;
    const desiredVelS = rawAirS * invLen + windS;
    const desiredVelU = rawAirU * invLen + windU;

    const horizBlend = 1 - Math.exp(-HORIZ_AERO_RATE_PER_S * rhoFactor * dtS);
    state.velS += (desiredVelS - state.velS) * horizBlend;
    state.velU += (desiredVelU - state.velU) * horizBlend;

    // Polar sink rate (~10:1 L/D at cruise speed) scaled by apparent gravity ratio (unloads anti-spinward).
    const relAirspeed = Math.hypot(state.velS - windS, state.velU - windU);
    const polarSpeed = clamp(relAirspeed, minSpd, maxSpd);
    const speedRatio = polarSpeed / Math.max(1, cruise);
    const polarDrag = 0.5 * (speedRatio + 1 / Math.max(0.4, speedRatio));
    const weightRatio = closedCylinder
      ? Math.max(0, currentEffectiveG / gNom)
      : Math.max(0.1, currentEffectiveG / gNom);
    const nominalLD = Math.max(
      1,
      safeFinite(cfg.gliderNominalLD, DEFAULT_THERMAL_TUNING.gliderNominalLD),
    );
    const stillSinkMps = (cruise / nominalLD) * polarDrag * weightRatio;

    const minLift = safeFinite(cfg.minTotalLiftMps, DEFAULT_THERMAL_TUNING.minTotalLiftMps);
    const maxLift = Math.max(
      minLift,
      safeFinite(cfg.maxTotalLiftMps, DEFAULT_THERMAL_TUNING.maxTotalLiftMps),
    );
    const liftMps = clamp(safeFinite(liftSample), minLift, maxLift);
    const targetVelH = liftMps - stillSinkMps;
    const vertBlend = 1 - Math.exp(-VERT_AERO_RATE_PER_S * rhoFactor * dtS);
    state.velH += (targetVelH - state.velH) * vertBlend;

    // Exact spinward/anti-spinward Coriolis deflection from vertical velocity.
    state.velS += safeRotAS * dtS;

    // O'Neill Option B glass-bay safety cushion & gentle hands-off Land Strip guidance (skipped on manual dive).
    if (!controls?.dive && isThermalPosInOneillWindow(ring, state.pos)) {
      const curGroundH = safeGroundHeight(ground, state.pos);
      const curWaterH = safeWaterSurface(water, state.pos);
      const floorH = Math.max(curGroundH, curWaterH) + GLIDER_OPTION_B_WINDOW_FLOOR_M;
      const projectedH = state.pos.h + Math.min(0, state.velH) * 0.5;
      if (projectedH < floorH) {
        const deficit = floorH - projectedH;
        const cushionAccel = clamp(deficit * 4.5 + Math.max(0, -state.velH) * 3.0, 0, 28);
        state.velH += cushionAccel * dtS;
      }
      if (Math.abs(strafe) < 0.05) {
        const nudgeDir = resolveThermalOptionBLandNudgeDir(ring, state.pos);
        if (nudgeDir !== 0) {
          state.velS += nudgeDir * GLIDER_OPTION_B_WINDOW_NUDGE_MPS2 * dtS;
        }
      }
    }
  } else {
    // Vacuum / above atmosphere top: pure rotating-frame ballistic motion.
    state.velS += safeRotAS * dtS;
    state.velH += safeRotAH * dtS;
  }
  state.velS = clampVel(state.velS);
  state.velU = clampVel(state.velU);
  state.velH = clampVel(state.velH);

  // Comfort-clamped visual roll (0.25x ceiling under reducedMotion).
  const baseMaxRoll = Math.max(
    0,
    safeFinite(cfg.gliderMaxComfortRollRad, DEFAULT_THERMAL_TUNING.gliderMaxComfortRollRad),
  );
  const reducedRollScale = clamp(
    safeFinite(
      cfg.gliderReducedMotionRollScale,
      DEFAULT_THERMAL_TUNING.gliderReducedMotionRollScale,
    ),
    0,
    1,
  );
  const maxRoll = baseMaxRoll * (controls?.reducedMotion ? reducedRollScale : 1);
  const targetRoll = strafe * maxRoll;
  const rollBlend = 1 - Math.exp(-ROLL_SMOOTH_RATE_PER_S * dtS);
  state.rollRad = clamp(
    state.rollRad + (targetRoll - state.rollRad) * rollBlend,
    -maxRoll,
    maxRoll,
  );

  // Advance position and enforce rim-wall & axis-clearance envelopes.
  fromScratch.ts0 = state.pos.ts0;
  fromScratch.s = state.pos.s;
  fromScratch.u = state.pos.u;
  fromScratch.h = state.pos.h;

  const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
  const axisClearanceM = closedCylinder
    ? Math.min(MIN_AXIS_CLEARANCE_M, Math.max(50, ring.radiusM * 0.03))
    : MIN_AXIS_CLEARANCE_M;
  const maxH = Math.max(0, ring.radiusM - axisClearanceM);

  const stepS = state.velS * dtS;
  const stepU = state.velU * dtS;
  const stepH = state.velH * dtS;
  const nextS = state.pos.s + stepS;
  const nextU = state.pos.u + stepU;
  const nextH = state.pos.h + stepH;
  toScratch.ts0 = state.pos.ts0;
  toScratch.s = Number.isFinite(nextS) ? nextS : state.pos.s;
  toScratch.u = clamp(Number.isFinite(nextU) ? nextU : state.pos.u, -maxU, maxU);
  toScratch.h = Math.min(maxH, Number.isFinite(nextH) ? nextH : state.pos.h);
  if (Math.abs(toScratch.u) >= maxU && maxU > 0) {
    if ((toScratch.u > 0 && state.velU > 0) || (toScratch.u < 0 && state.velU < 0)) {
      state.velU = 0;
    }
  }
  if (toScratch.h >= maxH && state.velH > 0) {
    state.velH = 0;
  }
  wrapPos(toScratch, C);

  let hit: ReturnType<Ground['sweepCapsule']> | null = null;
  if (ground && typeof ground.sweepCapsule === 'function') {
    try {
      hit = ground.sweepCapsule(fromScratch, toScratch, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    } catch {
      hit = null;
    }
  }
  const validHitPos = hit != null && isFiniteRingPos(hit.pos);
  const nextPos = validHitPos && hit ? hit.pos : toScratch;
  wrapPos(nextPos, C);

  const groundH = safeGroundHeight(ground, nextPos);
  const waterSurf = safeWaterSurface(water, nextPos);
  const surfaceH = Math.max(groundH, waterSurf);

  const hitGroundSweep = hit?.hitNormal !== undefined && validHitPos && state.velH <= 0;
  const touchedSurface = nextPos.h <= surfaceH + TOUCHDOWN_TOLERANCE_M && state.velH <= 0;

  if (hitGroundSweep || touchedSurface) {
    state.pos.ts0 = nextPos.ts0;
    state.pos.s = nextPos.s;
    state.pos.u = clamp(nextPos.u, -maxU, maxU);
    state.pos.h = Math.max(surfaceH, hitGroundSweep ? nextPos.h : surfaceH);
    wrapPos(state.pos, C);
    state.velS = 0;
    state.velU = 0;
    state.velH = 0;
    state.airspeedMps = 0;
    state.rollRad = 0;
    state.active = false;
    state.discontinuity = true;
    state.altAglM = safeAgl(state.pos.h, surfaceH);
    if (closedCylinder) {
      state.effectiveG = effectiveGravityAt(ring, state.pos.h, 0) / CYLINDER_G0_MPS2;
    } else {
      rotatingFrameAccel(ring.radiusM, omega, state.pos.h, 0, 0, rotScratch);
      const tdAH = Number.isFinite(rotScratch.aH) ? rotScratch.aH : -gNom * STANDARD_GRAVITY_MPS2;
      state.effectiveG = -tdAH / STANDARD_GRAVITY_MPS2;
    }
    state.liftMps = safeFinite(liftSample);
    state.dominantSource = dominantSource;
    return;
  }

  state.pos.ts0 = nextPos.ts0;
  state.pos.s = nextPos.s;
  state.pos.u = clamp(nextPos.u, -maxU, maxU);
  // Prevent an ascending glider (`velH > 0`) from clipping under a rising hillside.
  state.pos.h = Math.max(nextPos.h, groundH);
  wrapPos(state.pos, C);

  if (closedCylinder) {
    const finalDownMps2 = effectiveGravityAt(ring, state.pos.h, 0);
    const finalCor = coriolisAcceleration(ring, {
      vs: state.velS,
      vu: state.velU,
      vh: state.velH,
    });
    state.effectiveG = Math.max(0, (finalDownMps2 - finalCor.ah) / CYLINDER_G0_MPS2);
  } else {
    rotatingFrameAccel(ring.radiusM, omega, state.pos.h, state.velS, state.velH, rotScratch);
    const finalAH = Number.isFinite(rotScratch.aH) ? rotScratch.aH : -gNom * STANDARD_GRAVITY_MPS2;
    state.effectiveG = -finalAH / STANDARD_GRAVITY_MPS2;
  }
  const finalAirspeed = Math.hypot(state.velS - windS, state.velU - windU);
  state.airspeedMps = Number.isFinite(finalAirspeed) ? finalAirspeed : 0;
  state.altAglM = safeAgl(state.pos.h, surfaceH);
  state.liftMps = safeFinite(liftSample);
  state.dominantSource = dominantSource;
}
