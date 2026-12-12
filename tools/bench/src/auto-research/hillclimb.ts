// Interleaved BAAB/ABBAABBA statistical gate, experiment runner, and JSONL dead-end ledger
// for Arcward's Auto-Research Hill-Climbing Loop (`docs/design/64-perf-dashboard-and-hill-climbing.md`,
// issue #5376). Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO_ROOT } from '../discover.ts';

export type InterleaveToken = 'A' | 'B';
export type InterleavePattern = 'BAAB' | 'ABBA' | 'ABBAABBA' | readonly InterleaveToken[];

export type HillClimbStatus =
  | 'keep'
  | 'revert-neutral'
  | 'revert-regression'
  | 'revert-parity'
  | 'revert-guardrail';

export interface SampleSummary {
  readonly count: number;
  readonly min: number;
  readonly q1: number;
  readonly median: number;
  readonly q3: number;
  readonly max: number;
  readonly iqr: number;
  readonly mean: number;
  readonly stddev: number;
  readonly cvPct: number;
}

export interface GuardrailCheck {
  readonly name: string;
  readonly baselineValue: number;
  readonly candidateValue: number;
  readonly maxRegressionPct?: number;
  readonly maxAbsoluteCeiling?: number;
  readonly unit?: string;
}

export interface GuardrailOutcome {
  readonly name: string;
  readonly passed: boolean;
  readonly reason: string;
}

export interface HillClimbGateInput {
  readonly hypothesisId: string;
  readonly hypothesis: string;
  readonly metric: string;
  readonly unit?: 'ms' | 'us' | 'bytes' | 'pct' | 'score';
  readonly baselineSamples: readonly number[];
  readonly candidateSamples: readonly number[];
  readonly baselineRefSamples?: readonly number[];
  readonly candidateRefSamples?: readonly number[];
  readonly parityPassed: boolean;
  readonly parityDetail?: string;
  readonly guardrails?: readonly GuardrailCheck[];
  /** Minimum median improvement percentage required to keep (`>= 0`, default `2.0`). */
  readonly minImprovementPct?: number;
  /** Minimum absolute median reduction in sample units required to keep (default `0`). */
  readonly minImprovementAbs?: number;
  /** When true (default), requires `candidate.q3 < baseline.q1` for `count >= 3`. */
  readonly requireNonOverlappingIqr?: boolean;
  /** When true (default) and reference samples are supplied, normalized ratio must also win. */
  readonly requireNormImprovement?: boolean;
}

export interface HillClimbVerdict {
  readonly hypothesisId: string;
  readonly hypothesis: string;
  readonly metric: string;
  readonly unit: 'ms' | 'us' | 'bytes' | 'pct' | 'score';
  readonly keep: boolean;
  readonly status: HillClimbStatus;
  readonly reason: string;
  readonly parityPassed: boolean;
  readonly parityDetail: string;
  readonly baseline: SampleSummary;
  readonly candidate: SampleSummary;
  readonly deltaAbs: number;
  readonly deltaPct: number;
  readonly iqrNonOverlapping: boolean;
  readonly pairedWins: number;
  readonly pairCount: number;
  readonly baselineNorm: SampleSummary | null;
  readonly candidateNorm: SampleSummary | null;
  readonly normDeltaPct: number | null;
  readonly normIqrNonOverlapping: boolean | null;
  readonly guardrails: readonly GuardrailOutcome[];
}

export interface LedgerEntry {
  readonly v: 1;
  readonly timestamp: string;
  readonly commit: string;
  readonly hypothesisId: string;
  readonly hypothesisKey: string;
  readonly hypothesis: string;
  readonly category:
    | 'wat-wasm'
    | 'algorithm'
    | 'gpu-shader'
    | 'cache-soa'
    | 'boot-bundle'
    | 'other';
  readonly metric: string;
  readonly unit: 'ms' | 'us' | 'bytes' | 'pct' | 'score';
  readonly status: HillClimbStatus;
  readonly keep: boolean;
  readonly baselineMedian: number;
  readonly candidateMedian: number;
  readonly deltaPct: number;
  readonly iqrNonOverlapping: boolean;
  readonly parityPassed: boolean;
  readonly reason: string;
  readonly notes?: string;
}

export interface LedgerSummary {
  readonly total: number;
  readonly kept: number;
  readonly reverted: number;
  readonly byStatus: Readonly<Record<HillClimbStatus, number>>;
  readonly bestWin: LedgerEntry | null;
  readonly entries: readonly LedgerEntry[];
}

export const DEFAULT_LEDGER_PATH = join(REPO_ROOT, '.logs', 'bench', 'auto-research-ledger.jsonl');

