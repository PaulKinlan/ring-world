// Public exports for packages/ui/src/panels/chord-arc (#1495, #2049).
export { type ChordArcPanelHandle, mountChordArcPanel } from './panel.ts';
export {
  buildChordArcSvgPath,
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  CHORD_DRIVE_READY_EVENT,
  CHORD_PHASE_LABELS,
  type ChordArcPreviewPoint,
  type ChordDriveAction,
  type ChordDriveActionDetail,
  type ChordDriveHudDetail,
  type ChordDrivePhase,
  formatChordAltitude,
  formatChordBearing,
  formatChordDistance,
  formatChordEta,
  formatChordReadinessLine,
  isWeightlessChord,
  MAX_CHORD_PREVIEW_POINTS,
  normalizeChordDriveDetail,
  WEIGHTLESS_CHORD_G_THRESHOLD,
} from './types.ts';
