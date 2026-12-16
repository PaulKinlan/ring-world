// Typed-array ABI packing/unpacking helpers for the maneuvers WAT/WASM kernel.

import {
  clamp,
  cleanZero,
  detExpNeg,
  SHOCK_PULSE_DECAY_PER_S,
  safeFinite,
} from './overdrive-math.ts';
import { getCraftManeuverProfile } from './overdrive-telemetry.ts';
import { triggerBarrelRoll, triggerBoostPulse, triggerSplitSTurn } from './overdrive-triggers.ts';
import {
  type ActiveManeuverKind,
  type CraftManeuverInput,
  type CraftManeuverState,
  type CraftManeuverStepOutput,
  MAX_MANEUVER_DT_S,
  type ManeuverComboEventKind,
  type OverdriveTier,
  SEA_LEVEL_SPEED_OF_SOUND_MPS,
} from './types.ts';

const AB_KIND_LIST: readonly ActiveManeuverKind[] = [
  'none',
  'barrel-roll',
  'split-s',
  'thermal-slingshot',
];

const COMBO_KIND_LIST: readonly ManeuverComboEventKind[] = [
  'boost-gate',
  'canyon-skim',
  'thermal-slingshot',
  'barrel-evade',
  'split-s-turn',
];

function abKindToCode(kind: ActiveManeuverKind): number {
  if (kind === 'barrel-roll') return 1;
  if (kind === 'split-s') return 2;
  if (kind === 'thermal-slingshot') return 3;
  return 0;
}

function comboKindToCode(kind: ManeuverComboEventKind | null): number {
  if (kind === 'boost-gate') return 0;
  if (kind === 'canyon-skim') return 1;
  if (kind === 'thermal-slingshot') return 2;
  if (kind === 'barrel-evade') return 3;
  if (kind === 'split-s-turn') return 4;
  return -1;
}

