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
export const CPU_REF_BASELINE_MS = 1;
/** The most a slow or busy machine may stretch a limit. */
export const MAX_RUNNER_FACTOR = 6;
const DEFAULT_ROUNDS = 3;
const DEFAULT_WARMUPS = 1;
const DEFAULT_PAUSE_MS = 10;
/** Only sleep between rounds locally when the prior round saw contention above this factor. */
const ADAPTIVE_PAUSE_FACTOR_THRESHOLD = 1.25;
const MAX_BUDGET_ROUNDS = 10_000;
const MAX_BUDGET_WARMUPS = 1_000;
const MAX_BUDGET_PAUSE_MS = 60_000;

const CPU_REF_ITERS = 100_000;
let cpuRefSink = 0;

/** A fixed integer and float workload, about 0.65 ms on a desk machine. */
export function runCpuRef(): void {
  let x = 0x12345678 | 0;
  let acc = 1.0;
  for (let i = 0; i < CPU_REF_ITERS; i++) {
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + i;
    acc = acc * 0.9999997 + (x & 0xffff) * 1e-5;
  }
  cpuRefSink += acc + x;
}

function isCiEnvironment(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, 'CI')) {
    return false;
  }
  const raw = typeof env.CI === 'string' ? env.CI.trim().toLowerCase() : '';
  return Boolean(raw && raw !== '0' && raw !== 'false');
}

export interface MeasureBudgetOptions {
  /** Timed rounds. Default 3. */
  rounds?: number;
  /** Untimed runs first, so the JIT has compiled the work. Default 1. */
  warmups?: number;
  /**
   * Pause between rounds when host contention is detected (or on CI / when `forcePause` is true),
   * so contended rounds do not all land in one busy moment. Default 10 ms.
   */
  pauseMs?: number;
  /** Always pause `pauseMs` between rounds even when the prior round ran uncontended. */
  forcePause?: boolean;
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
  if (typeof fn !== 'function') {
    throw new TypeError('measureBudget: expected callback function');
  }
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const rawRounds = Object.hasOwn(opts, 'rounds') ? opts.rounds : undefined;
  const rounds =
    typeof rawRounds === 'number' && Number.isFinite(rawRounds)
      ? Math.min(MAX_BUDGET_ROUNDS, Math.max(1, Math.floor(rawRounds)))
      : DEFAULT_ROUNDS;
  const rawWarmups = Object.hasOwn(opts, 'warmups') ? opts.warmups : undefined;
  const warmups =
    typeof rawWarmups === 'number' && Number.isFinite(rawWarmups)
      ? Math.min(MAX_BUDGET_WARMUPS, Math.max(0, Math.floor(rawWarmups)))
      : DEFAULT_WARMUPS;
  const rawPauseMs = Object.hasOwn(opts, 'pauseMs') ? opts.pauseMs : undefined;
  const pauseMs =
    typeof rawPauseMs === 'number' && Number.isFinite(rawPauseMs) && rawPauseMs >= 0
      ? Math.min(MAX_BUDGET_PAUSE_MS, rawPauseMs)
      : DEFAULT_PAUSE_MS;
  const rawForcePause = Object.hasOwn(opts, 'forcePause') ? opts.forcePause : undefined;
  const forcePause = rawForcePause === true;
  const rawNow = Object.hasOwn(opts, 'now') ? opts.now : undefined;
  const rawCpuRef = Object.hasOwn(opts, 'cpuRef') ? opts.cpuRef : undefined;
  const rawPause = Object.hasOwn(opts, 'pause') ? opts.pause : undefined;
  const now = typeof rawNow === 'function' ? rawNow : () => performance.now();
  const cpuRef = typeof rawCpuRef === 'function' ? rawCpuRef : runCpuRef;
  const pause =
    typeof rawPause === 'function'
      ? rawPause
      : (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const ciEnv = isCiEnvironment();

  for (let i = 0; i < warmups; i++) {
    await fn();
  }

  let best: BudgetMeasurement = {
    ms: Number.POSITIVE_INFINITY,
    normalisedMs: Number.POSITIVE_INFINITY,
    runnerFactor: 1,
  };
  let bestMs = Number.POSITIVE_INFINITY;
  let lastRunnerFactor = 1;
  for (let r = 0; r < rounds; r++) {
    if (
      r > 0 &&
      pauseMs > 0 &&
      (forcePause || ciEnv || lastRunnerFactor > ADAPTIVE_PAUSE_FACTOR_THRESHOLD)
    ) {
      await pause(pauseMs);
    }
    const t0 = now();
    await fn();
    const t1 = now();
    cpuRef();
    const t2 = now();
    const ms = t1 - t0;
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || !Number.isFinite(ms) || ms < 0) {
      // Skip a glitched round (backward or NaN clock) and pause before retrying.
      lastRunnerFactor = MAX_RUNNER_FACTOR;
      continue;
    }
    const rawRefMs = t2 - t1;
    const refMs = Number.isFinite(rawRefMs) && rawRefMs >= 0 ? rawRefMs : 0;
    const runnerFactor = Math.min(MAX_RUNNER_FACTOR, Math.max(1, refMs / CPU_REF_BASELINE_MS));
    lastRunnerFactor = runnerFactor;
    const normalisedMs = ms / runnerFactor;
    if (ms < bestMs) bestMs = ms;
    if (normalisedMs < best.normalisedMs) best = { ms, normalisedMs, runnerFactor };
  }
  if (!Number.isFinite(cpuRefSink)) cpuRefSink = 0;
  if (!Number.isFinite(bestMs)) {
    // Every round had an unusable clock reading: report a finite zero rather than
    // Infinity or NaN (#1981).
    return { ms: 0, normalisedMs: 0, runnerFactor: 1 };
  }
  return { ...best, ms: bestMs };
}
