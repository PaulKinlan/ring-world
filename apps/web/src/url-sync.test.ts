import { describe, expect, it } from 'vitest';
import { type Clock, throttle } from './url-sync.ts';

function fakeClock(): Clock & { advance(ms: number): void } {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout(id) {
      timers = timers.filter((t) => t.id !== id);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        now = due.at;
        due.fn();
      }
      now = end;
    },
  };
}

describe('throttle (address bar sync)', () => {
  it('writes the first value at once, then at most once per interval, ending on the latest', () => {
    const clock = fakeClock();
    const written: [number, number][] = [];
    const t = throttle<number>((v) => written.push([clock.now(), v]), 5000, clock);
    t.push(1);
    for (let i = 2; i <= 20; i++) {
      clock.advance(500);
      t.push(i);
    }
    clock.advance(10_000);
    expect(written).toEqual([
      [0, 1],
      [5000, 10],
      [10000, 20],
    ]);
  });

  it('flush writes what is pending now; stop drops it', () => {
    const clock = fakeClock();
    const written: number[] = [];
    const t = throttle<number>((v) => written.push(v), 5000, clock);
    t.push(1);
    t.push(2);
    t.flush();
    expect(written).toEqual([1, 2]);
    t.push(3);
    t.stop();
    clock.advance(20_000);
    expect(written).toEqual([1, 2]);
  });

  it('treats NaN and negative minIntervalMs as 0 (leading-edge immediate write)', () => {
    for (const bad of [Number.NaN, -100, Number.NEGATIVE_INFINITY]) {
      const clock = fakeClock();
      const written: number[] = [];
      const t = throttle<number>((v) => written.push(v), bad, clock);
      t.push(1);
      t.push(2);
      expect(written).toEqual([1, 2]);
      t.stop();
    }
  });
});
