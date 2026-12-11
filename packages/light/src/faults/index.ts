// Public barrel for fault-aware lighting evaluation (task `light-ring-repairs`, #4935).
export {
  type CompiledRingFaults,
  compileRingFaults,
  FAULT_BUCKET_COUNT,
  isCompiledRingFaults,
  resolveCompiledRingFaults,
} from './compile.ts';
export {
  evaluateLightWithFaults,
  evaluateLightWithFaultsInto,
  lightAtBatchWithFaultsInto,
  lightAtWithFaultsInto,
  lightUniformsWithFaults,
  packLightUniformsWithFaults,
} from './eval.ts';
