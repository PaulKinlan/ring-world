// ?flags=weather (docs/tasks/worldgen-weather.md, #1369):
// Activates synoptic weather telemetry and procedural rainfall + 343 m/s speed-of-sound
// delayed thunder audio behind a lazy dynamic import so default page startup pays zero
// bundle bytes and zero CPU cost.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { WeatherHudController } from '../weather/boot.ts';

/** Canonical flag name matching `WEATHER_FLAG` in `@arcward/worldgen`. */
export const WEATHER_FLAG = 'weather';

const flag: FeatureFlag = {
  name: WEATHER_FLAG,
  task: 'worldgen-weather',
  turnsOn:
    'Synoptic weather telemetry HUD (Shift+W) and procedural rainfall & delayed thunder audio',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: WeatherHudController | undefined;

    void import('../weather/boot.ts').then(
      ({ attachWeatherHud }) => {
        if (stopped) return;
        controller = attachWeatherHud(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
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
