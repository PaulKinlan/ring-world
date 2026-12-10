// Public entrypoint for `@arcward/worldgen` under-floor transit & rim-terminal topology
// (docs/tasks/worldgen-transit.md).
export {
  getTransitLayout,
  minRimTerminalHeightM,
  stationById,
  stationsNear,
} from './lattice.ts';
export {
  isTransitPosInOneillOptionBWindow,
  isTransitRingPosInOneillOptionBWindow,
  resolveTransitOptionBBandPairs,
  snapTransitAbsSToOneillLandStrip,
  TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
} from './option-b.ts';
export {
  type GeneratorTransitProfile,
  hasCuratedTransitProfile,
  listGeneratorTransitProfiles,
  resolveGeneratorTransitProfile,
  resolveTransitProfileForSpec,
  type TransitNetworkTier,
} from './profiles.ts';
export { findTransitRoute } from './route.ts';
export {
  TRANSIT_FLAG,
  type TransitHop,
  type TransitRoute,
  type TransitRouteOptions,
  type TransitSegmentState,
  type TransitStation,
  type TransitStationKind,
} from './types.ts';
