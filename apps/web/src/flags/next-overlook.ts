// ?flags=next-overlook (#296): adds a compact "Next overlook (G)" button and shortcut that
// lazily gathers spatially separated scenic vistas around the player and teleports between them.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'next-overlook',
  task: 'next-overlook',
  hub: {
    label: 'Next Overlook',
    milestone: 'm5-survival-inventory',
    description: 'Cycle between curated scenic overlooks along the ring via KeyG.',
  },
  turnsOn: 'Cycle between spatially separated scenic overlooks via G or floating button',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../overlooks/boot.ts').then(
      ({ attachNextOverlook }) => {
        if (stopped) return;
        detach = attachNextOverlook(app);
      },
      () => {
        // Optional exploration flag; dynamic load failure never interrupts boot.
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
