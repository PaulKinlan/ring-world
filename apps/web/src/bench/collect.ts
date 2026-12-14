import {
  FRAME_INTERVAL_METRIC,
  GPU_FRAME_METRIC,
  GPU_SPAN_METRIC,
  type ObsContext,
  type ObsRecord,
  type Quality,
} from '@arcward/core';
import type { Sink } from '@arcward/obs';
import {
  COALESCED_GPU_PASSES_EVENT,
  type CoalescedGpuGroups,
  cloneCoalescedGroups,
  parseCoalescedGpuEvent,
} from '../shared/coalesced-gpu.ts';
import type {
  BenchAdapterInfo,
  BenchHistSummary,
  BenchRenderSizeSummary,
  BenchResult,
} from './types.ts';

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|microsoft basic render|software|subzero|cpu/i;
export const MAX_BENCH_ERRORS = 512;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

/** True when the reported adapter is a software/CPU rasteriser or unknown. */
export function isSoftwareAdapterInfo(adapter: BenchAdapterInfo): boolean {
  if (!adapter || typeof adapter !== 'object' || Array.isArray(adapter)) return true;
  const vendor = typeof adapter.vendor === 'string' ? adapter.vendor : '';
  const arch = typeof adapter.architecture === 'string' ? adapter.architecture : '';
  const desc = typeof adapter.description === 'string' ? adapter.description : '';
  const device = typeof adapter.device === 'string' ? adapter.device : '';
  const text = `${vendor} ${arch} ${desc} ${device}`.trim();
  if (!text || text === 'unknown') return true;
  return SOFTWARE_ADAPTER_RE.test(text);
}

interface HistWindow {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface HistBucket {
  thread: string;
  name: string;
  windows: HistWindow[];
}

function round3(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return normZero(Math.round(n * 1000) / 1000);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
}

/**
 * Count-weighted upper median across per-window p50s.
 * Because `@arcward/core`'s `ObsHist` carries per-window summaries rather than raw buckets,
 * using weighted median for p50 and worst-window max for p95/p99/max guarantees a slow
 * window is never averaged away and monotonicity (`p50 <= p95 <= p99 <= max`) always holds.
 */
function weightedMedianP50(windows: readonly HistWindow[]): number {
  const sorted = [...windows].sort((a, b) => a.p50 - b.p50);
  const total = sorted.reduce((acc, w) => acc + w.count, 0);
  if (total <= 0) return 0;
  // Upper weighted median: half-weight threshold so equal [1, 100] windows do not understate.
  const threshold = total / 2;
  let seen = 0;
  for (const w of sorted) {
    seen += w.count;
    if (seen > threshold) return w.p50;
  }
  return sorted[sorted.length - 1]?.p50 ?? 0;
}

function mergeHistWindows(windows: readonly HistWindow[]): BenchHistSummary {
  let count = 0;
  let p95 = 0;
  let p99 = 0;
  let max = 0;
  for (const w of windows) {
    count += w.count;
    if (w.p95 > p95) p95 = w.p95;
    if (w.p99 > p99) p99 = w.p99;
    if (w.max > max) max = w.max;
  }
  return {
    count,
    p50: round3(weightedMedianP50(windows)),
    p95: round3(p95),
    p99: round3(p99),
    max: round3(max),
  };
}

function summaryFromSamples(samples: readonly number[]): BenchHistSummary {
  const sorted = samples
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: round3(percentile(sorted, 0.5)),
    p95: round3(percentile(sorted, 0.95)),
    p99: round3(percentile(sorted, 0.99)),
    max: round3(sorted[sorted.length - 1] ?? 0),
  };
}

function isThreadMetric(name: string): boolean {
  return (
    // The interval between render-worker frames (#267) is the frame rate: whole-frame.
    name === FRAME_INTERVAL_METRIC ||
    name.endsWith('.frame') ||
    name.endsWith('.tick') ||
    name.endsWith('.tickMs') ||
    name === 'ui.update' ||
    name === 'journey.cold' ||
    name === 'journey.warm' ||
    name === 'main.loaf' ||
    name === 'main.longtask'
  );
}

function isPassMetric(name: string): boolean {
  return (
    (name.startsWith('gpu.') &&
      name !== GPU_FRAME_METRIC &&
      name !== 'gpu.tick' &&
      name.length > 4) ||
    (name.startsWith('render.') &&
      name !== 'render.frame' &&
      name !== FRAME_INTERVAL_METRIC &&
      name !== GPU_SPAN_METRIC &&
      name.length > 7)
  );
}

/**
 * Obs sink that collects histograms, spans, counters, GPU adapter info and errors
 * during a benchmark run.
 */
