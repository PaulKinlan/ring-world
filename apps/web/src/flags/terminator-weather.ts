// ?flags=terminator-weather (docs/tasks/terminator-microclimate.md, #1106):
// Enables Ringworld Shadow-Square Terminator Microclimates: deterministic dawn mist,
// grazing specular ground dew glint, dusk cooling-front gusts, WCAG 2.2 AA directional
// phase captions, and a dedicated MessagePort bridge driving `TerminatorWeatherPass.setRepairedMask`.
// Heavy modules stay behind a dynamic import so default pages add zero bytes and zero CPU.
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { TerminatorWeatherController } from '../weather-terminator/boot.ts';

export const TERMINATOR_WEATHER_FLAG = 'terminator-weather';
const TERMINATOR_WEATHER_PORT_FLAG = '__arcwardTerminatorWeatherPort';
const TERMINATOR_WEATHER_BOOT = {
  bootPorts: [{ worker: 'render', token: TERMINATOR_WEATHER_PORT_FLAG }],
} as const;

const flag: FeatureFlag = {
  name: TERMINATOR_WEATHER_FLAG,
  task: 'terminator-microclimate',
  hub: {
    label: 'Terminator Weather',
    milestone: 'm3-living-ring',
    description: 'Shadow-square dawn mist, dew glint & dusk cooling gusts.',
  },
  turnsOn:
    'Ringworld shadow-square terminator microclimates: dawn mist, dew glint, dusk cooling gusts, and directional captions',
  configure: (boot) => configureDeclarativeBoot(TERMINATOR_WEATHER_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, TERMINATOR_WEATHER_PORT_FLAG);

    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: TerminatorWeatherController | undefined;

    mountLazyFlag(
      () => import('../weather-terminator/boot.ts'),
      ({ attachTerminatorWeather }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachTerminatorWeather(app, { renderPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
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
