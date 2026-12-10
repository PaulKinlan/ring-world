// ?flags=perf-profiler: Live 300-frame sparkline & @arcward/obs GPU pass profiler HUD
// (`Alt+Shift+O`, capture-phase `Escape` close, one-click Copy JSON Snapshot).
// Strictly opt-in and cold-boot-diet safe (zero eager heavy-package imports).
import { setPerfProfilerSource } from '../perf-profiler/toggle.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const PERF_PROFILER_FLAG = 'perf-profiler';

const flag: FeatureFlag = {
  name: PERF_PROFILER_FLAG,
  task: 'perf-profiler',
  turnsOn:
    'Live 300-frame sparkline, p50/p95/p99 & >20ms hitch profiler, GPU pass bars, and JSON snapshot copy (Alt+Shift+O)',
  apply(app) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    let stopped = false;
    setPerfProfilerSource(app, 'flag', true, { defaultOpen: true });

    return () => {
      if (stopped) return;
      stopped = true;
      setPerfProfilerSource(app, 'flag', false);
    };
  },
};

export default flag;