export class BenchCollector implements Sink {
  readonly name = 'bench';
  readonly #hists = new Map<string, HistBucket>();
  readonly #spans = new Map<string, { thread: string; name: string; values: number[] }>();
  readonly #counts = new Map<string, number>();
  readonly #errors: string[] = [];
  readonly #workerThreads = new Set<string>();
  readonly #histListeners = new Set<(thread: string) => void>();
  #adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  #timestamps = false;
  #firstFrameMs: number | null = null;
  #renderSize: BenchRenderSizeSummary | undefined;
  #coalescedGpuPasses: CoalescedGpuGroups = {};

  /** Worker threads (non-main) that have delivered at least one record so far. */
  get workerThreads(): ReadonlySet<string> {
    return this.#workerThreads;
  }

  /** Subscribes to incoming histogram flushes by thread id; returns unsubscribe fn. */
  onHistFlush(fn: (thread: string) => void): () => void {
    this.#histListeners.add(fn);
    return () => this.#histListeners.delete(fn);
  }

  recordAdapter(info: Record<string, string>, features: readonly string[] = []): void {
    const safeInfo = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
    const vendor = ownProp(safeInfo, 'vendor');
    const architecture = ownProp(safeInfo, 'architecture');
    const description = ownProp(safeInfo, 'description');
    const device = ownProp(safeInfo, 'device');
    this.#adapter = {
      vendor: typeof vendor === 'string' ? vendor : '',
      architecture: typeof architecture === 'string' ? architecture : '',
      description: typeof description === 'string' ? description : '',
      ...(typeof device === 'string' && device.length > 0 ? { device } : {}),
    };
    if (Array.isArray(features) && features.includes('timestamp-query')) this.#timestamps = true;
  }

  recordFirstFrame(ms: number): void {
    if (this.#firstFrameMs === null && Number.isFinite(ms) && ms >= 0) {
      this.#firstFrameMs = round3(ms);
    }
  }

  /**
   * Drops the histograms, spans and counts gathered so far, keeping the adapter, first frame, render size, errors and the set of worker threads seen. Used when a benchmark path restarts so the result covers only the restarted run.
   */
  discardSamples(): void {
    this.#hists.clear();
    this.#spans.clear();
    this.#counts.clear();
  }

  recordError(message: string): void {
    if (typeof message !== 'string' || this.#errors.length >= MAX_BENCH_ERRORS) return;
    this.#errors.push(message);
  }

  write(records: ObsRecord[], _ctx: ObsContext): void {
    if (!Array.isArray(records)) return;
    for (const r of records) {
      if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.th !== 'string') continue;
      if (r.th !== 'main') this.#workerThreads.add(r.th);
      if (r.k === 'hist') {
        if (
          typeof r.n !== 'string' ||
          !Number.isFinite(r.count) ||
          r.count <= 0 ||
          !Number.isFinite(r.p50) ||
          !Number.isFinite(r.p95) ||
          !Number.isFinite(r.p99) ||
          !Number.isFinite(r.max)
        ) {
          continue;
        }
        const key = `${r.th}:${r.n}`;
        const win: HistWindow = {
          count: r.count,
          p50: r.p50,
          p95: r.p95,
          p99: r.p99,
          max: r.max,
        };
        const prev = this.#hists.get(key);
        if (prev) {
          prev.windows.push(win);
        } else {
          this.#hists.set(key, { thread: r.th, name: r.n, windows: [win] });
        }
        for (const fn of [...this.#histListeners]) {
          try {
            fn(r.th);
          } catch {
            // Isolate listener errors.
          }
        }
      } else if (r.k === 'span') {
        if (typeof r.n !== 'string' || !Number.isFinite(r.d)) continue;
        const key = `${r.th}:${r.n}`;
        let bucket = this.#spans.get(key);
        if (!bucket) {
          bucket = { thread: r.th, name: r.n, values: [] };
          this.#spans.set(key, bucket);
        }
        bucket.values.push(r.d);
      } else if (r.k === 'count') {
        if (typeof r.n !== 'string' || !Number.isFinite(r.v)) continue;
        const key = `${r.th}:${r.n}`;
        this.#counts.set(key, (this.#counts.get(key) ?? 0) + r.v);
      } else if (r.k === 'error') {
        this.recordError(`[${r.th}] ${String(r.msg ?? '')}`);
      } else if (r.k === 'event') {
        const ms = dField(r.d, 'ms');
        if (r.n === 'first-frame' && typeof ms === 'number') {
          this.recordFirstFrame(ms);
        } else if (r.n === 'gpu' && r.d && typeof r.d === 'object' && !Array.isArray(r.d)) {
          const vendor = dField(r.d, 'vendor');
          const architecture = dField(r.d, 'architecture');
          const description = dField(r.d, 'description');
          const device = dField(r.d, 'device');
          const timestamps = dField(r.d, 'timestamps');
          this.#adapter = {
            vendor: typeof vendor === 'string' ? vendor : this.#adapter.vendor,
            architecture:
              typeof architecture === 'string' ? architecture : this.#adapter.architecture,
            description: typeof description === 'string' ? description : this.#adapter.description,
            ...(typeof device === 'string' && device ? { device } : {}),
          };
          if (timestamps === true) this.#timestamps = true;
        } else if (r.n === 'render.fatal') {
          this.recordError(`[render] fatal: ${String(dField(r.d, 'reason'))}`);
        } else if (r.n === COALESCED_GPU_PASSES_EVENT) {
          const parsed = parseCoalescedGpuEvent(r.d);
          if (parsed !== undefined) this.#coalescedGpuPasses = parsed;
        } else if (r.n === 'render.size' && r.d && typeof r.d === 'object' && !Array.isArray(r.d)) {
          const ow = dField(r.d, 'ow');
          const oh = dField(r.d, 'oh');
          const iw = dField(r.d, 'iw');
          const ih = dField(r.d, 'ih');
          const cap = dField(r.d, 'cap');
          if (
            typeof ow === 'number' &&
            Number.isFinite(ow) &&
            typeof oh === 'number' &&
            Number.isFinite(oh) &&
            typeof iw === 'number' &&
            Number.isFinite(iw) &&
            typeof ih === 'number' &&
            Number.isFinite(ih)
          ) {
            const prev = this.#renderSize;
            this.#renderSize = {
              outputWidth: Math.round(ow),
              outputHeight: Math.round(oh),
              initialInternalWidth: prev ? prev.initialInternalWidth : Math.round(iw),
              initialInternalHeight: prev ? prev.initialInternalHeight : Math.round(ih),
              settledInternalWidth: Math.round(iw),
              settledInternalHeight: Math.round(ih),
              capPixels: cap !== false,
              changes: (prev?.changes ?? 0) + 1,
            };
          }
        }
      }
    }
  }

  summary(meta: {
    scene: string;
    address: string;
    quality: Quality;
    durationS: number;
    elapsedMs: number;
    fallbackGpuLabel?: string;
  }): BenchResult {
    const adapter: BenchAdapterInfo = { ...this.#adapter };
    if (!adapter.description && !adapter.vendor && meta.fallbackGpuLabel) {
      adapter.description = meta.fallbackGpuLabel;
    }

    const hists: Record<string, BenchHistSummary> = {};
    const threads: Record<string, BenchHistSummary> = {};
    const passes: Record<string, BenchHistSummary> = {};

    const addSummary = (thread: string, name: string, summary: BenchHistSummary): void => {
      const key = `${thread}:${name}`;
      hists[key] = summary;
      if (isPassMetric(name)) {
        passes[name] = summary;
      } else if (isThreadMetric(name)) {
        threads[name] = summary;
      }
    };

    for (const b of this.#hists.values()) {
      const nonEmpty = b.windows.filter((w) => w.count > 0);
      if (nonEmpty.length === 0) continue;
      addSummary(b.thread, b.name, mergeHistWindows(nonEmpty));
    }

    // For short runs that finish before a worker's 5 s histogram flush, fall back to spans.
    for (const [key, s] of this.#spans.entries()) {
      if (hists[key] || s.values.length === 0) continue;
      if (!isThreadMetric(s.name) && !isPassMetric(s.name)) continue;
      addSummary(s.thread, s.name, summaryFromSamples(s.values));
    }

    const counts: Record<string, number> = {};
    for (const [k, v] of [...this.#counts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      counts[k] = round3(v);
    }

    const isSoftware = isSoftwareAdapterInfo(adapter);
    let gpuSumP50 = 0;
    let gpuSumP95 = 0;
    let hasGpu = false;
    if (!isSoftware) {
      for (const [metric, summary] of Object.entries(passes)) {
        if (!metric.startsWith('gpu.')) continue;
        hasGpu = true;
        gpuSumP50 += summary.p50;
        gpuSumP95 += summary.p95;
      }
    }

    const coalescedGpuPasses = cloneCoalescedGroups(this.#coalescedGpuPasses);
    const hasCoalesced = Object.keys(coalescedGpuPasses).length > 0;

    return {
      scene: meta.scene,
      address: meta.address,
      quality: meta.quality,
      durationS: meta.durationS,
      elapsedMs: round3(meta.elapsedMs),
      firstFrameMs: this.#firstFrameMs,
      adapter,
      isSoftwareAdapter: isSoftware,
      timestamps: this.#timestamps,
      threads: sortRecord(threads),
      passes: sortRecord(passes),
      hists: sortRecord(hists),
      counts,
      errors: [...this.#errors],
      ...(hasGpu ? { gpuSumP50Ms: round3(gpuSumP50), gpuSumP95Ms: round3(gpuSumP95) } : {}),
      ...(this.#renderSize ? { renderSize: { ...this.#renderSize } } : {}),
      ...(hasCoalesced ? { coalescedGpuPasses } : {}),
    };
  }
}

function dField(d: Record<string, unknown> | undefined, key: string): unknown {
  return ownProp(d, key);
}

function sortRecord<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(rec).sort()) {
    out[k] = rec[k] as T;
  }
  return out;
}
