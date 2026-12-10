// Turns obs records into the HUD's rows. Which record goes where is decided by its name,
// with `classifyMetric` from @arcward/core (decision 2026-12-08-hud-metric-names): whole
// thread frame and tick times, ui.update, GPU passes, render phases, tiles and memory.

import { formatAddress } from '@arcward/address';
import {
  classifyMetric,
  FRAME_BUDGET_MS,
  FRAME_INTERVAL_METRIC,
  type MetricClass,
  type ObsRecord,
  type ThreadId,
  UI_UPDATE_METRIC,
} from '@arcward/core';
import type { UiApi, UiState } from '../../types.ts';
import type { FrameRing } from './frames.ts';

/** Canonical store key separating colliding display labels across threads. */
export function histKey(th: ThreadId, n: string): string {
  return `${th}\u0000${n}`;
}

/** Rows not refreshed for this long are dropped (histograms arrive every 5 s). */
export const METRIC_STALE_MS = 15_000;
/** Memory is sampled once a minute (obs `observeMemory`), so it is kept longer. */
export const MEMORY_STALE_MS = 150_000;
/** Upper bound on distinct histogram / counter keys held in MetricStore before pruning. */
export const MAX_METRIC_STORE_ENTRIES = 512;

function sanitizeQualityLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    clean += raw[i] ?? '';
  }
  const trimmed = clean.trim().slice(0, 32);
  return trimmed.length > 0 ? trimmed : null;
}

/** Non-colour budget state shown alongside every HUD bar (30-accessibility). */
export type BudgetStatus = 'ok' | 'warn' | 'over';

export function budgetStatus(p95: number, budget: number): BudgetStatus {
  if (!Number.isFinite(p95) || !Number.isFinite(budget) || budget <= 0) return 'ok';
  const frac = p95 / budget;
  if (frac > 1) return 'over';
  if (frac > 0.8) return 'warn';
  return 'ok';
}

/**
 * Vsync-aware status for `FRAME_INTERVAL_METRIC` (#1155): a locked 60 Hz display runs at
 * 16.6667 ms with ~16.7–17.8 ms rAF jitter against `FRAME_BUDGET_MS.total = 16.6 ms`.
 * Matches the frame-time sparkline's 1.1x green 60 Hz tolerance (<= 1.1x ok, <= 1.5x warn, > 1.5x over).
 */
export function frameIntervalStatus(p95: number, budget: number): BudgetStatus {
  if (!Number.isFinite(p95) || !Number.isFinite(budget) || budget <= 0) return 'ok';
  const frac = p95 / budget;
  if (frac > 1.5) return 'over';
  if (frac > 1.1) return 'warn';
  return 'ok';
}

/** Computes the budget status for a histogram metric, applying vsync tolerance only to `FRAME_INTERVAL_METRIC`. */
export function metricBudgetStatus(metricName: string, p95: number, budget: number): BudgetStatus {
  return metricName === FRAME_INTERVAL_METRIC
    ? frameIntervalStatus(p95, budget)
    : budgetStatus(p95, budget);
}

export interface BarRow {
  /** Stable unique identity (`<thread>\0<metric>`) so colliding display labels stay distinct. */
  key: string;
  label: string;
  p50: number;
  p95: number;
  budget: number;
  status: BudgetStatus;
}

export interface CounterRow {
  label: string;
  value: number;
  bytes: boolean;
}

interface HistEntry {
  th: ThreadId;
  n: string;
  t: number;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  cls: MetricClass;
}

interface CountEntry {
  th: ThreadId;
  n: string;
  t: number;
  v: number;
  bytes: boolean;
}

/** Latest histogram summary, counter value, adapter and quality metadata per thread and name. */
export class MetricStore {
  readonly hists = new Map<string, HistEntry>();
  readonly counts = new Map<string, CountEntry>();
  adapter: Record<string, unknown> | null = null;
  quality: string | null = null;

