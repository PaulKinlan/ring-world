// Turns obs records into the HUD's rows. Which record goes where is decided by its name
// (decision 2026-12-08-hud-metric-names, proposed):
//   <thread>.frame, <thread>.tick  per-thread bar, against that thread's frame budget
//   ui.update                      per-thread bar, against the UI budget
//   gpu.<pass>                     GPU pass bar, against the GPU budget
//   render.<phase>                 render phase bar, against the render CPU budget
//   tiles.*, mem.*                 counters (mem.* shown as bytes)
import { FRAME_BUDGET_MS, type ObsRecord, type ThreadId } from '@arcward/core';

/** Rows not refreshed for this long are dropped (histograms arrive every 5 s). */
export const METRIC_STALE_MS = 15_000;
/** Memory is sampled once a minute (obs `observeMemory`), so it is kept longer. */
export const MEMORY_STALE_MS = 150_000;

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

const THREAD_BUDGET: Record<string, number> = {
  main: FRAME_BUDGET_MS.mainThread,
  render: FRAME_BUDGET_MS.renderCpu,
  sim: FRAME_BUDGET_MS.sim,
};

/** Latest histogram summary and counter value per thread and name. */
export class MetricStore {
  readonly hists = new Map<string, HistEntry>();
  readonly counts = new Map<string, { th: ThreadId; n: string; t: number; v: number }>();

  add(records: readonly ObsRecord[]): void {
    for (const r of records) {
      if (r.k === 'hist') {
        this.hists.set(`${r.th}\u0000${r.n}`, { th: r.th, n: r.n, t: r.t, p50: r.p50, p95: r.p95 });
      } else if (r.k === 'count' && (r.n.startsWith('tiles.') || r.n.startsWith('mem.'))) {
        this.counts.set(`${r.th}\u0000${r.n}`, { th: r.th, n: r.n, t: r.t, v: r.v });
      }
    }
  }

  /** Forgets entries older than `METRIC_STALE_MS`. */
  prune(now: number): void {
    for (const [k, v] of this.hists) if (now - v.t > METRIC_STALE_MS) this.hists.delete(k);
    for (const [k, v] of this.counts) {
      const limit = v.n.startsWith('mem.') ? MEMORY_STALE_MS : METRIC_STALE_MS;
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
    const row = (label: string, budget: number): BarRow => ({
      label,
      p50: e.p50,
      p95: e.p95,
      budget,
    });
    if (e.n === 'ui.update') g.threads.push(row('ui', FRAME_BUDGET_MS.ui));
    else if (/\.(frame|tick)$/.test(e.n)) {
      g.threads.push(
        row(e.th === 'main' ? e.n : e.th, THREAD_BUDGET[e.th] ?? FRAME_BUDGET_MS.total),
      );
    } else if (e.n.startsWith('gpu.')) g.passes.push(row(e.n.slice(4), FRAME_BUDGET_MS.gpu));
    else if (e.n.startsWith('render.')) g.phases.push(row(e.n.slice(7), FRAME_BUDGET_MS.renderCpu));
  }
  for (const c of store.counts.values()) {
    g.counters.push({
      label: c.th === 'main' ? c.n : `${c.n} (${c.th})`,
      value: c.v,
      bytes: c.n.startsWith('mem.'),
    });
  }
  g.threads.sort(byLabel);
  g.passes.sort(byLabel);
  g.phases.sort(byLabel);
  g.counters.sort(byLabel);
  return g;
}
