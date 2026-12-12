// ?flags=render-hifi (decision 2026-12-08-default-m15-visual-stack): umbrella preset for the
// verified 16-pass M1.5 visual stack (expanded by skeleton/wire.ts and on by default; pass
// ?flags=no-render-hifi or ?flags=-render-hifi to fall back to bare M1 rendering).
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'render-hifi',
  defaults: { group: 'm15-hifi', order: 0 },
  task: 'render-hifi-integration',
  hub: {
    label: 'Render HiFi',
    milestone: 'm6-beyond-ring',
    description:
      'Full M1.5/M6 visual stack (Hillaire sky, PBR, 3D craft/fauna models, water, TAA & post).',
  },
  turnsOn:
    'Full M1.5 visual stack umbrella (Hillaire atmosphere, PBR surfaces, shadows, water, reflections, trees, groundcover, clouds, ambient occlusion, micro-life, waterfalls, horizon skirt, sky delighters, TAA, and post)',
};

export default flag;
