// @arcward/sim: The local server: fixed tick, game clock, fly camera, player controller, survey.
// Public entry point. Other packages may import only from here.
export {
  type CairnValidationContext,
  cairnCapacityForKind,
  cairnCooldownTicksForKind,
  cairnVisibleRangeM,
  computeCairnPatina,
  RingCairnLog,
  replayCairnOps,
  validateCairnPlacement,
} from './cairns/log.ts';
export {
  CAIRN_DIRECTIONS,
  CAIRN_DISTANCES,
  CAIRN_GLYPHS,
  CAIRN_SUBJECTS,
  type CairnDirection,
  type CairnDistance,
  type CairnGlyph,
  type CairnPhrase,
  type CairnSubject,
  DEFAULT_CAIRN_PHRASE,
  decodeCairnPhraseCode,
  encodeCairnPhraseCode,
  formatCairnPhrase,
  isValidCairnPhrase,
} from './cairns/phrases.ts';
export {
  cairnsEnabled,
  exportWorldCairnSnapshot,
  getWorldCairnLog,
  importWorldCairnSnapshot,
  listWorldCairns,
  placeWorldCairn,
  queryVisibleWorldCairns,
  rechargeWorldCairn,
  removeWorldCairn,
  setWorldCairnSpawnAnchor,
  setWorldCairnsFeatureSource,
  stepCairns,
} from './cairns/state.ts';
export {
  BEACON_VISIBLE_RANGE_M,
  CAIRN_AUTHOR_LOCAL,
  CAIRN_AUTO_RECHARGE_MIN_AGE_S,
  CAIRN_BEACON_COOLDOWN_TICKS,
  CAIRN_MAX_OP_HISTORY,
  CAIRN_MAX_WATER_DEPTH_M,
  CAIRN_RECHARGE_RADIUS_M,
  CAIRN_SNAPSHOT_VERSION,
  CAIRN_TRAIL_COOLDOWN_TICKS,
  CAIRN_WEATHERING_WINDOW_S,
  type CairnKind,
  type CairnOp,
  type CairnRecord,
  type CairnRejectReason,
  type CairnSnapshot,
  MAX_BEACONS_PER_RING,
  MAX_CAIRN_PLACE_REACH_M,
  MAX_TRAIL_CAIRNS_PER_RING,
  type PlaceCairnOutcome,
  type PlaceCairnRequest,
  PROTECTED_ZONE_RADIUS_M,
  SIGNAL_CAIRNS_FLAG,
  TRAIL_VISIBLE_RANGE_M,
  type VisibleCairn,
} from './cairns/types.ts';
export { advanceClock, MAX_TIME_SCALE, setTime, setTimeScale } from './clock/clock.ts';
export { applyLook, clampPitch, wrapAngle } from './core/look.ts';
export { type LoopStep, MAX_CATCH_UP, TickLoop } from './core/loop.ts';
export { startPath, stepPath } from './core/path.ts';
export { type LookConsumed, stepWorld, TICK_HZ, TICK_S } from './core/sim.ts';
export { discoverSystems, orderSystems } from './core/systems.ts';
export type {
  Clock,
  FlyState,
  PathState,
  SimOutMessage,
  System,
  TickInput,
  View,
  ViewMode,
  World,
} from './core/types.ts';
export { createWorld, DEFAULT_FOV_RAD, setMode, setRing, teleport } from './core/world.ts';
export {
  airDensityAt,
  craftAirThicknessM,
  ringGravityMps2,
  ringOmegaRadS,
  rotatingFrameAccel,
} from './craft/physics.ts';
export {
  dismountCraft,
  getCraftReducedMotion,
  getCraftState,
  isCraftMounted,
  mountCraft,
  setCraftGround,
  setCraftReducedMotion,
  setCraftTier,
} from './craft/state.ts';
export { createCraftState, stepCraft } from './craft/step.ts';
export {
  AIR_THICKNESS_1G_M,
  ATMOSPHERE_FADE_FRACTION,
  DEFAULT_CRAFT_TUNING,
  DISCONTINUITY_DELTA_SPEED_MPS,
  EARTH_SCALE_HEIGHT_M,
  MAX_COMFORT_ROLL_RAD,
  MIN_AXIS_CLEARANCE_M,
  REDUCED_MOTION_ROLL_SCALE,
  RIM_MARGIN_M,
  SUIT_DASH_UP_MPS,
} from './craft/tuning.ts';
export {
  CRAFT_FLAG,
  type CraftAccel,
  type CraftControls,
  type CraftState,
  type CraftTier,
  type CraftTierParams,
  type MountedCraftTier,
} from './craft/types.ts';
export {
  DEFAULT_MAX_EDIT_HISTORY,
  DIG_SNAPSHOT_VERSION,
  type DigEditEntry,
  DigEditLog,
  type DigSnapshot,
  type DigUndoResult,
  exportDigSnapshot,
  importDigSnapshot,
  replayEdits,
} from './digging/edit-log.ts';
export {
  DIG_ANCHOR_OFFSET_M,
  type DigRayHit,
  digRaycastView,
  MAX_DIG_REACH_M,
} from './digging/raycast.ts';
export {
  DEFAULT_DIG_RADIUS_M,
  DEFAULT_DIG_STRENGTH,
  DIGGING_FLAG,
  type DigBrushKind,
  type DigBrushPatch,
  type DigBrushTool,
  type DiggingState,
  diggingEnabled,
  drainDirtyChunks,
  getActiveDigVolume,
  getDiggingState,
  MAX_DIG_RADIUS_M,
  MAX_DIG_STRENGTH,
  MIN_DIG_CADENCE_TICKS,
  MIN_DIG_RADIUS_M,
  MIN_DIG_STRENGTH,
  setDigBrush,
  setWorldDigging,
} from './digging/state.ts';
export {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  applyDigAtView,
  applyDigOp,
  exportWorldDigSnapshot,
  importWorldDigSnapshot,
  undoWorldDig,
} from './digging/system.ts';
export {
  flySpeed,
  MAX_SPEED_LOG10,
  MIN_SPEED_LOG10,
  NOTCHES_PER_DECADE,
  RUN_FACTOR,
} from './fly/fly.ts';
export {
  isValidPigmentId,
  isValidStampId,
  MARKING_PIGMENT_SPECS,
  MARKING_PIGMENTS,
  MARKING_STAMP_META,
  MARKING_STAMPS,
  type MarkingPigmentId,
  type MarkingPigmentSpec,
  type MarkingStampCategory,
  type MarkingStampId,
  type MarkingStampMeta,
  pigmentSpec,
  stampMeta,
} from './markings/catalog.ts';
export {
  computeWeathering,
  type MarkingValidationContext,
  markingCellKey,
  RingMarkingLog,
  replayMarkingOps,
  validateMarkingPlacement,
} from './markings/log.ts';
export {
  eraseWorldMarking,
  exportWorldMarkingSnapshot,
  getWorldMarkingLog,
  importWorldMarkingSnapshot,
  listWorldMarkings,
  markingsEnabled,
  queryNearbyWorldMarkings,
  setWorldMarkingSpawnAnchor,
  setWorldMarkingsFeatureSource,
  stampWorldMarking,
  stepMarkings,
} from './markings/state.ts';
export { sampleMarkingSurface } from './markings/surface.ts';
export {
  MARKING_AUTHOR_LOCAL,
  MARKING_CELL_SIZE_M,
  MARKING_DEFAULT_RADIUS_M,
  MARKING_EXPOSED_WEATHERING_S,
  MARKING_MAX_OP_HISTORY,
  MARKING_MAX_RADIUS_M,
  MARKING_MIN_RADIUS_M,
  MARKING_PLACE_COOLDOWN_TICKS,
  MARKING_PROTECTED_RADIUS_M,
  MARKING_SHELTER_WEATHERING_SCALE,
  MARKING_SNAPSHOT_VERSION,
  MAX_MARKING_REACH_M,
  MAX_MARKINGS_PER_CELL,
  MAX_MARKINGS_PER_RING,
  type MarkingRejectReason,
  type MarkingSurfaceSample,
  type StampMarkingOutcome,
  type StampMarkingRequest,
  type Vec3,
  type VisibleWorldMarking,
  WORLD_MARKINGS_FLAG,
  type WorldMarkingOp,
  type WorldMarkingRecord,
  type WorldMarkingSnapshot,
} from './markings/types.ts';
export {
  createFlatGround,
  createHeightFieldGround,
  EYE_HEIGHT_M,
  RUN_SPEED_MPS,
  WALK_SPEED_MPS,
} from './player/capsule.ts';
export {
  type PlacementResult,
  resolvePlacement,
  type SafePlacementOptions,
  safePlacement,
} from './player/place.ts';
export {
  defaultGroundForRing,
  getPlayerState,
  placePlayer,
  setPlayerGround,
} from './player/system.ts';
export {
  angularOffsetAndChordM,
  clusterPresenceBeacons,
  ringPosFromNorm,
} from './presence/cluster.ts';
export { createDemoPresenceFeed, type DemoPresenceFeedOptions } from './presence/demo-feed.ts';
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
} from './presence/types.ts';
export {
  CRASH_REPLAY_FLAG,
  CRASH_REPLAY_FORMAT_VERSION,
  CRASH_REPLAY_MAX_ENCODED_BYTES,
  CRASH_REPLAY_TICKS,
  type CrashReplayAnchor,
  type CrashReplayResult,
  type CrashReplayTick,
  type CrashReplayTickMarkers,
  type CrashReplayTrace,
  captureCrashReplayAnchor,
  decodeCrashReplay,
  encodeCrashReplay,
  InputRingBuffer,
  REPLAY_LOOK_QUANT,
  REPLAY_MOVE_QUANT,
  REPLAY_WHEEL_QUANT,
  type ReplayCrashTraceOptions,
  replayCrashTrace,
  type SystemsFactory,
} from './replay/index.ts';
export {
  findRepairableRelayNear,
  getArtificialRepairedMask,
  RELAY_SUBSTATION_RADIUS_M,
  relaySubstationPosForSegment,
  repairArtificialSegment,
} from './survey/artificial-state.ts';
export type { SurveyArtificialOptions, SurveyWater } from './survey/survey.ts';
export {
  FLOAT_FEET_DEPTH_M,
  SIM_WATER_METRIC,
  SWIM_DEPTH_M,
  SWIM_EXIT_DEPTH_M,
  WADE_DEPTH_M,
} from './water/controller.ts';
export {
  getWaterState,
  NO_SIM_WATER_FLAG,
  SIM_WATER_FLAG,
  setWorldWater,
  type WaterMode,
  type WaterState,
  waterEnabled,
} from './water/state.ts';
export {
  CRAFT_TELEMETRY_EVERY,
  type SimWorkerHandle,
  startSimWorker,
  VIEW_MESSAGE_EVERY,
} from './worker.ts';
