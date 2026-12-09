// User Timing on custom tracks, so the browser's Performance panel shows our spans from
// every thread beside its own data (08). Uses the DevTools extensibility `detail` shape.
import type { Sink } from '../sink.ts';

const TRACK_GROUP = 'Arcward';
/** Clear our entries from the timeline buffer this often; DevTools has already seen them. */
const CLEAR_EVERY = 5000;

export function userTimingSink(perf: Performance = performance): Sink {
  let written = 0;
  const target = perf ?? performance;
  const origin = Number.isFinite(target?.timeOrigin) ? target.timeOrigin : 0;
  return {
    name: 'user-timing',
    write(records) {
      if (!target || !Array.isArray(records) || records.length === 0) return;
      for (const r of records) {
        if (!r || typeof r !== 'object') continue;
        try {
          if (r.k === 'span') {
            const rawStart = r.t0 - origin;
            const start = Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0;
            const duration = Number.isFinite(r.d) ? Math.max(0, r.d) : 0;
            target.measure(r.n, {
              start,
              duration,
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
            const rawStart = r.t - origin;
            target.mark(label, {
              startTime: Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0,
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
        } catch {
          continue;
        }
        if (++written >= CLEAR_EVERY) {
          try {
            target.clearMeasures?.();
            target.clearMarks?.();
          } catch {
            // Ignore Performance buffer clear errors.
          }
          written = 0;
        }
      }
    },
  };
}
