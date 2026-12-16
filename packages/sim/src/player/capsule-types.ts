// Shared types, physical constants, frame transforms, scratch buffers, and state helpers
// for the kinematic capsule controller (`stepCapsule`).
import { type CapsuleHit, type RingPos, TILE_BASE_M } from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import {
  isFiniteRingPos,
  isValidCircumference,
  STANDARD_GRAVITY_MPS2,
  wrapPlayerDeltaS,
} from './geom.ts';
import { invalidateCapsuleSupportCache, type StationaryCapsuleOps } from './support-cache.ts';

/** Rotating-frame geometry parameters passed to stepCapsule for full centrifugal/Coriolis/Eötvös simulation. */
export interface SpinFrame {
  readonly radiusM: number;
  readonly omegaRadS: number;
}

/** Target jump apex at 1 g (21); actual apex scales as 1 / gravityG. */
export const JUMP_HEIGHT_AT_1G_M = 1.0;
/** Constant upward launch velocity (m/s) giving JUMP_HEIGHT_AT_1G_M at 1 g and 1/g scaling. */
export const JUMP_VELOCITY_MPS = Math.sqrt(2 * STANDARD_GRAVITY_MPS2 * JUMP_HEIGHT_AT_1G_M);
/** Maximum walkable slope angle (45 deg, 21). */
export const MAX_WALKABLE_SLOPE_RAD = Math.PI / 4;
/** Minimum upward normal component for a surface to be walkable (cos 45 deg). */
export const MIN_WALKABLE_NORMAL_H = Math.cos(MAX_WALKABLE_SLOPE_RAD) - 1e-6;
/** Human-scale capsule radius (metres). */
export const CAPSULE_RADIUS_M = 0.35;
/** Human-scale capsule height (metres). */
export const CAPSULE_HEIGHT_M = 1.8;
/** Terminal fall speed clamp (m/s). */
export const MAX_FALL_SPEED_MPS = 120;
/** Local physics frame rebase distance (21 rules 4 & 6: 1 km). */
export const REBASE_DISTANCE_M = 1000;
/** Hard safety ceiling for bounded curb/stair step-up (metres). */
export const MAX_CAPSULE_STEP_HEIGHT_M = 0.6;

/** Skin offset and sweep constants shared across capsule slide and heightfield queries. */
export const SKIN_WIDTH_M = 1e-4;
export const MAX_SLIDE_ITERS = 4;
const GROUND_PROBE_M = 0.08;
export const GROUND_SNAP_EXTRA_M = 0.05;
export const EPS_SQ = 1e-12;
export const WALL_NORMAL_MIN_H = -0.01;
export const MIN_STEP_SQ = 1e-14;
export const MAX_SWEEP_STEPS = 4096;

/** Analytic height function for stand-in terrain (`ts0`, `s` in [0, 64), `u` in metres). */
export type HeightFn = (ts0: number, s: number, u: number) => number;

/** Mutable kinematic capsule state in its local physics frame. */
export interface CapsuleState {
  /** Local physics origin in normalised float64 ring coordinates. */
  origin: RingPos;
  /** Capsule foot position relative to `origin`, metres (always within +-REBASE_DISTANCE_M). */
  localS: number;
  localU: number;
  localH: number;
  /** Velocity in local (s, u, h) frame, m/s. */
  velS: number;
  velU: number;
  velH: number;
  /** True when supported by a walkable surface (slope <= 45 deg). */
  grounded: boolean;
  /** True when sliding down an unwalkable steep slope while airborne (preserves downhill momentum). */
  onSteepSlope: boolean;
  /** Unit normal of the supporting ground in local (s, u, h) order. */
  groundNormal: [number, number, number];
  /** Number of local-origin rebases performed since creation/reset. */
  rebaseCount: number;
}

/** Shared scratch state tracking slide progress across WASM/TS sweep and ground-snap passes. */
export interface StepSlideState {
  remS: number;
  remU: number;
  remH: number;
  curS: number;
  curU: number;
  curH: number;
  startS: number;
  startU: number;
  startH: number;
  startedGrounded: boolean;
  jumped: boolean;
  landedWalkable: boolean;
  hitSteepSlope: boolean;
  hitUnwalkable: boolean;
  landNs: number;
  landNu: number;
  landNh: number;
}

/** Preallocated slide state avoiding per-tick allocations in `stepCapsule`. */
export const scratchSlideState: StepSlideState = {
  remS: 0,
  remU: 0,
  remH: 0,
  curS: 0,
  curU: 0,
  curH: 0,
  startS: 0,
  startU: 0,
  startH: 0,
  startedGrounded: false,
  jumped: false,
  landedWalkable: false,
  hitSteepSlope: false,
  hitUnwalkable: false,
  landNs: 0,
  landNu: 0,
  landNh: 1,
};

