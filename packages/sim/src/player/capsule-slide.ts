// Pure-TS capsule kinematics, sweep-and-slide loop, bounded curb step-up,
// curved walkable terrain-conform, and post-move ground snap/probe resolution.
import {
  type Ground,
  MIN_SPIN_AXIS_CLEARANCE_M,
  type RingPos,
  type RotatingFrameAccel,
  rotatingFrameAcceleration,
} from '@arcward/core';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  type CapsuleState,
  EPS_SQ,
  GROUND_SNAP_EXTRA_M,
  isWalkableNormal,
  localToRingPos,
  MAX_FALL_SPEED_MPS,
  MAX_SLIDE_ITERS,
  MAX_WALKABLE_SLOPE_RAD,
  MIN_WALKABLE_NORMAL_H,
  maybeRebase,
  normaliseUnitNormal,
  recordSlideChatter,
  ringPosToLocal,
  SKIN_WIDTH_M,
  type SpinFrame,
  type StepSlideState,
  scratchFrom,
  scratchHitLocal,
  scratchNormal,
  scratchSlideTrack,
  scratchStepFrom,
  scratchStepLocal,
  scratchStepTo,
  scratchTo,
  trySetWalkableGround,
  WALL_NORMAL_MIN_H,
} from './capsule-types.ts';
import { isFiniteRingPos } from './geom.ts';

const scratchSpinRot1: RotatingFrameAccel = { aS: 0, aU: 0, aH: 0 };
const scratchSpinRot2: RotatingFrameAccel = { aS: 0, aU: 0, aH: 0 };

function integrateStepDisplacement(
  state: CapsuleState,
  origin: RingPos,
  g: number,
  wishS: number,
  wishU: number,
  jumpPressed: boolean,
  dtS: number,
  launchVelH: number,
  spin: SpinFrame | undefined,
  hasSpin: boolean,
  ctx: StepSlideState,
): void {
  if (jumpPressed && state.grounded) {
    state.velH = launchVelH;
    state.velS = wishS;
    state.velU = wishU;
    state.grounded = false;
    ctx.jumped = true;
  }
  ctx.startedGrounded = state.grounded;

  if (ctx.startedGrounded) {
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
      ctx.remS = rawS * scale;
      ctx.remU = rawU * scale;
      // Project uphill along the walkable slope, but keep downhill sweeps horizontal and let the
      // post-move ground snap follow descending terrain smoothly without diving into concave bowls
      // or catching on rounded cliff lips.
      ctx.remH = Math.max(0, rawH * scale);
    } else {
      ctx.remS = wishS * dtS;
      ctx.remU = wishU * dtS;
      ctx.remH = 0;
    }
    if (hasSpin && spin) {
      // The deck supports the radial load, but the same local speed spans
      // more hull arc at altitude, just as it does in free flight below.
      const h = origin.h + state.localH;
      ctx.remS *= spin.radiusM / Math.max(MIN_SPIN_AXIS_CLEARANCE_M, spin.radiusM - h);
    }
    return;
  }

  if (hasSpin && spin) {
    if (!ctx.jumped && !state.onSteepSlope && (wishS !== 0 || wishU !== 0)) {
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
    ctx.remS = 0.5 * (vS0 + nextVS) * dtS * arcScale;
    ctx.remU = state.velU * dtS;
    ctx.remH = 0.5 * (vH0 + nextVH) * dtS;
    state.velS = nextVS;
    state.velH = nextVH;
    return;
  }

  if (!state.onSteepSlope) {
    state.velS = wishS;
    state.velU = wishU;
  }
  // Exact constant-acceleration midpoint step: zero parabolic drift at 60 Hz.
  const nextVelH = Math.max(-MAX_FALL_SPEED_MPS, state.velH - g * dtS);
  const avgVelH = 0.5 * (state.velH + nextVelH);
  ctx.remS = state.velS * dtS;
  ctx.remU = state.velU * dtS;
  ctx.remH = avgVelH * dtS;
  state.velH = nextVelH;
}

