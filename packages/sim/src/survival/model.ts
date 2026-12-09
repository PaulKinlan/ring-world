// Pure, deterministic zero-allocation M5 survival kernel (`packages/sim/src/survival/model.ts`).
// Strictly opt-in (`active === false` when `?flags=survival` is off).
import { DEFAULT_SURVIVAL_TUNING } from './tuning.ts';
import type {
  SurvivalAlertLevel,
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
  const health = clamp(s.health, 0, 100);
  if (s.needsRespawn || health <= t.criticalThreshold) return 'critical';
  const minNeed = Math.min(
    clamp(s.hydration, 0, 100),
    clamp(s.nutrition, 0, 100),
    clamp(s.warmth, 0, 100),
    clamp(s.air, 0, 100),
  );
  if (minNeed <= t.criticalThreshold || health <= t.warningThreshold) return 'critical';
  if (minNeed <= t.warningThreshold || s.hazards.hypoxia) return 'warning';
  if (minNeed <= t.advisoryThreshold || s.hazards.chilled || s.hazards.overheated) {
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
): void {
  if (!state.active) return;
  const dt = Number.isFinite(dtS) && dtS > 0 ? Math.min(300, dtS) : 0;

  const altM = finiteOr(inputs.altitudeM, 0);
  const sunVis = clamp(finiteOr(inputs.sunVisible, 1), 0, 1);
  const biomeHeatC = clamp(finiteOr(inputs.biomeHeatC, 0), -50, 50);
  const precipCool = clamp(finiteOr(inputs.precipCooling, 0), 0, 1);
  const windMps = Math.max(0, finiteOr(inputs.windMps, 0));
  const breachProx = clamp(finiteOr(inputs.breachProximity, 0), 0, 1);
  const rawAirDensity = clamp(finiteOr(inputs.airDensity, 1), 0, 1);
  const effectiveAirDensity = clamp(rawAirDensity * (1 - breachProx * 0.9), 0, 1);
  state.airDensity = effectiveAirDensity;

  // Recover any externally corrupted non-finite vitals cleanly before hazard escalation.
  state.hydration = clamp(state.hydration, 0, 100);
  state.nutrition = clamp(state.nutrition, 0, 100);
  state.warmth = clamp(state.warmth, 0, 100);
  state.air = clamp(state.air, 0, 100);
  state.health = clamp(state.health, 0, 100);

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

  // Ambient temperature from comfort baseline, biome anomaly, shadow-square night, altitude
  // lapse rate, precipitation, and wind-wet chill.
  const shadowChill = (1 - sunVis) * t.shadowNightDropC;
  const stalledChill = inputs.stalledPlate ? t.stalledPlateExtraDropC * (1 - sunVis * 0.5) : 0;
  const lapseChill = Math.max(0, altM) * t.lapseRateCPerM;
  const precipDrop = precipCool * t.precipChillDropC;
  const wetDrop = state.wetness * t.wetChillDropC * (1 + Math.min(1, windMps * 0.08));
  const rawTempC =
    t.comfortTempC + biomeHeatC - shadowChill - stalledChill - lapseChill - precipDrop - wetDrop;
  state.ambientTempC = clamp(rawTempC, -200, 120);

  state.sheltered = inputs.sheltered;
  state.pressurized = inputs.pressurized;
  state.hazards.sheltered = inputs.sheltered;

  if (state.needsRespawn || state.health <= 0) {
    state.health = 0;
    state.needsRespawn = true;
    state.hazards.incapacitated = true;
    state.alert = 'critical';
    return;
  }

  // Hydration & Nutrition gently pace expeditions (~1 meal + ~3.5 drinks per ring day).
  const exertFactor = inputs.exerting ? t.exertionMultiplier : 1;
  const heatFactor = state.ambientTempC > t.desertHeatThresholdC ? t.desertHydrationMultiplier : 1;
  state.hydration = clamp(
    state.hydration - t.hydrationBaseRatePerS * exertFactor * heatFactor * dt,
    0,
    100,
  );
  state.nutrition = clamp(state.nutrition - t.nutritionBaseRatePerS * exertFactor * dt, 0, 100);

  // Freshwater crouch-drink inside shallow rivers/streams/lakes.
  if (inputs.inFreshwater && inputs.crouchDrink && dt > 0) {
    state.hydration = clamp(state.hydration + 25 * dt, 0, 100);
  }

  // Thermal warmth drifts up inside shelter/pressurized ship or mild days; drains in freezing air.
  if (inputs.sheltered || inputs.pressurized) {
    state.warmth = clamp(state.warmth + t.warmthShelterRecoveryPerS * dt, 0, 100);
  } else if (state.ambientTempC < t.coldThresholdC) {
    const coldDeficit = t.coldThresholdC - state.ambientTempC;
    const coldDrain = Math.min(4.5, 0.08 * coldDeficit);
    state.warmth = clamp(state.warmth - coldDrain * dt, 0, 100);
  } else {
    const warmRate = Math.min(3.5, 0.25 + (state.ambientTempC - t.coldThresholdC) * 0.12);
    state.warmth = clamp(state.warmth + warmRate * dt, 0, 100);
  }

  // Thin-air hypoxia above high plateaus/rims or hull breaches unless sheltered or inside ship.
  const thinAirHazard =
    effectiveAirDensity < t.hypoxiaDensityThreshold && !inputs.sheltered && !inputs.pressurized;
  if (thinAirHazard) {
    const deficit = clamp(
      (t.hypoxiaDensityThreshold - effectiveAirDensity) / t.hypoxiaDensityThreshold,
      0,
      1,
    );
    state.air = clamp(state.air - deficit * t.airDrainMaxRatePerS * dt, 0, 100);
  } else {
    state.air = clamp(state.air + t.airRecoveryRatePerS * dt, 0, 100);
  }

  // Fall impact damage with craft/glider attenuation.
  const rawFallSpeed = Math.max(0, finiteOr(inputs.landingSpeedMps, 0));
  const damping = clamp(finiteOr(inputs.fallDampingFactor, 1), 0, 2);
  const dampedFallSpeed = rawFallSpeed * damping;
  state.lastFallSpeedMps = dampedFallSpeed;
  const safeFall = Math.max(
    0,
    finiteOr(t.safeFallSpeedMps, DEFAULT_SURVIVAL_TUNING.safeFallSpeedMps),
  );
  const dmgRate = Math.max(
    0,
    finiteOr(t.fallDamagePerMps, DEFAULT_SURVIVAL_TUNING.fallDamagePerMps),
  );
  if (dt > 0 && dampedFallSpeed > safeFall) {
    const dmg = Math.max(0, finiteOr((dampedFallSpeed - safeFall) * dmgRate, 0));
    state.lastFallDamage = dmg;
    state.health = clamp(state.health - dmg, 0, 100);
    state.hazards.fallImpact = dmg > 0;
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
    state.health = clamp(state.health - depletedCount * t.criticalHealthDrainPerS * dt, 0, 100);
  } else if (
    (inputs.sheltered || inputs.pressurized) &&
    state.hydration > t.warningThreshold &&
    state.nutrition > t.warningThreshold &&
    state.warmth > t.warningThreshold
  ) {
    state.health = clamp(state.health + 1.5 * dt, 0, 100);
  }

  state.hazards.dehydrated = state.hydration <= t.warningThreshold;
  state.hazards.hungry = state.nutrition <= t.warningThreshold;
  state.hazards.chilled =
    state.warmth <= t.warningThreshold || state.ambientTempC < t.coldThresholdC;
  state.hazards.hypoxia = thinAirHazard || state.air <= t.warningThreshold;
  state.hazards.overheated = state.ambientTempC >= t.hotThresholdC;
  state.hazards.incapacitated = state.health <= 0;

  if (state.health <= 0) {
    state.needsRespawn = true;
  }
  state.alert = computeAlertLevel(state, t);
}
