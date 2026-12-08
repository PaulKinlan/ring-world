import { describe, expect, it } from 'vitest';
import { MAX_CATCH_UP, TickLoop } from './loop.ts';

describe('TickLoop', () => {
  it('runs one tick per 1/60 s of real time', () => {
    const loop = new TickLoop(60);
    let ticks = loop.advance(0).ticks;
    for (let i = 1; i <= 600; i++) ticks += loop.advance((i * 1000) / 60).ticks;
    expect(ticks).toBe(600);
    expect(loop.droppedMs).toBe(0);
  });

  it('carries part ticks over', () => {
    const loop = new TickLoop(60);
    loop.advance(0);
    expect(loop.advance(10).ticks).toBe(0);
    expect(loop.advance(20).ticks).toBe(1);
    expect(loop.alpha).toBeCloseTo((20 - 1000 / 60) / (1000 / 60), 9);
  });

  it('catches up at most 5 ticks after a stall, then drops the rest and counts it', () => {
    const loop = new TickLoop(60);
    loop.advance(0);
    const step = loop.advance(1000); // a one-second stall: 60 ticks due
    expect(step.ticks).toBe(MAX_CATCH_UP);
    expect(step.droppedMs).toBeCloseTo(55 * (1000 / 60), 6);
    expect(loop.drops).toBe(1);
    // Afterwards it is back on the beat, with no debt.
    expect(loop.advance(1000 + 1000 / 60).ticks).toBe(1);
  });

  it('ignores time going backwards', () => {
    const loop = new TickLoop(60);
    loop.advance(100);
    expect(loop.advance(50).ticks).toBe(0);
    expect(loop.msUntilNext()).toBeGreaterThan(0);
  });

  it('ignores non-finite timestamps and invalid tickHz without poisoning state (#662)', () => {
    const badHz = new TickLoop(Number.NaN);
    expect(badHz.tickMs).toBeCloseTo(1000 / 60, 9);

    const loop = new TickLoop(60);
    expect(loop.advance(Number.NaN)).toEqual({ ticks: 0, droppedMs: 0 });
    expect(loop.advance(Number.POSITIVE_INFINITY)).toEqual({ ticks: 0, droppedMs: 0 });
    loop.advance(100);
    expect(loop.advance(Number.NaN)).toEqual({ ticks: 0, droppedMs: 0 });
    expect(loop.advance(100 + 1000 / 60).ticks).toBe(1);
    expect(Number.isFinite(loop.alpha)).toBe(true);
    expect(Number.isFinite(loop.msUntilNext())).toBe(true);
  });
});
