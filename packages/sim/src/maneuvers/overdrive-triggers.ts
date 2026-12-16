// Aerobatic maneuver triggers, boost-gate crossings, and chain combo scoring.
import type { RingPos, RingSpec } from '@arcward/core';
import {
  clamp,
  cleanZero,
  GATE_MAX_SEGMENT_M,
  GATE_RETRIGGER_LOCKOUT_S,
  isManeuverPosOnOptionBWindow,
  isValidManeuverState,
  safeFinite,
  wrapManeuverDeltaS,
} from './overdrive-math.ts';
import { getCraftManeuverProfile } from './overdrive-telemetry.ts';
import {
  type BoostGatePassCheck,
  type BoostGateTarget,
  type CraftManeuverProfile,
  type CraftManeuverState,
  MANEUVER_COMBO_MAX_MULTIPLIER,
  type ManeuverComboEventKind,
  type SplitSTurnOptions,
} from './types.ts';

function basePointsForComboEvent(kind: ManeuverComboEventKind, accuracy: number): number {
  switch (kind) {
    case 'boost-gate':
      return 250 + Math.round(100 * clamp(accuracy, 0, 1));
    case 'thermal-slingshot':
      return 200;
    case 'split-s-turn':
      return 180;
    case 'barrel-evade':
      return 150;
    case 'canyon-skim':
      return 120;
  }
}

export function awardComboEvent(
  state: CraftManeuverState,
  profile: CraftManeuverProfile,
  kind: ManeuverComboEventKind,
  accuracy: number,
): void {
  const cb = state.combo;
  cb.chainCount += 1;
  cb.multiplier = Math.min(MANEUVER_COMBO_MAX_MULTIPLIER, Math.max(1, cb.chainCount));
  cb.comboTimerS = profile.comboDecayDurationS;
  cb.comboMaxDurationS = profile.comboDecayDurationS;

  const awarded = Math.round(basePointsForComboEvent(kind, accuracy) * cb.multiplier);
  cb.score += awarded;
  cb.chainScore += awarded;
  if (cb.score > cb.bestScore) cb.bestScore = cb.score;
  if (cb.chainScore > cb.bestChainScore) cb.bestChainScore = cb.chainScore;
  if (cb.multiplier > cb.bestComboMultiplier) cb.bestComboMultiplier = cb.multiplier;
  cb.lastEventKind = kind;

  switch (kind) {
    case 'boost-gate':
      cb.totalGatesCleared += 1;
      break;
    case 'thermal-slingshot':
      cb.totalSlingshots += 1;
      break;
    case 'barrel-evade':
      cb.totalBarrelEvades += 1;
      break;
    case 'split-s-turn':
      cb.totalSplitSTurns += 1;
      break;
    case 'canyon-skim':
      break;
  }
}

/**
 * Fires an overdrive burst impulse consuming capacitor energy and adding a controlled thermal spike.
 * Returns `false` if overheated, cooling down, or insufficient capacitor energy.
 */
export function triggerBoostPulse(state: CraftManeuverState): boolean {
  if (!isValidManeuverState(state)) return false;
  const profile = getCraftManeuverProfile(state.tier);
  const od = state.overdrive;
  if (od.overheated || od.pulseCooldownS > 0) return false;
  const safeEnergy = clamp(od.energy, 0, 1);
  if (safeEnergy < profile.pulseEnergyCost) return false;

  od.energy = clamp(safeEnergy - profile.pulseEnergyCost, 0, 1);
  if (od.energy <= 0) {
    od.energy = 0;
    od.boostDepleted = true;
  }
  // Cap the instant pulse spike at 0.99 so a valid pulse delivers its burst without
  // immediately self-cancelling before a single tick integrates.
  od.heat = clamp(Math.min(0.99, clamp(od.heat, 0, 1) + profile.pulseHeatSpike), 0, 1);
  od.pulseRemainingS = profile.pulseDurationS;
  od.pulseTotalDurationS = profile.pulseDurationS;
  od.pulsePeakImpulseMps = profile.pulseImpulseMps;
  od.pulseCooldownS = profile.pulseCooldownS;
  od.rechargeDelayS = Math.max(safeFinite(od.rechargeDelayS, 0), profile.energyRechargeDelayS);
  od.overdriveTier = 3;
  state.sonic.shockPulse = 1;
  state.sonic.overdriveTier = 3;
  return true;
}

/**
 * Initiates a timed 360-degree barrel-roll evade (`direction`: `-1` left, `+1` right) with
 * raised-cosine angular velocity, evade/invulnerability window, and crosswind shedding.
 */
