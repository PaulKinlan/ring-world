// Ring of the Day (task web-ring-of-the-day, design 51, idea G1):
// active automatically on `/day/today`, `/day/<yyyy-mm-dd>`, and `#day=<date>` links (opt out
// with `?flags=no-ring-of-the-day`), via Tools -> Ring of the Day, or via `?flags=ring-of-the-day`.
// Single-player card & calendar load on demand; only the small `/day/` route check stays light.
import { obs } from '@arcward/obs';
import type { DayGalleryController } from '../day-gallery/boot.ts';
import type { RingOfTheDayController } from '../ring-of-the-day/boot.ts';
import {
  RING_OF_THE_DAY_FLAG,
  rememberDayArrival,
  resolveDayRoute,
} from '../ring-of-the-day/route.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { RING_OF_THE_DAY_FLAG };

const flag: FeatureFlag = {
  name: RING_OF_THE_DAY_FLAG,
  task: 'web-ring-of-the-day',
  turnsOn:
    "Today's ring card with a countdown, /day/<date> and /day/today links, and a calendar of past days with your atlas progress",
  // Before boot: a `/day/...` link becomes the day's ring at its normal address, in place
  // (no reload), so the page boots as if that address had been opened.
  configure(opts) {
    const loc = opts.location ?? globalThis.location;
    if (!loc) return undefined;
    const arrival = resolveDayRoute(
      { pathname: loc.pathname, search: loc.search, hash: loc.hash },
      Date.now(),
    );
    rememberDayArrival(arrival);
    if (!arrival) return undefined;
    const { pathname, search, hash } = arrival;
    opts.location = { pathname, search, hash };
    try {
      const hist = opts.history ?? globalThis.history;
      hist?.replaceState(hist.state, '', `${pathname}${search}${hash}`);
    } catch {
      // An opaque origin cannot rewrite its address; the page still opens the ring.
    }
    obs.event('ring-of-the-day.link', {
      date: arrival.date,
      ...(arrival.refused ? { refused: arrival.refused } : {}),
    });
    return () => rememberDayArrival(undefined);
  },
  apply(app) {
    let stopped = false;
    let ctrl: RingOfTheDayController | undefined;
    let gallery: DayGalleryController | undefined;
    void import('../ring-of-the-day/boot.ts').then(
      ({ attachRingOfTheDay }) => {
        if (stopped) return;
        ctrl = attachRingOfTheDay(app);
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { source: 'ring-of-the-day-flag' });
      },
    );
    void import('../day-gallery/boot.ts').then(
      ({ attachDayGallery }) => {
        if (stopped) return;
        gallery = attachDayGallery(app);
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { source: 'day-gallery-flag' });
      },
    );
    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
      gallery?.stop();
      gallery = undefined;
    };
  },
};

export default flag;
