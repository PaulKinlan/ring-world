// ?flags=world-lab (#2219): Geometry & Generator Switcher letting players jump between
// Open Ringworlds, Island Three, Rama O'Neill cylinders (Option A continuous land vs
// Option B alternating land/window bands), and pluggable worldgen profiles in 1 click.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'world-lab',
  task: 'world-lab',
  defaultEnabled: true,
  turnsOn:
    'World Lab (Alt+Shift+W): 1-click switcher for Open Ring, Island Three, Rama cylinders & worldgen profiles',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../world-lab/boot.ts').then(
      ({ attachWorldLab }) => {
        if (stopped) return;
        detach = attachWorldLab(app);
      },
      () => {
        // Optional experimental switcher; dynamic load failure never interrupts boot.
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
