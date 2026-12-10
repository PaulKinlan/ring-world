// The controller's water hook (task `sim-water`, 21 and 35): how depth changes movement.
//
// - Depth over the bed under 0.4 m: walk as on land.
// - 0.4 m to 1.4 m: wade. Speed scales down with depth, and the current pushes the player,
//   more the deeper it is (full flow at swimming depth, so nothing jumps at the switch).
// - Deeper: swim. Buoyant at the surface (eyes just above it), jump rises, crouch dives,
//   and the flow carries the player at its own speed. Landing in deep water from any
//   height is a splash, never a fall.
//
// The player system (`player/system.ts`) calls `waterStep` before `stepCapsule` each walk
// tick; fly mode and scripted paths never reach it.
import type { Ground, RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { World } from '../core/types.ts';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  type CapsuleState,
  isFiniteRingPos,
  isValidCircumference,
  localToRingPos,
  REBASE_DISTANCE_M,
  RUN_SPEED_MPS,
  rebaseOrigin,
  ringPosToLocal,
  WALK_SPEED_MPS,
} from '../player/capsule.ts';
import { getWaterState, waterEnabled } from './state.ts';
import { getWaterWasmRuntime } from './wasm/index.ts';

/** Below this depth over the bed the player walks as on land (task spec). */
export const WADE_DEPTH_M = 0.4;
/** Above this depth over the bed the player swims (task spec). */
export const SWIM_DEPTH_M = 1.4;
/** A swimmer stands up again only below this depth, so the switch does not flicker at 1.4 m. */
export const SWIM_EXIT_DEPTH_M = 1.25;
/** Land speed is multiplied by this at swimming depth when wading (1 at 0.4 m). */
export const WADE_SLOWEST_FACTOR = 0.4;
/** Swim speeds through still water (21: 1 m/s; run held: faster). */
export const SWIM_SPEED_MPS = 1.0;
export const SWIM_RUN_SPEED_MPS = 1.8;
/** Speed of rising (jump held) and diving (crouch held). */
export const SWIM_VERTICAL_MPS = 1.2;
/** Where a resting swimmer floats: feet this far under the surface (eyes 0.3 m above it). */
export const FLOAT_FEET_DEPTH_M = 1.35;
/** Rising stops with the feet this far under the surface (head and shoulders out). */
const RISE_MIN_FEET_DEPTH_M = 1.1;
/** Pull toward the floating height, 1/s. */
const BUOYANCY_GAIN_PER_S = 2;
/** How fast vertical speed settles to its target in water, 1/s (a fall stops in ~0.3 s). */
const WATER_DRAG_PER_S = 8;
/** Name of the obs counter of ticks spent swimming (for the bench scenes). */
export const SIM_WATER_METRIC = 'sim.water';

const SKIN_M = 1e-4;
const SWIM_SLIDE_ITERS = 4;

/** The movement the player system computed for this tick, changed in place by `waterStep`. */
export interface WaterMove {
  /** Wished horizontal velocity, m/s (walk or run speed). */
  moveS: number;
  moveU: number;
  run: boolean;
  /** Jump held this tick (rises when swimming). */
  rise: boolean;
  /** Crouch held this tick (dives when swimming). */
  dive: boolean;
}

/** Linear 0..1 from the wading depth to the swimming depth. */
export function wadeFraction(depthM: number): number {
  if (!Number.isFinite(depthM)) return 0;
  const f = (depthM - WADE_DEPTH_M) / (SWIM_DEPTH_M - WADE_DEPTH_M);
  return Math.min(1, Math.max(0, f));
}

/** The land-speed multiplier when wading at `depthM` over the bed. */
export function wadeSpeedFactor(depthM: number): number {
  return 1 - (1 - WADE_SLOWEST_FACTOR) * wadeFraction(depthM);
}

const scratchFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchLocal: [number, number, number] = [0, 0, 0];

