// Free-fly camera (21): terrain-clamped flight with speed on a log scale from 1 m/s to
// 1,000 km/s, moving in ring coordinates. Crossing s = 0 is a normal step: wrapPos wraps it.
import {
  type Ground,
  INPUT_BUTTONS,
  MIN_SPIN_AXIS_CLEARANCE_M,
  type RingPos,
  rotatingFrameAcceleration,
  TILE_BASE_M,
} from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import type { FlyState, TickInput, View } from '../core/types.ts';
import { boundedStep, boundedStepAbs, type InteriorBounds } from './interior.ts';

export const MIN_SPEED_LOG10 = 0; // 1 m/s
export const MAX_SPEED_LOG10 = 6; // 1,000 km/s
/** Wheel pixels per notch, as @arcward/input reports them (its SPEED_STEP). */
export const WHEEL_PX_PER_NOTCH = 100;
/** Notches per factor of ten in speed: 24 notches cover the whole range. */
export const NOTCHES_PER_DECADE = 4;
/** Holding run multiplies the fly speed by this. */
export const RUN_FACTOR = 10;

/**
 * Minimum camera clearance above terrain center in fly mode, metres.
 * Strictly `<= EYE_HEIGHT_M` (1.65 m) so toggling `walk -> fly` on flat or walkable slopes
 * never pops the camera upward, while keeping comfortable margin above `NEAR_M = 0.05` m and
 * CDLOD terrain facets.
 */
export const FLY_GROUND_CLEARANCE_M = 1.5;
/**
 * Horizontal radius of the 4-point slope halo probed when flying near terrain, metres.
 * Keeps a downward-pitched camera frustum near-plane clear of steep slopes and cliff faces.
 */
export const FLY_SLOPE_HALO_RADIUS_M = 0.5;
/**
 * Minimum camera height above the 4-point slope halo samples, metres.
 * On any walkable slope (<= 45 deg), `haloGround + 1.0 <= centerGround + 1.5 <= EYE_HEIGHT_M`,
 * preserving zero-pop walk->fly transitions while lifting cleanly over sheer cliffs.
 */
export const FLY_SLOPE_HALO_CLEARANCE_M = 1.0;
/** Only probe the 4-point slope halo when within this altitude above local center ground, metres. */
const FLY_SLOPE_HALO_ACTIVATION_M = 40;
/** Target horizontal spacing between swept anti-tunneling terrain probes, metres. */
const FLY_SWEEP_STEP_M = 2.0;
/** Upper bound on swept intermediate terrain probes per tick (keeps 60 Hz sim well within budget). */
const MAX_FLY_SWEEP_SAMPLES = 16;

const scratchFlyProbe: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function safeFlyHeightAt(
  ground: Ground,
  ts0: number,
  s: number,
  u: number,
  circumferenceM: number,
): number {
  let probeTs0 = ts0;
  let probeS = s;
  if (!(probeS >= 0 && probeS < TILE_BASE_M)) {
    scratchFlyProbe.ts0 = ts0;
    scratchFlyProbe.s = s;
    scratchFlyProbe.u = u;
    scratchFlyProbe.h = 0;
    wrapPos(scratchFlyProbe, circumferenceM);
    probeTs0 = scratchFlyProbe.ts0;
    probeS = scratchFlyProbe.s;
  }
  try {
    const h = ground.heightAt(probeTs0, probeS, u);
    return Number.isFinite(h) ? h : Number.NEGATIVE_INFINITY;
  } catch {
    return Number.NEGATIVE_INFINITY;
  }
}

/**
 * Computes the minimum safe camera height above solid terrain at `pos`, including a 4-point
 * slope halo when within `FLY_SLOPE_HALO_ACTIVATION_M` of the surface so a downward-pitched
 * camera near-plane never clips steep slopes or CDLOD facets. Returns `-Infinity` if `ground`
 * is missing or yields non-finite heights. Zero heap allocations.
 */
