// ?flags=atmo-hifi (render-atmosphere-hifi, #154 / #736): enables Hillaire multi-scattering
// sky, froxel aerial perspective, hero light shafts, and sky light while suppressing the
// legacy M1 sky and atmosphere defaults so both never run together.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'atmo-hifi',
  defaults: { group: 'm15-hifi', order: 1 },
  task: 'render-atmosphere-hifi',
  bootStripWorkerFlags: ['render-sky', 'render-atmosphere'],
  hub: {
    label: 'Atmo HiFi',
    milestone: 'm6-beyond-ring',
    description: 'Hillaire multi-scattering atmosphere, froxel haze & volumetric shafts.',
  },
  turnsOn:
    'Hillaire multi-scattering atmosphere, froxel haze, light shafts, and sky light (replaces M1 sky and atmosphere)',
};

export default flag;
