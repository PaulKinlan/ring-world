// The admin page: one HTML document with no build step that reads /admin/api. Every
// value from the database is put on the page with textContent, never as HTML.
import { isValidAdminRingKey } from './admin-activity.ts';
import { buildAdminReplayClientScript } from './admin-replay-link.ts';

export { buildActivityAgentCliJoinCommand, buildActivityVisitUrl } from './admin-activity.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const VISIT_WORLD_FLAGS = 'living-explore,live-presence,shared-edits';

/**
 * Builds a validated 1-click Visit World launch URL for `/admin#worlds`.
 * Returns `null` if `ringKey` fails the canonical ring-key pattern.
 */
export function buildVisitWorldUrl(ringKey: string): string | null {
  const k = typeof ringKey === 'string' ? ringKey.trim() : '';
  if (!isValidAdminRingKey(k)) return null;
  return `https://arcward.app/w/${encodeURIComponent(k)}?flags=${VISIT_WORLD_FLAGS}`;
}

export interface WorldRowFilterable {
  readonly ringKey?: string;
  readonly generator?: string;
  readonly ends?: string;
  readonly hasAgentActivity?: boolean;
}

export interface AgentRowFilterable {
  readonly authorId?: string;
}

export interface ActivityWorldFilterable {
  readonly ringKey?: string;
  readonly generator?: string;
  readonly habitatLabel?: string;
  readonly habitatType?: string;
}

export interface ActivityEntryFilterable {
  readonly ringKey?: string;
  readonly authorId?: string;
  readonly authorType?: string;
  readonly summary?: string;
  readonly source?: string;
}

export interface LogsActivityCommandOptions {
  readonly db?: string;
  readonly ring?: string;
  readonly author?: string;
  readonly limit?: number;
}

/**
 * Builds a validated copy-ready `pnpm logs activity --remote` CLI command matching the
 * current `/admin#activity` filter controls. Rejects unsafe ring keys so shell injection
 * is impossible.
 */
export function buildLogsActivityCommand(opts: LogsActivityCommandOptions = {}): string {
  const parts = ['pnpm', 'logs', 'activity', '--remote'];
  if (opts.db === 'preview') parts.push('--preview');
  const ring = typeof opts.ring === 'string' ? opts.ring.trim() : '';
  if (ring && isValidAdminRingKey(ring)) {
    parts.push('--ring', ring);
  }
  const author = typeof opts.author === 'string' ? opts.author.trim().toLowerCase() : '';
  if (author === 'agent' || author === 'human') {
    parts.push('--author', author);
  }
  if (
    typeof opts.limit === 'number' &&
    Number.isSafeInteger(opts.limit) &&
    opts.limit >= 1 &&
    opts.limit <= 100 &&
    opts.limit !== 50
  ) {
    parts.push('--limit', String(opts.limit));
  }
  return parts.join(' ');
}

/** Filters `/admin#activity` world rows and activity feed entries case-insensitively by `query`. */
export function filterActivityRecords<
  W extends ActivityWorldFilterable,
  E extends ActivityEntryFilterable,
