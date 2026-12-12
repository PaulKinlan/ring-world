// >5% regression detector & bisect range finder over commit ledger entries (#5449).
import type { PerfLedgerEntry } from './schema.ts';

export const DEFAULT_REGRESSION_THRESHOLD_PCT = 5;
export const DEFAULT_MIN_ABS_DELTA_MS = 0.05;

export interface LedgerRegression {
  readonly metricKey: string;
  readonly kind: 'gpuPass' | 'frameTotal' | 'bundleGzipKb' | 'watVsTsRatio';
  readonly baselineCommit: string;
  readonly currentCommit: string;
  readonly baselineValue: number;
  readonly currentValue: number;
  readonly deltaPct: number;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function comparePair(
  base: PerfLedgerEntry,
  cur: PerfLedgerEntry,
  thresholdPct: number,
  minAbsMs: number,
): LedgerRegression[] {
  const out: LedgerRegression[] = [];

  const checkTimings = (
    kind: 'gpuPass' | 'frameTotal',
    baseMap: PerfLedgerEntry['gpuPassesMs'],
    curMap: PerfLedgerEntry['gpuPassesMs'],
    prefix: string,
  ) => {
    for (const key of Object.keys(curMap).sort()) {
      const b = baseMap[key];
      const c = curMap[key];
      if (!b || !c) continue;
      for (const stat of ['p50', 'p95'] as const) {
        const bv = b[stat];
        const cv = c[stat];
        if (bv <= 0 || cv <= bv || cv - bv < minAbsMs) continue;
        const pct = ((cv - bv) / bv) * 100;
        if (pct > thresholdPct) {
          out.push({
            metricKey: `${prefix}${key}.${stat}`,
            kind,
            baselineCommit: base.commit,
            currentCommit: cur.commit,
            baselineValue: bv,
            currentValue: cv,
            deltaPct: round1(pct),
          });
        }
      }
    }
  };

  checkTimings('gpuPass', base.gpuPassesMs, cur.gpuPassesMs, '');
  checkTimings('frameTotal', base.frameTotalMs, cur.frameTotalMs, 'frameTotal:');

  if (base.bundleGzipKb && cur.bundleGzipKb) {
    for (const chunk of Object.keys(cur.bundleGzipKb).sort()) {
      const bv = base.bundleGzipKb[chunk];
      const cv = cur.bundleGzipKb[chunk];
      if (bv === undefined || cv === undefined || bv <= 0 || cv <= bv) continue;
      const pct = ((cv - bv) / bv) * 100;
      if (pct > thresholdPct) {
        out.push({
          metricKey: `bundleGzipKb:${chunk}`,
          kind: 'bundleGzipKb',
          baselineCommit: base.commit,
          currentCommit: cur.commit,
          baselineValue: bv,
          currentValue: cv,
          deltaPct: round1(pct),
        });
      }
    }
  }

  if (base.watVsTsRatio && cur.watVsTsRatio) {
    for (const kernel of Object.keys(cur.watVsTsRatio).sort()) {
      const bv = base.watVsTsRatio[kernel];
      const cv = cur.watVsTsRatio[kernel];
      if (bv === undefined || cv === undefined || bv <= 0 || cv >= bv) continue;
      const dropPct = ((bv - cv) / bv) * 100;
      if (dropPct > thresholdPct) {
        out.push({
          metricKey: `watVsTsRatio:${kernel}`,
          kind: 'watVsTsRatio',
          baselineCommit: base.commit,
          currentCommit: cur.commit,
          baselineValue: bv,
          currentValue: cv,
          deltaPct: -round1(dropPct),
        });
      }
    }
  }

  return out;
}

/** Compares the newest hardware entry against the previous baseline entry. */
export function detectLedgerRegressions(
  entries: readonly PerfLedgerEntry[],
  opts: {
    readonly thresholdPct?: number;
    readonly minAbsoluteDeltaMs?: number;
    readonly includeSoftware?: boolean;
  } = {},
): LedgerRegression[] {
  const thresholdPct = opts.thresholdPct ?? DEFAULT_REGRESSION_THRESHOLD_PCT;
  const minAbsMs = opts.minAbsoluteDeltaMs ?? DEFAULT_MIN_ABS_DELTA_MS;
  const pool = opts.includeSoftware ? [...entries] : entries.filter((e) => !e.isSoftwareAdapter);
  if (pool.length < 2) return [];

  const cur = pool[pool.length - 1] as PerfLedgerEntry;
  let base = pool[pool.length - 2] as PerfLedgerEntry;
  for (let i = pool.length - 2; i >= 0; i--) {
    const candidate = pool[i];
    if (candidate && candidate.hostClass === cur.hostClass) {
      base = candidate;
      break;
    }
  }
  return comparePair(base, cur, thresholdPct, minAbsMs);
}

function readMetricFromEntry(
  entry: PerfLedgerEntry,
  metricKey: string,
): { value: number; kind: LedgerRegression['kind'] } | null {
  if (metricKey.startsWith('bundleGzipKb:')) {
    const key = metricKey.slice('bundleGzipKb:'.length);
    const val = entry.bundleGzipKb?.[key];
    return val !== undefined ? { value: val, kind: 'bundleGzipKb' } : null;
  }
  if (metricKey.startsWith('watVsTsRatio:')) {
    const key = metricKey.slice('watVsTsRatio:'.length);
    const val = entry.watVsTsRatio?.[key];
    return val !== undefined ? { value: val, kind: 'watVsTsRatio' } : null;
  }
  if (metricKey.startsWith('frameTotal:')) {
    const rest = metricKey.slice('frameTotal:'.length);
    const stat = rest.endsWith('.p50') ? 'p50' : rest.endsWith('.p95') ? 'p95' : null;
    if (!stat) return null;
    const scene = rest.slice(0, -4);
    const val = entry.frameTotalMs[scene]?.[stat];
    return val !== undefined ? { value: val, kind: 'frameTotal' } : null;
  }
  const stat = metricKey.endsWith('.p50') ? 'p50' : metricKey.endsWith('.p95') ? 'p95' : null;
  if (!stat) return null;
  const pass = metricKey.slice(0, -4);
  const val = entry.gpuPassesMs[pass]?.[stat];
  return val !== undefined ? { value: val, kind: 'gpuPass' } : null;
}

/** Finds the earliest `(goodCommit, badCommit)` transition where `metricKey` regressed > `thresholdPct`. */
export function findRegressionWindow(
  entries: readonly PerfLedgerEntry[],
  metricKey: string,
  thresholdPct = DEFAULT_REGRESSION_THRESHOLD_PCT,
  minAbsoluteDeltaMs = DEFAULT_MIN_ABS_DELTA_MS,
): { readonly goodCommit: string; readonly badCommit: string; readonly deltaPct: number } | null {
  const hw = entries.filter((e) => !e.isSoftwareAdapter);
  for (let i = 1; i < hw.length; i++) {
    const prev = hw[i - 1] as PerfLedgerEntry;
    const cur = hw[i] as PerfLedgerEntry;
    const pm = readMetricFromEntry(prev, metricKey);
    const cm = readMetricFromEntry(cur, metricKey);
    if (!pm || !cm || pm.value <= 0) continue;

    if (pm.kind === 'watVsTsRatio') {
      if (cm.value < pm.value) {
        const dropPct = ((pm.value - cm.value) / pm.value) * 100;
        if (dropPct > thresholdPct) {
          return { goodCommit: prev.commit, badCommit: cur.commit, deltaPct: -round1(dropPct) };
        }
      }
      continue;
    }

    if (pm.kind !== 'bundleGzipKb' && cm.value - pm.value < minAbsoluteDeltaMs) continue;
    if (cm.value > pm.value) {
      const pct = ((cm.value - pm.value) / pm.value) * 100;
      if (pct > thresholdPct) {
        return { goodCommit: prev.commit, badCommit: cur.commit, deltaPct: round1(pct) };
      }
    }
  }
  return null;
}

/** Formats a Markdown scoreboard diff summary for commit ledger verification output. */
export function formatLedgerDiffMarkdown(
  entries: readonly PerfLedgerEntry[],
  regressions: readonly LedgerRegression[],
): string {
  const hardware = entries.filter((e) => !e.isSoftwareAdapter);
  const cur = hardware.at(-1);
  let prev = hardware.at(-2);
  if (cur) {
    for (let i = hardware.length - 2; i >= 0; i--) {
      if (hardware[i]?.hostClass === cur.hostClass) {
        prev = hardware[i];
        break;
      }
    }
  }
  const baselineCommit = regressions[0]?.baselineCommit ?? prev?.commit ?? 'none';
  const currentCommit = regressions[0]?.currentCommit ?? cur?.commit ?? 'none';
  const header = `### Perf Ledger Diff (${baselineCommit} -> ${currentCommit})`;
  if (regressions.length === 0) {
    return `${header}\n\nPASS: no regressions above threshold.`;
  }
  const rows = regressions.map(
    (r) =>
      `| \`${r.metricKey}\` | ${r.baselineValue} | ${r.currentValue} | ${r.deltaPct > 0 ? `+${r.deltaPct}%` : `${r.deltaPct}%`} |`,
  );
  return [
    header,
    '',
    '| Metric | Baseline | Current | Delta |',
    '| --- | ---: | ---: | ---: |',
    ...rows,
  ].join('\n');
}
