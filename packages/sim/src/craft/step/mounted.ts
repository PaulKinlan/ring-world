// Mounted flycycle hover-cushion & personal-ship RK2 substep integrator with swept anti-tunneling.
import type { Ground, RingPos, RingSpec, Water } from '@arcward/core';
import { wrapAngle } from '../../core/look.ts';
import { wrapPos } from '../../core/pos.ts';
import { STANDARD_GRAVITY_MPS2 } from '../../player/capsule.ts';
import { airDensityAt, rotatingFrameAccel, safeGravityG } from '../physics.ts';
import {
  DISCONTINUITY_DELTA_SPEED_MPS,
  FLYCYCLE_CUSHION_FADE_END_M,
  FLYCYCLE_CUSHION_FULL_M,
  FLYCYCLE_LOOKAHEAD_MAX_M,
  FLYCYCLE_LOOKAHEAD_MAX_RISE_M,
  FLYCYCLE_LOOKAHEAD_S,
  MAX_COMFORT_ROLL_RAD,
  REDUCED_MOTION_ROLL_SCALE,
  SHIP_ATMO_HOVER_DAMP_PER_S,
  SHIP_MIN_SPEED_CAP_MPS,
  SHIP_PULSE_AIR_THRESHOLD,
  SHIP_PULSE_DRAIN_SCALE,
  SHIP_PULSE_MAX_ACCEL_MPS2,
  SHIP_PULSE_MIN_ACCEL_MPS2,
  SHIP_PULSE_SPIN_ACCEL_FACTOR,
  SHIP_SPIN_SPEED_CAP_FACTOR,
} from '../tuning.ts';
import type { CraftAccel, CraftState, CraftTierParams } from '../types.ts';
import {
  advanceCapacitor,
  CRAFT_SWEEP_STEP_M,
  clampVel,
  enforceEnvelopes,
  MAX_CRAFT_SWEEP_SAMPLES,
  type StepAux,
  sampleCraftSupport,
  sanitisePos,
  scratchA1,
  scratchA2,
  scratchAheadPos,
  scratchAheadSupport,
  scratchMidPos,
  scratchRot,
  scratchSupport,
  scratchSweptPos,
  updateTelemetry,
} from './shared.ts';

