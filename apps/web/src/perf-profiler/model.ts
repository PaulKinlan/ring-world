// Pure rolling 300-frame ring buffer, percentile/hitch statistics, and @arcward/obs GPU pass
// aggregator for `?flags=perf-profiler` (`apps/web/src/perf-profiler/`).
import type { ObsRecord } from '@arcward/core';
import { type LiveAppDeviceState, type PerfDeviceInfo, parsePerfAdapterSummary } from './device.ts';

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
/** Upper sanity clamp ignoring tab-backgrounded rAF pauses (> 1 s). */
const MAX_PLAUSIBLE_FRAME_MS = 1_000;
const SPARKLINE_POINTS = 60;

export interface GpuPassSummary {
  readonly pass: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly count: number;
}

export interface PerfProfilerSnapshot {
  readonly tsIso: string;
  readonly ring: string;
  readonly sampleCount: number;
  readonly capacity: number;
  readonly fpsEst: number;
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
  readonly gpuSumP50Ms: number;
  readonly gpuSumP95Ms: number;
  readonly passes: readonly GpuPassSummary[];
  readonly sparklineMs: readonly number[];
  readonly device?: PerfDeviceInfo;
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 100) / 100;
  return r === 0 ? 0 : r;
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

function percentileSorted(sorted: readonly number[], p: number): number {
  const len = sorted.length;
  if (len === 0) return 0;
  const idx = Math.min(len - 1, Math.max(0, Math.ceil(len * p) - 1));
  return sorted[idx] ?? 0;
}

/**
 * Fixed-capacity 300-frame ring buffer + live `@arcward/obs` `gpu.*` & `render.frame` histogram
 * aggregator. Zero external dependencies, safe in Node and Chromium.
 */
export class FrameProfilerRing {
  readonly #frames = new Float64Array(PERF_RING_CAPACITY);
  readonly #sortScratch: number[] = [];
  readonly #gpuPasses = new Map<string, GpuPassSummary>();
  #head = 0;
  #count = 0;
  #longTaskCount = 0;
  #renderCpuP50Ms: number | null = null;
  #renderCpuP95Ms: number | null = null;
  #deviceState: LiveAppDeviceState = {};

  /** Records one rAF frame delta in ms (ignores non-finite, <= 0, or > 1000 ms background jumps). */
  pushFrame(dtMs: number): boolean {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > MAX_PLAUSIBLE_FRAME_MS) return false;
    this.#frames[this.#head] = dtMs;
    this.#head = (this.#head + 1) % PERF_RING_CAPACITY;
    if (this.#count < PERF_RING_CAPACITY) this.#count++;
    return true;
  }

  /** Records a browser `longtask` entry (PerformanceObserver fallback). */
  recordLongTask(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    this.#longTaskCount++;
  }

  /** Ingests `@arcward/obs` histogram (`gpu.*`, `render.frame`) and device (`render.size`, `gpu`) records. */
  recordObsRecord(rec: ObsRecord): void {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return;
    const obj = rec as unknown as Record<string, unknown>;
    const kind = ownProp<unknown>(obj, 'k');
    const name = ownProp<unknown>(obj, 'n');
    if (typeof name !== 'string') return;
    if (kind === 'event') {
      const data = ownProp<unknown>(obj, 'd');
      if (name === 'render.size' && data && typeof data === 'object' && !Array.isArray(data)) {
        const d = data as Record<string, unknown>;
        const iw = ownProp<unknown>(d, 'iw');
        const ih = ownProp<unknown>(d, 'ih');
        if (
          typeof iw === 'number' &&
          Number.isFinite(iw) &&
          iw > 0 &&
          typeof ih === 'number' &&
          Number.isFinite(ih) &&
          ih > 0
        ) {
          this.#deviceState.renderSize = {
            width: Math.round(iw),
            height: Math.round(ih),
            capPixels: ownProp<unknown>(d, 'cap') !== false,
          };
        }
      } else if (name === 'gpu' && data && typeof data === 'object' && !Array.isArray(data)) {
        this.#deviceState.adapter = parsePerfAdapterSummary(data);
      }
      return;
    }
    if (kind !== 'hist') return;
    const rawP50 = ownProp<unknown>(obj, 'p50');
    const rawP95 = ownProp<unknown>(obj, 'p95');
    const p50 =
      typeof rawP50 === 'number' && Number.isFinite(rawP50) && rawP50 >= 0 ? rawP50 : null;
    const p95 =
      typeof rawP95 === 'number' && Number.isFinite(rawP95) && rawP95 >= 0 ? rawP95 : null;
    if (p50 === null || p95 === null) return;

