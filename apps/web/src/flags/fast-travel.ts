// ?flags=fast-travel — Scenic Waypoint Warp & Express Transit (#331, #2219).
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FastTravelController } from '../fast-travel/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling Scenic Waypoint Warp & Express Transit (`?flags=fast-travel`). */
export const FAST_TRAVEL_FLAG = 'fast-travel';

const flag: FeatureFlag = {
  name: FAST_TRAVEL_FLAG,
  task: 'feat-web-fast-travel',
  hub: {
    label: 'Fast Travel',
    milestone: 'other',
    description:
      'Scenic Waypoint Warp launcher for 1-click leaps across ring sectors & curated overlooks (Alt+Shift+2).',
  },
  turnsOn:
    'Scenic Waypoint Warp & Express Transit: nearby coastline/peak/valley/spinward/O’Neill zero-g & opposite-strip swoop-warps plus personal bookmarks (Alt+Shift+2)',
  apply(app) {
    let stopped = false;
    let ctrl: FastTravelController | null = null;

    void import('../fast-travel/boot.ts')
      .then(({ attachFastTravel }) => {
        if (stopped) return;
        ctrl = attachFastTravel(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'fast-travel-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
