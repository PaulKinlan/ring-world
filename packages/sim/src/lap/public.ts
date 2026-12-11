// Public exports for packages/sim/src/lap (#4928, idea G3 "First lap").
export { lapJournalEntryRequest, recordLapInJournal } from './journal.ts';
export {
  estimateLapTimes,
  LAP_FEW_SITTINGS_S,
  LAP_ONE_SITTING_S,
  type LapTimeEstimate,
} from './table.ts';
export { fasterLapMode, isLapMode, LapTracker, lapModeFor } from './tracker.ts';
export {
  type ActiveLapSnapshot,
  FIRST_LAP_FLAG,
  LAP_DIRECTION_DEADBAND_M,
  LAP_FINISH_RADIUS_M,
  LAP_MODES,
  LAP_SNAPSHOT_VERSION,
  type LapCompleteEvent,
  type LapCompleteListener,
  type LapDirection,
  type LapMode,
  type LapProgress,
  type LapRecord,
  type LapSnapshot,
  type LapTravelState,
  MAX_LAP_RECORDS_PER_RING,
  type StartLapOutcome,
  type StartLapRejectReason,
} from './types.ts';
