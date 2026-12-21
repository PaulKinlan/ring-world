// @arcward/obs: Telemetry: spans, histograms, counters, events, errors, browser reports, and the main-thread hub.
// Public entry point. Other packages may import only from here.
export { splitBatches, utf8Length } from './batch.ts';
export {
  type CrashReportOptions,
  deleteCrashReportTag,
  initCrashReport,
  resetCrashReport,
  setCrashReportTag,
} from './browser-sources.ts';
export {
  applyTelemetryQuery,
  seedAddress,
  setTelemetry,
  TELEMETRY_COOKIE,
  telemetryEnabled,
} from './consent.ts';
export {
  gpuClass,
  gpuErrorScope,
  gpuVendorGroup,
  markDeviceDestroyed,
  watchDevice,
} from './gpu.ts';
export { HIST_BUCKETS, HIST_MAX_MS, HIST_MIN_MS, Hist, type HistSummary } from './hist.ts';
export { type Hub, type HubOptions, startHub } from './hub.ts';
export {
  flushAll,
  flushObs,
  initObs,
  nowEpoch,
  type Obs,
  type ObsInitOptions,
  obs,
  stopObs,
} from './recorder.ts';
export { scrubContextAddress, scrubStack, scrubText, scrubUrl } from './scrub.ts';
export type { Sink } from './sink.ts';
export { consoleSink } from './sinks/console.ts';
export { type NetworkSink, type NetworkSinkOptions, networkSink } from './sinks/network.ts';
export { userTimingSink } from './sinks/user-timing.ts';
export { installWorkerErrorHooks } from './worker-hooks.ts';
