// Cohort statistics, threshold proposals, and arrival diagnosis (#5981).
import {
  type CohortSummary,
  type FeatureCostVsArrivalEntry,
  FIRST_MINUTE_SIGNALS,
  type FirstMinuteReport,
  type FirstMinuteRunRecord,
  type FirstMinuteSignalName,
  type RegressionThreshold,
  type SignalDistribution,
  type WorstArrivalDiagnosis,
} from './types.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function quantile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0] ?? null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (idx - lo);
}

/** Summarizes one signal across `records`, keeping missing/failed events in the denominator (never faking 60s). */
export function summarizeSignal(
  records: readonly FirstMinuteRunRecord[],
  signal: FirstMinuteSignalName,
): SignalDistribution {
  const sampleCount = records.length;
  const latencies: number[] = [];
  const failuresByReason: Record<string, number> = Object.create(null);
  const failedAddresses: string[] = [];

  for (const r of records) {
    const m = r.signals[signal];
    if (m.ok && m.latencyMs !== null && Number.isFinite(m.latencyMs)) {
      latencies.push(m.latencyMs);
    } else {
      const reason = m.failureReason ?? 'missing-event';
      failuresByReason[reason] = (failuresByReason[reason] ?? 0) + 1;
      failedAddresses.push(r.address);
    }
  }

  latencies.sort((a, b) => a - b);
  const successCount = latencies.length;
  const successFraction = sampleCount > 0 ? round3(successCount / sampleCount) : 0;
  const q25 = quantile(latencies, 0.25);
  const q50 = quantile(latencies, 0.5);
  const q75 = quantile(latencies, 0.75);
  const q95 = quantile(latencies, 0.95);

  return {
    signal,
    sampleCount,
    successCount,
    successFraction,
    p50Ms: q50 !== null ? round1(q50) : null,
    p95Ms: q95 !== null ? round1(q95) : null,
    iqrMs: q25 !== null && q75 !== null ? round1(Math.max(0, q75 - q25)) : null,
    minMs: latencies[0] !== undefined ? round1(latencies[0]) : null,
    maxMs: latencies.length > 0 ? round1(latencies[latencies.length - 1] ?? 0) : null,
    failuresByReason,
    failedAddresses,
  };
}

export function summarizeGroup(
  key: string,
  label: string,
  records: readonly FirstMinuteRunRecord[],
): CohortSummary {
  const signals = {} as Record<FirstMinuteSignalName, SignalDistribution>;
  for (const s of FIRST_MINUTE_SIGNALS) {
    signals[s] = summarizeSignal(records, s);
  }
  return { key, label, sampleCount: records.length, signals };
}

export function summarizeCohorts(records: readonly FirstMinuteRunRecord[]): CohortSummary[] {
  const buckets = new Map<string, { label: string; rows: FirstMinuteRunRecord[] }>();
  const add = (key: string, label: string, row: FirstMinuteRunRecord) => {
    let entry = buckets.get(key);
    if (!entry) {
      entry = { label, rows: [] };
      buckets.set(key, entry);
    }
    entry.rows.push(row);
  };

  for (const r of records) {
    if (r.cohort !== 'synthetic-control') {
      add('all-non-control', 'All non-control arrivals', r);
    }
    add(`cohort:${r.cohort}`, `Cohort: ${r.cohort}`, r);
    add(`device:${r.device}:${r.inputMode}`, `Device: ${r.device} (${r.inputMode})`, r);
    add(`cache:${r.cacheState}`, `Cache: ${r.cacheState}`, r);
  }

  return Array.from(buckets.entries()).map(([key, v]) => summarizeGroup(key, v.label, v.rows));
}

export function verifyNegativeControls(records: readonly FirstMinuteRunRecord[]): boolean {
  const occluded = records.filter((r) => r.controlKind === 'occluded-landmark');
  const noInput = records.filter((r) => r.controlKind === 'no-effective-input');
  if (occluded.length === 0 || noInput.length === 0) return false;

  const occludedValid = occluded.every((r) => {
    const m = r.signals.visibleLandmark;
    return (
      !m.ok && (m.failureReason === 'occluded-landmark' || m.failureReason === 'off-screen-target')
    );
  });
  const noInputValid = noInput.every((r) => {
    const m = r.signals.firstPlayableMovement;
    return !m.ok && m.failureReason === 'no-effective-input';
  });
  return occludedValid && noInputValid;
}