/** Scratch state avoiding redundant same-normal micro-chatter sweeps in `stepCapsule`. */
export const scratchSlideTrack = {
  hasHit: false,
  prevSmallMoved: false,
  hitS: 0,
  hitU: 0,
  hitH: 0,
  ns: 0,
  nu: 0,
  nh: 1,
};

/** Records a sweep hit and reports whether it duplicates an adjacent small micro-chatter contact. */
export function recordSlideChatter(
  hitS: number,
  hitU: number,
  hitH: number,
  movedSq: number,
  ns: number,
  nu: number,
  nh: number,
  remHorizSq = 0,
  checkWalkableChatter = false,
): boolean {
  const isSmallMoved =
    movedSq <= 4e-8 ||
    (nh < MIN_WALKABLE_NORMAL_H && movedSq <= 1e-5) ||
    (checkWalkableChatter && nh >= MIN_WALKABLE_NORMAL_H && movedSq <= 1e-4 && remHorizSq > 4e-4);
  const duplicate =
    scratchSlideTrack.hasHit &&
    scratchSlideTrack.prevSmallMoved &&
    isSmallMoved &&
    ns * scratchSlideTrack.ns + nu * scratchSlideTrack.nu + nh * scratchSlideTrack.nh > 0.999;
  scratchSlideTrack.hasHit = true;
  scratchSlideTrack.prevSmallMoved = isSmallMoved;
  scratchSlideTrack.hitS = hitS;
  scratchSlideTrack.hitU = hitU;
  scratchSlideTrack.hitH = hitH;
  scratchSlideTrack.ns = ns;
  scratchSlideTrack.nu = nu;
  scratchSlideTrack.nh = nh;
  return duplicate;
}

/** Normalises non-finite scalar inputs to a safe finite fallback. */
export function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function sanitiseRingPos(pos: RingPos | null | undefined): RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return { ts0: 0, s: 0, u: 0, h: 0 };
  return {
    ts0: safeFinite(pos.ts0),
    s: safeFinite(pos.s),
    u: safeFinite(pos.u),
    h: safeFinite(pos.h),
  };
}

/** Sanitises `pos` and wraps along `circumferenceM` when the ring circumference is valid. */
export function wrapOrSanitise(pos: RingPos, circumferenceM: number): RingPos {
  const clean = sanitiseRingPos(pos);
  return isValidCircumference(circumferenceM) ? wrapPos(clean, circumferenceM) : clean;
}

/** Converts a local-frame offset relative to `origin` into a normalised RingPos. */
export function localToRingPos(
  origin: Readonly<RingPos>,
  localS: number,
  localU: number,
  localH: number,
  circumferenceM: number,
  out: RingPos = { ts0: 0, s: 0, u: 0, h: 0 },
): RingPos {
  const target = out && typeof out === 'object' ? out : { ts0: 0, s: 0, u: 0, h: 0 };
  const safeOrigin = origin && typeof origin === 'object' && !Array.isArray(origin) ? origin : null;
  const oTs0 = safeOrigin ? safeFinite(safeOrigin.ts0) : 0;
  const oS = safeOrigin ? safeFinite(safeOrigin.s) : 0;
  const oU = safeOrigin ? safeFinite(safeOrigin.u) : 0;
  const oH = safeOrigin ? safeFinite(safeOrigin.h) : 0;
  const sumS = oS + safeFinite(localS);
  const sumU = oU + safeFinite(localU);
  const sumH = oH + safeFinite(localH);
  target.ts0 = oTs0;
  target.s = Number.isFinite(sumS) ? sumS : oS;
  target.u = Number.isFinite(sumU) ? sumU : oU;
  target.h = Number.isFinite(sumH) ? sumH : oH;
  wrapPos(target, circumferenceM);
  if (!isFiniteRingPos(target)) {
    target.ts0 = 0;
    target.s = 0;
    target.u = Number.isFinite(target.u) ? target.u : 0;
    target.h = Number.isFinite(target.h) ? target.h : 0;
  }
  return target;
}

/** Converts a RingPos into a local offset relative to `origin`, using wrapPlayerDeltaS (21 rule 3). */
export function ringPosToLocal(
  origin: Readonly<RingPos>,
  pos: RingPos,
  circumferenceM: number,
  out: [number, number, number],
): [number, number, number] {
  const target: [number, number, number] = Array.isArray(out) ? out : [0, 0, 0];
  if (!isFiniteRingPos(origin) || !isFiniteRingPos(pos)) {
    target[0] = 0;
    target[1] = 0;
    target[2] = 0;
    return target;
  }
  const ds = isValidCircumference(circumferenceM)
    ? wrapPlayerDeltaS(origin, pos, circumferenceM)
    : (pos.ts0 - origin.ts0) * TILE_BASE_M + (pos.s - origin.s);
  const du = pos.u - origin.u;
  const dh = pos.h - origin.h;
  target[0] = Number.isFinite(ds) ? ds : 0;
  target[1] = Number.isFinite(du) ? du : 0;
  target[2] = Number.isFinite(dh) ? dh : 0;
  return target;
}