function isFiniteCapsulePos(capsule: CapsuleState | null | undefined): capsule is CapsuleState {
  return (
    capsule != null &&
    isFiniteRingPos(capsule.origin) &&
    Number.isFinite(capsule.localS) &&
    Number.isFinite(capsule.localU) &&
    Number.isFinite(capsule.localH)
  );
}

/**
 * Applies the water at the player to this tick's movement. Returns true when the player
 * swam this tick (the capsule has been moved: do not call `stepCapsule`); otherwise `move`
 * may have been slowed and pushed by the current, for `stepCapsule` to use.
 */
export function waterStep(
  world: World,
  capsule: CapsuleState,
  ground: Ground,
  circumferenceM: number,
  move: WaterMove,
  dtS: number,
): boolean {
  if (
    !world ||
    !move ||
    !ground ||
    !waterEnabled(world) ||
    !isValidCircumference(circumferenceM) ||
    !Number.isFinite(dtS) ||
    dtS <= 0
  ) {
    return false;
  }
  const state = getWaterState(world);
  if (
    state.kind === 'none' ||
    !Number.isFinite(state.surfaceM) ||
    !Number.isFinite(state.depthM) ||
    state.depthM <= 0 ||
    !isFiniteCapsulePos(capsule)
  ) {
    state.feetDepthM = 0;
    state.mode = 'dry';
    return false;
  }

  const flowS = Number.isFinite(state.flowS) ? state.flowS : 0;
  const flowU = Number.isFinite(state.flowU) ? state.flowU : 0;
  const footH = capsule.origin.h + capsule.localH;
  if (!Number.isFinite(footH)) {
    state.feetDepthM = 0;
    state.mode = 'dry';
    return false;
  }
  const feetDepth = state.surfaceM - footH;
  state.feetDepthM = Number.isFinite(feetDepth) ? Math.max(0, feetDepth) : 0;
  const depth = state.depthM;

  // Feet must be in the water either way: a swimmer teleported (or thrown) above deep water
  // falls under gravity until they land in it, not under water drag in mid-air.
  const swim =
    feetDepth > 0 && (state.mode === 'swim' ? depth >= SWIM_EXIT_DEPTH_M : depth > SWIM_DEPTH_M);

  if (swim) {
    state.mode = 'swim';
    // Cap land run/strider wish speeds (e.g. `?flags=traversal-feel` 9.0–11.7 m/s) to `landSpeed`
    // so `stepSwim` stays strictly bounded to `SWIM_RUN_SPEED_MPS` / `SWIM_SPEED_MPS` while
    // keeping `stepSwim` bit-exact with `water-kernel.wasm` & `stepFlatSwimBatch`.
    const maxLandWish = move.run ? RUN_SPEED_MPS : WALK_SPEED_MPS;
    const wishS = Number.isFinite(move.moveS) ? move.moveS : 0;
    const wishU = Number.isFinite(move.moveU) ? move.moveU : 0;
    const wishMag = Math.hypot(wishS, wishU);
    if (wishMag > maxLandWish && wishMag > 0) {
      const scale = maxLandWish / wishMag;
      move.moveS = wishS * scale;
      move.moveU = wishU * scale;
    }
    stepSwim(capsule, ground, circumferenceM, state.surfaceM, flowS, flowU, move, dtS);
    const nextFootH = capsule.origin.h + capsule.localH;
    const nextFeetDepth = Number.isFinite(nextFootH) ? state.surfaceM - nextFootH : 0;
    state.feetDepthM = Number.isFinite(nextFeetDepth) ? Math.max(0, nextFeetDepth) : 0;
    try {
      obs.count(SIM_WATER_METRIC, 1);
    } catch {
      // Never let telemetry counters break sim physics.
    }
    return true;
  }

  if (state.mode === 'swim') {
    // Standing up out of a swim: drop onto the bed from wherever the float left the feet.
    capsule.grounded = false;
    capsule.onSteepSlope = false;
    capsule.velS = 0;
    capsule.velU = 0;
    if (capsule.velH > 0) capsule.velH = 0;
    liftAboveGround(capsule, ground, circumferenceM);
  }

  if (depth < WADE_DEPTH_M || feetDepth <= 0) {
    state.mode = 'walk';
    return false;
  }

  state.mode = 'wade';
  const k = wadeSpeedFactor(depth);
  const f = wadeFraction(depth);
  const safeMoveS = Number.isFinite(move.moveS) ? move.moveS : 0;
  const safeMoveU = Number.isFinite(move.moveU) ? move.moveU : 0;
  const nextMoveS = safeMoveS * k + flowS * f;
  const nextMoveU = safeMoveU * k + flowU * f;
  move.moveS = Number.isFinite(nextMoveS) ? nextMoveS : 0;
  move.moveU = Number.isFinite(nextMoveU) ? nextMoveU : 0;
  return false;
}

