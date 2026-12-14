// Shared deterministic types and constants for multi-segment topopolis biosphere,
// amphibious riparian physiology, quad-river hydrology, double-shell thermal recovery,
// and autonomous governor policy dynamics (design 74).

export const TOPOPOLIS_MIN_SEGMENTS = 4;
export const TOPOPOLIS_DEFAULT_SEGMENTS = 8;
export const TOPOPOLIS_MAX_SEGMENTS = 16;
export const TOPOPOLIS_RIVER_LANES = 4;
export const TOPOPOLIS_COHORT_SIZE_MAX = 4;
export const TOPOPOLIS_SPRINT_STAMINA_MAX_S = 600;
export const TOPOPOLIS_THERMAL_OVERHEAT_THRESHOLD = 0.78;
export const TOPOPOLIS_THERMAL_RECOVERY_THRESHOLD = 0.28;
export const TOPOPOLIS_AQUATIC_COOLING_FACTOR = 8;

export const TOPOPOLIS_CLADE_IDS = [
  'riparianTimber',
  'fruitingOrchards',
  'benthicFlora',
  'radialPollinators',
  'riverShoals',
  'avianGuild',
  'draftHerbivores',
  'apexRiparians',
] as const;

export type TopopolisCladeId = (typeof TOPOPOLIS_CLADE_IDS)[number];

export type TopopolisGaitMode =
  | 'torpedo-swim'
  | 'float-recover'
  | 'bank-vault'
  | 'quadruped-lope'
  | 'bipedal-waddle';

export type TopopolisScenarioId =
  | 'nominal'
  | 'impeller-outage'
  | 'lamp-failure'
  | 'radiator-fouling'
  | 'policy-relaxation'
  | 'relocation-surge'
  | 'metallurgy-leak';

export const TOPOPOLIS_SCENARIO_IDS: readonly TopopolisScenarioId[] = [
  'nominal',
  'impeller-outage',
  'lamp-failure',
  'radiator-fouling',
  'policy-relaxation',
  'relocation-surge',
  'metallurgy-leak',
];

export interface TopopolisControlOverrides {
  impellerPowerScale: number;
  lampDutyScale: number;
  radiatorEfficiencyScale: number;
  governorStrictness: number;
  traceMetalSupplyScale: number;
  activeScenario: TopopolisScenarioId;
}

export interface TopopolisRiverLaneState {
  readonly laneIndex: number;
  /** +1 for foreward lanes (0, 2); -1 for aftward counter-flow lanes (1, 3). */
  readonly directionSign: -1 | 1;
  flowSpeedMS: number;
  impellerOutput: number;
  dissolvedOxygen: number;
  clarity: number;
  bioFiltration: number;
  sedimentLoad: number;
  tracerConc: number;
}

export interface TopopolisAmphibiousCohortState {
  cohortCount: number;
  meanCohortSize: number;
  juvenileRatio: number;
  gait: TopopolisGaitMode;
  isAquatic: boolean;
  isSprinting: boolean;
  thermalLoad: number;
  staminaS: number;
  aquaticCoolingRate: number;
  terrestrialHeatRate: number;
  catamarans: number;
  paddleBarges: number;
  toolUseAptitude: number;
  overcrowdingPressure: number;
}

export interface TopopolisSegmentState {
  readonly segmentIndex: number;
  readonly axialNorm: number;
  readonly borealFactor: number;
  isDayPhase: boolean;
  baffleOcclusion: number;
  lampOutput: number;
  irradiance: number;
  tempC: number;
  outerShellTempK: number;
  thermoelectricMW: number;
  radiatorRejectionMW: number;
  borealIceFraction: number;
  meanFlowSpeedMS: number;
  meanDissolvedOxygen: number;
  meanClarity: number;
  lanes: TopopolisRiverLaneState[];
  clades: Record<TopopolisCladeId, number>;
  amphibious: TopopolisAmphibiousCohortState;
}

export interface TopopolisGovernorState {
  surveillanceCoverage: number;
  preSteamTechIndex: number;
  traceMetalReserve: number;
  coinageCirculation: number;
  enforcementAuxiliaries: number;
  relocationEvents: number;
  activeDispersalPulse: number;
  dissidentTechnicians: number;
  interventionPressure: number;
}

export interface TopopolisBiosphereState {
  seed: number;
  rngState: number;
  stepCount: number;
  simHours: number;
  simYears: number;
  segmentCount: number;
  controls: TopopolisControlOverrides;
  segments: TopopolisSegmentState[];
  governor: TopopolisGovernorState;
}

export interface TopopolisBiosphereSummary {
  simHours: number;
  simYears: number;
  stepCount: number;
  segmentCount: number;
  activeScenario: TopopolisScenarioId;
  meanTempC: number;
  meanDissolvedOxygen: number;
  meanClarity: number;
  meanFlowSpeedMS: number;
  meanIceFraction: number;
  totalThermoelectricMW: number;
  totalRadiatorRejectionMW: number;
  totalCatamarans: number;
  totalPaddleBarges: number;
  meanCohortSize: number;
  meanToolUseAptitude: number;
  cladeTotals: Record<TopopolisCladeId, number>;
  preSteamTechIndex: number;
  surveillanceCoverage: number;
  dissidentTechnicians: number;
  relocationEvents: number;
  interventionPressure: number;
}
