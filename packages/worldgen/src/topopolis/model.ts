// Multi-segment coupled biosphere, quad-river hydrology, double-shell thermal,
// amphibious cohort physiology, and governor orchestrator (design 74).
// Pure deterministic arithmetic via @arcward/detmath & @arcward/rng (zero Math.* / ** / Date.now).
import { clamp, smoothstep } from '@arcward/detmath';
import { Pcg32, seed32 } from '@arcward/rng';
import { stepSegmentAmphibiousCohorts, stepSegmentEcology } from './clades.ts';
import {
  advectRiverLanesAcrossSegments,
  stepHabitatGovernor,
  stepSegmentInfrastructure,
} from './model-infra.ts';
import {
  TOPOPOLIS_CLADE_IDS,
  TOPOPOLIS_DEFAULT_SEGMENTS,
  TOPOPOLIS_MAX_SEGMENTS,
  TOPOPOLIS_MIN_SEGMENTS,
  TOPOPOLIS_RIVER_LANES,
  TOPOPOLIS_SCENARIO_IDS,
  TOPOPOLIS_SPRINT_STAMINA_MAX_S,
  type TopopolisBiosphereState,
  type TopopolisBiosphereSummary,
  type TopopolisCladeId,
  type TopopolisControlOverrides,
  type TopopolisGovernorState,
  type TopopolisRiverLaneState,
  type TopopolisScenarioId,
  type TopopolisSegmentState,
} from './types.ts';

function defaultControls(
  overrides?: Partial<TopopolisControlOverrides>,
): TopopolisControlOverrides {
  return {
    impellerPowerScale: clamp(overrides?.impellerPowerScale ?? 1.0, 0.05, 1.5),
    lampDutyScale: clamp(overrides?.lampDutyScale ?? 1.0, 0.05, 1.5),
    radiatorEfficiencyScale: clamp(overrides?.radiatorEfficiencyScale ?? 1.0, 0.08, 1.5),
    governorStrictness: clamp(overrides?.governorStrictness ?? 0.68, 0.02, 1.0),
    traceMetalSupplyScale: clamp(overrides?.traceMetalSupplyScale ?? 0.55, 0.05, 2.0),
    activeScenario:
      overrides?.activeScenario && TOPOPOLIS_SCENARIO_IDS.includes(overrides.activeScenario)
        ? overrides.activeScenario
        : 'nominal',
  };
}

function createInitialSegment(
  segmentIndex: number,
  segmentCount: number,
  rng: Pcg32,
): TopopolisSegmentState {
  const axialNorm = (segmentIndex + 0.5) / segmentCount;
  const borealFactor = smoothstep(0.35, 1.0, Math.abs(axialNorm * 2 - 1));
  const lanes: TopopolisRiverLaneState[] = [];
  for (let k = 0; k < TOPOPOLIS_RIVER_LANES; k++) {
    const dir: -1 | 1 = k % 2 === 0 ? 1 : -1;
    lanes.push({
      laneIndex: k,
      directionSign: dir,
      flowSpeedMS: 1.75 - 0.25 * borealFactor + rng.nextFloat() * 0.12,
      impellerOutput: 0.95 + rng.nextFloat() * 0.05,
      dissolvedOxygen: 0.84 - 0.04 * rng.nextFloat(),
      clarity: 0.82 - 0.05 * rng.nextFloat(),
      bioFiltration: 0.72 + rng.nextFloat() * 0.08,
      sedimentLoad: 0.2 + rng.nextFloat() * 0.06,
      tracerConc: 0,
    });
  }

  const baseProd = 0.76 - 0.18 * borealFactor;
  const clades: Record<TopopolisCladeId, number> = {
    riparianTimber: clamp(baseProd + rng.nextFloat() * 0.12, 0.2, 1.4),
    fruitingOrchards: clamp(baseProd * 0.9 + rng.nextFloat() * 0.1, 0.2, 1.3),
    benthicFlora: clamp(0.74 + rng.nextFloat() * 0.1, 0.2, 1.3),
    radialPollinators: clamp(0.62 + rng.nextFloat() * 0.1, 0.15, 1.1),
    riverShoals: clamp(0.68 + rng.nextFloat() * 0.12, 0.15, 1.2),
    avianGuild: clamp(0.46 + rng.nextFloat() * 0.08, 0.1, 1.0),
    draftHerbivores: clamp(0.48 + rng.nextFloat() * 0.08, 0.1, 1.1),
    apexRiparians: clamp(0.28 + rng.nextFloat() * 0.06, 0.08, 0.9),
  };

  const tempC = clamp(21 - 15 * borealFactor + (rng.nextFloat() - 0.5) * 2, -6, 32);
  return {
    segmentIndex,
    axialNorm,
    borealFactor,
    isDayPhase: segmentIndex % 2 === 0,
    baffleOcclusion: segmentIndex % 2 === 0 ? 0.2 : 0.62,
    lampOutput: segmentIndex % 2 === 0 ? 0.92 : 0.26,
    irradiance: segmentIndex % 2 === 0 ? 0.8 : 0.2,
    tempC,
    outerShellTempK: 268 - 18 * borealFactor,
    thermoelectricMW: 22 - 4 * borealFactor,
    radiatorRejectionMW: 28,
    borealIceFraction: borealFactor > 0.6 ? 0.18 * borealFactor : 0,
    meanFlowSpeedMS: 1.75 - 0.25 * borealFactor,
    meanDissolvedOxygen: 0.82,
    meanClarity: 0.8,
    lanes,
    clades,
    amphibious: {
      cohortCount: Math.round(6 + 4 * (1 - borealFactor)),
      meanCohortSize: 3.1 + rng.nextFloat() * 0.4,
      juvenileRatio: 0.24 + rng.nextFloat() * 0.04,
      gait: 'bipedal-waddle',
      isAquatic: false,
      isSprinting: false,
      thermalLoad: 0.34,
      staminaS: TOPOPOLIS_SPRINT_STAMINA_MAX_S * 0.88,
      aquaticCoolingRate: 0.0036,
      terrestrialHeatRate: 0.00075,
      catamarans: 4 + rng.nextFloat() * 2,
      paddleBarges: 2 + rng.nextFloat() * 1.5,
      toolUseAptitude: 0.24 + rng.nextFloat() * 0.04,
      overcrowdingPressure: 0,
    },
  };
}