const MIN_SLACK_MS: Readonly<Record<FirstMinuteSignalName, number>> = {
  firstFrame: 400,
  firstPlayableMovement: 250,
  visibleLandmark: 600,
  reachableDiscovery: 2_500,
  firstInteraction: 3_000,
};

/** Derives regression ceilings cleanly from measured baseline medians and IQR variance. */
export function proposeRegressionThresholds(
  cohorts: readonly CohortSummary[],
): RegressionThreshold[] {
  const baseline = cohorts.find((c) => c.key === 'all-non-control') ?? cohorts[0];
  if (!baseline) return [];

  const thresholds: RegressionThreshold[] = [];
  for (const signal of FIRST_MINUTE_SIGNALS) {
    const dist = baseline.signals[signal];
    const minSlack = MIN_SLACK_MS[signal];
    const iqr = dist.iqrMs ?? 0;
    const p50 = dist.p50Ms;
    const maxP50Ms = p50 !== null ? round1(p50 + Math.max(minSlack * 0.5, iqr * 2)) : null;
    const baseTail = dist.p95Ms ?? p50;
    const maxP95Ms = baseTail !== null ? round1(baseTail + Math.max(minSlack, iqr * 3)) : null;
    const minSuccessFraction =
      dist.sampleCount > 0 ? round3(Math.max(0.5, dist.successFraction - 0.1)) : 0.9;

    thresholds.push({
      signal,
      scope: baseline.key,
      baselineP50Ms: p50,
      baselineIqrMs: dist.iqrMs,
      maxP50Ms,
      maxP95Ms,
      minSuccessFraction,
      rationale:
        p50 !== null
          ? `Baseline p50=${p50} ms, IQR=${iqr} ms -> p50 ceiling = p50 + max(${minSlack * 0.5}, 2*IQR)`
          : 'No successful baseline samples yet; collect baseline before enforcing latency gate',
    });
  }
  return thresholds;
}

function diagnosisForFailure(
  reasons: readonly string[],
  tier: string,
  inputMode: string,
): { diagnosis: string; nextAction: string; link: string } {
  if (reasons.includes('no-adapter') || reasons.includes('blank-canvas')) {
    return {
      diagnosis:
        'WebGPU adapter missing or presented canvas stayed blank; matches first-time Linux/driver feedback (#4834).',
      nextAction:
        'Verify WebGPU fallback / troubleshooting banner messaging and ensure non-blank preview frame.',
      link: 'docs/reviews/2026-12-11-first-time-player-feedback.md (#4834)',
    };
  }
  if (reasons.includes('no-effective-input')) {
    return {
      diagnosis: `Controlled ${inputMode} input produced zero pose delta (pointer-lock, focus trap, or HUD pill intercepting controls).`,
      nextAction:
        'Ensure canvas captures initial input without overlapping HUD pills (#6030, #4831) and virtual touch pad responds on first drag.',
      link: 'docs/reviews/2026-12-11-first-time-player-feedback.md (#4831, #6030)',
    };
  }
  if (reasons.includes('occluded-landmark') || reasons.includes('off-screen-target')) {
    return {
      diagnosis:
        'Generated First Light target is blocked by foreground terrain or sits outside initial camera frustum.',
      nextAction:
        'Check First Light vista line-of-sight against local terrain heightfield and bias arrival look toward unobstructed silhouette.',
      link: 'apps/web/src/first-light/targets.ts (#5979)',
    };
  }
  if (
    reasons.includes('steep-slope-blocked') ||
    reasons.includes('water-or-chasm-blocked') ||
    reasons.includes('too-far-in-60s')
  ) {
    return {
      diagnosis:
        'Nearest site/landmark is unreachable within 60 s using starting walk movement alone.',
      nextAction:
        'Place an accessible sister-site / trailhead anchor within <= 120 m walk grade and surface next-destination cue via #5979.',
      link: '#5979 (connected discovery journey)',
    };
  }
  if (reasons.includes('menu-only-no-gameplay-ack')) {
    return {
      diagnosis:
        'Player opened HUD/Options menus but achieved zero gameplay acknowledgement within 60 s (#4827/#4828).',
      nextAction:
        'Keep controls non-blocking on arrival and advance First Light -> lore clue -> field journal naturally via #5979.',
      link: 'docs/reviews/2026-12-11-first-time-player-feedback.md (#4827, #5979)',
    };
  }
  return {
    diagnosis: `High arrival tail latency on ${tier} tier (${inputMode}) without hard failure.`,
    nextAction:
      'Profile cold chunk preloads and frame pacing via #5993 attribution to trim startup shader/worldgen stalls.',
    link: '#5993 (feature cost attribution)',
  };
}

