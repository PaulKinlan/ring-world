// Closed-loop 8-clade trophic web and amphibious riparian physiology / vessel state machine
// for multi-segment topopolis habitats (design 74).
// Pure deterministic arithmetic via @arcward/detmath (zero banned Math.* / ** / Date.now).
import { clamp, lerp } from '@arcward/detmath';
import {
  TOPOPOLIS_AQUATIC_COOLING_FACTOR,
  TOPOPOLIS_COHORT_SIZE_MAX,
  TOPOPOLIS_SPRINT_STAMINA_MAX_S,
  TOPOPOLIS_THERMAL_OVERHEAT_THRESHOLD,
  TOPOPOLIS_THERMAL_RECOVERY_THRESHOLD,
  type TopopolisAmphibiousCohortState,
  type TopopolisControlOverrides,
  type TopopolisGovernorState,
  type TopopolisSegmentState,
} from './types.ts';

export interface TopopolisPhysiologyIntent {
  readonly sprinting: boolean;
  readonly moving: boolean;
  readonly ambientTempC: number;
  readonly waterTempC: number;
  readonly waterFlowMS: number;
}

/**
 * Advances a single amphibious cohort's thermoregulation, sprint stamina (600 s max),
 * aquatic (~8x) cooling, and gait state machine over `dtS` seconds.
 */
export function stepAmphibiousPhysiologyStep(
  cohort: TopopolisAmphibiousCohortState,
  intent: TopopolisPhysiologyIntent,
  dtS: number,
): void {
  const safeDt = clamp(Number.isFinite(dtS) ? dtS : 1, 0, 120);
  const ambientHeatStress = clamp((intent.ambientTempC - 16) / 24, -0.15, 0.9);
  const waterSinkFactor = clamp(
    1 + (20 - intent.waterTempC) * 0.03 + intent.waterFlowMS * 0.08,
    0.7,
    1.8,
  );
  const basePassiveCool = 0.00045;
  const aquaticCoolRate = basePassiveCool * TOPOPOLIS_AQUATIC_COOLING_FACTOR * waterSinkFactor;
  const landHeatRate =
    (intent.sprinting ? 0.0022 : intent.moving ? 0.00075 : 0.00018) *
    (1 + Math.max(0, ambientHeatStress));

  cohort.aquaticCoolingRate = aquaticCoolRate;
  cohort.terrestrialHeatRate = landHeatRate;

  if (cohort.gait === 'bank-vault') {
    cohort.isAquatic = false;
    cohort.isSprinting = false;
    cohort.staminaS = clamp(cohort.staminaS + safeDt * 0.45, 0, TOPOPOLIS_SPRINT_STAMINA_MAX_S);
    cohort.thermalLoad = clamp(cohort.thermalLoad - safeDt * basePassiveCool * 0.8, 0, 1);
    cohort.gait = intent.sprinting && cohort.staminaS > 180 ? 'quadruped-lope' : 'bipedal-waddle';
    return;
  }

  if (cohort.isAquatic) {
    cohort.isSprinting = false;
    cohort.thermalLoad = clamp(cohort.thermalLoad - safeDt * aquaticCoolRate, 0, 1);
    const swimCost = cohort.gait === 'torpedo-swim' ? 0.32 : -1.15;
    cohort.staminaS = clamp(cohort.staminaS - safeDt * swimCost, 0, TOPOPOLIS_SPRINT_STAMINA_MAX_S);
    if (cohort.thermalLoad <= TOPOPOLIS_THERMAL_RECOVERY_THRESHOLD && cohort.staminaS >= 240) {
      cohort.gait = 'bank-vault';
      cohort.isAquatic = false;
    } else if (cohort.gait === 'torpedo-swim' && cohort.thermalLoad <= 0.45) {
      cohort.gait = 'float-recover';
    } else if (cohort.gait === 'float-recover' && cohort.thermalLoad > 0.56) {
      cohort.gait = 'torpedo-swim';
    }
    return;
  }

  // Terrestrial gait (furred insulation accelerates thermal build-up under gallop sprint).
  cohort.isSprinting = Boolean(intent.sprinting && cohort.staminaS > 40);
  const netThermalDelta = landHeatRate - basePassiveCool * 0.45;
  cohort.thermalLoad = clamp(cohort.thermalLoad + safeDt * netThermalDelta, 0, 1);
  if (cohort.isSprinting) {
    cohort.staminaS = clamp(cohort.staminaS - safeDt, 0, TOPOPOLIS_SPRINT_STAMINA_MAX_S);
    cohort.gait = 'quadruped-lope';
  } else {
    cohort.staminaS = clamp(cohort.staminaS + safeDt * 0.75, 0, TOPOPOLIS_SPRINT_STAMINA_MAX_S);
    cohort.gait = 'bipedal-waddle';
  }

  if (cohort.thermalLoad >= TOPOPOLIS_THERMAL_OVERHEAT_THRESHOLD || cohort.staminaS <= 60) {
    cohort.isAquatic = true;
    cohort.isSprinting = false;
    cohort.gait = 'torpedo-swim';
  }
}

