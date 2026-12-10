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

  it('validates the callback, guards NaN/Infinity options, and skips glitched clock rounds', async () => {
    await expect(measureBudget(null as unknown as () => unknown)).rejects.toThrow(TypeError);

    // NaN rounds/warmups/pauseMs fall back safely instead of executing 0 rounds or hanging.
    let calls = 0;
    const r = fakeRunner([7, 7, 7, 7, 7], [CPU_REF_BASELINE_MS]);
    const nanOpts = await measureBudget(
      () => {
        calls++;
        r.fn();
      },
      {
        rounds: Number.NaN,
        warmups: Number.POSITIVE_INFINITY,
        pauseMs: Number.NaN,
        now: r.now,
        cpuRef: r.cpuRef,
        pause: r.pause,
      },
    );
    expect(calls).toBe(4); // 1 default warmup + 3 default rounds
    expect(nanOpts.ms).toBe(7);
    expect(nanOpts.normalisedMs).toBe(7);

    // A backward clock jump in round 1 is skipped rather than reported as 0 ms; round 2's
    // valid 15 ms wins, and the NaN cpuRef delta defaults the runner factor to 1.
    const ticks = [100, 50, 55, 200, 215, Number.NaN];
    let idx = 0;
    const m = await measureBudget(() => {}, {
      rounds: 2,
      warmups: 0,
      now: () => ticks[idx++] ?? 0,
      cpuRef: () => {},
      pause: async () => {},
    });
    expect(m.ms).toBe(15);
    expect(m.normalisedMs).toBe(15);
    expect(m.runnerFactor).toBe(1);
  });

  it('guards null options, non-finite rounds/warmups/pauseMs, and non-monotonic or NaN clocks (#1981)', async () => {
    // NaN rounds must fall back to default positive rounds instead of returning Infinity.
    const r1 = fakeRunner([10], [CPU_REF_BASELINE_MS]);
    const mNanRounds = await measureBudget(r1.fn, { rounds: Number.NaN, warmups: 0, ...r1 });
    expect(Number.isFinite(mNanRounds.ms)).toBe(true);
    expect(mNanRounds.ms).toBe(10);

    // Null options must not throw TypeError.
    let called = 0;
    const mNull = await measureBudget(
      () => {
        called++;
      },
      null as unknown as Parameters<typeof measureBudget>[1],
    );
    expect(called).toBeGreaterThan(0);
    expect(Number.isFinite(mNull.normalisedMs)).toBe(true);

    // Non-monotonic backward clock jump must clamp ms >= 0 and runnerFactor >= 1.
    const ticks = [100, 90, 80];
    let ti = 0;
    const mBack = await measureBudget(() => {}, {
      rounds: 1,
      warmups: 0,
      now: () => ticks[ti++ % ticks.length] as number,
      cpuRef: () => {},
      pause: async () => {},
    });
    expect(mBack.ms).toBe(0);
    expect(mBack.normalisedMs).toBe(0);
    expect(mBack.runnerFactor).toBe(1);

    // Infinite warmups / pauseMs fall back to safe finite defaults without hanging.
    // Force pause to confirm the fallback pauseMs is 10 ms even on an idle runner.
    const pauses: number[] = [];
    const rInf = fakeRunner([12], [CPU_REF_BASELINE_MS]);
    const mInf = await measureBudget(rInf.fn, {
      rounds: 2,
      warmups: Number.POSITIVE_INFINITY,
      pauseMs: Number.POSITIVE_INFINITY,
      forcePause: true,
      now: rInf.now,
      cpuRef: rInf.cpuRef,
      pause: async (ms) => {
        pauses.push(ms);
      },
    });
    expect(mInf.ms).toBe(12);
    expect(pauses).toEqual([10]);

    // Non-finite clock reading must not return Infinity or NaN.
    const mNanClock = await measureBudget(() => {}, {
      rounds: 1,
      warmups: 0,
      now: () => Number.NaN,
      cpuRef: () => {},
      pause: async () => {},
    });
    expect(Number.isFinite(mNanClock.ms)).toBe(true);
    expect(Number.isFinite(mNanClock.normalisedMs)).toBe(true);
    expect(mNanClock.runnerFactor).toBe(1);

    // Array options and prototype-inherited option keys must be ignored safely.
    const protoOpts = Object.assign(
      Object.create({
        rounds: 999,
        warmups: 999,
        pauseMs: 999_999,
        forcePause: true,
      }),
      { now: r1.now, cpuRef: r1.cpuRef, pause: r1.pause },
    ) as Parameters<typeof measureBudget>[1];
    let protoCalls = 0;
    const mProto = await measureBudget(() => {
      protoCalls++;
    }, protoOpts);
    expect(protoCalls).toBe(4); // 1 default warmup + 3 default rounds
    expect(Number.isFinite(mProto.normalisedMs)).toBe(true);
  });

  it('skips inter-round sleep on an idle runner and pauses only on contention, CI, or forcePause', async () => {
    const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } })
      .process?.env;
    const prevCi = procEnv?.CI;
    if (procEnv) delete procEnv.CI;
    try {
      // Uncontended runner (runnerFactor = 1.0): skips sleep and avoids discarded warmup cpuRef().
      let refCalls = 0;
      const idlePauses: number[] = [];
      const idle = fakeRunner([5, 4, 4, 4], [CPU_REF_BASELINE_MS]);
      await measureBudget(idle.fn, {
        rounds: 3,
        warmups: 1,
        pauseMs: 50,
        now: idle.now,
        cpuRef: () => {
          refCalls++;
          idle.cpuRef();
        },
        pause: async (ms) => {
          idlePauses.push(ms);
        },
      });
      expect(idlePauses).toEqual([]);
      expect(refCalls).toBe(3); // 0 during warmup + 1 per timed round

      // Contended round 0 (runnerFactor = 2.0 > 1.25) pauses before round 1, then skips before round 2 once idle.
      const busyPauses: number[] = [];
      const busy = fakeRunner(
        [20, 10, 10],
        [CPU_REF_BASELINE_MS * 2, CPU_REF_BASELINE_MS, CPU_REF_BASELINE_MS],
      );
      await measureBudget(busy.fn, {
        rounds: 3,
        warmups: 0,
        pauseMs: 25,
        now: busy.now,
        cpuRef: busy.cpuRef,
        pause: async (ms) => {
          busyPauses.push(ms);
        },
      });
      expect(busyPauses).toEqual([25]);

      // CI=true pauses between every round regardless of runnerFactor.
      if (procEnv) {
        procEnv.CI = 'true';
        const ciPauses: number[] = [];
        const ciRunner = fakeRunner([5, 5, 5], [CPU_REF_BASELINE_MS]);
        await measureBudget(ciRunner.fn, {
          rounds: 3,
          warmups: 0,
          pauseMs: 15,
          now: ciRunner.now,
          cpuRef: ciRunner.cpuRef,
          pause: async (ms) => {
            ciPauses.push(ms);
          },
        });
        expect(ciPauses).toEqual([15, 15]);
      }
    } finally {
      if (procEnv) {
        if (prevCi === undefined) delete procEnv.CI;
        else procEnv.CI = prevCi;
      }
    }
  });
});
