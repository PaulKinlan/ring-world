// ?flags=arch-flight (task web-arch-flight, design 80): look up at the arch, hold the survey key and
// fly there in one unbroken move, then look back up at where you started. The code stays behind a
// dynamic import, so the default page pays nothing for it.
import { obs } from '@arcward/obs';
import type { ArchFlightController } from '../arch-flight/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const ARCH_FLIGHT_FLAG = 'arch-flight';

const flag: FeatureFlag = {
  name: ARCH_FLIGHT_FLAG,
  stage: 'opt-in',
  task: 'web-arch-flight',
  hub: {
    label: 'Fly along the arch',
    milestone: 'm4-transit-lore-building',
    description: 'Look up at the arch, hold E, and fly there in one unbroken move.',
  },
  turnsOn:
    'Fly along the arch: look up at any place on the ring, hold E, fly there in one unbroken move, then look back at where you started',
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
