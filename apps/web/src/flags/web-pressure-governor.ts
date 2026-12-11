// web-pressure-governor (#4903, idea W5, design 45):
// Opt-in (`?flags=pressure-governor`) automatic Compute Pressure governor: steps quality down
// ahead of frame drops on sustained `serious` (10 s -> -1) or `critical` (3 s -> -2) pressure,
// and recovers after 60 s of calm + frame time headroom. Never alters hand-picked quality.
import { obs } from '@arcward/obs';
import type { PressureGovernorHandle } from '../pressure-governor/boot.ts';
import {
  configurePressureGovernor,
  type PressureGovernorConfig,
} from '../pressure-governor/configure.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const PRESSURE_GOVERNOR_FLAG = 'pressure-governor';

let config: PressureGovernorConfig | undefined;

const flag: FeatureFlag = {
  name: PRESSURE_GOVERNOR_FLAG,
  task: 'web-pressure-governor',
  turnsOn:
    'stepping graphics quality down on sustained serious or critical CPU pressure in automatic mode, and recovering after calm headroom',
  configure(opts) {
    const mine = configurePressureGovernor(opts);
    config = mine;
    return () => {
      if (config === mine) config = undefined;
    };
  },
  apply(app) {
    const activeConfig = config ?? configurePressureGovernor({ location: globalThis.location });
    if (activeConfig.disabled || activeConfig.manual) return undefined;

    let stopped = false;
    let handle: PressureGovernorHandle | undefined;

    void import('../pressure-governor/boot.ts')
      .then(({ attachPressureGovernor }) => {
        if (stopped) return;
        const mounted = attachPressureGovernor(app, { config: activeConfig });
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { source: 'web-pressure-governor-flag' });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