/**
 * Creates a deterministic multi-segment topopolis biosphere simulation state (`4..16` segments, default `8`).
 */
export function createTopopolisBiosphereState(
  seed: number | bigint,
  segmentCount = TOPOPOLIS_DEFAULT_SEGMENTS,
  overrides?: Partial<TopopolisControlOverrides>,
): TopopolisBiosphereState {
  const safeCount = Math.round(
    clamp(
      Number.isFinite(segmentCount) ? segmentCount : TOPOPOLIS_DEFAULT_SEGMENTS,
      TOPOPOLIS_MIN_SEGMENTS,
      TOPOPOLIS_MAX_SEGMENTS,
    ),
  );
  const bigSeed =
    typeof seed === 'bigint' ? seed : BigInt(Number.isFinite(seed) ? Math.trunc(seed) : 1);
  const s32 = seed32(bigSeed) || 1;
  const rng = new Pcg32(bigSeed);
  const controls = defaultControls(overrides);
  const segments: TopopolisSegmentState[] = [];
  for (let i = 0; i < safeCount; i++) {
    segments.push(createInitialSegment(i, safeCount, rng));
  }
  const governor: TopopolisGovernorState = {
    surveillanceCoverage: 0.78,
    preSteamTechIndex: 0.34,
    traceMetalReserve: 0.22,
    coinageCirculation: 0.68,
    enforcementAuxiliaries: 0.52,
    relocationEvents: 0,
    activeDispersalPulse: 0,
    dissidentTechnicians: 0.14,
    interventionPressure: 0.28,
  };

  return {
    seed: s32,
    rngState: rng.nextU32(),
    stepCount: 0,
    simHours: 0,
    simYears: 0,
    segmentCount: safeCount,
    controls,
    segments,
    governor,
  };
}

/** Switches the active fault or policy scenario cleanly without resetting segment biomass. */
export function applyTopopolisScenario(
  state: TopopolisBiosphereState,
  scenarioId: TopopolisScenarioId,
): void {
  if (TOPOPOLIS_SCENARIO_IDS.includes(scenarioId)) {
    state.controls.activeScenario = scenarioId;
  }
}

/** Applies partial manual control overrides with safe numeric clamping. */
export function setTopopolisControls(
  state: TopopolisBiosphereState,
  overrides: Partial<TopopolisControlOverrides>,
): void {
  if (overrides.impellerPowerScale !== undefined && Number.isFinite(overrides.impellerPowerScale)) {
    state.controls.impellerPowerScale = clamp(overrides.impellerPowerScale, 0.05, 1.5);
  }
  if (overrides.lampDutyScale !== undefined && Number.isFinite(overrides.lampDutyScale)) {
    state.controls.lampDutyScale = clamp(overrides.lampDutyScale, 0.05, 1.5);
  }
  if (
    overrides.radiatorEfficiencyScale !== undefined &&
    Number.isFinite(overrides.radiatorEfficiencyScale)
  ) {
    state.controls.radiatorEfficiencyScale = clamp(overrides.radiatorEfficiencyScale, 0.08, 1.5);
  }
  if (overrides.governorStrictness !== undefined && Number.isFinite(overrides.governorStrictness)) {
    state.controls.governorStrictness = clamp(overrides.governorStrictness, 0.02, 1.0);
  }
  if (
    overrides.traceMetalSupplyScale !== undefined &&
    Number.isFinite(overrides.traceMetalSupplyScale)
  ) {
    state.controls.traceMetalSupplyScale = clamp(overrides.traceMetalSupplyScale, 0.05, 2.0);
  }
  if (overrides.activeScenario && TOPOPOLIS_SCENARIO_IDS.includes(overrides.activeScenario)) {
    state.controls.activeScenario = overrides.activeScenario;
  }
}

