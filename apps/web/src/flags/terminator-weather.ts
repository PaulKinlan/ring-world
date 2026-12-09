// ?flags=terminator-weather (docs/tasks/terminator-microclimate.md, #1106):
// Enables Ringworld Shadow-Square Terminator Microclimates: deterministic dawn mist,
// grazing specular ground dew glint, dusk cooling-front gusts, and WCAG 2.2 AA directional
// phase captions. Heavy modules stay behind a dynamic import so default pages add zero
// bytes and zero CPU.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { TerminatorWeatherController } from '../weather-terminator/boot.ts';

export const TERMINATOR_WEATHER_FLAG = 'terminator-weather';

const flag: FeatureFlag = {
  name: TERMINATOR_WEATHER_FLAG,
  task: 'terminator-microclimate',
  turnsOn:
    'Ringworld shadow-square terminator microclimates: dawn mist, dew glint, dusk cooling gusts, and directional captions',
  apply(app) {
    if (!app.spec) return;
    let stopped = false;
    let controller: TerminatorWeatherController | undefined;

    void import('../weather-terminator/boot.ts').then(
      ({ attachTerminatorWeather }) => {
        if (stopped) return;
        controller = attachTerminatorWeather(app);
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
