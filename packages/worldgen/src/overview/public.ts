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