export function triggerBarrelRoll(state: CraftManeuverState, direction: -1 | 1 = 1): boolean {
  if (!isValidManeuverState(state)) return false;
  const profile = getCraftManeuverProfile(state.tier);
  const ab = state.aerobatic;
  const od = state.overdrive;
  if (ab.activeKind === 'barrel-roll' || ab.activeKind === 'split-s') return false;
  if (ab.barrelCooldownS > 0) return false;
  const safeEnergy = clamp(od.energy, 0, 1);
  if (safeEnergy < profile.barrelRollEnergyCost) return false;

  od.energy = clamp(safeEnergy - profile.barrelRollEnergyCost, 0, 1);
  if (od.energy <= 0) {
    od.energy = 0;
    od.boostDepleted = true;
  }
  od.rechargeDelayS = Math.max(
    safeFinite(od.rechargeDelayS, 0),
    profile.energyRechargeDelayS * 0.5,
  );

  const dir: -1 | 1 = typeof direction === 'number' && direction < 0 ? -1 : 1;
  ab.activeKind = 'barrel-roll';
  ab.direction = dir;
  ab.elapsedS = 0;
  ab.durationS = profile.barrelRollDurationS;
  ab.barrelCooldownS = profile.barrelRollCooldownS;
  ab.pitchPullRateRadS = 0;
  ab.yawFlipProgress = 0;
  return true;
}

/**
 * Initiates a high-G split-S pitch-pull snap reversal. Rejects safely when below
 * `profile.splitSMinAglM` (if `options.altAglM` is provided), cooling down, or low on energy.
 */
export function triggerSplitSTurn(state: CraftManeuverState, options?: SplitSTurnOptions): boolean {
  if (!isValidManeuverState(state)) return false;
  const profile = getCraftManeuverProfile(state.tier);
  const ab = state.aerobatic;
  const od = state.overdrive;
  if (ab.activeKind === 'barrel-roll' || ab.activeKind === 'split-s') return false;
  if (ab.splitSCooldownS > 0) return false;
  if (options?.altAglM !== undefined) {
    if (!Number.isFinite(options.altAglM) || options.altAglM < profile.splitSMinAglM) {
      return false;
    }
  }
  const safeEnergy = clamp(od.energy, 0, 1);
  if (safeEnergy < profile.splitSEnergyCost) return false;

  od.energy = clamp(safeEnergy - profile.splitSEnergyCost, 0, 1);
  if (od.energy <= 0) {
    od.energy = 0;
    od.boostDepleted = true;
  }
  od.rechargeDelayS = Math.max(
    safeFinite(od.rechargeDelayS, 0),
    profile.energyRechargeDelayS * 0.65,
  );

  ab.activeKind = 'split-s';
  ab.direction = 1;
  ab.elapsedS = 0;
  ab.durationS = profile.splitSDurationS;
  ab.splitSCooldownS = profile.splitSCooldownS;
  ab.yawFlipProgress = 0;
  ab.evadeActive = false;
  ab.crosswindShed = 0;
  ab.lateralDodgeMps = 0;
  return true;
}

/**
 * Wrap-safe check testing whether the craft's segment `prevPos -> currPos` crossed through
 * an airborne boost gate (`deltaPosS` handles `s = 0 / C` ring wrap seams seamlessly).
 */
