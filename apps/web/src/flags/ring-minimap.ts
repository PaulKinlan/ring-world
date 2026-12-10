// ?flags=ring-minimap — Live Ringworld Orbital & O'Neill Cross-Section Mini-Map (#3377).
// Strictly opt-in lazy shell: zero eager heavy workspace imports so bare `/` cold-boot stays untouched.
import { obs } from '@arcward/obs';
import type { RingMinimapController } from '../ring-minimap/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RING_MINIMAP_FLAG = 'ring-minimap';

const flag: FeatureFlag = {
  name: RING_MINIMAP_FLAG,
  task: 'feat-web-ring-minimap',
  defaultEnabled: true,
  turnsOn:
    "Live SVG Ringworld Orbital & O'Neill Cylinder Cross-Section Mini-Map with terminator zones, Option B 3+3 strips, radial 0g altitude & rim/end-cap bar (Alt+Shift+5)",
  apply(app) {
    let stopped = false;
    let ctrl: RingMinimapController | null = null;

    void import('../ring-minimap/boot.ts')
      .then(({ attachRingMinimap }) => {
        if (stopped) return;
        ctrl = attachRingMinimap(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'ring-minimap-flag' });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      try {
        ctrl?.stop();
      } catch (err) {
        obs.error(err, { source: 'ring-minimap-flag.stop' });
      }
      ctrl = null;
    };
  },
};

export default flag;
