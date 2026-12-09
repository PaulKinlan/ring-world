// ?flags=sonic-altimeter (#331, #736, #1844):
// Lazy-loaded Flycycle & Ship Terrain-Clearance & Rimwall Proximity Altimeter (`Alt+Shift+V`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SonicAltimeterHandle } from '../sonic-altimeter/boot.ts';

export const SONIC_ALTIMETER_FLAG = 'sonic-altimeter';

const flag: FeatureFlag = {
  name: SONIC_ALTIMETER_FLAG,
  task: 'feat-ring-sonic-altimeter',
  turnsOn: 'Flycycle & Ship Terrain-Clearance & Rimwall Proximity Altimeter (Alt+Shift+V)',
  apply(app) {
    let stopped = false;
    let handle: SonicAltimeterHandle | undefined;

    void import('../sonic-altimeter/boot.ts')
      .then(({ attachSonicAltimeter }) => {
        if (stopped) return;
        const mounted = attachSonicAltimeter(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'sonic-altimeter-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
