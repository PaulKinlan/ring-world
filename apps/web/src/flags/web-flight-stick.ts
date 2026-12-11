// ?flags=flight-stick (task web-flight-stick, design 47, idea W7): a connected flight
// stick or throttle flies the Flycycle and the Ship, and the controls guide (?) gains a
// "Flight stick" section with live axis bars, an axis chooser and invert toggles. With no
// stick connected nothing runs. The code loads on demand.
import { obs } from '@arcward/obs';
import type { FlightStickController } from '../flight-stick/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FLIGHT_STICK_FLAG = 'flight-stick';

const flag: FeatureFlag = {
  name: FLIGHT_STICK_FLAG,
  task: 'web-flight-stick',
  turnsOn:
    'Fly the Flycycle and Ship with a flight stick and throttle; live axes, axis chooser and invert toggles in the controls guide (?)',
  apply(app) {
    let stopped = false;
    let ctrl: FlightStickController | undefined;
    void import('../flight-stick/boot.ts').then(
      ({ attachFlightStick }) => {
        if (stopped) return;
        ctrl = attachFlightStick(app);
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { source: 'flight-stick-flag' });
      },
    );
    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
