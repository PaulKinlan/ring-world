// ?flags=flight-trials (Refs #736, #1844): lazy-loaded Flycycle & Ship Time-Trial Course Manager
// with seam-safe checkpoint gates, split timer, PBs, SVG elevation profile, and Alt+Shift+T HUD.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FLIGHT_TRIALS_FLAG = 'flight-trials';

const flag: FeatureFlag = {
  name: FLIGHT_TRIALS_FLAG,
  task: 'feat-ring-flight-trials',
  hub: {
    label: 'Flight Trials',
    milestone: 'other',
    description: 'Timed aerial checkpoint courses & precision glider/flycycle soaring trials.',
  },
  turnsOn: 'Flycycle & Ship time-trial courses with split gates, medals & PBs via Alt+Shift+T',
  apply(app) {
    let stopped = false;
    let stopController: (() => void) | undefined;
    void import('../flight-trials/boot.ts').then(
      ({ attachFlightTrials }) => {
        if (stopped) return;
        const controller = attachFlightTrials(app);
        stopController = () => controller.stop();
      },
      (err) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.apply', flag: FLIGHT_TRIALS_FLAG });
        }
      },
    );
    return () => {
      stopped = true;
      stopController?.();
      stopController = undefined;
    };
  },
};

export default flag;
