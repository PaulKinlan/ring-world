// ?flags=flight-autopilot — Live Terrain-Following Cruise & O'Neill Corridor Autopilot (#331, #2219).
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FlightAutopilotController } from '../flight-autopilot/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling Live Terrain-Following Cruise & O'Neill Corridor Autopilot (`?flags=flight-autopilot`). */
export const FLIGHT_AUTOPILOT_FLAG = 'flight-autopilot';

const flag: FeatureFlag = {
  name: FLIGHT_AUTOPILOT_FLAG,
  task: 'feat-web-flight-autopilot',
  defaultEnabled: true,
  turnsOn:
    'Live Terrain-Following Cruise, Orbit Loiter & O’Neill Corridor Autopilot controls with instant manual override (Alt+Shift+=)',
  apply(app) {
    let stopped = false;
    let ctrl: FlightAutopilotController | null = null;

    void import('../flight-autopilot/boot.ts')
      .then(({ attachFlightAutopilot }) => {
        if (stopped) return;
        ctrl = attachFlightAutopilot(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'flight-autopilot-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
