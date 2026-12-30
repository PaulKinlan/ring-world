// Public exports for packages/worldgen/src/overview (#1495, #2049).
export {
  addNetworkToOverview,
  addPackedNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  createOverviewInlandWaterForSpec,
  OVERVIEW_WATER_COVER,
  type OverviewInlandWater,
  overviewProvinceAt,
  overviewProvinceCount,
  overviewProvinceOrder,
  overviewStartColumn,
} from './inland-water.ts';
export {
  generateOverview,
  overviewSize,
  overviewTexelCoords,
  splitOverviewRows,
} from './overview.ts';
export { overviewWaterJob } from './overview-water-job.ts';
export {
  DEFAULT_OVERVIEW_OPTION_B_BAND_PAIRS,
  GENERATOR_OVERVIEW_PROFILES,
  type GeneratorOverviewProfile,
  hasCuratedOverviewProfile,
  isOverviewPhaseInOptionBWindow,
  isOverviewTexelInOptionBWindow,
  OVERVIEW_PROFILE_GENERATORS,
  resolveOverviewOptionBBandPairs,
  resolveOverviewProfile,
  resolveOverviewProfileForSpec,
} from './profiles.ts';
