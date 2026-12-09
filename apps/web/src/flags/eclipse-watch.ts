// ?flags=eclipse-watch (issue #736):
// Activates the Shadow-Square Eclipse & Solar-Day Predictor HUD (Shift+O) behind a lazy
// dynamic import so default bare `/` startup pays zero extra bundle bytes and zero CPU cost.

import type { EclipseWatchController } from '../eclipse-watch/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical `?flags=` token for the Shadow-Square Eclipse & Solar-Day Predictor. */
export const ECLIPSE_WATCH_FLAG = 'eclipse-watch';

const flag: FeatureFlag = {
  name: ECLIPSE_WATCH_FLAG,
  task: 'feat-ring-eclipse-watch',
  turnsOn: 'Shadow-Square Eclipse & Solar-Day Predictor HUD with Ring-Orbit diagram (Shift+O)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: EclipseWatchController | undefined;

    void import('../eclipse-watch/boot.ts')
      .then(({ attachEclipseWatch }) => {
        if (stopped) return;
        controller = attachEclipseWatch(app);
      })
      .catch(() => {
        // Optional feature flag: dynamic load failure never blocks the game.
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
