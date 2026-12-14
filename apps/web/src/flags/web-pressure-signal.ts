// web-pressure-signal (#4902, idea W5, design 45): on by default (decision
// 2026-12-11-pressure-recording-on-by-default; `?flags=no-web-pressure-signal` turns it
// off). The page records the machine's compute pressure (Chrome's PressureObserver) as obs metric
// `web.pressure.state` next to frame times. It records only: nothing changes quality
// (that is `web-pressure-governor`, #4903). A no-op where the API is missing.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

const flag: FeatureFlag = {
  name: 'web-pressure-signal',
  task: 'web-pressure-signal',
  turnsOn:
    'recording of the machine’s compute pressure (nominal to critical) once a second next to frame times, on desktop Chrome; it changes nothing on screen',
  defaultEnabled: true,
  apply() {
    let stopped = false;
    let teardown: (() => void) | undefined;

    mountLazyFlag(
      () => import('../pressure/record.ts'),
      ({ recordPressure }) => {
        if (stopped) return;
        teardown = recordPressure({ obs });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'web-pressure-signal-flag' });
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
    };
  },
};

export default flag;
