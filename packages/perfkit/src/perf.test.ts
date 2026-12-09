import { describe, expect, it } from 'vitest';
import { CPU_REF_BASELINE_MS, MAX_RUNNER_FACTOR, measureBudget } from './perf.ts';

/** A fake clock: every timed section advances it by the next queued duration. */
function fakeRunner(fnMs: number[], refMs: number[]) {
  let now = 0;
  let fi = 0;
  let ri = 0;
  return {
    now: () => now,
    fn: () => {
      now += fnMs[fi++ % fnMs.length] as number;
    },
    cpuRef: () => {
      now += refMs[ri++ % refMs.length] as number;
    },
    pause: async () => {},
  };
}

describe('measureBudget', () => {
  it('reports the fastest round on an idle machine with no scaling', async () => {
    const r = fakeRunner([12, 9, 10], [CPU_REF_BASELINE_MS]);
    const m = await measureBudget(r.fn, { rounds: 3, warmups: 0, ...r });
    expect(m.ms).toBe(9);
    expect(m.runnerFactor).toBe(1);
    expect(m.normalisedMs).toBe(9);
  });

  it('divides each round by the slowdown of the reference loop run beside it', async () => {
    // Every round is 5x slow, and so is the reference loop beside it.
    const r = fakeRunner([50, 55, 60], [CPU_REF_BASELINE_MS * 5]);
    const m = await measureBudget(r.fn, { rounds: 3, warmups: 0, ...r });
    expect(m.normalisedMs).toBeCloseTo(10, 6);
    expect(m.runnerFactor).toBeCloseTo(5, 6);
  });

  it('pairs each round with its own reference, so one quiet reference cannot hide a busy run', async () => {
    // Round 1: run and reference both 4x slow. Round 2: run 4x slow, reference quiet.
    const r = fakeRunner([40, 40], [CPU_REF_BASELINE_MS * 4, CPU_REF_BASELINE_MS]);
    const m = await measureBudget(r.fn, { rounds: 2, warmups: 0, ...r });
    expect(m.normalisedMs).toBeCloseTo(10, 6);
  });

  it('never scales a fast machine down and caps the allowance on a very slow one', async () => {
    const fast = fakeRunner([10], [CPU_REF_BASELINE_MS / 4]);
    expect((await measureBudget(fast.fn, { rounds: 1, warmups: 0, ...fast })).normalisedMs).toBe(
      10,
    );
    const slow = fakeRunner([1000], [CPU_REF_BASELINE_MS * 100]);
    const m = await measureBudget(slow.fn, { rounds: 1, warmups: 0, ...slow });
    expect(m.runnerFactor).toBe(MAX_RUNNER_FACTOR);
    expect(m.normalisedMs).toBeCloseTo(1000 / MAX_RUNNER_FACTOR, 6);
  });

  it('leaves warm-up runs out of the result and awaits async work', async () => {
    const r = fakeRunner([500, 8, 9], [CPU_REF_BASELINE_MS]);
    const m = await measureBudget(async () => r.fn(), { rounds: 2, warmups: 1, ...r });
    expect(m.ms).toBe(8);
  });

  it('a real regression still fails: 30x slower code on an idle machine is not excused', async () => {
    const r = fakeRunner([300], [CPU_REF_BASELINE_MS]);
    const m = await measureBudget(r.fn, { rounds: 4, warmups: 0, ...r });
    expect(m.normalisedMs).toBe(300);
  });

  it('works with the real clock and reference loop', async () => {
    let sink = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 1000; i++) sink += i;
      },
      { rounds: 2, pauseMs: 0 },
    );
    expect(sink).toBeGreaterThan(0);
    expect(m.ms).toBeGreaterThanOrEqual(0);
    expect(m.runnerFactor).toBeGreaterThanOrEqual(1);
    expect(m.runnerFactor).toBeLessThanOrEqual(MAX_RUNNER_FACTOR);
  });
});
