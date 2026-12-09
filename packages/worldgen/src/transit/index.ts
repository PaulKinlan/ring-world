// Public entrypoint for `@arcward/worldgen` under-floor transit & rim-terminal topology
// (docs/tasks/worldgen-transit.md).
export {
  getTransitLayout,
  minRimTerminalHeightM,
  stationById,
  stationsNear,
} from './lattice.ts';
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
