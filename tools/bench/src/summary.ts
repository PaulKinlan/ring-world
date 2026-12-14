// Compact machine-readable benchmark summaries and baseline normalisation (#286).
import { formatAdapter, isSoftwareAdapter } from './compare.ts';
import type {
  AdapterInfo,
  BenchJsonSummary,
  BenchRunReport,
  CompactMetricSummary,
  CompareResult,
  HistSummary,
  SceneReport,
} from './types.ts';

/** Default viewport resolution recorded when callers omit an explicit viewport. */
export const DEFAULT_BENCH_RESOLUTION = '1920x1080';

/** Formats a Playwright viewport size as `<width>x<height>`, falling back to `1920x1080`. */
export function formatResolution(viewport?: { width: number; height: number }): string {
  if (
    viewport &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height) &&
    viewport.width > 0 &&
    viewport.height > 0
  ) {
    return `${Math.round(viewport.width)}x${Math.round(viewport.height)}`;
  }
  return DEFAULT_BENCH_RESOLUTION;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defineOwnProp<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function isFiniteHist(h: unknown): h is HistSummary {
  if (!isPlainRecord(h)) return false;
  return (
    typeof h.count === 'number' &&
    typeof h.p50 === 'number' &&
    typeof h.p95 === 'number' &&
    typeof h.p99 === 'number' &&
    typeof h.max === 'number' &&
    h.count > 0 &&
    Number.isFinite(h.count) &&
    Number.isFinite(h.p50) &&
    Number.isFinite(h.p95) &&
    Number.isFinite(h.p99) &&
    Number.isFinite(h.max)
  );
}

function isThreadMetricName(metric: string): boolean {
  return (
    metric === 'ui.update' ||
    metric === 'journey.cold' ||
    metric === 'journey.warm' ||
    metric === 'render.interval' ||
    metric.endsWith('.frame') ||
    metric.endsWith('.tick') ||
    metric.endsWith('.tickMs')
  );
}

/**
 * Builds the compact `{ commit, adapter, resolution, scenes }` JSON summary emitted alongside
 * `docs/log/gpu/YYYY-MM-DD-<task-id>.md` (and via `--summary-json`).
 *
 * Per decision `2026-12-08-rr4-real-gpu-checks`, `gpu.*` pass histograms are omitted for any
 * scene recorded on a software rasteriser so software numbers are never stored as perf figures.
 */
export function buildBenchSummary(opts: {
  commit: string;
  adapter: AdapterInfo;
  timestamps: boolean;
  timestamp: string;
  scenes: readonly SceneReport[];
  resolution?: string;
  taskId?: string;
  budgetsMs?: Readonly<Record<string, number>>;
}): BenchJsonSummary {
  const safeOpts = opts && typeof opts === 'object' ? opts : ({} as typeof opts);
  const scenes: Record<string, Record<string, CompactMetricSummary>> = {};
  let anySoftware = isSoftwareAdapter(safeOpts.adapter);
  const inputScenes = Array.isArray(safeOpts.scenes) ? safeOpts.scenes : [];
  const budgetsRecord = isPlainRecord(safeOpts.budgetsMs) ? safeOpts.budgetsMs : undefined;

  for (const s of inputScenes) {
    if (!s || typeof s !== 'object' || typeof s.scene !== 'string') continue;
    const sceneSw = s.isSoftwareAdapter || (s.adapter ? isSoftwareAdapter(s.adapter) : false);
    if (sceneSw) anySoftware = true;
    const metrics: Record<string, CompactMetricSummary> = {};
    const groups: Array<['thread' | 'pass', unknown]> = [
      ['thread', s.threads],
      ['pass', s.passes],
    ];
    for (const [group, map] of groups) {
      if (!isPlainRecord(map)) continue;
      for (const metric of Object.keys(map).sort()) {
        if (group === 'pass' && metric.startsWith('gpu.') && sceneSw) continue;
        const h = Object.hasOwn(map, metric) ? map[metric] : undefined;
        if (!isFiniteHist(h)) continue;
        if (Object.hasOwn(metrics, metric)) continue;
        const rawBudget =
          budgetsRecord && Object.hasOwn(budgetsRecord, metric) ? budgetsRecord[metric] : undefined;
        const budget =
          typeof rawBudget === 'number' && Number.isFinite(rawBudget) ? rawBudget : null;
        defineOwnProp(metrics, metric, {
          group,
          count: h.count,
          p50: h.p50,
          p95: h.p95,
          p99: h.p99,
          max: h.max,
          budget,
        });
      }
    }
    defineOwnProp(scenes, s.scene, metrics);
  }

  return {
    v: 1,
    commit: typeof safeOpts.commit === 'string' ? safeOpts.commit : '',
    adapter: formatAdapter(safeOpts.adapter),
    isSoftwareAdapter: anySoftware,
    resolution: safeOpts.resolution ?? DEFAULT_BENCH_RESOLUTION,
    timestamp: typeof safeOpts.timestamp === 'string' ? safeOpts.timestamp : '',
    ...(safeOpts.taskId ? { taskId: safeOpts.taskId } : {}),
    timestamps: Boolean(safeOpts.timestamps),
    scenes,
  };
}

