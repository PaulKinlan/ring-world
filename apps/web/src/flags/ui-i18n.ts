import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical flag name for UI localization & Options Language picker (`#5261`, design 63). */
export const UI_I18N_FLAG = 'ui-i18n';

export interface UiI18nWebHandle {
  stop(): void;
}

const flag: FeatureFlag = {
  name: UI_I18N_FLAG,
  task: 'web-i18n-picker',
  turnsOn:
    'Options Language picker (Auto, EN/ES/FR/DE/JA), arcward.locale.v1 persistence, <html lang/dir> sync, and live HUD localization',
  apply(app: App) {
    let stopped = false;
    let handle: UiI18nWebHandle | undefined;

    void import('../i18n/boot.ts').then(
      ({ attachUiI18n }) => {
        if (stopped) return;
        handle = attachUiI18n(app);
      },
      () => {
        // Optional localization flag: dynamic import failure leaves default English UI intact.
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
