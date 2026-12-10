// ?flags=star-compass (#2330):
// Lazy-loaded Spinward / Anti-Spinward / Rimward / Solar & Arch Heading Rose (Alt+Shift+C).
// Zero bytes loaded on bare `/`; zero edits to shared registry files.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { StarCompassController } from '../star-compass/boot.ts';

export const STAR_COMPASS_FLAG = 'star-compass';

const flag: FeatureFlag = {
  name: STAR_COMPASS_FLAG,
  task: 'feat-ringworld-exploration-pack',
  turnsOn:
    'Spinward / Anti-Spinward / Rimward / Solar & Arch Heading Rose HUD with SVG dial (Alt+Shift+C)',
  apply(app) {
    let stopped = false;
    let controller: StarCompassController | undefined;

    void import('../star-compass/boot.ts')
      .then(({ attachStarCompass }) => {
        if (stopped) return;
        const mounted = attachStarCompass(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.star-compass.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
