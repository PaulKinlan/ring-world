// ?flags=boost-router (#736, #2329):
// Lazy-loaded Pulse-Boost Ship & Arcward Flycycle Power/Boost Pip Router HUD (`Alt+Shift+J`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { BoostRouterHandle } from '../boost-router/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const BOOST_ROUTER_FLAG = 'boost-router';

const flag: FeatureFlag = {
  name: BOOST_ROUTER_FLAG,
  task: 'feat-craft-boost-router',
  turnsOn: 'Pulse-Boost Ship & Arcward Flycycle Power/Boost Pip Router HUD (Alt+Shift+J)',
  apply(app) {
    let stopped = false;
    let handle: BoostRouterHandle | undefined;

    void import('../boost-router/boot.ts')
      .then(({ attachBoostRouter }) => {
        if (stopped) return;
        const mounted = attachBoostRouter(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'boost-router-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
