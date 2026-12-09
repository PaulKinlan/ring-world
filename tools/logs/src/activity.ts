// Live Human & AI-Agent shared-world activity (`pnpm logs activity [--remote] [--preview] [--ring <key>] [--author all|agent|human] [--limit <n>] [--json]`).
// Matches the exact response schema of `GET /admin/api/activity` (`apps/collector/src/routes/admin-activity.ts`).
import type { DatabaseSync } from 'node:sqlite';
import { time } from './format.ts';

export type ActivityAuthorFilter = 'all' | 'agent' | 'human';
export type ActivityAuthorType = 'agent' | 'human';
export type ActivitySource = 'shared_edit' | 'world_op';

export const MAX_ACTIVITY_LIMIT = 100;
const DEFAULT_ACTIVITY_LIMIT = 50;
const MAX_ACTIVE_WORLDS = 25;
const VALID_RING_KEY_RE = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface ActivityWorldRow {
  readonly ringKey: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
  readonly visitUrl: string | null;
}

export interface ActivityEntry {
  readonly source: ActivitySource;
  readonly seq: number;
  readonly ringKey: string;
  readonly region: { readonly rs: number; readonly ru: number };
  readonly kind: string;
  readonly action: string;
  readonly entityId: string;
  readonly authorId: string;
  readonly authorType: ActivityAuthorType;
  readonly createdAt: number;
  readonly simTimeS: number;
  readonly summary: string;
  readonly visitUrl: string | null;
}

export interface ActivitySummary {
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEditsCount: number;
  readonly worldOpsCount: number;
  readonly distinctHumans: number;
  readonly distinctAgents: number;
  readonly activeWorldsCount: number;
}

export interface ActivityReport {
  readonly db: 'prod' | 'preview';
  readonly scope: 'ring' | 'global';
  readonly ringKey: string | null;
  readonly authorFilter: ActivityAuthorFilter;
  readonly limit: number;
  readonly summary: ActivitySummary;
  readonly activeWorlds: readonly ActivityWorldRow[];
  readonly entries: readonly ActivityEntry[];
}

export interface LocalActivityOptions {
  readonly ring?: string;
  readonly author?: ActivityAuthorFilter;
  readonly limit?: number;
}

interface RawOpRow {
  readonly seq: number;
  readonly ring_key: string;
  readonly rs: number;
  readonly ru: number;
  readonly kind: string;
  readonly action: string;
  readonly entity_id: string;
  readonly author_id: string;
  readonly author_kind: string;
  readonly sim_time_s: number;
  readonly created_at: number;
  readonly payload_json: string;
}

interface RawWorldAggRow {
  readonly ring_key: string;
  readonly total_ops: number;
  readonly human_ops: number;
  readonly agent_ops: number;
  readonly last_activity_ms: number;
}

interface RawAuthorRow {
  readonly author_id: string;
  readonly author_kind: string;
}

