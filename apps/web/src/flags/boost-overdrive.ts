// ?flags=boost-overdrive (Refs #2829, #2834):
// Enables Pulse-Boost Ship flight overdrive, Q/E barrel-roll evade, R Split-S reversal,
// and B overdrive pulse driving the FlightOverdrivePanel HUD via @arcward/sim maneuvers behind
// a lazy dynamic import so bare `/` boots add zero extra cold-boot JS or DOM cost.
import { obs } from '@arcward/obs';
import type { BoostOverdriveController } from '../boost-overdrive/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const BOOST_OVERDRIVE_FLAG = 'boost-overdrive';

const flag: FeatureFlag = {
  name: BOOST_OVERDRIVE_FLAG,
  task: 'feat-sim-craft-boost-overdrive-maneuvers',
  hub: {
    label: 'Boost Overdrive',
    milestone: 'other',
    description: 'High-energy craft overdrive thruster plumes & peak-Mach surge visual feedback.',
  },
  turnsOn:
    'Flight boost overdrive capacitor, Mach telemetry, Q/E barrel-roll evade, R Split-S reversal & overdrive HUD',
  apply(app) {
    let stopped = false;
    let controller: BoostOverdriveController | undefined;

    void import('../boost-overdrive/boot.ts')
      .then(({ attachBoostOverdrive }) => {
        if (stopped) return;
        controller = attachBoostOverdrive(app);
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.boost-overdrive.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
