// Core In-Game Options & Flag Graduation Wave 1 bridge (`?flags=options-drawer`).
// Cold-boot-diet safe: zero static value imports from heavy workspace packages; lazy dynamic `import()`.
import { obs } from '@arcward/obs';
import type { OptionsDrawerController } from '../options-drawer/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const OPTIONS_DRAWER_FLAG = 'options-drawer';

const flag: FeatureFlag = {
  name: OPTIONS_DRAWER_FLAG,
  task: 'feat-core-options-drawer-w1',
  turnsOn:
    'Unified Options & Settings drawer (World & Visuals, Craft & Exploration, Audio & Captions, HUD & Comfort) plus Wave 1 core defaults',
  apply(app) {
    let stopped = false;
    let ctrl: OptionsDrawerController | undefined;

    void import('../options-drawer/boot.ts')
      .then(({ attachOptionsDrawer }) => {
        if (stopped) return;
        ctrl = attachOptionsDrawer(app);
      })
      .catch((err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'options-drawer.load' });
        }
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
