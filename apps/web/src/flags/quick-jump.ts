// ?flags=quick-jump (#169): press T (or click the floating button) to enter point-and-click
// quick-jump targeting over near terrain or the overhead sky arch, then click to teleport there.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'quick-jump',
  task: 'quick-jump',
  hub: {
    label: 'Quick Jump',
    milestone: 'm5-survival-inventory',
    description: 'Point-and-click instant teleport to ground terrain or overhead arch (KeyT).',
  },
  turnsOn: 'Point-and-click quick-jump teleport to ground terrain or the overhead sky arch (T)',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../quick-jump/boot.ts').then(
      ({ attachQuickJump }) => {
        if (stopped) return;
        detach = attachQuickJump(app);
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
