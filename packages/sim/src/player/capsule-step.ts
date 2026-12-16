// Main fixed-tick capsule step orchestration and support-cache query hook.
import type { Ground } from '@arcward/core';
import {
  conformWalkableTerrain,
  finishPostMoveGround,
  runTsSweepAndSlide,
} from './capsule-slide.ts';
import {
  type CapsuleState,
  JUMP_VELOCITY_MPS,
  MAX_CAPSULE_STEP_HEIGHT_M,
  type SpinFrame,
  scratchFrom,
  scratchHitLocal,
  scratchSlideState,
  scratchSlideTrack,
  scratchTo,
  stationaryCapsuleOps,
} from './capsule-types.ts';
import { runWasmSlideStep, tryStepFlatWasm } from './capsule-wasm.ts';
import {
  flatGroundMeta,
  isFiniteRingPos,
  isValidCircumference,
  STANDARD_GRAVITY_MPS2,
} from './geom.ts';
import { invalidateCapsuleSupportCache, stepStationaryGrounded } from './support-cache.ts';
import { getCapsuleWasmRuntime } from './wasm.ts';

let lastStepUsedSupportCache = false;

/** True when the most recent `stepCapsule` call reused the stationary grounded support cache. */
export function didLastStepUseSupportCache(): boolean {
  return lastStepUsedSupportCache;
}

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
  if (
    rt &&
    flatMeta &&
    flatMeta.sweepFn === ground.sweepCapsule &&
    tryStepFlatWasm(
      state,
      flatMeta.heightM,
      rt,
      origin,
      circumferenceM,
      safeGravityG,
      wishS,
      wishU,
      jumpPressed,
      dtS,
    )
  ) {
    return;
  }

  // Grounded and standing still: verify support straight down without applying gravity slide.
  if (state.grounded && !jumpPressed && wishS === 0 && wishU === 0) {
    const outcome = stepStationaryGrounded(
      state,
      ground,
      circumferenceM,
      safeGravityG,
      hasSpin && spin ? spin.radiusM : 0,
      hasSpin && spin ? spin.omegaRadS : 0,
      allowSupportCache,
      scratchFrom,
      scratchTo,
      scratchHitLocal,
      stationaryCapsuleOps,
    );
    if (outcome !== 'lost') {
      lastStepUsedSupportCache = outcome === 'hit';
      return;
    }
  } else {
    invalidateCapsuleSupportCache(state);
  }

  const ctx = scratchSlideState;
  ctx.remS = 0;
  ctx.remU = 0;
  ctx.remH = 0;
  ctx.jumped = false;
  ctx.startedGrounded = state.grounded;
  ctx.curS = state.localS;
  ctx.curU = state.localU;
  ctx.curH = state.localH;
  ctx.startS = state.localS;
  ctx.startU = state.localU;
  ctx.startH = state.localH;
  ctx.landedWalkable = false;
  ctx.hitSteepSlope = false;
  ctx.hitUnwalkable = false;
  ctx.landNs = 0;
  ctx.landNu = 0;
  ctx.landNh = 1;

  scratchSlideTrack.hasHit = state.grounded && !jumpPressed;
  scratchSlideTrack.prevSmallMoved = scratchSlideTrack.hasHit;
  scratchSlideTrack.ns = state.groundNormal[0];
  scratchSlideTrack.nu = state.groundNormal[1];
  scratchSlideTrack.nh = state.groundNormal[2];

  const useWasmSlide = rt !== null && !(safeMaxStepM > 0 && state.grounded && !jumpPressed);
  if (useWasmSlide && rt) {
    runWasmSlideStep(
      state,
      ground,
      rt,
      origin,
      circumferenceM,
      g,
      wishS,
      wishU,
      jumpPressed,
      dtS,
      ctx,
    );
  } else {
    runTsSweepAndSlide(
      state,
      ground,
      origin,
      circumferenceM,
      g,
      wishS,
      wishU,
      jumpPressed,
      dtS,
      launchVelH,
      safeMaxStepM,
      spin,
      hasSpin,
      ctx,
    );
  }

  // Grounded walkable terrain-conform: when walking across curved or creased walkable ground
  // (valleys, hollows, bumps, ridged-noise folds), straight tangent chords can exhaust
  // MAX_SLIDE_ITERS against walkable faces leaving unspent horizontal travel. Perform a bounded
  // lift -> horizontal sweep -> drop that respects ceilings and strictly enforces <= 45 deg slopes.
  if (ctx.startedGrounded && !ctx.jumped && ctx.landedWalkable && !ctx.hitUnwalkable) {
    conformWalkableTerrain(ground, origin, circumferenceM, ctx);
  }

  finishPostMoveGround(state, ground, origin, circumferenceM, ctx);
}