const EMPTY_SUMMARY: SampleSummary = {
  count: 0,
  min: 0,
  q1: 0,
  median: 0,
  q3: 0,
  max: 0,
  iqr: 0,
  mean: 0,
  stddev: 0,
  cvPct: 0,
};

function quantile(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0] ?? 0;
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * frac;
}

/** Computes robust median, quartiles, IQR, mean, and CV% over finite samples. */
export function summarizeSamples(samples: readonly number[]): SampleSummary {
  const finite = samples.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return EMPTY_SUMMARY;
  const sorted = [...finite].sort((a, b) => a - b);
  const count = sorted.length;
  const min = sorted[0] ?? 0;
  const max = sorted[count - 1] ?? 0;
  const q1 = quantile(sorted, 0.25);
  const median = quantile(sorted, 0.5);
  const q3 = quantile(sorted, 0.75);
  let sum = 0;
  for (let i = 0; i < count; i++) sum += sorted[i] ?? 0;
  const mean = sum / count;
  let sqSum = 0;
  for (let i = 0; i < count; i++) {
    const d = (sorted[i] ?? 0) - mean;
    sqSum += d * d;
  }
  const stddev = count > 1 ? Math.sqrt(sqSum / (count - 1)) : 0;
  const cvPct = mean > 0 ? (stddev / mean) * 100 : 0;
  return {
    count,
    min,
    q1,
    median,
    q3,
    max,
    iqr: q3 - q1,
    mean,
    stddev,
    cvPct,
  };
}

/**
 * Builds a symmetric interleaved execution schedule (`BAAB`, `ABBA`, or `ABBAABBA`) so
 * thermal ramp, DVFS frequency changes, and GC drift affect both arms symmetrically.
 */
export function buildInterleavedSchedule(
  pattern: InterleavePattern = 'BAAB',
  cycles = 1,
): InterleaveToken[] {
  const tokens: readonly InterleaveToken[] =
    typeof pattern === 'string'
      ? (pattern.split('') as InterleaveToken[])
      : Array.isArray(pattern)
        ? pattern
        : [];
  if (tokens.length === 0) {
    throw new RangeError('interleave pattern must not be empty');
  }
  for (const t of tokens) {
    if (t !== 'A' && t !== 'B') {
      throw new RangeError(`invalid interleave token "${String(t)}"`);
    }
  }
  const safeCycles = Number.isInteger(cycles) && cycles > 0 ? cycles : 1;
  const out: InterleaveToken[] = [];
  for (let c = 0; c < safeCycles; c++) {
    for (const t of tokens) out.push(t);
  }
  return out;
}

function pctChange(candidate: number, baseline: number): number {
  if (!Number.isFinite(candidate) || !Number.isFinite(baseline)) return 0;
  if (baseline === 0) return candidate === 0 ? 0 : candidate > 0 ? 100 : -100;
  return ((candidate - baseline) / Math.abs(baseline)) * 100;
}

function computeNormalizedRatios(
  values: readonly number[],
  refs: readonly number[] | undefined,
): number[] | null {
  if (!refs || refs.length !== values.length || values.length === 0) return null;
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const r = refs[i];
    if (
      typeof v !== 'number' ||
      typeof r !== 'number' ||
      !Number.isFinite(v) ||
      !Number.isFinite(r) ||
      r <= 0
    ) {
      return null;
    }
    out.push(v / r);
  }
  return out;
}

function evaluateGuardrails(checks: readonly GuardrailCheck[] | undefined): GuardrailOutcome[] {
  if (!checks || checks.length === 0) return [];
  const outcomes: GuardrailOutcome[] = [];
  for (const g of checks) {
    const unit = g.unit ?? '';
    if (!Number.isFinite(g.candidateValue)) {
      outcomes.push({
        name: g.name,
        passed: false,
        reason: `${g.name}: non-finite candidate value`,
      });
      continue;
    }
    if (
      typeof g.maxAbsoluteCeiling === 'number' &&
      Number.isFinite(g.maxAbsoluteCeiling) &&
      g.candidateValue > g.maxAbsoluteCeiling
    ) {
      outcomes.push({
        name: g.name,
        passed: false,
        reason: `${g.name} exceeded ceiling (${g.candidateValue}${unit} > ${g.maxAbsoluteCeiling}${unit})`,
      });
      continue;
    }
    if (
      typeof g.maxRegressionPct === 'number' &&
      Number.isFinite(g.maxRegressionPct) &&
      Number.isFinite(g.baselineValue) &&
      g.baselineValue > 0
    ) {
      const regPct = pctChange(g.candidateValue, g.baselineValue);
      if (regPct > g.maxRegressionPct) {
        outcomes.push({
          name: g.name,
          passed: false,
          reason: `${g.name} regressed by +${regPct.toFixed(1)}% (> +${g.maxRegressionPct}%)`,
        });
        continue;
      }
    }
    outcomes.push({ name: g.name, passed: true, reason: 'ok' });
  }
  return outcomes;
}

