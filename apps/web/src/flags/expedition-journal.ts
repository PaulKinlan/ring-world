// ?flags=expedition-journal — Live Explorer Odometer, Journey Milestones & Shareable Travelogue (#3540).
// Strictly opt-in lazy shell: zero eager heavy workspace imports so bare `/` cold-boot stays untouched.
import { obs } from '@arcward/obs';
import type { ExpeditionJournalController } from '../expedition-journal/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const EXPEDITION_JOURNAL_FLAG = 'expedition-journal';

const flag: FeatureFlag = {
  name: EXPEDITION_JOURNAL_FLAG,
  task: 'feat-web-expedition-journal',
  hub: {
    label: 'Expedition Journal',
    milestone: 'other',
    description:
      'Expedition Journal v4: searchbox, habitat/bookmark filters, 26+-generator Markdown log & discovered landmark milestones (Alt+Shift+1).',
  },
  defaultEnabled: true,
  turnsOn:
    'Live Explorer Odometer, per-ring Journey Milestones persisted in localStorage & 1-click Markdown Travelogue export (Alt+Shift+1)',
  apply(app) {
    let stopped = false;
    let ctrl: ExpeditionJournalController | null = null;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(EXPEDITION_JOURNAL_FLAG);

    mountLazyFlag(
      () => import('../expedition-journal/boot.ts'),
      ({ attachExpeditionJournal }) => {
        if (stopped) return;
        ctrl = attachExpeditionJournal(app, { mountTrigger: explicit });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          obs.error(err, { source: 'expedition-journal-flag' });
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      try {
        ctrl?.stop();
      } catch (err) {
        obs.error(err, { source: 'expedition-journal-flag.stop' });
      }
      ctrl = null;
    };
  },
};

export default flag;
