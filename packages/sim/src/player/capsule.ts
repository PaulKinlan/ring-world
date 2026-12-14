// Kinematic capsule controller and local-frame floating-origin physics (21, PR 8).
//
// Physics runs in a local frame (localS, localU, localH) around `origin: RingPos`,
// rebased whenever the player moves more than REBASE_DISTANCE_M (1 km) away, so contact
// maths never mixes tiny offsets with great-ring coordinates (~9.6e11 m, 21 rule 6).
import {
  type CapsuleHit,
  type Ground,
  MIN_SPIN_AXIS_CLEARANCE_M,
  type RingPos,
  type RotatingFrameAccel,
  rotatingFrameAcceleration,
  TILE_BASE_M,
} from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import {
  createFlatGround,
  EYE_HEIGHT_M,
  flatGroundMeta,
  isFiniteRingPos,
  isValidCircumference,
  RUN_SPEED_MPS,
  STANDARD_GRAVITY_MPS2,
  WALK_SPEED_MPS,
  wrapPlayerAbsS,
  wrapPlayerDeltaS,
} from './geom.ts';
import {
  type CachedSupportCapsule,
  invalidateCapsuleSupportCache,
  recordGroundedSupport,
  tryReuseGroundedSupport,
} from './support-cache.ts';
import { getCapsuleWasmRuntime } from './wasm.ts';

export {
  createFlatGround,
  EYE_HEIGHT_M,
  invalidateCapsuleSupportCache,
  isFiniteRingPos,
  isValidCircumference,
  RUN_SPEED_MPS,
  STANDARD_GRAVITY_MPS2,
  WALK_SPEED_MPS,
  wrapPlayerAbsS,
  wrapPlayerDeltaS,
};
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

/** Scratch state avoiding redundant same-normal micro-chatter sweeps in `stepCapsule`. */
const scratchSlideTrack = {
  hasHit: false,
  prevSmallMoved: false,
  hitS: 0,
  hitU: 0,
  hitH: 0,
  ns: 0,
  nu: 0,
  nh: 1,
};

