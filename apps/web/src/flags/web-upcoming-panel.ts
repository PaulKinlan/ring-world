// ?flags=ring-alerts (task web-upcoming-panel, #4905, design 46, idea W6 "The ring keeps
// time"): an "Upcoming" panel that lists what is about to happen at the places you watch
// (eclipses, first light, season turns, storms), with times on your own clock and a button to
// set a waypoint. Watched places are saved in this browser; nothing is sent anywhere.
// Notifications are a later task (web-ring-alerts) under the same flag name.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { UpcomingController } from '../upcoming/boot.ts';

export const RING_ALERTS_FLAG = 'ring-alerts';

const flag: FeatureFlag = {
  name: RING_ALERTS_FLAG,
  task: 'web-upcoming-panel',
  turnsOn:
    'Upcoming: a list of what is about to happen at the places you watch (eclipses, first light, season turns, storms) in your local time, with a button to set a waypoint',
  apply(app) {
    let stopped = false;
    let controller: UpcomingController | undefined;
    void import('../upcoming/boot.ts').then(
      ({ attachUpcoming }) => {
        if (stopped) return;
        controller = attachUpcoming(app);
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: RING_ALERTS_FLAG });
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
