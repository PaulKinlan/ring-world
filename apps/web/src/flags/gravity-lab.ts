// ?flags=gravity-lab (#331, #736, #1844):
// Lazy-loaded Live Artificial-Gravity, Centrifuge Balance & Coriolis Plumb-Bob HUD (`Alt+Shift+Y`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { GravityLabHandle } from '../gravity-lab/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const GRAVITY_LAB_FLAG = 'gravity-lab';

const flag: FeatureFlag = {
  name: GRAVITY_LAB_FLAG,
  task: 'feat-ring-gravity-lab',
  turnsOn: 'Live Artificial-Gravity, Centrifuge Balance & Coriolis Plumb-Bob HUD (Alt+Shift+Y)',
  apply(app) {
    let stopped = false;
    let handle: GravityLabHandle | undefined;

    void import('../gravity-lab/boot.ts')
      .then(({ attachGravityLab }) => {
        if (stopped) return;
        const mounted = attachGravityLab(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'gravity-lab-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
