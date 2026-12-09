// ?flags=chord-planner (#331, #736, #1844):
// Lazy-loaded Ringworld Ballistic-Chord Flight Path & Drop-Zone Planner (`Alt+Shift+P`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { ChordPlannerHandle } from '../chord-planner/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CHORD_PLANNER_FLAG = 'chord-planner';

const flag: FeatureFlag = {
  name: CHORD_PLANNER_FLAG,
  task: 'feat-ring-chord-planner',
  turnsOn: 'Ringworld Ballistic-Chord Flight Path & Drop-Zone Planner (Alt+Shift+P)',
  apply(app) {
    let stopped = false;
    let handle: ChordPlannerHandle | undefined;

    void import('../chord-planner/boot.ts')
      .then(({ attachChordPlanner }) => {
        if (stopped) return;
        const mounted = attachChordPlanner(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'chord-planner-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
