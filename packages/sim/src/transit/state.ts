// Per-world transit runtime: station discovery/unlock state, repair map, snapshots,
// ride progression, and WeakMap pre-allocation (`0` heap allocs during tick).
export {
  discoverNearbyStations,
  discoverTransitStation,
  isTransitSegmentRepaired,
  isTransitStationDiscovered,
  listDiscoveredStationIds,
  repairTransitSegment,
  setTransitNetworkSource,
} from './state/discovery.ts';
export { abortTransitRide, startTransitRide, stepTransit } from './state/ride.ts';
export { transitEnabled } from './state/runtime.ts';
export {
  exportTransitSnapshot,
  getTransitState,
  importTransitSnapshot,
  peekTransitState,
} from './state/snapshot.ts';
