// Mouse look: input pixels to radians. Render applies the same rule to the look input sim
// has not consumed yet (lookAccum - lookConsumed), so the two must agree exactly.
// The constants come from @arcward/core, which render imports too.
import { LOOK_PITCH_LIMIT_RAD, LOOK_RAD_PER_PX } from '@arcward/core';

const TWO_PI = Math.PI * 2;

/** Wraps an angle into (-π, π]. */
export function wrapAngle(a: number): number {
  let r = (a + Math.PI) % TWO_PI;
  if (r <= 0) r += TWO_PI;
  return r - Math.PI;
}

export function clampPitch(p: number): number {
  return Math.min(LOOK_PITCH_LIMIT_RAD, Math.max(-LOOK_PITCH_LIMIT_RAD, p));
}

/**
 * Folds pointer movement into yaw and pitch. Moving the pointer right turns toward +u
 * (yaw up); moving it down (positive y, as the browser reports it) looks down.
 */
export function applyLook(
  yaw: number,
  pitch: number,
  dxPx: number,
  dyPx: number,
  out: { yaw: number; pitch: number },
): void {
  out.yaw = wrapAngle(yaw + dxPx * LOOK_RAD_PER_PX);
  out.pitch = clampPitch(pitch - dyPx * LOOK_RAD_PER_PX);
}
