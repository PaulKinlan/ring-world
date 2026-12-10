// ?flags=expedition-journal — Live Explorer Odometer, Journey Milestones & Shareable Travelogue (#3540).
// Strictly opt-in lazy shell: zero eager heavy workspace imports so bare `/` cold-boot stays untouched.
import { obs } from '@arcward/obs';
import type { ExpeditionJournalController } from '../expedition-journal/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const EXPEDITION_JOURNAL_FLAG = 'expedition-journal';

const flag: FeatureFlag = {
  name: EXPEDITION_JOURNAL_FLAG,
  task: 'feat-web-expedition-journal',
  defaultEnabled: true,
  turnsOn:
    'Live Explorer Odometer, per-ring Journey Milestones persisted in localStorage & 1-click Markdown Travelogue export (Alt+Shift+1)',
  apply(app) {
    let stopped = false;
    let ctrl: ExpeditionJournalController | null = null;

    void import('../expedition-journal/boot.ts')
      .then(({ attachExpeditionJournal }) => {
        if (stopped) return;
        ctrl = attachExpeditionJournal(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'expedition-journal-flag' });
      });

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
