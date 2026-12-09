export {
  type CompareOptions,
  type CompareResult,
  compareRgba,
  decodePng,
  encodePng,
  type RgbaImage,
} from './png.ts';
export {
  buildComparisonHtml,
  type VisualRunReport,
  type VisualViewReport,
} from './report.ts';
export {
  buildShotUrl,
  CORE_REFERENCE_VIEW_IDS,
  defaultBaselinesDir,
  defaultVisualOutDir,
  discoverReferenceScenes,
  filterRunnableReferenceScenes,
  modeSettings,
  resolveVisualConcurrency,
  resolveVisualFirstFrameTimeoutMs,
  resolveVisualSettleMs,
  runVisualSuite,
  shouldRetryVisualCapture,
  VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS,
  VISUAL_SOFTWARE_FIRST_FRAME_RETRIES,
  VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS,
  type VisualMode,
  type VisualRunOptions,
  type VisualSuiteResult,
} from './runner.ts';