export function sampleFlyFloorH(
  ground: Ground | null | undefined,
  pos: Readonly<RingPos>,
  circumferenceM: number,
  refH = pos.h,
): number {
  if (
    !ground ||
    typeof ground.heightAt !== 'function' ||
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return Number.NEGATIVE_INFINITY;
  }
  const centerH = safeFlyHeightAt(ground, pos.ts0, pos.s, pos.u, circumferenceM);
  if (!Number.isFinite(centerH)) return Number.NEGATIVE_INFINITY;
  let floorH = centerH + FLY_GROUND_CLEARANCE_M;

  // Probe 4 cardinal offsets around the camera when low enough that steep cliffs or CDLOD
  // facets could reach the camera near-plane.
  if (!Number.isFinite(refH) || refH - centerH <= FLY_SLOPE_HALO_ACTIVATION_M) {
    const r = FLY_SLOPE_HALO_RADIUS_M;
    const hPosS = safeFlyHeightAt(ground, pos.ts0, pos.s + r, pos.u, circumferenceM);
    const hNegS = safeFlyHeightAt(ground, pos.ts0, pos.s - r, pos.u, circumferenceM);
    const hPosU = safeFlyHeightAt(ground, pos.ts0, pos.s, pos.u + r, circumferenceM);
    const hNegU = safeFlyHeightAt(ground, pos.ts0, pos.s, pos.u - r, circumferenceM);
    const haloMax = Math.max(hPosS, hNegS, hPosU, hNegU);
    if (Number.isFinite(haloMax)) {
      const haloFloor = haloMax + FLY_SLOPE_HALO_CLEARANCE_M;
      if (haloFloor > floorH) floorH = haloFloor;
    }
  }
  return floorH;
}

/**
 * Clamps a wrapped destination `pos` above both the swept terrain profile along the step
 * `(startTs0, startS, startU, startH) -> pos` (preventing high-speed hill tunneling) and the
 * destination's local slope-halo clearance floor. Returns `true` if `pos.h` was raised.
 */
function clampFlyStepToGround(
  ground: Ground | null | undefined,
  startTs0: number,
  startS: number,
  startU: number,
  startH: number,
  dS: number,
  dU: number,
  dH: number,
  pos: RingPos,
  circumferenceM: number,
): boolean {
  if (!ground || typeof ground.heightAt !== 'function') return false;
  let minH = sampleFlyFloorH(ground, pos, circumferenceM, pos.h);

  const horizDist = Math.hypot(dS, dU);
  if (Number.isFinite(horizDist) && horizDist > FLY_SWEEP_STEP_M) {
    const samples = Math.min(MAX_FLY_SWEEP_SAMPLES, Math.ceil(horizDist / FLY_SWEEP_STEP_M));
    for (let i = 1; i < samples; i++) {
      const t = i / samples;
      const probeS = startS + dS * t;
      const probeU = startU + dU * t;
      const lineH = startH + dH * t;
      if (!Number.isFinite(probeS) || !Number.isFinite(probeU) || !Number.isFinite(lineH)) {
        continue;
      }
      const gh = safeFlyHeightAt(ground, startTs0, probeS, probeU, circumferenceM);
      if (!Number.isFinite(gh)) continue;
      const sweptFloor = gh + FLY_GROUND_CLEARANCE_M;
      if (lineH < sweptFloor && sweptFloor > minH) {
        minH = sweptFloor;
      }
    }
  }

  if (Number.isFinite(minH) && pos.h < minH) {
    pos.h = minH;
    return true;
  }
  return false;
}

export function flySpeed(fly: FlyState): number {
  if (!fly || typeof fly !== 'object') return 10 ** MIN_SPEED_LOG10;
  const log10 = Number.isFinite(fly.speedLog10)
    ? Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, fly.speedLog10))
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

export interface FlyFrame {
  radiusM: number;
  omegaRadS: number;
  velS: number;
}

const accel = { aS: 0, aU: 0, aH: 0 };

/** Powered free flight holds the requested radial speed (thrust balances -aH).
 * The horizontal controls command map speed; integrate local tangential velocity
 * at the midpoint, then project back onto the hull arc for navigation. */
