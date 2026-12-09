// The debug fly camera (21): no collision, speed on a log scale from 1 m/s to 1,000 km/s,
// moving in ring coordinates. Crossing s = 0 is a normal step: wrapPos wraps it.
import { INPUT_BUTTONS } from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import type { FlyState, TickInput, View } from '../core/types.ts';

export const MIN_SPEED_LOG10 = 0; // 1 m/s
export const MAX_SPEED_LOG10 = 6; // 1,000 km/s
/** Wheel pixels per notch, as @arcward/input reports them (its SPEED_STEP). */
export const WHEEL_PX_PER_NOTCH = 100;
/** Notches per factor of ten in speed: 24 notches cover the whole range. */
export const NOTCHES_PER_DECADE = 4;
/** Holding run multiplies the fly speed by this. */
export const RUN_FACTOR = 10;

export function flySpeed(fly: FlyState): number {
  const raw = fly && typeof fly === 'object' ? fly.speedLog10 : Number.NaN;
  const log10 = Number.isFinite(raw)
    ? Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, raw))
    : MIN_SPEED_LOG10;
  return 10 ** log10;
}

/** Sets fly speed on the log10 m/s scale directly, clamped to [MIN_SPEED_LOG10, MAX_SPEED_LOG10]. */
export function setFlySpeed(fly: FlyState, speedLog10: number): void {
  if (!fly || typeof fly !== 'object' || !Number.isFinite(speedLog10)) return;
  fly.speedLog10 = Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, speedLog10));
}

/** Positive wheel (rolled away from the player) flies faster. */
export function applyWheel(fly: FlyState, wheelDeltaPx: number): void {
  if (!fly || typeof fly !== 'object' || !Number.isFinite(wheelDeltaPx) || wheelDeltaPx === 0) {
    return;
  }
  const base = Number.isFinite(fly.speedLog10)
    ? Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, fly.speedLog10))
    : MIN_SPEED_LOG10;
  const delta = wheelDeltaPx / WHEEL_PX_PER_NOTCH / NOTCHES_PER_DECADE;
  if (!Number.isFinite(delta)) {
    fly.speedLog10 = wheelDeltaPx > 0 ? MAX_SPEED_LOG10 : MIN_SPEED_LOG10;
    return;
  }
  setFlySpeed(fly, base + delta);
}

/**
 * Moves the view one tick. Forward follows the look direction, pitch included; strafe
 * is level; jump and crouch move straight up and down (along h). The move vector is
 * limited to length 1 so diagonals are not faster.
 */
export function flyStep(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
): void {
  if (
    !view ||
    typeof view !== 'object' ||
    !view.pos ||
    typeof view.pos !== 'object' ||
    !fly ||
    typeof fly !== 'object' ||
    !input?.cur ||
    !Number.isFinite(dtS) ||
    !(dtS > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.pos.ts0) ||
    !Number.isFinite(view.pos.s) ||
    !Number.isFinite(view.pos.u) ||
    !Number.isFinite(view.pos.h)
  ) {
    return;
  }
  const cur = input.cur;
  let fwd = Number.isFinite(cur.moveY) ? cur.moveY : 0;
  let side = Number.isFinite(cur.moveX) ? cur.moveX : 0;
  let up =
    ((cur.buttons & INPUT_BUTTONS.jump) !== 0 ? 1 : 0) -
    ((cur.buttons & INPUT_BUTTONS.crouch) !== 0 ? 1 : 0);
  if (fwd === 0 && side === 0 && up === 0) return;
  const maxAxis = Math.max(Math.abs(fwd), Math.abs(side), Math.abs(up));
  if (maxAxis > 1e100) {
    const invMax = 1 / maxAxis;
    fwd *= invMax;
    side *= invMax;
    up *= invMax;
  }
  const run = (cur.buttons & INPUT_BUTTONS.run) !== 0 ? RUN_FACTOR : 1;

  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  // Forward (s, u, h) = (cp*cy, cp*sy, sp); strafe toward +u at yaw 0 = (-sy, cy, 0);
  // up = (0, 0, 1). Forward and up are not orthogonal when pitched, so the composed
  // vector (not the input axes) is limited to length 1.
  const vS = fwd * cp * cy - side * sy;
  const vU = fwd * cp * sy + side * cy;
  const vH = fwd * sp + up;
  const len = Math.hypot(vS, vU, vH);
  if (!Number.isFinite(len) || len === 0) return;
  const k = (flySpeed(fly) * run * dtS) / Math.max(1, len);
  const dS = vS * k;
  const dU = vU * k;
  const dH = vH * k;
  if (!Number.isFinite(dS) || !Number.isFinite(dU) || !Number.isFinite(dH)) return;

  const pos = view.pos;
  const nextS = pos.s + dS;
  const nextU = pos.u + dU;
  const nextH = pos.h + dH;
  if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) return;
  pos.s = nextS;
  pos.u = nextU;
  pos.h = nextH;
  wrapPos(pos, circumferenceM);
}
