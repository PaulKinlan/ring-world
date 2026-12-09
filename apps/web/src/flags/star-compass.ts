// ?flags=star-compass (issue #736):
// Lazily loads the Ringworld Celestial Astrolabe & Star-Compass HUD (Alt+Shift+C) behind a
// dynamic import so bare `/` boots incur zero extra bundle bytes and zero CPU overhead.

import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { StarCompassController } from '../star-compass/boot.ts';

/** Canonical `?flags=` token for the Ringworld Celestial Astrolabe & Star-Compass. */
export const STAR_COMPASS_FLAG = 'star-compass';

const flag: FeatureFlag = {
  name: STAR_COMPASS_FLAG,
  task: 'feat-ring-star-compass',
  turnsOn:
    'Ringworld Celestial Astrolabe & Star-Compass HUD (star bearing/altitude, phase dial, cardinals, Alt+Shift+C)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: StarCompassController | undefined;

    void import('../star-compass/boot.ts')
      .then(({ attachStarCompass }) => {
        if (stopped) return;
        controller = attachStarCompass(app);
      })
      .catch((err) => {
        try {
          obs.error(err, { kind: 'star_compass.load' });
        } catch {
          // Isolate telemetry errors during flag load failure.
        }
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
