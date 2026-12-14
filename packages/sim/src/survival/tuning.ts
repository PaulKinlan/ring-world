// Play-time M5 survival tuning constants derived from `docs/design/75-survival-mode.md` §4.
// Temperate Expedition pacing: ~25 min per drink (~2.4 drinks/hr), ~75 min per meal,
// and ~5 min full-to-zero health drain when a need stays empty.
import type { SurvivalTuning } from './types.ts';

const WATER_POOL_DURATION_S = 25 * 60;
const FOOD_POOL_DURATION_S = 75 * 60;
const EMPTY_NEED_HEALTH_DURATION_S = 5 * 60;

export const DEFAULT_SURVIVAL_TUNING: SurvivalTuning = {
  comfortTempC: 21,
  lapseRateCPerM: 0.0065,
  shadowNightDropC: 16,
  stalledPlateExtraDropC: 12,
  wetChillDropC: 7,
  precipChillDropC: 6,
  hydrationBaseRatePerS: 100 / WATER_POOL_DURATION_S,
  nutritionBaseRatePerS: 100 / FOOD_POOL_DURATION_S,
  desertHeatThresholdC: 32,
  desertHydrationMultiplier: 1.75,
  exertionMultiplier: 1.8,
  coldThresholdC: 6,
  hotThresholdC: 36,
  hypoxiaDensityThreshold: 0.62,
  airRecoveryRatePerS: 20,
  airDrainMaxRatePerS: 8,
  warmthShelterRecoveryPerS: 12,
  safeFallSpeedMps: 8.5,
  fallDamagePerMps: 4.5,
  criticalHealthDrainPerS: 100 / EMPTY_NEED_HEALTH_DURATION_S,
  advisoryThreshold: 40,
  warningThreshold: 25,
  criticalThreshold: 10,
  defaultShelterRadiusM: 18,
  respawnHealth: 75,
  respawnHydration: 65,
  respawnNutrition: 65,
  respawnWarmth: 75,
};