function tryStepUpCurb(
  ground: Ground,
  origin: RingPos,
  circumferenceM: number,
  safeMaxStepM: number,
  ctx: StepSlideState,
): boolean {
  const preRemH = Math.hypot(ctx.remS, ctx.remU);
  if (preRemH <= 1e-5) return false;
  const dirS = ctx.remS / preRemH;
  const dirU = ctx.remU / preRemH;
  const stepHeadroom = safeMaxStepM + 0.02;
  localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH, circumferenceM, scratchStepFrom);
  localToRingPos(
    origin,
    ctx.curS,
    ctx.curU,
    ctx.curH + stepHeadroom,
    circumferenceM,
    scratchStepTo,
  );
  const upHit = ground.sweepCapsule(
    scratchStepFrom,
    scratchStepTo,
    CAPSULE_RADIUS_M,
    CAPSULE_HEIGHT_M,
  );
  if (!upHit || !isFiniteRingPos(upHit.pos)) return false;
  ringPosToLocal(origin, upHit.pos, circumferenceM, scratchStepLocal);
  const raisedH = upHit.hitNormal ? scratchStepLocal[2] - SKIN_WIDTH_M : scratchStepLocal[2];
  const availHeadroom = raisedH - ctx.curH;
  if (availHeadroom <= 0.02) return false;

  const fwdDist = Math.max(preRemH, CAPSULE_RADIUS_M * 0.45);
  localToRingPos(origin, ctx.curS, ctx.curU, raisedH, circumferenceM, scratchStepFrom);
  localToRingPos(
    origin,
    ctx.curS + dirS * fwdDist,
    ctx.curU + dirU * fwdDist,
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
  if (!fwdHit || !isFiniteRingPos(fwdHit.pos)) return false;
  ringPosToLocal(origin, fwdHit.pos, circumferenceM, scratchStepLocal);
  const fwdS = scratchStepLocal[0];
  const fwdU = scratchStepLocal[1];
  const fwdH = scratchStepLocal[2];
  const prog = (fwdS - ctx.curS) * dirS + (fwdU - ctx.curU) * dirU;
  if (prog <= 1e-3 || (fwdHit.hitNormal && prog < preRemH * 0.5)) return false;

  localToRingPos(origin, fwdS, fwdU, fwdH, circumferenceM, scratchStepFrom);
  localToRingPos(origin, fwdS, fwdU, ctx.curH - GROUND_SNAP_EXTRA_M, circumferenceM, scratchStepTo);
  const downHit = ground.sweepCapsule(
    scratchStepFrom,
    scratchStepTo,
    CAPSULE_RADIUS_M,
    CAPSULE_HEIGHT_M,
  );
  if (
    !downHit?.hitNormal ||
    !isFiniteRingPos(downHit.pos) ||
    !isWalkableNormal(downHit.hitNormal)
  ) {
    return false;
  }
  ringPosToLocal(origin, downHit.pos, circumferenceM, scratchStepLocal);
  const landS = scratchStepLocal[0];
  const landU = scratchStepLocal[1];
  const landH = scratchStepLocal[2];
  const rise = landH - ctx.curH;
  if (rise <= 1e-4 || rise > safeMaxStepM + 1e-3 || rise > availHeadroom) return false;

  ctx.curS = landS;
  ctx.curU = landU;
  ctx.curH = landH + SKIN_WIDTH_M;
  ctx.landedWalkable = true;
  ctx.landNs = scratchNormal[0];
  ctx.landNu = scratchNormal[1];
  ctx.landNh = scratchNormal[2];
  const leftover = Math.max(0, preRemH - prog);
  ctx.remS = dirS * leftover;
  ctx.remU = dirU * leftover;
  ctx.remH = 0;
  return true;
}

