import type { PathKeyframe, Quality } from '@arcward/core';

/** Scene definition consumed by the browser benchmark harness. */
export interface BenchSceneConfig {
  readonly id: string;
  readonly description?: string;
  readonly address: string;
  readonly quality: Quality;
  readonly durationS: number;
  readonly keyframes: readonly PathKeyframe[];
  readonly flags?: readonly string[];
}

/** Aggregated histogram percentiles in milliseconds. */
export interface BenchHistSummary {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/** GPU adapter identity reported by the render worker. */
export interface BenchAdapterInfo {
  vendor: string;
  architecture: string;
  description: string;
  device?: string;
}

/** Output and internal drawing dimensions reported by `render.size` (#4575). */
export interface BenchRenderSizeSummary {
  outputWidth: number;
  outputHeight: number;
  initialInternalWidth: number;
  initialInternalHeight: number;
  settledInternalWidth: number;
  settledInternalHeight: number;
  capPixels: boolean;
  changes: number;
}

/** Result produced by one browser benchmark run. */
export interface BenchResult {
  scene: string;
  address: string;
  quality: Quality;
  durationS: number;
  elapsedMs: number;
  firstFrameMs: number | null;
  adapter: BenchAdapterInfo;
  isSoftwareAdapter: boolean;
  timestamps: boolean;
  threads: Record<string, BenchHistSummary>;
  passes: Record<string, BenchHistSummary>;
  hists: Record<string, BenchHistSummary>;
  counts: Record<string, number>;
  errors: string[];
  gpuSumP50Ms?: number;
  gpuSumP95Ms?: number;
  renderSize?: BenchRenderSizeSummary;
  /** Downstream passes whose draws coalesced into each host pass's `gpu.<host>` render pass (#5746). */
  coalescedGpuPasses?: Record<string, string[]>;
}

/** Running benchmark handle returned by `runBench` / `attachBench`. */
export interface BenchHandle {
  readonly scene: string;
  readonly promise: Promise<BenchResult>;
  stop(): void;
}

/** Global handle exposed on `window.__arcwardBench` for Playwright runners. */
export interface BenchWindowApi {
  readonly scene: string;
  status: 'running' | 'done' | 'error';
  result?: BenchResult;
  error?: string;
  readonly promise: Promise<BenchResult>;
  stop(): void;
}