/** Keeps the feet on or above the ground under them (never inside the bed). */
function liftAboveGround(capsule: CapsuleState, ground: Ground, circumferenceM: number): void {
  localToRingPos(
    capsule.origin,
    capsule.localS,
    capsule.localU,
    capsule.localH,
    circumferenceM,
    scratchFrom,
  );
  let bedH = Number.NaN;
  try {
    bedH = ground.heightAt(scratchFrom.ts0, scratchFrom.s, scratchFrom.u);
  } catch {
    return;
  }
  const footH = capsule.origin.h + capsule.localH;
  if (Number.isFinite(bedH) && Number.isFinite(footH) && footH < bedH + SKIN_M) {
    const nextLocalH = bedH + SKIN_M - capsule.origin.h;
    if (Number.isFinite(nextLocalH)) capsule.localH = nextLocalH;
  }
}

/** One tick of swimming: buoyancy, rise and dive, stroke and current, against the ground. */
export function stepSwim(
  capsule: CapsuleState,
  ground: Ground,
  circumferenceM: number,
  surfaceM: number,
  flowS: number,
  flowU: number,
  move: WaterMove,
  dtS: number,
): void {
  if (
    !ground ||
    !move ||
    !isValidCircumference(circumferenceM) ||
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(surfaceM) ||
    !isFiniteCapsulePos(capsule)
  ) {
    return;
  }
  capsule.grounded = false;
  capsule.onSteepSlope = false;

  const landSpeed = move.run ? RUN_SPEED_MPS : WALK_SPEED_MPS;
  const swimSpeed = move.run ? SWIM_RUN_SPEED_MPS : SWIM_SPEED_MPS;
  const k = swimSpeed / landSpeed;
  const safeMoveS = Number.isFinite(move.moveS) ? move.moveS : 0;
  const safeMoveU = Number.isFinite(move.moveU) ? move.moveU : 0;
  const safeFlowS = Number.isFinite(flowS) ? flowS : 0;
  const safeFlowU = Number.isFinite(flowU) ? flowU : 0;
  const rawVelS = safeMoveS * k + safeFlowS;
  const rawVelU = safeMoveU * k + safeFlowU;
  capsule.velS = Number.isFinite(rawVelS) ? rawVelS : 0;
  capsule.velU = Number.isFinite(rawVelU) ? rawVelU : 0;
  if (!Number.isFinite(capsule.velH)) capsule.velH = 0;

  const footH = capsule.origin.h + capsule.localH;
  if (!Number.isFinite(footH)) return;
  const o = capsule.origin;
  const actionFlag = move.dive && !move.rise ? 2 : move.rise && !move.dive ? 1 : 0;

  const rt = getWaterWasmRuntime();
  if (rt) {
    const f = rt.stF64;
    f[0] = o.ts0;
    f[1] = o.s;
    f[2] = o.u;
    f[3] = o.h;
    f[4] = capsule.localS;
    f[5] = capsule.localU;
    f[6] = capsule.localH;
    f[7] = capsule.velS;
    f[8] = capsule.velU;
    f[9] = capsule.velH;
    rt.exports.beginSwimStep(
      surfaceM,
      safeFlowS,
      safeFlowU,
      safeMoveS,
      safeMoveU,
      k,
      actionFlag,
      dtS,
    );
    capsule.velS = Number.isFinite(f[7]) ? (f[7] as number) : 0;
    capsule.velU = Number.isFinite(f[8]) ? (f[8] as number) : 0;
    capsule.velH = Number.isFinite(f[9]) ? (f[9] as number) : 0;
    let remS = Number.isFinite(f[10]) ? (f[10] as number) : 0;
    let remU = Number.isFinite(f[11]) ? (f[11] as number) : 0;
    let remH = Number.isFinite(f[12]) ? (f[12] as number) : 0;
    f[10] = remS;
    f[11] = remU;
    f[12] = remH;
    for (let iter = 0; iter < SWIM_SLIDE_ITERS; iter++) {
      if (remS * remS + remU * remU + remH * remH < 1e-12) break;
      localToRingPos(
        o,
        capsule.localS,
        capsule.localU,
        capsule.localH,
        circumferenceM,
        scratchFrom,
      );
      localToRingPos(
        o,
        capsule.localS + remS,
        capsule.localU + remU,
        capsule.localH + remH,
        circumferenceM,
        scratchTo,
      );
      let hit: ReturnType<Ground['sweepCapsule']> | null = null;
      try {
        hit = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
      } catch {
        break;
      }
      if (!hit || !isFiniteRingPos(hit.pos)) {
        break;
      }
      ringPosToLocal(o, hit.pos, circumferenceM, scratchLocal);
      if (
        !Number.isFinite(scratchLocal[0]) ||
        !Number.isFinite(scratchLocal[1]) ||
        !Number.isFinite(scratchLocal[2])
      ) {
        break;
      }
      const n = hit.hitNormal;
      const hasNorm = n && n.length >= 3 ? 1 : 0;
      const keep = rt.exports.resolveSwimHit(
        scratchLocal[0],
        scratchLocal[1],
        scratchLocal[2],
        hasNorm ? (n?.[0] ?? 0) : 0,
        hasNorm ? (n?.[1] ?? 0) : 0,
        hasNorm ? (n?.[2] ?? 0) : 0,
        hasNorm,
      );
      capsule.localS = Number.isFinite(f[4]) ? (f[4] as number) : capsule.localS;
      capsule.localU = Number.isFinite(f[5]) ? (f[5] as number) : capsule.localU;
      capsule.localH = Number.isFinite(f[6]) ? (f[6] as number) : capsule.localH;
      capsule.velS = Number.isFinite(f[7]) ? (f[7] as number) : capsule.velS;
      capsule.velU = Number.isFinite(f[8]) ? (f[8] as number) : capsule.velU;
      capsule.velH = Number.isFinite(f[9]) ? (f[9] as number) : capsule.velH;
      remS = Number.isFinite(f[10]) ? (f[10] as number) : remS;
      remU = Number.isFinite(f[11]) ? (f[11] as number) : remU;
      remH = Number.isFinite(f[12]) ? (f[12] as number) : remH;
      if (keep === 0) break;
    }
    liftAboveGround(capsule, ground, circumferenceM);

    if (
      Math.abs(capsule.localS) > REBASE_DISTANCE_M ||
      Math.abs(capsule.localU) > REBASE_DISTANCE_M ||
      Math.abs(capsule.localH) > REBASE_DISTANCE_M
    ) {
      rebaseOrigin(capsule, circumferenceM);
    }
    return;
  }

  const floatH = surfaceM - FLOAT_FEET_DEPTH_M;
  const rawBuoy = BUOYANCY_GAIN_PER_S * (floatH - footH);
  const buoyant = Number.isFinite(rawBuoy)
    ? Math.max(-SWIM_VERTICAL_MPS, Math.min(SWIM_VERTICAL_MPS, rawBuoy))
    : 0;
  let target = buoyant;
  if (move.dive && !move.rise) target = -SWIM_VERTICAL_MPS;
  else if (move.rise && !move.dive && footH < surfaceM - RISE_MIN_FEET_DEPTH_M) {
    target = SWIM_VERTICAL_MPS;
  }
  const nextVelH = capsule.velH + (target - capsule.velH) * (1 - Math.exp(-WATER_DRAG_PER_S * dtS));
  capsule.velH = Number.isFinite(nextVelH) ? nextVelH : 0;

  // Sweep and slide (as in `player/capsule.ts`): contact with the bed or a bank removes only
  // the part of the move into it, and the rest of the tick's move carries on along it.
  let remS = capsule.velS * dtS;
  let remU = capsule.velU * dtS;
  let remH = capsule.velH * dtS;
  if (!Number.isFinite(remS)) remS = 0;
  if (!Number.isFinite(remU)) remU = 0;
  if (!Number.isFinite(remH)) remH = 0;
  for (let iter = 0; iter < SWIM_SLIDE_ITERS; iter++) {
    if (remS * remS + remU * remU + remH * remH < 1e-12) break;
    localToRingPos(o, capsule.localS, capsule.localU, capsule.localH, circumferenceM, scratchFrom);
    localToRingPos(
      o,
      capsule.localS + remS,
      capsule.localU + remU,
      capsule.localH + remH,
      circumferenceM,
      scratchTo,
    );
    let hit: ReturnType<Ground['sweepCapsule']> | null = null;
    try {
      hit = ground.sweepCapsule(scratchFrom, scratchTo, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    } catch {
      break;
    }
    if (!hit || !isFiniteRingPos(hit.pos)) {
      break;
    }
    ringPosToLocal(o, hit.pos, circumferenceM, scratchLocal);
    if (
      !Number.isFinite(scratchLocal[0]) ||
      !Number.isFinite(scratchLocal[1]) ||
      !Number.isFinite(scratchLocal[2])
    ) {
      break;
    }
    remS -= scratchLocal[0] - capsule.localS;
    remU -= scratchLocal[1] - capsule.localU;
    remH -= scratchLocal[2] - capsule.localH;
    capsule.localS = scratchLocal[0];
    capsule.localU = scratchLocal[1];
    capsule.localH = scratchLocal[2];
    if (!hit.hitNormal) break;
    const n = hit.hitNormal;
    const nLen = Math.hypot(n[0], n[1], n[2]);
    if (!Number.isFinite(nLen) || nLen < 1e-9) break;
    const ns = n[0] / nLen;
    const nu = n[1] / nLen;
    const nh = n[2] / nLen;
    capsule.localS += ns * SKIN_M;
    capsule.localU += nu * SKIN_M;
    capsule.localH += nh * SKIN_M;
    const remInto = remS * ns + remU * nu + remH * nh;
    if (remInto < 0) {
      remS -= remInto * ns;
      remU -= remInto * nu;
      remH -= remInto * nh;
    }
    const velInto = capsule.velS * ns + capsule.velU * nu + capsule.velH * nh;
    if (velInto < 0) {
      capsule.velS -= velInto * ns;
      capsule.velU -= velInto * nu;
      capsule.velH -= velInto * nh;
    }
  }
  liftAboveGround(capsule, ground, circumferenceM);

  if (
    Math.abs(capsule.localS) > REBASE_DISTANCE_M ||
    Math.abs(capsule.localU) > REBASE_DISTANCE_M ||
    Math.abs(capsule.localH) > REBASE_DISTANCE_M
  ) {
    rebaseOrigin(capsule, circumferenceM);
  }
}
