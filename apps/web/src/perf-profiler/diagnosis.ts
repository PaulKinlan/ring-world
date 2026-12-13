// Pure bottleneck & signal diagnosis extracted from perf-profiler/model.ts (#5746).
import type { Quality } from '@arcward/core';

export type PerfBottleneck = 'gpu' | 'render-cpu' | 'main-thread' | 'balanced';

export interface PerfDiagnosis {
  readonly bottleneck: PerfBottleneck;
  readonly topPasses: readonly string[];
  readonly signals: readonly string[];
}

export interface GpuPassSummary {
  readonly pass: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly count: number;
  /** Downstream passes whose draws coalesced into this host render pass (so `p50Ms`/`p95Ms` include them). */
  readonly coalescedPasses?: readonly string[];
  /** True when `p50Ms`/`p95Ms` measure a coalesced multi-pass host total rather than this pass alone. */
  readonly isCoalescedHost?: boolean;
}

export interface DiagnosisInput {
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly meanMs: number;
  readonly fpsMean: number;
  readonly fpsMedian: number;
  readonly hitchCount: number;
  readonly longTaskCount: number;
  readonly renderCpuP50Ms: number | null;
  readonly renderCpuP95Ms: number | null;
  readonly gpuFrameP50Ms: number | null;
  readonly gpuFrameP95Ms: number | null;
  readonly gpuWallP50Ms: number | null;
  readonly gpuWallP95Ms: number | null;
  readonly gpuSumP50Ms: number;
  readonly gpuSumP95Ms: number;
  readonly gpuTimerSkipped: number;
  readonly dynresAtFloor: boolean;
  readonly isFallbackAdapter: boolean;
  readonly qualityTier: Quality;
  readonly activePasses: readonly GpuPassSummary[];
  readonly hitchThresholdMs: number;
  readonly hasCoalescedHosts: boolean;
}

export function computeDiagnosis(input: DiagnosisInput): PerfDiagnosis {
  const topPasses = input.activePasses.slice(0, 3).map((p) => p.pass);
  const signals: string[] = [];

  const effGpuP50 = input.gpuFrameP50Ms ?? input.gpuSumP50Ms;
  const effGpuP95 = input.gpuFrameP95Ms ?? input.gpuSumP95Ms;
  const gpuBudgetMs = input.qualityTier === 'low' ? 8 : 12;

  const gpuOver167 =
    effGpuP50 > 16.67 ||
    effGpuP95 > 16.67 ||
    (input.gpuWallP50Ms !== null && input.gpuWallP50Ms > 16.67) ||
    (input.gpuWallP95Ms !== null && input.gpuWallP95Ms > 16.67);
  if (gpuOver167) {
    signals.push('gpu-over-16.7ms');
  } else if (effGpuP50 > gpuBudgetMs) {
    signals.push('gpu-over-budget');
  }

  if (
    input.sampleCount >= 10 &&
    input.fpsMedian > 0 &&
    input.fpsMean > 0 &&
    (input.fpsMedian - input.fpsMean) / input.fpsMedian >= 0.08 &&
    input.p95Ms >= input.p50Ms * 1.6
  ) {
    signals.push('vsync-quantized');
  }

  if (input.dynresAtFloor) {
    signals.push('dynres-at-floor');
  }

  const hasWallGapP50 =
    input.gpuWallP50Ms !== null &&
    input.gpuFrameP50Ms !== null &&
    input.gpuWallP50Ms - input.gpuFrameP50Ms > Math.max(1.5, input.gpuFrameP50Ms * 0.25);
  const hasWallGapP95 =
    input.gpuWallP95Ms !== null &&
    input.gpuFrameP95Ms !== null &&
    input.gpuWallP95Ms - input.gpuFrameP95Ms > Math.max(2.5, input.gpuFrameP95Ms * 0.3);
  if (hasWallGapP50 || hasWallGapP95) {
    signals.push('gpu-stall-gap');
  }

  if (input.gpuTimerSkipped > 0) {
    signals.push('gpu-timer-skipped');
  }

  if (input.hasCoalescedHosts) {
    signals.push('coalesced-gpu-hosts');
  }

  const renderCpuP50 = input.renderCpuP50Ms ?? 0;
  const renderCpuP95 = input.renderCpuP95Ms ?? 0;
  if (renderCpuP50 > 4.0 || renderCpuP95 > 8.0) {
    signals.push('render-cpu-heavy');
  }

  if (input.longTaskCount > 0) {
    signals.push('main-thread-longtasks');
  }

  if (input.sampleCount >= 10 && input.hitchCount / input.sampleCount >= 0.05) {
    signals.push('hitches-frequent');
  }

  if (input.isFallbackAdapter) {
    signals.push('software-adapter');
  }

  let bottleneck: PerfBottleneck = 'balanced';
  const gpuStressed =
    gpuOver167 || effGpuP50 > gpuBudgetMs || input.dynresAtFloor || hasWallGapP50 || hasWallGapP95;
  const renderCpuStressed = renderCpuP50 > 6.0 || renderCpuP95 > 10.0;
  const mainThreadStressed =
    input.longTaskCount > 0 ||
    (input.sampleCount >= 5 &&
      (input.p95Ms > input.hitchThresholdMs || input.meanMs > 18) &&
      effGpuP95 < 10 &&
      renderCpuP95 < 6);

  if (gpuStressed && !(renderCpuStressed && renderCpuP50 > effGpuP50)) {
    bottleneck = 'gpu';
  } else if (renderCpuStressed) {
    bottleneck = 'render-cpu';
  } else if (mainThreadStressed) {
    bottleneck = 'main-thread';
  }

  return { bottleneck, topPasses, signals };
}
