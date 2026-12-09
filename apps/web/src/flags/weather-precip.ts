// ?flags=weather-precip (docs/tasks/render-weather.md, #1298):
// Enables GPU screen-anchored precipitation sheets (rain streaks, snow crystals, desert dust),
// wet-surface terrain sheen, and WCAG 2.2 SC 2.3.1-bounded lightning sky flashes in `@arcward/render`.
import type { FeatureFlag } from '../skeleton/flags.ts';

export const WEATHER_PRECIP_FLAG = 'weather-precip';

const flag: FeatureFlag = {
  name: WEATHER_PRECIP_FLAG,
  task: 'render-weather',
  turnsOn:
    'GPU rain streaks, snow crystals, desert dust sheets, wet-surface sheen, and WCAG-safe lightning flashes',
};

export default flag;
