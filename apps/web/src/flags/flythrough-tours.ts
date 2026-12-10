// ?flags=flythrough-tours (#2330):
// Lazy-loaded curated multi-waypoint sightseeing tour loops across Great, Small, Bishop & O'Neill worlds (Shift+Z).
// Zero bytes loaded on bare `/`; zero edits to shared registry files.
import { obs } from '@arcward/obs';
import type { FlythroughToursController } from '../flythrough-tours/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FLYTHROUGH_TOURS_FLAG = 'flythrough-tours';

const flag: FeatureFlag = {
  name: FLYTHROUGH_TOURS_FLAG,
  task: 'feat-ringworld-exploration-pack',
  turnsOn:
    "Curated multi-waypoint sightseeing tour loops across Great, Small, Bishop & O'Neill landmarks (Shift+Z)",
  apply(app) {
    let stopped = false;
    let controller: FlythroughToursController | undefined;

    void import('../flythrough-tours/boot.ts')
      .then(({ attachFlythroughTours }) => {
        if (stopped) return;
        const mounted = attachFlythroughTours(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.flythrough-tours.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