  /** Adds metrics that belong in the HUD; returns true if any bar or counter entry changed. */
  add(records: readonly ObsRecord[]): boolean {
    if (!Array.isArray(records)) return false;
    let added = false;
    for (const r of records) {
      if (!r || typeof r !== 'object') continue;
      if (r.k === 'event') {
        const d = r.d && typeof r.d === 'object' && !Array.isArray(r.d) ? r.d : null;
        if (r.n === 'gpu' && d) {
          this.adapter = { ...d };
        } else if (
          (r.n === 'quality.start' || r.n === 'quality.scale' || r.n === 'quality.refresh') &&
          d
        ) {
          const rawQ = Object.hasOwn(d, 'quality')
            ? d.quality
            : Object.hasOwn(d, 'tier')
              ? d.tier
              : undefined;
          const q = sanitizeQualityLabel(rawQ);
          if (q !== null) this.quality = q;
        }
        continue;
      }
      if (r.k !== 'hist' && r.k !== 'count') continue;
      if (typeof r.n !== 'string' || typeof r.th !== 'string') continue;
      if (!Number.isFinite(r.t)) continue;
      const cls = classifyMetric(r.k, r.n, r.th);
      if (cls === null) continue;
      const key = histKey(r.th, r.n);
      if (r.k === 'hist') {
        if (
          !Number.isFinite(r.count) ||
          r.count < 0 ||
          !Number.isFinite(r.p50) ||
          !Number.isFinite(r.p95) ||
          !Number.isFinite(r.p99) ||
          !Number.isFinite(r.max)
        ) {
          continue;
        }
        if (!this.hists.has(key) && this.hists.size >= MAX_METRIC_STORE_ENTRIES) continue;
        this.hists.set(key, {
          th: r.th,
          n: r.n,
          t: r.t,
          count: r.count,
          p50: r.p50,
          p95: r.p95,
          p99: r.p99,
          max: r.max,
          cls,
        });
        added = true;
      } else if (cls.group === 'counter') {
        if (!Number.isFinite(r.v)) continue;
        if (!this.counts.has(key) && this.counts.size >= MAX_METRIC_STORE_ENTRIES) continue;
        this.counts.set(key, { th: r.th, n: r.n, t: r.t, v: r.v, bytes: cls.bytes });
        added = true;
      }
    }
    return added;
  }

  /** Earliest timestamp at which a current entry expires, or `Infinity` when empty. */
  nextPruneTime(): number {
    let earliest = Number.POSITIVE_INFINITY;
    for (const v of this.hists.values()) {
      const exp = v.t + METRIC_STALE_MS;
      if (exp < earliest) earliest = exp;
    }
    for (const v of this.counts.values()) {
      const exp = v.t + (v.bytes ? MEMORY_STALE_MS : METRIC_STALE_MS);
      if (exp < earliest) earliest = exp;
    }
    return earliest;
  }

  /** Forgets entries older than `METRIC_STALE_MS` (`MEMORY_STALE_MS` for memory counters). */
  prune(now: number): void {
    if (!Number.isFinite(now)) return;
    for (const [k, v] of this.hists) if (now - v.t > METRIC_STALE_MS) this.hists.delete(k);
    for (const [k, v] of this.counts) {
      const limit = v.bytes ? MEMORY_STALE_MS : METRIC_STALE_MS;
      if (now - v.t > limit) this.counts.delete(k);
    }
  }
}

export interface Groups {
  threads: BarRow[];
  passes: BarRow[];
  phases: BarRow[];
  counters: CounterRow[];
}

const byLabel = (a: { label: string; key?: string }, b: { label: string; key?: string }) =>
  a.label.localeCompare(b.label) || (a.key ?? '').localeCompare(b.key ?? '');

function threadLabel(e: HistEntry): string {
  if (e.n === UI_UPDATE_METRIC) return 'ui';
  if (e.n === FRAME_INTERVAL_METRIC) return 'frame interval';
  return e.th;
}

export function groupMetrics(store: MetricStore, now: number): Groups {
  store.prune(now);
  const g: Groups = { threads: [], passes: [], phases: [], counters: [] };
  for (const [key, e] of store.hists) {
    const c = e.cls;
    if (c.group === 'counter') continue;
    const row = (label: string): BarRow => {
      const budget = FRAME_BUDGET_MS[c.budget];
      return {
        key,
        label,
        p50: e.p50,
        p95: e.p95,
        budget,
        status: metricBudgetStatus(e.n, e.p95, budget),
      };
    };
    if (c.group === 'thread') g.threads.push(row(threadLabel(e)));
    else if (c.group === 'gpuPass') g.passes.push(row(c.pass));
    else if (c.group === 'renderPhase') g.phases.push(row(c.phase));
  }
  for (const c of store.counts.values()) {
    g.counters.push({
      label: c.th === 'main' ? c.n : `${c.n} (${c.th})`,
      value: c.v,
      bytes: c.bytes,
    });
  }
  g.threads.sort(byLabel);
  g.passes.sort(byLabel);
  g.phases.sort(byLabel);
  g.counters.sort(byLabel);
  return g;
}

