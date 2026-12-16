// WASM fast paths for flat-ground stepping and capsule slide resolution.
import type { Ground, RingPos } from '@arcward/core';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  type CapsuleState,
  EPS_SQ,
  localToRingPos,
  MAX_SLIDE_ITERS,
  MIN_WALKABLE_NORMAL_H,
  recordSlideChatter,
  ringPosToLocal,
  type StepSlideState,
  scratchFrom,
  scratchHitLocal,
  scratchTo,
} from './capsule-types.ts';
import { isFiniteRingPos } from './geom.ts';
import { invalidateCapsuleSupportCache } from './support-cache.ts';
import type { CapsuleWasmRuntime } from './wasm.ts';

/** Executes the zero-JS-sweep WASM fast path for registered flat ground when eligible. */
export function tryStepFlatWasm(
  state: CapsuleState,
  flatHeightM: number,
  rt: CapsuleWasmRuntime,
  origin: RingPos,
  circumferenceM: number,
  safeGravityG: number,
  wishS: number,
  wishU: number,
  jumpPressed: boolean,
  dtS: number,
): boolean {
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
        flatHeightM,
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
      return true;
    }
  } catch {
    // Fall through to pure TS path on WASM trap.
  }
  return false;
}

/** Runs the WASM-backed sweep-and-slide iteration loop and populates `ctx` for post-move snap. */
export function runWasmSlideStep(
  state: CapsuleState,
  ground: Ground,
  rt: CapsuleWasmRuntime,
  origin: RingPos,
  circumferenceM: number,
  g: number,
  wishS: number,
  wishU: number,
  jumpPressed: boolean,
  dtS: number,
  ctx: StepSlideState,
): void {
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
    const remS = sl[0] ?? 0;
    const remU = sl[1] ?? 0;
    const remH = sl[2] ?? 0;
    if (remS * remS + remU * remU + remH * remH < EPS_SQ) break;
    const curS = sl[3] ?? 0;
    const curU = sl[4] ?? 0;
    const curH = sl[5] ?? 0;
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
      (hitS - curS) * (hitS - curS) + (hitU - curU) * (hitU - curU) + (hitH - curH) * (hitH - curH);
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
      ctx.hitUnwalkable = true;
    }
    const remHorizSq = (sl[0] ?? 0) * (sl[0] ?? 0) + (sl[1] ?? 0) * (sl[1] ?? 0);
    if (
      recordSlideChatter(
        hitS,
        hitU,
        hitH,
        movedSq,
        ns,
        nu,
        nh,
        remHorizSq,
        i32[3] !== 0 && i32[4] === 0 && !ctx.hitUnwalkable,
      )
    ) {
      break;
    }
  }

  state.velS = f[7] ?? 0;
  state.velU = f[8] ?? 0;
  state.velH = f[9] ?? 0;
  ctx.remS = sl[0] ?? 0;
  ctx.remU = sl[1] ?? 0;
  ctx.remH = sl[2] ?? 0;
  ctx.curS = sl[3] ?? state.localS;
  ctx.curU = sl[4] ?? state.localU;
  ctx.curH = sl[5] ?? state.localH;
  ctx.landNs = sl[6] ?? 0;
  ctx.landNu = sl[7] ?? 0;
  ctx.landNh = sl[8] ?? 1;
  ctx.startS = sl[9] ?? state.localS;
  ctx.startU = sl[10] ?? state.localU;
  ctx.startedGrounded = i32[3] !== 0;
  ctx.jumped = i32[4] !== 0;
  ctx.landedWalkable = i32[5] !== 0;
  ctx.hitSteepSlope = (sl[11] ?? 0) !== 0;
}
