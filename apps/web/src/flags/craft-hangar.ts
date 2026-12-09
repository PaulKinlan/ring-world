// ?flags=craft-hangar (#331, #736, #1844):
// Lazy-loaded Ringworld Craft Hangar & Loadout Configurator (`Alt+Shift+G`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { CraftHangarHandle } from '../craft-hangar/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CRAFT_HANGAR_FLAG = 'craft-hangar';

const flag: FeatureFlag = {
  name: CRAFT_HANGAR_FLAG,
  task: 'feat-craft-hangar-presets',
  turnsOn: 'Interactive Ringworld Craft Hangar & Loadout Configurator (Alt+Shift+G)',
  apply(app) {
    let stopped = false;
    let handle: CraftHangarHandle | undefined;

    void import('../craft-hangar/boot.ts')
      .then(({ attachCraftHangar }) => {
        if (stopped) return;
        const mounted = attachCraftHangar(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'craft-hangar-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