/**
 * Evaluates whether a hill-climbing candidate clears parity, guardrails, interleaved
 * median improvement thresholds, and non-overlapping IQR stability.
 */
export function evaluateHillClimbGate(input: HillClimbGateInput): HillClimbVerdict {
  const unit = input.unit ?? 'ms';
  const minPct =
    typeof input.minImprovementPct === 'number' &&
    Number.isFinite(input.minImprovementPct) &&
    input.minImprovementPct >= 0
      ? input.minImprovementPct
      : 2.0;
  const minAbs =
    typeof input.minImprovementAbs === 'number' &&
    Number.isFinite(input.minImprovementAbs) &&
    input.minImprovementAbs >= 0
      ? input.minImprovementAbs
      : 0;
  const requireIqr = input.requireNonOverlappingIqr !== false;
  const requireNorm = input.requireNormImprovement !== false;

  const baseline = summarizeSamples(input.baselineSamples);
  const candidate = summarizeSamples(input.candidateSamples);
  const deltaAbs = candidate.median - baseline.median;
  const deltaPct = pctChange(candidate.median, baseline.median);
  const iqrNonOverlapping = baseline.count > 0 && candidate.count > 0 && candidate.q3 < baseline.q1;

  const pairCount = Math.min(input.baselineSamples.length, input.candidateSamples.length);
  let pairedWins = 0;
  for (let i = 0; i < pairCount; i++) {
    const a = input.baselineSamples[i];
    const b = input.candidateSamples[i];
    if (
      typeof a === 'number' &&
      typeof b === 'number' &&
      Number.isFinite(a) &&
      Number.isFinite(b)
    ) {
      if (b < a) pairedWins++;
    }
  }

  const baseNormArr = computeNormalizedRatios(input.baselineSamples, input.baselineRefSamples);
  const candNormArr = computeNormalizedRatios(input.candidateSamples, input.candidateRefSamples);
  const baselineNorm = baseNormArr ? summarizeSamples(baseNormArr) : null;
  const candidateNorm = candNormArr ? summarizeSamples(candNormArr) : null;
  const normDeltaPct =
    baselineNorm && candidateNorm ? pctChange(candidateNorm.median, baselineNorm.median) : null;
  const normIqrNonOverlapping =
    baselineNorm && candidateNorm ? candidateNorm.q3 < baselineNorm.q1 : null;

  const guardrails = evaluateGuardrails(input.guardrails);
  const failedGuardrail = guardrails.find((g) => !g.passed);
  const parityDetail = input.parityDetail ?? (input.parityPassed ? 'parity ok' : 'parity failed');

  const finalize = (keep: boolean, status: HillClimbStatus, reason: string): HillClimbVerdict => ({
    hypothesisId: input.hypothesisId,
    hypothesis: input.hypothesis,
    metric: input.metric,
    unit,
    keep,
    status,
    reason,
    parityPassed: input.parityPassed,
    parityDetail,
    baseline,
    candidate,
    deltaAbs,
    deltaPct,
    iqrNonOverlapping,
    pairedWins,
    pairCount,
    baselineNorm,
    candidateNorm,
    normDeltaPct,
    normIqrNonOverlapping,
    guardrails,
  });

  if (!input.parityPassed) {
    return finalize(false, 'revert-parity', `parity check failed: ${parityDetail}`);
  }
  if (baseline.count === 0 || candidate.count === 0) {
    return finalize(false, 'revert-neutral', 'insufficient finite samples for baseline/candidate');
  }
  if (failedGuardrail) {
    return finalize(false, 'revert-guardrail', failedGuardrail.reason);
  }
  if (deltaAbs > 0) {
    // If DVFS normalization is active and shows a clean normalized speedup, prefer normalized verdict;
    // otherwise reject raw regression immediately.
    if (
      !(
        requireNorm &&
        normDeltaPct !== null &&
        normDeltaPct <= -minPct &&
        (!requireIqr || normIqrNonOverlapping === true)
      )
    ) {
      return finalize(
        false,
        'revert-regression',
        `regression: candidate median ${candidate.median.toFixed(4)}${unit} > baseline ${baseline.median.toFixed(4)}${unit} (+${deltaPct.toFixed(1)}%)`,
      );
    }
  }

  // Evaluate normalized ratio gate when DVFS reference series are present.
  if (requireNorm && baselineNorm && candidateNorm && normDeltaPct !== null) {
    const normGainPct = -normDeltaPct;
    if (normGainPct < minPct) {
      return finalize(
        false,
        'revert-neutral',
        `normalized improvement ${normGainPct.toFixed(2)}% < ${minPct}% threshold`,
      );
    }
    if (requireIqr && baselineNorm.count >= 3 && normIqrNonOverlapping !== true) {
      return finalize(
        false,
        'revert-neutral',
        `normalized IQRs overlap (cand Q3=${candidateNorm.q3.toFixed(4)} >= base Q1=${baselineNorm.q1.toFixed(4)})`,
      );
    }
    return finalize(
      true,
      'keep',
      `normalized win ${normDeltaPct.toFixed(1)}% (cand=${candidateNorm.median.toFixed(4)} vs base=${baselineNorm.median.toFixed(4)}, non-overlapping IQR)`,
    );
  }

  const rawGainPct = -deltaPct;
  const rawGainAbs = -deltaAbs;
  if (rawGainPct < minPct || rawGainAbs < minAbs) {
    return finalize(
      false,
      'revert-neutral',
      `improvement ${rawGainPct.toFixed(2)}% (${rawGainAbs.toFixed(4)}${unit}) below keep gate (>= ${minPct}% and >= ${minAbs}${unit})`,
    );
  }
  if (requireIqr && baseline.count >= 3 && candidate.count >= 3 && !iqrNonOverlapping) {
    return finalize(
      false,
      'revert-neutral',
      `IQRs overlap (cand Q3=${candidate.q3.toFixed(4)}${unit} >= base Q1=${baseline.q1.toFixed(4)}${unit})`,
    );
  }
  if (pairCount >= 2 && pairedWins <= pairCount / 2) {
    return finalize(
      false,
      'revert-neutral',
      `paired wins ${pairedWins}/${pairCount} did not clear majority`,
    );
  }

  return finalize(
    true,
    'keep',
    `strict win ${deltaPct.toFixed(1)}% (${baseline.median.toFixed(4)} -> ${candidate.median.toFixed(4)}${unit}, wins ${pairedWins}/${pairCount}${iqrNonOverlapping ? ', zero IQR overlap' : ''})`,
  );
}

