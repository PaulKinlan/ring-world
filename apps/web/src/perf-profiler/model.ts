// Pure rolling 300-frame ring buffer, percentile/hitch correlation, @arcward/obs GPU pass &
// whole-frame timing aggregator, environment/scene summary, and auto-diagnosis for
// `?flags=perf-profiler` and bare-`/` Options reports (`apps/web/src/perf-profiler/`).
import {
  GPU_FRAME_METRIC,
  GPU_SPAN_METRIC,
  type ObsRecord,
  type Quality,
  type RingClass,
} from '@arcward/core';
import { resolveWebBuildInfo } from '../build-info.ts';
import {
  isFallbackAdapterSummary,
  type LiveAppDeviceState,
  type PerfDeviceInfo,
  parsePerfAdapterSummary,
} from './device.ts';

export const PERF_PROFILER_FLAG = 'perf-profiler';
/** Collision-free hotkey toggling the Perf Profiler drawer (`Alt+Shift+O`, Perf Overlay). */
export const PERF_PROFILER_HOTKEY_CODE = 'KeyO';
/** Rolling frame-time sample capacity. */
export const PERF_RING_CAPACITY = 300;
/** Frame duration threshold above which a frame is counted as a hitch (ms). */
export const PERF_HITCH_THRESHOLD_MS = 20;
/** Maximum distinct GPU passes tracked in `FrameProfilerRing`. */
export const MAX_PERF_GPU_PASSES = 64;
/** Maximum character length for a GPU pass name. */
export const MAX_PERF_PASS_NAME_CHARS = 64;
/** Maximum recent correlated hitch samples retained in the exported snapshot. */
export const MAX_RECENT_HITCHES = 16;
/** Upper sanity clamp ignoring tab-backgrounded rAF pauses (> 1 s). */
const MAX_PLAUSIBLE_FRAME_MS = 1_000;
const SPARKLINE_POINTS = 60;
const STANDARD_REFRESH_RATES_HZ = [60, 75, 90, 120, 144, 165, 240] as const;

export interface GpuPassSummary {
  readonly pass: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly count: number;
}

export interface PerfEnvironmentInfo {
  readonly buildSha: string;
  readonly flags: readonly string[];
  readonly qualityTier: Quality;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly dpr: number;
  readonly renderWidth: number | null;
  readonly renderHeight: number | null;
  readonly dynresScale: number | null;
  readonly dynresAtFloor: boolean;
  readonly dynresSteps: number;
  readonly refreshRateEstHz: number | null;
  readonly gpuAdapter: {
    readonly vendor: string;
    readonly architecture: string;
    readonly description: string;
    readonly isFallbackAdapter: boolean;
  };
  readonly crossOriginIsolated: boolean;
  readonly hasShaderF16: boolean;
  readonly hasTimestampQuery: boolean;
}

export type PerfCameraMode = 'walk' | 'fly' | 'craft';

export interface PerfSceneWorkloadInfo {
  readonly ring: string;
  readonly ringClass: RingClass | null;
  readonly cameraMode: PerfCameraMode | null;
  readonly altitudeM: number | null;
  readonly speedMps: number | null;
  readonly sunElevationDeg: number | null;
  readonly timeOfDay: number | null;
  readonly activeTerrainTiles: number | null;
  readonly drawCalls: number | null;
  readonly triangles: number | null;
  readonly vramEstBytes: number | null;
  readonly worldgenInFlight: number | null;
  readonly tileUploads: number;
}

export interface PerfHitchSample {
  readonly frameIdx: number;
  readonly dtMs: number;
  readonly tRelMs: number;
  readonly longTaskMs?: number;
  readonly renderCpuMs?: number;
  readonly gpuFrameMs?: number;
  readonly dynresScale?: number;
  readonly tileUploads?: number;
}

export type PerfBottleneck = 'gpu' | 'render-cpu' | 'main-thread' | 'balanced';

export interface PerfDiagnosis {
  readonly bottleneck: PerfBottleneck;
  readonly topPasses: readonly string[];
  readonly signals: readonly string[];
}

export interface PerfSnapshotEnvironmentInput {
  readonly buildSha?: string;
  readonly flags?: readonly string[];
  readonly qualityTier?: Quality;
  readonly canvasWidth?: number;
  readonly canvasHeight?: number;
  readonly dpr?: number;
  readonly renderWidth?: number | null;
  readonly renderHeight?: number | null;
  readonly crossOriginIsolated?: boolean;
  readonly isFallbackAdapter?: boolean;
  readonly hasShaderF16?: boolean;
  readonly hasTimestampQuery?: boolean;
}

