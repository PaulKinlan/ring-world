// ?flags=weather-precip (docs/tasks/render-weather.md, #1298, #1827):
// Enables GPU screen-anchored precipitation sheets, wet-surface sheen, and WCAG-safe lightning
// flashes in `@arcward/render`, and lazily mounts the synoptic Barometer & Forecast HUD bridge.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SynopticWeatherHudController } from '../weather/hud.ts';

export const WEATHER_PRECIP_FLAG = 'weather-precip';

const flag: FeatureFlag = {
  name: WEATHER_PRECIP_FLAG,
  task: 'render-weather',
  turnsOn:
    'GPU rain streaks, snow crystals, desert dust sheets, wet-surface sheen, WCAG-safe lightning flashes, and synoptic barometer HUD',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SynopticWeatherHudController | undefined;

    void import('../weather/hud.ts').then(
      ({ attachSynopticWeatherHud }) => {
        if (stopped) return;
        controller = attachSynopticWeatherHud(app);
      },
      () => {
        // Optional UI telemetry bridge: dynamic load failure never blocks the page.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