/** True when `raw` matches the compact `BenchJsonSummary` shape (including minimal baselines). */
export function isBenchJsonSummary(raw: unknown): raw is BenchJsonSummary {
  return (
    isPlainRecord(raw) &&
    typeof raw.commit === 'string' &&
    typeof raw.adapter === 'string' &&
    isPlainRecord(raw.scenes)
  );
}

/**
 * Normalises either a full `BenchRunReport` or a compact `BenchJsonSummary` (such as
 * `docs/log/gpu/YYYY-MM-DD-<task-id>.json`) into a `BenchRunReport` suitable for `compareReports`.
 */
export function normalizeBaselineReport(raw: unknown, sourceLabel: string): BenchRunReport {
  if (isPlainRecord(raw) && Array.isArray(raw.scenes)) {
    const valid = raw.scenes.every(
      (s) =>
        isPlainRecord(s) &&
        typeof s.scene === 'string' &&
        isPlainRecord(s.threads) &&
        isPlainRecord(s.passes),
    );
    if (!valid) {
      throw new Error(
        `invalid benchmark baseline in ${sourceLabel}: scene entries must include scene, threads, and passes`,
      );
    }
    return raw as unknown as BenchRunReport;
  }

  if (!isBenchJsonSummary(raw)) {
    throw new Error(
      `invalid benchmark baseline in ${sourceLabel}: expected a BenchRunReport or compact BenchJsonSummary`,
    );
  }

  const adapter: AdapterInfo = { vendor: '', architecture: '', description: raw.adapter };
  const sw = raw.isSoftwareAdapter === true || isSoftwareAdapter(adapter);
  const timestamps = typeof raw.timestamps === 'boolean' ? raw.timestamps : !sw;
  const scenes: SceneReport[] = [];

  for (const [sceneName, rawMetrics] of Object.entries(raw.scenes)) {
    if (!isPlainRecord(rawMetrics)) continue;
    const threads: Record<string, HistSummary> = {};
    const passes: Record<string, HistSummary> = {};
    for (const [metric, entry] of Object.entries(rawMetrics)) {
      if (!isPlainRecord(entry)) continue;
      const { p50, p95, p99, max } = entry;
      if (
        typeof p50 !== 'number' ||
        typeof p95 !== 'number' ||
        typeof p99 !== 'number' ||
        typeof max !== 'number' ||
        !Number.isFinite(p50) ||
        !Number.isFinite(p95) ||
        !Number.isFinite(p99) ||
        !Number.isFinite(max)
      ) {
        continue;
      }
      const rawCount = entry.count;
      const count =
        typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0 ? rawCount : 1;
      const hist: HistSummary = { count, p50, p95, p99, max };
      const group =
        entry.group === 'thread' || entry.group === 'pass'
          ? entry.group
          : isThreadMetricName(metric)
            ? 'thread'
            : 'pass';
      if (group === 'thread') defineOwnProp(threads, metric, hist);
      else defineOwnProp(passes, metric, hist);
    }
    scenes.push({
      scene: sceneName,
      address: '',
      quality: 'high',
      durationS: 0,
      elapsedMs: 0,
      firstFrameMs: null,
      adapter,
      isSoftwareAdapter: sw,
      timestamps,
      threads,
      passes,
      hists: {},
      counts: {},
      errors: [],
    });
  }

  return {
    v: 1,
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
    gitSha: raw.commit,
    branch: '',
    platform: '',
    chromeVersion: '',
    gpuMode: sw ? 'software' : 'hardware',
    scenes,
  };
}

/** Compact one-line summary of p95 percentage deltas (regressions first, then largest shift). */
export function formatDeltaHighlights(compare: CompareResult, multiScene = false): string {
  const deltas = Array.isArray(compare?.deltas) ? compare.deltas : [];
  const active = deltas.filter((d) => d && !d.skippedSoftwareGpu && Number.isFinite(d.deltaP95Pct));
  if (active.length === 0) return '';
  const sorted = [...active].sort(
    (a, b) =>
      Number(b.regressed) - Number(a.regressed) ||
      Math.abs(b.deltaP95Pct) - Math.abs(a.deltaP95Pct),
  );
  return sorted
    .map((d) => {
      const sign = d.deltaP95Pct > 0 ? '+' : '';
      const label = multiScene ? `${d.scene}:${d.metric}` : d.metric;
      const tag = d.regressed ? ' REGRESSION' : '';
      return `${sign}${d.deltaP95Pct.toFixed(1)}% ${label}${tag}`;
    })
    .join(', ');
}
