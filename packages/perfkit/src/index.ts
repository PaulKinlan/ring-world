// @arcward/perfkit: wall-clock budget checks & ABBA logic benchmark contracts. Runs in Node and in the browser.
export {
  defineLogicBench,
  defineLogicVariant,
  type LogicBenchDefinition,
  LogicBenchParityError,
  type LogicBenchReport,
  type LogicBenchSpec,
  type LogicBenchVariant,
  type LogicParitySpec,
  type LogicVariantIqr,
  type LogicVariantKind,
  type LogicVariantLifecycle,
  type LogicVariantLifecycleSummary,
  type LogicVariantResult,
  type ParityCheckOutcome,
  type RunLogicBenchOptions,
  runLogicBench,
  verifyLogicParity,
} from './logic-bench.ts';
export {
  type BudgetMeasurement,
  CPU_REF_BASELINE_MS,
  MAX_RUNNER_FACTOR,
  type MeasureBudgetOptions,
  measureBudget,
  runCpuRef,
} from './perf.ts';
