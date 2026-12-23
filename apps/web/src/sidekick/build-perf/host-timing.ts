export interface FrameSeries {
  startMs: number;
  intervals: number[];
}

interface Wake {
  epochMs: number;
  steal: number;
}

export function stealTicks(stat: string) {
  const fields = stat.split('\n', 1)[0]?.split(/\s+/);
  const ticks = Number(fields?.[8]);
  if (fields?.[0] !== 'cpu' || !Number.isSafeInteger(ticks) || ticks < 0 || !fields[8]) {
    throw new Error('Missing aggregate CPU steal in /proc/stat');
  }
  return ticks;
}

// Report coincidences, not attribution. Steal is machine-wide, not renderer CPU time.
export function correlate(timeOrigin: number, series: FrameSeries, wakes: Wake[]) {
  const gaps = [];
  let stamp = series.startMs;
  for (const [frame, gapMs] of series.intervals.entries()) {
    const start = timeOrigin + stamp;
    stamp += gapMs;
    if (gapMs <= 23) continue;
    const overlaps = [];
    for (let wake = 1; wake < wakes.length; wake++) {
      const before = wakes[wake - 1];
      const after = wakes[wake];
      if (!before || !after || before.epochMs >= timeOrigin + stamp) break;
      const elapsedMs = after.epochMs - before.epochMs;
      if (after.epochMs > start && elapsedMs > 23) {
        overlaps.push({ wake, elapsedMs, stealDelta: after.steal - before.steal });
      }
    }
    gaps.push({ frame, gapMs, overlaps });
  }
  return gaps;
}
