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
  resolveVisualSettleMs,
  runVisualSuite,
  type VisualMode,
  type VisualRunOptions,
  type VisualSuiteResult,
} from './runner.ts';
