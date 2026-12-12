// ?flags=habitat-lights (order 292): activates ring-seeded nocturnal settlement clusters,
// coastal harbor lanterns, and ridgeway lights (`HabitatLightsPass`). Active by default on
// high start (`living-ring`) with 0 GPU draw calls in daylight (`sunVis > 0.35`) or on
// airless/wrecked worlds, skipped on `lowStart`, and toggleable with `?flags=no-habitat-lights`.
import type { FeatureFlag } from '../skeleton/flags.ts';

export const HABITAT_LIGHTS_FLAG = 'habitat-lights';

const flag: FeatureFlag = {
  name: HABITAT_LIGHTS_FLAG,
  stage: 'core',
  defaults: { group: 'living-ring', order: 11 },
  task: 'habitat-lights',
  hub: {
    label: 'Habitat Lights',
    milestone: 'm3-living-ring',
    description:
      'Nocturnal valley settlements, harbor lanterns & ridgeway beacons (zero daylight draw cost).',
  },
  turnsOn:
    'Dusk and night horizon settlement clusters, harbor lights, and ridgeway lanterns (zero draws in daylight)',
};

export default flag;
