// Paired GPU contention statistics, window alignment, safety guards, and Markdown reporter
// for sidekick per-plan capture & on-device inference benchmarks (#4882, Design 39 §8).
// Layer 8 (`tools/bench`): Node built-ins + local modules only (zero `@arcward/*` imports).

import { formatAdapter, isSoftwareAdapter } from '../compare.ts';
import type { AdapterInfo } from '../types.ts';

const FRAME_DROP_THRESHOLD_MS = 20.0;
const LAPTOP_GPU_BUDGET_MS = 8.0;
const HERO_GPU_BUDGET_MS = 12.0;

export type ContentionTierId = 'laptop' | 'hero';
export type ContentionArmMode = 'idle' | 'capture-only' | 'text-plan' | 'vision-plan';
export type ModelAvailabilityStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface FrameIntervalSample {
  readonly atMs: number;
  readonly intervalMs: number;
  readonly gpuFrameMs?: number | null;
}

export interface PlanWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly planMs: number;
  readonly tokens: number | null;
  readonly captureMs: number | null;
  readonly captureBytes: number | null;
}

export interface ContentionArmRun {
  readonly scene: string;
  readonly tier: ContentionTierId;
  readonly quality: 'low' | 'high';
  readonly resolution: string;
  readonly mode: ContentionArmMode;
  readonly captureDim: number | null;
  readonly adapter: AdapterInfo;
  readonly gpuTimestampsAvailable: boolean;
  readonly modelStatus: ModelAvailabilityStatus;
  readonly completedPlans: number;
  readonly frames: readonly FrameIntervalSample[];
  readonly planWindows: readonly PlanWindow[];
  readonly sessionGpuFrameP50Ms: number | null;
  readonly sessionGpuFrameP95Ms: number | null;
}

interface IntervalSummaryStats {
  readonly count: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
  readonly over16msCount: number;
  readonly over16msRate: number;
}

export interface PairedContentionResult {
  readonly scene: string;
  readonly tier: ContentionTierId;
  readonly quality: 'low' | 'high';
  readonly resolution: string;
  readonly mode: Exclude<ContentionArmMode, 'idle'>;
  readonly captureDim: number | null;
  readonly adapterLabel: string;
  readonly modelStatus: ModelAvailabilityStatus;
  readonly completedPlans: number;
  readonly idleStats: IntervalSummaryStats;
  readonly activeWindowStats: IntervalSummaryStats;
  readonly deltaFrameP50Ms: number;
  readonly deltaFrameP95Ms: number;
  readonly deltaFrameMaxMs: number;
  readonly deltaOver16msRate: number;
  readonly gpuWindowP50Ms: number | null;
  readonly gpuWindowP95Ms: number | null;
  readonly gpuDeltaP50Ms: number | null;
  readonly meanCaptureMs: number | null;
  readonly meanCaptureBytes: number | null;
  readonly meanPlanMs: number | null;
  readonly meanTokens: number | null;
  readonly tierGpuBudgetMs: number;
  readonly withinTierGpuBudget: boolean | null;
}

interface TierContentionRecommendation {
  readonly tier: ContentionTierId;
  readonly recommendedCaptureDim: 256 | 384 | 512;
  readonly stepDownQualityWhileThinking: boolean;
  readonly reasoning: string;
}

interface SidekickGpuContentionReport {
  readonly commit: string;
  readonly recordedAt: string;
  readonly os: string;
  readonly hostLabel: string;
  readonly browserVersion: string;
  readonly adapter: AdapterInfo;
  readonly gpuTimestampsAvailable: boolean;
  readonly modelStatus: ModelAvailabilityStatus;
  readonly pairs: readonly PairedContentionResult[];
  readonly recommendations: readonly TierContentionRecommendation[];
  readonly unavailableNotes: readonly string[];
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function percentileSorted(sorted: readonly number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return sorted[rank] ?? 0;
}

function finiteMean(values: readonly (number | null)[]): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, n) => acc + n, 0);
  return round3(sum / valid.length);
}

