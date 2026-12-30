// Plain-text output for people. Agents should use --json.
import type {
  ClientFields,
  ErrorRow,
  EventRow,
  HistSummary,
  ReportRow,
  SlowReport,
  SpanRow,
} from './queries.ts';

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
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export interface FormatErrorOptions {
  /** When true, show the raw `stack` instead of preferring `resolved_stack`. */
  rawStack?: boolean;
}

function errorContextText(e: ErrorRow): string {
  let ctx = e.data;
  if (ctx === undefined && typeof e.data_json === 'string' && e.data_json.length > 0) {
    try {
      ctx = JSON.parse(e.data_json);
    } catch {
      ctx = e.data_json;
    }
  }
  if (ctx == null || ctx === '') return '';
  return `\n    context ${short(ctx, 300)}`;
}

function client(row: ClientFields): string {
  const { automation, browser, platform, hardwareConcurrency, webdriver } = row;
  if (!automation && !browser) return '';
  return `  ${short({ automation, browser, platform, hardwareConcurrency, webdriver })}`;
}

export function formatErrors(rows: ErrorRow[], opts?: FormatErrorOptions): string {
  if (!Array.isArray(rows) || rows.length === 0) return 'No errors.';
  const raw = opts?.rawStack === true;
  return rows
    .map((e) => {
      const head = `${time(e.last_seen)}  x${e.count ?? 0}  [${e.thread ?? '?'}]  ${e.message ?? ''}`;
      const meta = `build ${e.build ?? '?'}  session ${e.session ?? '?'}  first ${time(e.first_seen)}${e.address ? `  at ${e.address}` : ''}`;
      const chosenRaw = raw ? e.stack : e.resolved_stack || e.stack;
      const chosen = typeof chosenRaw === 'string' ? chosenRaw : '';
      const stack = chosen ? `\n${indent(chosen.split('\n').slice(0, 8).join('\n'))}` : '';
      return `${head}\n    ${meta}${client(e)}${stack}${errorContextText(e)}`;
    })
    .join('\n\n');
}

export function formatReports(rows: ReportRow[]): string {
  if (!Array.isArray(rows) || rows.length === 0) return 'No browser reports.';
  return rows
    .map(
      (r) =>
        `${time(r.received_at)}  ${r.type ?? '?'}  ${r.url ?? ''}  ${r.user_agent_class ?? ''}\n    ${short(r.body, 400)}`,
    )
    .join('\n');
}

export function formatEvents(rows: EventRow[]): string {
  if (!Array.isArray(rows) || rows.length === 0) return 'No events.';
  return rows
    .map(
      (e) =>
        `${time(e.t)}  [${e.thread ?? '?'}]  ${e.name ?? '?'}  ${e.data == null ? '' : short(e.data)}${client(e)}`,
    )
    .join('\n');
}

function spanLine(s: SpanRow, t0: number): string {
  return `${n1(s.dur).padStart(7)} ms  +${n1(s.t0 - t0).padStart(6)}  [${s.thread ?? '?'}]  ${s.name ?? '?'}`;
}

export function formatSlow(r: SlowReport): string {
  const frames = Array.isArray(r?.frames) ? r.frames : [];
  const hists = Array.isArray(r?.hists) ? r.hists : [];
  const out: string[] = [];
  if (frames.length === 0) out.push(`No frames over ${r?.budget ?? '?'} ms.`);
  for (const f of frames) {
    const what = f.kind === 'loaf' ? 'long animation frame' : (f.name ?? '?');
    const approx = f.approx ? ' (window estimated)' : '';
    const spans = Array.isArray(f.spans) ? f.spans : [];
    const winStart = Array.isArray(f.window) ? (f.window[0] ?? 0) : 0;
    out.push(
      `${time(f.t0)}  ${n1(f.ms)} ms  [${f.thread ?? '?'}]  ${what}${approx}  session ${f.session ?? '?'}${client(f)}`,
    );
    if (f.kind === 'loaf' && f.data) out.push(`    ${short(f.data, 300)}`);
    if (spans.length === 0) out.push('    (no sampled spans in this frame)');
    for (const s of spans) out.push(`  ${spanLine(s, winStart)}`);
  }
  if (hists.length > 0) {
    out.push('', `Frame-time windows with p95 over ${r.budget} ms:`);
    for (const h of hists) {
      out.push(
        `${time(h.t)}  [${h.thread ?? '?'}]  ${h.name ?? '?'}  n=${h.count}  p50 ${n1(h.p50)}  p95 ${n1(h.p95)}  p99 ${n1(h.p99)}  max ${n1(h.max)}${client(h)}`,
      );
    }
  }
  return out.join('\n');
}

export function formatFrames(rows: HistSummary[], budget: number): string {
  if (!Array.isArray(rows) || rows.length === 0) return 'No histograms.';
  const head = `${'thread'.padEnd(8)} ${'name'.padEnd(20)} ${'windows'.padStart(7)} ${'samples'.padStart(8)} ${'p50'.padStart(7)} ${'p95'.padStart(7)} ${'p99'.padStart(7)} ${'max'.padStart(7)}  over  budget  platform  hc  quality`;
  const lines = rows.map(
    (h) =>
      `${(h.thread ?? '?').padEnd(8)} ${(h.name ?? '?').padEnd(20)} ${String(h.windows).padStart(7)} ${String(h.samples).padStart(8)} ${n1(h.p50).padStart(7)} ${n1(h.p95).padStart(7)} ${n1(h.p99).padStart(7)} ${n1(h.max).padStart(7)}  ${h.overBudget}  ${h.budget ?? budget}  ${h.platform || '?'}  ${h.hardwareConcurrency ?? '?'}  ${h.quality || '?'}`,
  );
  return [head, ...lines].join('\n');
}
