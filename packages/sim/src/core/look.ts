// Mouse look: input pixels to radians. Render applies the same rule to the look input sim
// has not consumed yet (lookAccum - lookConsumed), so the two must agree exactly.
// TODO(core): contract PR 101 adds LOOK_RAD_PER_PX and LOOK_PITCH_LIMIT_RAD to
// @arcward/core with these values; import them from there once it merges.

/** Radians of turn per pixel of pointer movement, before any sensitivity setting (30). */
export const LOOK_RAD_PER_PX = 0.0025;
/** Pitch stops just short of straight up and down, so yaw stays defined. */
export const PITCH_LIMIT_RAD = Math.PI / 2 - 0.01;

const TWO_PI = Math.PI * 2;

/** Wraps an angle into (-π, π]. */
export function wrapAngle(a: number): number {
  let r = (a + Math.PI) % TWO_PI;
  if (r <= 0) r += TWO_PI;
  return r - Math.PI;
}

export function clampPitch(p: number): number {
  return Math.min(PITCH_LIMIT_RAD, Math.max(-PITCH_LIMIT_RAD, p));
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
