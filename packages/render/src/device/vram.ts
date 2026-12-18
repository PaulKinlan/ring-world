// Deterministic GPU VRAM budget estimator & pressure governor (#190, mem.gpu.est).
// Tracks exact estimated texture and buffer allocations by subsystem on a GPUDevice,
// emits rate-limited `mem.gpu.est` counters through `@arcward/obs`, and computes
// hysteresis-guarded step-down guidance (`internalScaleCap`, `tilePoolScale`,
// `surfaceTierCap`, `csmResolutionScale`) with zero per-frame heap allocations.
export {
  classifyVramSubsystem,
  estimateBufferBytes,
  estimateTextureBytes,
  formatBlockLayout,
  VRAM_CEILING_BYTES,
  VRAM_METRIC,
  VRAM_SUBSYSTEMS,
  type VramFormatBlock,
  type VramPressure,
  type VramSubsystem,
} from './vram-estimate.ts';
export {
  VramGovernor,
  type VramGovernorOptions,
  type VramGuidance,
  vramCeilingForQuality,
} from './vram-governor.ts';
export {
  attachVramTracker,
  type VramSnapshot,
  VramTracker,
  type VramTrackerOptions,
  vramTrackerFor,
} from './vram-tracker.ts';
