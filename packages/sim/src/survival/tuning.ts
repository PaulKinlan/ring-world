// Calm M5 survival tuning constants derived from `docs/design/27-survival.md`.
// Explore-friendly pacing: ~1 full meal + ~3.5 drinks across an 86,400 s ring day on temperate terrain.
import type { SurvivalTuning } from './types.ts';

const RING_DAY_S = 86_400;

export const DEFAULT_SURVIVAL_TUNING: SurvivalTuning = {
  comfortTempC: 21,
  lapseRateCPerM: 0.0065,
  shadowNightDropC: 16,
  stalledPlateExtraDropC: 12,
  wetChillDropC: 7,
  precipChillDropC: 6,
  hydrationBaseRatePerS: 350 / RING_DAY_S,
  nutritionBaseRatePerS: 100 / RING_DAY_S,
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
  criticalHealthDrainPerS: 1.5,
  advisoryThreshold: 40,
  warningThreshold: 25,
  criticalThreshold: 10,
  defaultShelterRadiusM: 18,
  respawnHealth: 75,
  respawnHydration: 65,
  respawnNutrition: 65,
  respawnWarmth: 75,
};
