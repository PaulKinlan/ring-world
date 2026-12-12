// ?flags=perf-profiler: Live 300-frame sparkline & @arcward/obs GPU pass profiler HUD
// (`Alt+Shift+O`, capture-phase `Escape` close, one-click Copy JSON Snapshot).
// Strictly opt-in and cold-boot-diet safe (zero eager heavy imports, Refs #4765).
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const PERF_PROFILER_FLAG = 'perf-profiler';

const flag: FeatureFlag = {
  name: PERF_PROFILER_FLAG,
  task: 'perf-profiler',
  hub: {
    label: 'Perf Profiler',
    milestone: 'other',
    description:
      'Live 300-frame sparkline, p50/p95/p99 frame times, GPU pass bars & JSON snapshot copy (Alt+Shift+O).',
  },
  turnsOn:
    'Live 300-frame sparkline, p50/p95/p99 & >20ms hitch profiler, GPU pass bars, and JSON snapshot copy (Alt+Shift+O)',
  apply(app) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    let stopped = false;
    let clearFlag: (() => void) | undefined;

    void import('../perf-profiler/toggle.ts')
      .then(({ setPerfProfilerSource }) => {
        if (stopped) return;
        setPerfProfilerSource(app, 'flag', true, { defaultOpen: true });
        clearFlag = () => setPerfProfilerSource(app, 'flag', false);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { source: 'perf-profiler-flag' });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      const run = clearFlag;
      clearFlag = undefined;
      run?.();
    };
  },
};

export default flag;