export function packManeuverSlot(
  f64: Float64Array,
  base: number,
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
): void {
  const profile = getCraftManeuverProfile(state.tier);
  state.tier = profile.tier;
  const od = state.overdrive;
  const ab = state.aerobatic;
  const cb = state.combo;

  const dt = clamp(safeFinite(dtS, 0), 0, MAX_MANEUVER_DT_S);
  const speedMps = Math.max(0, safeFinite(input.speedMps, 0));
  const altitudeM = Math.max(0, safeFinite(input.altitudeM, 0));
  const altAglM = Math.max(0, safeFinite(input.altAglM, 0));
  const airDensity = clamp(input.airDensity, 0, 2);
  const thermalUpdraftMps = safeFinite(input.thermalUpdraftMps, 0);

  // Sanitize any externally mutated non-finite state fields before integrating.
  od.heat = clamp(od.heat, 0, 1);
  od.energy = clamp(od.energy, 0, 1);
  od.pulseRemainingS = Math.max(0, safeFinite(od.pulseRemainingS, 0));
  od.pulseTotalDurationS = Math.max(0, safeFinite(od.pulseTotalDurationS, 0));
  od.pulsePeakImpulseMps = Math.max(0, safeFinite(od.pulsePeakImpulseMps, 0));
  od.pulseCooldownS = Math.max(0, safeFinite(od.pulseCooldownS, 0));
  od.rechargeDelayS = Math.max(0, safeFinite(od.rechargeDelayS, 0));
  ab.barrelCooldownS = Math.max(0, safeFinite(ab.barrelCooldownS, 0));
  ab.splitSCooldownS = Math.max(0, safeFinite(ab.splitSCooldownS, 0));
  ab.slingshotCooldownS = Math.max(0, safeFinite(ab.slingshotCooldownS, 0));
  ab.slingshotActiveS = Math.max(0, safeFinite(ab.slingshotActiveS, 0));
  state.sonic.shockPulse = clamp(state.sonic.shockPulse, 0, 1);

  const hasRisingTrigger =
    dt > 0 &&
    (Boolean(input.boostPulsePressed) ||
      input.barrelRollDir === -1 ||
      input.barrelRollDir === 1 ||
      Boolean(input.splitSPressed));

  if (hasRisingTrigger) {
    state.totalTimeS = cleanZero(state.totalTimeS + dt);
    od.pulseCooldownS = cleanZero(Math.max(0, od.pulseCooldownS - dt));
    od.rechargeDelayS = cleanZero(Math.max(0, od.rechargeDelayS - dt));
    ab.barrelCooldownS = cleanZero(Math.max(0, ab.barrelCooldownS - dt));
    ab.splitSCooldownS = cleanZero(Math.max(0, ab.splitSCooldownS - dt));
    ab.slingshotCooldownS = cleanZero(Math.max(0, ab.slingshotCooldownS - dt));
    if (state.sonic.shockPulse > 0) {
      const decayed = state.sonic.shockPulse * detExpNeg(-SHOCK_PULSE_DECAY_PER_S * dt);
      state.sonic.shockPulse = decayed < 1e-4 ? 0 : cleanZero(decayed);
    }
    if (cb.comboTimerS > 0) {
      cb.comboTimerS = cleanZero(Math.max(0, cb.comboTimerS - dt));
      if (cb.comboTimerS === 0) {
        cb.chainCount = 0;
        cb.multiplier = 1;
        cb.chainScore = 0;
      }
    }
    if (input.boostPulsePressed) triggerBoostPulse(state);
    if (input.barrelRollDir === -1 || input.barrelRollDir === 1) {
      triggerBarrelRoll(state, input.barrelRollDir);
    }
    if (input.splitSPressed) triggerSplitSTurn(state, { altAglM });
  }

  let inFlags = 0;
  if (input.boostHeld) inFlags |= 1;
  if (input.reducedMotion) inFlags |= 2;
  if (hasRisingTrigger) inFlags |= 4;
  if (profile.tier === 'ship') inFlags |= 16;

  let stFlags = 0;
  if (od.overheated) stFlags |= 1;
  if (od.boostDepleted) stFlags |= 2;
  if (od.boostEffective) stFlags |= 4;
  if (ab.evadeActive) stFlags |= 8;
  if (cb.canyonSkimming) stFlags |= 16;

  f64[base + 0] = dt;
  f64[base + 1] = speedMps;
  f64[base + 2] = altitudeM;
  f64[base + 3] = altAglM;
  f64[base + 4] = airDensity;
  f64[base + 5] = thermalUpdraftMps;
  f64[base + 6] = inFlags;
  f64[base + 7] = 0;
  f64[base + 8] = state.totalTimeS;
  f64[base + 9] = od.heat;
  f64[base + 10] = od.energy;
  f64[base + 11] = od.ventProgress;
  f64[base + 12] = od.pulseRemainingS;
  f64[base + 13] = od.pulsePeakImpulseMps;
  f64[base + 14] = od.pulseTotalDurationS;
  f64[base + 15] = od.pulseCooldownS;
  f64[base + 16] = od.rechargeDelayS;
  f64[base + 17] = od.overdriveTier;
  f64[base + 18] = od.prevMachRatio;
  f64[base + 19] = abKindToCode(ab.activeKind);
  f64[base + 20] = ab.direction;
  f64[base + 21] = ab.elapsedS;
  f64[base + 22] = ab.durationS;
  f64[base + 23] = ab.rollRateRadS;
  f64[base + 24] = ab.rollAngleRad;
  f64[base + 25] = ab.pitchPullRateRadS;
  f64[base + 26] = ab.yawFlipProgress;
  f64[base + 27] = ab.gLoad;
  f64[base + 28] = ab.crosswindShed;
  f64[base + 29] = ab.lateralDodgeMps;
  f64[base + 30] = ab.slingshotActiveS;
  f64[base + 31] = ab.slingshotTotalDurationS;
  f64[base + 32] = ab.slingshotPeakBurstMps;
  f64[base + 33] = ab.barrelCooldownS;
  f64[base + 34] = ab.splitSCooldownS;
  f64[base + 35] = ab.slingshotCooldownS;
  f64[base + 36] = cb.multiplier;
  f64[base + 37] = cb.chainCount;
  f64[base + 38] = cb.comboTimerS;
  f64[base + 39] = cb.comboMaxDurationS;
  f64[base + 40] = cb.score;
  f64[base + 41] = cb.chainScore;
  f64[base + 42] = cb.bestScore;
  f64[base + 43] = cb.bestChainScore;
  f64[base + 44] = cb.bestComboMultiplier;
  f64[base + 45] = cb.canyonSkimTimeS;
  f64[base + 46] = cb.canyonSkimAccumulatorS;
  f64[base + 47] = comboKindToCode(cb.lastEventKind);
  f64[base + 48] = cb.totalSlingshots;
  f64[base + 49] = cb.totalBarrelEvades;
  f64[base + 50] = cb.totalSplitSTurns;
  f64[base + 51] = state.sonic.shockPulse;
  f64[base + 52] = stFlags;
}

