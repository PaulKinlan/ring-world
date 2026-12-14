// ?flags=weather-coupled (Concept Sweep Lens 2 #1 — World-Coupled Living Storms):
// Lazy-loaded flag enabling 3D wind-slanted precipitation sheets, directional cloud-to-cloud
// sheet lightning around the live storm bearing, atmospheric storm-front horizon darkening,
// and wet-basin specular sheen modulation in `WeatherPass`.
// Zero static value imports from heavy packages (cold-boot bundle diet safe).
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
  getBootInitialSearch,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WeatherCoupledController } from '../weather-coupled/boot.ts';

/** Canonical flag name enabling World-Coupled Living Storms (`?flags=weather-coupled`). */
export const WEATHER_COUPLED_FLAG = 'weather-coupled';

const WEATHER_PRECIP_FLAG = 'weather-precip';
const WEATHER_COUPLED_PORT_FLAG = '__arcwardWeatherCoupledPort';

const flag: FeatureFlag = {
  name: WEATHER_COUPLED_FLAG,
  defaults: { group: 'living-ring', order: 9 },
  task: 'weather-coupled-storms',
  bootPorts: [{ worker: 'render', token: WEATHER_COUPLED_PORT_FLAG }],
  bootWorkerFlags: [WEATHER_PRECIP_FLAG, WEATHER_COUPLED_FLAG],
  hub: {
    label: 'Weather Coupled',
    milestone: 'other',
    description:
      'World-coupled living rainstorms, gusts, shifting cloud decks & localized downpours.',
  },
  turnsOn:
    'World-coupled living storms: 3D wind-slanted rain/snow/dust sheets, directional sheet lightning, storm-front horizon darkening, and wet-basin sheen',
  apply(app) {
    let stopped = false;
    let controller: WeatherCoupledController | undefined;
    const renderPort = claimBootPort(app, WEATHER_COUPLED_PORT_FLAG) ?? undefined;
    const search = getBootInitialSearch(app);

    mountLazyFlag(
      () => import('../weather-coupled/boot.ts'),
      ({ attachWeatherCoupled }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachWeatherCoupled(app, { renderPort, search });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
