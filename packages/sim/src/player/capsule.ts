// Kinematic capsule controller and local-frame floating-origin physics (21, PR 8).
//
// Physics runs in a local frame (localS, localU, localH) around `origin: RingPos`,
// rebased whenever the player moves more than REBASE_DISTANCE_M (1 km) away, so contact
// maths never mixes tiny offsets with great-ring coordinates (~9.6e11 m, 21 rule 6).
import {
  type CapsuleHit,
  deltaPosS,
  type Ground,
  normalisePos,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { wrapPos } from '../core/pos.ts';

/** Standard Earth gravity (m/s^2); multiplied by RingSpec.gravityG on each ring. */
export const STANDARD_GRAVITY_MPS2 = 9.80665;
/** Default walk speed (21). */
export const WALK_SPEED_MPS = 1.4;
/** Default run speed (21). */
export const RUN_SPEED_MPS = 5.0;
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
/** First-person camera eye height above capsule feet (metres). */
export const EYE_HEIGHT_M = 1.65;
/** Terminal fall speed clamp (m/s). */
export const MAX_FALL_SPEED_MPS = 120;
/** Local physics frame rebase distance (21 rules 4 & 6: 1 km). */
export const REBASE_DISTANCE_M = 1000;

const SKIN_WIDTH_M = 1e-4;
const MAX_SLIDE_ITERS = 4;
const GROUND_PROBE_M = 0.08;
const GROUND_SNAP_EXTRA_M = 0.05;
const EPS_SQ = 1e-12;
const WALL_NORMAL_MIN_H = -0.01;
const MIN_STEP_SQ = 1e-14;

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

/** Converts a local-frame offset relative to `origin` into a normalised RingPos. */
export function localToRingPos(
  origin: RingPos,
  localS: number,
  localU: number,
  localH: number,
  circumferenceM: number,
  out: RingPos = { ts0: 0, s: 0, u: 0, h: 0 },
): RingPos {
  out.ts0 = origin.ts0;
  out.s = origin.s + localS;
  out.u = origin.u + localU;
  out.h = origin.h + localH;
  return wrapPos(out, circumferenceM);
}

/** Converts a RingPos into a local offset relative to `origin`, using deltaPosS (21 rule 3). */
export function ringPosToLocal(
  origin: RingPos,
  pos: RingPos,
  circumferenceM: number,
  out: [number, number, number],
): [number, number, number] {
  out[0] = deltaPosS(origin, pos, circumferenceM);
  out[1] = pos.u - origin.u;
  out[2] = pos.h - origin.h;
  return out;
}

/** Creates a fresh capsule state anchored at `footPos`. */
export function createCapsuleState(
  footPos: RingPos,
  circumferenceM: number,
  grounded = true,
): CapsuleState {
  const origin = wrapPos({ ...footPos }, circumferenceM);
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
  const p = wrapPos({ ...footPos }, circumferenceM);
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
}

/** True if a unit surface normal is within the walkable slope limit (<= 45 deg). */
export function isWalkableNormal(normal: readonly [number, number, number]): boolean {
  return normal[2] >= MIN_WALKABLE_NORMAL_H;
}

// Reusable scratch buffers so stepCapsule allocates zero objects on the hot path.
const scratchFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchHitLocal: [number, number, number] = [0, 0, 0];

/**
 * Advances the kinematic capsule one fixed tick (`dtS`) against `ground`.
 *
 * - Walk / run horizontal speed is supplied via `(moveS, moveU)` in m/s.
 * - Standing still on a walkable slope applies no sliding gravity (zero drift).
 * - Slopes steeper than 45 deg block uphill movement and slide laterally or downhill.
 * - Jump uses constant launch velocity so apex scales with `1 / gravityG`.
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
): void {
  if (!Number.isFinite(dtS) || dtS <= 0) return;
  const g = (Number.isFinite(gravityG) && gravityG > 0 ? gravityG : 1) * STANDARD_GRAVITY_MPS2;
  const origin = state.origin;

  let jumped = false;
  if (jumpPressed && state.grounded) {
    state.velH = JUMP_VELOCITY_MPS;
    state.grounded = false;
    jumped = true;
  }

  // Grounded and standing still: verify support straight down without applying gravity slide.
  if (state.grounded && !jumped && moveS === 0 && moveU === 0) {
    state.velS = 0;
    state.velU = 0;
    state.velH = 0;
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
    if (probe.hitNormal && isWalkableNormal(probe.hitNormal)) {
      ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
      // Only adjust vertically if the surface actually moved more than a tiny skin tolerance;
      // never move horizontally so standing on a walkable slope has strictly zero slide.
      const dh = scratchHitLocal[2] - state.localH;
      if (Math.abs(dh) > SKIN_WIDTH_M * 2) {
        state.localH = scratchHitLocal[2] + SKIN_WIDTH_M;
      }
      state.groundNormal[0] = probe.hitNormal[0];
      state.groundNormal[1] = probe.hitNormal[1];
      state.groundNormal[2] = probe.hitNormal[2];
      maybeRebase(state, circumferenceM);
      return;
    }
    // Support vanished or became too steep: transition to airborne and fall this tick.
    state.grounded = false;
  }

  let remS: number;
  let remU: number;
  let remH: number;
  const startedGrounded = state.grounded;

  if (startedGrounded) {
    state.onSteepSlope = false;
    state.velS = moveS;
    state.velU = moveU;
    state.velH = 0;
    const horizSpeed = Math.hypot(moveS, moveU);
    const stepLen = horizSpeed * dtS;
    const ns = state.groundNormal[0];
    const nu = state.groundNormal[1];
    const nh = state.groundNormal[2];
    if (nh >= MIN_WALKABLE_NORMAL_H && stepLen > 0) {
      // Project horizontal wish vector onto the walkable ground plane and preserve surface speed.
      const rawS = moveS * dtS;
      const rawU = moveU * dtS;
      const rawH = -(rawS * ns + rawU * nu) / nh;
      const slopeLen = Math.hypot(rawS, rawU, rawH);
      const scale = slopeLen > 1e-12 ? stepLen / slopeLen : 1;
      remS = rawS * scale;
      remU = rawU * scale;
      remH = rawH * scale;
    } else {
      remS = moveS * dtS;
      remU = moveU * dtS;
      remH = 0;
    }
  } else {
    if (!state.onSteepSlope) {
      state.velS = moveS;
      state.velU = moveU;
    }
    // Exact constant-acceleration midpoint step: zero parabolic drift at 60 Hz.
    const nextVelH = Math.max(-MAX_FALL_SPEED_MPS, state.velH - g * dtS);
    const avgVelH = 0.5 * (state.velH + nextVelH);
    remS = state.velS * dtS;
    remU = state.velU * dtS;
    remH = avgVelH * dtS;
    state.velH = nextVelH;
  }

  let curS = state.localS;
  let curU = state.localU;
  let curH = state.localH;
  const startS = curS;
  const startU = curU;

  let landedWalkable = false;
  let hitSteepSlope = false;
  let landNs = 0;
  let landNu = 0;
  let landNh = 1;

  // Sweep-and-slide loop against Ground.
  for (let iter = 0; iter < MAX_SLIDE_ITERS; iter++) {
    if (remS * remS + remU * remU + remH * remH < EPS_SQ) break;

    localToRingPos(origin, curS, curU, curH, circumferenceM, scratchFrom);
    localToRingPos(origin, curS + remS, curU + remU, curH + remH, circumferenceM, scratchTo);
    const hit = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    ringPosToLocal(origin, hit.pos, circumferenceM, scratchHitLocal);
    const hitS = scratchHitLocal[0];
    const hitU = scratchHitLocal[1];
    const hitH = scratchHitLocal[2];

    if (!hit.hitNormal) {
      curS = hitS;
      curU = hitU;
      curH = hitH;
      break;
    }

    // Normalise defensively in case a Ground implementation returns a slightly non-unit normal.
    const nLen = Math.hypot(hit.hitNormal[0], hit.hitNormal[1], hit.hitNormal[2]);
    if (nLen < 1e-9) {
      curS = hitS;
      curU = hitU;
      curH = hitH;
      break;
    }
    const ns = hit.hitNormal[0] / nLen;
    const nu = hit.hitNormal[1] / nLen;
    const nh = hit.hitNormal[2] / nLen;

    const movedS = hitS - curS;
    const movedU = hitU - curU;
    const movedH = hitH - curH;
    remS -= movedS;
    remU -= movedU;
    remH -= movedH;

    // Step slightly off the hit plane along its outward normal so the next sweep does not re-hit at t=0.
    curS = hitS + ns * SKIN_WIDTH_M;
    curU = hitU + nu * SKIN_WIDTH_M;
    curH = hitH + nh * SKIN_WIDTH_M;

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
        remH = projH * scale;
      } else {
        const dot = remS * ns + remU * nu + remH * nh;
        if (dot < 0) {
          remS -= dot * ns;
          remU -= dot * nu;
          remH -= dot * nh;
        }
      }
    } else if (nh < WALL_NORMAL_MIN_H) {
      // Ceiling or overhang: standard 3D slide and cancel upward velocity into ceiling.
      const dot = remS * ns + remU * nu + remH * nh;
      if (dot < 0) {
        remS -= dot * ns;
        remU -= dot * nu;
        remH -= dot * nh;
      }
      const vDot = state.velS * ns + state.velU * nu + state.velH * nh;
      if (vDot < 0) state.velH -= vDot * nh;
    } else {
      // Steep slope (> 45 deg) or vertical wall:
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
    if (snap.hitNormal && isWalkableNormal(snap.hitNormal)) {
      ringPosToLocal(origin, snap.pos, circumferenceM, scratchHitLocal);
      curH = scratchHitLocal[2] + SKIN_WIDTH_M;
      state.grounded = true;
      state.groundNormal[0] = snap.hitNormal[0];
      state.groundNormal[1] = snap.hitNormal[1];
      state.groundNormal[2] = snap.hitNormal[2];
      state.velH = 0;
    } else {
      state.grounded = false;
    }
  } else if (state.velH <= 0) {
    // Short probe in case an airborne slide grazed right onto walkable ground.
    localToRingPos(origin, curS, curU, curH, circumferenceM, scratchFrom);
    localToRingPos(origin, curS, curU, curH - 0.02, circumferenceM, scratchTo);
    const probe = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (probe.hitNormal && isWalkableNormal(probe.hitNormal)) {
      ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
      curH = scratchHitLocal[2] + SKIN_WIDTH_M;
      state.grounded = true;
      state.groundNormal[0] = probe.hitNormal[0];
      state.groundNormal[1] = probe.hitNormal[1];
      state.groundNormal[2] = probe.hitNormal[2];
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
    Math.abs(state.localS) > REBASE_DISTANCE_M ||
    Math.abs(state.localU) > REBASE_DISTANCE_M ||
    Math.abs(state.localH) > REBASE_DISTANCE_M
  ) {
    rebaseOrigin(state, circumferenceM);
  }
}

/**
 * Flat analytic stand-in `Ground` at constant `heightM` (default 0 m).
 * Used before `worldgen-terrain`'s `groundFor(ctx)` is wired and in unit tests.
 */
export function createFlatGround(circumferenceM: number, heightM = 0): Ground {
  const flatNormal: readonly [number, number, number] = [0, 0, 1];
  return {
    heightAt() {
      return heightM;
    },
    sweepCapsule(from: RingPos, to: RingPos): CapsuleHit {
      const ds = deltaPosS(from, to, circumferenceM);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const gap0 = from.h - heightM;
      const gap1 = to.h - heightM;

      if (gap0 >= -1e-6 && gap1 >= -1e-6) {
        return { pos: normalisePos({ ...to }, circumferenceM) };
      }
      if (gap0 < -1e-4 && dh > 0 && gap1 > 0) {
        return { pos: normalisePos({ ...to }, circumferenceM) };
      }
      if (gap0 <= 0 && dh <= 0) {
        return {
          pos: normalisePos({ ts0: from.ts0, s: from.s, u: from.u, h: heightM }, circumferenceM),
          hitNormal: flatNormal,
        };
      }
      const denom = gap0 - gap1;
      const t = denom > 1e-12 ? Math.max(0, Math.min(1, gap0 / denom)) : 0;
      return {
        pos: normalisePos(
          { ts0: from.ts0, s: from.s + ds * t, u: from.u + du * t, h: heightM },
          circumferenceM,
        ),
        hitNormal: flatNormal,
      };
    },
  };
}

/** Analytic height function for stand-in terrain (`ts0`, `s` in [0, 64), `u` in metres). */
export type HeightFn = (ts0: number, s: number, u: number) => number;

interface ClearanceSample {
  minFootH: number;
  ns: number;
  nu: number;
  nh: number;
}

const RIM_FRAC = 0.85;
const RIM_DROP_FRAC = 1 - Math.sqrt(1 - RIM_FRAC * RIM_FRAC);
const PLANAR_ERR_M = 2e-4;
const PLANAR_CURV_M = 2e-3;
const REFINE_ITERS = 6;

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

/**
 * Analytic height-field `Ground` stand-in implementing `heightAt` and `sweepCapsule`
 * against an arbitrary height function, wrapping cleanly across `s = 0`.
 */
export function createHeightFieldGround(heightFn: HeightFn, circumferenceM: number): Ground {
  const tiles = circumferenceM / TILE_BASE_M;
  const samplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const clr0: ClearanceSample = { minFootH: 0, ns: 0, nu: 0, nh: 1 };
  const clr1: ClearanceSample = { minFootH: 0, ns: 0, nu: 0, nh: 1 };
  const clrMid: ClearanceSample = { minFootH: 0, ns: 0, nu: 0, nh: 1 };

  function evalHeight(ts0: number, s: number, u: number): number {
    if (s >= 0 && s < TILE_BASE_M) return heightFn(ts0, s, u);
    const carry = Math.floor(s / TILE_BASE_M);
    let ns = s - carry * TILE_BASE_M;
    let nt = (ts0 + carry) % tiles;
    if (nt < 0) nt += tiles;
    if (ns >= TILE_BASE_M) {
      ns = 0;
      nt = (nt + 1) % tiles;
    } else if (ns < 0) {
      ns = 0;
    }
    return heightFn(nt, ns, u);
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
    if (radiusM <= 0) {
      surfaceNormalAt(ts0, s, u, out);
      out.minFootH = h0;
      return;
    }

    const r = radiusM;
    const r2 = r * r;
    const rimR = r * RIM_FRAC;
    const rimDrop = r * RIM_DROP_FRAC;

    let bestOx = 0;
    let bestOy = 0;
    let bestG = h0;
    let bestF = h0;

    let gPs = 0;
    let gMs = 0;
    let gPu = 0;
    let gMu = 0;
    for (let i = 0; i < RIM_DIRS.length; i++) {
      const dir = RIM_DIRS[i] as readonly [number, number];
      const ox = dir[0] * rimR;
      const oy = dir[1] * rimR;
      const gz = evalHeight(ts0, s + ox, u + oy);
      if (i === 0) gPs = gz;
      else if (i === 1) gMs = gz;
      else if (i === 2) gPu = gz;
      else if (i === 3) gMu = gz;
      const fz = gz - rimDrop;
      if (fz > bestF) {
        bestF = fz;
        bestG = gz;
        bestOx = ox;
        bestOy = oy;
      }
    }

    const invTwoRim = 0.5 / rimR;
    const dhds = (gPs - gMs) * invTwoRim;
    const dhdu = (gPu - gMu) * invTwoRim;
    const grad2 = dhds * dhds + dhdu * dhdu;
    const curvS = gPs + gMs - 2 * h0;
    const curvU = gPu + gMu - 2 * h0;

    let isPlanar =
      Math.abs(curvS) < PLANAR_CURV_M &&
      Math.abs(curvU) < PLANAR_CURV_M &&
      bestOx === 0 &&
      bestOy === 0;
    if (grad2 > 1e-10) {
      const nh0 = 1 / Math.sqrt(grad2 + 1);
      const oxP = r * dhds * nh0;
      const oyP = r * dhdu * nh0;
      const gP = evalHeight(ts0, s + oxP, u + oyP);
      const fP = gP - r * (1 - nh0);
      const fPlane = h0 + r * (1 / nh0 - 1);
      const planarMatch =
        Math.abs(fP - fPlane) < PLANAR_ERR_M &&
        Math.abs(curvS) < PLANAR_CURV_M &&
        Math.abs(curvU) < PLANAR_CURV_M;
      if (fP >= bestF - 1e-6) {
        bestF = fP;
        bestG = gP;
        bestOx = oxP;
        bestOy = oyP;
        isPlanar = planarMatch;
      } else {
        isPlanar = false;
      }
    }

    if (!isPlanar) {
      let ax = 1;
      let ay = 0;
      if (grad2 > 1e-10) {
        const invGrad = 1 / Math.sqrt(grad2);
        ax = dhds * invGrad;
        ay = dhdu * invGrad;
      }
      let step = r * 0.25;
      for (let iter = 0; iter < REFINE_ITERS; iter++) {
        const baseOx = bestOx;
        const baseOy = bestOy;
        for (let d = 0; d < 4; d++) {
          let cx: number;
          let cy: number;
          if (d === 0) {
            cx = baseOx + step * ax;
            cy = baseOy + step * ay;
          } else if (d === 1) {
            cx = baseOx - step * ax;
            cy = baseOy - step * ay;
          } else if (d === 2) {
            cx = baseOx - step * ay;
            cy = baseOy + step * ax;
          } else {
            cx = baseOx + step * ay;
            cy = baseOy - step * ax;
          }
          let d2 = cx * cx + cy * cy;
          if (d2 > r2) {
            const scale = r / Math.sqrt(d2);
            cx *= scale;
            cy *= scale;
            d2 = r2;
          }
          const gz = evalHeight(ts0, s + cx, u + cy);
          const fz = gz - (r - Math.sqrt(Math.max(0, r2 - d2)));
          if (fz > bestF) {
            bestF = fz;
            bestG = gz;
            bestOx = cx;
            bestOy = cy;
          }
        }
        step *= 0.5;
      }
    }

    const d2 = bestOx * bestOx + bestOy * bestOy;
    const dist = Math.sqrt(d2);
    out.minFootH = bestF;

    if (h0 <= footH + r && bestG > footH + r && dist > 1e-6) {
      // Contact is on the cylindrical side above the lower hemisphere: vertical wall normal.
      const invD = 1 / dist;
      out.ns = -bestOx * invD;
      out.nu = -bestOy * invD;
      out.nh = 0;
      return;
    }

    const invR = 1 / r;
    out.ns = -bestOx * invR;
    out.nu = -bestOy * invR;
    out.nh = Math.sqrt(Math.max(0, r2 - d2)) * invR;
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
      const ds = deltaPosS(from, to, circumferenceM);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const dist = Math.hypot(ds, du, dh);

      if (dist * dist < MIN_STEP_SQ) {
        return { pos: normalisePos({ ...to }, circumferenceM) };
      }

      evalClearance(from.ts0, from.s, from.u, from.h, radiusM, clr0);
      const gap0 = from.h - clr0.minFootH;
      const dot0 = ds * clr0.ns + du * clr0.nu + dh * clr0.nh;

      // Pure vertical sweep: horizontal position never changes, so minFootH is fixed.
      if (ds === 0 && du === 0) {
        if (dh > 0) {
          return { pos: normalisePos({ ...to }, circumferenceM) };
        }
        if (gap0 <= 1e-6) {
          const resolvedH =
            clr0.nh >= MIN_WALKABLE_NORMAL_H ? Math.max(from.h, clr0.minFootH) : from.h;
          return {
            pos: normalisePos(
              { ts0: from.ts0, s: from.s, u: from.u, h: resolvedH },
              circumferenceM,
            ),
            hitNormal: [clr0.ns, clr0.nu, clr0.nh],
          };
        }
        if (to.h < clr0.minFootH - 1e-6) {
          if (clr0.nh < 0.05) {
            evalClearance(from.ts0, from.s, from.u, clr0.minFootH, radiusM, clr0);
          }
          return {
            pos: normalisePos(
              { ts0: from.ts0, s: from.s, u: from.u, h: clr0.minFootH },
              circumferenceM,
            ),
            hitNormal: [clr0.ns, clr0.nu, clr0.nh],
          };
        }
        return { pos: normalisePos({ ...to }, circumferenceM) };
      }

      // Already penetrating or touching and moving inward.
      if (gap0 <= 1e-6 && dot0 < -1e-6) {
        // Lift onto the surface only for walkable floor contacts; never lift onto a vertical wall/cliff.
        const resolvedH =
          clr0.nh >= MIN_WALKABLE_NORMAL_H ? Math.max(from.h, clr0.minFootH) : from.h;
        return {
          pos: normalisePos({ ts0: from.ts0, s: from.s, u: from.u, h: resolvedH }, circumferenceM),
          hitNormal: [clr0.ns, clr0.nu, clr0.nh],
        };
      }

      // March along the sweep in steps at most half the capsule radius so fast motion never tunnels.
      const maxStep = Math.max(0.15, radiusM * 0.5);
      const steps = Math.max(1, Math.ceil(dist / maxStep));
      let prevT = 0;

      for (let i = 1; i <= steps; i++) {
        const curT = i / steps;
        posAt(from, ds, du, dh, curT, samplePos);
        evalClearance(samplePos.ts0, samplePos.s, samplePos.u, samplePos.h, radiusM, clr1);
        const gap = samplePos.h - clr1.minFootH;

        if (gap < -1e-6) {
          // Binary search [prevT, curT] to find the first contact point (~10 um precision).
          let lo = prevT;
          let hi = curT;
          for (let b = 0; b < 14; b++) {
            const mid = 0.5 * (lo + hi);
            posAt(from, ds, du, dh, mid, samplePos);
            evalClearance(samplePos.ts0, samplePos.s, samplePos.u, samplePos.h, radiusM, clrMid);
            if (samplePos.h - clrMid.minFootH < 0) {
              hi = mid;
              clr1.minFootH = clrMid.minFootH;
              clr1.ns = clrMid.ns;
              clr1.nu = clrMid.nu;
              clr1.nh = clrMid.nh;
            } else {
              lo = mid;
            }
          }
          // `lo` is the furthest non-penetrating point along the swept segment [from, to].
          // Preserve its interpolated height directly so wall/cliff contacts never lift onto the obstacle.
          posAt(from, ds, du, dh, lo, samplePos);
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

      return { pos: normalisePos({ ...to }, circumferenceM) };
    },
  };
}
