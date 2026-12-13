// @arcward/tool-bench: Benchmark scenes, Playwright runner, baseline comparison, visual suite and --gpu-check.
// Public entry point. Other packages may import only from here.
export { parseVisualArgs, runVisualCli, type VisualCliArgs } from '../visual/cli.ts';
export {
  discoverReferenceScenes,
  runVisualSuite,
  type VisualMode,
  type VisualRunOptions,
  type VisualSuiteResult,
} from '../visual/runner.ts';
export { type BenchCliArgs, parseBenchArgs, USAGE } from './args.ts';
export {
  buildPerfDashboardSnapshot,
  escapeHtml,
  type PerfDashboardSnapshot,
  renderPerfDashboardHtml,
  serializeJsonForScript,
  writePerfDashboardHtml,
} from './auto-research/dashboard.ts';
export {
  type DistBundleAuditReport,
  type DistWasmDuplicationEntry,
  formatDistAuditMarkdown,
  scanBuiltDistWasmDuplication,
} from './auto-research/dist-scanner.ts';
export {
  computeWasmBreakEven,
  formatRepoWasmLifecycleMarkdown,
  inspectWasmBinary,
  type JsColdCostProfile,
  profileJsModuleLifecycle,
  profileWasmColdCost,
  type RepoWasmLifecycleReport,
  type RuntimeThreadRealm,
  type ScannedWasmLifecycleEntry,
  scanRepoWasmLifecycle,
  type WasmBinaryInspection,
  type WasmColdCostProfile,
  type WasmResidencyClass,
  type WasmSimdTier,
} from './auto-research/lifecycle.ts';
export {
  inspectWasmCodeCapabilities,
  type WasmCodeCapabilities,
} from './auto-research/wasm-simd.ts';
export {
  buildWatVsTsReport,
  classifyWatVsTsCandidate,
  formatWatVsTsMarkdown,
  type WatVsTsCandidateInput,
  type WatVsTsDecision,
  type WatVsTsReport,
} from './auto-research/wat-vs-ts.ts';
export {
  compareReports,
  formatAdapter,
  formatGpuCheckMarkdown,
  formatMarkdownSummary,
  formatTable,
  type GpuCheckArtifact,
  isSoftwareAdapter,
  MIN_REGRESSION_ABS_MS,
} from './compare.ts';
export {
  BENCH_ROOT,
  discoverGpuCheckFiles,
  discoverScenes,
  GPU_CHECKS_DIR,
  type LoadedGpuCheck,
  loadGpuCheckSpec,
  REPO_ROOT,
  readNeedsRealGpuSection,
  SCENES_DIR,
} from './discover.ts';
export {
  analyzeFlashSequence,
  analyzeRgbaFlashFrames,
  DEFAULT_FLASH_GRID_COLS,
  DEFAULT_FLASH_GRID_ROWS,
  type FlashCheckOptions,
  type FlashCheckReport,
  type FlashSample,
  type FlashSceneCheckResult,
  type FlashSequenceResult,
  formatFlashCheckTable,
  type RgbaFlashFrame,
  srgbByteToRedFlashValue,
  srgbByteToRelativeLuminance,
  summarizeRgbaFrameGrid,
  WCAG_AREA_FRACTION,
  WCAG_FLASH_WINDOW_MS,
  WCAG_GENERAL_DARK_MAX_L,
  WCAG_GENERAL_DELTA_L,
  WCAG_MAX_FLASHES_PER_S,
  WCAG_RED_DELTA_SCALE,
  WCAG_RED_SAT_RATIO,
  WCAG_RED_THRESHOLD,
} from './flash.ts';
export {
  appendLedgerEntry,
  DEFAULT_MIN_ABS_DELTA_MS,
  DEFAULT_REGRESSION_THRESHOLD_PCT,
  detectLedgerRegressions,
  findRegressionWindow,
  formatLedgerDiffMarkdown,
  type LedgerRegression,
  type PassTiming,
  type PerfLedgerEntry,
  type PerfLedgerLifecycleSummary,
  readLedger,
  validateLedgerEntry,
} from './ledger/index.ts';
export { BENCH_PRESET_PACKS, MACBOOK_RETINA_SCENES, MACBOOK_RETINA_VIEWPORT } from './presets.ts';
export {
  assertHealthySceneReport,
  browserLaunchOptions,
  buildRunnerUrl,
  type FlashCheckRunOptions,
  type GpuCheckRunResult,
  HEADED_GPU_ARGS,
  HEADLESS_GPU_ARGS,
  headlessGpuArgs,
  parseStandaloneScriptMetadata,
  type RunOptions,
  runBenchmarks,
  runFlashCheck,
  runGpuCheck,
  type ShotReadyResult,
  validateShotReady,
} from './runner.ts';
export {
  type BenchServer,
  type PrebundledBenchServerOptions,
  startBenchServer,
  startPrebundledBenchServer,
} from './server.ts';
export {
  buildBenchSummary,
  DEFAULT_BENCH_RESOLUTION,
  formatDeltaHighlights,
  formatResolution,
  isBenchJsonSummary,
  normalizeBaselineReport,
} from './summary.ts';
export type {
  AdapterInfo,
  BenchJsonSummary,
  BenchKeyframe,
  BenchQuality,
  BenchRenderSizeSummary,
  BenchRunReport,
  BenchScene,
  BenchViewport,
  CompactMetricSummary,
  CompareResult,
  GpuCheckCapture,
  GpuCheckShot,
  GpuCheckSpec,
  HistSummary,
  MetricDelta,
  SceneReport,
} from './types.ts';