export interface PerfHistogramSnapshot {
  th: ThreadId;
  n: string;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  budgetMs: number;
  status: BudgetStatus;
}

export interface PerfCounterSnapshot {
  th: ThreadId;
  n: string;
  value: number;
  bytes: boolean;
}

export interface PerfSnapshot {
  capturedAt: string;
  url: string;
  adapter: Record<string, unknown> | null;
  quality: string | null;
  mainThread: { count: number; meanMs: number; maxMs: number };
  histograms: Record<string, PerfHistogramSnapshot>;
  counters: Record<string, PerfCounterSnapshot>;
}

function resolveSnapshotUrl(api: Pick<UiApi, 'origin'>, state: Pick<UiState, 'address'>): string {
  const path = state?.address ? formatAddress(state.address) : '/';
  const origin = api?.origin ?? globalThis.location?.origin;
  if (typeof origin !== 'string' || origin.length === 0) return path;
  try {
    const base = new URL(origin);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return path;
    return new URL(path, base.origin).href;
  } catch {
    return path;
  }
}

function queryQuality(search: string | undefined): string | null {
  if (typeof search !== 'string' || search.length === 0) return null;
  const params = new URLSearchParams(search);
  return sanitizeQualityLabel(params.get('quality') ?? params.get('q'));
}

/** Builds a serializable performance snapshot for 1-click JSON export in bug reports (#288). */
export function buildPerfSnapshot(
  store: MetricStore,
  state: Pick<UiState, 'address'>,
  api: Pick<UiApi, 'origin'>,
  frames: FrameRing,
  now: number,
  jsHeapBytes?: number,
): PerfSnapshot {
  store.prune(now);
  const histograms: Record<string, PerfHistogramSnapshot> = Object.create(null);
  const histEntries = [...store.hists.values()].sort(
    (a, b) => a.n.localeCompare(b.n) || a.th.localeCompare(b.th),
  );
  for (const e of histEntries) {
    const c = e.cls;
    if (c.group === 'counter') continue;
    const budgetMs = FRAME_BUDGET_MS[c.budget];
    const key = Object.hasOwn(histograms, e.n) ? `${e.n} (${e.th})` : e.n;
    histograms[key] = {
      th: e.th,
      n: e.n,
      count: e.count,
      p50: e.p50,
      p95: e.p95,
      p99: e.p99,
      max: e.max,
      budgetMs,
      status: metricBudgetStatus(e.n, e.p95, budgetMs),
    };
  }
  const counters: Record<string, PerfCounterSnapshot> = Object.create(null);
  const countEntries = [...store.counts.values()].sort(
    (a, b) => a.n.localeCompare(b.n) || a.th.localeCompare(b.th),
  );
  for (const c of countEntries) {
    const key = c.th === 'main' && !Object.hasOwn(counters, c.n) ? c.n : `${c.n} (${c.th})`;
    counters[key] = { th: c.th, n: c.n, value: c.v, bytes: c.bytes };
  }
  if (typeof jsHeapBytes === 'number' && Number.isFinite(jsHeapBytes) && jsHeapBytes >= 0) {
    counters['mem.jsHeap.main'] = {
      th: 'main',
      n: 'mem.jsHeap.main',
      value: jsHeapBytes,
      bytes: true,
    };
  }
  const fs = frames.stats();
  const safeNow = Number.isFinite(now) && Math.abs(now) <= 8.64e15 ? now : Date.now();
  return {
    capturedAt: new Date(safeNow).toISOString(),
    url: resolveSnapshotUrl(api, state),
    adapter: store.adapter ? { ...store.adapter } : null,
    quality: store.quality ?? queryQuality(globalThis.location?.search),
    mainThread: { count: fs.count, meanMs: fs.mean, maxMs: fs.max },
    histograms,
    counters,
  };
}
