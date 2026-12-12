// ?flags=field-journal — Private Expedition Field Journal (#1109, #4765).
// Explicit `?flags=field-journal` loads eagerly; bare `/` keeps @arcward/{worldgen,sim,address,ui} deferred until opened or traveled.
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
  hub: {
    label: 'Field Journal',
    milestone: 'm4-transit-lore-building',
    description: 'Private expedition journal, photo-survey notes & OPFS/IDB storage (KeyJ).',
  },
  defaultEnabled: true,
  turnsOn:
    'Private Expedition Field Journal & Ring-Scale Photo-Survey Logbook with OPFS/IDB storage (KeyJ)',
  apply(app: App) {
    if (!app.spec) return undefined;
    let stopped = false;
    let dispose: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(FIELD_JOURNAL_FLAG);

    if (explicit) {
      void import('../journal/boot.ts').then(
        ({ attachFieldJournal }) => {
          if (stopped) return;
          const handle = attachFieldJournal(app, { showTrigger: true });
          dispose = () => handle.stop();
        },
        () => {
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    } else {
      void import('../journal/stub.ts').then(
        ({ attachFieldJournalStub }) => {
          if (stopped) return;
          dispose = attachFieldJournalStub(app, { showTrigger: false });
        },
        () => {
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    }

    return () => {
      if (stopped) return;
      stopped = true;
      dispose?.();
      dispose = undefined;
    };
  },
};

export default flag;
