// Public exports for packages/sim/src/presence (#1495, #2049).
export {
  angularOffsetAndChordM,
  clusterPresenceBeacons,
  ringPosFromNorm,
} from './cluster.ts';
export { createDemoPresenceFeed, type DemoPresenceFeedOptions } from './demo-feed.ts';
export {
  isPresencePosOnOptionBWindow,
  isPresenceSNormOnOptionBWindow,
  isValidPresenceSector,
  resolvePresenceOptionBBandPairs,
  snapPresenceSNormToLandStrip,
  wrapPresenceAbsS,
  wrapPresenceDeltaS,
} from './option-b.ts';
export {
  ARCH_CLUSTER_MERGE_PHI_RAD,
  ARCH_MIN_PHI_RAD,
  type ClusterPresenceOptions,
  DEFAULT_PRESENCE_VISIBILITY,
  isValidPresenceActivity,
  isValidPresenceDistanceFilter,
  isValidPresenceVisibility,
  MAX_PRESENCE_CLUSTERS,
  PRESENCE_ACTIVITIES,
  PRESENCE_DISTANCE_FILTERS,
  PRESENCE_HEARTBEAT_MAX_S,
  PRESENCE_HEARTBEAT_MIN_S,
  PRESENCE_STALE_TTL_S,
  PRESENCE_VISIBILITIES,
  type PresenceActivity,
  type PresenceCluster,
  type PresenceDistanceFilter,
  type PresenceFeed,
  type PresenceHeartbeat,
  type PresenceVisibility,
  REGIONAL_FILTER_MAX_M,
  SKY_ARCH_BEACONS_FLAG,
} from './types.ts';
