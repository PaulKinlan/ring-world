// Mouse look: input pixels to radians. Render applies the same rule to the look input sim
// has not consumed yet (lookAccum - lookConsumed), so the two must agree exactly.
// The constants come from @arcward/core, which render imports too.
import { LOOK_PITCH_LIMIT_RAD, LOOK_RAD_PER_PX } from '@arcward/core';

const TWO_PI = Math.PI * 2;

/** Wraps an angle into (-π, π]. */
export function wrapAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = (a + Math.PI) % TWO_PI;
  if (r <= 0) r += TWO_PI;
  return r - Math.PI;
}

export function clampPitch(p: number): number {
  if (!Number.isFinite(p)) return 0;
  const clamped = Math.min(LOOK_PITCH_LIMIT_RAD, Math.max(-LOOK_PITCH_LIMIT_RAD, p));
  return clamped === 0 ? 0 : clamped;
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
  if (!out || typeof out !== 'object') return;
  if (Number.isFinite(dxPx)) {
    out.yaw = wrapAngle((Number.isFinite(yaw) ? yaw : 0) + dxPx * LOOK_RAD_PER_PX);
  }
  if (Number.isFinite(dyPx)) {
    out.pitch = clampPitch((Number.isFinite(pitch) ? pitch : 0) - dyPx * LOOK_RAD_PER_PX);
  }
}
