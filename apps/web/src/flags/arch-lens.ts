// ?flags=arch-lens (#2330):
// Lazy-loaded Survey Reticle Inspector & Geometric Triangulation of Arch Ridges,
// Antipode Arcs, and Rim Walls (`Alt+Shift+X`). Zero bare `/` cost; zero shared edits.
import { obs } from '@arcward/obs';
import type { ArchLensHandle } from '../arch-lens/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ARCH_LENS_FLAG = 'arch-lens';

const flag: FeatureFlag = {
  name: ARCH_LENS_FLAG,
  task: 'feat-ringworld-exploration-pack',
  turnsOn:
    'Survey Reticle Inspector & Geometric Triangulation of Arch Ridges, Antipode Arcs & Rim Walls (Alt+Shift+X)',
  apply(app) {
    let stopped = false;
    let handle: ArchLensHandle | undefined;

    void import('../arch-lens/boot.ts')
      .then(({ attachArchLens }) => {
        if (stopped) return;
        const mounted = attachArchLens(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'arch-lens-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
