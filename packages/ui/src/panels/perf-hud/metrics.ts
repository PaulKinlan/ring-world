// Turns obs records into the HUD's rows using `@arcward/core`'s shared metric table
// (decision 2026-12-08-hud-metric-names).
import {
  classifyMetric,
  FRAME_BUDGET_MS,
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

  add(records: readonly ObsRecord[]): void {
    for (const r of records) {
      if (r.k === 'hist') {
        this.hists.set(`${r.th}\u0000${r.n}`, { th: r.th, n: r.n, t: r.t, p50: r.p50, p95: r.p95 });
      } else if (r.k === 'count') {
        const cls = classifyMetric('count', r.n, r.th);
        if (cls?.group === 'counter') {
          this.counts.set(`${r.th}\u0000${r.n}`, {
            th: r.th,
            n: r.n,
            t: r.t,
            v: r.v,
            bytes: cls.bytes,
          });
        }
      }
    }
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

const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);

export function groupMetrics(store: MetricStore, now: number): Groups {
  store.prune(now);
  const g: Groups = { threads: [], passes: [], phases: [], counters: [] };
  for (const e of store.hists.values()) {
    const cls = classifyMetric('hist', e.n, e.th);
    if (!cls || cls.group === 'counter') continue;
    const budget = FRAME_BUDGET_MS[cls.budget];
    if (cls.group === 'thread') {
      const label = e.n === UI_UPDATE_METRIC ? 'ui' : e.th === 'main' ? e.n : e.th;
      g.threads.push({ label, p50: e.p50, p95: e.p95, budget });
    } else if (cls.group === 'gpuPass') {
      g.passes.push({ label: cls.pass, p50: e.p50, p95: e.p95, budget });
    } else if (cls.group === 'renderPhase') {
      g.phases.push({ label: cls.phase, p50: e.p50, p95: e.p95, budget });
    }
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
