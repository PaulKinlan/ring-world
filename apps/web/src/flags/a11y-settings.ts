import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical flag name matching `A11Y_SETTINGS_FLAG` in `@arcward/ui` (inlined to keep `@arcward/ui` lazy). */
export const A11Y_SETTINGS_FLAG = 'a11y-settings';

export interface A11ySettingsWebHandle {
  stop(): void;
}

const flag: FeatureFlag = {
  name: A11Y_SETTINGS_FLAG,
  defaults: { group: 'docked-tools', order: 4 },
  task: 'web-a11y-settings-flag',
  hub: {
    label: 'A11y Settings',
    milestone: 'm5-survival-inventory',
    description: '75-200% UI scale, high-contrast scrim, reduced motion, captions & channel gains.',
  },
  turnsOn:
    'Live Accessibility & Comfort HUD settings (75-200% UI scale, high-contrast scrim, reduced motion, caption size & channel gains)',
  apply(app: App) {
    if (!app.spec) return;
    let stopped = false;
    let handle: A11ySettingsWebHandle | undefined;

    mountLazyFlag(
      () => import('../a11y-settings/boot.ts'),
      ({ attachA11ySettings }) => {
        if (stopped) return;
        handle = attachA11ySettings(app);
      },
      {
        isStopped: () => stopped,
        onError: () => {
          // Optional accessibility flag: dynamic load failure never blocks the game.
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