export function stepMountedCraft(
  state: CraftState,
  ring: RingSpec,
  ground: Ground | null,
  water: Water | null,
  dtS: number,
  fwd: number,
  str: number,
  ascend: boolean,
  descend: boolean,
  boostHeld: boolean,
  boostPressed: boolean,
  yaw: number,
  pitch: number,
  reducedMotion: boolean,
  params: CraftTierParams,
  aux: StepAux,
  R: number,
  C: number,
  omega: number,
  gMps2: number,
  vSpin: number,
  maxH: number,
  maxU: number,
  axisClearanceM: number,
  prevVelS: number,
  prevVelU: number,
  prevVelH: number,
): CraftState {
  state.mounted = true;
  const isFlycycle = state.tier === 'flycycle';
  const maxSpeedMps = isFlycycle
    ? 0
    : Math.max(SHIP_MIN_SPEED_CAP_MPS, SHIP_SPIN_SPEED_CAP_FACTOR * vSpin);

  // Capacitor update (boost held or rising edge). In exospheric vacuum, personal ship pulse drive
  // faces zero atmospheric drag so capacitor drain scales down smoothly for long ballistic burns.
  const initRho = isFlycycle ? 1 : airDensityAt(ring, state.pos.h);
  const initExo =
    !isFlycycle && initRho < SHIP_PULSE_AIR_THRESHOLD ? 1 - initRho / SHIP_PULSE_AIR_THRESHOLD : 0;
  const boostDrainScale = 1 - initExo * (1 - SHIP_PULSE_DRAIN_SCALE);
  advanceCapacitor(state, params, boostHeld || boostPressed, dtS, boostDrainScale);

  // Flycycle hover trim & ridge-hop impulse.
  if (isFlycycle) {
    if (ascend && !descend) {
      aux.hoverTrimM = Math.min(
        params.hoverMaxTrimM,
        aux.hoverTrimM + params.hoverTrimRateMps * dtS,
      );
    } else if (descend && !ascend) {
      aux.hoverTrimM = Math.max(
        params.hoverMinTrimM,
        aux.hoverTrimM - params.hoverTrimRateMps * dtS,
      );
    }
    const initSup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    const initAlt = state.pos.h - initSup.supportH;
    if (ascend && !aux.prevAscend && aux.hopCooldownS <= 0 && initAlt <= aux.hoverTrimM + 1.5) {
      state.velH = Math.max(state.velH, params.ridgeHopVelMps);
      aux.hopCooldownS = 0.6;
    }
  }

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Precompute horizontal wish vector (flycycle) or 3D thrust vector (ship).
  let wishFwd = fwd;
  let wishStr = str;
  const hInLen = Math.hypot(wishFwd, wishStr);
  if (hInLen > 1) {
    wishFwd /= hInLen;
    wishStr /= hInLen;
  }

  let shipDirS = 0;
  let shipDirU = 0;
  let shipDirH = 0;
  let shipHasThrust = false;
  let shipBaseThrustMag = 0;
  let shipBoostThrustMag = 0;
  let shipPulseThrustMag = 0;
  if (!isFlycycle) {
    const vertCmd = (ascend ? 1 : 0) - (descend ? 1 : 0);
    if (fwd !== 0 || str !== 0 || vertCmd !== 0) {
      shipDirS = fwd * cp * cy - str * sy;
      shipDirU = fwd * cp * sy + str * cy;
      shipDirH = fwd * sp + vertCmd;
      const dLen = Math.hypot(shipDirS, shipDirU, shipDirH);
      if (dLen > 1e-9) {
        const inv = dLen > 1 ? 1 / dLen : 1;
        shipDirS *= inv;
        shipDirU *= inv;
        shipDirH *= inv;
        shipHasThrust = true;
        const climbFloor = Math.max(1.8, 1.5 * safeGravityG(ring)) * STANDARD_GRAVITY_MPS2;
        shipBaseThrustMag = Math.max(params.thrustAccelMps2, climbFloor);
        shipBoostThrustMag = Math.max(params.boostThrustAccelMps2, shipBaseThrustMag * 3.6);
        // Ring-scaled Exospheric Pulse Drive acceleration active strictly near/above atmosphere top.
        const rawPulse = Math.max(SHIP_PULSE_MIN_ACCEL_MPS2, vSpin * SHIP_PULSE_SPIN_ACCEL_FACTOR);
        shipPulseThrustMag = Math.max(
          shipBoostThrustMag,
          Math.min(SHIP_PULSE_MAX_ACCEL_MPS2, rawPulse),
        );
      }
    }
  }

  const evalAccel = (
    p: RingPos,
    vS: number,
    vU: number,
    vH: number,
    supH: number,
    out: CraftAccel,
  ): void => {
    rotatingFrameAccel(R, omega, p.h, vS, vH, scratchRot, axisClearanceM);
    let aS = scratchRot.aS;
    let aU = scratchRot.aU;
    let aH = scratchRot.aH;

    if (isFlycycle) {
      const targetSpeed = state.boostActive ? params.boostSpeedMps : params.cruiseSpeedMps;
      const wFwd = wishFwd * targetSpeed;
      const wLat = wishStr * targetSpeed;
      const vFwd = vS * cy + vU * sy;
      const vLat = -vS * sy + vU * cy;
      const fwdGain = state.boostActive ? 3.2 : 2.2;
      const maxFwdA = state.boostActive ? params.boostThrustAccelMps2 : params.thrustAccelMps2;
      const aFwd = Math.max(-maxFwdA, Math.min(maxFwdA, (wFwd - vFwd) * fwdGain));
      const aLat = (wLat - vLat) * params.lateralGripPerS;
      aS += aFwd * cy - aLat * sy;
      aU += aFwd * sy + aLat * cy;

      // Predictive terrain-following look-ahead & slope feedforward for upslopes at speed
      // (zero-alloc, never dips below current underfoot support so ridge crests and flat water stay steady).
      let effectiveSupH = supH;
      let slopeVelH = 0;
      if (ground || water) {
        const hSpd = Math.sqrt(vS * vS + vU * vU);
        if (Number.isFinite(hSpd) && hSpd > 5) {
          const leadM = Math.min(FLYCYCLE_LOOKAHEAD_MAX_M, hSpd * FLYCYCLE_LOOKAHEAD_S);
          const invSpd = leadM / hSpd;
          const rEffLocal = Math.max(axisClearanceM, R - p.h);
          scratchAheadPos.ts0 = p.ts0;
          scratchAheadPos.s = p.s + (R / rEffLocal) * (vS * invSpd);
          scratchAheadPos.u = p.u + vU * invSpd;
          scratchAheadPos.h = p.h;
          wrapPos(scratchAheadPos, C);
          const aheadSup = sampleCraftSupport(scratchAheadPos, ground, water, scratchAheadSupport);
          if (aheadSup.supportH > supH) {
            const rawRise = aheadSup.supportH - supH;
            const rise = Math.min(rawRise, FLYCYCLE_LOOKAHEAD_MAX_RISE_M);
            effectiveSupH = supH + rise * 0.35;
            // Track rideable hills smoothly without launching off sheer vertical steps,
            // and fade feedforward out once above hover trim.
            const rawSlope = rawRise / leadM;
            const effSlope = rawSlope <= 0.65 ? Math.min(rawSlope, 0.35) : 0.15;
            const trimHeadroom = Math.max(
              0,
              1 - Math.max(0, p.h - (effectiveSupH + aux.hoverTrimM)) / 1.0,
            );
            slopeVelH = Math.min(16, effSlope * hSpd) * trimHeadroom;
          }
        }
      }

      // Critically damped ground-effect cushion over terrain & surface water (active even on vacuum
      // rings), smoothly feathered across [FLYCYCLE_CUSHION_FULL_M, FLYCYCLE_CUSHION_FADE_END_M]
      // so cresting hills or hopping never hits a vertical acceleration discontinuity.
      const targetH = effectiveSupH + aux.hoverTrimM;
      const altAboveTarget = p.h - targetH;
      if (altAboveTarget < FLYCYCLE_CUSHION_FADE_END_M) {
        let cushionWeight = 1;
        if (altAboveTarget > FLYCYCLE_CUSHION_FULL_M) {
          const t =
            (altAboveTarget - FLYCYCLE_CUSHION_FULL_M) /
            (FLYCYCLE_CUSHION_FADE_END_M - FLYCYCLE_CUSHION_FULL_M);
          cushionWeight = 1 - t * t * (3 - 2 * t);
        }
        const k = params.hoverOmegaRadS * params.hoverOmegaRadS;
        const c = 2 * params.hoverDampingRatio * params.hoverOmegaRadS;
        const gravCancel = Number.isFinite(scratchRot.aH) ? -scratchRot.aH : 0;
        const rawHover = gravCancel + k * (targetH - p.h) + c * (slopeVelH - vH);
        const hopping = aux.hopCooldownS > 0.15 && vH > 0;
        const minHover = hopping ? 0 : -0.5 * gMps2;
        aH += Math.max(minHover, rawHover) * cushionWeight;
      }
    } else {
      const rho = airDensityAt(ring, p.h);
      if (rho > 0) {
        const drag = params.dragPerS * rho;
        aS -= drag * vS;
        aU -= drag * vU;
        aH -= drag * vH;
        // Atmospheric VTOL lift & station-keeping smoothly balances apparent ring gravity whenever
        // inside air and not actively descending; in vacuum (rho === 0) zero stabilizers apply.
        if (!descend && Number.isFinite(scratchRot.aH)) {
          const liftAuth = Math.min(1, rho / 0.1);
          aH += -scratchRot.aH * liftAuth;
          if (!shipHasThrust) {
            aH -= vH * SHIP_ATMO_HOVER_DAMP_PER_S * liftAuth;
          }
        }
      }
      if (shipHasThrust) {
        let thrustMag = shipBaseThrustMag;
        if (state.boostActive) {
          if (rho < SHIP_PULSE_AIR_THRESHOLD) {
            const t = 1 - rho / SHIP_PULSE_AIR_THRESHOLD;
            const pulseBlend = t * t * (3 - 2 * t);
            thrustMag = shipBoostThrustMag + (shipPulseThrustMag - shipBoostThrustMag) * pulseBlend;
          } else {
            thrustMag = shipBoostThrustMag;
          }
        }
        aS += shipDirS * thrustMag;
        aU += shipDirU * thrustMag;
        aH += shipDirH * thrustMag;
      }
    }

    out.aS = aS;
    out.aU = aU;
    out.aH = aH;
  };

  // Adaptive RK2 substep count (1..16) driven by hover frequency & angular arc rate.
  const rEff0 = Math.max(axisClearanceM, R - state.pos.h);
  let steps = 1;
  if (isFlycycle && params.hoverOmegaRadS > 0) {
    steps = Math.max(steps, Math.ceil((dtS * params.hoverOmegaRadS) / 0.25));
  }
  const arcSteps = Math.ceil((Math.abs(state.velS) * dtS) / (rEff0 * 0.002));
  if (arcSteps > steps) steps = arcSteps;
  if (steps > 16) steps = 16;

  const hDt = dtS / steps;
  for (let i = 0; i < steps; i++) {
    const sup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    const supH = sup.supportH;
    const h0 = state.pos.h;
    const vS0 = state.velS;
    const vU0 = state.velU;
    const vH0 = state.velH;
    const rEff1 = Math.max(axisClearanceM, R - h0);

    evalAccel(state.pos, vS0, vU0, vH0, supH, scratchA1);

    // Midpoint estimate at t + 0.5 * hDt.
    const halfDt = 0.5 * hDt;
    const midVS = clampVel(vS0 + scratchA1.aS * halfDt);
    const midVU = clampVel(vU0 + scratchA1.aU * halfDt);
    const midVH = clampVel(vH0 + scratchA1.aH * halfDt);
    scratchMidPos.ts0 = state.pos.ts0;
    scratchMidPos.s = state.pos.s + (R / rEff1) * vS0 * halfDt;
    scratchMidPos.u = state.pos.u + vU0 * halfDt;
    scratchMidPos.h = Math.min(maxH, h0 + vH0 * halfDt);
    sanitisePos(scratchMidPos, h0);
    wrapPos(scratchMidPos, C);

    const midSupH = isFlycycle
      ? sampleCraftSupport(scratchMidPos, ground, water, scratchSupport).supportH
      : supH;
    evalAccel(scratchMidPos, midVS, midVU, midVH, midSupH, scratchA2);

    const rEffMid = Math.max(axisClearanceM, R - scratchMidPos.h);
    const subStartTs0 = state.pos.ts0;
    const subStartS = state.pos.s;
    const subStartU = state.pos.u;
    const stepDS = (R / rEffMid) * midVS * hDt;
    const stepDU = midVU * hDt;
    state.pos.s += stepDS;
    state.pos.u += stepDU;
    state.pos.h += midVH * hDt;
    sanitisePos(state.pos, h0);
    wrapPos(state.pos, C);

    state.velS = clampVel(vS0 + scratchA2.aS * hDt);
    state.velU = clampVel(vU0 + scratchA2.aU * hDt);
    state.velH = clampVel(vH0 + scratchA2.aH * hDt);

    const endSup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    let floorSupportH = endSup.supportH;
    // High-speed swept anti-tunneling: prevent fast ship/flycycle steps from cutting through hills/ridges.
    if (ground !== null || water !== null) {
      const horizStep = Math.hypot(stepDS, stepDU);
      if (Number.isFinite(horizStep) && horizStep > CRAFT_SWEEP_STEP_M) {
        const sweepSamples = Math.min(
          MAX_CRAFT_SWEEP_SAMPLES,
          Math.ceil(horizStep / CRAFT_SWEEP_STEP_M),
        );
        const endH = state.pos.h;
        for (let k = 1; k < sweepSamples; k++) {
          const frac = k / sweepSamples;
          const pS = subStartS + stepDS * frac;
          const pU = subStartU + stepDU * frac;
          const lineH = h0 + (endH - h0) * frac;
          if (!Number.isFinite(pS) || !Number.isFinite(pU) || !Number.isFinite(lineH)) continue;
          scratchSweptPos.ts0 = subStartTs0;
          scratchSweptPos.s = pS;
          scratchSweptPos.u = pU;
          scratchSweptPos.h = lineH;
          wrapPos(scratchSweptPos, C);
          const midSup = sampleCraftSupport(scratchSweptPos, ground, water, scratchAheadSupport);
          if (lineH < midSup.supportH + params.minClearanceM && midSup.supportH > floorSupportH) {
            floorSupportH = midSup.supportH;
          }
        }
      }
    }
    enforceEnvelopes(
      state.pos,
      state,
      floorSupportH,
      params.minClearanceM,
      maxH,
      maxU,
      maxSpeedMps,
    );
  }

  updateTelemetry(state, ring, omega, ground, water, params.minClearanceM, aux.hoverTrimM);

  // First-person comfort-clamped banking roll (positive into right turns, <= 0.22 rad).
  const horizSpeed = Math.hypot(state.velS, state.velU);
  const maxRoll =
    Math.min(MAX_COMFORT_ROLL_RAD, params.maxRollRad) *
    (reducedMotion ? REDUCED_MOTION_ROLL_SCALE : 1);
  let targetRoll = 0;
  if (horizSpeed >= 0.5 && maxRoll > 0) {
    const yawRate = aux.hasPrevYaw ? wrapAngle(yaw - aux.prevYaw) / dtS : 0;
    const speedFactor = Math.min(1, horizSpeed / 10);
    const rawRoll = (yawRate * 0.18 + str * 0.16) * speedFactor;
    targetRoll = Math.max(-maxRoll, Math.min(maxRoll, rawRoll));
  }
  const rollBlend = 1 - Math.exp(-10 * dtS);
  state.rollRad += (targetRoll - state.rollRad) * rollBlend;
  if (horizSpeed < 0.5 && Math.abs(state.rollRad) < 1e-4) state.rollRad = 0;
  if (Math.abs(state.rollRad) > maxRoll) state.rollRad = Math.sign(state.rollRad) * maxRoll;

  const dv = Math.hypot(state.velS - prevVelS, state.velU - prevVelU, state.velH - prevVelH);
  state.discontinuity = dv > DISCONTINUITY_DELTA_SPEED_MPS;

  aux.prevYaw = yaw;
  aux.hasPrevYaw = true;
  aux.prevAscend = ascend;
  aux.hopCooldownS = Math.max(0, aux.hopCooldownS - dtS);
  return state;
}
