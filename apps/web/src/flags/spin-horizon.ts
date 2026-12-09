// ?flags=spin-horizon (#736, #2329):
// Lazy-loaded Flycycle & Ship Artificial Horizon + Ringworld Coriolis Bank/G-Load HUD (`Alt+Shift+H`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SpinHorizonHandle } from '../spin-horizon/boot.ts';

export const SPIN_HORIZON_FLAG = 'spin-horizon';

const flag: FeatureFlag = {
  name: SPIN_HORIZON_FLAG,
  task: 'feat-flight-spin-horizon',
  turnsOn: 'Flycycle & Ship Artificial Horizon + Ringworld Coriolis Bank/G-Load HUD (Alt+Shift+H)',
  apply(app) {
    let stopped = false;
    let handle: SpinHorizonHandle | undefined;

    void import('../spin-horizon/boot.ts')
      .then(({ attachSpinHorizon }) => {
        if (stopped) return;
        const mounted = attachSpinHorizon(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'spin-horizon-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
