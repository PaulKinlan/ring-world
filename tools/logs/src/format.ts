// Plain-text output for people. Agents should use --json.
import type { ErrorRow, EventRow, HistSummary, ReportRow, SlowReport, SpanRow } from './queries.ts';

/** `2026-12-08 02:41:07.123` in UTC, or `?` when `ms` is not a valid epoch timestamp. */
export function time(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '?';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '?';
  return d.toISOString().replace('T', ' ').slice(0, 23);
}

const n1 = (v: number) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : '?');

function indent(text: string, by = '    '): string {
  return text
    .split('\n')
    .map((l) => by + l)
    .join('\n');
}

function short(v: unknown, max = 200): string {
  const safeMax = Number.isFinite(max) && max >= 1 ? Math.floor(max) : 200;
  let s: string | undefined;
  if (typeof v === 'string') {
    s = v;
  } else {
    try {
      s = JSON.stringify(v);
    } catch {
      s = String(v);
    }
  }
  if (s === undefined) return '';
  return s.length > safeMax ? `${s.slice(0, safeMax - 1)}…` : s;
}

export interface FormatErrorOptions {
  /** When true, show the raw `stack` instead of preferring `resolved_stack`. */
  rawStack?: boolean;
}

export function formatErrors(rows: ErrorRow[], opts?: FormatErrorOptions): string {
  const list = Array.isArray(rows) ? rows.filter((e): e is ErrorRow => e != null) : [];
  if (list.length === 0) return 'No errors.';
  const raw = opts?.rawStack === true;
  return list
    .map((e) => {
      const head = `${time(e.last_seen)}  x${e.count ?? 0}  [${e.thread ?? '?'}]  ${e.message ?? ''}`;
      const meta = `build ${e.build ?? '?'}  session ${e.session ?? '?'}  first ${time(e.first_seen)}${e.address ? `  at ${e.address}` : ''}`;
      const chosen = raw ? e.stack : e.resolved_stack || e.stack;
      const stack =
        typeof chosen === 'string' && chosen.length > 0
          ? `\n${indent(chosen.split('\n').slice(0, 8).join('\n'))}`
          : '';
      return `${head}\n    ${meta}${stack}`;
    })
    .join('\n\n');
}

export function formatReports(rows: ReportRow[]): string {
  const list = Array.isArray(rows) ? rows.filter((r): r is ReportRow => r != null) : [];
  if (list.length === 0) return 'No browser reports.';
  return list
    .map(
      (r) =>
        `${time(r.received_at)}  ${r.type ?? '?'}  ${r.url ?? ''}  ${r.user_agent_class ?? ''}\n    ${short(r.body, 400)}`,
    )
    .join('\n');
}

export function formatEvents(rows: EventRow[]): string {
  const list = Array.isArray(rows) ? rows.filter((e): e is EventRow => e != null) : [];
  if (list.length === 0) return 'No events.';
  return list
    .map(
      (e) =>
        `${time(e.t)}  [${e.thread ?? '?'}]  ${e.name ?? '?'}  ${e.data == null ? '' : short(e.data)}`,
    )
    .join('\n');
}

function spanLine(s: SpanRow, t0: number): string {
  return `${n1(s.dur).padStart(7)} ms  +${n1(s.t0 - t0).padStart(6)}  [${s.thread ?? '?'}]  ${s.name ?? '?'}`;
}

export function formatSlow(r: SlowReport): string {
  const out: string[] = [];
  const budget = r && typeof r.budget === 'number' && Number.isFinite(r.budget) ? r.budget : 16.6;
  const frames = Array.isArray(r?.frames)
    ? r.frames.filter((f): f is SlowReport['frames'][number] => f != null)
    : [];
  const hists = Array.isArray(r?.hists)
    ? r.hists.filter((h): h is SlowReport['hists'][number] => h != null)
    : [];
  if (frames.length === 0) out.push(`No frames over ${budget} ms.`);
  for (const f of frames) {
    const what = f.kind === 'loaf' ? 'long animation frame' : (f.name ?? '?');
    const approx = f.approx ? ' (window estimated)' : '';
    out.push(
      `${time(f.t0)}  ${n1(f.ms)} ms  [${f.thread ?? '?'}]  ${what}${approx}  session ${f.session ?? '?'}`,
    );
    if (f.kind === 'loaf' && f.data) out.push(`    ${short(f.data, 300)}`);
    const spans = Array.isArray(f.spans) ? f.spans.filter((s): s is SpanRow => s != null) : [];
    const winStart =
      Array.isArray(f.window) && typeof f.window[0] === 'number' ? f.window[0] : f.t0;
    if (spans.length === 0) out.push('    (no sampled spans in this frame)');
    for (const s of spans) out.push(`  ${spanLine(s, winStart)}`);
  }
  if (hists.length > 0) {
    out.push('', `Frame-time windows with p95 over ${budget} ms:`);
    for (const h of hists) {
      out.push(
        `${time(h.t)}  [${h.thread ?? '?'}]  ${h.name ?? '?'}  n=${h.count ?? 0}  p50 ${n1(h.p50)}  p95 ${n1(h.p95)}  p99 ${n1(h.p99)}  max ${n1(h.max)}`,
      );
    }
  }
  return out.join('\n');
}

export function formatFrames(rows: HistSummary[], budget: number): string {
  const list = Array.isArray(rows) ? rows.filter((h): h is HistSummary => h != null) : [];
  if (list.length === 0) return 'No histograms.';
  const safeBudget = Number.isFinite(budget) ? budget : 16.6;
  const head = `${'thread'.padEnd(8)} ${'name'.padEnd(20)} ${'windows'.padStart(7)} ${'samples'.padStart(8)} ${'p50'.padStart(7)} ${'p95'.padStart(7)} ${'p99'.padStart(7)} ${'max'.padStart(7)}  over ${safeBudget}`;
  const lines = list.map((h) => {
    const thread = typeof h.thread === 'string' ? h.thread : '?';
    const name = typeof h.name === 'string' ? h.name : '?';
    return `${thread.padEnd(8)} ${name.padEnd(20)} ${String(h.windows ?? 0).padStart(7)} ${String(h.samples ?? 0).padStart(8)} ${n1(h.p50).padStart(7)} ${n1(h.p95).padStart(7)} ${n1(h.p99).padStart(7)} ${n1(h.max).padStart(7)}  ${h.overBudget ?? 0}`;
  });
  return [head, ...lines].join('\n');
}