function recordSlideChatter(
  hitS: number,
  hitU: number,
  hitH: number,
  movedSq: number,
  ns: number,
  nu: number,
  nh: number,
): boolean {
  const isSmallMoved = movedSq <= 4e-8 || (nh < MIN_WALKABLE_NORMAL_H && movedSq <= 1e-5);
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

/** Kinematic capsule controller and local-frame floating-origin physics (21, PR 8). */
const SKIN_WIDTH_M = 1e-4;
const MAX_SLIDE_ITERS = 4;
const GROUND_PROBE_M = 0.08;
const GROUND_SNAP_EXTRA_M = 0.05;
const EPS_SQ = 1e-12;
const WALL_NORMAL_MIN_H = -0.01;
const MIN_STEP_SQ = 1e-14;
const MAX_SWEEP_STEPS = 4096;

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

function safeFinite(v: number, fallback = 0): number {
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

function wrapOrSanitise(pos: RingPos, circumferenceM: number): RingPos {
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
  origin: RingPos,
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

let lastStepUsedSupportCache = false;

/** True when the most recent `stepCapsule` call reused the stationary grounded support cache. */
export function didLastStepUseSupportCache(): boolean {
  return lastStepUsedSupportCache;
}

function resolveSupportFootPos(
  capsule: CachedSupportCapsule,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  return localToRingPos(
    capsule.origin,
    capsule.localS,
    capsule.localU,
    capsule.localH,
    circumferenceM,
    out,
  );
}

const scratchNormal: [number, number, number] = [0, 0, 1];

function normaliseUnitNormal(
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

function trySetWalkableGround(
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
const scratchFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchHitLocal: [number, number, number] = [0, 0, 0];
const scratchStepFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchStepTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchStepLocal: [number, number, number] = [0, 0, 0];

/** Hard safety ceiling for bounded curb/stair step-up (metres). */
export const MAX_CAPSULE_STEP_HEIGHT_M = 0.6;
const scratchSpinRot1: RotatingFrameAccel = { aS: 0, aU: 0, aH: 0 };
const scratchSpinRot2: RotatingFrameAccel = { aS: 0, aU: 0, aH: 0 };

/**
 * Advances the kinematic capsule one fixed tick (`dtS`) against `ground`.
 *
 * - Walk / run horizontal speed is supplied via `(moveS, moveU)` in m/s.
 * - Standing still on a walkable slope applies no sliding gravity (zero drift).
 * - Slopes steeper than 45 deg block uphill movement and slide laterally or downhill.
 * - Optional `maxStepHeightM > 0` lets grounded walking glide smoothly over small curbs/steps
 *   (strictly requiring a walkable flat top `nh >= cos 45 deg` and clear headroom).
 * - Jump uses constant launch velocity so apex scales with `1 / gravityG`.
 * - When `spin` is provided (`radiusM > 0`, `omegaRadS >= 0`), airborne arcs integrate full
 *   rotating-frame centrifugal, Coriolis, and Eötvös accelerations via RK2 midpoint.
 * - Supports `gravityG === 0` (`omegaRadS === 0`) for true weightless coasting.
 * - Rebases `state.origin` whenever any local axis exceeds REBASE_DISTANCE_M (1 km).
 */
export function stepCapsule(
  state: CapsuleState,
  ground: Ground,
  circumferenceM: number,
  gravityG: number,
  moveS: number,
  moveU: number,
  jumpPressed: boolean,
  dtS: number,
  jumpVelocityMps: number = JUMP_VELOCITY_MPS,
  maxStepHeightM = 0,
  spin?: SpinFrame,
  allowSupportCache = true,
): void {
  lastStepUsedSupportCache = false;
  if (
    !state ||
    !ground ||
    !state.origin ||
    !Array.isArray(state.groundNormal) ||
    !isValidCircumference(circumferenceM) ||
    !Number.isFinite(dtS) ||
    dtS <= 0
  ) {
    return;
  }
  const origin = state.origin;
  if (
    !isFiniteRingPos(origin) ||
    !Number.isFinite(state.localS) ||
    !Number.isFinite(state.localU) ||
    !Number.isFinite(state.localH)
  ) {
    return;
  }

  const hasSpin = Boolean(
    spin &&
      Number.isFinite(spin.radiusM) &&
      spin.radiusM > 0 &&
      Number.isFinite(spin.omegaRadS) &&
      spin.omegaRadS >= 0,
  );

  if (!Number.isFinite(state.velS)) state.velS = 0;
  if (!Number.isFinite(state.velU)) state.velU = 0;
  if (!Number.isFinite(state.velH)) state.velH = 0;
  const wishS = Number.isFinite(moveS) ? moveS : 0;
  const wishU = Number.isFinite(moveU) ? moveU : 0;
  const safeGravityG = Number.isFinite(gravityG) && gravityG >= 0 ? gravityG : 1;
  const g = safeGravityG * STANDARD_GRAVITY_MPS2;

  const launchVelH =
    Number.isFinite(jumpVelocityMps) && jumpVelocityMps > 0 ? jumpVelocityMps : JUMP_VELOCITY_MPS;
  const safeMaxStepM =
    Number.isFinite(maxStepHeightM) && maxStepHeightM > 0
      ? Math.min(MAX_CAPSULE_STEP_HEIGHT_M, maxStepHeightM)
      : 0;
  const customJumpLaunch = jumpPressed && state.grounded && launchVelH !== JUMP_VELOCITY_MPS;

  const rt = hasSpin || g <= 0 || customJumpLaunch ? null : getCapsuleWasmRuntime();
  const flatMeta = flatGroundMeta.get(ground);
  if (rt && flatMeta && flatMeta.sweepFn === ground.sweepCapsule) {
    try {
      const f = rt.stF64;
      const i32 = rt.stI32;
      f[0] = origin.ts0;
      f[1] = origin.s;
      f[2] = origin.u;
      f[3] = origin.h;
      f[4] = state.localS;
      f[5] = state.localU;
      f[6] = state.localH;
      f[7] = state.velS;
      f[8] = state.velU;
      f[9] = state.velH;
      f[10] = Number.isFinite(state.groundNormal[0]) ? state.groundNormal[0] : 0;
      f[11] = Number.isFinite(state.groundNormal[1]) ? state.groundNormal[1] : 0;
      f[12] = Number.isFinite(state.groundNormal[2]) ? state.groundNormal[2] : 1;
      i32[0] = state.grounded ? 1 : 0;
      i32[1] = state.onSteepSlope ? 1 : 0;
      i32[2] = Number.isFinite(state.rebaseCount) ? state.rebaseCount | 0 : 0;
      if (
        rt.exports.stepCapsuleFlatBatch(
          1,
          flatMeta.heightM,
          circumferenceM,
          safeGravityG,
          wishS,
          wishU,
          jumpPressed ? 1 : 0,
          dtS,
        )
      ) {
        origin.ts0 = f[0] ?? origin.ts0;
        origin.s = f[1] ?? origin.s;
        origin.u = f[2] ?? origin.u;
        origin.h = f[3] ?? origin.h;
        state.localS = f[4] ?? state.localS;
        state.localU = f[5] ?? state.localU;
        state.localH = f[6] ?? state.localH;
        state.velS = f[7] ?? 0;
        state.velU = f[8] ?? 0;
        state.velH = f[9] ?? 0;
        state.groundNormal[0] = f[10] ?? 0;
        state.groundNormal[1] = f[11] ?? 0;
        state.groundNormal[2] = f[12] ?? 1;
        state.grounded = i32[0] !== 0;
        state.onSteepSlope = i32[1] !== 0;
        state.rebaseCount = i32[2] ?? state.rebaseCount;
        invalidateCapsuleSupportCache(state);
        return;
      }
    } catch {
      // Fall through to pure TS path on WASM trap.
    }
  }

  // Grounded and standing still: verify support straight down without applying gravity slide.
  if (state.grounded && !jumpPressed && wishS === 0 && wishU === 0) {
    const spinRadiusM = hasSpin && spin ? spin.radiusM : 0;
    const spinOmegaRadS = hasSpin && spin ? spin.omegaRadS : 0;
    if (
      tryReuseGroundedSupport(
        state,
        ground,
        circumferenceM,
        safeGravityG,
        spinRadiusM,
        spinOmegaRadS,
        allowSupportCache,
        resolveSupportFootPos,
        scratchFrom,
      )
    ) {
      state.velS = 0;
      state.velU = 0;
      state.velH = 0;
      lastStepUsedSupportCache = true;
      return;
    }

    state.velS = 0;
    state.velU = 0;
    state.velH = 0;
    const preOriginTs0 = origin.ts0;
    const preOriginS = origin.s;
    const preOriginU = origin.u;
    const preOriginH = origin.h;
    const preLocalS = state.localS;
    const preLocalU = state.localU;
    const preLocalH = state.localH;
    const preRebase = state.rebaseCount;
    localToRingPos(origin, state.localS, state.localU, state.localH, circumferenceM, scratchFrom);
    localToRingPos(
      origin,
      state.localS,
      state.localU,
      state.localH - GROUND_PROBE_M,
      circumferenceM,
      scratchTo,
    );
    const probe = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (trySetWalkableGround(state, probe)) {
      ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
      // Only adjust vertically if the surface actually moved more than a tiny skin tolerance;
      // never move horizontally so standing on a walkable slope has strictly zero slide.
      const dh = scratchHitLocal[2] - state.localH;
      if (Math.abs(dh) > SKIN_WIDTH_M * 2) {
        state.localH = scratchHitLocal[2] + SKIN_WIDTH_M;
      }
      maybeRebase(state, circumferenceM);
      if (
        allowSupportCache &&
        state.rebaseCount === preRebase &&
        state.localS === preLocalS &&
        state.localU === preLocalU &&
        state.localH === preLocalH &&
        origin.ts0 === preOriginTs0 &&
        origin.s === preOriginS &&
        origin.u === preOriginU &&
        origin.h === preOriginH
      ) {
        recordGroundedSupport(
          state,
          ground,
          circumferenceM,
          safeGravityG,
          spinRadiusM,
          spinOmegaRadS,
          scratchFrom,
        );
      } else {
        invalidateCapsuleSupportCache(state);
      }
      return;
    }
    invalidateCapsuleSupportCache(state);
    // Preserve upward depenetration if terrain rose/steepened underneath a stationary capsule.
    if (probe && isFiniteRingPos(probe.pos)) {
      ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
      if (scratchHitLocal[2] > state.localH + SKIN_WIDTH_M * 2) {
        state.localH = scratchHitLocal[2] + SKIN_WIDTH_M;
      }
    }
    // Support vanished or became too steep: transition to airborne and fall this tick.
    state.grounded = false;
  } else {
    invalidateCapsuleSupportCache(state);
  }

  let remS: number;
  let remU: number;
  let remH: number;
  let jumped = false;
  let startedGrounded = state.grounded;
  let curS: number;
  let curU: number;
  let curH: number;
  let startS: number;
  let startU: number;
  let landedWalkable = false;
  let hitSteepSlope = false;
  let hitUnwalkable = false;
  let landNs = 0;
  let landNu = 0;
  let landNh = 1;
  scratchSlideTrack.hasHit = false;
  scratchSlideTrack.prevSmallMoved = false;

  const useWasmSlide = rt !== null && !(safeMaxStepM > 0 && state.grounded && !jumpPressed);

  if (useWasmSlide && rt) {
    const f = rt.stF64;
    const i32 = rt.stI32;
    const sl = rt.slideF64;
    f[4] = state.localS;
    f[5] = state.localU;
    f[6] = state.localH;
    f[7] = state.velS;
    f[8] = state.velU;
    f[9] = state.velH;
    f[10] = state.groundNormal[0];
    f[11] = state.groundNormal[1];
    f[12] = state.groundNormal[2];
    i32[0] = state.grounded ? 1 : 0;
    i32[1] = state.onSteepSlope ? 1 : 0;
    rt.exports.beginCapsuleStep(g, wishS, wishU, jumpPressed ? 1 : 0, dtS);

    for (let iter = 0; iter < MAX_SLIDE_ITERS; iter++) {
      remS = sl[0] ?? 0;
      remU = sl[1] ?? 0;
      remH = sl[2] ?? 0;
      if (remS * remS + remU * remU + remH * remH < EPS_SQ) break;
      curS = sl[3] ?? 0;
      curU = sl[4] ?? 0;
      curH = sl[5] ?? 0;
      localToRingPos(origin, curS, curU, curH, circumferenceM, scratchFrom);
      localToRingPos(origin, curS + remS, curU + remU, curH + remH, circumferenceM, scratchTo);
      const hit = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
      if (!hit || !isFiniteRingPos(hit.pos)) break;
      ringPosToLocal(origin, hit.pos, circumferenceM, scratchHitLocal);
      const hitS = scratchHitLocal[0];
      const hitU = scratchHitLocal[1];
      const hitH = scratchHitLocal[2];
      if (!hit.hitNormal) {
        sl[0] = 0;
        sl[1] = 0;
        sl[2] = 0;
        sl[3] = hitS;
        sl[4] = hitU;
        sl[5] = hitH;
        break;
      }
      const movedSq =
        (hitS - curS) * (hitS - curS) +
        (hitU - curU) * (hitU - curU) +
        (hitH - curH) * (hitH - curH);
      const hn = hit.hitNormal;
      if (!rt.exports.resolveSlideHit(hitS, hitU, hitH, hn[0], hn[1], hn[2])) {
        sl[0] = 0;
        sl[1] = 0;
        sl[2] = 0;
        break;
      }
      const ns = sl[12] ?? 0;
      const nu = sl[13] ?? 0;
      const nh = sl[14] ?? 1;
      if (nh < MIN_WALKABLE_NORMAL_H) {
        hitUnwalkable = true;
      }
      if (recordSlideChatter(hitS, hitU, hitH, movedSq, ns, nu, nh)) {
        break;
      }
    }

    state.velS = f[7] ?? 0;
    state.velU = f[8] ?? 0;
    state.velH = f[9] ?? 0;
    remS = sl[0] ?? 0;
    remU = sl[1] ?? 0;
    remH = sl[2] ?? 0;
    curS = sl[3] ?? state.localS;
    curU = sl[4] ?? state.localU;
    curH = sl[5] ?? state.localH;
    landNs = sl[6] ?? 0;
    landNu = sl[7] ?? 0;
    landNh = sl[8] ?? 1;
    startS = sl[9] ?? state.localS;
    startU = sl[10] ?? state.localU;
    startedGrounded = i32[3] !== 0;
    jumped = i32[4] !== 0;
    landedWalkable = i32[5] !== 0;
    hitSteepSlope = (sl[11] ?? 0) !== 0;
  } else {
    if (jumpPressed && state.grounded) {
      state.velH = launchVelH;
      state.velS = wishS;
      state.velU = wishU;
      state.grounded = false;
      jumped = true;
    }
    startedGrounded = state.grounded;

    if (startedGrounded) {
      state.onSteepSlope = false;
      state.velS = wishS;
      state.velU = wishU;
      state.velH = 0;
      const horizSpeed = Math.hypot(wishS, wishU);
      const stepLen = horizSpeed * dtS;
      const ns = state.groundNormal[0];
      const nu = state.groundNormal[1];
      const nh = state.groundNormal[2];
      if (nh >= MIN_WALKABLE_NORMAL_H && stepLen > 0) {
        // Project horizontal wish vector onto the walkable ground plane and preserve surface speed.
        const rawS = wishS * dtS;
        const rawU = wishU * dtS;
        const rawH = -(rawS * ns + rawU * nu) / nh;
        const slopeLen = Math.hypot(rawS, rawU, rawH);
        const scale = slopeLen > 1e-12 ? stepLen / slopeLen : 1;
        remS = rawS * scale;
        remU = rawU * scale;
        // Project uphill along the walkable slope, but keep downhill sweeps horizontal and let the
        // post-move ground snap follow descending terrain smoothly without diving into concave bowls
        // or catching on rounded cliff lips.
        remH = Math.max(0, rawH * scale);
      } else {
        remS = wishS * dtS;
        remU = wishU * dtS;
        remH = 0;
      }
      if (hasSpin && spin) {
        // The deck supports the radial load, but the same local speed spans
        // more hull arc at altitude, just as it does in free flight below.
        const h = origin.h + state.localH;
        remS *= spin.radiusM / Math.max(MIN_SPIN_AXIS_CLEARANCE_M, spin.radiusM - h);
      }
    } else if (hasSpin && spin) {
      if (!jumped && !state.onSteepSlope && (wishS !== 0 || wishU !== 0)) {
        const airBlend = Math.min(1, 12 * dtS);
        state.velS += (wishS - state.velS) * airBlend;
        state.velU += (wishU - state.velU) * airBlend;
      }
      const h0 = origin.h + state.localH;
      const vS0 = state.velS;
      const vH0 = state.velH;
      const R = spin.radiusM;
      const omega = spin.omegaRadS;
      rotatingFrameAcceleration(R, omega, h0, vS0, vH0, scratchSpinRot1);
      const midH = h0 + 0.5 * dtS * vH0;
      const midVS = vS0 + 0.5 * dtS * scratchSpinRot1.aS;
      const midVH = Math.max(-MAX_FALL_SPEED_MPS, vH0 + 0.5 * dtS * scratchSpinRot1.aH);
      rotatingFrameAcceleration(R, omega, midH, midVS, midVH, scratchSpinRot2);
      const nextVS = vS0 + dtS * scratchSpinRot2.aS;
      const nextVH = Math.max(-MAX_FALL_SPEED_MPS, vH0 + dtS * scratchSpinRot2.aH);
      const rEffMid = Math.max(MIN_SPIN_AXIS_CLEARANCE_M, R - midH);
      const arcScale = R / rEffMid;
      remS = 0.5 * (vS0 + nextVS) * dtS * arcScale;
      remU = state.velU * dtS;
      remH = 0.5 * (vH0 + nextVH) * dtS;
      state.velS = nextVS;
      state.velH = nextVH;
    } else {
      if (!state.onSteepSlope) {
        state.velS = wishS;
        state.velU = wishU;
      }
      // Exact constant-acceleration midpoint step: zero parabolic drift at 60 Hz.
      const nextVelH = Math.max(-MAX_FALL_SPEED_MPS, state.velH - g * dtS);
      const avgVelH = 0.5 * (state.velH + nextVelH);
      remS = state.velS * dtS;
      remU = state.velU * dtS;
      remH = avgVelH * dtS;
      state.velH = nextVelH;
    }

    curS = state.localS;
    curU = state.localU;
    curH = state.localH;
    startS = curS;
    startU = curU;
    const startH = curH;

    // Sweep-and-slide loop against Ground.
    let steppedUpThisTick = false;
    for (let iter = 0; iter < MAX_SLIDE_ITERS; iter++) {
      if (remS * remS + remU * remU + remH * remH < EPS_SQ) break;

      localToRingPos(origin, curS, curU, curH, circumferenceM, scratchFrom);
      localToRingPos(origin, curS + remS, curU + remU, curH + remH, circumferenceM, scratchTo);
      const hit = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
      if (!hit || !isFiniteRingPos(hit.pos)) break;
      ringPosToLocal(origin, hit.pos, circumferenceM, scratchHitLocal);
      const hitS = scratchHitLocal[0];
      const hitU = scratchHitLocal[1];
      const hitH = scratchHitLocal[2];

      if (!hit.hitNormal) {
        curS = hitS;
        curU = hitU;
        curH = hitH;
        remS = 0;
        remU = 0;
        remH = 0;
        break;
      }

      // Normalise defensively in case a Ground implementation returns a slightly non-unit normal.
      if (!normaliseUnitNormal(hit.hitNormal, scratchNormal)) {
        curS = hitS;
        curU = hitU;
        curH = hitH;
        remS = 0;
        remU = 0;
        remH = 0;
        break;
      }
      const ns = scratchNormal[0];
      const nu = scratchNormal[1];
      const nh = scratchNormal[2];

      const movedS = hitS - curS;
      const movedU = hitU - curU;
      const movedH = hitH - curH;
      const movedSq = movedS * movedS + movedU * movedU + movedH * movedH;
      const duplicateZeroHit = recordSlideChatter(hitS, hitU, hitH, movedSq, ns, nu, nh);
      remS -= movedS;
      remU -= movedU;
      remH -= movedH;
      if (startedGrounded && remH < 0) remH = 0;

      // Step slightly off the hit plane along its outward normal so the next sweep does not re-hit at t=0.
      // Never allow a ceiling/overhang normal (`nh < WALL_NORMAL_MIN_H`) to push a grounded capsule
      // downward below its starting floor elevation.
      curS = hitS + ns * SKIN_WIDTH_M;
      curU = hitU + nu * SKIN_WIDTH_M;
      curH =
        startedGrounded && !jumped && nh < WALL_NORMAL_MIN_H
          ? Math.max(startH, hitH)
          : hitH + nh * SKIN_WIDTH_M;

      if (nh >= MIN_WALKABLE_NORMAL_H) {
        // Walkable surface (<= 45 deg).
        if (!jumped || state.velH <= 0) {
          landedWalkable = true;
          landNs = ns;
          landNu = nu;
          landNh = nh;
          if (state.velH < 0) state.velH = 0;
        }
        // Slide remaining displacement smoothly along the walkable slope plane.
        const hRem = Math.hypot(remS, remU);
        if (startedGrounded && hRem > 1e-9) {
          // Keep moving along the walkable ramp at the remaining surface speed.
          const projH = -(remS * ns + remU * nu) / nh;
          const projLen = Math.hypot(remS, remU, projH);
          const remLen = Math.hypot(remS, remU, remH);
          const scale = projLen > 1e-12 ? remLen / projLen : 1;
          remS *= scale;
          remU *= scale;
          remH = Math.max(0, projH * scale);
        } else {
          const dot = remS * ns + remU * nu + remH * nh;
          if (dot < 0) {
            remS -= dot * ns;
            remU -= dot * nu;
            remH -= dot * nh;
          }
        }
      } else if (nh < WALL_NORMAL_MIN_H) {
        hitUnwalkable = true;
        // Ceiling or overhang: standard 3D slide and cancel upward velocity into ceiling.
        const dot = remS * ns + remU * nu + remH * nh;
        if (dot < 0) {
          remS -= dot * ns;
          remU -= dot * nu;
          remH -= dot * nh;
        }
        // Never allow ceiling/overhang deflection to drive a grounded player downward into the floor.
        if (startedGrounded && remH < 0) remH = 0;
        const vDot = state.velS * ns + state.velU * nu + state.velH * nh;
        if (vDot < 0) state.velH -= vDot * nh;
      } else {
        hitUnwalkable = true;
        // Steep slope (> 45 deg) or vertical wall:
        // Bounded step-up for grounded players over small curbs/terraces (strictly requiring
        // clear headroom and a walkable flat top <= 45 deg so steep ramps & cliffs never climb).
        if (startedGrounded && safeMaxStepM > 0 && !steppedUpThisTick) {
          const preRemH = Math.hypot(remS, remU);
          if (preRemH > 1e-5) {
            const dirS = remS / preRemH;
            const dirU = remU / preRemH;
            const stepHeadroom = safeMaxStepM + 0.02;
            localToRingPos(origin, curS, curU, curH, circumferenceM, scratchStepFrom);
            localToRingPos(origin, curS, curU, curH + stepHeadroom, circumferenceM, scratchStepTo);
            const upHit = ground.sweepCapsule(
              scratchStepFrom,
              scratchStepTo,
              CAPSULE_RADIUS_M,
              CAPSULE_HEIGHT_M,
            );
            if (upHit && isFiniteRingPos(upHit.pos)) {
              ringPosToLocal(origin, upHit.pos, circumferenceM, scratchStepLocal);
              const raisedH = upHit.hitNormal
                ? scratchStepLocal[2] - SKIN_WIDTH_M
                : scratchStepLocal[2];
              const availHeadroom = raisedH - curH;
              if (availHeadroom > 0.02) {
                const fwdDist = Math.max(preRemH, CAPSULE_RADIUS_M * 0.45);
                localToRingPos(origin, curS, curU, raisedH, circumferenceM, scratchStepFrom);
                localToRingPos(
                  origin,
                  curS + dirS * fwdDist,
                  curU + dirU * fwdDist,
                  raisedH,
                  circumferenceM,
                  scratchStepTo,
                );
                const fwdHit = ground.sweepCapsule(
                  scratchStepFrom,
                  scratchStepTo,
                  CAPSULE_RADIUS_M,
                  CAPSULE_HEIGHT_M,
                );
                if (fwdHit && isFiniteRingPos(fwdHit.pos)) {
                  ringPosToLocal(origin, fwdHit.pos, circumferenceM, scratchStepLocal);
                  const fwdS = scratchStepLocal[0];
                  const fwdU = scratchStepLocal[1];
                  const fwdH = scratchStepLocal[2];
                  const prog = (fwdS - curS) * dirS + (fwdU - curU) * dirU;
                  if (prog > 1e-3 && (!fwdHit.hitNormal || prog >= preRemH * 0.5)) {
                    localToRingPos(origin, fwdS, fwdU, fwdH, circumferenceM, scratchStepFrom);
                    localToRingPos(
                      origin,
                      fwdS,
                      fwdU,
                      curH - GROUND_SNAP_EXTRA_M,
                      circumferenceM,
                      scratchStepTo,
                    );
                    const downHit = ground.sweepCapsule(
                      scratchStepFrom,
                      scratchStepTo,
                      CAPSULE_RADIUS_M,
                      CAPSULE_HEIGHT_M,
                    );
                    if (
                      downHit?.hitNormal &&
                      isFiniteRingPos(downHit.pos) &&
                      isWalkableNormal(downHit.hitNormal)
                    ) {
                      ringPosToLocal(origin, downHit.pos, circumferenceM, scratchStepLocal);
                      const landS = scratchStepLocal[0];
                      const landU = scratchStepLocal[1];
                      const landH = scratchStepLocal[2];
                      const rise = landH - curH;
                      if (rise > 1e-4 && rise <= safeMaxStepM + 1e-3 && rise <= availHeadroom) {
                        curS = landS;
                        curU = landU;
                        curH = landH + SKIN_WIDTH_M;
                        landedWalkable = true;
                        landNs = scratchNormal[0];
                        landNu = scratchNormal[1];
                        landNh = scratchNormal[2];
                        steppedUpThisTick = true;
                        const leftover = Math.max(0, preRemH - prog);
                        remS = dirS * leftover;
                        remU = dirU * leftover;
                        remH = 0;
                        continue;
                      }
                    }
                  }
                }
              }
            }
          }
        }
        // 1. Remove any horizontal push INTO the steep face so the capsule can never climb it.
        const hLen = Math.hypot(ns, nu);
        if (hLen > 1e-6) {
          const wS = ns / hLen;
          const wU = nu / hLen;
          const hDot = remS * wS + remU * wU;
          if (hDot < 0) {
            remS -= hDot * wS;
            remU -= hDot * wU;
          }
          const vhDot = state.velS * wS + state.velU * wU;
          if (vhDot < 0) {
            state.velS -= vhDot * wS;
            state.velU -= vhDot * wU;
          }
        }
        if (startedGrounded) {
          // Never allow an unwalkable wall to push a grounded player upward.
          if (remH > 0) remH = 0;
        } else {
          // Airborne against a steep slope: allow gravity to slide downhill along the 3D surface.
          hitSteepSlope = true;
          const dot = remS * ns + remU * nu + remH * nh;
          if (dot < 0) {
            remS -= dot * ns;
            remU -= dot * nu;
            remH -= dot * nh;
          }
          const vDot = state.velS * ns + state.velU * nu + state.velH * nh;
          if (vDot < 0) {
            state.velS -= vDot * ns;
            state.velU -= vDot * nu;
            state.velH -= vDot * nh;
          }
        }
      }
      if (duplicateZeroHit) break;
    }
  }

  // Grounded walkable terrain-conform: when walking across curved or creased walkable ground
  // (valleys, hollows, bumps, ridged-noise folds), straight tangent chords can exhaust
  // MAX_SLIDE_ITERS against walkable faces leaving unspent horizontal travel. Perform a bounded
  // lift -> horizontal sweep -> drop that respects ceilings and strictly enforces <= 45 deg slopes.
  if (startedGrounded && !jumped && landedWalkable && !hitUnwalkable) {
    const remHoriz = Math.hypot(remS, remU);
    if (remHoriz > 1e-4) {
      const dirS = remS / remHoriz;
      const dirU = remU / remHoriz;
      const maxWalkTan = Math.tan(MAX_WALKABLE_SLOPE_RAD);
      const maxLift = Math.min(0.35, remHoriz * maxWalkTan + 0.08);
      localToRingPos(origin, curS, curU, curH, circumferenceM, scratchStepFrom);
      localToRingPos(origin, curS, curU, curH + maxLift, circumferenceM, scratchStepTo);
      const upHit = ground.sweepCapsule(
        scratchStepFrom,
        scratchStepTo,
        CAPSULE_RADIUS_M,
        CAPSULE_HEIGHT_M,
      );
      if (upHit && isFiniteRingPos(upHit.pos)) {
        ringPosToLocal(origin, upHit.pos, circumferenceM, scratchStepLocal);
        const raisedH = upHit.hitNormal ? scratchStepLocal[2] - SKIN_WIDTH_M : scratchStepLocal[2];
        const availLift = raisedH - curH;
        if (availLift > 1e-3) {
          localToRingPos(origin, curS, curU, raisedH, circumferenceM, scratchStepFrom);
          localToRingPos(origin, curS + remS, curU + remU, raisedH, circumferenceM, scratchStepTo);
          const fwdHit = ground.sweepCapsule(
            scratchStepFrom,
            scratchStepTo,
            CAPSULE_RADIUS_M,
            CAPSULE_HEIGHT_M,
          );
          if (fwdHit && isFiniteRingPos(fwdHit.pos)) {
            ringPosToLocal(origin, fwdHit.pos, circumferenceM, scratchStepLocal);
            const fwdS = scratchStepLocal[0];
            const fwdU = scratchStepLocal[1];
            const fwdH = scratchStepLocal[2];
            const prog = (fwdS - curS) * dirS + (fwdU - curU) * dirU;
            if (prog > 1e-4) {
              localToRingPos(origin, fwdS, fwdU, fwdH, circumferenceM, scratchStepFrom);
              localToRingPos(
                origin,
                fwdS,
                fwdU,
                curH - (prog * maxWalkTan + GROUND_SNAP_EXTRA_M),
                circumferenceM,
                scratchStepTo,
              );
              const downHit = ground.sweepCapsule(
                scratchStepFrom,
                scratchStepTo,
                CAPSULE_RADIUS_M,
                CAPSULE_HEIGHT_M,
              );
              if (
                downHit?.hitNormal &&
                isFiniteRingPos(downHit.pos) &&
                isWalkableNormal(downHit.hitNormal)
              ) {
                ringPosToLocal(origin, downHit.pos, circumferenceM, scratchStepLocal);
                const landS = scratchStepLocal[0];
                const landU = scratchStepLocal[1];
                const landH = scratchStepLocal[2];
                const rise = landH - curH;
                if (rise <= prog * maxWalkTan + 0.025 && rise <= availLift + 1e-3) {
                  curS = landS;
                  curU = landU;
                  curH = landH + SKIN_WIDTH_M;
                  landNs = scratchNormal[0];
                  landNu = scratchNormal[1];
                  landNh = scratchNormal[2];
                }
              }
            }
          }
        }
      }
    }
  }

  // Post-move ground detection and downhill slope snap.
  if (jumped) {
    state.grounded = false;
  } else if (landedWalkable) {
    state.grounded = true;
    state.groundNormal[0] = landNs;
    state.groundNormal[1] = landNu;
    state.groundNormal[2] = landNh;
    state.velH = 0;
  } else if (startedGrounded) {
    // Follow downhill walkable slopes smoothly without hopping into the air.
    const horizMoved = Math.hypot(curS - startS, curU - startU);
    const snapDist = horizMoved * Math.tan(MAX_WALKABLE_SLOPE_RAD) + GROUND_SNAP_EXTRA_M;
    localToRingPos(origin, curS, curU, curH, circumferenceM, scratchFrom);
    localToRingPos(origin, curS, curU, curH - snapDist, circumferenceM, scratchTo);
    const snap = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (trySetWalkableGround(state, snap)) {
      ringPosToLocal(origin, snap.pos, circumferenceM, scratchHitLocal);
      curH = scratchHitLocal[2] + SKIN_WIDTH_M;
      state.grounded = true;
      state.velH = 0;
    } else {
      state.grounded = false;
    }
  } else if (
    state.velH <= 0 &&
    !(
      scratchSlideTrack.hasHit &&
      !landedWalkable &&
      scratchSlideTrack.nh >= WALL_NORMAL_MIN_H &&
      scratchSlideTrack.nh < MIN_WALKABLE_NORMAL_H &&
      Math.hypot(
        curS - scratchSlideTrack.hitS,
        curU - scratchSlideTrack.hitU,
        curH - scratchSlideTrack.hitH,
      ) <= 2e-3
    )
  ) {
    // Short probe in case an airborne slide grazed right onto walkable ground.
    localToRingPos(origin, curS, curU, curH, circumferenceM, scratchFrom);
    localToRingPos(origin, curS, curU, curH - 0.02, circumferenceM, scratchTo);
    const probe = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (trySetWalkableGround(state, probe)) {
      ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
      curH = scratchHitLocal[2] + SKIN_WIDTH_M;
      state.grounded = true;
      state.velH = 0;
    }
  }

  state.onSteepSlope = !state.grounded && hitSteepSlope;
  state.localS = curS;
  state.localU = curU;
  state.localH = curH;
  maybeRebase(state, circumferenceM);
}

function maybeRebase(state: CapsuleState, circumferenceM: number): void {
  if (
    !(Math.abs(state.localS) <= REBASE_DISTANCE_M) ||
    !(Math.abs(state.localU) <= REBASE_DISTANCE_M) ||
    !(Math.abs(state.localH) <= REBASE_DISTANCE_M)
  ) {
    rebaseOrigin(state, circumferenceM);
  }
}

/** Analytic height function for stand-in terrain (`ts0`, `s` in [0, 64), `u` in metres). */
export type HeightFn = (ts0: number, s: number, u: number) => number;

interface ClearanceSample {
  clearance: number;
  ns: number;
  nu: number;
  nh: number;
}

const RIM_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

function considerHemispherePoint(
  dx: number,
  dy: number,
  z: number,
  cH: number,
  radiusM: number,
  rSq: number,
  out: ClearanceSample,
): void {
  const d2 = dx * dx + dy * dy;
  if (d2 > rSq + 1e-12) return;
  if (z >= cH) {
    if (d2 <= 1e-12) return;
    const d = Math.sqrt(d2);
    const clr = d - radiusM;
    if (clr < out.clearance) {
      out.clearance = clr;
      out.ns = -dx / d;
      out.nu = -dy / d;
      out.nh = 0;
    }
    return;
  }
  const dz = cH - z;
  const dist = Math.sqrt(d2 + dz * dz);
  const clr = dist - radiusM;
  if (clr < out.clearance) {
    out.clearance = clr;
    const inv = dist > 1e-12 ? 1 / dist : 1;
    out.ns = -dx * inv;
    out.nu = -dy * inv;
    out.nh = dz * inv;
  }
}

/**
 * Analytic height-field `Ground` stand-in implementing `heightAt` and `sweepCapsule`
 * against an arbitrary height function, wrapping cleanly across `s = 0`.
 */
export function createHeightFieldGround(heightFn: HeightFn, circumferenceM: number): Ground {
  const hasRing = isValidCircumference(circumferenceM);
  const tiles = hasRing ? circumferenceM / TILE_BASE_M : 0;
  const samplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const clr0: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const clr1: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const clrMid: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const slopeScratch: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const resolvedStart: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let slopeDhds = 0;
  let slopeDhdu = 0;

  function evalHeight(ts0: number, s: number, u: number): number {
    if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return 0;
    if (s >= 0 && s < TILE_BASE_M) return safeFinite(heightFn(ts0, s, u), 0);
    const carry = Math.floor(s / TILE_BASE_M);
    let ns = s - carry * TILE_BASE_M;
    const validTiles = hasRing && Number.isFinite(tiles) && tiles > 0;
    const sumTs = ts0 + carry;
    let nt = validTiles
      ? Number.isFinite(sumTs)
        ? sumTs % tiles
        : ((ts0 % tiles) + (carry % tiles)) % tiles
      : sumTs;
    if (!Number.isFinite(nt) || !Number.isFinite(ns)) return 0;
    if (validTiles && nt < 0) nt += tiles;
    if (ns >= TILE_BASE_M) {
      ns = 0;
      nt = validTiles ? (nt + 1) % tiles : nt + 1;
    } else if (ns < 0) {
      ns = 0;
    }
    return safeFinite(heightFn(nt, ns, u), 0);
  }

  function surfaceNormalAt(
    ts0: number,
    s: number,
    u: number,
    out: ClearanceSample,
    eps = 0.05,
  ): void {
    const dhds = (evalHeight(ts0, s + eps, u) - evalHeight(ts0, s - eps, u)) / (2 * eps);
    const dhdu = (evalHeight(ts0, s, u + eps) - evalHeight(ts0, s, u - eps)) / (2 * eps);
    const inv = 1 / Math.hypot(dhds, dhdu, 1);
    out.ns = -dhds * inv;
    out.nu = -dhdu * inv;
    out.nh = inv;
    slopeDhds = dhds;
    slopeDhdu = dhdu;
  }

  function evalRadial(
    ts0: number,
    s: number,
    u: number,
    upS: number,
    upU: number,
    cH: number,
    radiusM: number,
    rSq: number,
    d: number,
    out: ClearanceSample,
  ): number {
    const dx = d * upS;
    const dy = d * upU;
    const z = evalHeight(ts0, s + dx, u + dy);
    considerHemispherePoint(dx, dy, z, cH, radiusM, rSq, out);
    if (z >= cH) return d - radiusM;
    const dz = cH - z;
    return Math.sqrt(d * d + dz * dz) - radiusM;
  }

  function evalClearance(
    ts0: number,
    s: number,
    u: number,
    footH: number,
    radiusM: number,
    out: ClearanceSample,
  ): void {
    const h0 = evalHeight(ts0, s, u);
    const cH = footH + radiusM;

    if (cH <= h0) {
      surfaceNormalAt(ts0, s, u, out);
      out.clearance = (cH - h0) * out.nh - radiusM;
      return;
    }

    out.clearance = footH - h0;
    out.ns = 0;
    out.nu = 0;
    out.nh = 1;
    if (radiusM <= 0) return;

    const rSq = radiusM * radiusM;

    const refineDirection = (upS: number, upU: number, dMax: number): void => {
      const step = dMax * 0.25;
      let winIdx = 0;
      let winClr = footH - h0;
      for (let i = 1; i <= 4; i++) {
        const clr = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, step * i, out);
        if (clr < winClr) {
          winClr = clr;
          winIdx = i;
        }
      }

      // Golden-section refine around the best bracket so C0 corners track to sub-millimetre precision.
      let lo = Math.max(0, winIdx - 1) * step;
      let hi = Math.min(4, winIdx + 1) * step;
      const phi = 0.6180339887498949;
      let x1 = hi - phi * (hi - lo);
      let x2 = lo + phi * (hi - lo);
      let f1 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x1, out);
      let f2 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x2, out);
      for (let g = 0; g < 8; g++) {
        if (f1 < f2) {
          hi = x2;
          x2 = x1;
          f2 = f1;
          x1 = hi - phi * (hi - lo);
          f1 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x1, out);
        } else {
          lo = x1;
          x1 = x2;
          f1 = f2;
          x2 = lo + phi * (hi - lo);
          f2 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x2, out);
        }
      }
    };

    // Probe along local uphill gradient so tilted planes match exact tangent clearance
    // and convex corners roll smoothly without raising flat plateaus.
    surfaceNormalAt(ts0, s, u, slopeScratch);
    const dhds = slopeDhds;
    const dhdu = slopeDhdu;
    const gradSq = dhds * dhds + dhdu * dhdu;
    if (gradSq > 1e-6) {
      const gradLen = Math.sqrt(gradSq);
      const upS = dhds / gradLen;
      const upU = dhdu / gradLen;
      const dTan = radiusM * gradLen * slopeScratch.nh;
      const dMax = Math.min(radiusM * 0.99, Math.max(dTan + 0.08, radiusM * 0.65));
      evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, dTan, out);
      refineDirection(upS, upU, dMax);
    }

    // Check 8 points on both inner (0.7*r) and outer (r - 1e-4) capsule footprint rims to catch
    // sharp creases and vertical walls entering from outside the inner probe ring.
    const r = radiusM * 0.7;
    const rOuter = Math.max(0, radiusM - 1e-4);
    let bestUphillOx = 0;
    let bestUphillOy = 0;
    let hasUphillRim = false;
    let outerDirS = 0;
    let outerDirU = 0;
    let outerMaxZ = h0;
    let outerTriggered = false;
    for (let i = 0; i < RIM_DIRS.length; i++) {
      const dir = RIM_DIRS[i] as readonly [number, number];
      const ox = dir[0] * r;
      const oy = dir[1] * r;
      const hr = evalHeight(ts0, s + ox, u + oy);
      const prevClr = out.clearance;
      considerHemispherePoint(ox, oy, hr, cH, radiusM, rSq, out);
      if (hr > h0 + 1e-4 && out.clearance <= prevClr) {
        bestUphillOx = ox;
        bestUphillOy = oy;
        hasUphillRim = true;
      }
      if (rOuter > r) {
        const odx = dir[0] * rOuter;
        const ody = dir[1] * rOuter;
        const ohr = evalHeight(ts0, s + odx, u + ody);
        const prevOuter = out.clearance;
        considerHemispherePoint(odx, ody, ohr, cH, radiusM, rSq, out);
        if ((out.clearance < prevOuter || (gradSq <= 1e-6 && ohr > h0 + 1e-4)) && ohr > outerMaxZ) {
          outerMaxZ = ohr;
          outerDirS = dir[0];
          outerDirU = dir[1];
          outerTriggered = true;
        }
      }
    }
    if (outerTriggered) {
      refineDirection(outerDirS, outerDirU, rOuter);
    }
    if (hasUphillRim) {
      // Sample the local uphill slope tangent at an uphill rim contact so concave folds
      // (such as flat ground meeting a 60-degree ramp) resolve against the steep ramp face.
      surfaceNormalAt(ts0, s + bestUphillOx, u + bestUphillOy, slopeScratch);
      const rds = slopeDhds;
      const rdu = slopeDhdu;
      const rGradSq = rds * rds + rdu * rdu;
      if (rGradSq > 1e-4) {
        const rLen = Math.sqrt(rGradSq);
        const rDTan = radiusM * rLen * slopeScratch.nh;
        const tx = (rds / rLen) * rDTan;
        const ty = (rdu / rLen) * rDTan;
        considerHemispherePoint(tx, ty, evalHeight(ts0, s + tx, u + ty), cH, radiusM, rSq, out);
      }
    }
  }

  function posAt(from: RingPos, ds: number, du: number, dh: number, t: number, out: RingPos): void {
    out.ts0 = from.ts0;
    out.s = from.s + ds * t;
    out.u = from.u + du * t;
    out.h = from.h + dh * t;
    wrapPos(out, circumferenceM);
  }

  return {
    heightAt(ts0: number, s: number, u: number): number {
      return evalHeight(ts0, s, u);
    },
    sweepCapsule(from: RingPos, to: RingPos, radiusM: number): CapsuleHit {
      if (
        !hasRing ||
        !isFiniteRingPos(from) ||
        !isFiniteRingPos(to) ||
        !Number.isFinite(radiusM) ||
        radiusM <= 0
      ) {
        return { pos: wrapOrSanitise(to, circumferenceM) };
      }
      const ds = wrapPlayerDeltaS(from, to, circumferenceM);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const dist = Math.hypot(ds, du, dh);

      if (!Number.isFinite(dist) || dist * dist < MIN_STEP_SQ) {
        const copy: RingPos = { ts0: to.ts0, s: to.s, u: to.u, h: to.h };
        return { pos: hasRing ? wrapPos(copy, circumferenceM) : copy };
      }

      evalClearance(from.ts0, from.s, from.u, from.h, radiusM, clr0);
      const gap0 = clr0.clearance;
      const dot0 = ds * clr0.ns + du * clr0.nu + dh * clr0.nh;

      // Already penetrating or touching and moving inward.
      if (gap0 <= 1e-6 && dot0 < -1e-6) {
        // Lift onto the surface only for walkable floor contacts; never lift onto a vertical wall/cliff.
        const resolvedH =
          clr0.nh >= MIN_WALKABLE_NORMAL_H
            ? Math.max(from.h, from.h - clr0.clearance / clr0.nh)
            : from.h;
        return {
          pos: wrapPos({ ts0: from.ts0, s: from.s, u: from.u, h: resolvedH }, circumferenceM),
          hitNormal: [clr0.ns, clr0.nu, clr0.nh],
        };
      }

      resolvedStart.ts0 = from.ts0;
      resolvedStart.s = from.s;
      resolvedStart.u = from.u;
      resolvedStart.h = from.h;
      if (gap0 < -1e-6) {
        if (clr0.nh >= MIN_WALKABLE_NORMAL_H) {
          resolvedStart.h = from.h - gap0 / clr0.nh;
        } else {
          const push = -gap0;
          resolvedStart.s += push * clr0.ns;
          resolvedStart.u += push * clr0.nu;
          resolvedStart.h += push * clr0.nh;
          wrapPos(resolvedStart, circumferenceM);
        }
      }

      // March along the sweep in steps at most half the capsule radius so fast motion never tunnels,
      // capped at MAX_SWEEP_STEPS so pathological giant sweeps cannot hang the worker thread.
      const maxStep = Math.max(0.15, radiusM * 0.5);
      const rawSteps = Math.ceil(dist / maxStep);
      const steps =
        Number.isFinite(rawSteps) && rawSteps > 0
          ? Math.min(MAX_SWEEP_STEPS, rawSteps)
          : MAX_SWEEP_STEPS;
      let prevT = 0;

      for (let i = 1; i <= steps; i++) {
        const curT = i / steps;
        posAt(resolvedStart, ds, du, dh, curT, samplePos);
        evalClearance(samplePos.ts0, samplePos.s, samplePos.u, samplePos.h, radiusM, clr1);

        if (clr1.clearance < -1e-6) {
          // Binary search [prevT, curT] to find the first contact point (~10 um precision).
          let lo = prevT;
          let hi = curT;
          for (let b = 0; b < 14; b++) {
            const mid = 0.5 * (lo + hi);
            posAt(resolvedStart, ds, du, dh, mid, samplePos);
            evalClearance(samplePos.ts0, samplePos.s, samplePos.u, samplePos.h, radiusM, clrMid);
            if (clrMid.clearance < 0) {
              hi = mid;
              clr1.clearance = clrMid.clearance;
              clr1.ns = clrMid.ns;
              clr1.nu = clrMid.nu;
              clr1.nh = clrMid.nh;
            } else {
              lo = mid;
            }
          }
          // `lo` is the furthest non-penetrating point along the swept segment [from, to].
          // Preserve its interpolated height directly so wall/cliff contacts never lift onto the obstacle.
          posAt(resolvedStart, ds, du, dh, lo, samplePos);
          return {
            pos: {
              ts0: samplePos.ts0,
              s: samplePos.s,
              u: samplePos.u,
              h: samplePos.h,
            },
            hitNormal: [clr1.ns, clr1.nu, clr1.nh],
          };
        }
        prevT = curT;
      }

      if (gap0 < -1e-6) {
        posAt(resolvedStart, ds, du, dh, 1, samplePos);
        return { pos: { ...samplePos } };
      }
      const copy: RingPos = { ts0: to.ts0, s: to.s, u: to.u, h: to.h };
      return { pos: hasRing ? wrapPos(copy, circumferenceM) : copy };
    },
  };
}