/** Normalizes a hypothesis description into a stable lowercase token key for dead-end matching. */
export function normalizeHypothesisKey(hypothesis: string): string {
  return hypothesis
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .join('-');
}

/** Builds a serializable `LedgerEntry` from a `HillClimbVerdict`. */
export function createLedgerEntry(
  verdict: HillClimbVerdict,
  opts: {
    readonly commit: string;
    readonly category?: LedgerEntry['category'];
    readonly timestamp?: string;
    readonly notes?: string;
  },
): LedgerEntry {
  return {
    v: 1,
    timestamp: opts.timestamp ?? new Date().toISOString(),
    commit: opts.commit,
    hypothesisId: verdict.hypothesisId,
    hypothesisKey: normalizeHypothesisKey(verdict.hypothesis),
    hypothesis: verdict.hypothesis,
    category: opts.category ?? 'other',
    metric: verdict.metric,
    unit: verdict.unit,
    status: verdict.status,
    keep: verdict.keep,
    baselineMedian: verdict.baseline.median,
    candidateMedian: verdict.candidate.median,
    deltaPct: verdict.deltaPct,
    iqrNonOverlapping: verdict.iqrNonOverlapping,
    parityPassed: verdict.parityPassed,
    reason: verdict.reason,
    ...(opts.notes ? { notes: opts.notes } : {}),
  };
}

/** Appends one experiment record (win or revert) to the JSONL auto-research ledger. */
export function appendLedgerEntry(
  entry: LedgerEntry,
  ledgerPath = DEFAULT_LEDGER_PATH,
): LedgerEntry {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8');
  return entry;
}

/** Reads all valid entries from the JSONL auto-research ledger (oldest first). */
export function readLedger(ledgerPath = DEFAULT_LEDGER_PATH): LedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8');
  const entries: LedgerEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<LedgerEntry>;
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof parsed.hypothesisId === 'string' &&
        typeof parsed.hypothesis === 'string' &&
        typeof parsed.status === 'string'
      ) {
        entries.push(parsed as LedgerEntry);
      }
    } catch {
      // Skip malformed partial lines safely.
    }
  }
  return entries;
}

