// Magnetic boot adhesion and release limit evaluation on the underside hull
// (docs/tasks/sim-hull-walk.md, docs/design/60-the-hull-walk.md).
import { STANDARD_GRAVITY_MPS2 } from '@arcward/core';
import type { HullSurfaceSample } from './hull-surface-mirror.ts';
import { type HullPhysicsSpec, outwardSpinGravityMps2 } from './physics.ts';
import {
  type BootHoldEvaluation,
  DEFAULT_HULL_BOOT_CONFIG,
  type HullBootConfig,
  type HullReleaseReason,
} from './types.ts';

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

/** Computes the surface-grip-adjusted speed limit (m/s) magnetic boots can hold on a plate. */
export function effectiveBootHoldSpeedMps(
  grip: number,
  config: HullBootConfig = DEFAULT_HULL_BOOT_CONFIG,
): number {
  const g = clamp01(grip);
  if (g < config.minGripForHold) return 0;
  // Low-grip scars (0.60) and spill pipes (0.45) still safely allow slow walking (2.4 m/s)
  // while tightening the margin before brisk running lets go.
  const gripScale = 0.65 + 0.35 * g;
  return config.baseHoldSpeedMps * gripScale;
}

/** Computes the surface-grip-adjusted outward apparent gravity limit (Earth g) boots can clamp. */
export function effectiveBootMaxGravityG(
  grip: number,
  config: HullBootConfig = DEFAULT_HULL_BOOT_CONFIG,
): number {
  const g = clamp01(grip);
  if (g < config.minGripForHold) return 0;
  const gripScale = 0.65 + 0.35 * g;
  return config.maxHoldGravityG * gripScale;
}

/** Allocates a reusable `BootHoldEvaluation` for zero-allocation tick checks. */
export function createBootHoldEvaluation(): BootHoldEvaluation {
  return {
    held: true,
    reason: null,
    effectiveHoldSpeedMps: DEFAULT_HULL_BOOT_CONFIG.baseHoldSpeedMps,
    effectiveMaxGravityG: DEFAULT_HULL_BOOT_CONFIG.maxHoldGravityG,
    outwardGravityMps2: 0,
    outwardGravityG: 0,
    speedLoad: 0,
    gravityLoad: 0,
    holdLoad: 0,
  };
}

/**
 * Zero-allocation evaluation of whether magnetic boots hold the player onto the outer hull
 * on the current tick.
 *
 * Guarantees (design 60):
 * - Slow walking (`<= walkSpeedMps`) on valid metallic hull surfaces under normal `<= 1 g` spin NEVER releases.
 * - Jumping (`jumpPressed`), running (`speedMps > effectiveHoldSpeedMps`), stepping over a structural
 *   gap / non-magnetic glass strip (`|dh| > maxStepGapM`, `material === 'window-frame'`, or `grip < minGripForHold`),
 *   or exceeding clamp force (`outwardGravityG > effectiveMaxGravityG`) lets go cleanly.
 */
export function evaluateBootHoldInto(
  spec: HullPhysicsSpec,
  curSurface: HullSurfaceSample,
  prevHeightM: number,
  speedMps: number,
  vS: number,
  jumpPressed: boolean,
  config: HullBootConfig,
  out: BootHoldEvaluation,
): BootHoldEvaluation {
  const safeSpeed = Number.isFinite(speedMps) && speedMps >= 0 ? speedMps : 0;
  const safeH = Number.isFinite(curSurface.heightM) ? curSurface.heightM : 0;
  const gOut = outwardSpinGravityMps2(spec, safeH, vS);
  const gOutG = gOut / STANDARD_GRAVITY_MPS2;
  const maxSpeed = effectiveBootHoldSpeedMps(curSurface.grip, config);
  const maxGravG = effectiveBootMaxGravityG(curSurface.grip, config);

  const speedLoad = maxSpeed > 0 ? safeSpeed / maxSpeed : safeSpeed > 0 ? 2 : 0;
  const gravityLoad = maxGravG > 0 ? gOutG / maxGravG : gOutG > 0 ? 2 : 0;

  let reason: HullReleaseReason | null = null;
  if (jumpPressed) {
    reason = 'jump';
  } else if (
    !Number.isFinite(curSurface.heightM) ||
    curSurface.material === 'window-frame' ||
    curSurface.grip < config.minGripForHold ||
    (Number.isFinite(prevHeightM) &&
      Math.abs(curSurface.heightM - prevHeightM) > config.maxStepGapM)
  ) {
    reason = 'gap';
  } else if (gOutG > maxGravG) {
    reason = 'overload';
  } else if (safeSpeed > maxSpeed) {
    reason = 'speed';
  }

  out.held = reason === null;
  out.reason = reason;
  out.effectiveHoldSpeedMps = maxSpeed;
  out.effectiveMaxGravityG = maxGravG;
  out.outwardGravityMps2 = gOut;
  out.outwardGravityG = gOutG;
  out.speedLoad = speedLoad;
  out.gravityLoad = gravityLoad;
  out.holdLoad =
    reason !== null ? Math.max(1, speedLoad, gravityLoad) : Math.max(speedLoad, gravityLoad);
  return out;
}

/** Allocates and returns a fresh `BootHoldEvaluation` for callers outside hot loops. */
export function evaluateBootHold(
  spec: HullPhysicsSpec,
  curSurface: HullSurfaceSample,
  prevHeightM: number,
  speedMps: number,
  vS: number,
  jumpPressed: boolean,
  config: HullBootConfig = DEFAULT_HULL_BOOT_CONFIG,
): BootHoldEvaluation {
  return evaluateBootHoldInto(
    spec,
    curSurface,
    prevHeightM,
    speedMps,
    vS,
    jumpPressed,
    config,
    createBootHoldEvaluation(),
  );
}