/** Ranks up to 3 worst non-control arrivals by failure count + slowest observed signal latency. */
export function diagnoseWorstArrivals(
  records: readonly FirstMinuteRunRecord[],
  limit = 3,
): WorstArrivalDiagnosis[] {
  const candidates = records.filter((r) => r.cohort !== 'synthetic-control');
  const scored = candidates.map((r) => {
    const failedSignals: FirstMinuteSignalName[] = [];
    const failureReasons: string[] = [];
    let latencyScore = 0;
    for (const s of FIRST_MINUTE_SIGNALS) {
      const m = r.signals[s];
      if (!m.ok) {
        failedSignals.push(s);
        if (m.failureReason) failureReasons.push(m.failureReason);
      } else if (m.latencyMs !== null) {
        latencyScore += m.latencyMs;
      }
    }
    const score = failedSignals.length * 1_000_000 + latencyScore;
    return { r, failedSignals, failureReasons, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(0, limit)).map((item, idx) => {
    const info = diagnosisForFailure(item.failureReasons, item.r.tier, item.r.inputMode);
    return {
      rank: idx + 1,
      sampleId: item.r.sampleId,
      address: item.r.address,
      cohort: item.r.cohort,
      device: item.r.device,
      inputMode: item.r.inputMode,
      tier: item.r.tier,
      failedSignals: item.failedSignals,
      failureReasons: item.failureReasons,
      diagnosis: info.diagnosis,
      nextAction: info.nextAction,
      linkedFeedbackOrIssue: info.link,
    };
  });
}

export function buildFeatureCostVsArrivalTable(
  records: readonly FirstMinuteRunRecord[],
  featureCostsMs: Readonly<Record<string, number>> = {},
): FeatureCostVsArrivalEntry[] {
  const nonControls = records.filter((r) => r.cohort !== 'synthetic-control');
  const firstLightSuccess = summarizeSignal(nonControls, 'firstInteraction').successFraction;
  const landmarkSuccess = summarizeSignal(nonControls, 'visibleLandmark').successFraction;
  const frameP50 = summarizeSignal(nonControls, 'firstFrame').p50Ms;

  return [
    {
      flag: 'first-light',
      runtimeCostMs: featureCostsMs['first-light'] ?? null,
      arrivalImpact: `visibleLandmark=${Math.round(landmarkSuccess * 100)}%, firstInteraction=${Math.round(firstLightSuccess * 100)}%`,
      attributionNote:
        'Arrival quality driver (#5979): frames vista and turns HUD hint into first discovery without blocking movement.',
    },
    {
      flag: 'lore-decoder',
      runtimeCostMs: featureCostsMs['lore-decoder'] ?? null,
      arrivalImpact:
        'Provides near-spawn inscription clues & approach whispers within 45 m (#5905, #5979).',
      attributionNote:
        'GPU pass cost now coalesced (#6014); evaluate #5993 per-flag runtime attribution separately from discovery completion.',
    },
    {
      flag: 'world-objects (transit, building)',
      runtimeCostMs: featureCostsMs.transit ?? featureCostsMs.building ?? null,
      arrivalImpact: `firstFrame p50=${frameP50 !== null ? `${frameP50} ms` : 'n/a'} (0 eager preload bytes added).`,
      attributionNote:
        'Separates runtime GPU/sim cost (#5993) from first-minute legibility and interaction success (#5981).',
    },
  ];
}

export function buildFirstMinuteReport(
  records: readonly FirstMinuteRunRecord[],
  revision: string,
  observationWindowMs: number,
  featureCostsMs?: Readonly<Record<string, number>>,
): FirstMinuteReport {
  const cohorts = summarizeCohorts(records);
  return {
    v: 1,
    generatedAtIso: new Date().toISOString(),
    revision,
    observationWindowMs,
    sampleCount: records.length,
    records,
    cohorts,
    controlsPassed: verifyNegativeControls(records),
    proposedThresholds: proposeRegressionThresholds(cohorts),
    worstArrivals: diagnoseWorstArrivals(records, 3),
    featureCostComparison: buildFeatureCostVsArrivalTable(records, featureCostsMs),
  };
}
