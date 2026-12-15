// User Timing on custom tracks, so the browser's Performance panel shows our spans from
// every thread beside its own data (08). Uses the DevTools extensibility `detail` shape.
import type { Sink } from '../sink.ts';

const TRACK_GROUP = 'Arcward';
/** Clear our entries from the timeline buffer this often; DevTools has already seen them. */
const CLEAR_EVERY = 5000;

export function userTimingSink(perf: Performance = performance): Sink {
  let written = 0;
  const origin = perf.timeOrigin;
  return {
    name: 'user-timing',
    write(records) {
      for (const r of records) {
        if (r.k === 'span') {
          perf.measure(r.n, {
            start: r.t0 - origin,
            duration: r.d,
            detail: {
              devtools: {
                dataType: 'track-entry',
                track: r.th,
                trackGroup: TRACK_GROUP,
                color: 'primary',
              },
            },
          });
        } else if (r.k === 'event' || r.k === 'error') {
          const label = r.k === 'event' ? r.n : `error: ${r.msg}`;
          perf.mark(label, {
            startTime: Math.max(0, r.t - origin),
            detail: {
              devtools: {
                dataType: 'marker',
                color: r.k === 'error' ? 'error' : 'secondary',
                tooltipText: `${r.th}`,
              },
            },
          });
        } else {
          continue;
        }
        if (++written >= CLEAR_EVERY) {
          perf.clearMeasures();
          perf.clearMarks();
          written = 0;
        }
      }
    },
  };
}
