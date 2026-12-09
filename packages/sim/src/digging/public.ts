// Public exports for packages/sim/src/digging (#1495, #2049).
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
} from './edit-log.ts';
export {
  DIG_ANCHOR_OFFSET_M,
  type DigRayHit,
  digRaycastView,
  MAX_DIG_REACH_M,
} from './raycast.ts';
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
} from './state.ts';
export {
  type ApplyDigOptions,
  type ApplyDigOutcome,
  applyDigAtView,
  applyDigOp,
  exportWorldDigSnapshot,
  importWorldDigSnapshot,
  undoWorldDig,
} from './system.ts';