/**
 * Advances the coupled multi-segment topopolis simulation deterministically by `dtHours` (default `6 h`).
 * Zero heap allocations in the hot step path.
 */
export function stepTopopolisBiosphere(state: TopopolisBiosphereState, dtHours = 6): void {
  const safeHours = clamp(Number.isFinite(dtHours) ? dtHours : 6, 0.1, 72);
  const dtDays = safeHours / 24;
  state.simHours += safeHours;
  state.simYears = state.simHours / 8760;
  state.stepCount += 1;

  // Lightweight deterministic LCG step without heap allocation.
  state.rngState = (Math.imul(1664525, state.rngState) + 1013904223) >>> 0;
  const subSecondPulse = 12 + (state.rngState & 15);

  const n = state.segments.length;
  for (let i = 0; i < n; i++) {
    const seg = state.segments[i];
    if (!seg) continue;
    stepSegmentInfrastructure(seg, state.controls, state.simHours, dtDays);
    stepSegmentEcology(seg, dtDays);
    stepSegmentAmphibiousCohorts(seg, state.governor, state.controls, dtDays, subSecondPulse);
  }
  advectRiverLanesAcrossSegments(state.segments, dtDays);
  stepHabitatGovernor(state.governor, state.segments, state.controls, dtDays);
}

/** Advances the simulation over multi-year intervals cleanly in bounded sub-steps. */
export function advanceTopopolisYears(
  state: TopopolisBiosphereState,
  years: number,
  stepsPerYear = 128,
): void {
  const safeYears = clamp(Number.isFinite(years) ? years : 1, 0, 1000);
  if (safeYears <= 0) return;
  const totalHours = safeYears * 8760;
  const requestedSteps = Math.round(safeYears * clamp(stepsPerYear, 12, 365));
  const minStepsFor72h = Math.ceil(totalHours / 72);
  const totalSteps = Math.max(1, requestedSteps, minStepsFor72h);
  const dtHours = totalHours / totalSteps;
  for (let i = 0; i < totalSteps; i++) {
    stepTopopolisBiosphere(state, dtHours);
  }
}

/** Computes aggregated cross-segment metrics for UI telemetry and invariant verification. */
export function summarizeTopopolisBiosphere(
  state: TopopolisBiosphereState,
): TopopolisBiosphereSummary {
  const n = Math.max(1, state.segments.length);
  const cladeTotals: Record<TopopolisCladeId, number> = {
    riparianTimber: 0,
    fruitingOrchards: 0,
    benthicFlora: 0,
    radialPollinators: 0,
    riverShoals: 0,
    avianGuild: 0,
    draftHerbivores: 0,
    apexRiparians: 0,
  };
  let tempSum = 0;
  let doSum = 0;
  let claritySum = 0;
  let flowSum = 0;
  let iceSum = 0;
  let thermoSum = 0;
  let radSum = 0;
  let catSum = 0;
  let bargeSum = 0;
  let cohortSizeSum = 0;
  let toolSum = 0;

  for (let i = 0; i < state.segments.length; i++) {
    const seg = state.segments[i];
    if (!seg) continue;
    tempSum += seg.tempC;
    doSum += seg.meanDissolvedOxygen;
    claritySum += seg.meanClarity;
    flowSum += seg.meanFlowSpeedMS;
    iceSum += seg.borealIceFraction;
    thermoSum += seg.thermoelectricMW;
    radSum += seg.radiatorRejectionMW;
    catSum += seg.amphibious.catamarans;
    bargeSum += seg.amphibious.paddleBarges;
    cohortSizeSum += seg.amphibious.meanCohortSize;
    toolSum += seg.amphibious.toolUseAptitude;
    for (const cladeId of TOPOPOLIS_CLADE_IDS) {
      cladeTotals[cladeId] += seg.clades[cladeId];
    }
  }
  for (const cladeId of TOPOPOLIS_CLADE_IDS) {
    cladeTotals[cladeId] /= n;
  }

  return {
    simHours: state.simHours,
    simYears: state.simYears,
    stepCount: state.stepCount,
    segmentCount: state.segmentCount,
    activeScenario: state.controls.activeScenario,
    meanTempC: tempSum / n,
    meanDissolvedOxygen: doSum / n,
    meanClarity: claritySum / n,
    meanFlowSpeedMS: flowSum / n,
    meanIceFraction: iceSum / n,
    totalThermoelectricMW: thermoSum,
    totalRadiatorRejectionMW: radSum,
    totalCatamarans: catSum,
    totalPaddleBarges: bargeSum,
    meanCohortSize: cohortSizeSum / n,
    meanToolUseAptitude: toolSum / n,
    cladeTotals,
    preSteamTechIndex: state.governor.preSteamTechIndex,
    surveillanceCoverage: state.governor.surveillanceCoverage,
    dissidentTechnicians: state.governor.dissidentTechnicians,
    relocationEvents: state.governor.relocationEvents,
    interventionPressure: state.governor.interventionPressure,
  };
}
