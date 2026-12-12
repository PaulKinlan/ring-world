// ?flags=controls-guide: Adaptive Quick-Reference Controls Guide (`?` / `Shift+/`).
// #4765: Explicit `?flags=controls-guide` loads eagerly; bare `/` mounts a lightweight `?` trigger
// stub until clicked or `?` pressed.
import type { ControlsGuideHandle } from '../controls-guide/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export const CONTROLS_GUIDE_FLAG = 'controls-guide';

const flag: FeatureFlag = {
  name: CONTROLS_GUIDE_FLAG,
  task: 'controls-guide',
  hub: {
    label: 'Controls Guide',
    milestone: 'other',
    description:
      'Controls Guide v3: Wave 600+ hotkey reference, input-device filter & 1-click Markdown Cheat Sheet copy (?).',
  },
  defaultEnabled: true,
  turnsOn:
    'Adaptive Quick-Reference Controls Guide (? / Shift+/) reacting to Keyboard, Touch, Gamepad, and A11y presets',
  apply(app) {
    let stopped = false;
    let handle: ControlsGuideHandle | undefined;
    let stopStub: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(CONTROLS_GUIDE_FLAG);

    if (explicit) {
      void import('../controls-guide/boot.ts')
        .then(({ attachControlsGuide }) => {
          if (stopped) return;
          handle = attachControlsGuide(app);
        })
        .catch((err: unknown) => {
          if (!stopped) {
            reportLazyImportError(err, 'controls-guide-flag');
          }
        });
    } else {
      void import('../controls-guide/stub.ts')
        .then(({ attachControlsGuideStub }) => {
          if (stopped) return;
          stopStub = attachControlsGuideStub(app, { mountTrigger: false });
        })
        .catch((err: unknown) => {
          if (!stopped) {
            reportLazyImportError(err, 'controls-guide-flag');
          }
        });
    }

    return () => {
      stopped = true;
      stopStub?.();
      stopStub = undefined;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
