/**
 * Fast-travel domain model barrel.
 *
 * Keeps all public fast-travel model types, constants, geometry helpers,
 * O'Neill arrival guards, bookmark persistence, curated spot catalogs,
 * import parsing, and live beacon/relay constructors re-exported from one
 * stable entry point while modularizing the implementation under `./model/`.
 */

export {
  buildOnlineRelayDestination,
  buildShelterBeaconDestination,
} from './model/beacons.ts';
export {
  addFastTravelBookmark,
  type BookmarkShareUrlOptions,
  buildBookmarkShareUrl,
  loadFastTravelBookmarks,
  pushWarpHistory,
  removeFastTravelBookmark,
  sanitizeBookmarkName,
  saveFastTravelBookmarks,
} from './model/bookmarks.ts';
export {
  buildGeneratorCuratedDestinations,
  filterCuratedCatalogDestinations,
  filterFastTravelDestinations,
  GENERATOR_CURATED_SPOTS,
} from './model/curated-catalog.ts';
export {
  computeSwoopPose,
  formatDistanceM,
  isWindowStripAt,
  posFromAbsS,
  resolveOneillBandPairs,
  resolveOptionBStripCount,
  scanScenicDestinations,
  snapToSafeLandStripS,
  wrapFastTravelAbsS,
} from './model/geometry.ts';
export { parseFastTravelImport } from './model/import-parser.ts';
export {
  applyArrivalProfile,
  buildOneillAxisVistaShortcut,
  buildOneillLandStripShortcuts,
  getArrivalProfile,
  guardOneillWarpTarget,
} from './model/oneill-arrivals.ts';
export {
  type ArrivalProfileId,
  type ArrivalProfileMeta,
  FAST_TRAVEL_ARRIVAL_PROFILES,
  FAST_TRAVEL_BEACON_EVENT,
  FAST_TRAVEL_CATEGORIES,
  FAST_TRAVEL_GENERATOR_CATALOG,
  FAST_TRAVEL_MAX_BOOKMARKS_PER_RING,
  FAST_TRAVEL_MAX_BREADCRUMB,
  FAST_TRAVEL_MAX_HISTORY,
  FAST_TRAVEL_MAX_NAME_LEN,
  FAST_TRAVEL_RELAY_EVENT,
  FAST_TRAVEL_STORAGE_KEY,
  FAST_TRAVEL_SWOOP_DURATION_MS,
  type FastTravelBookmark,
  type FastTravelCategoryId,
  type FastTravelCategoryMeta,
  type FastTravelGeneratorMeta,
  type FastTravelHistoryEntry,
  type FastTravelKeyEvent,
  type FastTravelMode,
  type FastTravelPose,
  type GeneratorCuratedSpot,
  getFastTravelGeneratorMeta,
  type HeightSampler,
  hasCuratedFastTravelGenerator,
  MAX_FAST_TRAVEL_STORAGE_BYTES,
  MAX_FAST_TRAVEL_STORED_RINGS,
  type OneillWarpGuardResult,
  type ParsedWarpImport,
  type ParseFastTravelImportResult,
  type ScenicDestination,
  type ScenicDestinationKind,
  shouldToggleFastTravelKey,
} from './model/types.ts';
