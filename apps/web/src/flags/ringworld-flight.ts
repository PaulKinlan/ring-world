// ?flags=ringworld-flight (Paul Requests #1 & #17):
// Strictly opt-in showcase composite preset enabling Niven Ringworld & No Man's Sky flight
// render passes (`sky-riders`, `craft-sonic-cone`, `warp-streaks`, `rim-spires`, `space-tethers`,
// `shadow-squares`, `starship-docks`), flight physics, cockpit HUDs, and spatial audio.
// Zero bare `/` cost: `configure` runs only when requested and `boot.ts` is lazy-loaded via `import()`.
import { obs } from '@arcward/obs';
import type { RingworldFlightController } from '../ringworld-flight/boot.ts';
import {
  applyRingworldFlightConfigure,
  discoverFlightSiblingFlags,
  RINGWORLD_FLIGHT_FLAG,
} from '../ringworld-flight/compose.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { RINGWORLD_FLIGHT_FLAG } from '../ringworld-flight/compose.ts';

const flag: FeatureFlag = {
  name: RINGWORLD_FLIGHT_FLAG,
  task: 'feat-web-wire-ringworld-flight-bundle',
  turnsOn:
    'Niven Ringworld & No Man’s Sky flight showcase (Sky Riders, sonic cone, warp streaks, rim spires, space tethers, shadow squares, starship docks & flight HUDs)',
  configure(opts) {
    return applyRingworldFlightConfigure(opts, discoverFlightSiblingFlags());
  },
  apply(app) {
    let stopped = false;
    let controller: RingworldFlightController | undefined;

    void import('../ringworld-flight/boot.ts')
      .then(({ attachRingworldFlight }) => {
        if (stopped) return;
        const mounted = attachRingworldFlight(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'ringworld-flight-flag' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
