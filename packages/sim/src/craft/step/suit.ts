// Tier 1 suit mid-air jet-dash integrator and capsule ground sweep.
import type { Ground, RingSpec, Water } from '@arcward/core';
import { wrapPos } from '../../core/pos.ts';
import { CAPSULE_HEIGHT_M, CAPSULE_RADIUS_M, MIN_WALKABLE_NORMAL_H } from '../../player/capsule.ts';
import { rotatingFrameAccel } from '../physics.ts';
import { DISCONTINUITY_DELTA_SPEED_MPS } from '../tuning.ts';
import type { CraftState, CraftTierParams } from '../types.ts';
import {
  clampVel,
  enforceEnvelopes,
  isFinitePos,
  type StepAux,
  sampleCraftSupport,
  sanitisePos,
  scratchRot,
  scratchSupport,
  scratchSweepFrom,
  scratchSweepTo,
  updateTelemetry,
} from './shared.ts';

export function stepSuitCraft(
  state: CraftState,
  ring: RingSpec,
  ground: Ground | null,
  water: Water | null,
  dtS: number,
  fwd: number,
  str: number,
  ascend: boolean,
  boostPressed: boolean,
  yaw: number,
  params: CraftTierParams,
  aux: StepAux,
  R: number,
  C: number,
  omega: number,
  maxH: number,
  maxU: number,
  axisClearanceM: number,
  prevVelS: number,
  prevVelU: number,
  prevVelH: number,
): CraftState {
  state.mounted = false;
  state.rollRad = 0;
  if (boostPressed && !state.grounded && state.energy >= params.boostMinEnergy) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    let dS = fwd * cy - str * sy;
    let dU = fwd * sy + str * cy;
    const dLen = Math.hypot(dS, dU);
    if (dLen > 1e-6) {
      dS /= dLen;
      dU /= dLen;
    } else {
      dS = cy;
      dU = sy;
    }
    state.velS += dS * params.cruiseSpeedMps;
    state.velU += dU * params.cruiseSpeedMps;
    state.velH += params.suitDashUpMps;
    state.energy = Math.max(0, state.energy - params.boostDrainPerS);
    state.rechargeDelayS = params.rechargeDelayS;
    state.boostActive = true;
    state.grounded = false;
  } else if (state.rechargeDelayS > 0) {
    state.rechargeDelayS = Math.max(0, state.rechargeDelayS - dtS);
  } else if (state.energy < 1) {
    const rate = state.grounded ? params.rechargeRateGroundedPerS : params.rechargeRateAirbornePerS;
    state.energy = Math.min(1, state.energy + rate * dtS);
  }

  if (!state.grounded) {
    const rot = rotatingFrameAccel(
      R,
      omega,
      state.pos.h,
      state.velS,
      state.velH,
      scratchRot,
      axisClearanceM,
    );
    const aS = rot.aS;
    const aH = rot.aH;
    const nextVelS = clampVel(state.velS + aS * dtS);
    const nextVelH = clampVel(state.velH + aH * dtS);
    const avgVelS = 0.5 * (state.velS + nextVelS);
    const avgVelH = 0.5 * (state.velH + nextVelH);
    const rEff = Math.max(axisClearanceM, R - state.pos.h);
    const dsDatum = (R / rEff) * avgVelS * dtS;
    const du = state.velU * dtS;
    const dh = avgVelH * dtS;
    state.velS = nextVelS;
    state.velH = nextVelH;

    scratchSweepFrom.ts0 = state.pos.ts0;
    scratchSweepFrom.s = state.pos.s;
    scratchSweepFrom.u = state.pos.u;
    scratchSweepFrom.h = state.pos.h;

    scratchSweepTo.ts0 = state.pos.ts0;
    scratchSweepTo.s = state.pos.s + dsDatum;
    scratchSweepTo.u = state.pos.u + du;
    scratchSweepTo.h = state.pos.h + dh;
    sanitisePos(scratchSweepTo, state.pos.h);
    wrapPos(scratchSweepTo, C);

    if (ground && typeof ground.sweepCapsule === 'function') {
      let hit: ReturnType<Ground['sweepCapsule']> | null = null;
      try {
        hit = ground.sweepCapsule(
          scratchSweepFrom,
          scratchSweepTo,
          CAPSULE_RADIUS_M,
          CAPSULE_HEIGHT_M,
        );
      } catch {
        hit = null;
      }
      if (hit?.pos && isFinitePos(hit.pos)) {
        state.pos.ts0 = hit.pos.ts0;
        state.pos.s = hit.pos.s;
        state.pos.u = hit.pos.u;
        state.pos.h = hit.pos.h;
      } else {
        state.pos.ts0 = scratchSweepTo.ts0;
        state.pos.s = scratchSweepTo.s;
        state.pos.u = scratchSweepTo.u;
        state.pos.h = scratchSweepTo.h;
      }
      wrapPos(state.pos, C);
      if (hit?.hitNormal) {
        const nLen = Math.hypot(hit.hitNormal[0], hit.hitNormal[1], hit.hitNormal[2]);
        if (Number.isFinite(nLen) && nLen > 1e-9) {
          const ns = hit.hitNormal[0] / nLen;
          const nu = hit.hitNormal[1] / nLen;
          const nh = hit.hitNormal[2] / nLen;
          if (nh >= MIN_WALKABLE_NORMAL_H && state.velH <= 0) {
            state.grounded = true;
            state.boostActive = false;
            state.velS = 0;
            state.velU = 0;
            state.velH = 0;
          } else {
            const vInto = state.velS * ns + state.velU * nu + state.velH * nh;
            if (vInto < 0) {
              state.velS -= vInto * ns;
              state.velU -= vInto * nu;
              state.velH -= vInto * nh;
            }
          }
        }
      }
    } else {
      state.pos.ts0 = scratchSweepTo.ts0;
      state.pos.s = scratchSweepTo.s;
      state.pos.u = scratchSweepTo.u;
      state.pos.h = scratchSweepTo.h;
      if (state.pos.h <= 0) {
        state.pos.h = 0;
        state.grounded = true;
        state.boostActive = false;
        state.velS = 0;
        state.velU = 0;
        state.velH = 0;
      }
    }
    const sup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    enforceEnvelopes(state.pos, state, sup.groundH, 0, maxH, maxU, 0);
    if (state.pos.h <= sup.groundH + 1e-4 && state.velH <= 0) {
      state.grounded = true;
      state.boostActive = false;
      state.velS = 0;
      state.velU = 0;
      state.velH = 0;
    }
  }

  updateTelemetry(state, ring, omega, ground, water, 0, 0);
  const dv = Math.hypot(state.velS - prevVelS, state.velU - prevVelU, state.velH - prevVelH);
  state.discontinuity = dv > DISCONTINUITY_DELTA_SPEED_MPS;
  aux.prevYaw = yaw;
  aux.hasPrevYaw = true;
  aux.prevAscend = ascend;
  return state;
}
