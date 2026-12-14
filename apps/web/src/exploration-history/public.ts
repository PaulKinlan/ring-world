// Public entrypoint for unified personal exploration history across rings (#5983).
export { type AggregateHistoryOptions, aggregateExplorationHistory } from './aggregator.ts';
export {
  attachExplorationHistory,
  EXPLORATION_HISTORY_REFRESH_EVENT,
  type ExplorationHistoryController,
  type ExplorationHistoryControllerOptions,
} from './boot.ts';
export {
  buildCanonicalHistoryLink,
  buildTravelTarget,
  extractGeneratorFromRingKey,
  extractSeedHintFromRingKey,
  formatRingDisplayName,
  makeRingIdentityId,
  normalizeCanonicalPath,
  resolveGeneratorStatus,
  sanitizeHistoryText,
  slugifyRingName,
} from './links.ts';
export {
  type ExplorationHistoryPanel,
  type ExplorationHistoryPanelOptions,
  mountExplorationHistoryPanel,
} from './panel.ts';
export { formatHistoryTimestamp } from './public-format.ts';
export {
  attachExplorationHistoryShell,
  EXPLORATION_HISTORY_OPEN_EVENT,
  type ExplorationHistoryShellOptions,
} from './shell.ts';
export {
  type BrowserSnapshotReaderOptions,
  readExplorationSnapshotFromBrowser,
  type StorageLikeReader,
} from './sources.ts';
export { type IndexedDbLoadResult, loadDayPostcardObjectUrl } from './sources-idb.ts';
export { EXPLORATION_HISTORY_CSS } from './styles.ts';
export {
  EXPLORATION_SOURCE_OWNERSHIP,
  type ExplorationHistoryIndex,
  type ExplorationRawSnapshot,
  HISTORY_CATEGORY_FILTERS,
  type HistoryCategoryFilter,
  type HistoryContextMode,
  type HistoryImageStatus,
  type HistoryPhotoLoader,
  type HistoryRecordKind,
  type HistorySectionError,
  type HistorySourceId,
  type HistorySourceOwnershipSpec,
  type HistoryTravelTarget,
  type HistoryVehicleKind,
  type HistoryVehicleRecord,
  type RawAtlasRingInfo,
  type RawDayPostcardMeta,
  type RawExpeditionJournalInfo,
  type RawFastTravelInfo,
  type RawFaunaRingSightings,
  type RawFieldGuideInfo,
  type RawFieldJournalInfo,
  type RawGearInfo,
  type RawLoreDecoderInfo,
  type RawRingAtlasBookmarkInfo,
  type RawRingCodexInfo,
  type RawUniverseRingInfo,
  type RawVistaBookmarkInfo,
  type RawWaypointRingGroup,
  type UnifiedHistoryItem,
  type UnifiedRingRecord,
} from './types.ts';
