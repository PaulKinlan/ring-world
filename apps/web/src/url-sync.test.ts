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

  it('recovers from backward/NaN/throwing clocks and isolates write/timer throws (#2089)', () => {
    let nowVal = 10_000;
    const timers: { fn: () => void; ms: number; id: number }[] = [];
    let nextId = 1;
    const flakeyClock: Clock = {
      now: () => nowVal,
      setTimeout(fn, ms) {
        const id = nextId++;
        timers.push({ fn, ms, id });
        return id;
      },
      clearTimeout() {
        throw new Error('clearTimeout boom');
      },
    };
    const written: number[] = [];
    const t = throttle<number>(
      (v) => {
        written.push(v);
        if (v === 2) throw new Error('SecurityError replaceState');
      },
      5000,
      flakeyClock,
    );

    t.push(1);
    expect(written).toEqual([1]);

    // Backward clock jump (10_000 -> 1_000) must fire immediately instead of stalling 14_000 ms
    nowVal = 1_000;
    t.push(2);
    expect(written).toEqual([1, 2]);

    // NaN clock reading must not schedule setTimeout(fn, NaN)
    nowVal = Number.NaN;
    t.push(3);
    for (const entry of timers) {
      expect(Number.isFinite(entry.ms) && entry.ms >= 0 && entry.ms <= 5000).toBe(true);
    }

    // Throwing clearTimeout in flush()/stop() must not throw
    expect(() => t.flush()).not.toThrow();
    expect(() => t.stop()).not.toThrow();
  });

  it('ignores push()/flush() after stop() and guards non-function write or partial clock objects', () => {
    const clock = fakeClock();
    const written: number[] = [];
    const t = throttle<number>((v) => written.push(v), 1000, clock);
    t.push(1);
    t.stop();
    t.push(2);
    t.flush();
    clock.advance(5000);
    expect(written).toEqual([1]);

    const noop = throttle<number>(null as unknown as (v: number) => void, 100, {} as Clock);
    expect(() => {
      noop.push(1);
      noop.flush();
      noop.stop();
    }).not.toThrow();
  });
});
