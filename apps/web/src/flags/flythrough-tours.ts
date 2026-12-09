// ?flags=flythrough-tours (Refs #736): adds a lazy-loaded HUD & Shift+Z toggle for 5 curated
// ringworld sightseeing autopilot flythrough tours with playback speed, scrubbing, and captions.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FLYTHROUGH_TOURS_FLAG = 'flythrough-tours';

const flag: FeatureFlag = {
  name: FLYTHROUGH_TOURS_FLAG,
  task: 'feat-ring-flythrough-tours',
  turnsOn:
    'Curated ringworld sightseeing autopilot tours with Shift+Z HUD, scrub, speed & captions',
  apply(app) {
    let stopped = false;
    let stopController: (() => void) | undefined;
    void import('../flythrough-tours/boot.ts').then(
      ({ attachFlythroughTours }) => {
        if (stopped) return;
        const controller = attachFlythroughTours(app);
        stopController = () => controller.stop();
      },
      (err) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.apply', flag: FLYTHROUGH_TOURS_FLAG });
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
