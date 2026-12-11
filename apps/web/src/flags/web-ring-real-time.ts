// ?flags=ring-real-time (task web-ring-real-time, #5070, design 61, decision
// 2026-12-11-ring-time-is-real-time): every ring keeps real time. The ring opens at its own
// "now", the same for everyone and after every reload. A time in the link, the Time panel
// and photo mode's dial show a preview, marked "Previewing another time", that "Return to
// now" leaves. Off by default until Paul has tried it.
import { obs } from '@arcward/obs';
import type { RingRealTimeController } from '../ring-real-time/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RING_REAL_TIME_FLAG = 'ring-real-time';

/** Did the link the page was opened with carry a time? Read before boot rewrites the address. */
function linkHasTime(search: string | undefined): boolean {
  try {
    return new URLSearchParams(search ?? '').has('t');
  } catch {
    return false;
  }
}

let linkHadTime = false;

const flag: FeatureFlag = {
  name: RING_REAL_TIME_FLAG,
  task: 'web-ring-real-time',
  turnsOn:
    'Ring time: the ring keeps real time, the same for everyone and after a reload; a time in the link, the Time panel and photo mode become a marked preview with "Return to now"',
  configure(opts) {
    opts.ringRealTime = true;
    linkHadTime = linkHasTime(opts.location?.search ?? globalThis.location?.search);
    return undefined;
  },
  apply(app) {
    let stopped = false;
    let controller: RingRealTimeController | undefined;
    void import('../ring-real-time/boot.ts').then(
      ({ attachRingRealTime }) => {
        if (stopped) return;
        controller = attachRingRealTime(app, { linkHadTime });
      },
      (err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: RING_REAL_TIME_FLAG });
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
