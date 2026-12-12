// Ring time (docs/design/61-ring-time.md, #5069). The free clock's own tests are in
// clock.test.ts and are untouched: `free` mode must behave exactly as before.
import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { Clock } from '../core/types.ts';
import { createWorld } from '../core/world.ts';
import {
  advanceClock,
  clockMode,
  enterFreeTime,
  enterRealTime,
  isPreviewing,
  isSameRingForClock,
  RING_EPOCH_MS,
  realTimeMsOfRingTime,
  returnToNow,
  ringNowS,
  ringOffsetS,
  ringTimeS,
  setTime,
  setTimeScale,
  syncRingClock,
} from './clock.ts';
import { system } from './system.ts';

const DAY_S = 108_000;
function ring(seed: bigint, dayS = DAY_S): Pick<RingSpec, 'seed' | 'light'> {
  return { seed, light: { kind: 'orbital', orbit: { tiltRad: 0.3, dayLengthS: dayS, phase: 0 } } };
}
const A = ring(0x1234_5678_9abc_def0n);
const B = ring(0x1234_5678_9abc_def1n);
const T0 = Date.UTC(2026, 11, 11, 20, 0, 0);
const TICK = 1 / 60;

function freeClock(): Clock {
  return { timeS: 0, scale: 1 };
}

describe('ringTimeS', () => {
  it('counts real seconds from 2026-01-01T00:00Z plus a fixed offset for the ring', () => {
    expect(RING_EPOCH_MS).toBe(1_767_225_600_000);
    const offset = ringOffsetS(A);
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(DAY_S);
    expect(ringTimeS(A, RING_EPOCH_MS)).toBe(offset);
    expect(ringTimeS(A, T0) - ringTimeS(A, T0 - 60_000)).toBeCloseTo(60, 6);
    // Pure: the same answer every time, on every machine.
    expect(ringTimeS(A, T0)).toBe(ringTimeS({ ...A }, T0));
  });

  it('gives neighbouring seeds different noons, spread over the whole day', () => {
    expect(ringOffsetS(A)).not.toBe(ringOffsetS(B));
    let min = 1;
    let max = 0;
    for (let i = 0n; i < 256n; i++) {
      const f = ringOffsetS(ring(i)) / DAY_S;
      min = Math.min(min, f);
      max = Math.max(max, f);
    }
    expect(min).toBeLessThan(0.05);
    expect(max).toBeGreaterThan(0.95);
  });

  it('survives a spec with no seed, no light or no day, and a non-finite now', () => {
    expect(ringOffsetS(null)).toBe(0);
    expect(ringOffsetS({} as never)).toBe(0);
    expect(Number.isFinite(ringOffsetS({ seed: 5n } as never))).toBe(true);
    expect(Number.isFinite(ringOffsetS(ring(5n, 0)))).toBe(true);
    expect(ringTimeS(A, Number.NaN)).toBe(ringOffsetS(A));
  });

  it('realTimeMsOfRingTime is its inverse', () => {
    expect(realTimeMsOfRingTime(A, ringTimeS(A, T0))).toBeCloseTo(T0, 3);
  });
});

