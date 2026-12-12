// ?flags=flight-autopilot — Live Terrain-Following Cruise & O'Neill Corridor Autopilot (#331, #2219, #4765).
// Explicit `?flags=flight-autopilot` loads eagerly; bare `/` mounts lightweight stub until opened.
import type { FeatureFlag } from '../skeleton/flags.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

/** Canonical query flag enabling Live Terrain-Following Cruise & O'Neill Corridor Autopilot (`?flags=flight-autopilot`). */
export const FLIGHT_AUTOPILOT_FLAG = 'flight-autopilot';

const flag: FeatureFlag = {
  name: FLIGHT_AUTOPILOT_FLAG,
  task: 'feat-web-flight-autopilot',
  hub: {
    label: 'Flight Autopilot',
    milestone: 'other',
    description:
      'Autonomous Open Ring & O’Neill flight autopilot with altitude hold, heading cruise & Option B glass-window avoidance.',
  },
  defaultEnabled: true,
  turnsOn:
    'Live Terrain-Following Cruise, Orbit Loiter & O’Neill Corridor Autopilot controls with instant manual override (Alt+Shift+=)',
  apply(app) {
    let stopped = false;
    let dispose: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(FLIGHT_AUTOPILOT_FLAG);

    if (explicit) {
      void import('../flight-autopilot/boot.ts')
        .then(({ attachFlightAutopilot }) => {
          if (stopped) return;
          const ctrl = attachFlightAutopilot(app, { mountTrigger: true });
          dispose = () => ctrl.stop();
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'flight-autopilot-flag');
        });
    } else {
      void import('../flight-autopilot/stub.ts')
        .then(({ attachFlightAutopilotStub }) => {
          if (stopped) return;
          dispose = attachFlightAutopilotStub(app, { mountTrigger: false });
        })
        .catch((err: unknown) => {
          reportLazyImportError(err, 'flight-autopilot-flag');
        });
    }

    return () => {
      if (stopped) return;
      stopped = true;
      dispose?.();
      dispose = undefined;
    };
  },
};

export default flag;