export function unpackManeuverSlot(
  f64: Float64Array,
  base: number,
  state: CraftManeuverState,
  out: CraftManeuverStepOutput,
): CraftManeuverStepOutput {
  const od = state.overdrive;
  const ab = state.aerobatic;
  const cb = state.combo;
  const sn = state.sonic;

  state.totalTimeS = f64[base + 8] ?? 0;
  od.heat = f64[base + 9] ?? 0;
  od.energy = f64[base + 10] ?? 0;
  od.ventProgress = f64[base + 11] ?? 0;
  od.pulseRemainingS = f64[base + 12] ?? 0;
  od.pulsePeakImpulseMps = f64[base + 13] ?? 0;
  od.pulseTotalDurationS = f64[base + 14] ?? 0;
  od.pulseCooldownS = f64[base + 15] ?? 0;
  od.rechargeDelayS = f64[base + 16] ?? 0;
  const odTier = ((f64[base + 17] ?? 0) | 0) as OverdriveTier;
  od.overdriveTier = odTier;
  od.prevMachRatio = f64[base + 18] ?? 0;

  ab.activeKind = AB_KIND_LIST[(f64[base + 19] ?? 0) | 0] ?? 'none';
  const dirRaw = (f64[base + 20] ?? 0) | 0;
  ab.direction = dirRaw < 0 ? -1 : dirRaw > 0 ? 1 : 0;
  ab.elapsedS = f64[base + 21] ?? 0;
  ab.durationS = f64[base + 22] ?? 0;
  ab.rollRateRadS = f64[base + 23] ?? 0;
  ab.rollAngleRad = f64[base + 24] ?? 0;
  ab.pitchPullRateRadS = f64[base + 25] ?? 0;
  ab.yawFlipProgress = f64[base + 26] ?? 0;
  ab.gLoad = f64[base + 27] ?? 1;
  ab.crosswindShed = f64[base + 28] ?? 0;
  ab.lateralDodgeMps = f64[base + 29] ?? 0;
  ab.slingshotActiveS = f64[base + 30] ?? 0;
  ab.slingshotTotalDurationS = f64[base + 31] ?? 0;
  ab.slingshotPeakBurstMps = f64[base + 32] ?? 0;
  ab.barrelCooldownS = f64[base + 33] ?? 0;
  ab.splitSCooldownS = f64[base + 34] ?? 0;
  ab.slingshotCooldownS = f64[base + 35] ?? 0;

  cb.multiplier = f64[base + 36] ?? 1;
  cb.chainCount = f64[base + 37] ?? 0;
  cb.comboTimerS = f64[base + 38] ?? 0;
  cb.comboMaxDurationS = f64[base + 39] ?? 0;
  cb.score = f64[base + 40] ?? 0;
  cb.chainScore = f64[base + 41] ?? 0;
  cb.bestScore = f64[base + 42] ?? 0;
  cb.bestChainScore = f64[base + 43] ?? 0;
  cb.bestComboMultiplier = f64[base + 44] ?? 1;
  cb.canyonSkimTimeS = f64[base + 45] ?? 0;
  cb.canyonSkimAccumulatorS = f64[base + 46] ?? 0;
  const lastEvIdx = (f64[base + 47] ?? -1) | 0;
  cb.lastEventKind = lastEvIdx >= 0 ? (COMBO_KIND_LIST[lastEvIdx] ?? null) : null;
  cb.totalSlingshots = f64[base + 48] ?? 0;
  cb.totalBarrelEvades = f64[base + 49] ?? 0;
  cb.totalSplitSTurns = f64[base + 50] ?? 0;

  const stFlags = (f64[base + 52] ?? 0) | 0;
  od.overheated = (stFlags & 1) !== 0;
  od.boostDepleted = (stFlags & 2) !== 0;
  od.boostEffective = (stFlags & 4) !== 0;
  ab.evadeActive = (stFlags & 8) !== 0;
  cb.canyonSkimming = (stFlags & 16) !== 0;

  sn.shockPulse = f64[base + 51] ?? 0;
  sn.overdriveTier = odTier;
  sn.machRatio = f64[base + 58] ?? 0;
  sn.coneHalfAngleRad = f64[base + 59] ?? 0;
  sn.condensationAlpha = f64[base + 60] ?? 0;
  sn.localSpeedOfSoundMps = f64[base + 61] ?? SEA_LEVEL_SPEED_OF_SOUND_MPS;

  const outEvIdx = (f64[base + 62] ?? -1) | 0;
  const evFlags = (f64[base + 63] ?? 0) | 0;

  out.overdriveTier = odTier;
  out.overheated = od.overheated;
  out.boostEffective = od.boostEffective;
  out.speedMultiplier = f64[base + 53] ?? 1;
  out.bonusForwardSpeedMps = f64[base + 54] ?? 0;
  out.lateralDodgeMps = cleanZero(ab.lateralDodgeMps);
  out.rollRateRadS = f64[base + 55] ?? 0;
  out.rollAngleRad = f64[base + 56] ?? 0;
  out.pitchPullRateRadS = cleanZero(ab.pitchPullRateRadS);
  out.yawFlipProgress = f64[base + 57] ?? 0;
  out.gLoad = cleanZero(ab.gLoad);
  out.evadeActive = ab.evadeActive;
  out.crosswindShed = cleanZero(ab.crosswindShed);
  out.slingshotTriggered = (evFlags & 1) !== 0;
  out.sonicBoomTriggered = (evFlags & 2) !== 0;
  out.comboEvent = outEvIdx >= 0 ? (COMBO_KIND_LIST[outEvIdx] ?? null) : null;
  out.comboMultiplier = cb.multiplier;
  out.comboScore = cb.score;
  out.machRatio = sn.machRatio;
  out.coneHalfAngleRad = sn.coneHalfAngleRad;
  out.shockPulse = sn.shockPulse;
  out.condensationAlpha = sn.condensationAlpha;
  return out;
}