export function checkBoostGatePass(
  prevPos: Readonly<RingPos>,
  currPos: Readonly<RingPos>,
  gate: BoostGateTarget,
  circumferenceM: number,
  ring?:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null,
): BoostGatePassCheck {
  if (
    !prevPos ||
    !currPos ||
    !gate?.pos ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(gate.radiusM) ||
    !(gate.radiusM > 0) ||
    !Number.isFinite(prevPos.ts0) ||
    !Number.isFinite(prevPos.s) ||
    !Number.isFinite(prevPos.u) ||
    !Number.isFinite(prevPos.h) ||
    !Number.isFinite(currPos.ts0) ||
    !Number.isFinite(currPos.s) ||
    !Number.isFinite(currPos.u) ||
    !Number.isFinite(currPos.h) ||
    !Number.isFinite(gate.pos.ts0) ||
    !Number.isFinite(gate.pos.s) ||
    !Number.isFinite(gate.pos.u) ||
    !Number.isFinite(gate.pos.h)
  ) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }
  if (ring && isManeuverPosOnOptionBWindow(ring, gate.pos)) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  let fwdS = safeFinite(gate.fwdS, 1);
  let fwdU = safeFinite(gate.fwdU, 0);
  const fwdLenSq = fwdS * fwdS + fwdU * fwdU;
  if (!(fwdLenSq > 1e-10)) {
    fwdS = 1;
    fwdU = 0;
  } else {
    const inv = 1 / Math.sqrt(fwdLenSq);
    fwdS *= inv;
    fwdU *= inv;
  }
  const rightS = -fwdU;
  const rightU = fwdS;

  const pDs = wrapManeuverDeltaS(gate.pos, prevPos, circumferenceM);
  const pDu = prevPos.u - gate.pos.u;
  const pDh = prevPos.h - gate.pos.h;
  const cDs = wrapManeuverDeltaS(gate.pos, currPos, circumferenceM);
  const cDu = currPos.u - gate.pos.u;
  const cDh = currPos.h - gate.pos.h;

  const antipodeLimit = circumferenceM * 0.4;
  if (
    !Number.isFinite(pDs) ||
    !Number.isFinite(cDs) ||
    Math.abs(pDs) >= antipodeLimit ||
    Math.abs(cDs) >= antipodeLimit
  ) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  const segDs = cDs - pDs;
  const segDu = cDu - pDu;
  const maxStep = Math.min(GATE_MAX_SEGMENT_M, circumferenceM * 0.25);
  if (Math.hypot(segDs, segDu) > maxStep) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  const dotPrev = pDs * fwdS + pDu * fwdU;
  const dotCurr = cDs * fwdS + cDu * fwdU;
  const crossed = (dotPrev < 0 && dotCurr >= 0) || (dotPrev > 0 && dotCurr <= 0);
  if (!crossed) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  const denom = dotCurr - dotPrev;
  if (!(Math.abs(denom) > 1e-9)) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }
  const t = clamp(-dotPrev / denom, 0, 1);
  const crossDs = pDs + t * segDs;
  const crossDu = pDu + t * segDu;
  const crossDh = pDh + t * (cDh - pDh);
  const lateral = crossDs * rightS + crossDu * rightU;
  const radialErrorM = Math.hypot(lateral, crossDh);

  if (radialErrorM > gate.radiusM) {
    return { passed: false, centerAccuracy: 0, radialErrorM: cleanZero(radialErrorM) };
  }

  const centerAccuracy = clamp(1 - radialErrorM / gate.radiusM, 0, 1);
  return {
    passed: true,
    centerAccuracy,
    radialErrorM: cleanZero(radialErrorM),
  };
}

/**
 * Records a boost-gate pass, granting capacitor recharge, heat vent, overdrive surge,
 * shockwave pulse, and chain combo escalation (deduplicating rapid double-triggers).
 */
export function recordBoostGatePass(
  state: CraftManeuverState,
  gateId: number,
  centerAccuracy = 0.5,
): boolean {
  if (!isValidManeuverState(state)) return false;
  const profile = getCraftManeuverProfile(state.tier);
  const cb = state.combo;
  const safeGateId = Number.isFinite(gateId) ? Math.trunc(gateId) : -1;
  const safeTime = safeFinite(state.totalTimeS, 0);
  const lastPassTime = Number.isFinite(cb.lastGatePassTimeS)
    ? cb.lastGatePassTimeS
    : Number.NEGATIVE_INFINITY;
  if (
    safeGateId >= 0 &&
    cb.lastGateId === safeGateId &&
    safeTime >= lastPassTime &&
    safeTime - lastPassTime < GATE_RETRIGGER_LOCKOUT_S
  ) {
    return false;
  }

  const od = state.overdrive;
  od.energy = clamp(od.energy + 0.25, 0, 1);
  if (od.energy >= profile.boostMinEnergy) {
    od.boostDepleted = false;
  }
  od.heat = clamp(od.heat - 0.18, 0, 1);
  if (od.overheated && od.heat <= profile.overheatRecoveryThreshold) {
    od.overheated = false;
  }
  od.ventProgress = od.overheated
    ? clamp((1 - od.heat) / Math.max(1e-6, 1 - profile.overheatRecoveryThreshold), 0, 1)
    : 0;
  if (!od.overheated) {
    const gateDuration = 0.65;
    od.pulseRemainingS = Math.max(od.pulseRemainingS, gateDuration);
    od.pulseTotalDurationS = Math.max(od.pulseTotalDurationS, gateDuration);
    od.pulsePeakImpulseMps = Math.max(od.pulsePeakImpulseMps, profile.pulseImpulseMps * 0.75);
  }
  state.sonic.shockPulse = Math.max(clamp(state.sonic.shockPulse, 0, 1), 0.8);

  cb.lastGateId = safeGateId;
  cb.lastGatePassTimeS = safeTime;
  awardComboEvent(state, profile, 'boost-gate', clamp(centerAccuracy, 0, 1));
  return true;
}

export function resetNeutralAerobaticOutputs(ab: CraftManeuverState['aerobatic']): void {
  ab.rollRateRadS = 0;
  ab.rollAngleRad = 0;
  ab.pitchPullRateRadS = 0;
  ab.yawFlipProgress = 0;
  ab.gLoad = 1;
  ab.evadeActive = false;
  ab.crosswindShed = 0;
  ab.lateralDodgeMps = 0;
}

/**
 * Pure-TS fallback for `stepCraftManeuversInto` (0-ULP bit-identical to `maneuvers-kernel.wat`).
 */
