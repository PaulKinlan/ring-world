// `?flags=ring-repairs` (task `web-ring-repairs`, #4938, idea G5, design 55):
// find ring faults in the atlas, follow waypoints to each repair site, complete repairs step by
// step, and watch the overhead sky change. Lazy-loaded so bare `/` pays 0 B.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RING_REPAIRS_FLAG = 'ring-repairs';

const flag: FeatureFlag = {
  name: RING_REPAIRS_FLAG,
  task: 'web-ring-repairs',
  turnsOn:
    'Ring repairs: Faults page in the atlas (when faults exist), repair site work prompts, and sky arch illumination on completion',
  apply(app) {
    let stopped = false;
    let stop: (() => void) | undefined;
    void import('../ring-repairs/boot.ts')
      .then(({ attachRingRepairs }) => {
        if (stopped) return;
        stop = attachRingRepairs(app).stop;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'ring-repairs-flag' });
      });
    return () => {
      stopped = true;
      stop?.();
      stop = undefined;
    };
  },
};

export default flag;
