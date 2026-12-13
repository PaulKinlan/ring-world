/** One camera keyframe in ring coordinates, matching `@arcward/core` `PathKeyframe`. */
export interface BenchKeyframe {
  /** Seconds of real time from the start of the path. */
  atS: number;
  pos: {
    ts0: number;
    s: number;
    u: number;
    h: number;
  };
  /** Camera [yaw, pitch] in radians (matching `MainToSim` `followPath`). */
  look: [number, number];
}

export type BenchQuality = 'low' | 'high';

/** Viewport and optional deviceScaleFactor for a benchmark scene or run (#4575). */
export interface BenchViewport {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

/** A scripted benchmark scene stored in `tools/bench/scenes/<id>.ts` or preset packs. */
export interface BenchScene {
  /** Scene identifier, matching the filename without `.ts`. */
  readonly id: string;
  /** Short human-readable description of what the scene exercises. */
  readonly description: string;
  /** World address path and query (e.g. `/r/amber-hollow?class=great&t=0.5`). */
  readonly address: string;
  /** Quality level for the benchmark run. */
  readonly quality: BenchQuality;
  /** Nominal full duration in seconds. */
  readonly durationS: number;
  /** Keyframes in ring coordinates, interpolated by sim's `followPath`. */
  readonly keyframes: readonly BenchKeyframe[];
  /** Optional feature flags to turn on via `?flags=`. */
  readonly flags?: readonly string[];
  /** Optional Playwright viewport + deviceScaleFactor override (#4575). */
  readonly viewport?: BenchViewport;
}

/** Aggregated histogram statistics in milliseconds. */
export interface HistSummary {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/** GPU adapter identity reported by WebGPU. */
export interface AdapterInfo {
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

/** Collected telemetry and timing summary for one benchmark scene run. */
export interface SceneReport {
  scene: string;
  address: string;
  quality: BenchQuality;
  durationS: number;
  elapsedMs: number;
  firstFrameMs: number | null;
  adapter: AdapterInfo;
  isSoftwareAdapter: boolean;
  timestamps: boolean;
  /** Whole-thread frame/tick histograms keyed by metric name (e.g. `render.frame`, `sim.tickMs`). */
  threads: Record<string, HistSummary>;
  /** Per-pass CPU and GPU histograms keyed by metric name (e.g. `render.encode`, `gpu.sky`). */
  passes: Record<string, HistSummary>;
  /** All recorded histograms keyed by `<thread>:<name>`. */
  hists: Record<string, HistSummary>;
  /** Aggregated counters keyed by `<thread>:<name>`. */
  counts: Record<string, number>;
  /** Errors observed during the run. */
  errors: string[];
  gpuSumP50Ms?: number;
  gpuSumP95Ms?: number;
  renderSize?: BenchRenderSizeSummary;
  /** Downstream passes whose draws coalesced into each host pass's `gpu.<host>` render pass (#5746). */
  coalescedGpuPasses?: Record<string, string[]>;
}

/** Compact per-metric statistics stored inside `BenchJsonSummary` (#286). */
export interface CompactMetricSummary {
  group?: 'thread' | 'pass';
  count?: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  budget: number | null;
}

/** Machine-readable JSON summary emitted alongside `docs/log/gpu/YYYY-MM-DD-<task-id>.md` (#286). */
export interface BenchJsonSummary {
  v: 1;
  commit: string;
  adapter: string;
  isSoftwareAdapter: boolean;
  resolution: string;
  timestamp: string;
  taskId?: string;
  timestamps: boolean;
  scenes: Record<string, Record<string, CompactMetricSummary>>;
}

/** Complete JSON report written by `pnpm bench`. */
export interface BenchRunReport {
  v: 1;
  timestamp: string;
  gitSha: string;
  branch: string;
  platform: string;
  chromeVersion: string;
  gpuMode: 'hardware' | 'software' | 'headless';
  scenes: SceneReport[];
}

/** One metric comparison between current and baseline runs. */
export interface MetricDelta {
  scene: string;
  group: 'thread' | 'pass';
  metric: string;
  baselineP50: number;
  currentP50: number;
  baselineP95: number;
  currentP95: number;
  deltaP50Pct: number;
  deltaP95Pct: number;
  regressed: boolean;
  skippedSoftwareGpu: boolean;
}

/** Comparison summary between a run and a saved baseline. */
export interface CompareResult {
  baselineLabel: string;
  thresholdPct: number;
  deltas: MetricDelta[];
  regressions: MetricDelta[];
}

/** Full-resolution screenshot spec for `pnpm bench --gpu-check <task-id>`. */
export interface GpuCheckShot {
  /** Slug for filename (e.g. `great-noon`). */
  name: string;
  /** World address path + query. */
  address: string;
  /** Quality level (default `'high'`). */
  quality?: BenchQuality;
  /** Optional feature flags enabled for this shot via `?flags=`. */
  readonly flags?: readonly string[];
  /** Viewport size in CSS pixels (default 1920x1080). */
  viewport?: { width: number; height: number };
  /** Extra settle time after `firstFrame` before capture, ms (default 1000). */
  settleMs?: number;
  /** Caption shown in the markdown log. */
  caption?: string;
}

/** Short video/path capture spec for `pnpm bench --gpu-check <task-id>`. */
export interface GpuCheckCapture {
  /** Slug for filename (e.g. `slow-pan-10s`). */
  name: string;
  /** Scene id from `tools/bench/scenes/` or inline `BenchScene`. */
  scene: string | BenchScene;
  /** Viewport size in CSS pixels (default 1920x1080). */
  viewport?: { width: number; height: number };
  /** Optional duration override in seconds. */
  durationS?: number;
  /** Caption shown in the markdown log. */
  caption?: string;
}

/**
 * Contract exported as default by `tools/bench/gpu-checks/<task-id>.ts`.
 * Each render task owns its own file in `tools/bench/gpu-checks/`.
 */
export interface GpuCheckSpec {
  /** Task id matching `docs/tasks/<task-id>.md`. */
  readonly taskId: string;
  /** Feature flags enabled for all scenes/shots in this check. */
  readonly flags?: readonly string[];
  /** Scene ids (from `tools/bench/scenes/`) or inline scenes to benchmark. */
  readonly scenes?: readonly (string | BenchScene)[];
  /** Reject invalid measurements before publishing artifacts. Flash scenes use their own flags. */
  readonly validate?: (
    reports: readonly SceneReport[],
    checkFlash: (
      scenes: readonly BenchScene[],
      options: {
        viewport: BenchViewport;
        durationS: number;
        sampleIntervalMs: number;
      },
    ) => Promise<boolean>,
  ) => Promise<void>;
  /** Full-resolution screenshots to capture. */
  readonly screenshots?: readonly GpuCheckShot[];
  /** Short captures (WebM video via Playwright) to record. */
  readonly captures?: readonly GpuCheckCapture[];
  /** Optional per-metric budgets in milliseconds (e.g. `{ 'gpu.sky': 1.5 }`). */
  readonly budgetsMs?: Readonly<Record<string, number>>;
}
