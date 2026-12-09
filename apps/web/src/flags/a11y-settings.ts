import { A11Y_SETTINGS_FLAG } from '../a11y-settings/mirror.ts';
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { A11Y_SETTINGS_FLAG };

export interface A11ySettingsWebHandle {
  stop(): void;
}

const flag: FeatureFlag = {
  name: A11Y_SETTINGS_FLAG,
  task: 'web-a11y-settings-flag',
  turnsOn:
    'Live Accessibility & Comfort HUD settings (75-200% UI scale, high-contrast scrim, reduced motion, caption size & channel gains)',
  apply(app: App) {
    if (!app.spec) return;
    let stopped = false;
    let handle: A11ySettingsWebHandle | undefined;

    void import('../a11y-settings/boot.ts').then(
      ({ attachA11ySettings }) => {
        if (stopped) return;
        handle = attachA11ySettings(app);
      },
      () => {
        // Optional accessibility flag: dynamic load failure never blocks the game.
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
