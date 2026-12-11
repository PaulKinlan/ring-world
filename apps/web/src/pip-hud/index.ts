// Lazy Document Picture-in-Picture Telemetry / Compass / Ring Coordinates mini-HUD
// (`docs/design/38-chrome-capabilities.md` §5, Refs #4800).
export {
  createPipHudController,
  createPipHudTrigger,
  DEFAULT_PIP_HEIGHT,
  DEFAULT_PIP_INTERVAL_MS,
  DEFAULT_PIP_WIDTH,
  MAX_PIP_HEIGHT,
  MAX_PIP_WIDTH,
  MIN_PIP_HEIGHT,
  MIN_PIP_WIDTH,
} from './boot.ts';
export {
  createPipHudView,
  injectPipStyles,
  injectPipTriggerStyles,
  PIP_HUD_CSS,
  PIP_HUD_STYLE_ATTR,
  PIP_TRIGGER_CSS,
  PIP_TRIGGER_STYLE_ATTR,
  type PipHudView,
} from './render.ts';
export {
  formatAltitude,
  formatLocalSolarClock,
  formatRimOffset,
  formatSpeed,
  habitatLabelForSpec,
  headingFromYawRad,
  isDocumentPipSupported,
  resolveDocumentPipApi,
  samplePipTelemetry,
} from './telemetry.ts';
export type {
  DocumentPictureInPictureLike,
  DocumentPictureInPictureRequestOptions,
  PipHudHandle,
  PipHudOptions,
  PipHudRestoreReason,
  PipHudState,
  PipHudTelemetrySnapshot,
  PipHudTriggerHandle,
  PipHudTriggerOptions,
  PipOpenerWindowLike,
  PipPoseHistory,
  PipWindowLike,
} from './types.ts';
