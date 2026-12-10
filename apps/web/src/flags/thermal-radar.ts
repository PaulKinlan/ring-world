// ?flags=thermal-radar (Refs #2330):
// Lazy-loaded 2D polar/chord sweep radar of nearby Builder Spires, Waterfall Mist,
// and Rim-Cascade uplifts (Alt+Shift+.). Zero bytes/GPU loaded on bare `/`.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { ThermalRadarController } from '../thermal-radar/boot.ts';

export const THERMAL_RADAR_FLAG = 'thermal-radar';

const flag: FeatureFlag = {
  name: THERMAL_RADAR_FLAG,
  task: 'feat-ringworld-exploration-pack',
  turnsOn:
    '2D polar/chord sweep radar of nearby Builder Spires, Waterfall Mist & Rim-Cascade uplifts (Alt+Shift+.)',
  apply(app) {
    let stopped = false;
    let controller: ThermalRadarController | undefined;

    void import('../thermal-radar/boot.ts')
      .then(({ attachThermalRadar }) => {
        if (stopped) return;
        const mounted = attachThermalRadar(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.thermal-radar.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