describe('clock in real mode', () => {
  it('a plain clock is free, and ringNowS is then simply timeS', () => {
    const c = freeClock();
    setTime(c, 42);
    expect(clockMode(c)).toBe('free');
    expect(ringNowS(c)).toBe(42);
    expect(isPreviewing(c)).toBe(false);
    returnToNow(c);
    expect(syncRingClock(c, T0)).toBe(false);
    expect(c).toEqual({ timeS: 42, scale: 1 });
  });

  it('two clocks created at different moments agree on ring time', () => {
    const early = freeClock();
    const late = freeClock();
    enterRealTime(early, A, T0);
    // One minute of ticks on the first; the second starts a minute later.
    for (let i = 0; i < 3600; i++) advanceClock(early, TICK);
    enterRealTime(late, A, T0 + 60_000);
    // Float64 at 3e7 s resolves 4 ns per add: a minute of ticks stays within a microsecond or so.
    expect(ringNowS(early)).toBeCloseTo(ringNowS(late), 4);
    expect(early.timeS).toBeCloseTo(late.timeS, 4);
    expect(clockMode(early)).toBe('real');
  });

  it('starts at now, with timeS exactly ring time and no preview', () => {
    const c: Clock = { timeS: 999, scale: 250 };
    enterRealTime(c, A, T0);
    expect(c.timeS).toBe(ringTimeS(A, T0));
    expect(c.timeS).toBe(ringNowS(c));
    expect(c.scale).toBe(1);
    expect(isPreviewing(c)).toBe(false);
    advanceClock(c, TICK);
    expect(c.timeS).toBe(ringNowS(c));
    expect(isPreviewing(c)).toBe(false);
  });

  it('pausing does not stop ring time: only the view stands still', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    const start = ringNowS(c);
    setTimeScale(c, 0);
    expect(isPreviewing(c)).toBe(true);
    for (let i = 0; i < 600; i++) advanceClock(c, TICK);
    expect(ringNowS(c) - start).toBeCloseTo(10, 4);
    expect(c.timeS).toBeCloseTo(start, 4);
  });

  it('speed runs the view ahead while ring time keeps the real rate', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    const start = ringNowS(c);
    setTimeScale(c, 1000);
    for (let i = 0; i < 60; i++) advanceClock(c, TICK);
    expect(ringNowS(c) - start).toBeCloseTo(1, 4);
    expect(c.timeS - start).toBeCloseTo(1000, 4);
    expect(isPreviewing(c)).toBe(true);
  });

  it('setTime is a jump of the view, and returnToNow restores timeS === ringNowS', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    const start = ringNowS(c);
    setTime(c, start + 5000);
    expect(c.timeS).toBe(start + 5000);
    expect(ringNowS(c)).toBe(start);
    expect(isPreviewing(c)).toBe(true);
    setTimeScale(c, 0);
    advanceClock(c, 1);
    returnToNow(c);
    expect(c.timeS).toBe(ringNowS(c));
    expect(c.scale).toBe(1);
    expect(isPreviewing(c)).toBe(false);
    expect(ringNowS(c) - start).toBeCloseTo(1, 9);
    setTime(c, Number.NaN);
    expect(isPreviewing(c)).toBe(false);
  });

  it('syncRingClock corrects drift past the tolerance and keeps the preview offset', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    setTime(c, ringNowS(c) + 300);
    // A tick's worth of jitter is left alone.
    expect(syncRingClock(c, T0 + 100)).toBe(false);
    // The tab was hidden for ten minutes: no ticks ran.
    expect(syncRingClock(c, T0 + 600_000)).toBe(true);
    expect(ringNowS(c)).toBe(ringTimeS(A, T0 + 600_000));
    expect(c.timeS - ringNowS(c)).toBeCloseTo(300, 6);
    expect(syncRingClock(c, Number.NaN)).toBe(false);
  });

  it('replay with the recorded nowMs is deterministic', () => {
    const run = (): number[] => {
      const c = freeClock();
      const out: number[] = [];
      enterRealTime(c, A, T0);
      for (let i = 0; i < 500; i++) {
        if (i === 100) setTimeScale(c, 37);
        if (i === 200) setTime(c, ringNowS(c) - 9000);
        if (i === 300) syncRingClock(c, T0 + 30_000);
        if (i === 400) returnToNow(c);
        advanceClock(c, TICK);
        out.push(c.timeS, ringNowS(c));
      }
      return out;
    };
    expect(run()).toEqual(run());
  });

  it('enterFreeTime keeps the time on show and removes every ring-time field', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    const shown = ringNowS(c) + 77;
    setTime(c, shown);
    enterFreeTime(c);
    expect(c).toEqual({ timeS: shown, scale: 1 });
    advanceClock(c, 1);
    expect(c.timeS).toBe(shown + 1);
  });

  it('setTime with a time of day from the first day previews its next occurrence', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    const now = ringNowS(c);
    // What the page sends for `?t=`: seconds into the ring's first day.
    const firstDay = 0.38 * DAY_S;
    setTime(c, firstDay);
    expect(c.timeS).toBeGreaterThanOrEqual(now);
    expect(c.timeS).toBeLessThan(now + DAY_S);
    const days = (c.timeS - firstDay) / DAY_S;
    expect(days).toBeCloseTo(Math.round(days), 6);
    expect(isPreviewing(c)).toBe(true);
    // A time near now is taken as it is, behind or ahead.
    setTime(c, now - 600);
    expect(c.timeS).toBe(now - 600);
    setTime(c, now + 5 * DAY_S);
    expect(c.timeS).toBe(now + 5 * DAY_S);
    // A ring with no day length cannot fold: the jump is literal.
    const d = freeClock();
    enterRealTime(d, { seed: 9n } as never, T0);
    setTime(d, 100);
    expect(d.timeS).toBe(100);
  });

  it('the clock system ticks a real clock, and nullish clocks do not throw', () => {
    const w = createWorld();
    enterRealTime(w.clock, A, T0);
    const start = ringNowS(w.clock);
    system.tick(w, 0.5);
    expect(ringNowS(w.clock) - start).toBeCloseTo(0.5, 9);
    expect(() => enterRealTime(null as never, A, T0)).not.toThrow();
    expect(() => enterFreeTime(null as never)).not.toThrow();
    expect(() => returnToNow(null as never)).not.toThrow();
    expect(syncRingClock(null as never, T0)).toBe(false);
    expect(ringNowS(null as never)).toBe(0);
    expect(isPreviewing(null as never)).toBe(false);
  });

  it('isSameRingForClock distinguishes identical/cloned rings from same-seed geometry or day-length changes', () => {
    const base = {
      seed: 0xabcdefn,
      ringClass: 'small' as const,
      circumferenceM: 256_000,
      widthM: 8_192,
      spinMps: 1_900,
      light: A.light,
    };
    expect(isSameRingForClock(null, base)).toBe(false);
    expect(isSameRingForClock(base, null)).toBe(false);
    expect(isSameRingForClock(base, base)).toBe(true);
    expect(isSameRingForClock(base, { ...base })).toBe(true);
    expect(isSameRingForClock(base, { ...base, seed: 0x1234n })).toBe(false);
    expect(
      isSameRingForClock(base, { ...base, ringClass: 'great', circumferenceM: 4_096_000 }),
    ).toBe(false);
    expect(isSameRingForClock(base, { ...base, widthM: 16_384 })).toBe(false);
    expect(isSameRingForClock(base, { ...base, spinMps: 19_000 })).toBe(false);
    expect(
      isSameRingForClock(base, {
        ...base,
        light: { kind: 'orbital', orbit: { tiltRad: 0.3, dayLengthS: 432_000, phase: 0 } },
      }),
    ).toBe(false);
  });

  it('non-finite dt and overflow leave a real clock finite', () => {
    const c = freeClock();
    enterRealTime(c, A, T0);
    const start = c.timeS;
    advanceClock(c, Number.NaN);
    advanceClock(c, -1);
    expect(c.timeS).toBe(start);
    setTimeScale(c, 1e9);
    advanceClock(c, 1e305);
    expect(Number.isFinite(c.timeS)).toBe(true);
    expect(Number.isFinite(ringNowS(c))).toBe(true);
  });
});
