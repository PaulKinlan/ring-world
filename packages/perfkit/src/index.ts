// @arcward/perfkit: wall-clock budget checks for tests. Runs in Node and in the browser.
export {
  type BudgetMeasurement,
  CPU_REF_BASELINE_MS,
  MAX_RUNNER_FACTOR,
  type MeasureBudgetOptions,
  measureBudget,
  runCpuRef,
} from './perf.ts';
