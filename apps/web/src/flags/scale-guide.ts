// ?flags=scale-guide (#167): Interactive Scale Comparator vista overlay showing
// Earth diameter at arch distance, Moon 0.5° reference reticle, and along-arch scale ticks.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'scale-guide',
  task: 'scale-guide',
  hub: {
    label: 'Scale Guide',
    milestone: 'm2-craft-audio',
    description: 'Interactive distance & ring-curvature scale overlays (Earth & Moon).',
  },
  turnsOn: 'Interactive Scale Comparator sky overlay (Earth, 0.5 deg Moon, along-arch scale ticks)',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../scale-guide/boot.ts').then(
      ({ attachScaleGuide }) => {
        if (stopped) return;
        detach = attachScaleGuide(app);
      },
      () => {
        // Optional D1/onboarding guide; dynamic load failure never interrupts boot.
      },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
