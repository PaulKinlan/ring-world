// ?flags=hero-landmarks (order 234): activates monumental Builder monoliths, transit portal
// arches, and twilight trailhead spires (`HeroLandmarksPass`) grounded onto terrain and rims
// within 4.5 km. Active by default on high start (`living-ring`), skipped cleanly on `lowStart`,
// and toggleable with `?flags=no-hero-landmarks`.
import type { FeatureFlag } from '../skeleton/flags.ts';

export const HERO_LANDMARKS_FLAG = 'hero-landmarks';

const flag: FeatureFlag = {
  name: HERO_LANDMARKS_FLAG,
  stage: 'core',
  defaults: { group: 'living-ring', order: 10 },
  task: 'worldgen-hero-landmark-sites',
  hub: {
    label: 'Hero Landmarks',
    milestone: 'm3-living-ring',
    description:
      'Monumental Builder monoliths, transit portals & twilight trailhead spires along terrain ridges.',
  },
  turnsOn:
    'Monumental Builder monoliths, transit portals, and twilight trailhead spires grounded along terrain ridges and overlooks',
};

export default flag;
