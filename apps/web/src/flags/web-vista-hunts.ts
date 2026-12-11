// ?flags=vista-hunts (task web-vista-hunts, #4945, idea G7, design 57):
// the day's vista hunt card, the plainer clue, a live hint in photo mode, and a stamped postcard
// when a photo solves it. Nothing loads on the bare page: the code is behind a dynamic import.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const VISTA_HUNTS_FLAG = 'vista-hunts';

const flag: FeatureFlag = {
  name: VISTA_HUNTS_FLAG,
  task: 'web-vista-hunts',
  turnsOn:
    "The day's vista hunt: a clue to a place and an hour, a hint while you frame it, and a stamped postcard when your photo solves it",
  apply(app) {
    let stopped = false;
    let stop: (() => void) | undefined;
    void import('../vista-hunts/boot.ts')
      .then(({ attachVistaHunts }) => {
        if (stopped) return;
        stop = attachVistaHunts(app).stop;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'vista-hunts-flag' });
      });
    return () => {
      stopped = true;
      stop?.();
      stop = undefined;
    };
  },
};

export default flag;
