// Single deferred boot barrel loaded dynamically off the cold-boot `boot-shell` preload graph (#6403).
// Consolidates post-boot housekeeping, diagnostics, status bar, and lazy stale-chunk UI into one
// chunk so bare `/` sheds ~7.7 KiB gz with at most one extra split asset.
import { publishBuildInfoToDocument } from '../build-info.ts';
import { registerServiceWorker } from '../sw-register.ts';
import { reportCpuPerformance } from './cpu-performance.ts';
import { injectSpeculationRules } from './speculation-rules.ts';

export {
  buildPerfDeviceInfo,
  formatPerfDeviceEventFields,
  PERF_DEVICE_EVENT,
  recordAppRenderAdapterFlags,
  recordAppRenderReady,
  recordAppRenderSize,
} from '../perf-profiler/device.ts';
export { attachSkeletonCrashReportTags } from './crash-report.ts';
export { scheduleSecondaryBootAttachments } from './secondary-boot.ts';
export { installStaleChunkRecovery, reportLazyImportError } from './stale-chunk.ts';
export { statusLine } from './status-line.ts';

export function runBootHousekeeping(): void {
  publishBuildInfoToDocument(document);
  reportCpuPerformance();
  injectSpeculationRules();
  void registerServiceWorker();
}
