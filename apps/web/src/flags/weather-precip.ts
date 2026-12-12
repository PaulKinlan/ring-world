// ?flags=weather-precip (docs/tasks/render-weather.md, #1298, #1827):
// Enables GPU screen-anchored precipitation sheets, wet-surface sheen, and WCAG-safe lightning
// flashes in `@arcward/render`, and lazily mounts the synoptic Barometer & Forecast HUD bridge.
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { SynopticWeatherHudController } from '../weather/hud.ts';

export const WEATHER_PRECIP_FLAG = 'weather-precip';

const flag: FeatureFlag = {
  name: WEATHER_PRECIP_FLAG,
  defaults: { group: 'living-ring', order: 3 },
  task: 'render-weather',
  hub: {
    label: 'Weather Precip',
    milestone: 'm3-living-ring',
    description: 'GPU rain streaks, snow crystals, dust sheets & WCAG lightning flashes.',
    implies: ['weather'],
  },
  turnsOn:
    'GPU rain streaks, snow crystals, desert dust sheets, wet-surface sheen, WCAG-safe lightning flashes, and synoptic barometer HUD',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SynopticWeatherHudController | undefined;

    mountLazyFlag(
      () => import('../weather/hud.ts'),
      ({ attachSynopticWeatherHud }) => {
        if (stopped) return;
        controller = attachSynopticWeatherHud(app);
      },
      { isStopped: () => stopped },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
