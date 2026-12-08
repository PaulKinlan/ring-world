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
  defaultBaselinesDir,
  defaultVisualOutDir,
  discoverReferenceScenes,
  modeSettings,
  runVisualSuite,
  type VisualMode,
  type VisualRunOptions,
  type VisualSuiteResult,
} from './runner.ts';
