// ?flags=seed-carrying (task web-seed-carrying, #4942, idea G6, design 56): gather seeds from
// a full-grown tree, carry them in a seed pouch, plant them somewhere else, and follow how
// each grove is doing. Single-player: saved in this browser only. Nothing loads on the bare
// page: the code is behind a dynamic import.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SEED_CARRYING_FLAG = 'seed-carrying';

const flag: FeatureFlag = {
  name: SEED_CARRYING_FLAG,
  task: 'web-seed-carrying',
  turnsOn:
    'Seed carrying: gather seeds from a full-grown tree, plant them somewhere else, and follow how each grove is doing (saved in this browser)',
  apply(app) {
    let stopped = false;
    let stop: (() => void) | undefined;
    void import('../seed-carrying/boot.ts')
      .then(({ attachSeedCarrying }) => {
        if (stopped) return;
        stop = attachSeedCarrying(app).stop;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'seed-carrying-flag' });
      });
    return () => {
      stopped = true;
      stop?.();
      stop = undefined;
    };
  },
};

export default flag;