function asNonNegNum(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

function asFiniteNum(raw: unknown, fallback = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function asObj(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function buildVisitUrl(ringKey: string): string | null {
  const k = ringKey.trim();
  if (!VALID_RING_KEY_RE.test(k)) return null;
  return `/w/${encodeURIComponent(k)}?flags=shared-edits`;
}

function classifyAuthor(authorKind: string, authorId: string): ActivityAuthorType {
  if (authorKind === 'agent' || authorId.startsWith('agent:')) return 'agent';
  return 'human';
}

function summarizeOp(kind: string, action: string, payloadJson: string): string {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    const p = asObj(parsed);
    if (p) {
      const detail =
        typeof p.partId === 'string'
          ? p.partId
          : typeof p.motif === 'string'
            ? p.motif
            : typeof p.tone === 'string'
              ? p.tone
              : '';
      if (detail) return `${kind} ${action} (${detail})`.trim();
    }
  } catch {
    // Ignore malformed payload JSON.
  }
  return `${kind} ${action}`.trim();
}

/** Validates a JSON object returned by `GET /admin/api/activity` (returns `null` if malformed). */
export function parseActivityReport(body: Record<string, unknown>): ActivityReport | null {
  const rawSummary = asObj(body.summary);
  if (!rawSummary) return null;

  const totalOps = asNonNegNum(rawSummary.totalOps);
  const humanOps = asNonNegNum(rawSummary.humanOps);
  const agentOps = asNonNegNum(rawSummary.agentOps);
  const sharedEditsCount = asNonNegNum(rawSummary.sharedEditsCount);
  const worldOpsCount = asNonNegNum(rawSummary.worldOpsCount);
  const distinctHumans = asNonNegNum(rawSummary.distinctHumans);
  const distinctAgents = asNonNegNum(rawSummary.distinctAgents);
  const activeWorldsCount = asNonNegNum(rawSummary.activeWorldsCount);
  if (
    totalOps === null ||
    humanOps === null ||
    agentOps === null ||
    sharedEditsCount === null ||
    worldOpsCount === null ||
    distinctHumans === null ||
    distinctAgents === null ||
    activeWorldsCount === null
  ) {
    return null;
  }

  if (!Array.isArray(body.activeWorlds) || !Array.isArray(body.entries)) {
    return null;
  }

  const activeWorlds: ActivityWorldRow[] = [];
  for (const item of body.activeWorlds) {
    const w = asObj(item);
    if (!w || typeof w.ringKey !== 'string') continue;
    activeWorlds.push({
      ringKey: w.ringKey,
      totalOps: asNonNegNum(w.totalOps) ?? 0,
      humanOps: asNonNegNum(w.humanOps) ?? 0,
      agentOps: asNonNegNum(w.agentOps) ?? 0,
      sharedEdits: asNonNegNum(w.sharedEdits) ?? 0,
      worldOps: asNonNegNum(w.worldOps) ?? 0,
      lastActivityMs: asNonNegNum(w.lastActivityMs) ?? 0,
      visitUrl: typeof w.visitUrl === 'string' ? w.visitUrl : null,
    });
  }

  const entries: ActivityEntry[] = [];
  for (const item of body.entries) {
    const e = asObj(item);
    if (!e || typeof e.ringKey !== 'string' || typeof e.authorId !== 'string') continue;
    const reg = asObj(e.region);
    entries.push({
      source: e.source === 'shared_edit' ? 'shared_edit' : 'world_op',
      seq: asNonNegNum(e.seq) ?? 0,
      ringKey: e.ringKey,
      region: { rs: asFiniteNum(reg?.rs), ru: asFiniteNum(reg?.ru) },
      kind: typeof e.kind === 'string' ? e.kind : '',
      action: typeof e.action === 'string' ? e.action : '',
      entityId: typeof e.entityId === 'string' ? e.entityId : '',
      authorId: e.authorId,
      authorType: e.authorType === 'agent' ? 'agent' : 'human',
      createdAt: asNonNegNum(e.createdAt) ?? 0,
      simTimeS: asFiniteNum(e.simTimeS),
      summary: typeof e.summary === 'string' ? e.summary : '',
      visitUrl: typeof e.visitUrl === 'string' ? e.visitUrl : null,
    });
  }

  const authorFilter: ActivityAuthorFilter =
    body.authorFilter === 'agent' || body.authorFilter === 'human' || body.authorFilter === 'all'
      ? body.authorFilter
      : 'all';

  return {
    db: body.db === 'preview' ? 'preview' : 'prod',
    scope: body.scope === 'ring' ? 'ring' : 'global',
    ringKey: typeof body.ringKey === 'string' && body.ringKey.length > 0 ? body.ringKey : null,
    authorFilter,
    limit: asNonNegNum(body.limit) ?? DEFAULT_ACTIVITY_LIMIT,
    summary: {
      totalOps,
      humanOps,
      agentOps,
      sharedEditsCount,
      worldOpsCount,
      distinctHumans,
      distinctAgents,
      activeWorldsCount,
    },
    activeWorlds,
    entries,
  };
}

function isMissingTableError(err: unknown): boolean {
  if (!(err instanceof Error)) return /no such table/i.test(String(err));
  if (/no such table/i.test(err.message)) return true;
  if (err.cause instanceof Error && /no such table/i.test(err.cause.message)) return true;
  return false;
}

function safeAll<T>(db: DatabaseSync, sql: string, params: readonly (string | number)[] = []): T[] {
  try {
    return db.prepare(sql).all(...params) as T[];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

function buildWhereClause(
  ringKey: string | undefined,
  authorFilter: ActivityAuthorFilter,
): { readonly sql: string; readonly params: (string | number)[] } {
  const clauses: string[] = ['hidden = 0'];
  const params: (string | number)[] = [];
  if (ringKey) {
    clauses.push('ring_key = ?');
    params.push(ringKey);
  }
  if (authorFilter === 'agent') {
    clauses.push("(author_kind = 'agent' OR author_id LIKE 'agent:%')");
  } else if (authorFilter === 'human') {
    clauses.push("(author_kind != 'agent' AND author_id NOT LIKE 'agent:%')");
  }
  return { sql: `WHERE ${clauses.join(' AND ')}`, params };
}

/**
 * Queries live shared-world Human vs AI Agent activity from a local dev SQLite database
 * (`shared_edit_ops` + `world_ops`, `hidden = 0`), degrading cleanly if tables are absent.
 */
export function queryLocalActivity(
  db: DatabaseSync,
  opts: Readonly<LocalActivityOptions> = {},
): ActivityReport {
  const ringKey = opts.ring?.trim() || undefined;
  const authorFilter: ActivityAuthorFilter = opts.author ?? 'all';
  const rawLimit = opts.limit ?? DEFAULT_ACTIVITY_LIMIT;
  const limit = Math.max(1, Math.min(MAX_ACTIVITY_LIMIT, Math.floor(rawLimit)));

  const scopeWhere = buildWhereClause(ringKey, 'all');
  const feedWhere = buildWhereClause(ringKey, authorFilter);

  const aggSelect = `
    SELECT ring_key,
           COUNT(*) AS total_ops,
           SUM(CASE WHEN author_kind = 'agent' OR author_id LIKE 'agent:%' THEN 1 ELSE 0 END) AS agent_ops,
           SUM(CASE WHEN author_kind != 'agent' AND author_id NOT LIKE 'agent:%' THEN 1 ELSE 0 END) AS human_ops,
           MAX(created_at) AS last_activity_ms`;

  const rowSelect = `
    SELECT seq, ring_key, rs, ru, kind, action, entity_id, author_id, author_kind,
           sim_time_s, created_at, payload_json`;

  const editWorldRows = safeAll<RawWorldAggRow>(
    db,
    `${aggSelect} FROM shared_edit_ops ${scopeWhere.sql} GROUP BY ring_key`,
    scopeWhere.params,
  );
  const opWorldRows = safeAll<RawWorldAggRow>(
    db,
    `${aggSelect} FROM world_ops ${scopeWhere.sql} GROUP BY ring_key`,
    scopeWhere.params,
  );
  const editAuthors = safeAll<RawAuthorRow>(
    db,
    `SELECT DISTINCT author_id, author_kind FROM shared_edit_ops ${scopeWhere.sql}`,
    scopeWhere.params,
  );
  const opAuthors = safeAll<RawAuthorRow>(
    db,
    `SELECT DISTINCT author_id, author_kind FROM world_ops ${scopeWhere.sql}`,
    scopeWhere.params,
  );
  const recentEdits = safeAll<RawOpRow>(
    db,
    `${rowSelect} FROM shared_edit_ops ${feedWhere.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`,
    [...feedWhere.params, limit],
  );
  const recentWorldOps = safeAll<RawOpRow>(
    db,
    `${rowSelect} FROM world_ops ${feedWhere.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`,
    [...feedWhere.params, limit],
  );

  let sharedEditsCount = 0;
  let worldOpsCount = 0;
  let humanOps = 0;
  let agentOps = 0;

  const worldsMap = new Map<
    string,
    {
      ringKey: string;
      totalOps: number;
      humanOps: number;
      agentOps: number;
      sharedEdits: number;
      worldOps: number;
      lastActivityMs: number;
    }
  >();

  const accumulate = (row: RawWorldAggRow, isEdit: boolean) => {
    const k = String(row.ring_key);
    const total = Number(row.total_ops) || 0;
    const h = Number(row.human_ops) || 0;
    const a = Number(row.agent_ops) || 0;
    const lastMs = Number(row.last_activity_ms) || 0;
    if (isEdit) sharedEditsCount += total;
    else worldOpsCount += total;
    humanOps += h;
    agentOps += a;

    const prev = worldsMap.get(k);
    if (prev) {
      prev.totalOps += total;
      prev.humanOps += h;
      prev.agentOps += a;
      if (isEdit) prev.sharedEdits += total;
      else prev.worldOps += total;
      prev.lastActivityMs = Math.max(prev.lastActivityMs, lastMs);
    } else {
      worldsMap.set(k, {
        ringKey: k,
        totalOps: total,
        humanOps: h,
        agentOps: a,
        sharedEdits: isEdit ? total : 0,
        worldOps: isEdit ? 0 : total,
        lastActivityMs: lastMs,
      });
    }
  };

  for (const r of editWorldRows) accumulate(r, true);
  for (const r of opWorldRows) accumulate(r, false);

  const distinctHumansSet = new Set<string>();
  const distinctAgentsSet = new Set<string>();
  for (const r of [...editAuthors, ...opAuthors]) {
    const id = String(r.author_id);
    if (classifyAuthor(String(r.author_kind), id) === 'agent') distinctAgentsSet.add(id);
    else distinctHumansSet.add(id);
  }

  const activeWorlds: ActivityWorldRow[] = [...worldsMap.values()]
    .filter((w) => {
      if (authorFilter === 'agent') return w.agentOps > 0;
      if (authorFilter === 'human') return w.humanOps > 0;
      return true;
    })
    .sort(
      (a, b) =>
        b.lastActivityMs - a.lastActivityMs ||
        b.totalOps - a.totalOps ||
        a.ringKey.localeCompare(b.ringKey),
    )
    .slice(0, MAX_ACTIVE_WORLDS)
    .map((w) => ({ ...w, visitUrl: buildVisitUrl(w.ringKey) }));

  const toEntry = (row: RawOpRow, source: ActivitySource): ActivityEntry => {
    const k = String(row.ring_key);
    const authorId = String(row.author_id);
    const authorType = classifyAuthor(String(row.author_kind), authorId);
    const kind = String(row.kind);
    const action = String(row.action);
    return {
      source,
      seq: Number(row.seq) || 0,
      ringKey: k,
      region: { rs: Number(row.rs) || 0, ru: Number(row.ru) || 0 },
      kind,
      action,
      entityId: String(row.entity_id),
      authorId,
      authorType,
      createdAt: Number(row.created_at) || 0,
      simTimeS: Number(row.sim_time_s) || 0,
      summary: summarizeOp(kind, action, String(row.payload_json ?? '')),
      visitUrl: buildVisitUrl(k),
    };
  };

  const entries = [
    ...recentEdits.map((r) => toEntry(r, 'shared_edit')),
    ...recentWorldOps.map((r) => toEntry(r, 'world_op')),
  ]
    .sort(
      (a, b) => b.createdAt - a.createdAt || b.seq - a.seq || a.ringKey.localeCompare(b.ringKey),
    )
    .slice(0, limit);

  return {
    db: 'prod',
    scope: ringKey ? 'ring' : 'global',
    ringKey: ringKey ?? null,
    authorFilter,
    limit,
    summary: {
      totalOps: sharedEditsCount + worldOpsCount,
      humanOps,
      agentOps,
      sharedEditsCount,
      worldOpsCount,
      distinctHumans: distinctHumansSet.size,
      distinctAgents: distinctAgentsSet.size,
      activeWorldsCount: worldsMap.size,
    },
    activeWorlds,
    entries,
  };
}

/** Plain-text operator report for `pnpm logs activity [--remote]`. */
export function formatActivityReport(r: Readonly<ActivityReport>): string {
  const s = r.summary;
  const scopeLabel = r.ringKey ? `ring ${r.ringKey}` : 'all shared worlds';
  const lines: string[] = [
    `Shared world activity (${scopeLabel}, filter: ${r.authorFilter}): ${s.totalOps} total ops (${s.sharedEditsCount} edits, ${s.worldOpsCount} world ops, ${s.activeWorldsCount} active worlds)`,
    `Actors: ${s.humanOps} human ops (${s.distinctHumans} humans) · ${s.agentOps} AI agent ops (${s.distinctAgents} AI agents)`,
  ];

  if (r.activeWorlds.length > 0) {
    lines.push(
      '',
      'Active shared worlds:',
      `${'ring'.padEnd(24)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)} ${'edits'.padStart(6)} ${'world'.padStart(6)}  last activity`,
    );
    for (const w of r.activeWorlds) {
      const last = w.lastActivityMs > 0 ? time(w.lastActivityMs) : '—';
      lines.push(
        `${w.ringKey.padEnd(24)} ${String(w.totalOps).padStart(6)} ${String(w.humanOps).padStart(6)} ${String(w.agentOps).padStart(6)} ${String(w.sharedEdits).padStart(6)} ${String(w.worldOps).padStart(6)}  ${last}`,
      );
    }
  } else {
    lines.push('', 'No active shared worlds match this filter.');
  }

  if (r.entries.length > 0) {
    lines.push(
      '',
      `Recent activity (${r.entries.length}):`,
      `${'time'.padEnd(19)} ${'actor'.padEnd(6)} ${'ring'.padEnd(22)} ${'source'.padEnd(12)} ${'action'.padEnd(28)} author`,
    );
    for (const e of r.entries) {
      const ts = e.createdAt > 0 ? time(e.createdAt) : '—';
      const role = e.authorType === 'agent' ? 'AI' : 'HUMAN';
      lines.push(
        `${ts.padEnd(19)} ${role.padEnd(6)} ${e.ringKey.padEnd(22)} ${e.source.padEnd(12)} ${e.summary.padEnd(28)} ${e.authorId}`,
      );
    }
  } else {
    lines.push('', 'No recent activity entries found.');
  }

  return lines.join('\n');
}