>(
  worlds: readonly W[],
  entries: readonly E[],
  query: string,
): { readonly worlds: readonly W[]; readonly entries: readonly E[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { worlds, entries };
  return {
    worlds: worlds.filter((w) =>
      [w.ringKey ?? '', w.generator ?? '', w.habitatLabel ?? '', w.habitatType ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q),
    ),
    entries: entries.filter((e) =>
      [e.ringKey ?? '', e.authorId ?? '', e.authorType ?? '', e.summary ?? '', e.source ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q),
    ),
  };
}

/** Filters active shared-world rows and AI-agent rows case-insensitively by `query`. */
export function filterWorldRecords<R extends WorldRowFilterable, A extends AgentRowFilterable>(
  rings: readonly R[],
  agents: readonly A[],
  query: string,
): { readonly rings: readonly R[]; readonly agents: readonly A[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { rings, agents };
  return {
    rings: rings.filter((r) => {
      const hay = [
        r.ringKey ?? '',
        r.generator ?? '',
        r.ends ?? '',
        r.hasAgentActivity ? 'ai agent' : '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    }),
    agents: agents.filter((a) =>
      String(a.authorId ?? '')
        .toLowerCase()
        .includes(q),
    ),
  };
}

const CRASH_TAG_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const FORBIDDEN_CRASH_TAG_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const MAX_CRASH_TAG_VALUE_CHARS = 128;

export interface CrashTagRow {
  readonly key: string;
  readonly value: string;
  readonly count: number;
  readonly tagFilter: string;
}

/** Validates a `window.crashReport` tag key against collector query constraints. */
export function isValidCrashTagKey(key: string): boolean {
  return (
    typeof key === 'string' && !FORBIDDEN_CRASH_TAG_KEYS.has(key) && CRASH_TAG_KEY_RE.test(key)
  );
}

/**
 * Builds a safe `/admin#reports?tag=...` hash URL for filtering browser reports by
 * `window.crashReport` tag key or `key:value` pair. Returns `null` for invalid inputs.
 */
export function buildCrashTagFilterHref(
  key: string,
  value?: string,
  opts: { readonly db?: string; readonly since?: string } = {},
): string | null {
  const cleanKey = typeof key === 'string' ? key.trim() : '';
  if (!isValidCrashTagKey(cleanKey)) return null;
  let tagParam = cleanKey;
  if (value !== undefined) {
    const strVal = String(value);
    if (strVal.length > MAX_CRASH_TAG_VALUE_CHARS) return null;
    tagParam = `${cleanKey}:${strVal}`;
  }
  const params = new URLSearchParams();
  if (opts.db === 'prod' || opts.db === 'preview') params.set('db', opts.db);
  if (typeof opts.since === 'string' && opts.since.trim()) params.set('since', opts.since.trim());
  params.set('tag', tagParam);
  return `#reports?${params.toString()}`;
}

/** Flattens and validates `summary.crashTags` buckets into count-sorted rows for rendering. */
export function buildCrashTagRows(
  crashTags: Record<string, Record<string, number>> | null | undefined,
): CrashTagRow[] {
  if (!crashTags || typeof crashTags !== 'object' || Array.isArray(crashTags)) return [];
  const rows: CrashTagRow[] = [];
  for (const key of Object.keys(crashTags)) {
    if (!Object.hasOwn(crashTags, key) || !isValidCrashTagKey(key)) continue;
    const bucket = crashTags[key];
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
    for (const value of Object.keys(bucket)) {
      if (!Object.hasOwn(bucket, value) || value.length > MAX_CRASH_TAG_VALUE_CHARS) continue;
      const count = bucket[value];
      if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue;
      rows.push({
        key,
        value,
        count,
        tagFilter: `${key}:${value}`,
      });
    }
  }
  rows.sort(
    (a, b) => b.count - a.count || a.key.localeCompare(b.key) || a.value.localeCompare(b.value),
  );
  return rows;
}

export function adminPage(who: string, env: string, nonce?: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Arcward admin</title>
<style>
  :root { color-scheme: light dark; --bg: #fbfaf7; --fg: #1d1b18; --mute: #6d675e; --line: #e4e0d8;
    --card: #fff; --accent: #b4561f; --bad: #b3261e; --warn: #9a6700; --ok: #2f6f3e; }
  @media (prefers-color-scheme: dark) { :root { --bg: #15140f; --fg: #ece8df; --mute: #9b958a;
    --line: #2d2b25; --card: #1c1b16; --accent: #e08a4f; --bad: #f2867d; --warn: #e3b341; --ok: #7cc48b; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; background: var(--bg); color: var(--fg); }
  header { display: flex; flex-wrap: wrap; gap: 12px 20px; align-items: center; padding: 12px 20px;
    border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); z-index: 1; }
  header h1 { font-size: 15px; margin: 0; letter-spacing: .02em; }
  header h1 span { color: var(--accent); }
  nav { display: flex; gap: 2px; flex-wrap: wrap; }
  nav a { padding: 5px 10px; border-radius: 6px; color: var(--fg); text-decoration: none; }
  nav a[aria-current] { background: var(--fg); color: var(--bg); }
  .controls { display: flex; gap: 8px; align-items: center; margin-left: auto; flex-wrap: wrap; }
  select, input, button { font: inherit; color: inherit; background: var(--card); border: 1px solid var(--line);
    border-radius: 6px; padding: 4px 8px; }
  button { cursor: pointer; }
  .who { color: var(--mute); font-size: 12px; }
  main { padding: 16px 20px 60px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; margin-bottom: 20px; }
  .tile { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
  .tile b { display: block; font-size: 22px; font-variant-numeric: tabular-nums; }
  .tile span { color: var(--mute); font-size: 12px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--mute); margin: 22px 0 8px; }
  table { border-collapse: collapse; width: 100%; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
  th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-weight: 600; color: var(--mute); font-size: 12px; white-space: nowrap; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  td.time { white-space: nowrap; color: var(--mute); font-variant-numeric: tabular-nums; }
  td pre { margin: 0; white-space: pre-wrap; word-break: break-word; font: 12px/1.4 ui-monospace, monospace; max-height: 16em; overflow: auto; }
  details summary { cursor: pointer; }
  .bad { color: var(--bad); font-weight: 600; } .warn { color: var(--warn); } .ok { color: var(--ok); font-weight: 600; }
  a { color: var(--accent); }
  .empty, .note { color: var(--mute); padding: 8px 0; }
  .more { margin-top: 10px; }
  .error { color: var(--bad); white-space: pre-wrap; }
  .card-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; background: var(--card);
    border: 1px solid var(--line); border-radius: 8px; padding: 12px; margin-top: 8px; }
  .card-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--mute); }
  .card-form button.danger { border-color: var(--bad); color: var(--bad); font-weight: 600; }
  .status-line { margin: 8px 0 0; font-size: 12px; }
  .filter-group { display: inline-flex; gap: 4px; align-items: center; }
  .filter-group button[aria-pressed="true"] { background: var(--fg); color: var(--bg); border-color: var(--fg); font-weight: 600; }
  .role-badge { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid var(--line); }
  .role-agent { color: var(--accent); border-color: var(--accent); }
  .role-human { color: var(--ok); border-color: var(--ok); }
  .habitat-badge { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid var(--line); white-space: nowrap; }
  .habitat-oneill { color: var(--accent); border-color: var(--accent); }
  .habitat-open { color: var(--ok); border-color: var(--ok); }
  .split-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; }
  .cli-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--card);
    border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin-top: 8px; }
  .cli-bar code { font: 12px/1.4 ui-monospace, monospace; background: var(--bg); border: 1px solid var(--line);
    border-radius: 5px; padding: 3px 7px; word-break: break-all; }
  .tag-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .tag-chip { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px; border: 1px solid var(--line);
    background: var(--bg); color: var(--fg); text-decoration: none; white-space: nowrap; }
  .tag-chip:hover { border-color: var(--accent); color: var(--accent); }
  .filter-banner { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: var(--card);
    border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; }
  button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (forced-colors: active) {
    body, header, .tile, .card-form, .cli-bar, .cli-bar code, .role-badge, .habitat-badge, .tag-chip, .filter-banner {
      background: Canvas; color: CanvasText; border-color: CanvasText;
    }
    a, a:hover, a:focus-visible, .tag-chip, .tag-chip:hover, .tag-chip:focus-visible { color: LinkText; }
    button, button:hover, button:focus-visible,
    nav a, nav a:hover, nav a:focus-visible,
    .card-form button.danger, .card-form button.danger:hover, .card-form button.danger:focus-visible {
      background: ButtonFace; color: ButtonText; border: 1px solid ButtonText;
    }
    nav a[aria-current], nav a[aria-current]:hover, nav a[aria-current]:focus-visible,
    .filter-group button[aria-pressed="true"], .filter-group button[aria-pressed="true"]:hover, .filter-group button[aria-pressed="true"]:focus-visible {
      background: Highlight; color: HighlightText; border-color: Highlight;
    }
    button:disabled, button:disabled:hover, button:disabled:focus-visible,
    .card-form button.danger:disabled, .card-form button.danger:disabled:hover, .card-form button.danger:disabled:focus-visible {
      background: ButtonFace; color: GrayText; border-color: GrayText; opacity: 1;
    }
    input, select, input:focus-visible, select:focus-visible {
      background: Field; color: FieldText; border-color: FieldText;
    }
    input::placeholder { color: GrayText; opacity: 1; }
    button:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible {
      outline: 2px solid Highlight; outline-offset: 2px;
    }
  }
</style>
<header>
  <h1><span>Arcward</span> admin</h1>
  <nav id="tabs"></nav>
  <a href="/admin/player-reports">Player reports</a>
  <a href="/admin/email">Email</a> <a href="/admin/fabric">Suggestions</a>
  <div class="controls">
    <label>Data <select id="db"><option value="prod">production</option><option value="preview">previews</option></select></label>
    <label>Since <select id="since">
      <option value="1h">1 hour</option><option value="24h" selected>24 hours</option>
      <option value="7d">7 days</option><option value="30d">30 days</option><option value="all">all</option></select></label>
    <input id="q" type="search" placeholder="Filter" size="14">
    <label><input id="auto" type="checkbox"> live</label>
    <button id="refresh" type="button">Refresh</button>
    <span class="who">${esc(who)} · ${esc(env)}</span>
  </div>
</header>
<main id="main"></main>
<script type="module"${nonce ? ` nonce="${nonce}"` : ''}>
const API = '/admin/api';
const TABS = [
  ['summary', 'Summary'], ['capabilities', 'Capabilities'], ['errors', 'Errors'], ['reports', 'Reports and crashes'], ['events', 'Events'],
  ['perf', 'Perf'], ['sessions', 'Sessions'], ['worlds', 'Shared worlds'], ['activity', 'Activity'], ['api', 'API'],
];
const $ = (id) => document.getElementById(id);
const main = $('main');

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'onclick') n.onclick = v;
    else if (k === 'onsubmit') n.onsubmit = v;
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k instanceof Node ? k : String(k));
  return n;
}
const fmtTime = (ms) => typeof ms === 'number' ? new Date(ms).toLocaleString(undefined,
  { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
const fmtNum = (v) => typeof v === 'number' ? (Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2)) : (v ?? '');

function state() {
  const [tab, qs] = location.hash.slice(1).split('?');
  const p = new URLSearchParams(qs);
  return { tab: TABS.some(([t]) => t === tab) ? tab : (tab?.startsWith('session/') ? tab : 'summary'), p };
}
function go(tab, extra = {}) {
  const p = new URLSearchParams({ db: $('db').value, since: $('since').value, q: $('q').value, ...extra });
  for (const [k, v] of [...p]) if (!v) p.delete(k);
  location.hash = tab + (p.size ? '?' + p : '');
}
async function api(path, params = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ db: $('db').value, ...params })) if (v !== '' && v != null) p.set(k, v);
  const res = await fetch(API + path + '?' + p, { credentials: 'same-origin' });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : '')));
  if (body == null) throw new Error('Unexpected non-JSON response (HTTP ' + res.status + ')');
  return body;
}

