// ?flags=shadow-sundial (#736, #1844):
// Lazy-loaded Ringworld Shadow-Square Sundial & Arch-Phase Solar Compass (`Alt+Shift+U`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { ShadowSundialHandle } from '../shadow-sundial/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SHADOW_SUNDIAL_FLAG = 'shadow-sundial';

const flag: FeatureFlag = {
  name: SHADOW_SUNDIAL_FLAG,
  task: 'feat-ring-shadow-sundial',
  turnsOn: 'Ringworld Shadow-Square Sundial & Arch-Phase Solar Compass (Alt+Shift+U)',
  apply(app) {
    let stopped = false;
    let handle: ShadowSundialHandle | undefined;

    void import('../shadow-sundial/boot.ts')
      .then(({ attachShadowSundial }) => {
        if (stopped) return;
        const mounted = attachShadowSundial(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'shadow-sundial-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
