// Pure, deterministic zero-allocation M5 survival kernel (`packages/sim/src/survival/model.ts`).
// Strictly opt-in (`active === false` when `?flags=survival` is off).
import { obs } from '@arcward/obs';
import type { SurvivalProfile } from '@arcward/worldgen';
import { DEFAULT_SURVIVAL_TUNING } from './tuning.ts';
import type {
  SurvivalAlertLevel,
  SurvivalNeedCueLevel,
  SurvivalNeedCues,
  SurvivalNeedKey,
  SurvivalState,
  SurvivalStepInputs,
  SurvivalTuning,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/** Maps a `[0, 100]` need value to its Design 75 §4 cue tier without allocating. */
export function computeNeedCueLevel(value: number): SurvivalNeedCueLevel {
  const v = clamp(value, 0, 100);
  if (v <= 10) return 'tenth';
  if (v <= 25) return 'quarter';
  if (v <= 50) return 'half';
  return 'none';
}

function updateCueAndMaybeEmitQuarter(
  cue: SurvivalNeedCues,
  need: SurvivalNeedKey,
  prevValue: number,
  nextValue: number,
  address: string,
): void {
  cue[need] = computeNeedCueLevel(nextValue);
  if (prevValue > 25 && nextValue <= 25) {
    obs.event('survival.need_quarter', { need, address });
  }
}

function syncAllCues(state: SurvivalState): void {
  const cue = state.cue;
  if (!cue || typeof cue !== 'object') return;
  cue.hydration = computeNeedCueLevel(state.hydration);
  cue.nutrition = computeNeedCueLevel(state.nutrition);
  cue.warmth = computeNeedCueLevel(state.warmth);
  cue.air = computeNeedCueLevel(state.air);
}

/** Allocates a fresh `SurvivalState` (call once per `World` in WeakMap runtime). */
export function createSurvivalState(active = false): SurvivalState {
  return {
    active,
    hydration: 100,
    nutrition: 100,
    warmth: 100,
    air: 100,
    health: 100,
    ambientTempC: DEFAULT_SURVIVAL_TUNING.comfortTempC,
    airDensity: 1,
    wetness: 0,
    sheltered: false,
    pressurized: false,
    alert: 'nominal',
    cue: {
      hydration: 'none',
      nutrition: 'none',
      warmth: 'none',
      air: 'none',
    },
    hazards: {
      dehydrated: false,
      hungry: false,
      chilled: false,
      hypoxia: false,
      overheated: false,
      fallImpact: false,
      sheltered: false,
      incapacitated: false,
    },
    needsRespawn: false,
    lastFallSpeedMps: 0,
    lastFallDamage: 0,
    respawnCount: 0,
    shelterPos: null,
  };
}

/** Computes aggregate alert severity without allocating. */
export function computeAlertLevel(
  s: Readonly<SurvivalState>,
  t: Readonly<SurvivalTuning> = DEFAULT_SURVIVAL_TUNING,
): SurvivalAlertLevel {
  if (!s || typeof s !== 'object') return 'critical';
  const tuning = t && typeof t === 'object' ? t : DEFAULT_SURVIVAL_TUNING;
  const hazards = s.hazards;
  const health = clamp(s.health, 0, 100);
  if (s.needsRespawn || health <= tuning.criticalThreshold) return 'critical';
  const minNeed = Math.min(
    clamp(s.hydration, 0, 100),
    clamp(s.nutrition, 0, 100),
    clamp(s.warmth, 0, 100),
    clamp(s.air, 0, 100),
  );
  if (minNeed <= tuning.criticalThreshold || health <= tuning.warningThreshold) return 'critical';
  if (minNeed <= tuning.warningThreshold || hazards?.hypoxia) return 'warning';
  if (minNeed <= tuning.advisoryThreshold || hazards?.chilled || hazards?.overheated) {
    return 'advisory';
  }
  return 'nominal';
}

/**
 * Advances `state` in place by `dtS` seconds deterministically.
 * Zero heap allocations and NaN-safe on every input.
 */
export function stepSurvivalState(
  state: SurvivalState,
  inputs: Readonly<SurvivalStepInputs>,
  dtS: number,
  t: Readonly<SurvivalTuning> = DEFAULT_SURVIVAL_TUNING,
  profile?: Readonly<SurvivalProfile>,
): void {
  if (!state || typeof state !== 'object' || !state.active) return;
  if (!inputs || typeof inputs !== 'object' || !state.hazards) return;
  const tuning = t && typeof t === 'object' ? t : DEFAULT_SURVIVAL_TUNING;
  const dt = Number.isFinite(dtS) && dtS > 0 ? Math.min(300, dtS) : 0;
  const hasProfile = profile != null && typeof profile === 'object';
  const waterRate = hasProfile ? Math.max(0, finiteOr(profile.waterRate, 1)) : 1;
  const foodRate = hasProfile ? Math.max(0, finiteOr(profile.foodRate, 1)) : 1;
  const profileHeatBiasC = hasProfile ? clamp(finiteOr(profile.heatBiasC, 0), -50, 50) : 0;
  const nightDropC =
    hasProfile && Number.isFinite(profile.coldNightDropC)
      ? Math.max(0, profile.coldNightDropC)
      : tuning.shadowNightDropC;

  const altM = finiteOr(inputs.altitudeM, 0);
  const sunVis = clamp(finiteOr(inputs.sunVisible, 1), 0, 1);
  const biomeHeatC = clamp(finiteOr(inputs.biomeHeatC, 0) + profileHeatBiasC, -50, 50);
  const precipCool = clamp(finiteOr(inputs.precipCooling, 0), 0, 1);
  const windMps = Math.max(0, finiteOr(inputs.windMps, 0));
  const breachProx = clamp(finiteOr(inputs.breachProximity, 0), 0, 1);
  const rawAirDensity = clamp(finiteOr(inputs.airDensity, 1), 0, 1);
  const effectiveAirDensity = clamp(rawAirDensity * (1 - breachProx * 0.9), 0, 1);
  state.airDensity = effectiveAirDensity;

  // Wetness saturates in surface water or steady precipitation and dries gradually in air.
  state.wetness = clamp(state.wetness, 0, 1);
  if (inputs.inWater) {
    state.wetness = 1;
  } else {
    const precipWetTarget = precipCool * 0.65;
    if (state.wetness < precipWetTarget) {
      state.wetness = Math.min(precipWetTarget, state.wetness + 0.08 * dt);
    } else {
      const dryRate = inputs.sheltered ? 0.08 : 0.02 + Math.min(0.03, windMps * 0.002);
      state.wetness = Math.max(0, state.wetness - dryRate * dt);
    }
  }

  // Ambient temperature from comfort baseline, biome/ring heat bias, shadow-square night,
  // altitude lapse rate, precipitation, and wind-wet chill.
  const shadowChill = (1 - sunVis) * nightDropC;
  const stalledChill = inputs.stalledPlate ? tuning.stalledPlateExtraDropC * (1 - sunVis * 0.5) : 0;
  const lapseChill = Math.max(0, altM) * tuning.lapseRateCPerM;
  const precipDrop = precipCool * tuning.precipChillDropC;
  const wetDrop = state.wetness * tuning.wetChillDropC * (1 + Math.min(1, windMps * 0.08));
  const rawTempC =
    tuning.comfortTempC +
    biomeHeatC -
    shadowChill -
    stalledChill -
    lapseChill -
    precipDrop -
    wetDrop;
  state.ambientTempC = clamp(rawTempC, -200, 120);

  state.sheltered = Boolean(inputs.sheltered);
  state.pressurized = Boolean(inputs.pressurized);
  state.hazards.sheltered = state.sheltered;

  if (state.needsRespawn || state.health <= 0) {
    state.health = 0;
    state.needsRespawn = true;
    state.hazards.incapacitated = true;
    state.alert = 'critical';
    syncAllCues(state);
    return;
  }

  const prevHydration = clamp(state.hydration, 0, 100);
  const prevNutrition = clamp(state.nutrition, 0, 100);
  const prevWarmth = clamp(state.warmth, 0, 100);
  const prevAir = clamp(state.air, 0, 100);

  // Hydration & Nutrition follow play-time Expedition pacing (~25 min drink, ~75 min meal)
  // scaled by per-ring SurvivalProfile waterRate / foodRate multipliers.
  const exertFactor = inputs.exerting ? tuning.exertionMultiplier : 1;
  const heatFactor =
    state.ambientTempC > tuning.desertHeatThresholdC ? tuning.desertHydrationMultiplier : 1;
  state.hydration = clamp(
    state.hydration - tuning.hydrationBaseRatePerS * waterRate * exertFactor * heatFactor * dt,
    0,
    100,
  );
  state.nutrition = clamp(
    state.nutrition - tuning.nutritionBaseRatePerS * foodRate * exertFactor * dt,
    0,
    100,
  );

  // Freshwater crouch-drink inside shallow rivers/streams/lakes.
  if (inputs.inFreshwater && inputs.crouchDrink && dt > 0) {
    state.hydration = clamp(state.hydration + 25 * dt, 0, 100);
  }

  // Thermal warmth drifts up inside shelter/pressurized ship or mild days; drains in freezing air.
  if (state.sheltered || state.pressurized) {
    state.warmth = clamp(state.warmth + tuning.warmthShelterRecoveryPerS * dt, 0, 100);
  } else if (state.ambientTempC < tuning.coldThresholdC) {
    const coldDeficit = tuning.coldThresholdC - state.ambientTempC;
    const coldDrain = Math.min(4.5, 0.08 * coldDeficit);
    state.warmth = clamp(state.warmth - coldDrain * dt, 0, 100);
  } else {
    const warmRate = Math.min(3.5, 0.25 + (state.ambientTempC - tuning.coldThresholdC) * 0.12);
    state.warmth = clamp(state.warmth + warmRate * dt, 0, 100);
  }

  // Thin-air hypoxia above high plateaus/rims or hull breaches unless sheltered or inside ship.
  const hypoThreshold =
    Number.isFinite(tuning.hypoxiaDensityThreshold) && tuning.hypoxiaDensityThreshold > 0
      ? tuning.hypoxiaDensityThreshold
      : 0;
  const thinAirHazard =
    hypoThreshold > 0 &&
    effectiveAirDensity < hypoThreshold &&
    !state.sheltered &&
    !state.pressurized;
  if (thinAirHazard) {
    const deficit = clamp((hypoThreshold - effectiveAirDensity) / hypoThreshold, 0, 1);
    state.air = clamp(state.air - deficit * tuning.airDrainMaxRatePerS * dt, 0, 100);
  } else {
    state.air = clamp(state.air + tuning.airRecoveryRatePerS * dt, 0, 100);
  }

  // Fall impact damage with craft/glider attenuation.
  const rawFallSpeed = Math.min(1e6, Math.max(0, finiteOr(inputs.landingSpeedMps, 0)));
  const damping = clamp(finiteOr(inputs.fallDampingFactor, 1), 0, 2);
  const dampedFallSpeed = rawFallSpeed * damping;
  state.lastFallSpeedMps = dampedFallSpeed;
  if (dampedFallSpeed > tuning.safeFallSpeedMps) {
    const rawDmg = (dampedFallSpeed - tuning.safeFallSpeedMps) * tuning.fallDamagePerMps;
    const dmg = Number.isFinite(rawDmg) ? Math.max(0, rawDmg) : 100;
    state.lastFallDamage = dmg;
    state.health = clamp(state.health - dmg, 0, 100);
    state.hazards.fallImpact = true;
  } else {
    state.lastFallDamage = 0;
    state.hazards.fallImpact = false;
  }

  // Gentle health drain ONLY when a critical vital hits 0 (hypoxia/hypothermia/starvation/thirst).
  let depletedCount = 0;
  if (state.hydration <= 0) depletedCount++;
  if (state.nutrition <= 0) depletedCount++;
  if (state.warmth <= 0) depletedCount++;
  if (state.air <= 0) depletedCount += 2;
  if (depletedCount > 0) {
    state.health = clamp(
      state.health - depletedCount * tuning.criticalHealthDrainPerS * dt,
      0,
      100,
    );
  } else if (
    (state.sheltered || state.pressurized) &&
    state.hydration > tuning.warningThreshold &&
    state.nutrition > tuning.warningThreshold &&
    state.warmth > tuning.warningThreshold
  ) {
    state.health = clamp(state.health + 1.5 * dt, 0, 100);
  }

  state.hazards.dehydrated = state.hydration <= tuning.warningThreshold;
  state.hazards.hungry = state.nutrition <= tuning.warningThreshold;
  state.hazards.chilled =
    state.warmth <= tuning.warningThreshold || state.ambientTempC < tuning.coldThresholdC;
  state.hazards.hypoxia = thinAirHazard || state.air <= tuning.warningThreshold;
  state.hazards.overheated = state.ambientTempC >= tuning.hotThresholdC;
  state.hazards.incapacitated = state.health <= 0;

  if (state.health <= 0) {
    state.needsRespawn = true;
  }
  if (state.cue && typeof state.cue === 'object') {
    const address = typeof inputs.address === 'string' ? inputs.address : '';
    updateCueAndMaybeEmitQuarter(state.cue, 'hydration', prevHydration, state.hydration, address);
    updateCueAndMaybeEmitQuarter(state.cue, 'nutrition', prevNutrition, state.nutrition, address);
    updateCueAndMaybeEmitQuarter(state.cue, 'warmth', prevWarmth, state.warmth, address);
    updateCueAndMaybeEmitQuarter(state.cue, 'air', prevAir, state.air, address);
  }
  state.alert = computeAlertLevel(state, tuning);
}

/**
 * Advances `state` across `ticks` fixed `dtS` simulation steps deterministically in pure TypeScript.
 */
export function stepSurvivalHorizon(
  state: SurvivalState,
  inputs: Readonly<SurvivalStepInputs>,
  dtS: number,
  ticks: number,
  t: Readonly<SurvivalTuning> = DEFAULT_SURVIVAL_TUNING,
  profile?: Readonly<SurvivalProfile>,
): void {
  if (!Number.isFinite(ticks) || ticks <= 0) return;
  const n = Math.floor(ticks);
  if (n <= 0) return;
  for (let i = 0; i < n; i++) {
    stepSurvivalState(state, inputs, dtS, t, profile);
  }
}