function flightArc(
  frame: FlyFrame | undefined,
  h: number,
  ds: number,
  dh: number,
  dt: number,
): number {
  if (!frame || !(frame.radiusM > 0)) return ds;
  const { radiusM: R, omegaRadS: omega } = frame;
  const r = Math.max(MIN_SPIN_AXIS_CLEARANCE_M, R - h);
  const midR = Math.max(MIN_SPIN_AXIS_CLEARANCE_M, R - h - dh / 2);
  const vs = (ds / dt) * (r / R);
  const vh = dh / dt;
  const first = rotatingFrameAcceleration(R, omega, h, vs, vh, accel).aS;
  const midVS = vs + (first * dt) / 2;
  const next = vs + rotatingFrameAcceleration(R, omega, h + dh / 2, midVS, vh, accel).aS * dt;
  const arc = midVS * dt * (R / midR);
  if (!Number.isFinite(next) || !Number.isFinite(arc)) return ds;
  frame.velS = next;
  return arc;
}

/**
 * Moves the view one tick. Forward follows the look direction, pitch included; strafe
 * is level; jump and crouch move straight up and down (along h). The move vector is
 * limited to length 1 so diagonals are not faster. `bounds` stops the step at the end caps and
 * spin axis of a closed cylinder.
 */
export function flyStep(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
  ground?: Ground | null,
  frame?: FlyFrame,
  bounds?: Readonly<InteriorBounds>,
): void {
  if (
    !view ||
    typeof view !== 'object' ||
    !view.pos ||
    typeof view.pos !== 'object' ||
    !fly ||
    typeof fly !== 'object' ||
    !input?.cur ||
    typeof input.cur !== 'object' ||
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
  const dU = bounds ? boundedStepAbs(view.pos.u, vU * k, bounds.maxAbsU) : vU * k;
  const dH = bounds ? boundedStep(view.pos.h, vH * k, bounds.maxH) : vH * k;
  const dS = flightArc(frame, view.pos.h, vS * k, dH, dtS);
  if (!Number.isFinite(dS) || !Number.isFinite(dU) || !Number.isFinite(dH)) return;

  const pos = view.pos;
  const startTs0 = pos.ts0;
  const startS = pos.s;
  const startU = pos.u;
  const startH = pos.h;
  const nextS = startS + dS;
  const nextU = startU + dU;
  const nextH = startH + dH;
  if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) return;
  pos.s = nextS;
  pos.u = nextU;
  pos.h = nextH;
  wrapPos(pos, circumferenceM);
  clampFlyStepToGround(ground, startTs0, startS, startU, startH, dS, dU, dH, pos, circumferenceM);
}

/** Mutable damped velocity state for smooth drone-like Free-Fly (`?flags=traversal-feel`). */
export interface FlyDampedVelocity {
  velS: number;
  velU: number;
  velH: number;
}

/** Zeroes a `FlyDampedVelocity` in place. */
export function resetFlyDampedVelocity(vel: FlyDampedVelocity): void {
  if (!vel || typeof vel !== 'object') return;
  vel.velS = 0;
  vel.velU = 0;
  vel.velH = 0;
}

/**
 * Smoothly damped variant of `flyStep` used when `?flags=traversal-feel` is active.
 * Approaches the target velocity vector with exponential rate `dampingRatePerS` (tau ~= 118 ms)
 * so Free-Fly glides cleanly to a stop instead of hard-braking on key release.
 * `bounds` stops the step at the end caps and spin axis of a closed cylinder, and the velocity
 * into them. Returns the live 3D speed in m/s (for dynamic FOV).
 */
