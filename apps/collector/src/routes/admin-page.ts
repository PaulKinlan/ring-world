// The admin page: one HTML document with no build step that reads /admin/api. Every
// value from the database is put on the page with textContent, never as HTML.
export { buildActivityVisitUrl } from './admin-activity.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const VALID_RING_KEY_RE = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,63}$/i;
const VISIT_WORLD_FLAGS = 'living-explore,live-presence,shared-edits';

/**
 * Builds a validated 1-click Visit World launch URL for `/admin#worlds`.
 * Returns `null` if `ringKey` fails the canonical ring-key pattern.
 */
export function buildVisitWorldUrl(ringKey: string): string | null {
  const k = typeof ringKey === 'string' ? ringKey.trim() : '';
  if (!VALID_RING_KEY_RE.test(k)) return null;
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

export function adminPage(who: string, env: string): string {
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
  @media (forced-colors: active) {
    .filter-group button[aria-pressed="true"] { background: Highlight; color: HighlightText; border-color: Highlight; forced-color-adjust: none; }
  }
</style>
<header>
  <h1><span>Arcward</span> admin</h1>
  <nav id="tabs"></nav>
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
<script type="module">
const API = '/admin/api';
const TABS = [
  ['summary', 'Summary'], ['errors', 'Errors'], ['reports', 'Reports and crashes'], ['events', 'Events'],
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

const views = {
  async summary({ since }) {
    const s = await api('/summary', { since });
    const t = s.totals;
    const tile = (n, label, cls) => el('div', { class: 'tile' }, el('b', cls ? { class: cls } : {}, fmtNum(n)), el('span', {}, label));
    const crashes = s.reportsByType.find((r) => r.type === 'crash')?.n ?? 0;
    return [
      el('div', { class: 'tiles' },
        tile(t.sessions, 'sessions'), tile(t.errors, 'distinct errors', t.errors ? 'bad' : ''),
        tile(t.errorHits, 'error hits'), tile(crashes, 'crashes', crashes ? 'bad' : ''),
        tile(t.reports, 'browser reports'), tile(t.events, 'events'), tile(t.spans, 'spans'), tile(t.hists, 'perf windows')),
      el('h2', {}, 'Top errors'),
      table(s.topErrors, [['count', 'Hits', 'num'], ['message', 'Message', 'long'], ['thread', 'Thread'], ['build', 'Build'], ['last_seen', 'Last seen', 'time']]),
      el('h2', {}, 'Browser reports by type'),
      table(s.reportsByType, [['type', 'Type'], ['n', 'Count', 'num']], (r) => r.type === 'crash' ? 'bad' : ''),
      el('h2', {}, 'Builds seen'),
      table(s.builds, [['build', 'Build'], ['sessions', 'Sessions', 'num'], ['last_seen', 'Last seen', 'time']]),
      el('p', { class: 'note' }, s.analyticsEngine
        ? 'Production perf histograms (perf, counts, frames) query Workers Analytics Engine; summary totals above reflect D1 tables.'
        : 'Production sends most perf histograms to Analytics Engine, so without Analytics Engine API credentials the Perf tab shows only what reached D1.'),
    ];
  },
  async errors({ since, q }) {
    return paged('/errors', { since, q }, [
      ['last_seen', 'Last seen', 'time'], ['count', 'Hits', 'num'], ['message', 'Message', 'long'], [errorStack, 'Stack'],
      ['thread', 'Thread'], ['build', 'Build'], ['gpu', 'GPU'], ['address', 'Where', 'address'], ['session', 'Session', 'session'],
      ['first_seen', 'First seen', 'time']]);
  },
  async reports({ since, q }) {
    return paged('/reports', { since, q }, [
      ['received_at', 'Received', 'time'], ['type', 'Type'], ['url', 'Page'], ['user_agent_class', 'Browser'],
      ['body', 'Body', 'long'], ['build', 'Build'], ['session', 'Session', 'session']], (r) => r.type === 'crash' ? 'bad' : '');
  },
  async events({ since, q }) {
    return paged('/events', { since, name: q }, [
      ['received_at', 'Received', 'time'], ['name', 'Name'], ['thread', 'Thread'], ['data', 'Data', 'long'],
      ['build', 'Build'], ['address', 'Where', 'address'], ['session', 'Session', 'session']]);
  },
  async perf({ since, q }) {
    const [frames, slow] = await Promise.all([api('/frames', { since }), api('/slow', { since, limit: 50 })]);
    return [
      el('h2', {}, 'Frame and timing histograms (over ' + frames.budget + ' ms p95 marked)'),
      el('p', { class: 'note' }, frames.source === 'analytics-engine'
        ? 'Source: Workers Analytics Engine (sample-interval weighted).'
        : 'Source: D1 telemetry tables.'),
      table(frames.rows, [['thread', 'Thread'], ['name', 'Name'], ['windows', 'Windows', 'num'], ['samples', 'Samples', 'num'],
        ['p50', 'p50 ms', 'num'], ['p95', 'p95 ms', 'num'], ['p99', 'p99 ms', 'num'], ['max', 'max ms', 'num'], ['overBudget', 'Over', 'num']],
        (r) => r.p95 > frames.budget ? 'warn' : ''),
      el('h2', {}, 'Slow frames and long animation frames'),
      table(slow.frames, [['t0', 'At', 'time'], ['kind', 'Kind'], ['thread', 'Thread'], ['name', 'Name'], ['ms', 'ms', 'num'],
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
      return /^[a-z0-9][a-z0-9._:-]{0,63}$/i.test(k)
        ? el('a', { href: '/w/' + encodeURIComponent(k), target: '_blank', rel: 'noopener noreferrer' }, '/w/' + k)
        : k;
    };
    const visitLink = (r) => {
      const k = String(r.ringKey || '');
      if (!/^[a-z0-9][a-z0-9._:-]{0,63}$/i.test(k)) return '';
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
    const ringFilterInput = el('input', {
      type: 'search',
      name: 'activityRing',
      value: q || '',
      placeholder: 'Optional ring key (e.g. island-three-banded)',
      size: '30',
      'aria-label': 'Filter activity by ring key',
    });
    const applyBtn = el('button', { type: 'button' }, 'Apply');
    const statusLine = el('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
    const tilesBox = el('div', { class: 'tiles' });
    const worldsBox = el('div', {});
    const feedBox = el('div', {});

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
    const activityVisitLink = (r) => {
      const k = String(r.ringKey || '');
      if (!/^(?!.*..)[a-z0-9][a-z0-9._-]{0,63}$/i.test(k)) return '';
      const href = '/w/' + encodeURIComponent(k) + '?flags=shared-edits';
      return el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, 'Visit World');
    };

    const loadActivity = async () => {
      const ring = ringFilterInput.value.trim();
      const params = { author: activeAuthor, limit: 50 };
      if (ring) params.ring = ring;
      statusLine.textContent = 'Loading live activity…';
      const data = await api('/activity', params);
      const s = data.summary || {};
      tilesBox.replaceChildren(
        tile(s.totalOps ?? 0, 'total ops'),
        tile(s.humanOps ?? 0, 'human ops', 'ok'),
        tile(s.agentOps ?? 0, 'AI agent ops'),
        tile(s.distinctHumans ?? 0, 'distinct humans'),
        tile(s.distinctAgents ?? 0, 'distinct AI agents'),
        tile(s.activeWorldsCount ?? 0, 'active worlds'),
        tile(s.sharedEditsCount ?? 0, 'shared edits'),
        tile(s.worldOpsCount ?? 0, 'world ops'),
      );
      worldsBox.replaceChildren(table(data.activeWorlds || [], [
        ['ringKey', 'World'],
        ['totalOps', 'Total ops', 'num'],
        ['humanOps', 'Human ops', 'num'],
        ['agentOps', 'AI agent ops', 'num'],
        ['sharedEdits', 'Shared edits', 'num'],
        ['worldOps', 'World ops', 'num'],
        ['lastActivityMs', 'Last activity', 'time'],
        [activityVisitLink, 'Launch'],
      ]));
      feedBox.replaceChildren(table(data.entries || [], [
        ['createdAt', 'Time', 'time'],
        [roleBadge, 'Actor'],
        ['ringKey', 'World'],
        ['source', 'Source'],
        ['summary', 'Action'],
        ['authorId', 'Author'],
        [activityVisitLink, 'Launch'],
      ]));
      const scopeText = data.ringKey ? 'ring ' + data.ringKey : 'all shared worlds';
      statusLine.textContent = 'Showing ' + (data.entries?.length ?? 0) + ' entries for ' + scopeText + ' (' + activeAuthor + ').';
    };

    applyBtn.onclick = () => loadActivity().catch(show);
    ringFilterInput.onkeydown = (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); loadActivity().catch(show); }
    };
    await loadActivity();

    const filterBar = el('div', { class: 'card-form' },
      el('div', { class: 'filter-group', role: 'group', 'aria-label': 'Filter by actor type' }, ...authorButtons),
      el('label', {}, 'Ring key (optional)', ringFilterInput),
      applyBtn,
      statusLine,
    );

    return [
      tilesBox,
      el('h2', {}, 'Filter Live Multiplayer & AI-Agent Activity'),
      filterBar,
      el('h2', {}, 'Active Shared Worlds'),
      worldsBox,
      el('h2', {}, 'Recent Shared Activity Feed'),
      feedBox,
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
      table(s.errors, [['last_seen', 'Last seen', 'time'], ['message', 'Message', 'long'], [errorStack, 'Stack'], ['thread', 'Thread']]),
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
    const args = { since: $('since').value, q: $('q').value };
    const out = tab.startsWith('session/')
      ? await views.session(args, decodeURIComponent(tab.slice(8)), p.get('offset') ?? '')
      : await views[tab](args);
    if (my === seq) main.replaceChildren(...[out].flat());
  } catch (e) { if (my === seq) show(e); }
}
const current = () => state().tab;
$('db').onchange = $('since').onchange = () => go(current());
$('q').onchange = () => go(current());
$('refresh').onclick = render;
let timer;
$('auto').onchange = () => { clearInterval(timer); if ($('auto').checked) timer = setInterval(render, 15000); };
addEventListener('hashchange', render);
render();
</script>
</html>`;
}
