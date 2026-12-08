// Turns obs records into the HUD's rows. Which record goes where is decided by its name,
// with `classifyMetric` from @arcward/core (decision 2026-12-08-hud-metric-names): whole
// thread frame and tick times, ui.update, GPU passes, render phases, tiles and memory.
import {
  classifyMetric,
  FRAME_BUDGET_MS,
  FRAME_INTERVAL_METRIC,
  type MetricClass,
  type ObsRecord,
  type ThreadId,
  UI_UPDATE_METRIC,
} from '@arcward/core';

/** Rows not refreshed for this long are dropped (histograms arrive every 5 s). */
export const METRIC_STALE_MS = 15_000;
/** Memory is sampled once a minute (obs `observeMemory`), so it is kept longer. */
export const MEMORY_STALE_MS = 150_000;

/** Non-colour budget state shown alongside every HUD bar (30-accessibility). */
export type BudgetStatus = 'ok' | 'warn' | 'over';

export function budgetStatus(p95: number, budget: number): BudgetStatus {
  if (budget <= 0) return 'ok';
  const frac = p95 / budget;
  if (frac > 1) return 'over';
  if (frac > 0.8) return 'warn';
  return 'ok';
}

export interface BarRow {
  /** Stable unique identity (`<thread>\0<metric>`) so colliding display labels stay distinct. */
  key: string;
  label: string;
  p50: number;
  p95: number;
  budget: number;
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
  p50: number;
  p95: number;
  cls: MetricClass;
}

interface CountEntry {
  th: ThreadId;
  n: string;
  t: number;
  v: number;
  bytes: boolean;
}

/** Latest histogram summary and counter value per thread and name. */
export class MetricStore {
  readonly hists = new Map<string, HistEntry>();
  readonly counts = new Map<string, CountEntry>();

  /** Adds metrics that belong in the HUD; returns true if any entry changed. */
  add(records: readonly ObsRecord[]): boolean {
    let added = false;
    for (const r of records) {
      if (r.k !== 'hist' && r.k !== 'count') continue;
      const cls = classifyMetric(r.k, r.n, r.th);
      if (cls === null) continue;
      const key = `${r.th}\u0000${r.n}`;
      if (r.k === 'hist') {
        this.hists.set(key, { th: r.th, n: r.n, t: r.t, p50: r.p50, p95: r.p95, cls });
        added = true;
      } else if (cls.group === 'counter') {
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
    const row = (label: string): BarRow => ({
      key,
      label,
      p50: e.p50,
      p95: e.p95,
      budget: FRAME_BUDGET_MS[c.budget],
    });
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