async function apiPost(path, payload) {
  const res = await fetch(API + path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) throw new Error((body && body.error) || ('HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : '')));
  if (body == null) throw new Error('Unexpected non-JSON response (HTTP ' + res.status + ')');
  return body;
}

function sessionLink(id) {
  return id ? el('a', { href: '#session/' + encodeURIComponent(id) + '?db=' + $('db').value }, String(id).slice(0, 12)) : '';
}
function addressLink(a) {
  if (!a) return '';
  return /^\\/(r|w)\\//.test(a) ? el('a', { href: a, target: '_blank', rel: 'noopener' }, a) : a;
}
function long(text, open = false) {
  if (text == null || text === '') return '';
  const compact = typeof text === 'string' ? text : JSON.stringify(text);
  if (compact.length < 120 && !compact.includes('\\n')) return el('pre', {}, compact);
  const s = typeof text === 'string' ? text : JSON.stringify(text, null, 2);
  const d = el('details', {}, el('summary', {}, s.split('\\n')[0].slice(0, 110) + '…'), el('pre', {}, s));
  if (open) d.open = true;
  return d;
}
function errorStack(r) {
  const resolved = r.resolved_stack;
  const raw = r.stack;
  if (!resolved) return long(raw);
  if (!raw || raw === resolved) return long(resolved);
  return [long(resolved), el('details', {}, el('summary', {}, 'raw stack'), el('pre', {}, raw))];
}
function errorContext(r) {
  const d = r.data ?? (typeof r.data_json === 'string' && r.data_json ? (() => { try { return JSON.parse(r.data_json); } catch { return r.data_json; } })() : null);
  if (d == null || d === '') return '';
  const bc = Array.isArray(d.breadcrumbs) ? d.breadcrumbs.length : 0;
  const keys = typeof d === 'object' && !Array.isArray(d) ? Object.keys(d).filter((k) => k !== 'breadcrumbs').slice(0, 3).join(', ') : '';
  const label = bc ? bc + ' breadcrumb' + (bc === 1 ? '' : 's') + (keys ? ' · ' + keys : '') : (keys || 'context');
  return el('details', { 'data-error-context': '' }, el('summary', {}, label), el('pre', {}, typeof d === 'string' ? d : JSON.stringify(d, null, 2)));
}
${buildAdminReplayClientScript()}

/** cols: [key, label, kind] where kind is time | num | session | address | long | text */
function table(rows, cols, rowClass) {
  if (!rows.length) return el('p', { class: 'empty' }, 'Nothing in this window.');
  return el('table', {},
    el('thead', {}, el('tr', {}, cols.map(([, label, kind]) => el('th', kind === 'num' ? { style: 'text-align:right' } : {}, label)))),
    el('tbody', {}, rows.map((r) => el('tr', rowClass ? { class: rowClass(r) } : {}, cols.map(([key, , kind]) => {
      const v = typeof key === 'function' ? key(r) : r[key];
      switch (kind) {
        case 'time': return el('td', { class: 'time' }, fmtTime(v));
        case 'num': return el('td', { class: 'num' }, fmtNum(v));
        case 'session': return el('td', {}, sessionLink(v));
        case 'address': return el('td', {}, addressLink(v));
        case 'long': return el('td', {}, long(v));
        default: return el('td', {}, v ?? '');
      }
    })))));
}

/** A paged list: renders rows and a "Load more" button that follows next.before. */
async function paged(path, params, cols, rowClass) {
  const wrap = el('div');
  let before;
  const load = async () => {
    const page = await api(path, { ...params, before });
    wrap.querySelector('.more')?.remove();
    const t = table(page.rows, cols, rowClass);
    if (before && t.tagName === 'TABLE') wrap.querySelector('tbody').append(...t.querySelector('tbody').children);
    else wrap.append(t);
    if (page.next) {
      before = page.next.before;
      wrap.append(el('button', { class: 'more', type: 'button', onclick: () => load().catch(show) }, 'Load more'));
    }
  };
  await load();
  return wrap;
}

const CRASH_TAG_KEY_RE = new RegExp(${JSON.stringify(CRASH_TAG_KEY_RE.source)});
const FORBIDDEN_CRASH_TAG_KEYS = new Set(${JSON.stringify([...FORBIDDEN_CRASH_TAG_KEYS])});
const MAX_CRASH_TAG_VALUE_LEN = ${MAX_CRASH_TAG_VALUE_CHARS};
function validCrashTagKey(k) { return typeof k === 'string' && !FORBIDDEN_CRASH_TAG_KEYS.has(k) && CRASH_TAG_KEY_RE.test(k); }
function reportsTagHref(tagQuery) {
  const p = new URLSearchParams({ db: $('db').value, since: $('since').value, tag: tagQuery });
  for (const [k, v] of [...p]) if (!v) p.delete(k);
  return '#reports?' + p;
}
function crashTagLink(label, tagQuery) {
  return el('a', {
    href: reportsTagHref(tagQuery),
    class: 'tag-chip',
    'data-tag-filter': tagQuery,
    onclick: (ev) => { ev.preventDefault(); go('reports', { tag: tagQuery }); },
  }, label);
}
function collectCrashTagRows(crashTags) {
  if (!crashTags || typeof crashTags !== 'object' || Array.isArray(crashTags)) return [];
  const rows = [];
  for (const key of Object.keys(crashTags)) {
    if (!Object.hasOwn(crashTags, key) || !validCrashTagKey(key)) continue;
    const bucket = crashTags[key];
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
    for (const value of Object.keys(bucket)) {
      if (!Object.hasOwn(bucket, value) || value.length > MAX_CRASH_TAG_VALUE_LEN) continue;
      const count = bucket[value];
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        rows.push({ key, value, count, tagFilter: key + ':' + value });
      }
    }
  }
  rows.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key) || a.value.localeCompare(b.value));
  return rows;
}
function crashTagPills(tags) {
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return '';
  const chips = [];
  for (const k of Object.keys(tags)) {
    if (!Object.hasOwn(tags, k) || !validCrashTagKey(k)) continue;
    const val = String(tags[k]);
    if (val.length > MAX_CRASH_TAG_VALUE_LEN) continue;
    chips.push(crashTagLink(k + '=' + val, k + ':' + val));
  }
  return chips.length ? el('div', { class: 'tag-chips' }, chips) : '';
}
function formatLoafStyleCell(r) {
  const hasStyle = typeof r.styleDuration === 'number' || typeof r.forcedStyleDuration === 'number';
  if (!hasStyle) return '—';
  const parts = [];
  if (typeof r.styleDuration === 'number') parts.push('style ' + fmtNum(r.styleDuration) + ' ms');
  if (typeof r.forcedStyleDuration === 'number') parts.push('forced ' + fmtNum(r.forcedStyleDuration) + ' ms');
  return parts.join(' / ');
}
function formatLoafScriptCell(r) {
  const lines = [];
  if (r.scriptSource || r.invoker) {
    lines.push((r.scriptSource || '(inline)') + (r.invoker ? ' [' + r.invoker + ']' : ''));
  }
  if (Array.isArray(r.scripts)) {
    for (const s of r.scripts) {
      const label = (s.src || '(inline)') + (s.invoker ? ' [' + s.invoker + ']' : '') + ' ' + fmtNum(s.ms) + ' ms';
      if (!lines.includes(label)) lines.push(label);
    }
  }
  return lines.join('\\n');
}

function fmtPct(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) + '%' : '—';
}
function fmtCapNum(v) {
  return typeof v === 'number' && Number.isFinite(v) ? fmtNum(v) : '—';
}
function capTile(valueText, label, cls) {
  return el('div', { class: 'tile' }, el('b', cls ? { class: cls } : {}, String(valueText)), el('span', {}, label));
}
function capEventsLink(name, label) {
  return el('a', {
    href: '#events?q=' + encodeURIComponent(name) + '&db=' + encodeURIComponent($('db').value),
    'data-cap-event-link': name,
    onclick: (ev) => { ev.preventDefault(); go('events', { q: name }); },
  }, label || name);
}
function renderCapabilitiesOverview(caps) {
  if (!caps || typeof caps !== 'object') return null;
  const sp = caps.storagePersist || {};
  const cpu = caps.cpuPerformance || {};
  const pr = caps.computePressure || {};
  const wg = caps.webgpuCompat || {};
  const byTier = Array.isArray(cpu.byTier) ? cpu.byTier.filter((t) => (t.count || 0) > 0).map((t) => String(t.label) + ':' + fmtNum(t.count)) : [];
  const prStates = Array.isArray(pr.byState) ? pr.byState : [];
  const elevated = prStates.filter((r) => r.level >= 2).reduce((acc, r) => acc + (r.gaugeSamples || r.eventReadings || 0), 0);
  return el('section', { 'data-capabilities-summary': '' },
    el('h2', {}, 'Chrome capabilities (', el('a', {
      href: '#capabilities?db=' + encodeURIComponent($('db').value),
      'data-capabilities-link': '',
      onclick: (ev) => { ev.preventDefault(); go('capabilities'); },
    }, 'open full breakdown'), ')'),
    el('div', { class: 'tiles' },
      capTile(fmtPct(sp.grantRatePct), 'storage.persist() grant (' + fmtNum(sp.granted || 0) + ' granted / ' + fmtNum(sp.denied || 0) + ' denied; ' + fmtPct(sp.effectivePersistedPct) + ' persisted)', (sp.denied || 0) > 0 && (sp.grantRatePct ?? 100) < 50 ? 'warn' : ''),
      capTile(fmtPct(cpu.supportRatePct), 'navigator.cpuPerformance supported (' + fmtNum(cpu.samples || 0) + ' samples' + (byTier.length ? '; ' + byTier.join(', ') : '') + ')'),
      capTile(pr.avgLevel != null ? 'avg ' + fmtNum(pr.avgLevel) : '—', 'Compute Pressure (' + fmtNum(pr.stateSamples || 0) + ' gauge samples, ' + fmtNum(pr.transitionsMetric || 0) + ' transitions; ' + fmtNum(elevated) + ' serious/critical)', (pr.maxLevel ?? 0) >= 2 ? 'warn' : ''),
      capTile(fmtNum(wg.compatOnlyCount || 0) + ' (' + fmtPct(wg.rescuableSharePct) + ')', 'WebGPU compat-only rescuable (' + fmtNum(wg.probes || 0) + ' probes / ' + fmtNum(wg.renderFatalEligible || 0) + ' eligible render.fatal)', (wg.compatOnlyCount || 0) > 0 ? 'warn' : ''),
    ));
}

