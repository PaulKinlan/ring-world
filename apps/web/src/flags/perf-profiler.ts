// ?flags=perf-profiler: Live 300-frame sparkline & @arcward/obs GPU pass profiler HUD
// (`Alt+Shift+O`, capture-phase `Escape` close, one-click Copy JSON Snapshot).
// Strictly opt-in and cold-boot-diet safe (zero eager heavy-package imports).
import { obs } from '@arcward/obs';
import type { PerfProfilerController } from '../perf-profiler/boot.ts';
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
    let ctrl: PerfProfilerController | undefined;

    void import('../perf-profiler/boot.ts')
      .then(({ attachPerfProfiler }) => {
        if (stopped) return;
        ctrl = attachPerfProfiler(app);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: PERF_PROFILER_FLAG });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
