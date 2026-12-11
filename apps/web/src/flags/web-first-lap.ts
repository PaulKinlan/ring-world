// ?flags=first-lap (task web-first-lap, #4929, idea G3, design 53): set down a lap cairn, follow
// your progress round the ring on a small ring HUD, and get a chime, a journal entry and an
// offered postcard when you walk back into it. Off by default. The code stays behind a dynamic
// import, so the default page pays nothing for it.
import type { FirstLapController } from '../first-lap/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FIRST_LAP_FLAG = 'first-lap';

const flag: FeatureFlag = {
  name: FIRST_LAP_FLAG,
  task: 'web-first-lap',
  defaultEnabled: false,
  turnsOn:
    'First lap: start a lap from a cairn, a progress ring HUD, and a chime, journal entry and postcard offer on completing the ring',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: FirstLapController | undefined;
    void import('../first-lap/boot.ts').then(
      ({ attachFirstLap }) => {
        if (stopped) return;
        controller = attachFirstLap(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );
    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
