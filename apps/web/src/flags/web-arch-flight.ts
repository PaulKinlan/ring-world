// The arch flight (task web-arch-flight, design 80), on by default; `?flags=no-arch-flight` switches
// it off. A player who has walked to three landmarks can look up at the arch, hold the survey key and
// fly there in one unbroken move, then look back up at where they started. The code stays behind a
// dynamic import. `atlas-reach` has the sim record the landmarks.
import { obs } from '@arcward/obs';
import type { ArchFlightController } from '../arch-flight/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const ARCH_FLIGHT_FLAG = 'arch-flight';

const flag: FeatureFlag = {
  name: ARCH_FLIGHT_FLAG,
  stage: 'core',
  defaultEnabled: true,
  bootWorkerFlags: ['atlas-reach'],
  task: 'web-arch-flight',
  hub: {
    label: 'Fly along the arch',
    milestone: 'm4-transit-lore-building',
    description: 'Walk to three landmarks, then look up at the arch, hold E, and fly there.',
  },
  turnsOn:
    'Fly along the arch: walk to three landmarks to earn it, then look up at any place on the ring, hold E, fly there in one unbroken move, and look back at where you started',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: ArchFlightController | undefined;
    mountLazyFlag(
      async () => {
        const [mod] = await Promise.all([import('../arch-flight/boot.ts'), app.ringReady]);
        return mod;
      },
      ({ attachArchFlight }) => {
        if (!stopped) controller = attachArchFlight(app);
      },
      {
        isStopped: () => stopped,
        onError: (err) => obs.error(err, { source: 'arch-flight-flag' }),
      },
    );
    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