const views = {
  async summary({ since }) {
    const s = await api('/summary', { since });
    const t = s.totals;
    const tile = (n, label, cls) => el('div', { class: 'tile' }, el('b', cls ? { class: cls } : {}, fmtNum(n)), el('span', {}, label));
    const crashes = s.reportsByType.find((r) => r.type === 'crash')?.n ?? 0;
    const taggedCrashes = s.crashReportsWithTags ?? 0;
    const loaf = s.loafSummary || {
      count: 0, maxMs: 0, avgStyleDuration: null, maxStyleDuration: null,
      avgForcedStyleDuration: null, maxForcedStyleDuration: null, histograms: {}, topScripts: [],
    };
    const tagRows = collectCrashTagRows(s.crashTags);
    const loafHistRows = Object.entries(loaf.histograms || {}).map(([name, h]) => ({ name, ...h }));
    const loafOverviewRows = loaf.count > 0 || loafHistRows.length > 0 ? [{
      count: loaf.count ?? 0,
      maxMs: loaf.maxMs ?? 0,
      avgStyleDuration: loaf.avgStyleDuration ?? '—',
      maxStyleDuration: loaf.maxStyleDuration ?? '—',
      avgForcedStyleDuration: loaf.avgForcedStyleDuration ?? '—',
      maxForcedStyleDuration: loaf.maxForcedStyleDuration ?? '—',
    }] : [];
    return [
      el('div', { class: 'tiles' },
        tile(t.sessions, 'sessions'), tile(t.errors, 'distinct errors', t.errors ? 'bad' : ''),
        tile(t.errorHits, 'error hits'), tile(crashes, 'crashes', crashes ? 'bad' : ''),
        tile(t.reports, 'browser reports'), tile(taggedCrashes, 'tagged crash reports', taggedCrashes ? 'warn' : ''),
        tile(t.events, 'events'), tile(loaf.count ?? 0, 'LoAF events', (loaf.count ?? 0) ? 'warn' : ''),
        tile(t.spans, 'spans'), tile(t.hists, 'perf windows')),
      el('h2', {}, 'Top errors'),
      table(s.topErrors, [['count', 'Hits', 'num'], ['message', 'Message', 'long'], ['thread', 'Thread'], ['build', 'Build'], ['last_seen', 'Last seen', 'time']]),
      el('h2', {}, 'Browser reports by type'),
      table(s.reportsByType, [['type', 'Type'], ['n', 'Count', 'num']], (r) => r.type === 'crash' ? 'bad' : ''),
      el('h2', { 'data-crash-tags': '' }, 'window.crashReport tags (' + fmtNum(taggedCrashes) + ' tagged reports)'),
      tagRows.length
        ? table(tagRows, [
            [(r) => crashTagLink(r.key, r.key), 'Tag key'],
            [(r) => crashTagLink(r.value, r.tagFilter), 'Value'],
            ['count', 'Reports', 'num'],
            [(r) => el('a', {
              href: reportsTagHref(r.tagFilter),
              'data-tag-filter': r.tagFilter,
              onclick: (ev) => { ev.preventDefault(); go('reports', { tag: r.tagFilter }); },
            }, '?tag=' + r.tagFilter), 'Filter reports'],
          ])
        : el('p', { class: 'empty' }, 'No window.crashReport tags in this window.'),
      el('h2', { 'data-loaf-summary': '' }, 'LoAF summary (styleDuration, forcedStyleDuration & top scripts)'),
      table(loafOverviewRows, [
        ['count', 'Events', 'num'],
        ['maxMs', 'Max ms', 'num'],
        ['avgStyleDuration', 'Avg style ms', 'num'],
        ['maxStyleDuration', 'Max style ms', 'num'],
        ['avgForcedStyleDuration', 'Avg forced ms', 'num'],
        ['maxForcedStyleDuration', 'Max forced ms', 'num'],
      ]),
      loafHistRows.length
        ? table(loafHistRows, [
            ['name', 'Histogram'], ['windows', 'Windows', 'num'], ['samples', 'Samples', 'num'],
            ['p50', 'p50 ms', 'num'], ['p95', 'p95 ms', 'num'], ['p99', 'p99 ms', 'num'], ['max', 'max ms', 'num'],
          ])
        : null,
      el('h2', {}, 'Top LoAF scripts'),
      table(loaf.topScripts || [], [
        [(r) => r.src || '(inline)', 'Script source', 'long'],
        [(r) => r.invoker || '—', 'Invoker'],
        ['count', 'Hits', 'num'],
        ['totalMs', 'Total ms', 'num'],
        ['maxMs', 'Max ms', 'num'],
      ]),
      renderCapabilitiesOverview(s.capabilities),
      el('h2', {}, 'Builds seen'),
      table(s.builds, [['build', 'Build'], ['sessions', 'Sessions', 'num'], ['last_seen', 'Last seen', 'time']]),
      el('p', { class: 'note' }, s.analyticsEngine
        ? 'Production perf histograms (perf, counts, frames) query Workers Analytics Engine; summary totals above reflect D1 tables.'
        : 'Production sends most perf histograms to Analytics Engine, so without Analytics Engine API credentials the Perf tab shows only what reached D1.'),
    ];
  },
  async errors({ since, q }) {
    return paged('/errors', { since, q }, [
      ['last_seen', 'Last seen', 'time'], ['count', 'Hits', 'num'], ['message', 'Message', 'long'], [errorStack, 'Stack'], [errorContext, 'Context'],
      [replayCell, 'Replay'], ['thread', 'Thread'], ['build', 'Build'], ['gpu', 'GPU'], ['address', 'Where', 'address'], ['session', 'Session', 'session'],
      ['first_seen', 'First seen', 'time']]);
  },
  async reports({ since, q, tag }) {
    const tagInput = el('input', { type: 'search', name: 'tag', value: tag || '', placeholder: 'key or key:value', size: '24', 'aria-label': 'Filter browser reports by window.crashReport tag' });
    const filterBar = el('form', {
      class: 'filter-banner', 'data-reports-tag-filter': '',
      onsubmit: (ev) => { ev.preventDefault(); go('reports', { tag: tagInput.value.trim() }); },
    },
      el('label', {}, 'Tag filter (?tag=)', tagInput), el('button', { type: 'submit' }, 'Filter tag'),
      tag ? el('button', { type: 'button', onclick: () => go('reports', { tag: '' }) }, 'Clear tag') : null,
      tag ? el('span', { class: 'note' }, 'Active ?tag=' + tag) : null);
    const list = await paged('/reports', { since, q, tag }, [
      ['received_at', 'Received', 'time'], ['type', 'Type'], [(r) => crashTagPills(r.crashReport), 'Crash tags'],
      ['url', 'Page'], ['user_agent_class', 'Browser'], ['body', 'Body', 'long'], [replayCell, 'Replay'], ['build', 'Build'], ['session', 'Session', 'session']],
      (r) => r.type === 'crash' ? 'bad' : '');
    return [filterBar, list];
  },
  async events({ since, q }) {
    return paged('/events', { since, name: q }, [
      ['received_at', 'Received', 'time'], ['name', 'Name'], ['thread', 'Thread'], ['data', 'Data', 'long'],
      ['build', 'Build'], ['address', 'Where', 'address'], ['session', 'Session', 'session']]);
  },
  async perf({ since, q }) {
    const [frames, slow] = await Promise.all([api('/frames', { since }), api('/slow', { since, limit: 50 })]);
    return [
      el('h2', {}, 'Frame and timing histograms (over ' + frames.budget + ' ms p95 marked) · ', el('a', { href: '/admin/perf' }, 'Open Perf Command Center (/admin/perf) →')),
      el('p', { class: 'note' }, frames.source === 'analytics-engine'
        ? 'Source: Workers Analytics Engine (sample-interval weighted).'
        : 'Source: D1 telemetry tables.'),
      table(frames.rows, [['thread', 'Thread'], ['name', 'Name'], ['platform', 'Platform'], ['hardwareConcurrency', 'Threads', 'num'], ['quality', 'Quality'], ['windows', 'Windows', 'num'], ['samples', 'Samples', 'num'],
        ['p50', 'p50 ms', 'num'], ['p95', 'p95 ms', 'num'], ['p99', 'p99 ms', 'num'], ['max', 'max ms', 'num'], ['overBudget', 'Over', 'num']],
        (r) => r.p95 > frames.budget ? 'warn' : ''),
      el('h2', {}, 'Slow frames and long animation frames'),
      table(slow.frames, [['t0', 'At', 'time'], ['kind', 'Kind'], ['thread', 'Thread'], ['name', 'Name'], ['ms', 'ms', 'num'],
        [formatLoafStyleCell, 'Style / Forced'],
        [formatLoafScriptCell, 'Script / Invoker', 'long'],
        [(r) => r.spans.map((s) => s.name + ' ' + fmtNum(s.dur) + ' ms').join('\\n'), 'Spans inside', 'long'], ['session', 'Session', 'session']]),
      el('h2', {}, 'Slow spans'),
      await paged('/spans', { since, name: q, min_dur: 16.6 }, [['received_at', 'Received', 'time'], ['name', 'Name'],
        ['thread', 'Thread'], ['dur', 'ms', 'num'], ['build', 'Build'], ['session', 'Session', 'session']]),
    ];
  },
  async sessions({ since }) {
    return paged('/sessions', { since }, [
      ['last_seen', 'Last seen', 'time'], ['session', 'Session', 'session'], ['first_seen', 'Started', 'time'],
      ['records', 'Records', 'num'], ['events', 'Events', 'num'], ['errors', 'Errors', 'num'], ['reports', 'Reports', 'num'],
      ['build', 'Build'], ['address', 'Where', 'address']], (r) => r.errors ? 'warn' : '');
  },
  async worlds({ q }) {
    const w = await api('/world/summary');
    const a = w.actorCounts || { humanOps: 0, agentOps: 0, distinctHumans: 0, distinctAgents: 0 };
    const tile = (n, label, cls) => el('div', { class: 'tile' }, el('b', cls ? { class: cls } : {}, fmtNum(n)), el('span', {}, label));
    const authorInput = el('input', { type: 'text', name: 'authorId', placeholder: 'agent:provider:slug or human-id', size: '28', required: '' });
    const ringInput = el('input', { type: 'text', name: 'ringKey', placeholder: 'optional (blank = all rings)', size: '22' });
    const scopeSelect = el('select', { name: 'scope' },
      el('option', { value: 'edits' }, 'Shared edits (/world/rollback-edits)'),
      el('option', { value: 'world' }, 'World ops (/world/rollback)'),
    );
    const submitBtn = el('button', { type: 'submit', class: 'danger' }, 'Rollback author');
    const statusLine = el('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
    const form = el('form', {
      class: 'card-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        const authorId = authorInput.value.trim();
        const ringKey = ringInput.value.trim();
        if (!authorId) return;
        const endpoint = scopeSelect.value === 'world' ? '/world/rollback' : '/world/rollback-edits';
        submitBtn.disabled = true;
        statusLine.className = 'status-line note';
        statusLine.textContent = 'Rolling back ' + authorId + '…';
        try {
          const payload = ringKey ? { authorId, ringKey } : { authorId };
          const res = await apiPost(endpoint, payload);
          statusLine.className = 'status-line ok';
          const chunksPart = typeof res.invalidatedChunks === 'number'
            ? ', invalidated ' + fmtNum(res.invalidatedChunks) + ' chunk snapshot(s)'
            : '';
          statusLine.textContent = 'Hidden ' + fmtNum(res.hiddenCount ?? 0) + ' op(s) for ' + res.authorId +
            (res.ringKey ? ' on ' + res.ringKey : ' across all rings') + chunksPart + '.';
          setTimeout(() => { if (current() === 'worlds') render(); }, 400);
        } catch (err) {
          statusLine.className = 'status-line bad';
          statusLine.textContent = 'Rollback failed: ' + String(err.message || err);
        } finally {
          submitBtn.disabled = false;
        }
      },
    },
      el('label', {}, 'Author ID', authorInput),
      el('label', {}, 'Ring key (optional)', ringInput),
      el('label', {}, 'Target table', scopeSelect),
      submitBtn,
    );
    const ringLink = (r) => {
      const k = String(r.ringKey || '');
      return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(k) && !k.includes('..')
        ? el('a', { href: '/w/' + encodeURIComponent(k), target: '_blank', rel: 'noopener noreferrer' }, '/w/' + k)
        : k;
    };
    const visitLink = (r) => {
      const k = String(r.ringKey || '');
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(k) || k.includes('..')) return '';
      const href = 'https://arcward.app/w/' + encodeURIComponent(k) + '?flags=living-explore,live-presence,shared-edits';
      return el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Visit World');
    };
    const fillAction = (r) => el('button', {
      type: 'button',
      onclick: () => {
        authorInput.value = String(r.authorId || '');
        authorInput.focus();
      },
    }, 'Select for rollback');

    const allRings = w.topRings || [];
    const allAgents = w.topAgents || [];
    const filterInput = el('input', {
      type: 'search',
      name: 'worldFilter',
      value: q || '',
      placeholder: 'Filter by ring key, agent ID, or generator…',
      size: '34',
      'aria-label': 'Filter shared worlds and AI agents',
    });
    const filterSummary = el('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
    const ringsBox = el('div', {});
    const agentsBox = el('div', {});
    const renderFiltered = () => {
      const term = filterInput.value.trim().toLowerCase();
      const rings = term
        ? allRings.filter((r) => [r.ringKey || '', r.generator || '', r.ends || '', r.hasAgentActivity ? 'ai agent' : ''].join(' ').toLowerCase().includes(term))
        : allRings;
      const agents = term
        ? allAgents.filter((ag) => String(ag.authorId || '').toLowerCase().includes(term))
        : allAgents;
      filterSummary.textContent = term
        ? 'Showing ' + rings.length + '/' + allRings.length + ' worlds, ' + agents.length + '/' + allAgents.length + ' agents.'
        : '';
      ringsBox.replaceChildren(table(rings, [
        [ringLink, 'World'],
        ['worldOpCount', 'World ops', 'num'],
        ['editOpCount', 'Shared edits', 'num'],
        ['regionCount', 'Regions', 'num'],
        [(r) => r.hasAgentActivity ? 'yes' : 'no', 'AI activity'],
        ['lastActivityMs', 'Last activity', 'time'],
        [visitLink, 'Launch'],
      ]));
      agentsBox.replaceChildren(table(agents, [
        ['authorId', 'Agent ID'],
        ['worldOps', 'World ops', 'num'],
        ['sharedEdits', 'Shared edits', 'num'],
        ['totalOps', 'Total ops', 'num'],
        ['lastActivityMs', 'Last activity', 'time'],
        [fillAction, 'Moderation'],
      ]));
    };
    filterInput.oninput = renderFiltered;
    renderFiltered();
    const filterBar = el('div', { class: 'card-form' },
      el('label', {}, 'Filter worlds & agents', filterInput),
      filterSummary,
    );

    return [
      el('div', { class: 'tiles' },
        tile(w.totalWorldOps, 'world ops'),
        tile(w.totalSharedEdits, 'shared edits'),
        tile(w.totalSnapshots, 'chunk snapshots'),
        tile(w.activeRings24h, 'active rings (24h)'),
        tile(a.humanOps, 'human ops'),
        tile(a.agentOps, 'AI agent ops'),
        tile(a.distinctHumans, 'distinct humans'),
        tile(a.distinctAgents, 'distinct AI agents'),
        tile(w.hiddenOpsCount, 'rolled-back ops', w.hiddenOpsCount ? 'warn' : ''),
      ),
      el('h2', {}, '1-Click Author Rollback'),
      form,
      statusLine,
      el('h2', {}, 'Filter Active Worlds & AI Agents'),
      filterBar,
      el('h2', {}, 'Top Active Shared Worlds'),
      ringsBox,
      el('h2', {}, 'Top Active AI Agents'),
      agentsBox,
    ];
  },
  async activity({ q }) {
    let activeAuthor = 'all';
    let lastData = null;
    let copyResetTimer = null;
    const ringFilterInput = el('input', {
      type: 'search',
      name: 'activityRing',
      value: '',
      placeholder: 'Optional exact ring key (e.g. island-three-banded)',
      size: '30',
      'aria-label': 'Query activity for exact ring key',
    });
    const searchInput = el('input', {
      type: 'search',
      name: 'activitySearch',
      value: q || '',
      placeholder: 'Live filter worlds, generators, habitats, or authors…',
      size: '34',
      'aria-label': 'Live filter worlds, generators, habitats, or authors',
    });
    const applyBtn = el('button', { type: 'button' }, 'Apply');
    const statusLine = el('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
    const searchStatus = el('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
    const cliCode = el('code', { 'data-activity-cli-cmd': '' }, 'pnpm logs activity --remote');
    const copyCmdBtn = el('button', { type: 'button', 'data-activity-copy-cmd': '' }, 'Copy pnpm logs activity');
    const copyStatus = el('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
    const tilesBox = el('div', { class: 'tiles' });
    const milestoneBox = el('div', { 'data-activity-milestones': '' });
    const agentSummaryBox = el('div', {});
    const habitatBox = el('div', {});
    const generatorBox = el('div', {});
    const worldsBox = el('div', {});
    const feedBox = el('div', {});

    const formatCliCmd = () => {
      const parts = ['pnpm', 'logs', 'activity', '--remote'];
      if ($('db').value === 'preview') parts.push('--preview');
      const ring = ringFilterInput.value.trim();
      if (ring && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(ring) && !ring.includes('..')) parts.push('--ring', ring);
      if (activeAuthor === 'agent' || activeAuthor === 'human') parts.push('--author', activeAuthor);
      return parts.join(' ');
    };
    const updateCliCmd = () => {
      cliCode.textContent = formatCliCmd();
    };
    const copyTextFallback = async (text) => {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
      }
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      try {
        ta.select();
        document.execCommand('copy');
      } finally {
        ta.remove();
      }
    };
    copyCmdBtn.onclick = async () => {
      const cmd = formatCliCmd();
      try {
        await copyTextFallback(cmd);
        copyStatus.className = 'note ok';
        copyStatus.textContent = 'Copied: ' + cmd;
      } catch {
        copyStatus.className = 'note bad';
        copyStatus.textContent = 'Copy failed — select command text manually.';
      }
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => { copyStatus.textContent = ''; }, 3500);
    };

    const authorButtons = [
      ['all', 'All'],
      ['agent', 'AI Agents'],
      ['human', 'Humans'],
    ].map(([val, label]) => {
      const btn = el('button', {
        type: 'button',
        'aria-pressed': val === activeAuthor ? 'true' : 'false',
        onclick: () => {
          activeAuthor = val;
          for (const b of authorButtons) {
            b.setAttribute('aria-pressed', b.dataset.author === activeAuthor ? 'true' : 'false');
          }
          updateCliCmd();
          loadActivity().catch(show);
        },
      }, label);
      btn.dataset.author = val;
      return btn;
    });

    const tile = (n, label, cls) => el('div', { class: 'tile' }, el('b', cls ? { class: cls } : {}, fmtNum(n)), el('span', {}, label));
    const roleBadge = (r) => el('span', {
      class: r.authorType === 'agent' ? 'role-badge role-agent' : 'role-badge role-human',
    }, r.authorType === 'agent' ? 'AI Agent' : 'Human');
    const habitatBadge = (r) => el('span', {
      class: r.habitatType === 'open' ? 'habitat-badge habitat-open' : 'habitat-badge habitat-oneill',
    }, r.habitatLabel || 'Open Ring');
    const activityVisitLink = (r) => {
      const k = String(r.ringKey || '');
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(k) || k.includes('..')) return '';
      const href = (typeof r.visitUrl === 'string' && r.visitUrl.startsWith('/w/'))
        ? r.visitUrl
        : '/w/' + encodeURIComponent(k) + '?flags=shared-edits';
      return el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Visit World');
    };
    const buildSafeAgentCliJoin = (r) => {
      const k = String(r.ringKey || '').trim();
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(k) || k.includes('..') || k.includes(':')) return null;
      const origin = /^https?:\\/\\/[a-z0-9.-]+(?::\\d+)?$/i.test(location.origin || '')
        ? location.origin
        : 'https://arcward.app';
      const rawGen = typeof r.generator === 'string' ? r.generator.trim().toLowerCase() : '';
      const safeGen = (rawGen && rawGen !== 'ring-v1' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(rawGen)) ? rawGen : '';
      const parts = [
        'node tools/mcp-explorer/src/cli.ts explore',
        '--url ' + origin + '/mcp',
        '--ring ' + k,
        '--agent explorer',
        '--steps 6',
        '--leave-beacon',
      ];
      if (safeGen) parts.push('--generator ' + safeGen);
      if (r.habitatType === 'oneill-option-b') parts.push('--ends caps', '--bands 6', '--avoid-windows');
      else if (r.habitatType === 'oneill-option-a') parts.push('--ends caps', '--bands 1');
      return parts.join(' ');
    };
    const activityCliJoinBtn = (r) => {
      const cmd = buildSafeAgentCliJoin(r);
      if (!cmd) return '';
      const k = String(r.ringKey || '').trim();
      return el('button', {
        type: 'button',
        'data-activity-copy-cli-join': k,
        onclick: async () => {
          try {
            await copyTextFallback(cmd);
            copyStatus.className = 'note ok';
            copyStatus.textContent = 'Copied AI Agent CLI Join: ' + cmd;
          } catch {
            copyStatus.className = 'note bad';
            copyStatus.textContent = 'Copy failed — select command text manually.';
          }
          if (copyResetTimer) clearTimeout(copyResetTimer);
          copyResetTimer = setTimeout(() => { copyStatus.textContent = ''; }, 3500);
        },
      }, 'Copy AI Agent CLI Join');
    };

    const renderFilteredLists = () => {
      if (!lastData) return;
      const term = searchInput.value.trim().toLowerCase();
      const allWorlds = lastData.activeWorlds || [];
      const allEntries = lastData.entries || [];
      const worlds = term
        ? allWorlds.filter((w) => [w.ringKey || '', w.generator || '', w.habitatLabel || '', w.habitatType || ''].join(' ').toLowerCase().includes(term))
        : allWorlds;
      const entries = term
        ? allEntries.filter((e) => [e.ringKey || '', e.authorId || '', e.authorType || '', e.summary || '', e.source || ''].join(' ').toLowerCase().includes(term))
        : allEntries;
      searchStatus.textContent = term
        ? 'Filtered: ' + worlds.length + '/' + allWorlds.length + ' worlds, ' + entries.length + '/' + allEntries.length + ' entries.'
        : '';
      worldsBox.replaceChildren(table(worlds, [
        ['ringKey', 'World'],
        ['generator', 'Generator'],
        [habitatBadge, 'Habitat'],
        ['totalOps', 'Total ops', 'num'],
        ['humanOps', 'Human ops', 'num'],
        ['agentOps', 'AI agent ops', 'num'],
        ['sharedEdits', 'Shared edits', 'num'],
        ['worldOps', 'World ops', 'num'],
        ['lastActivityMs', 'Last activity', 'time'],
        [activityVisitLink, 'Launch'],
        [activityCliJoinBtn, 'AI CLI Join'],
      ]));
      feedBox.replaceChildren(table(entries, [
        ['createdAt', 'Time', 'time'],
        [roleBadge, 'Actor'],
        ['ringKey', 'World'],
        ['source', 'Source'],
        ['summary', 'Action'],
        ['authorId', 'Author'],
        [activityVisitLink, 'Launch'],
      ]));
    };

    const loadActivity = async () => {
      const ring = ringFilterInput.value.trim();
      const params = { author: activeAuthor, limit: 50 };
      if (ring) params.ring = ring;
      updateCliCmd();
      statusLine.textContent = 'Loading live activity…';
      const data = await api('/activity', params);
      lastData = data;
      const s = data.summary || {};
      const ag = data.agentSummary || { totalAgentOps: 0, distinctAgents: 0, agentSharePct: 0, agentActiveWorlds: 0, providers: [], topAgents: [] };
      tilesBox.replaceChildren(
        tile(s.totalOps ?? 0, 'total ops'),
        tile(s.humanOps ?? 0, 'human ops', 'ok'),
        tile(s.agentOps ?? 0, 'AI agent ops'),
        tile(String(ag.agentSharePct ?? 0) + '%', 'AI agent share'),
        tile(s.distinctHumans ?? 0, 'distinct humans'),
        tile(s.distinctAgents ?? 0, 'distinct AI agents'),
        tile(s.activeWorldsCount ?? 0, 'active worlds'),
        tile(s.sharedEditsCount ?? 0, 'shared edits'),
        tile(s.worldOpsCount ?? 0, 'world ops'),
      );
      const milestones = data.milestoneBreakdown || [];
      milestoneBox.replaceChildren(
        milestones.length
          ? el('div', { class: 'tiles' }, ...milestones.map((m) =>
              el('div', { class: 'tile', 'data-milestone': m.milestone },
                el('b', {}, fmtNum(m.totalOps ?? 0) + ' (' + String(m.sharePct ?? 0) + '%)'),
                el('span', {}, String(m.label || m.milestone) + ' · ' + fmtNum(m.humanOps ?? 0) + 'H / ' + fmtNum(m.agentOps ?? 0) + 'AI'),
              )))
          : el('p', { class: 'empty' }, 'No M3–M6 feature activity in this window.'),
      );
      agentSummaryBox.replaceChildren(
        el('p', { class: 'note' },
          fmtNum(ag.distinctAgents ?? 0) + ' distinct AI / MCP Explorer agent(s) active across ' +
          fmtNum(ag.agentActiveWorlds ?? 0) + ' world(s) (' + String(ag.agentSharePct ?? 0) + '% of ops).'),
        el('div', { class: 'split-grid' },
          el('div', {},
            el('h2', {}, 'Agent & MCP Providers'),
            table(ag.providers || [], [
              ['provider', 'Provider'],
              ['distinctAgents', 'Agents', 'num'],
              ['totalOps', 'Total ops', 'num'],
              ['sharedEdits', 'Shared edits', 'num'],
              ['worldOps', 'World ops', 'num'],
              ['lastActivityMs', 'Last activity', 'time'],
            ]),
          ),
          el('div', {},
            el('h2', {}, 'Top Active AI & MCP Agents'),
            table(ag.topAgents || [], [
              ['authorId', 'Agent ID'],
              ['provider', 'Provider'],
              ['worldsCount', 'Worlds', 'num'],
              ['totalOps', 'Total ops', 'num'],
              ['lastActivityMs', 'Last activity', 'time'],
            ]),
          ),
        ),
      );
      habitatBox.replaceChildren(table(data.habitatBreakdown || [], [
        [habitatBadge, 'Habitat'],
        ['worldsCount', 'Worlds', 'num'],
        ['totalOps', 'Total ops', 'num'],
        ['humanOps', 'Humans', 'num'],
        ['agentOps', 'AI Agents', 'num'],
        ['lastActivityMs', 'Last activity', 'time'],
      ]));
      generatorBox.replaceChildren(table(data.generatorBreakdown || [], [
        ['generator', 'Generator'],
        ['worldsCount', 'Worlds', 'num'],
        ['totalOps', 'Total ops', 'num'],
        ['humanOps', 'Humans', 'num'],
        ['agentOps', 'AI Agents', 'num'],
        ['lastActivityMs', 'Last activity', 'time'],
      ]));
      renderFilteredLists();
      const scopeText = data.ringKey ? 'ring ' + data.ringKey : 'all shared worlds';
      statusLine.textContent = 'Showing ' + (data.entries?.length ?? 0) + ' entries for ' + scopeText + ' (' + activeAuthor + ').';
    };

    applyBtn.onclick = () => loadActivity().catch(show);
    ringFilterInput.oninput = updateCliCmd;
    ringFilterInput.onkeydown = (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); loadActivity().catch(show); }
    };
    searchInput.oninput = renderFilteredLists;
    updateCliCmd();
    await loadActivity();

    const filterBar = el('div', { class: 'card-form' },
      el('div', { class: 'filter-group', role: 'group', 'aria-label': 'Filter by actor type' }, ...authorButtons),
      el('label', {}, 'Exact ring key (server query)', ringFilterInput),
      applyBtn,
      el('label', {}, 'Live world-slug / generator / author search', searchInput),
      searchStatus,
      statusLine,
    );
    const cliBar = el('div', { class: 'cli-bar' },
      el('span', { class: 'note' }, 'CLI:'),
      cliCode,
      copyCmdBtn,
      copyStatus,
    );

    return [
      tilesBox,
      el('h2', {}, 'Filter Live Multiplayer & AI-Agent Activity'),
      filterBar,
      cliBar,
      el('h2', {}, 'M3–M6 Feature Activity Breakdown'),
      milestoneBox,
      el('h2', {}, 'Agent & MCP Explorer Activity Summary'),
      agentSummaryBox,
      el('div', { class: 'split-grid' },
        el('div', {},
          el('h2', {}, 'Habitat Breakdown'),
          habitatBox,
        ),
        el('div', {},
          el('h2', {}, 'World Generator Breakdown'),
          generatorBox,
        ),
      ),
      el('h2', {}, 'Active Shared Worlds'),
      worldsBox,
      el('h2', {}, 'Recent Shared Activity Feed'),
      feedBox,
    ];
  },
  async capabilities({ since, q, build, session }) {
    const cleanQ = (q || '').trim();
    const sessionFilter = session || (cleanQ.startsWith('session:') ? cleanQ.slice(8).trim() : undefined);
    const buildFilter = build || (cleanQ && !cleanQ.startsWith('session:') ? cleanQ : undefined);
    const c = await api('/capabilities', { since, build: buildFilter, session: sessionFilter, limit: 25 });
    const sp = c.storagePersist || {};
    const cpu = c.cpuPerformance || {};
    const hc = cpu.hardwareConcurrency || {};
    const pr = c.computePressure || {};
    const wg = c.webgpuCompat || {};
    return [
      el('p', { class: 'note' },
        'Counts source: ' + String(c.countsSource || 'd1') +
        (c.analyticsFallback ? ' (Analytics Engine fallback to D1)' : '') +
        ' · ' + fmtNum(c.sampledEventRows || 0) + ' of ' + fmtNum(c.totalEventRows || 0) + ' capability events' +
        (c.truncated ? ' (truncated to latest 5,000 event rows)' : '') +
        (buildFilter ? ' · build ' + buildFilter : '') +
        (sessionFilter ? ' · session ' + sessionFilter : '') + '.'),
      el('p', { class: 'note' },
        'Inspect raw events: ',
        capEventsLink('storage.persist'), ' · ',
        capEventsLink('client.cpu_performance'), ' · ',
        capEventsLink('web.pressure.*', 'web.pressure.*'), ' · ',
        capEventsLink('web.gpu.compat'), ' · ',
        capEventsLink('render.fatal')),
      el('h2', { 'data-cap-section': 'storage-persist' }, '1. storage.persist() grant rates'),
      el('div', { class: 'tiles' },
        capTile(fmtPct(sp.grantRatePct), 'prompt grant rate (granted / prompted)', (sp.denied || 0) > 0 && (sp.grantRatePct ?? 100) < 50 ? 'warn' : ''),
        capTile(fmtPct(sp.effectivePersistedPct), 'effective persisted (granted + already-granted)'),
        capTile(fmtNum(sp.attempts || 0), 'persist() attempts'),
        capTile(fmtNum(sp.granted || 0), 'granted'),
        capTile(fmtNum(sp.denied || 0), 'denied', (sp.denied || 0) > 0 ? 'warn' : ''),
        capTile(fmtNum(sp.alreadyGranted || 0), 'already granted'),
        capTile(fmtNum((sp.unsupported || 0) + (sp.error || 0)), 'unsupported / error'),
      ),
      el('div', { class: 'split-grid' },
        el('div', {},
          el('h2', {}, 'Persistence by outcome & reason'),
          table(sp.byOutcome || [], [['outcome', 'Outcome'], ['count', 'Count', 'num'], [(r) => fmtPct(r.sharePct), 'Share']]),
          table(sp.byReason || [], [['reason', 'Reason'], ['count', 'Events', 'num']]),
        ),
        el('div', {},
          el('h2', {}, 'Persistence by trigger'),
          table(sp.byTrigger || [], [
            ['trigger', 'Trigger'],
            ['attempts', 'Attempts', 'num'],
            ['granted', 'Granted', 'num'],
            ['denied', 'Denied', 'num'],
            ['alreadyGranted', 'Already', 'num'],
            [(r) => fmtPct(r.grantRatePct), 'Grant rate'],
          ]),
        ),
      ),
      el('h2', { 'data-cap-section': 'cpu-performance' }, '2. navigator.cpuPerformance tiers'),
      el('div', { class: 'tiles' },
        capTile(fmtNum(cpu.samples || 0), 'samples'),
        capTile(fmtPct(cpu.supportRatePct), 'API supported share'),
        capTile(fmtNum(cpu.supportedCount || 0), 'supported'),
        capTile(fmtNum(cpu.unsupportedCount || 0), 'unsupported'),
        capTile(fmtCapNum(hc.avg), 'avg hardwareConcurrency (min ' + fmtCapNum(hc.min) + ' / max ' + fmtCapNum(hc.max) + ')'),
      ),
      el('div', { class: 'split-grid' },
        el('div', {},
          el('h2', {}, 'CPU performance tier breakdown'),
          table(cpu.byTier || [], [
            ['tier', 'Tier', 'num'],
            ['label', 'Label'],
            ['count', 'Samples', 'num'],
            [(r) => fmtPct(r.sharePct), 'Share'],
          ]),
        ),
        el('div', {},
          el('h2', {}, 'hardwareConcurrency distribution'),
          table(hc.distribution || [], [
            ['cores', 'Logical cores', 'num'],
            ['count', 'Samples', 'num'],
          ]),
        ),
      ),
      el('h2', { 'data-cap-section': 'compute-pressure' }, '3. Compute Pressure states'),
      el('div', { class: 'tiles' },
        capTile(fmtNum(pr.stateSamples || 0), '1Hz gauge samples (web.pressure.state)'),
        capTile(fmtNum(pr.transitionsMetric || 0), 'state transitions'),
        capTile(fmtCapNum(pr.avgLevel), 'average level (0–3)'),
        capTile(fmtCapNum(pr.maxLevel), 'max level observed', (pr.maxLevel ?? 0) >= 2 ? 'warn' : ''),
        capTile(fmtNum(pr.sessions || 0), 'sessions with pressure events'),
      ),
      el('div', { class: 'split-grid' },
        el('div', {},
          el('h2', {}, 'Pressure distribution by state'),
          table(pr.byState || [], [
            ['state', 'State'],
            ['level', 'Level', 'num'],
            ['gaugeSamples', 'Gauge samples', 'num'],
            ['eventReadings', 'Event readings', 'num'],
            [(r) => fmtPct(r.sharePct), 'Share'],
          ], (r) => r.level >= 2 ? 'warn' : ''),
        ),
        el('div', {},
          el('h2', {}, 'Pressure transitions & sources'),
          table(pr.transitions || [], [
            [(r) => String(r.from) + ' -> ' + String(r.to), 'Transition'],
            ['count', 'Count', 'num'],
          ]),
          table(pr.bySource || [], [
            ['source', 'Source'],
            ['count', 'Events', 'num'],
          ]),
        ),
      ),
      el('h2', { 'data-cap-section': 'webgpu-compat' }, '4. WebGPU compatibility-mode probes'),
      el('div', { class: 'tiles' },
        capTile(fmtNum(wg.probes || 0), 'compat probes (web.gpu.compat)'),
        capTile(fmtNum(wg.compatOnlyCount || 0), 'compat-only adapters (rescuable)', (wg.compatOnlyCount || 0) > 0 ? 'warn' : ''),
        capTile(fmtPct(wg.rescuableSharePct), 'rescuable share of eligible render.fatal'),
        capTile(fmtNum(wg.renderFatalEligible || 0), 'eligible render.fatal (no-adapter / device-create)'),
        capTile(fmtNum(wg.coreSupportedCount || 0), 'core WebGPU worked'),
        capTile(fmtNum(wg.noneFoundCount || 0), 'no compat adapter found'),
      ),
      el('div', { class: 'split-grid' },
        el('div', {},
          el('h2', {}, 'Failures & probes by category'),
          table(wg.byCategory || [], [
            ['category', 'Category'],
            ['renderFatal', 'render.fatal', 'num'],
            ['probes', 'Probes', 'num'],
            ['compatOnly', 'Compat-only', 'num'],
          ]),
        ),
        el('div', {},
          el('h2', {}, 'Probed GPU vendors'),
          table(wg.byVendor || [], [
            ['vendor', 'Vendor'],
            ['probes', 'Probes', 'num'],
            ['compatOnly', 'Compat-only', 'num'],
            ['coreSupported', 'Core ok', 'num'],
          ]),
        ),
      ),
      el('h2', {}, 'Probed compatibility adapters'),
      table(wg.adapters || [], [
        ['vendor', 'Vendor'],
        ['architecture', 'Arch'],
        ['device', 'Device'],
        ['description', 'Description'],
        ['probes', 'Probes', 'num'],
        ['compatOnly', 'Compat-only', 'num'],
        ['coreSupported', 'Core ok', 'num'],
      ]),
      el('h2', {}, 'Recent capability events'),
      table(c.recentEvents || [], [
        ['received_at', 'Received', 'time'],
        ['name', 'Event'],
        ['build', 'Build'],
        ['session', 'Session', 'session'],
        ['data', 'Data', 'long'],
      ]),
    ];
  },
  async api() {
    const idx = await api('');
    return [el('p', {}, idx.about), el('p', {}, idx.auth),
      el('h2', {}, 'Common parameters'), table(Object.entries(idx.common).map(([k, v]) => ({ k, v })), [['k', 'Name'], ['v', 'Meaning']]),
      el('h2', {}, 'Endpoints'), table(Object.entries(idx.endpoints).map(([k, v]) => ({ k, about: v.about, params: v.params.join(', ') })),
        [[(r) => el('a', { href: r.k.includes('<') ? '#api' : r.k + '?since=24h', target: '_blank', rel: 'noopener' }, r.k), 'Path'], ['about', 'What'], ['params', 'Parameters']])];
  },
  async session(_, id, offset) {
    const s = await api('/sessions/' + encodeURIComponent(id), { offset });
    const more = s.next
      ? el('p', { class: 'note' }, 'Rows ' + (s.offset + 1) + ' to ' + (s.offset + s.limit) + ' of each list; more in: ' + s.truncated.join(', ') + '. ',
          el('a', { href: '#session/' + encodeURIComponent(id) + '?db=' + s.db + '&offset=' + s.next.offset }, 'Next rows'))
      : (s.offset ? el('p', { class: 'note' }, 'From row ' + (s.offset + 1) + ' of each list.') : null);
    return [
      el('h2', {}, 'Session ' + id),
      more,
      el('h2', {}, 'Errors (' + s.errors.length + ')'),
      table(s.errors, [['last_seen', 'Last seen', 'time'], ['message', 'Message', 'long'], [errorStack, 'Stack'], [errorContext, 'Context'], ['thread', 'Thread']]),
      el('h2', {}, 'Browser reports (' + s.reports.length + ')'),
      table(s.reports, [['received_at', 'Received', 'time'], ['type', 'Type'], ['body', 'Body', 'long']]),
      el('h2', {}, 'Events (' + s.events.length + ')'),
      table(s.events, [['t', 'At', 'time'], ['name', 'Name'], ['thread', 'Thread'], ['data', 'Data', 'long'], ['address', 'Where', 'address']]),
      el('h2', {}, 'Perf windows (' + s.hists.length + ')'),
      table(s.hists, [['t', 'At', 'time'], ['thread', 'Thread'], ['name', 'Name'], ['count', 'n', 'num'], ['p50', 'p50', 'num'], ['p95', 'p95', 'num'], ['max', 'max', 'num']]),
      el('h2', {}, 'Spans (' + s.spans.length + ')'),
      table(s.spans, [['t0', 'At', 'time'], ['thread', 'Thread'], ['name', 'Name'], ['dur', 'ms', 'num']]),
    ];
  },
};

