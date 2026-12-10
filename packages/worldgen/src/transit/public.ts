// Public exports for packages/worldgen/src/transit (#1495, #2049).
export {
  findTransitRoute,
  getTransitLayout,
  isTransitPosInOneillOptionBWindow,
  minRimTerminalHeightM,
  resolveTransitOptionBBandPairs,
  snapTransitAbsSToOneillLandStrip,
  stationById,
  stationsNear,
  TRANSIT_FLAG,
  TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
  type TransitHop,
  type TransitRoute,
  type TransitRouteOptions,
  type TransitSegmentState,
  type TransitStation,
  type TransitStationKind,
} from './index.ts';
