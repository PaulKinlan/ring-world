// ?flags=waypoints (task feat-ring-waypoints-and-compass):
// Lazy-loaded Ring-Address Waypoints, 6 curated landmarks, custom pin persistence,
// adaptive ETA, and top-edge azimuth/bearing compass (Shift+M pin, Shift+N cycle). Off on bare `/`.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { WaypointsController } from '../waypoints/boot.ts';

export const WAYPOINTS_FLAG = 'waypoints';

const flag: FeatureFlag = {
  name: WAYPOINTS_FLAG,
  task: 'feat-ring-waypoints-and-compass',
  turnsOn:
    'Ring-Address Waypoints, 6 curated landmarks & live azimuth/bearing compass (Shift+M pin, Shift+N cycle)',
  apply(app) {
    let stopped = false;
    let ctrl: WaypointsController | null = null;
    void import('../waypoints/boot.ts')
      .then(({ attachWaypoints }) => {
        if (stopped) return;
        ctrl = attachWaypoints(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'waypoints-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
