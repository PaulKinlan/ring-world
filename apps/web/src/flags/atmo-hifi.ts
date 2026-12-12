// ?flags=atmo-hifi (render-atmosphere-hifi, #154 / #736): enables Hillaire multi-scattering
// sky, froxel aerial perspective, hero light shafts, and sky light while suppressing the
// legacy M1 sky and atmosphere defaults so both never run together.
import type { FeatureFlag } from '../skeleton/flags.ts';

const SUPERSEDED_M1_FLAGS = new Set(['render-sky', 'render-atmosphere']);

const flag: FeatureFlag = {
  name: 'atmo-hifi',
  defaults: { group: 'm15-hifi', order: 1 },
  task: 'render-atmosphere-hifi',
  hub: {
    label: 'Atmo HiFi',
    milestone: 'm6-beyond-ring',
    description: 'Hillaire multi-scattering atmosphere, froxel haze & volumetric shafts.',
  },
  turnsOn:
    'Hillaire multi-scattering atmosphere, froxel haze, light shafts, and sky light (replaces M1 sky and atmosphere)',
  configure(opts) {
    if (opts.workerFlags) {
      opts.workerFlags = opts.workerFlags.filter((f) => !SUPERSEDED_M1_FLAGS.has(f));
    }
    return undefined;
  },
};

export default flag;