export interface PerfSnapshotSceneInput {
  readonly ringClass?: RingClass | null;
  readonly cameraMode?: PerfCameraMode | null;
  readonly altitudeM?: number | null;
  readonly speedMps?: number | null;
  readonly sunElevationDeg?: number | null;
  readonly timeOfDay?: number | null;
}

export interface PerfProfilerSnapshot {
  readonly tsIso: string;
  readonly ring: string;
  readonly sampleCount: number;
  readonly capacity: number;
  /** True throughput FPS derived from `meanMs` (`1000 / meanMs`), avoiding VSync median distortion. */
  readonly fpsEst: number;
  readonly fpsMean: number;
  readonly fpsMedian: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly meanMs: number;
  readonly worstMs: number;
  readonly hitchCount: number;
  readonly hitchThresholdMs: number;
  readonly longTaskCount: number;
  readonly renderCpuP50Ms: number | null;
  readonly renderCpuP95Ms: number | null;
  readonly gpuFrameP50Ms: number | null;
  readonly gpuFrameP95Ms: number | null;
  readonly gpuWallP50Ms: number | null;
  readonly gpuWallP95Ms: number | null;
  readonly gpuTimerSkipped: number;
  readonly gpuSumP50Ms: number;
  readonly gpuSumP95Ms: number;
  readonly passes: readonly GpuPassSummary[];
  readonly inactivePasses?: readonly GpuPassSummary[];
  readonly sparklineMs: readonly number[];
  readonly recentHitches: readonly PerfHitchSample[];
  readonly diagnosis: PerfDiagnosis;
  readonly environment: PerfEnvironmentInfo;
  readonly scene: PerfSceneWorkloadInfo;
  readonly device?: PerfDeviceInfo;
}

interface TrackedGpuPass {
  summary: GpuPassSummary;
  lastSeenEpoch: number;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
}

