// ?flags=micro-life (issue #192 PR 2): enables the GPU-driven instanced local micro-life pass
// (sunlit pollen & dust motes, bioluminescent twilight/night fireflies, and wind-carried debris /
// diamond-dust wisps) in the render worker.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'micro-life',
  defaults: { group: 'm15-hifi', order: 10 },
  task: 'micro-life',
  hub: {
    label: 'Micro Life',
    milestone: 'm3-living-ring',
    description: 'GPU-driven sunlit pollen, twilight fireflies, and wind-carried debris.',
  },
  turnsOn:
    'GPU-driven instanced sunlit pollen, twilight bioluminescent fireflies, and wind-carried debris',
  apply() {
    // Render pass is auto-discovered and gated inside @arcward/render via ?flags=micro-life.
  },
};

export default flag;
