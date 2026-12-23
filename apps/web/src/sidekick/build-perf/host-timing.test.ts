import { expect, it } from 'vitest';
import { correlate, stealTicks } from './host-timing.ts';

it('reads aggregate steal, not softirq, guest or a per-core value', () => {
  expect(stealTicks('cpu  1 2 3 4 5 6 7 88 9 10\ncpu0 1 2 3 4 5 6 7 44')).toBe(88);
  for (const stat of ['cpu0 1 2 3 4 5 6 7 44', 'cpu 1 2 3', 'cpu 1 2 3 4 5 6 7 -']) {
    expect(() => stealTicks(stat)).toThrow();
  }
});

it('aligns every frame to epoch time and reports only strict overlaps with slow wakes', () => {
  const frames = { startMs: 10, intervals: [23, 33, 33, 33] };
  const wakes = [
    { epochMs: 1010, steal: 0 },
    { epochMs: 1033, steal: 1 },
    { epochMs: 1061, steal: 3 },
    { epochMs: 1066, steal: 5 },
    { epochMs: 1099, steal: 5 },
    { epochMs: 1122, steal: 6 },
    { epochMs: 1132, steal: 7 },
    { epochMs: 1160, steal: 8 },
  ];
  expect(correlate(1000, frames, wakes)).toEqual([
    { frame: 1, gapMs: 33, overlaps: [{ wake: 2, elapsedMs: 28, stealDelta: 2 }] },
    { frame: 2, gapMs: 33, overlaps: [{ wake: 4, elapsedMs: 33, stealDelta: 0 }] },
    { frame: 3, gapMs: 33, overlaps: [] },
  ]);
  expect(frames.intervals).toEqual([23, 33, 33, 33]);
});