/**
 * Advances the 8-clade closed-loop segment ecosystem over `dtDays`.
 * Driven by local illumination, water oxygenation, clarity, filtration, and boreal ice.
 */
export function stepSegmentEcology(seg: TopopolisSegmentState, dtDays: number): void {
  const step = clamp(dtDays, 0.01, 10) * 0.018;
  const c = seg.clades;
  const light = clamp(seg.irradiance * (1 - 0.65 * seg.borealIceFraction), 0.12, 1.35);
  const warm = clamp(1 - Math.abs(seg.tempC - 16) / 34, 0.25, 1.15);
  const waterQual = clamp(seg.meanDissolvedOxygen * 0.55 + seg.meanClarity * 0.45, 0.08, 1.2);
  const nocturnalFactor = clamp(
    1.25 - 0.55 * seg.irradiance + seg.baffleOcclusion * 0.35,
    0.45,
    1.35,
  );

  const timber = c.riparianTimber;
  const orchards = c.fruitingOrchards;
  const benthic = c.benthicFlora;
  const pollinators = c.radialPollinators;
  const shoals = c.riverShoals;
  const avians = c.avianGuild;
  const herbivores = c.draftHerbivores;
  const apex = c.apexRiparians;

  const herbivoreGraze = (herbivores * (timber + orchards)) / (0.45 + timber + orchards);
  const pollinationBoost = 0.68 + 0.52 * pollinators;
  const shoalForage = (shoals * benthic) / (0.28 + benthic);
  const avianForage =
    (avians * (pollinators + shoals * 0.65)) / (0.35 + pollinators + shoals * 0.65);
  const apexPrey =
    (apex * (shoals * 0.6 + herbivores * 0.55 + avians * 0.25) * nocturnalFactor) /
    (0.42 + shoals + herbivores);

  const dTimber =
    timber * (0.48 * light * warm * (1 - timber / 1.45)) - 0.14 * herbivoreGraze + 0.015;
  const dOrchards =
    orchards * (0.52 * light * warm * pollinationBoost * (1 - orchards / 1.35)) -
    0.16 * herbivoreGraze +
    0.014;
  const dBenthic =
    benthic * (0.62 * waterQual * (0.55 + 0.45 * light) * (1 - benthic / 1.4)) -
    0.26 * shoalForage +
    0.016;
  const dPollinators =
    pollinators * (0.46 * (orchards + 0.45 * timber) * warm * (1 - pollinators / 1.25)) -
    0.19 * avianForage +
    0.012;
  const dShoals =
    shoals * (0.54 * waterQual * benthic * (1 - shoals / 1.35)) -
    0.14 * apexPrey -
    0.08 * avianForage +
    0.012;
  const dAvians =
    avians * (0.38 * (pollinators + 0.55 * shoals) * (1 - avians / 1.2)) - 0.11 * apexPrey + 0.01;
  const dHerbivores =
    herbivores * (0.42 * (0.6 * orchards + 0.45 * timber) * warm * (1 - herbivores / 1.25)) -
    0.19 * apexPrey +
    0.01;
  const dApex =
    apex * (0.34 * (shoals * 0.55 + herbivores * 0.6) * nocturnalFactor * (1 - apex / 1.15)) -
    0.08 * apex +
    0.008;

  c.riparianTimber = clamp(timber + step * dTimber, 0.06, 1.65);
  c.fruitingOrchards = clamp(orchards + step * dOrchards, 0.05, 1.55);
  c.benthicFlora = clamp(benthic + step * dBenthic, 0.06, 1.6);
  c.radialPollinators = clamp(pollinators + step * dPollinators, 0.05, 1.45);
  c.riverShoals = clamp(shoals + step * dShoals, 0.05, 1.55);
  c.avianGuild = clamp(avians + step * dAvians, 0.04, 1.4);
  c.draftHerbivores = clamp(herbivores + step * dHerbivores, 0.05, 1.45);
  c.apexRiparians = clamp(apex + step * dApex, 0.04, 1.35);
}

/**
 * Updates amphibious cohort demographics (strict `<= 4` cap + precocial juvenile ratio),
 * catamaran and draft-herbivore paddlewheel barge activity, and slow multi-generational
 * tool-use aptitude drift moderated by governor policy & trace-metal availability.
 */
