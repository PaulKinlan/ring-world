export { BenchCollector, isSoftwareAdapterInfo } from './collect.ts';
export { attachBench, type RunBenchOptions, runBench } from './harness.ts';
export { BUILTIN_BENCH_SCENES, resolveBenchScene, scaleKeyframes } from './scenes.ts';
export type {
  BenchAdapterInfo,
  BenchHandle,
  BenchHistSummary,
  BenchResult,
  BenchSceneConfig,
  BenchWindowApi,
} from './types.ts';
