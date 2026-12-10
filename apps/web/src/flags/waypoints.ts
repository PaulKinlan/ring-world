// ?flags=waypoints (#2282): lazy-loaded top-edge azimuth compass strip, 6 curated ring
// landmarks, Shift+M cap-32 localStorage pins, adaptive Foot/Flycycle/Ship ETA, and shareable
// Ring-Address URLs. Bare `/` incurs 0 bytes and 0 GPU cost.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const WAYPOINTS_FLAG = 'waypoints';

const flag: FeatureFlag = {
  name: WAYPOINTS_FLAG,
  task: 'ui-atlas-and-waypoints',
  turnsOn:
    'Azimuth compass strip, 6 curated ring landmarks, Shift+M pins & adaptive ETA via Alt+Shift+,',
  apply(app) {
    let stopped = false;
    let stopHandle: (() => void) | undefined;
    void import('../waypoints/boot.ts').then(
      ({ attachWaypoints }) => {
        if (stopped) return;
        const mounted = attachWaypoints(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        stopHandle = () => mounted.stop();
      },
      (err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.apply', flag: WAYPOINTS_FLAG });
        }
      },
    );
    return () => {
      stopped = true;
      stopHandle?.();
      stopHandle = undefined;
    };
  },
};

export default flag;
