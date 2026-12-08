// @arcward/tool-bench: Benchmark scenes, Playwright runner, baseline comparison and --gpu-check.
// Public entry point. Other packages may import only from here.
export { type BenchCliArgs, parseBenchArgs, USAGE } from './args.ts';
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
  assertHealthySceneReport,
  browserLaunchOptions,
  buildRunnerUrl,
  type GpuCheckRunResult,
  HEADED_GPU_ARGS,
  HEADLESS_GPU_ARGS,
  headlessGpuArgs,
  parseStandaloneScriptMetadata,
  type RunOptions,
  runBenchmarks,
  runGpuCheck,
  type ShotReadyResult,
  validateShotReady,
} from './runner.ts';
export { type BenchServer, startBenchServer } from './server.ts';
export type {
  AdapterInfo,
  BenchKeyframe,
  BenchQuality,
  BenchRunReport,
  BenchScene,
  CompareResult,
  GpuCheckCapture,
  GpuCheckShot,
  GpuCheckSpec,
  HistSummary,
  MetricDelta,
  SceneReport,
} from './types.ts';