export function stepSegmentAmphibiousCohorts(
  seg: TopopolisSegmentState,
  gov: TopopolisGovernorState,
  controls: TopopolisControlOverrides,
  dtDays: number,
  cycleSubSecondS: number,
): void {
  const co = seg.amphibious;
  const c = seg.clades;
  const forageIndex = clamp(
    0.45 * c.riverShoals + 0.35 * c.fruitingOrchards + 0.2 * c.riparianTimber,
    0.05,
    1.4,
  );
  const thermalDiffStress = Math.max(0, seg.tempC - 21) * 0.025;

  // Macro thermoregulation & swimming state representative of active segment foraging/travel.
  const sprintBias = !seg.isDayPhase && co.thermalLoad < 0.65 && forageIndex < 0.85;
  stepAmphibiousPhysiologyStep(
    co,
    {
      sprinting: sprintBias,
      moving: true,
      ambientTempC: seg.tempC + thermalDiffStress * 6,
      waterTempC: clamp(seg.tempC - 4.5, 2, 26),
      waterFlowMS: seg.meanFlowSpeedMS,
    },
    clamp(cycleSubSecondS, 1, 60),
  );

  // Precocial juveniles recruit smoothly in calm oxygenated water and healthy orchard valleys.
  const recruitTarget = clamp(
    0.18 + 0.22 * forageIndex - 0.12 * gov.activeDispersalPulse,
    0.08,
    0.42,
  );
  co.juvenileRatio = lerp(co.juvenileRatio, recruitTarget, clamp(dtDays * 0.04, 0, 0.25));

  // Cohort size stays tightly capped at <= 4; overcrowding triggers dispersal split & governor alert.
  const uncappedSize =
    co.meanCohortSize + (forageIndex - 0.45) * dtDays * 0.012 - gov.activeDispersalPulse * 0.28;
  co.overcrowdingPressure = clamp(Math.max(0, uncappedSize - 3.65) * 1.4, 0, 1);
  if (uncappedSize > TOPOPOLIS_COHORT_SIZE_MAX) {
    co.cohortCount = clamp(co.cohortCount + 0.35 * dtDays * 0.05, 2, 24);
    co.meanCohortSize = clamp(uncappedSize - 0.55, 2.1, TOPOPOLIS_COHORT_SIZE_MAX);
  } else {
    const cohortDelta =
      (forageIndex * 9.5 - co.cohortCount) * dtDays * 0.008 - gov.activeDispersalPulse * 0.35;
    co.cohortCount = clamp(co.cohortCount + cohortDelta, 2, 22);
    co.meanCohortSize = clamp(uncappedSize, 1.8, TOPOPOLIS_COHORT_SIZE_MAX);
  }

  // Sailing catamarans & draft-herbivore paddlewheel barges scale with timber, flow, and herbivores.
  const navigableWater = clamp(
    (1 - seg.borealIceFraction) * (0.45 + 0.3 * seg.meanFlowSpeedMS),
    0.1,
    1.25,
  );
  const catamaranTarget = clamp(
    co.cohortCount * 0.55 * (0.4 + 0.5 * c.riparianTimber) * navigableWater,
    1,
    18,
  );
  const bargeTarget = clamp(
    co.cohortCount *
      0.38 *
      (0.25 + 0.75 * c.draftHerbivores) *
      navigableWater *
      (0.7 + 0.5 * co.toolUseAptitude),
    0.5,
    14,
  );
  const craftAlpha = clamp(dtDays * 0.04, 0, 0.2);
  co.catamarans = lerp(co.catamarans, catamaranTarget, craftAlpha);
  co.paddleBarges = lerp(co.paddleBarges, bargeTarget, craftAlpha);

  // Slow multi-generational tool-use drift (years/centuries scale).
  const dtYears = dtDays / 365;
  const leakBoost = controls.activeScenario === 'metallurgy-leak' ? 0.022 : 0;
  const policySlope =
    controls.activeScenario === 'policy-relaxation'
      ? 0.014
      : 0.004 * (1 - controls.governorStrictness * 0.85);
  const metalFactor = clamp(
    controls.traceMetalSupplyScale * (0.5 + 0.8 * gov.traceMetalReserve),
    0.05,
    1.8,
  );
  const suppression =
    controls.governorStrictness * gov.surveillanceCoverage * 0.009 +
    gov.enforcementAuxiliaries * 0.004 +
    gov.activeDispersalPulse * 0.015;
  const driftRate = (policySlope + leakBoost) * metalFactor - suppression;
  co.toolUseAptitude = clamp(co.toolUseAptitude + driftRate * dtYears * 4.5, 0.05, 1.0);
}