function show(e) { main.replaceChildren(el('p', { class: 'error' }, String(e.message || e))); }

let seq = 0;
async function render() {
  const { tab, p } = state();
  if (p.has('db')) $('db').value = p.get('db');
  if (p.has('since')) $('since').value = p.get('since');
  $('q').value = p.get('q') ?? '';
  $('tabs').replaceChildren(...TABS.map(([t, label]) =>
    el('a', { href: '#' + t, ...(t === tab ? { 'aria-current': 'page' } : {}), onclick: (ev) => { ev.preventDefault(); go(t); } }, label)));
  const my = ++seq;
  try {
    const args = { since: $('since').value, q: $('q').value, tag: p.get('tag') ?? '' };
    const out = tab.startsWith('session/')
      ? await views.session(args, decodeURIComponent(tab.slice(8)), p.get('offset') ?? '')
      : await views[tab](args);
    if (my === seq) main.replaceChildren(...[out].flat().filter((x) => x != null));
  } catch (e) { if (my === seq) show(e); }
}
const current = () => state().tab;
const syncFilters = () => {
  const { tab, p } = state();
  const tag = tab === 'reports' ? (p.get('tag') ?? '') : '';
  go(tab, tag ? { tag } : {});
};
$('db').onchange = $('since').onchange = syncFilters;
$('q').onchange = syncFilters;
$('refresh').onclick = render;
let timer;
$('auto').onchange = () => { clearInterval(timer); if ($('auto').checked) timer = setInterval(render, 15000); };
addEventListener('hashchange', render);
render();
</script>
</html>`;
}