    if (name === 'render.frame') {
      this.#renderCpuP50Ms = p50;
      this.#renderCpuP95Ms = p95;
      return;
    }

    if (name.startsWith('gpu.')) {
      const pass = name.slice(4);
      if (!pass || pass.length > MAX_PERF_PASS_NAME_CHARS) return;
      if (!this.#gpuPasses.has(pass) && this.#gpuPasses.size >= MAX_PERF_GPU_PASSES) return;
      const rawCount = ownProp<unknown>(obj, 'count');
      this.#gpuPasses.set(pass, {
        pass,
        p50Ms: round2(p50),
        p95Ms: round2(p95),
        count:
          typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0 ? rawCount : 0,
      });
    }
  }

  /** Returns any `render.size` / `gpu` obs overrides collected by this ring. */
  deviceOverrides(): LiveAppDeviceState {
    return {
      ...(this.#deviceState.adapter ? { adapter: this.#deviceState.adapter } : {}),
      ...(this.#deviceState.renderSize ? { renderSize: this.#deviceState.renderSize } : {}),
    };
  }

  /** Clears all frame samples, GPU pass snapshots, and longtask counters. */
  reset(): void {
    this.#frames.fill(0);
    this.#head = 0;
    this.#count = 0;
    this.#longTaskCount = 0;
    this.#renderCpuP50Ms = null;
    this.#renderCpuP95Ms = null;
    this.#gpuPasses.clear();
  }

  /** Produces a deterministic snapshot sorted by descending GPU pass p50. */
  snapshot(
    meta: {
      readonly ring?: string;
      readonly tsIso?: string;
      readonly device?: PerfDeviceInfo;
    } = {},
  ): PerfProfilerSnapshot {
    const safeMeta =
      meta && typeof meta === 'object' && !Array.isArray(meta)
        ? (meta as Record<string, unknown>)
        : {};
    const rawTsIso = ownProp<unknown>(safeMeta, 'tsIso');
    const rawRing = ownProp<unknown>(safeMeta, 'ring');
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
    const fpsEst = p50 > 0.1 ? Math.min(240, 1000 / p50) : 0;

    // Extract chronological last SPARKLINE_POINTS samples for sparkline plotting.
    const sparkCount = Math.min(count, SPARKLINE_POINTS);
    const sparkStart = (this.#head - sparkCount + PERF_RING_CAPACITY) % PERF_RING_CAPACITY;
    const sparklineMs: number[] = new Array(sparkCount);
    for (let i = 0; i < sparkCount; i++) {
      sparklineMs[i] = round2(this.#frames[(sparkStart + i) % PERF_RING_CAPACITY] ?? 0);
    }

    const passes = [...this.#gpuPasses.values()].sort(
      (a, b) => b.p50Ms - a.p50Ms || (a.pass < b.pass ? -1 : 1),
    );
    let gpuSumP50 = 0;
    let gpuSumP95 = 0;
    for (const p of passes) {
      gpuSumP50 += p.p50Ms;
      gpuSumP95 += p.p95Ms;
    }

    const rawDevice = ownProp<PerfDeviceInfo | undefined>(safeMeta, 'device');
    return {
      tsIso:
        typeof rawTsIso === 'string' && rawTsIso.length > 0 ? rawTsIso : new Date().toISOString(),
      ring: typeof rawRing === 'string' && rawRing.length > 0 ? rawRing : 'unknown',
      sampleCount: count,
      capacity: PERF_RING_CAPACITY,
      fpsEst: round2(fpsEst),
      p50Ms: round2(p50),
      p95Ms: round2(p95),
      p99Ms: round2(p99),
      meanMs: round2(mean),
      worstMs: round2(worst),
      hitchCount: hitches,
      hitchThresholdMs: PERF_HITCH_THRESHOLD_MS,
      longTaskCount: this.#longTaskCount,
      renderCpuP50Ms: this.#renderCpuP50Ms !== null ? round2(this.#renderCpuP50Ms) : null,
      renderCpuP95Ms: this.#renderCpuP95Ms !== null ? round2(this.#renderCpuP95Ms) : null,
      gpuSumP50Ms: round2(gpuSumP50),
      gpuSumP95Ms: round2(gpuSumP95),
      passes,
      sparklineMs,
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
