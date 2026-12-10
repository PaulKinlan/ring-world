// ?flags=controls-guide: Adaptive Quick-Reference Controls Guide (`?` / `Shift+/`).
// Cold-boot-diet safe: zero eager heavy-package value imports; lazy dynamic `import()`.
import { obs } from '@arcward/obs';
import type { ControlsGuideHandle } from '../controls-guide/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CONTROLS_GUIDE_FLAG = 'controls-guide';

const flag: FeatureFlag = {
  name: CONTROLS_GUIDE_FLAG,
  task: 'controls-guide',
  defaultEnabled: true,
  turnsOn:
    'Adaptive Quick-Reference Controls Guide (? / Shift+/) reacting to Keyboard, Touch, Gamepad, and A11y presets',
  apply(app) {
    let stopped = false;
    let handle: ControlsGuideHandle | undefined;

    void import('../controls-guide/boot.ts')
      .then(({ attachControlsGuide }) => {
        if (stopped) return;
        handle = attachControlsGuide(app);
      })
      .catch((err: unknown) => {
        if (!stopped) {
          obs.error(err, { source: 'controls-guide-flag' });
        }
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
