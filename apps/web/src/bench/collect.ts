import type { ObsContext, ObsRecord, Quality } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import type { BenchAdapterInfo, BenchHistSummary, BenchResult } from './types.ts';

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|microsoft basic render|software|subzero|cpu/i;

/** True when the reported adapter is a software/CPU rasteriser or unknown. */
export function isSoftwareAdapterInfo(adapter: BenchAdapterInfo): boolean {
  const text =
    `${adapter.vendor} ${adapter.architecture} ${adapter.description} ${adapter.device ?? ''}`.trim();
  if (!text || text === 'unknown') return true;
  return SOFTWARE_ADAPTER_RE.test(text);
}

interface HistBucket {
  thread: string;
  name: string;
  count: number;
  p50Weighted: number;
  p95Weighted: number;
  p99Weighted: number;
  max: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
}

function summaryFromSamples(samples: readonly number[]): BenchHistSummary {
  const sorted = [...samples].sort((a, b) => a - b);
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
    name.endsWith('.frame') ||
    name.endsWith('.tick') ||
    name.endsWith('.tickMs') ||
    name === 'ui.update' ||
    name === 'main.loaf' ||
    name === 'main.longtask'
  );
}

function isPassMetric(name: string): boolean {
  return (
    (name.startsWith('gpu.') && name.length > 4) ||
    (name.startsWith('render.') && name !== 'render.frame' && name.length > 7)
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
  #adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  #timestamps = false;
  #firstFrameMs: number | null = null;

  recordAdapter(info: Record<string, string>, features: readonly string[] = []): void {
    this.#adapter = {
      vendor: info.vendor ?? '',
      architecture: info.architecture ?? '',
      description: info.description ?? '',
      ...(info.device ? { device: info.device } : {}),
    };
    if (features.includes('timestamp-query')) this.#timestamps = true;
  }

  recordFirstFrame(ms: number): void {
    if (this.#firstFrameMs === null) this.#firstFrameMs = round3(ms);
  }

  recordError(message: string): void {
    this.#errors.push(message);
  }

  write(records: ObsRecord[], _ctx: ObsContext): void {
    for (const r of records) {
      if (r.k === 'hist') {
        const key = `${r.th}:${r.n}`;
        const prev = this.#hists.get(key);
        if (prev) {
          prev.count += r.count;
          prev.p50Weighted += r.p50 * r.count;
          prev.p95Weighted += r.p95 * r.count;
          prev.p99Weighted += r.p99 * r.count;
          prev.max = Math.max(prev.max, r.max);
        } else {
          this.#hists.set(key, {
            thread: r.th,
            name: r.n,
            count: r.count,
            p50Weighted: r.p50 * r.count,
            p95Weighted: r.p95 * r.count,
            p99Weighted: r.p99 * r.count,
            max: r.max,
          });
        }
      } else if (r.k === 'span') {
        const key = `${r.th}:${r.n}`;
        let bucket = this.#spans.get(key);
        if (!bucket) {
          bucket = { thread: r.th, name: r.n, values: [] };
          this.#spans.set(key, bucket);
        }
        bucket.values.push(r.d);
      } else if (r.k === 'count') {
        const key = `${r.th}:${r.n}`;
        this.#counts.set(key, (this.#counts.get(key) ?? 0) + r.v);
      } else if (r.k === 'error') {
        this.#errors.push(`[${r.th}] ${r.msg}`);
      } else if (r.k === 'event') {
        if (r.n === 'first-frame' && typeof r.d?.ms === 'number') {
          this.recordFirstFrame(r.d.ms);
        } else if (r.n === 'gpu' && r.d) {
          const d = r.d;
          this.#adapter = {
            vendor: typeof d.vendor === 'string' ? d.vendor : this.#adapter.vendor,
            architecture:
              typeof d.architecture === 'string' ? d.architecture : this.#adapter.architecture,
            description:
              typeof d.description === 'string' ? d.description : this.#adapter.description,
            ...(typeof d.device === 'string' && d.device ? { device: d.device } : {}),
          };
          if (d.timestamps === true) this.#timestamps = true;
        } else if (r.n === 'render.fatal') {
          this.#errors.push(`[render] fatal: ${String(dField(r.d, 'reason'))}`);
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
      if (b.count <= 0) continue;
      addSummary(b.thread, b.name, {
        count: b.count,
        p50: round3(b.p50Weighted / b.count),
        p95: round3(b.p95Weighted / b.count),
        p99: round3(b.p99Weighted / b.count),
        max: round3(b.max),
      });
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

    return {
      scene: meta.scene,
      address: meta.address,
      quality: meta.quality,
      durationS: meta.durationS,
      elapsedMs: round3(meta.elapsedMs),
      firstFrameMs: this.#firstFrameMs,
      adapter,
      isSoftwareAdapter: isSoftwareAdapterInfo(adapter),
      timestamps: this.#timestamps,
      threads: sortRecord(threads),
      passes: sortRecord(passes),
      hists: sortRecord(hists),
      counts,
      errors: [...this.#errors],
    };
  }
}

function dField(d: Record<string, unknown> | undefined, key: string): unknown {
  return d ? d[key] : undefined;
}

function sortRecord<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(rec).sort()) {
    out[k] = rec[k] as T;
  }
  return out;
}
