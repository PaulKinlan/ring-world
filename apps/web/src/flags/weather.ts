// ?flags=weather (docs/tasks/worldgen-weather.md, #1369):
// Activates synoptic weather telemetry, procedural rainfall + 343 m/s speed-of-sound delayed
// thunder audio, and a dedicated MessagePort live sample bridge to `WeatherPass.setWeatherSample`
// behind a lazy dynamic import so default page startup pays zero bundle bytes and zero CPU cost.
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WeatherHudController } from '../weather/boot.ts';

/** Canonical flag name matching `WEATHER_FLAG` in `@arcward/worldgen`. */
export const WEATHER_FLAG = 'weather';

const WEATHER_PORT_FLAG = '__arcwardWeatherPort';

const flag: FeatureFlag = {
  name: WEATHER_FLAG,
  defaults: { group: 'living-ring', order: 2 },
  task: 'worldgen-weather',
  bootPorts: [{ worker: 'render', token: WEATHER_PORT_FLAG }],
  hub: {
    label: 'Weather',
    milestone: 'm3-living-ring',
    description: 'Synoptic Barometer & Forecast HUD (Shift+W), storm fronts & delayed thunder.',
  },
  turnsOn:
    'Synoptic weather telemetry HUD (Shift+W), live weather render bridge, and procedural rainfall & delayed thunder audio',
  apply(app) {
    const renderPort = claimBootPort(app, WEATHER_PORT_FLAG);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: WeatherHudController | undefined;

    mountLazyFlag(
      () => import('../weather/boot.ts'),
      ({ attachWeatherHud }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachWeatherHud(app, {
          renderPort,
          // On by default since 2026-12-11: the panel stays closed until its hotkey
          // unless the link names the flag.
          initialVisible: isExplicitFlag(app, flag.name),
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the page.
        },
      },
    );

    return () => {
      stopped = true;
      const hadController = controller !== undefined;
      controller?.stop();
      controller = undefined;
      if (!hadController) {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
