import type { Env } from '../env.ts';
import { telemetryDb } from '../lib/d1.ts';

/** Frames slower than this (ms, p95) are listed as slow: one 60 Hz frame. */
const SLOW_MS = 16.7;
const LIMIT = 50;

/**
 * `GET /_/dev/recent` (dev only): an HTML page of recent errors, crash and other
 * browser reports, and slow frames, for a person with the game open in another tab.
 * Agents should use `pnpm logs` instead.
 */
export async function handleDevRecent(env: Env): Promise<Response> {
  const db = telemetryDb(env);
  const [errors, crashes, reports, hists, spans] = await Promise.all([
    db
      .prepare(
        'SELECT last_seen, count, thread, message, resolved_stack, stack, data_json, build FROM errors ORDER BY last_seen DESC LIMIT ?',
      )
      .bind(LIMIT)
      .all(),
    db
      .prepare(
        "SELECT received_at, url, user_agent_class, body_json FROM reports WHERE type = 'crash' ORDER BY received_at DESC LIMIT ?",
      )
      .bind(LIMIT)
      .all(),
    db
      .prepare(
        "SELECT received_at, type, url, body_json FROM reports WHERE type != 'crash' ORDER BY received_at DESC LIMIT ?",
      )
      .bind(LIMIT)
      .all(),
    db
      .prepare(
        'SELECT received_at, thread, name, count, p50, p95, p99, max FROM hists WHERE p95 > ? ORDER BY received_at DESC LIMIT ?',
      )
      .bind(SLOW_MS, LIMIT)
      .all(),
    db
      .prepare(
        'SELECT received_at, thread, name, dur FROM spans WHERE dur > ? ORDER BY received_at DESC LIMIT ?',
      )
      .bind(SLOW_MS, LIMIT)
      .all(),
  ]);
  const html = `<!doctype html>
<meta charset="utf-8">
<title>Arcward: recent telemetry</title>
<style>
  body { font: 13px/1.4 system-ui, sans-serif; margin: 1.5rem; color: #222; }
  table { border-collapse: collapse; width: 100%; margin-bottom: 2rem; }
  th, td { text-align: left; border-bottom: 1px solid #ddd; padding: 4px 6px; vertical-align: top; }
  td pre { margin: 0; white-space: pre-wrap; font-size: 12px; max-height: 12em; overflow: auto; }
</style>
<h1>Recent telemetry (dev)</h1>
<p>Newest first, ${LIMIT} per section. Slow means over ${SLOW_MS} ms. Reload to refresh.</p>
${section('Errors', errors?.results ?? [], ['last_seen', 'count', 'thread', 'message', 'stack', 'context', 'build'])}
${section('Crashes', crashes?.results ?? [], ['received_at', 'url', 'user_agent_class', 'body_json'])}
${section('Other browser reports', reports?.results ?? [], ['received_at', 'type', 'url', 'body_json'])}
${section('Slow frames (histograms)', hists?.results ?? [], ['received_at', 'thread', 'name', 'count', 'p50', 'p95', 'p99', 'max'])}
${section('Slow spans', spans?.results ?? [], ['received_at', 'thread', 'name', 'dur'])}`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}

function section(title: string, rows: Record<string, unknown>[], cols: string[]): string {
  const list = Array.isArray(rows)
    ? rows.filter((r): r is Record<string, unknown> => r != null && typeof r === 'object')
    : [];
  if (list.length === 0) return `<h2>${esc(title)}</h2><p>None.</p>`;
  const head = cols.map((c) => `<th>${esc(c)}</th>`).join('');
  const body = list
    .map(
      (r) =>
        `<tr>${cols.map((c) => `<td>${cell(c, Object.hasOwn(r, c) ? r[c] : undefined, r)}</td>`).join('')}</tr>`,
    )
    .join('\n');
  return `<h2>${esc(title)} (${list.length})</h2><table><tr>${head}</tr>\n${body}</table>`;
}

function stackCell(r: Record<string, unknown>): string {
  const rawResolved = Object.hasOwn(r, 'resolved_stack') ? r.resolved_stack : undefined;
  const rawStack = Object.hasOwn(r, 'stack') ? r.stack : undefined;
  const resolved = typeof rawResolved === 'string' && rawResolved.length > 0 ? rawResolved : null;
  const raw = typeof rawStack === 'string' && rawStack.length > 0 ? rawStack : null;
  if (resolved && raw && resolved !== raw) {
    return `<pre>${esc(resolved)}</pre><details><summary>raw stack</summary><pre>${esc(raw)}</pre></details>`;
  }
  const best = resolved ?? raw;
  return best ? `<pre>${esc(best)}</pre>` : '';
}

function contextCell(r: Record<string, unknown>): string {
  const raw = Object.hasOwn(r, 'data_json') ? r.data_json : undefined;
  if (typeof raw !== 'string' || raw.length === 0) return '';
  let parsed: unknown = null;
  let pretty = raw;
  try {
    parsed = JSON.parse(raw);
    pretty = JSON.stringify(parsed, null, 2);
  } catch {
    // Keep unparsed raw text fallback.
  }
  const bc =
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as Record<string, unknown>).breadcrumbs)
      ? ((parsed as Record<string, unknown>).breadcrumbs as unknown[]).length
      : 0;
  const label = bc > 0 ? `${bc} breadcrumb${bc === 1 ? '' : 's'}` : 'context';
  return `<details><summary>${esc(label)}</summary><pre>${esc(pretty)}</pre></details>`;
}

function formatUtc(ms: number): string {
  if (!Number.isFinite(ms)) return String(ms);
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? String(ms) : d.toISOString().replace('T', ' ').slice(0, 19);
}

function cell(col: string, v: unknown, row: Record<string, unknown>): string {
  if (col === 'stack') return stackCell(row);
  if (col === 'context') return contextCell(row);
  if (v === null || v === undefined) return '';
  if ((col === 'received_at' || col === 'last_seen') && typeof v === 'number') {
    return esc(formatUtc(v));
  }
  const s = String(v);
  return col === 'body_json' ? `<pre>${esc(s)}</pre>` : esc(s);
}

function esc(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