export function flyStepSmooth(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
  vel: FlyDampedVelocity,
  dampingRatePerS: number,
  ground?: Ground | null,
  frame?: FlyFrame,
  bounds?: Readonly<InteriorBounds>,
): number {
  if (
    !view ||
    typeof view !== 'object' ||
    !view.pos ||
    typeof view.pos !== 'object' ||
    !fly ||
    typeof fly !== 'object' ||
    !input?.cur ||
    typeof input.cur !== 'object' ||
    !vel ||
    typeof vel !== 'object' ||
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
    return 0;
  }
  if (!Number.isFinite(vel.velS)) vel.velS = 0;
  if (!Number.isFinite(vel.velU)) vel.velU = 0;
  if (!Number.isFinite(vel.velH)) vel.velH = 0;

  const cur = input.cur;
  let fwd = Number.isFinite(cur.moveY) ? cur.moveY : 0;
  let side = Number.isFinite(cur.moveX) ? cur.moveX : 0;
  let up =
    ((cur.buttons & INPUT_BUTTONS.jump) !== 0 ? 1 : 0) -
    ((cur.buttons & INPUT_BUTTONS.crouch) !== 0 ? 1 : 0);

  let targetS = 0;
  let targetU = 0;
  let targetH = 0;
  const maxAxis = Math.max(Math.abs(fwd), Math.abs(side), Math.abs(up));
  if (maxAxis > 0) {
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
    const vS = fwd * cp * cy - side * sy;
    const vU = fwd * cp * sy + side * cy;
    const vH = fwd * sp + up;
    const len = Math.hypot(vS, vU, vH);
    if (Number.isFinite(len) && len > 0) {
      const speed = (flySpeed(fly) * run) / Math.max(1, len);
      const tS = vS * speed;
      const tU = vU * speed;
      const tH = vH * speed;
      if (Number.isFinite(tS) && Number.isFinite(tU) && Number.isFinite(tH)) {
        targetS = tS;
        targetU = tU;
        targetH = tH;
      }
    }
  }

  const safeRate = Number.isFinite(dampingRatePerS) && dampingRatePerS > 0 ? dampingRatePerS : 8.5;
  const alpha = 1 - Math.exp(-safeRate * dtS);
  const nextVelS = vel.velS + (targetS - vel.velS) * alpha;
  const nextVelU = vel.velU + (targetU - vel.velU) * alpha;
  const nextVelH = vel.velH + (targetH - vel.velH) * alpha;
  vel.velS = Number.isFinite(nextVelS) ? nextVelS : targetS;
  vel.velU = Number.isFinite(nextVelU) ? nextVelU : targetU;
  vel.velH = Number.isFinite(nextVelH) ? nextVelH : targetH;

  const speedMps = Math.hypot(vel.velS, vel.velU, vel.velH);
  const stopEps = Math.max(1e-3, flySpeed(fly) * 1e-4);
  if (maxAxis === 0 && (!Number.isFinite(speedMps) || speedMps < stopEps)) {
    vel.velS = 0;
    vel.velU = 0;
    vel.velH = 0;
    return 0;
  }
  if (!Number.isFinite(speedMps) || speedMps === 0) {
    vel.velS = 0;
    vel.velU = 0;
    vel.velH = 0;
    return 0;
  }

  const dU = bounds ? boundedStepAbs(view.pos.u, vel.velU * dtS, bounds.maxAbsU) : vel.velU * dtS;
  const dH = bounds ? boundedStep(view.pos.h, vel.velH * dtS, bounds.maxH) : vel.velH * dtS;
  if (dU !== vel.velU * dtS) vel.velU = 0;
  if (dH !== vel.velH * dtS) vel.velH = 0;
  const dS = flightArc(frame, view.pos.h, vel.velS * dtS, dH, dtS);
  // Unlike instant flight (a fresh velocity command each tick), damped flight
  // carries the integrated tangential velocity into the next controller step.
  if (frame && frame.radiusM > 0) {
    const endR = Math.max(MIN_SPIN_AXIS_CLEARANCE_M, frame.radiusM - view.pos.h - dH);
    const mapSpeed = frame.velS * (frame.radiusM / endR);
    if (Number.isFinite(mapSpeed)) vel.velS = mapSpeed;
  }
  if (!Number.isFinite(dS) || !Number.isFinite(dU) || !Number.isFinite(dH)) return 0;

  const pos = view.pos;
  const startTs0 = pos.ts0;
  const startS = pos.s;
  const startU = pos.u;
  const startH = pos.h;
  const nextS = startS + dS;
  const nextU = startU + dU;
  const nextH = startH + dH;
  if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) return 0;
  pos.s = nextS;
  pos.u = nextU;
  pos.h = nextH;
  wrapPos(pos, circumferenceM);
  if (
    clampFlyStepToGround(
      ground,
      startTs0,
      startS,
      startU,
      startH,
      dS,
      dU,
      dH,
      pos,
      circumferenceM,
    ) &&
    vel.velH < 0
  ) {
    vel.velH = 0;
  }
  const effectiveSpeed = Math.hypot(vel.velS, vel.velU, vel.velH);
  return Number.isFinite(effectiveSpeed) ? effectiveSpeed : speedMps;
}