/** Checks whether a hypothesis ID or normalized hypothesis key was already tried in the ledger. */
export function hasTriedHypothesis(
  hypothesisOrId: string,
  entries: readonly LedgerEntry[],
): LedgerEntry | undefined {
  const key = normalizeHypothesisKey(hypothesisOrId);
  return entries.find((e) => e.hypothesisId === hypothesisOrId || (key && e.hypothesisKey === key));
}

/** Summarizes keep/revert counts and strongest improvement across a JSONL ledger. */
export function summarizeLedger(entries: readonly LedgerEntry[]): LedgerSummary {
  const byStatus: Record<HillClimbStatus, number> = {
    keep: 0,
    'revert-neutral': 0,
    'revert-regression': 0,
    'revert-parity': 0,
    'revert-guardrail': 0,
  };
  let bestWin: LedgerEntry | null = null;
  for (const e of entries) {
    if (Object.hasOwn(byStatus, e.status)) {
      byStatus[e.status]++;
    }
    if (e.keep && (bestWin === null || e.deltaPct < bestWin.deltaPct)) {
      bestWin = e;
    }
  }
  const kept = byStatus.keep;
  return {
    total: entries.length,
    kept,
    reverted: entries.length - kept,
    byStatus,
    bestWin,
    entries,
  };
}

export interface RunHillClimbExperimentOptions {
  readonly hypothesisId: string;
  readonly hypothesis: string;
  readonly category?: LedgerEntry['category'];
  readonly commit: string;
  readonly metric: string;
  readonly unit?: 'ms' | 'us' | 'bytes' | 'pct' | 'score';
  readonly pattern?: InterleavePattern;
  readonly cycles?: number;
  readonly warmups?: number;
  readonly runBaseline: () => void;
  readonly runCandidate: () => void;
  readonly verifyParity: () => boolean | { readonly passed: boolean; readonly detail?: string };
  readonly guardrails?: readonly GuardrailCheck[];
  readonly minImprovementPct?: number;
  readonly minImprovementAbs?: number;
  readonly requireNonOverlappingIqr?: boolean;
  readonly ledgerPath?: string;
}

function measureNs(fn: () => void): number {
  const t0 = process.hrtime.bigint();
  fn();
  const t1 = process.hrtime.bigint();
  return Number(t1 - t0);
}

/**
 * Executes a full interleaved Karpathy-style hill-climbing trial (`verifyParity` + `BAAB`/`ABBA`
 * timing + `evaluateHillClimbGate` + optional ledger append).
 */
export function runHillClimbExperiment(opts: RunHillClimbExperimentOptions): {
  readonly verdict: HillClimbVerdict;
  readonly entry: LedgerEntry;
} {
  const unit = opts.unit ?? 'ms';
  const divisor = unit === 'us' ? 1_000 : 1_000_000;
  const warmups = typeof opts.warmups === 'number' && opts.warmups >= 0 ? opts.warmups : 2;
  for (let i = 0; i < warmups; i++) {
    opts.runBaseline();
    opts.runCandidate();
  }

  const parityRaw = opts.verifyParity();
  const parityPassed = typeof parityRaw === 'boolean' ? parityRaw : parityRaw.passed;
  const parityDetail =
    typeof parityRaw === 'boolean'
      ? parityPassed
        ? 'parity verified'
        : 'parity failed'
      : (parityRaw.detail ?? (parityRaw.passed ? 'parity verified' : 'parity failed'));

  const schedule = buildInterleavedSchedule(opts.pattern ?? 'BAAB', opts.cycles ?? 2);
  const baselineSamples: number[] = [];
  const candidateSamples: number[] = [];
  for (const arm of schedule) {
    if (arm === 'A') {
      baselineSamples.push(measureNs(opts.runBaseline) / divisor);
    } else {
      candidateSamples.push(measureNs(opts.runCandidate) / divisor);
    }
  }

  const verdict = evaluateHillClimbGate({
    hypothesisId: opts.hypothesisId,
    hypothesis: opts.hypothesis,
    metric: opts.metric,
    unit,
    baselineSamples,
    candidateSamples,
    parityPassed,
    parityDetail,
    guardrails: opts.guardrails,
    minImprovementPct: opts.minImprovementPct,
    minImprovementAbs: opts.minImprovementAbs,
    requireNonOverlappingIqr: opts.requireNonOverlappingIqr,
  });

  const entry = createLedgerEntry(verdict, {
    commit: opts.commit,
    category: opts.category,
  });
  if (opts.ledgerPath) {
    appendLedgerEntry(entry, opts.ledgerPath);
  }
  return { verdict, entry };
}