function round3(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function round4(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 10000) / 10000;
  return r === 0 ? 0 : r;
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

function finiteNonNeg(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function finitePos(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function percentileSorted(sorted: readonly number[], p: number): number {
  const len = sorted.length;
  if (len === 0) return 0;
  const idx = Math.min(len - 1, Math.max(0, Math.ceil(len * p) - 1));
  return sorted[idx] ?? 0;
}

function estimateRefreshRateHz(sortedFrames: readonly number[]): number | null {
  if (sortedFrames.length < 10) return null;
  const baseMs = percentileSorted(sortedFrames, 0.1);
  if (!Number.isFinite(baseMs) || baseMs <= 1) return null;
  const rawHz = 1000 / baseMs;
  if (!Number.isFinite(rawHz) || rawHz < 24 || rawHz > 300) return null;
  for (const std of STANDARD_REFRESH_RATES_HZ) {
    if (Math.abs(rawHz - std) / std <= 0.06) return std;
  }
  return round2(Math.min(240, rawHz));
}

function sortPassesDescending(list: GpuPassSummary[]): GpuPassSummary[] {
  return list.sort((a, b) => b.p50Ms - a.p50Ms || (a.pass < b.pass ? -1 : 1));
}

function computeDiagnosis(input: {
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
}): PerfDiagnosis {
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
      (input.p95Ms > PERF_HITCH_THRESHOLD_MS || input.meanMs > 18) &&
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

/**
 * Fixed-capacity 300-frame ring buffer + live `@arcward/obs` `gpu.*`, `gpu.frame`,
 * `render.gpu_span`, `render.frame`, dynres, pacing, and workload aggregator.
 * Zero external dependencies beyond `@arcward/core` types & local helpers, safe in Node and Chromium.
 */
export class FrameProfilerRing {
  readonly #frames = new Float64Array(PERF_RING_CAPACITY);
  readonly #sortScratch: number[] = [];
  readonly #gpuPasses = new Map<string, TrackedGpuPass>();
  readonly #epochMetrics = new Set<string>();
  readonly #recentHitches: PerfHitchSample[] = [];
  #head = 0;
  #count = 0;
  #frameCounter = 0;
  #elapsedMs = 0;
  #firstFrameNowMs: number | null = null;
  #longTaskCount = 0;
  #pendingLongTaskMs = 0;
  #pendingTileUploads = 0;
  #renderCpuP50Ms: number | null = null;
  #renderCpuP95Ms: number | null = null;
  #gpuFrameP50Ms: number | null = null;
  #gpuFrameP95Ms: number | null = null;
  #gpuWallP50Ms: number | null = null;
  #gpuWallP95Ms: number | null = null;
  #gpuTimerSkipped = 0;
  #gpuFlushEpoch = 0;
  #lastGpuFlushT: number | null = null;
  #outputSize: { width: number; height: number } | null = null;
  #dynresScale: number | null = null;
  #dynresAtFloor = false;
  #dynresSteps = 0;
  #pacingRefreshHz: number | null = null;
  #terrainResidentTiles: number | null = null;
  #terrainDrawnTiles: number | null = null;
  #drawCalls: number | null = null;
  #triangles: number | null = null;
  #vramEstBytes: number | null = null;
  #terrainQueued: number | null = null;
  #treesQueued: number | null = null;
  #tileUploads = 0;
  #deviceState: LiveAppDeviceState = {};

  /**
   * Records one rAF frame delta in ms (ignores non-finite, <= 0, or > 1000 ms background jumps).
   * Optional `nowMs` anchors relative timestamps on correlated hitch records.
   */
  pushFrame(dtMs: number, nowMs?: number): boolean {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > MAX_PLAUSIBLE_FRAME_MS) return false;
    this.#frames[this.#head] = dtMs;
    this.#head = (this.#head + 1) % PERF_RING_CAPACITY;
    if (this.#count < PERF_RING_CAPACITY) this.#count++;
    const frameIdx = this.#frameCounter++;

    let tRelMs: number;
    if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
      if (this.#firstFrameNowMs === null) this.#firstFrameNowMs = nowMs - dtMs;
      tRelMs = Math.max(0, nowMs - this.#firstFrameNowMs);
      this.#elapsedMs = tRelMs;
    } else {
      this.#elapsedMs += dtMs;
      tRelMs = this.#elapsedMs;
    }

    const longTaskMs = this.#pendingLongTaskMs;
    const tileUploads = this.#pendingTileUploads;
    this.#pendingLongTaskMs = 0;
    this.#pendingTileUploads = 0;

    if (dtMs > PERF_HITCH_THRESHOLD_MS) {
      const renderCpuMs = this.#renderCpuP95Ms ?? this.#renderCpuP50Ms;
      const gpuFrameMs = this.#gpuFrameP95Ms ?? this.#gpuFrameP50Ms;
      const sample: PerfHitchSample = {
        frameIdx,
        dtMs: round2(dtMs),
        tRelMs: round2(tRelMs),
        ...(longTaskMs > 0 ? { longTaskMs: round2(longTaskMs) } : {}),
        ...(renderCpuMs !== null ? { renderCpuMs: round2(renderCpuMs) } : {}),
        ...(gpuFrameMs !== null ? { gpuFrameMs: round2(gpuFrameMs) } : {}),
        ...(this.#dynresScale !== null ? { dynresScale: round3(this.#dynresScale) } : {}),
        ...(tileUploads > 0 ? { tileUploads } : {}),
      };
      if (this.#recentHitches.length >= MAX_RECENT_HITCHES) {
        this.#recentHitches.shift();
      }
      this.#recentHitches.push(sample);
    }
    return true;
  }

  /** Records a browser `longtask` entry (PerformanceObserver fallback). */
  recordLongTask(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    this.#longTaskCount++;
    this.#pendingLongTaskMs += durationMs;
  }

  #advanceGpuEpochFor(name: string, rawT: unknown): number {
    const t = typeof rawT === 'number' && Number.isFinite(rawT) ? rawT : null;
    if (t !== null) {
      if (this.#lastGpuFlushT === null) {
        this.#gpuFlushEpoch = 1;
        this.#lastGpuFlushT = t;
        this.#epochMetrics.clear();
      } else if (t > this.#lastGpuFlushT) {
        this.#gpuFlushEpoch++;
        this.#lastGpuFlushT = t;
        this.#epochMetrics.clear();
      } else if (t < this.#lastGpuFlushT) {
        return Math.max(0, this.#gpuFlushEpoch - 1);
      } else if (this.#epochMetrics.has(name)) {
        this.#gpuFlushEpoch++;
        this.#epochMetrics.clear();
      }
    } else if (this.#gpuFlushEpoch === 0 || this.#epochMetrics.has(name)) {
      this.#gpuFlushEpoch++;
      this.#epochMetrics.clear();
    }
    this.#epochMetrics.add(name);
    return this.#gpuFlushEpoch;
  }

  /**
   * Ingests `@arcward/obs` histograms (`gpu.*`, `gpu.frame`, `render.gpu_span`, `render.frame`),
   * counters/gauges (`gpu.timer.skipped`, `tiles.*`, `mem.gpu.est`, `render.draws`,
   * `render.triangles`, `render.terrain.drawn`), and events (`render.size`, `render.dynres`,
   * `render.tier-heavy`, `render.pacing`, `render.adapter`, `gpu`).
   */
  recordObsRecord(rec: ObsRecord): void {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return;
    const obj = rec as unknown as Record<string, unknown>;
    const kind = ownProp<unknown>(obj, 'k');
    const name = ownProp<unknown>(obj, 'n');
    if (typeof name !== 'string') return;

    if (kind === 'event') {
      const data = ownProp<unknown>(obj, 'd');
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      const d = data as Record<string, unknown>;
      if (name === 'render.size') {
        const iw = finitePos(ownProp<unknown>(d, 'iw'));
        const ih = finitePos(ownProp<unknown>(d, 'ih'));
        const ow = finitePos(ownProp<unknown>(d, 'ow'));
        const oh = finitePos(ownProp<unknown>(d, 'oh'));
        if (ow !== null && oh !== null) {
          this.#outputSize = { width: Math.round(ow), height: Math.round(oh) };
        }
        if (iw !== null && ih !== null) {
          this.#deviceState.renderSize = {
            width: Math.round(iw),
            height: Math.round(ih),
            capPixels: ownProp<unknown>(d, 'cap') !== false,
          };
          if (ow !== null && ow > 0 && this.#dynresScale === null) {
            this.#dynresScale = round3(Math.min(1, iw / ow));
          }
        }
      } else if (name === 'render.dynres') {
        const to = finitePos(ownProp<unknown>(d, 'to'));
        const from = finitePos(ownProp<unknown>(d, 'from'));
        if (to !== null) {
          this.#dynresScale = round3(to);
          if (from !== null && to > from) {
            this.#dynresAtFloor = false;
          }
        }
        this.#dynresSteps++;
      } else if (name === 'render.tier-heavy') {
        this.#dynresAtFloor = true;
        const scale = finitePos(ownProp<unknown>(d, 'scale'));
        if (scale !== null) this.#dynresScale = round3(scale);
      } else if (name === 'render.pacing') {
        const refreshMs = finitePos(ownProp<unknown>(d, 'refreshMs'));
        if (refreshMs !== null && refreshMs >= 2 && refreshMs <= 100) {
          this.#pacingRefreshHz = round2(1000 / refreshMs);
        }
      } else if (name === 'render.adapter') {
        const isFallback = ownProp<unknown>(d, 'isFallbackAdapter');
        const hasF16 = ownProp<unknown>(d, 'hasShaderF16');
        const hasTs = ownProp<unknown>(d, 'hasTimestampQuery');
        if (typeof isFallback === 'boolean') this.#deviceState.isFallbackAdapter = isFallback;
        if (typeof hasF16 === 'boolean') this.#deviceState.hasShaderF16 = hasF16;
        if (typeof hasTs === 'boolean') this.#deviceState.hasTimestampQuery = hasTs;
      } else if (name === 'gpu') {
        this.#deviceState.adapter = parsePerfAdapterSummary(d);
        const featuresRaw = ownProp<unknown>(d, 'features');
        if (typeof featuresRaw === 'string') {
          const list = featuresRaw
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.length > 0);
          this.#deviceState.features = list;
          this.#deviceState.hasShaderF16 = list.includes('shader-f16');
          if (list.includes('timestamp-query')) this.#deviceState.hasTimestampQuery = true;
        }
        const tsRaw = ownProp<unknown>(d, 'timestamps');
        if (typeof tsRaw === 'boolean') this.#deviceState.hasTimestampQuery = tsRaw;
        const fbRaw = ownProp<unknown>(d, 'isFallbackAdapter');
        if (typeof fbRaw === 'boolean') this.#deviceState.isFallbackAdapter = fbRaw;
      }
      return;
    }

    if (kind === 'count') {
      const v = finiteNonNeg(ownProp<unknown>(obj, 'v'));
      if (v === null) return;
      if (name === 'gpu.timer.skipped') {
        this.#gpuTimerSkipped += Math.round(v);
      } else if (name === 'tiles.resident') {
        this.#terrainResidentTiles = Math.round(v);
      } else if (name === 'render.terrain.drawn') {
        this.#terrainDrawnTiles = Math.round(v);
      } else if (name === 'render.draws') {
        this.#drawCalls = Math.round(v);
      } else if (name === 'render.triangles') {
        this.#triangles = Math.round(v);
      } else if (name === 'mem.gpu.est') {
        this.#vramEstBytes = Math.round(v);
      } else if (name === 'tiles.queued') {
        this.#terrainQueued = Math.round(v);
      } else if (name === 'tiles.trees.queued') {
        this.#treesQueued = Math.round(v);
      } else if (name === 'tiles.uploaded' || name === 'tiles.trees.uploaded') {
        const inc = Math.round(v);
        this.#tileUploads += inc;
        this.#pendingTileUploads += inc;
      }
      return;
    }

    if (kind !== 'hist') return;
    const p50 = finiteNonNeg(ownProp<unknown>(obj, 'p50'));
    const p95 = finiteNonNeg(ownProp<unknown>(obj, 'p95'));
    if (p50 === null || p95 === null) return;

    if (name === 'render.frame') {
      this.#renderCpuP50Ms = p50;
      this.#renderCpuP95Ms = p95;
      return;
    }

    if (name === GPU_FRAME_METRIC) {
      this.#advanceGpuEpochFor(name, ownProp<unknown>(obj, 't'));
      this.#gpuFrameP50Ms = p50;
      this.#gpuFrameP95Ms = p95;
      return;
    }

    if (name === GPU_SPAN_METRIC) {
      this.#advanceGpuEpochFor(name, ownProp<unknown>(obj, 't'));
      this.#gpuWallP50Ms = p50;
      this.#gpuWallP95Ms = p95;
      return;
    }

    if (name.startsWith('gpu.')) {
      const pass = name.slice(4);
      if (
        !pass ||
        pass === 'frame' ||
        pass === 'tick' ||
        pass === 'span' ||
        pass.length > MAX_PERF_PASS_NAME_CHARS
      ) {
        return;
      }
      const epoch = this.#advanceGpuEpochFor(name, ownProp<unknown>(obj, 't'));
      if (!this.#gpuPasses.has(pass) && this.#gpuPasses.size >= MAX_PERF_GPU_PASSES) {
        // Evict one stale pass before enforcing the hard cap.
        let evicted = false;
        for (const [oldName, entry] of this.#gpuPasses) {
          if (entry.lastSeenEpoch < this.#gpuFlushEpoch) {
            this.#gpuPasses.delete(oldName);
            evicted = true;
            break;
          }
        }
        if (!evicted) return;
      }
      const rawCount = ownProp<unknown>(obj, 'count');
      this.#gpuPasses.set(pass, {
        summary: {
          pass,
          p50Ms: round2(p50),
          p95Ms: round2(p95),
          count:
            typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
              ? rawCount
              : 0,
        },
        lastSeenEpoch: epoch,
      });
    }
  }

  /** Returns any `render.size`, `render.adapter`, or `gpu` obs overrides collected by this ring. */
  deviceOverrides(): LiveAppDeviceState {
    return {
      ...(this.#deviceState.adapter ? { adapter: this.#deviceState.adapter } : {}),
      ...(this.#deviceState.renderSize ? { renderSize: this.#deviceState.renderSize } : {}),
      ...(this.#deviceState.features ? { features: this.#deviceState.features } : {}),
      ...(this.#deviceState.isFallbackAdapter !== undefined
        ? { isFallbackAdapter: this.#deviceState.isFallbackAdapter }
        : {}),
      ...(this.#deviceState.hasShaderF16 !== undefined
        ? { hasShaderF16: this.#deviceState.hasShaderF16 }
        : {}),
      ...(this.#deviceState.hasTimestampQuery !== undefined
        ? { hasTimestampQuery: this.#deviceState.hasTimestampQuery }
        : {}),
    };
  }

  /** Clears all frame samples, GPU pass snapshots, hitches, and counters. */
  reset(): void {
    this.#frames.fill(0);
    this.#head = 0;
    this.#count = 0;
    this.#frameCounter = 0;
    this.#elapsedMs = 0;
    this.#firstFrameNowMs = null;
    this.#longTaskCount = 0;
    this.#pendingLongTaskMs = 0;
    this.#pendingTileUploads = 0;
    this.#renderCpuP50Ms = null;
    this.#renderCpuP95Ms = null;
    this.#gpuFrameP50Ms = null;
    this.#gpuFrameP95Ms = null;
    this.#gpuWallP50Ms = null;
    this.#gpuWallP95Ms = null;
    this.#gpuTimerSkipped = 0;
    this.#gpuFlushEpoch = 0;
    this.#lastGpuFlushT = null;
    this.#epochMetrics.clear();
    this.#gpuPasses.clear();
    this.#recentHitches.length = 0;
    this.#dynresSteps = 0;
    this.#tileUploads = 0;
  }

  /** Produces a deterministic snapshot sorted by descending active GPU pass p50. */
  snapshot(
    meta: {
      readonly ring?: string;
      readonly tsIso?: string;
      readonly device?: PerfDeviceInfo;
      readonly environment?: PerfSnapshotEnvironmentInput;
      readonly scene?: PerfSnapshotSceneInput;
    } = {},
  ): PerfProfilerSnapshot {
    const safeMeta =
      meta && typeof meta === 'object' && !Array.isArray(meta)
        ? (meta as Record<string, unknown>)
        : {};
    const rawTsIso = ownProp<unknown>(safeMeta, 'tsIso');
    const rawRing = ownProp<unknown>(safeMeta, 'ring');
    const ringName = typeof rawRing === 'string' && rawRing.length > 0 ? rawRing : 'unknown';

    const count = this.#count;
    const sorted = this.#sortScratch;
    sorted.length = count;

    let sum = 0;
    let worst = 0;
    let hitches = 0;
    const startIdx = (this.#head - count + PERF_RING_CAPACITY) % PERF_RING_CAPACITY;
    for (let i = 0; i < count; i++) {
      const v = this.#frames[(startIdx + i) % PERF_RING_CAPACITY] ?? 0;
      sorted[i] = v;
      sum += v;
      if (v > worst) worst = v;
      if (v > PERF_HITCH_THRESHOLD_MS) hitches++;
    }
    sorted.sort((a, b) => a - b);

    const p50 = percentileSorted(sorted, 0.5);
    const p95 = percentileSorted(sorted, 0.95);
    const p99 = percentileSorted(sorted, 0.99);
    const mean = count > 0 ? sum / count : 0;
    const fpsMeanRaw = mean > 0.1 ? Math.min(240, 1000 / mean) : 0;
    const fpsMedianRaw = p50 > 0.1 ? Math.min(240, 1000 / p50) : 0;

    // Extract chronological last SPARKLINE_POINTS samples for sparkline plotting.
    const sparkCount = Math.min(count, SPARKLINE_POINTS);
    const sparkStart = (this.#head - sparkCount + PERF_RING_CAPACITY) % PERF_RING_CAPACITY;
    const sparklineMs: number[] = new Array(sparkCount);
    for (let i = 0; i < sparkCount; i++) {
      sparklineMs[i] = round2(this.#frames[(sparkStart + i) % PERF_RING_CAPACITY] ?? 0);
    }

    const activePasses: GpuPassSummary[] = [];
    const inactivePasses: GpuPassSummary[] = [];
    for (const entry of this.#gpuPasses.values()) {
      if (this.#gpuFlushEpoch === 0 || entry.lastSeenEpoch >= this.#gpuFlushEpoch) {
        activePasses.push(entry.summary);
      } else {
        inactivePasses.push(entry.summary);
      }
    }
    sortPassesDescending(activePasses);
    sortPassesDescending(inactivePasses);

    let gpuSumP50 = 0;
    let gpuSumP95 = 0;
    for (const p of activePasses) {
      gpuSumP50 += p.p50Ms;
      gpuSumP95 += p.p95Ms;
    }

    const rawDevice = ownProp<PerfDeviceInfo | undefined>(safeMeta, 'device');
    const rawEnv = ownProp<PerfSnapshotEnvironmentInput | undefined>(safeMeta, 'environment');
    const rawScene = ownProp<PerfSnapshotSceneInput | undefined>(safeMeta, 'scene');

    const qualityTier: Quality = rawEnv?.qualityTier ?? rawDevice?.quality ?? 'high';
    const canvasWidth =
      rawEnv?.canvasWidth ?? rawDevice?.backingSize.width ?? this.#outputSize?.width ?? 0;
    const canvasHeight =
      rawEnv?.canvasHeight ?? rawDevice?.backingSize.height ?? this.#outputSize?.height ?? 0;
    const dpr = round2(rawEnv?.dpr ?? rawDevice?.backingSize.dpr ?? 1);
    const renderWidth =
      rawEnv?.renderWidth !== undefined
        ? rawEnv.renderWidth
        : (rawDevice?.internalSize?.width ?? this.#deviceState.renderSize?.width ?? null);
    const renderHeight =
      rawEnv?.renderHeight !== undefined
        ? rawEnv.renderHeight
        : (rawDevice?.internalSize?.height ?? this.#deviceState.renderSize?.height ?? null);

    let dynresScale = this.#dynresScale;
    if (dynresScale === null && renderWidth !== null && renderWidth > 0 && canvasWidth > 0) {
      dynresScale = round3(Math.min(1, renderWidth / canvasWidth));
    }

    const adapterSummary = rawDevice?.adapter ?? this.#deviceState.adapter;
    const explicitFallback =
      rawEnv?.isFallbackAdapter !== undefined
        ? rawEnv.isFallbackAdapter
        : this.#deviceState.isFallbackAdapter;
    const isFallbackAdapter = isFallbackAdapterSummary(adapterSummary, explicitFallback);
    const hasShaderF16 = rawEnv?.hasShaderF16 ?? this.#deviceState.hasShaderF16 ?? false;
    const hasTimestampQuery =
      rawEnv?.hasTimestampQuery ??
      this.#deviceState.hasTimestampQuery ??
      (this.#gpuFrameP50Ms !== null || activePasses.length > 0);
    const refreshRateEstHz = this.#pacingRefreshHz ?? estimateRefreshRateHz(sorted);

    const buildInfo = resolveWebBuildInfo();
    const buildSha =
      typeof rawEnv?.buildSha === 'string' && rawEnv.buildSha.length > 0
        ? rawEnv.buildSha
        : buildInfo.commit || buildInfo.shortCommit || buildInfo.buildId;

    const environment: PerfEnvironmentInfo = {
      buildSha,
      flags: Array.isArray(rawEnv?.flags) ? [...rawEnv.flags] : [],
      qualityTier,
      canvasWidth,
      canvasHeight,
      dpr,
      renderWidth,
      renderHeight,
      dynresScale,
      dynresAtFloor: this.#dynresAtFloor,
      dynresSteps: this.#dynresSteps,
      refreshRateEstHz,
      gpuAdapter: {
        vendor: adapterSummary?.vendor ?? '',
        architecture: adapterSummary?.architecture ?? '',
        description: adapterSummary?.description ?? '',
        isFallbackAdapter,
      },
      crossOriginIsolated: rawEnv?.crossOriginIsolated ?? Boolean(globalThis.crossOriginIsolated),
      hasShaderF16,
      hasTimestampQuery,
    };

    const worldgenInFlight =
      this.#terrainQueued !== null || this.#treesQueued !== null
        ? (this.#terrainQueued ?? 0) + (this.#treesQueued ?? 0)
        : null;
    const scene: PerfSceneWorkloadInfo = {
      ring: ringName,
      ringClass: rawScene?.ringClass ?? null,
      cameraMode: rawScene?.cameraMode ?? null,
      altitudeM:
        typeof rawScene?.altitudeM === 'number' && Number.isFinite(rawScene.altitudeM)
          ? round2(rawScene.altitudeM)
          : null,
      speedMps:
        typeof rawScene?.speedMps === 'number' && Number.isFinite(rawScene.speedMps)
          ? round2(rawScene.speedMps)
          : null,
      sunElevationDeg:
        typeof rawScene?.sunElevationDeg === 'number' && Number.isFinite(rawScene.sunElevationDeg)
          ? round2(rawScene.sunElevationDeg)
          : null,
      timeOfDay:
        typeof rawScene?.timeOfDay === 'number' && Number.isFinite(rawScene.timeOfDay)
          ? round4(rawScene.timeOfDay)
          : null,
      activeTerrainTiles: this.#terrainDrawnTiles ?? this.#terrainResidentTiles,
      drawCalls: this.#drawCalls,
      triangles: this.#triangles,
      vramEstBytes: this.#vramEstBytes,
      worldgenInFlight,
      tileUploads: this.#tileUploads,
    };

    const gpuFrameP50Ms = this.#gpuFrameP50Ms !== null ? round2(this.#gpuFrameP50Ms) : null;
    const gpuFrameP95Ms = this.#gpuFrameP95Ms !== null ? round2(this.#gpuFrameP95Ms) : null;
    const gpuWallP50Ms = this.#gpuWallP50Ms !== null ? round2(this.#gpuWallP50Ms) : null;
    const gpuWallP95Ms = this.#gpuWallP95Ms !== null ? round2(this.#gpuWallP95Ms) : null;
    const renderCpuP50Ms = this.#renderCpuP50Ms !== null ? round2(this.#renderCpuP50Ms) : null;
    const renderCpuP95Ms = this.#renderCpuP95Ms !== null ? round2(this.#renderCpuP95Ms) : null;

    const diagnosis = computeDiagnosis({
      sampleCount: count,
      p50Ms: p50,
      p95Ms: p95,
      meanMs: mean,
      fpsMean: fpsMeanRaw,
      fpsMedian: fpsMedianRaw,
      hitchCount: hitches,
      longTaskCount: this.#longTaskCount,
      renderCpuP50Ms,
      renderCpuP95Ms,
      gpuFrameP50Ms,
      gpuFrameP95Ms,
      gpuWallP50Ms,
      gpuWallP95Ms,
      gpuSumP50Ms: gpuSumP50,
      gpuSumP95Ms: gpuSumP95,
      gpuTimerSkipped: this.#gpuTimerSkipped,
      dynresAtFloor: this.#dynresAtFloor,
      isFallbackAdapter,
      qualityTier,
      activePasses,
    });

    return {
      tsIso:
        typeof rawTsIso === 'string' && rawTsIso.length > 0 ? rawTsIso : new Date().toISOString(),
      ring: ringName,
      sampleCount: count,
      capacity: PERF_RING_CAPACITY,
      fpsEst: round2(fpsMeanRaw),
      fpsMean: round2(fpsMeanRaw),
      fpsMedian: round2(fpsMedianRaw),
      p50Ms: round2(p50),
      p95Ms: round2(p95),
      p99Ms: round2(p99),
      meanMs: round2(mean),
      worstMs: round2(worst),
      hitchCount: hitches,
      hitchThresholdMs: PERF_HITCH_THRESHOLD_MS,
      longTaskCount: this.#longTaskCount,
      renderCpuP50Ms,
      renderCpuP95Ms,
      gpuFrameP50Ms,
      gpuFrameP95Ms,
      gpuWallP50Ms,
      gpuWallP95Ms,
      gpuTimerSkipped: this.#gpuTimerSkipped,
      gpuSumP50Ms: round2(gpuSumP50),
      gpuSumP95Ms: round2(gpuSumP95),
      passes: activePasses,
      ...(inactivePasses.length > 0 ? { inactivePasses } : {}),
      sparklineMs,
      recentHitches: this.#recentHitches.slice(),
      diagnosis,
      environment,
      scene,
      ...(rawDevice ? { device: rawDevice } : {}),
    };
  }
}

/** Formats a `PerfProfilerSnapshot` as pretty JSON for one-click clipboard copy. */
export function formatPerfSnapshotJson(snap: PerfProfilerSnapshot): string {
  return JSON.stringify(snap, null, 2);
}

/** Builds SVG polyline `points` attribute string for `sparklineMs` inside `(width x height)`. */
export function buildSparklinePoints(
  samples: readonly number[],
  width: number,
  height: number,
  maxMs = 33.4,
): string {
  if (!Array.isArray(samples)) return '';
  const n = samples.length;
  if (
    n === 0 ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(maxMs) ||
    maxMs <= 0
  ) {
    return '';
  }
  if (n === 1) {
    const raw = samples[0];
    const safeVal =
      typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(maxMs, raw)) : 0;
    const y = Math.max(1, Math.min(height - 1, height - (safeVal / maxMs) * height));
    return `0,${y.toFixed(1)} ${width.toFixed(1)},${y.toFixed(1)}`;
  }
  const parts: string[] = new Array(n);
  const stepX = width / (n - 1);
  for (let i = 0; i < n; i++) {
    const x = i * stepX;
    const raw = samples[i];
    const clamped =
      typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(maxMs, raw)) : 0;
    const y = Math.max(1, Math.min(height - 1, height - (clamped / maxMs) * height));
    parts[i] = `${x.toFixed(1)},${y.toFixed(1)}`;
  }
  return parts.join(' ');
}