/** Creates a fresh capsule state anchored at `footPos`. */
export function createCapsuleState(
  footPos: RingPos,
  circumferenceM: number,
  grounded = true,
): CapsuleState {
  const origin = wrapOrSanitise(footPos, circumferenceM);
  return {
    origin,
    localS: 0,
    localU: 0,
    localH: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    grounded,
    onSteepSlope: false,
    groundNormal: [0, 0, 1],
    rebaseCount: 0,
  };
}

/** Returns the capsule's current foot position in normalised RingPos coordinates. */
export function getFootPos(
  state: CapsuleState,
  circumferenceM: number,
  out: RingPos = { ts0: 0, s: 0, u: 0, h: 0 },
): RingPos {
  return localToRingPos(
    state.origin,
    state.localS,
    state.localU,
    state.localH,
    circumferenceM,
    out,
  );
}

/** Moves the local physics origin onto the capsule's current position with zero world jump. */
export function rebaseOrigin(state: CapsuleState, circumferenceM: number): void {
  localToRingPos(
    state.origin,
    state.localS,
    state.localU,
    state.localH,
    circumferenceM,
    state.origin,
  );
  state.localS = 0;
  state.localU = 0;
  state.localH = 0;
  state.rebaseCount++;
}

/** Rebases `state.origin` whenever any local axis exceeds `REBASE_DISTANCE_M`. */
export function maybeRebase(state: CapsuleState, circumferenceM: number): void {
  if (
    !(Math.abs(state.localS) <= REBASE_DISTANCE_M) ||
    !(Math.abs(state.localU) <= REBASE_DISTANCE_M) ||
    !(Math.abs(state.localH) <= REBASE_DISTANCE_M)
  ) {
    rebaseOrigin(state, circumferenceM);
  }
}

/** Resets capsule position, rebases origin and zeroes velocity (e.g. teleport or mode switch). */
export function resetCapsule(
  state: CapsuleState,
  footPos: RingPos,
  circumferenceM: number,
  grounded: boolean,
): void {
  const p = wrapOrSanitise(footPos, circumferenceM);
  state.origin.ts0 = p.ts0;
  state.origin.s = p.s;
  state.origin.u = p.u;
  state.origin.h = p.h;
  state.localS = 0;
  state.localU = 0;
  state.localH = 0;
  state.velS = 0;
  state.velU = 0;
  state.velH = 0;
  state.grounded = grounded;
  state.onSteepSlope = false;
  state.groundNormal[0] = 0;
  state.groundNormal[1] = 0;
  state.groundNormal[2] = 1;
  invalidateCapsuleSupportCache(state);
}

export const scratchNormal: [number, number, number] = [0, 0, 1];

/** Defensively normalises a 3D normal into `out`; returns false if degenerate or non-finite. */
export function normaliseUnitNormal(
  normal: readonly [number, number, number] | null | undefined,
  out: [number, number, number],
): boolean {
  if (!normal || normal.length < 3) return false;
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (!Number.isFinite(len) || len <= 1e-9) return false;
  out[0] = normal[0] / len;
  out[1] = normal[1] / len;
  out[2] = normal[2] / len;
  return Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2]);
}

/** Updates `state.groundNormal` when `hit` carries a valid finite walkable surface normal. */
export function trySetWalkableGround(
  state: CapsuleState,
  hit: CapsuleHit | null | undefined,
): hit is CapsuleHit & { hitNormal: readonly [number, number, number] } {
  if (!hit?.hitNormal || !isFiniteRingPos(hit.pos) || !isWalkableNormal(hit.hitNormal)) {
    return false;
  }
  state.groundNormal[0] = scratchNormal[0];
  state.groundNormal[1] = scratchNormal[1];
  state.groundNormal[2] = scratchNormal[2];
  return true;
}

/** True if a surface normal (normalised defensively) is within the walkable slope limit (<= 45 deg). */
export function isWalkableNormal(normal: readonly [number, number, number]): boolean {
  return normaliseUnitNormal(normal, scratchNormal) && scratchNormal[2] >= MIN_WALKABLE_NORMAL_H;
}

// Reusable scratch buffers so stepCapsule allocates zero objects on the hot path.
export const scratchFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchHitLocal: [number, number, number] = [0, 0, 0];
export const scratchStepFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchStepTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchStepLocal: [number, number, number] = [0, 0, 0];

/** Operations bridge passed into `stepStationaryGrounded` without allocating per tick. */
export const stationaryCapsuleOps: StationaryCapsuleOps<CapsuleState> = {
  localToRingPos,
  ringPosToLocal,
  trySetWalkableGround,
  isFiniteRingPos,
  maybeRebase,
  groundProbeM: GROUND_PROBE_M,
  skinWidthM: SKIN_WIDTH_M,
  capsuleRadiusM: CAPSULE_RADIUS_M,
  capsuleHeightM: CAPSULE_HEIGHT_M,
};
