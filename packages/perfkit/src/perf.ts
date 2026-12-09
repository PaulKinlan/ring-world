// Wall-clock budget checks that survive a busy CI runner (issue #1035).
//
// A single timed run on a shared 2-core runner can be many times slower than the code
// really is, so a fixed "10x the budget" limit fails at random. Every round here times the
// work and then, straight after it, a fixed reference loop. The reference loop tells how
// slow the machine was during that round, and the round's time is divided by it. The
// result is the best round. A real regression is slow in every round and on an idle
// machine, so it still fails.
//
// Pure: no Node or browser APIs beyond `performance`, so browser tests can import it from
// `@arcward/perfkit`; `@arcward/testkit` itself imports Node modules.

/** Time of the reference loop on an idle desk machine or faster, in milliseconds. */
export const CPU_REF_BASELINE_MS = 4;
/** The most a slow or busy machine may stretch a limit. */
export const MAX_RUNNER_FACTOR = 6;

const CPU_REF_ITERS = 400_000;
let cpuRefSink = 0;

/** A fixed integer and float workload, about 2.5 ms on a desk machine. */
export function runCpuRef(): void {
  let x = 0x12345678 | 0;
  let acc = 1.0;
  for (let i = 0; i < CPU_REF_ITERS; i++) {
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + i;
    acc = acc * 0.9999997 + (x & 0xffff) * 1e-5;
  }
  cpuRefSink += acc + x;
}

export interface MeasureBudgetOptions {
  /** Timed rounds. Default 5. */
  rounds?: number;
  /** Untimed runs first, so the JIT has compiled the work. Default 1. */
  warmups?: number;
  /** Pause between rounds, so the rounds do not all land in one busy moment. Default 50. */
  pauseMs?: number;
  /** Test seams. */
  now?: () => number;
  cpuRef?: () => void;
  pause?: (ms: number) => Promise<void>;
}

export interface BudgetMeasurement {
  /** Fastest raw round, in milliseconds. */
  ms: number;
  /** Fastest round after dividing by that round's machine slowdown. Compare this to the limit. */
  normalisedMs: number;
  /** The machine slowdown of the round that gave `normalisedMs`, from 1 to MAX_RUNNER_FACTOR. */
  runnerFactor: number;
}

/**
 * Times `fn` over several rounds and returns the best one, corrected for how busy the
 * machine was during that round. Assert with
 * `expect(m.normalisedMs).toBeLessThan(budgetMs * 10)` (AGENTS.md rule 9).
 */
export async function measureBudget(
  fn: () => unknown,
  options: MeasureBudgetOptions = {},
): Promise<BudgetMeasurement> {
  const opts = options && typeof options === 'object' ? options : {};
  const rounds =
    typeof opts.rounds === 'number' && Number.isFinite(opts.rounds)
      ? Math.max(1, Math.floor(opts.rounds))
      : 5;
  const warmups =
    typeof opts.warmups === 'number' && Number.isFinite(opts.warmups)
      ? Math.max(0, Math.floor(opts.warmups))
      : 1;
  const pauseMs =
    typeof opts.pauseMs === 'number' && Number.isFinite(opts.pauseMs)
      ? Math.max(0, opts.pauseMs)
      : 50;
  const now = typeof opts.now === 'function' ? opts.now : () => performance.now();
  const cpuRef = typeof opts.cpuRef === 'function' ? opts.cpuRef : runCpuRef;
  const pause =
    typeof opts.pause === 'function'
      ? opts.pause
      : (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  for (let i = 0; i < warmups; i++) {
    await fn();
    cpuRef();
  }

  let best: BudgetMeasurement = {
    ms: Number.POSITIVE_INFINITY,
    normalisedMs: Number.POSITIVE_INFINITY,
    runnerFactor: 1,
  };
  let bestMs = Number.POSITIVE_INFINITY;
  for (let r = 0; r < rounds; r++) {
    if (r > 0 && pauseMs > 0) await pause(pauseMs);
    const t0 = now();
    await fn();
    const t1 = now();
    cpuRef();
    const t2 = now();
    const rawMs = t1 - t0;
    const ms = Number.isFinite(rawMs) && rawMs >= 0 ? rawMs : 0;
    const rawRefMs = t2 - t1;
    const refMs = Number.isFinite(rawRefMs) && rawRefMs >= 0 ? rawRefMs : 0;
    const runnerFactor = Math.min(MAX_RUNNER_FACTOR, Math.max(1, refMs / CPU_REF_BASELINE_MS));
    const normalisedMs = ms / runnerFactor;
    if (ms < bestMs) bestMs = ms;
    if (normalisedMs < best.normalisedMs) best = { ms, normalisedMs, runnerFactor };
  }
  if (!Number.isFinite(cpuRefSink)) cpuRefSink = 0;
  return { ...best, ms: bestMs };
}