/** Summarizes frame interval distributions including exact `> 16.6 ms` stall fraction. */
export function summarizeIntervalStats(values: readonly number[]): IntervalSummaryStats {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (finite.length === 0) {
    return {
      count: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
      over16msCount: 0,
      over16msRate: 0,
    };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  let over16msCount = 0;
  for (const v of sorted) {
    if (v > FRAME_DROP_THRESHOLD_MS) over16msCount += 1;
  }
  return {
    count: sorted.length,
    p50Ms: round3(percentileSorted(sorted, 50)),
    p95Ms: round3(percentileSorted(sorted, 95)),
    p99Ms: round3(percentileSorted(sorted, 99)),
    maxMs: round3(sorted[sorted.length - 1] ?? 0),
    over16msCount,
    over16msRate: round3(over16msCount / sorted.length),
  };
}

/**
 * Extracts only frame samples whose `[atMs - intervalMs, atMs]` span overlaps any active plan/capture
 * window `[win.startMs, win.endMs]`, preventing long idle periods from diluting short burst spikes.
 */
export function extractWindowAlignedSamples(
  frames: readonly FrameIntervalSample[],
  windows: readonly PlanWindow[],
): readonly FrameIntervalSample[] {
  if (windows.length === 0) return [];
  const aligned: FrameIntervalSample[] = [];
  for (const frame of frames) {
    const frameEnd = frame.atMs;
    const frameStart = frame.atMs - frame.intervalMs;
    const overlaps = windows.some((w) => frameEnd >= w.startMs && frameStart <= w.endMs);
    if (overlaps) aligned.push(frame);
  }
  return aligned;
}

/**
 * Validates paired idle vs active contention runs and computes matched deltas.
 * Refuses software GPU adapters, mismatched scene/tier pairs, missing capture images,
 * zero completed plans, or missing model weights when `requireModel` is enabled.
 */
export function evaluateContentionPair(
  idle: ContentionArmRun,
  active: ContentionArmRun,
  opts?: { readonly requireModel?: boolean },
): PairedContentionResult {
  if (isSoftwareAdapter(idle.adapter) || isSoftwareAdapter(active.adapter)) {
    throw new Error(
      `Refusing software GPU adapter (${formatAdapter(idle.adapter)} / ${formatAdapter(active.adapter)})`,
    );
  }
  if (idle.mode !== 'idle') {
    throw new Error(`Expected baseline arm mode 'idle', received '${idle.mode}'`);
  }
  if (active.mode === 'idle') {
    throw new Error(
      "Expected non-idle active arm mode ('capture-only' | 'text-plan' | 'vision-plan')",
    );
  }
  if (
    idle.scene !== active.scene ||
    idle.tier !== active.tier ||
    idle.quality !== active.quality ||
    idle.resolution !== active.resolution
  ) {
    throw new Error(
      `Mismatched baseline/active pair: idle(${idle.scene},${idle.tier},${idle.quality},${idle.resolution}) vs active(${active.scene},${active.tier},${active.quality},${active.resolution})`,
    );
  }
  if (active.completedPlans <= 0 || active.planWindows.length <= 0) {
    throw new Error(`Refusing active '${active.mode}' arm with zero completed plans`);
  }
  if (active.mode === 'capture-only' || active.mode === 'vision-plan') {
    if (active.captureDim === null || active.captureDim <= 0) {
      throw new Error(`Refusing '${active.mode}' arm without valid capture dimensions`);
    }
    const missingCapture = active.planWindows.some(
      (w) => w.captureBytes === null || w.captureBytes <= 0 || w.captureMs === null,
    );
    if (missingCapture) {
      throw new Error(`Refusing '${active.mode}' arm with missing capture WebP payload`);
    }
  }
  if (
    opts?.requireModel &&
    (active.mode === 'text-plan' || active.mode === 'vision-plan') &&
    active.modelStatus !== 'available'
  ) {
    throw new Error(
      `Refusing '${active.mode}' arm: on-device model status is '${active.modelStatus}'`,
    );
  }
  if (idle.frames.length === 0) {
    throw new Error('Refusing idle baseline with zero recorded frame intervals');
  }

  const idleStats = summarizeIntervalStats(idle.frames.map((f) => f.intervalMs));
  const alignedActiveFrames = extractWindowAlignedSamples(active.frames, active.planWindows);
  if (alignedActiveFrames.length === 0) {
    throw new Error(`Refusing '${active.mode}' arm: zero frame samples overlap plan windows`);
  }
  const activeWindowStats = summarizeIntervalStats(alignedActiveFrames.map((f) => f.intervalMs));

  const windowGpuSamples = alignedActiveFrames
    .map((f) => f.gpuFrameMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);

  const gpuWindowStats =
    windowGpuSamples.length > 0 ? summarizeIntervalStats(windowGpuSamples) : null;
  const gpuWindowP50Ms =
    gpuWindowStats?.p50Ms ?? (active.gpuTimestampsAvailable ? active.sessionGpuFrameP50Ms : null);
  const gpuWindowP95Ms =
    gpuWindowStats?.p95Ms ?? (active.gpuTimestampsAvailable ? active.sessionGpuFrameP95Ms : null);

  const idleGpuP50 = idle.gpuTimestampsAvailable ? idle.sessionGpuFrameP50Ms : null;
  const gpuDeltaP50Ms =
    gpuWindowP50Ms !== null && idleGpuP50 !== null ? round3(gpuWindowP50Ms - idleGpuP50) : null;

  const tierGpuBudgetMs = active.tier === 'laptop' ? LAPTOP_GPU_BUDGET_MS : HERO_GPU_BUDGET_MS;
  const withinTierGpuBudget = gpuWindowP50Ms !== null ? gpuWindowP50Ms <= tierGpuBudgetMs : null;

  return {
    scene: active.scene,
    tier: active.tier,
    quality: active.quality,
    resolution: active.resolution,
    mode: active.mode,
    captureDim: active.captureDim,
    adapterLabel: formatAdapter(active.adapter),
    modelStatus: active.modelStatus,
    completedPlans: active.completedPlans,
    idleStats,
    activeWindowStats,
    deltaFrameP50Ms: round3(activeWindowStats.p50Ms - idleStats.p50Ms),
    deltaFrameP95Ms: round3(activeWindowStats.p95Ms - idleStats.p95Ms),
    deltaFrameMaxMs: round3(activeWindowStats.maxMs - idleStats.maxMs),
    deltaOver16msRate: round3(activeWindowStats.over16msRate - idleStats.over16msRate),
    gpuWindowP50Ms,
    gpuWindowP95Ms,
    gpuDeltaP50Ms,
    meanCaptureMs: finiteMean(active.planWindows.map((w) => w.captureMs)),
    meanCaptureBytes: finiteMean(active.planWindows.map((w) => w.captureBytes)),
    meanPlanMs: finiteMean(active.planWindows.map((w) => w.planMs)),
    meanTokens: finiteMean(active.planWindows.map((w) => w.tokens)),
    tierGpuBudgetMs,
    withinTierGpuBudget,
  };
}

/**
 * Derives conservative capture-dimension and step-down recommendations per tier from observed pairs.
 */
export function recommendSidekickDefaults(
  pairs: readonly PairedContentionResult[],
): readonly TierContentionRecommendation[] {
  const recommendations: TierContentionRecommendation[] = [];
  for (const tier of ['laptop', 'hero'] as const) {
    const tierPairs = pairs.filter((p) => p.tier === tier);
    if (tierPairs.length === 0) continue;
    const cap256 = tierPairs.find((p) => p.captureDim === 256);
    const cap512 = tierPairs.find((p) => p.captureDim === 512);
    const anyOverBudget = tierPairs.some(
      (p) =>
        p.withinTierGpuBudget === false ||
        p.activeWindowStats.p95Ms > FRAME_DROP_THRESHOLD_MS ||
        p.deltaFrameP95Ms >= 4.0,
    );
    const cap512Safe =
      cap512 !== undefined &&
      cap512.withinTierGpuBudget !== false &&
      cap512.deltaFrameP95Ms < 4.0 &&
      cap512.activeWindowStats.p95Ms <= FRAME_DROP_THRESHOLD_MS;

    const recommendedCaptureDim: 256 | 384 | 512 =
      tier === 'laptop' ? 256 : cap512Safe ? 512 : cap256 ? 256 : 384;
    const stepDownQualityWhileThinking = tier === 'hero' ? anyOverBudget : true;
    const sampleRef = cap256 ?? cap512 ?? tierPairs[0];
    recommendations.push({
      tier,
      recommendedCaptureDim,
      stepDownQualityWhileThinking,
      reasoning:
        tier === 'laptop'
          ? `Laptop (${sampleRef?.resolution ?? '1280x720'}, 8.0 ms budget): lock capture long edge to ${recommendedCaptureDim} px and step down optional passes while thinking.`
          : cap512Safe
            ? `Hero (${sampleRef?.resolution ?? '2560x1440'}, 12.0 ms budget): 512 px stayed within frame/GPU budget (Δp95 ${cap512.deltaFrameP95Ms} ms).`
            : `Hero (${sampleRef?.resolution ?? '2560x1440'}, 12.0 ms budget): prefer ${recommendedCaptureDim} px + temporary quality step-down during active plan bursts.`,
    });
  }
  return recommendations;
}

/** Formats a complete contention measurement report into Markdown (`docs/perf/sidekick-gpu-contention.md`). */
export function formatSidekickContentionMarkdown(report: SidekickGpuContentionReport): string {
  const lines: string[] = [
    '# Sidekick On-Device AI & Per-Plan Capture GPU Contention Report (`#4882`)',
    '',
    `- **Recorded:** ${report.recordedAt}`,
    `- **Commit:** \`${report.commit}\``,
    `- **Host / OS:** ${report.hostLabel} (\`${report.os}\`)`,
    `- **Browser:** ${report.browserVersion}`,
    `- **GPU Adapter:** \`${formatAdapter(report.adapter)}\` (WebGPU \`timestamp-query\`: \`${report.gpuTimestampsAvailable ? 'available' : 'unavailable'}\`)`,
    `- **Prompt API (\`LanguageModel\`) status:** \`${report.modelStatus}\``,
    '',
    '## Paired Measurements (Matched Idle vs Active Bursts)',
    '',
    '| Tier | Resolution | Mode | Capture | Plans | Idle `frame p50 / p95` (ms) | Active Window `frame p50 / p95 / max` (ms) | `Δp50 / Δp95` (ms) | Active `>20ms` Drop Rate | Window `gpu.frame p50 / p95` (ms) | Capture (`ms` / `B`) |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const p of report.pairs) {
    const capStr = p.captureDim ? `${p.captureDim} px` : 'none';
    const gpuStr =
      p.gpuWindowP50Ms !== null && p.gpuWindowP95Ms !== null
        ? `${p.gpuWindowP50Ms} / ${p.gpuWindowP95Ms}`
        : 'unavailable';
    const capCostStr =
      p.meanCaptureMs !== null && p.meanCaptureBytes !== null
        ? `${p.meanCaptureMs} ms / ${Math.round(p.meanCaptureBytes)} B`
        : '—';
    lines.push(
      `| ${p.tier} (\`${p.quality}\`) | \`${p.resolution}\` | \`${p.mode}\` | ${capStr} | ${p.completedPlans} | ${p.idleStats.p50Ms} / ${p.idleStats.p95Ms} | ${p.activeWindowStats.p50Ms} / ${p.activeWindowStats.p95Ms} / ${p.activeWindowStats.maxMs} | ${p.deltaFrameP50Ms >= 0 ? '+' : ''}${p.deltaFrameP50Ms} / ${p.deltaFrameP95Ms >= 0 ? '+' : ''}${p.deltaFrameP95Ms} | ${(p.activeWindowStats.over16msRate * 100).toFixed(1)}% | ${gpuStr} | ${capCostStr} |`,
    );
  }

  lines.push('', '## Recommended Defaults (No Defaults Changed In This Task)', '');
  for (const rec of report.recommendations) {
    lines.push(
      `- **${rec.tier}:** \`captureMaxDim = ${rec.recommendedCaptureDim} px\`, \`stepDownWhileThinking = ${String(rec.stepDownQualityWhileThinking)}\` — ${rec.reasoning}`,
    );
  }

  if (report.unavailableNotes.length > 0) {
    lines.push('', '## Hardware / Model Coverage Notes (`needs-gpu-check`)', '');
    for (const note of report.unavailableNotes) {
      lines.push(`- ${note}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
