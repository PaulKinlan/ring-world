// Public exports for packages/worldgen/src/models (#1495, #2049).
export {
  LONE_OUTPOST_CELL_M,
  LONE_OUTPOST_MARGIN_M,
  LONE_OUTPOST_MAX_ATTEMPTS,
  LONE_OUTPOST_ROLL_CHANCE,
  loneOutpostSitesFor,
} from './lone-outpost.ts';
export {
  type GeneratorModelSiteProfile,
  isModelSitePosInOneillWindow,
  isOneillOptionBModelWindow,
  ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
  oneillModelSiteBandPairCount,
  resolveGeneratorModelSiteProfile,
  resolveModelSiteProfileForSpec,
} from './option-b.ts';
export {
  type ConditionRule,
  clusterChanceAt,
  MODEL_SITE_BELT_CELL_M,
  MODEL_SITE_CELL_M,
  MODEL_SITE_FOOTPRINT_HALF_M,
  MODEL_SITE_MAX_LEVEL,
  MODEL_SITE_MAX_PER_CLUSTER,
  MODEL_SITE_MAX_SLOPE_DEG,
  MODEL_SITE_MAX_SLOPE_TAN,
  MODEL_SITE_MIN_SPACING_M,
  MODEL_SITE_RULES,
  MODEL_SITE_TILE_LEVEL,
  modelSitesFor,
  settlementBeltAt,
} from './sites.ts';
