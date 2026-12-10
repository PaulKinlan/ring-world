import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Query flag activating the private Expedition Field Journal (`?flags=field-journal`, #1109). */
export const FIELD_JOURNAL_FLAG = 'field-journal';

export interface FieldJournalHandle {
  stop(): void;
}

const flag: FeatureFlag = {
  name: FIELD_JOURNAL_FLAG,
  task: 'field-journal',
  defaultEnabled: true,
  turnsOn:
    'Private Expedition Field Journal & Ring-Scale Photo-Survey Logbook with OPFS/IDB storage (KeyJ)',
  apply(app: App) {
    if (!app.spec) return;
    let stopped = false;
    let handle: FieldJournalHandle | undefined;

    void import('../journal/boot.ts').then(
      ({ attachFieldJournal }) => {
        if (stopped) return;
        handle = attachFieldJournal(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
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
