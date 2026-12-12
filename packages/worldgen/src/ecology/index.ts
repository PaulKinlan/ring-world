// Public exports for `@arcward/worldgen` coarse ecology grid (`docs/tasks/worldgen-ecology-grid.md`).
export {
  computeEcologyConfigHash,
  decodeEcologyStateInto,
  ECOLOGY_CODEC_MAGIC,
  ECOLOGY_CODEC_VERSION,
  encodeEcologyState,
} from './codec.ts';
export {
  buildFoodWeb,
  ECOLOGY_ROLE_ID,
  type EcologyFoodWeb,
  type EcologySpeciesEntry,
  type FoodWebLink,
  HABITAT_ID,
} from './food-web.ts';
export {
  applyCellDelta,
  type CreateEcologyGridOptions,
  commitEcologyStep,
  createEcologyGrid,
  type EcologyGrid,
  type EcologyStepConfig,
  ecologyCellIndex,
  type SampleEcologyOptions,
  sampleEcologyInto,
  setCellDamage,
  stepEcologyCols,
  stepEcologyGrid,
  totalSpeciesMass,
} from './grid.ts';
export {
  computeEcologyLayout,
  ECOLOGY_DEFAULT_MAX_CELLS,
  ECOLOGY_DEFAULT_STEP_GAME_S,
  ECOLOGY_DEFAULT_WARMUP_STEPS,
  ECOLOGY_FLAG,
  ECOLOGY_MAX_SPECIES,
  ECOLOGY_MIN_COLS,
  ECOLOGY_MIN_ROWS,
  ECOLOGY_Q_MAX,
  type EcologyGridLayout,
  type EcologyLayoutOptions,
} from './layout.ts';
export {
  classifySeasonQuarter,
  createEcologyMigrationFlow,
  type EcologyMigrationFlow,
  evalDynamicCellSuitability,
  isOneillOptionBWindowS,
  type ListMigrationCorridorsOptions,
  listActiveMigrationCorridors,
  type MigrationCorridor,
  type SampleMigrationFlowOptions,
  type SeasonQuarter,
  sampleMigrationFlowAtPosInto,
  sampleMigrationFlowInto,
} from './migration.ts';
export {
  type GeneratorEcologyProfile,
  isEcologyPosInOneillWindow,
  isOneillOptionBWindowAtS,
  ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC,
  oneillEcologyBandPairCount,
  resolveEcologyProfileForSpec,
  resolveGeneratorEcologyProfile,
} from './profiles.ts';
export {
  createSeasonForcing,
  deriveSeasonCycle,
  evalSeasonForcing,
  type SeasonCycle,
  type SeasonForcing,
} from './season.ts';
export {
  createSeasonPlace,
  SEASON_LOOK_RULES,
  type SeasonPlace,
  seasonLookInto,
  seasonPhaseTurns,
  seasonPlaceInto,
} from './season-look.ts';
