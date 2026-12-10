// Types and tuning constants for the Layer-5 frame-sliced ecology simulation driver
// (docs/design/12-living-world.md, docs/tasks/worldgen-ecology-grid.md, #537 / #1222).
import {
  ECOLOGY_FLAG,
  type EcologicalRole,
  type EcologyStepConfig,
  type SeasonForcing,
} from '@arcward/worldgen';

/** Canonical feature flag gating live ecology stepping in `@arcward/sim`. */
export const ECOLOGY_SIM_FLAG = ECOLOGY_FLAG;

/** Default cell budget for live runtime ecology stepping (smooth bilinear sampling, low RAM). */
export const ECOLOGY_SIM_DEFAULT_MAX_CELLS = 2048;

/** Default columns stepped per simulation tick so each tick stays well inside < 0.25 ms CPU. */
export const ECOLOGY_SIM_DEFAULT_COLS_PER_TICK = 16;

/** Default deterministic warmup ticks executed when initialising a fresh ring grid. */
export const ECOLOGY_SIM_DEFAULT_WARMUP_STEPS = 8;

/** Maximum queued pending impulses retained between step boundaries (prevents unbounded growth). */
export const ECOLOGY_SIM_MAX_QUEUED_IMPULSES = 1024;

export interface EcologySimOptions {
  /** Override maximum grid cells (defaults to `ECOLOGY_SIM_DEFAULT_MAX_CELLS`). */
  readonly maxCells?: number;
  /** Override species cap (defaults to `ECOLOGY_MAX_SPECIES`). */
  readonly maxSpecies?: number;
  /** Override deterministic warmup steps on fresh ring init. */
  readonly warmupSteps?: number;
  /** Columns stepped per sim tick while a grid step is active (`>= 1`). */
  readonly colsPerTick?: number;
  /** Game seconds per full ecology step (defaults to `ECOLOGY_DEFAULT_STEP_GAME_S`). */
  readonly stepGameS?: number;
  /** Optional step-rate override passed to `stepEcologyCols`. */
  readonly stepConfig?: Readonly<EcologyStepConfig>;
}

/** Allocation-free local ecology snapshot sampled around the player or a queried `RingPos`. */
export interface EcologyLocalSample {
  stepIndex: number;
  /** Season phase in `[0, 65_535]` (`0` = spring, `16_384` = peak summer, `49_152` = trough winter). */
  phaseQ16: number;
  /** Seasonal temperature shift from baseline, °C. */
  tempDeltaC: number;
  /** Seasonal wetness multiplier (`1.0` nominal). */
  wetnessScale: number;
  /** Seasonal producer growth multiplier (`1.0` nominal). */
  growthScale: number;
  /** Sum of normalized producer abundances (`[0, speciesCount]`). */
  totalProducer: number;
  /** Sum of normalized non-producer consumer/decomposer abundances. */
  totalConsumer: number;
  /** Total normalized biomass across all species slots. */
  totalBiomass: number;
  /** Local environmental damage in `[0, 1]` (`0` healthy .. `1` devastated). */
  damage: number;
  /** Dominant species ID at this location, or `null` when local biomass is zero. */
  dominantSpeciesId: string | null;
  /** Ecological role of `dominantSpeciesId`, or `null` when absent. */
  dominantRole: EcologicalRole | null;
  /** Abundance `[0, 1]` of `dominantSpeciesId`. */
  dominantDensity: number;
  /** Local normalized biomass-health gradient along `+s` (`[-1, 1]`, positive = healthier spinward). */
  migrationGradS: number;
  /** Local normalized biomass-health gradient along `+u` (`[-1, 1]`, positive = healthier toward `+W/2`). */
  migrationGradU: number;
  /** Deterministic per-seed and seasonal corridor azimuth offset in radians (`[-0.55, 0.55]`). */
  seedMigrationBiasRad: number;
  /** Seasonally adjusted local biome temperature in degrees Celsius at the sampled cell. */
  biomeTempC: number;
  /** Seasonally scaled local biome moisture fraction in `[0, 1]` at the sampled cell. */
  biomeWetness: number;
  /** Number of active species slots populated in `densities`. */
  speciesCount: number;
  /** Per-slot normalized abundances in `[0, 1]` (`length >= speciesCount`). */
  readonly densities: Float32Array;
}

/** Allocates a reusable `EcologyLocalSample` scratch struct. */
export function createEcologyLocalSample(capacity = 32): EcologyLocalSample {
  return {
    stepIndex: 0,
    phaseQ16: 0,
    tempDeltaC: 0,
    wetnessScale: 1,
    growthScale: 1,
    totalProducer: 0,
    totalConsumer: 0,
    totalBiomass: 0,
    damage: 0,
    dominantSpeciesId: null,
    dominantRole: null,
    dominantDensity: 0,
    migrationGradS: 0,
    migrationGradU: 0,
    seedMigrationBiasRad: 0,
    biomeTempC: 14,
    biomeWetness: 0.45,
    speciesCount: 0,
    densities: new Float32Array(Math.max(1, capacity)),
  };
}

export interface EcologyDriverStatus {
  readonly ringKey: string;
  readonly stepIndex: number;
  readonly inStep: boolean;
  readonly cursorCol: number;
  readonly cols: number;
  readonly rows: number;
  readonly speciesCount: number;
  readonly queuedDeltas: number;
  readonly queuedDamages: number;
  readonly season: Readonly<SeasonForcing>;
}
