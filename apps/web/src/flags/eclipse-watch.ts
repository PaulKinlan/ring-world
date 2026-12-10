// ?flags=eclipse-watch (#2283):
// Lazy-loaded shadow-plate eclipse & solar-day predictor HUD with SVG ring-orbit diagram (Shift+E).
// Zero bytes loaded on bare `/`; zero edits to shared registry files.
import { obs } from '@arcward/obs';
import type { EclipseWatchController } from '../eclipse-watch/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ECLIPSE_WATCH_FLAG = 'eclipse-watch';

const flag: FeatureFlag = {
  name: ECLIPSE_WATCH_FLAG,
  task: 'feat-eclipse-watch',
  turnsOn:
    'Shadow-plate eclipse & solar-day live predictor HUD with SVG ring-orbit diagram (Shift+E)',
  apply(app) {
    let stopped = false;
    let controller: EclipseWatchController | undefined;

    void import('../eclipse-watch/boot.ts')
      .then(({ attachEclipseWatch }) => {
        if (stopped) return;
        const mounted = attachEclipseWatch(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.eclipse-watch.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