/** Runs pure-TS displacement integration and sweep-and-slide against `ground`. */
export function runTsSweepAndSlide(
  state: CapsuleState,
  ground: Ground,
  origin: RingPos,
  circumferenceM: number,
  g: number,
  wishS: number,
  wishU: number,
  jumpPressed: boolean,
  dtS: number,
  launchVelH: number,
  safeMaxStepM: number,
  spin: SpinFrame | undefined,
  hasSpin: boolean,
  ctx: StepSlideState,
): void {
  integrateStepDisplacement(
    state,
    origin,
    g,
    wishS,
    wishU,
    jumpPressed,
    dtS,
    launchVelH,
    spin,
    hasSpin,
    ctx,
  );

  ctx.curS = state.localS;
  ctx.curU = state.localU;
  ctx.curH = state.localH;
  ctx.startS = ctx.curS;
  ctx.startU = ctx.curU;
  ctx.startH = ctx.curH;

  // Sweep-and-slide loop against Ground.
  let steppedUpThisTick = false;
  for (let iter = 0; iter < MAX_SLIDE_ITERS; iter++) {
    if (ctx.remS * ctx.remS + ctx.remU * ctx.remU + ctx.remH * ctx.remH < EPS_SQ) break;

    localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH, circumferenceM, scratchFrom);
    localToRingPos(
      origin,
      ctx.curS + ctx.remS,
      ctx.curU + ctx.remU,
      ctx.curH + ctx.remH,
      circumferenceM,
      scratchTo,
    );
    const hit = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (!hit || !isFiniteRingPos(hit.pos)) break;
    ringPosToLocal(origin, hit.pos, circumferenceM, scratchHitLocal);
    const hitS = scratchHitLocal[0];
    const hitU = scratchHitLocal[1];
    const hitH = scratchHitLocal[2];

    if (!hit.hitNormal || !normaliseUnitNormal(hit.hitNormal, scratchNormal)) {
      ctx.curS = hitS;
      ctx.curU = hitU;
      ctx.curH = hitH;
      ctx.remS = 0;
      ctx.remU = 0;
      ctx.remH = 0;
      break;
    }
    const ns = scratchNormal[0];
    const nu = scratchNormal[1];
    const nh = scratchNormal[2];

    const movedS = hitS - ctx.curS;
    const movedU = hitU - ctx.curU;
    const movedH = hitH - ctx.curH;
    const movedSq = movedS * movedS + movedU * movedU + movedH * movedH;
    ctx.remS -= movedS;
    ctx.remU -= movedU;
    ctx.remH -= movedH;
    if (ctx.startedGrounded && ctx.remH < 0) ctx.remH = 0;
    const duplicateZeroHit = recordSlideChatter(
      hitS,
      hitU,
      hitH,
      movedSq,
      ns,
      nu,
      nh,
      ctx.remS * ctx.remS + ctx.remU * ctx.remU,
      ctx.startedGrounded && !ctx.jumped && !ctx.hitUnwalkable,
    );

    // Step slightly off the hit plane along its outward normal so the next sweep does not re-hit at t=0.
    // Never allow a ceiling/overhang normal (`nh < WALL_NORMAL_MIN_H`) to push a grounded capsule
    // downward below its starting floor elevation.
    ctx.curS = hitS + ns * SKIN_WIDTH_M;
    ctx.curU = hitU + nu * SKIN_WIDTH_M;
    ctx.curH =
      ctx.startedGrounded && !ctx.jumped && nh < WALL_NORMAL_MIN_H
        ? Math.max(ctx.startH, hitH)
        : hitH + nh * SKIN_WIDTH_M;

    if (nh >= MIN_WALKABLE_NORMAL_H) {
      // Walkable surface (<= 45 deg).
      if (!ctx.jumped || state.velH <= 0) {
        ctx.landedWalkable = true;
        ctx.landNs = ns;
        ctx.landNu = nu;
        ctx.landNh = nh;
        if (state.velH < 0) state.velH = 0;
      }
      // Slide remaining displacement smoothly along the walkable slope plane.
      const hRem = Math.hypot(ctx.remS, ctx.remU);
      if (ctx.startedGrounded && hRem > 1e-9) {
        // Keep moving along the walkable ramp at the remaining surface speed.
        const projH = -(ctx.remS * ns + ctx.remU * nu) / nh;
        const projLen = Math.hypot(ctx.remS, ctx.remU, projH);
        const remLen = Math.hypot(ctx.remS, ctx.remU, ctx.remH);
        const scale = projLen > 1e-12 ? remLen / projLen : 1;
        ctx.remS *= scale;
        ctx.remU *= scale;
        ctx.remH = Math.max(0, projH * scale);
      } else {
        const dot = ctx.remS * ns + ctx.remU * nu + ctx.remH * nh;
        if (dot < 0) {
          ctx.remS -= dot * ns;
          ctx.remU -= dot * nu;
          ctx.remH -= dot * nh;
        }
      }
    } else if (nh < WALL_NORMAL_MIN_H) {
      ctx.hitUnwalkable = true;
      // Ceiling or overhang: standard 3D slide and cancel upward velocity into ceiling.
      const dot = ctx.remS * ns + ctx.remU * nu + ctx.remH * nh;
      if (dot < 0) {
        ctx.remS -= dot * ns;
        ctx.remU -= dot * nu;
        ctx.remH -= dot * nh;
      }
      // Never allow ceiling/overhang deflection to drive a grounded player downward into the floor.
      if (ctx.startedGrounded && ctx.remH < 0) ctx.remH = 0;
      const vDot = state.velS * ns + state.velU * nu + state.velH * nh;
      if (vDot < 0) state.velH -= vDot * nh;
    } else {
      ctx.hitUnwalkable = true;
      // Steep slope (> 45 deg) or vertical wall:
      // Bounded step-up for grounded players over small curbs/terraces (strictly requiring
      // clear headroom and a walkable flat top <= 45 deg so steep ramps & cliffs never climb).
      if (ctx.startedGrounded && safeMaxStepM > 0 && !steppedUpThisTick) {
        if (tryStepUpCurb(ground, origin, circumferenceM, safeMaxStepM, ctx)) {
          steppedUpThisTick = true;
          continue;
        }
      }
      // 1. Remove any horizontal push INTO the steep face so the capsule can never climb it.
      const hLen = Math.hypot(ns, nu);
      if (hLen > 1e-6) {
        const wS = ns / hLen;
        const wU = nu / hLen;
        const hDot = ctx.remS * wS + ctx.remU * wU;
        if (hDot < 0) {
          ctx.remS -= hDot * wS;
          ctx.remU -= hDot * wU;
        }
        const vhDot = state.velS * wS + state.velU * wU;
        if (vhDot < 0) {
          state.velS -= vhDot * wS;
          state.velU -= vhDot * wU;
        }
      }
      if (ctx.startedGrounded) {
        // Never allow an unwalkable wall to push a grounded player upward.
        if (ctx.remH > 0) ctx.remH = 0;
      } else {
        // Airborne against a steep slope: allow gravity to slide downhill along the 3D surface.
        ctx.hitSteepSlope = true;
        const dot = ctx.remS * ns + ctx.remU * nu + ctx.remH * nh;
        if (dot < 0) {
          ctx.remS -= dot * ns;
          ctx.remU -= dot * nu;
          ctx.remH -= dot * nh;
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

/** Spends leftover horizontal travel over curved/creased walkable ground via bounded lift-sweep-drop. */
export function conformWalkableTerrain(
  ground: Ground,
  origin: RingPos,
  circumferenceM: number,
  ctx: StepSlideState,
): void {
  const remHoriz = Math.hypot(ctx.remS, ctx.remU);
  if (remHoriz <= 1e-4) return;
  const dirS = ctx.remS / remHoriz;
  const dirU = ctx.remU / remHoriz;
  const maxWalkTan = Math.tan(MAX_WALKABLE_SLOPE_RAD);
  const maxLift = Math.min(0.35, remHoriz * maxWalkTan + 0.08);
  localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH, circumferenceM, scratchStepFrom);
  localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH + maxLift, circumferenceM, scratchStepTo);
  const upHit = ground.sweepCapsule(
    scratchStepFrom,
    scratchStepTo,
    CAPSULE_RADIUS_M,
    CAPSULE_HEIGHT_M,
  );
  if (!upHit || !isFiniteRingPos(upHit.pos)) return;
  ringPosToLocal(origin, upHit.pos, circumferenceM, scratchStepLocal);
  const raisedH = upHit.hitNormal ? scratchStepLocal[2] - SKIN_WIDTH_M : scratchStepLocal[2];
  const availLift = raisedH - ctx.curH;
  if (availLift <= 1e-3) return;

  localToRingPos(origin, ctx.curS, ctx.curU, raisedH, circumferenceM, scratchStepFrom);
  localToRingPos(
    origin,
    ctx.curS + ctx.remS,
    ctx.curU + ctx.remU,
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
  if (!fwdHit || !isFiniteRingPos(fwdHit.pos)) return;
  ringPosToLocal(origin, fwdHit.pos, circumferenceM, scratchStepLocal);
  const fwdS = scratchStepLocal[0];
  const fwdU = scratchStepLocal[1];
  const fwdH = scratchStepLocal[2];
  const prog = (fwdS - ctx.curS) * dirS + (fwdU - ctx.curU) * dirU;
  if (prog <= 1e-4) return;

  localToRingPos(origin, fwdS, fwdU, fwdH, circumferenceM, scratchStepFrom);
  localToRingPos(
    origin,
    fwdS,
    fwdU,
    ctx.curH - (prog * maxWalkTan + GROUND_SNAP_EXTRA_M),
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
    !downHit?.hitNormal ||
    !isFiniteRingPos(downHit.pos) ||
    !isWalkableNormal(downHit.hitNormal)
  ) {
    return;
  }
  ringPosToLocal(origin, downHit.pos, circumferenceM, scratchStepLocal);
  const landS = scratchStepLocal[0];
  const landU = scratchStepLocal[1];
  const landH = scratchStepLocal[2];
  const rise = landH - ctx.curH;
  if (rise <= prog * maxWalkTan + 0.025 && rise <= availLift + 1e-3) {
    ctx.curS = landS;
    ctx.curU = landU;
    ctx.curH = landH + SKIN_WIDTH_M;
    ctx.landNs = scratchNormal[0];
    ctx.landNu = scratchNormal[1];
    ctx.landNh = scratchNormal[2];
  }
}

/** Finalises grounded/steep-slope state, performs downhill snap or short graze probe, and rebases. */
export function finishPostMoveGround(
  state: CapsuleState,
  ground: Ground,
  origin: RingPos,
  circumferenceM: number,
  ctx: StepSlideState,
): void {
  if (ctx.jumped) {
    state.grounded = false;
  } else if (ctx.landedWalkable) {
    state.grounded = true;
    state.groundNormal[0] = ctx.landNs;
    state.groundNormal[1] = ctx.landNu;
    state.groundNormal[2] = ctx.landNh;
    state.velH = 0;
  } else if (ctx.startedGrounded) {
    // Follow downhill walkable slopes smoothly without hopping into the air.
    const horizMoved = Math.hypot(ctx.curS - ctx.startS, ctx.curU - ctx.startU);
    const snapDist = horizMoved * Math.tan(MAX_WALKABLE_SLOPE_RAD) + GROUND_SNAP_EXTRA_M;
    localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH, circumferenceM, scratchFrom);
    localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH - snapDist, circumferenceM, scratchTo);
    const snap = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (trySetWalkableGround(state, snap)) {
      ringPosToLocal(origin, snap.pos, circumferenceM, scratchHitLocal);
      ctx.curH = scratchHitLocal[2] + SKIN_WIDTH_M;
      state.grounded = true;
      state.velH = 0;
    } else {
      state.grounded = false;
    }
  } else if (
    state.velH <= 0 &&
    !(
      scratchSlideTrack.hasHit &&
      !ctx.landedWalkable &&
      scratchSlideTrack.nh >= WALL_NORMAL_MIN_H &&
      scratchSlideTrack.nh < MIN_WALKABLE_NORMAL_H &&
      Math.hypot(
        ctx.curS - scratchSlideTrack.hitS,
        ctx.curU - scratchSlideTrack.hitU,
        ctx.curH - scratchSlideTrack.hitH,
      ) <= 2e-3
    )
  ) {
    // Short probe in case an airborne slide grazed right onto walkable ground.
    localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH, circumferenceM, scratchFrom);
    localToRingPos(origin, ctx.curS, ctx.curU, ctx.curH - 0.02, circumferenceM, scratchTo);
    const probe = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (trySetWalkableGround(state, probe)) {
      ringPosToLocal(origin, probe.pos, circumferenceM, scratchHitLocal);
      ctx.curH = scratchHitLocal[2] + SKIN_WIDTH_M;
      state.grounded = true;
      state.velH = 0;
    }
  }

  state.onSteepSlope = !state.grounded && ctx.hitSteepSlope;
  state.localS = ctx.curS;
  state.localU = ctx.curU;
  state.localH = ctx.curH;
  maybeRebase(state, circumferenceM);
}
