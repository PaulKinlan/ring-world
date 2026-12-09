// Admin Live AI-Agent & Multiplayer Activity Observatory (`GET /admin/api/activity`, behind
// Cloudflare Access `/admin`). Queries D1 `shared_edit_ops` + `world_ops` (`hidden = 0`) with
// clean missing-table and absent-D1 fallback, returning Human vs AI Agent counts, active worlds,
// and recent activity feed with validated 1-click `/w/<ringKey>?flags=shared-edits` deep links.
import type { Env } from '../env.ts';
import { json, methodNotAllowed } from '../lib/body.ts';

export const ADMIN_ACTIVITY_ENDPOINT = '/admin/api/activity';

export type AdminActivityAuthorFilter = 'all' | 'agent' | 'human';
export type AdminActivityAuthorType = 'agent' | 'human';
export type AdminActivitySource = 'shared_edit' | 'world_op';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_ACTIVE_WORLDS = 25;
const VALID_RING_KEY_RE = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface AdminActivityWorldRow {
  readonly ringKey: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
  readonly visitUrl: string | null;
}

export interface AdminActivityEntry {
  readonly source: AdminActivitySource;
  readonly seq: number;
  readonly ringKey: string;
  readonly region: { readonly rs: number; readonly ru: number };
  readonly kind: string;
  readonly action: string;
  readonly entityId: string;
  readonly authorId: string;
  readonly authorType: AdminActivityAuthorType;
  readonly createdAt: number;
  readonly simTimeS: number;
  readonly summary: string;
  readonly visitUrl: string | null;
}

export interface AdminActivityResponse {
  readonly db: 'prod' | 'preview';
  readonly scope: 'ring' | 'global';
  readonly ringKey: string | null;
  readonly authorFilter: AdminActivityAuthorFilter;
  readonly limit: number;
  readonly summary: {
    readonly totalOps: number;
    readonly humanOps: number;
    readonly agentOps: number;
    readonly sharedEditsCount: number;
    readonly worldOpsCount: number;
    readonly distinctHumans: number;
    readonly distinctAgents: number;
    readonly activeWorldsCount: number;
  };
  readonly activeWorlds: readonly AdminActivityWorldRow[];
  readonly entries: readonly AdminActivityEntry[];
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

/**
 * Builds a validated 1-click Visit World deep link (`/w/<ringKey>?flags=shared-edits`)
 * for `/admin#activity`. Returns `null` if `ringKey` fails the canonical ring-key pattern.
 */
export function buildActivityVisitUrl(ringKey: string): string | null {
  const k = typeof ringKey === 'string' ? ringKey.trim() : '';
  if (!VALID_RING_KEY_RE.test(k)) return null;
  return `/w/${encodeURIComponent(k)}?flags=shared-edits`;
}

function classifyAuthor(authorKind: string, authorId: string): AdminActivityAuthorType {
  if (authorKind === 'agent' || authorId.startsWith('agent:')) return 'agent';
  return 'human';
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/no such table/i.test(msg)) return true;
  const cause =
    err instanceof Error && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  if (cause !== undefined) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause ?? '');
    if (/no such table/i.test(causeMsg)) return true;
  }
  return false;
}

async function safeAll<T>(
  db: D1Database,
  sql: string,
  params: readonly (string | number)[] = [],
): Promise<T[]> {
  try {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const res = await stmt.all<T>();
    return Array.isArray(res.results) ? res.results : [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

function summarizeOp(kind: string, action: string, payloadJson: string): string {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const p = parsed as Record<string, unknown>;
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

function parseLimit(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return DEFAULT_LIMIT;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_LIMIT) return null;
  return n;
}

function parseAuthorFilter(raw: string | null): AdminActivityAuthorFilter | null {
  if (raw === null || raw.trim() === '') return 'all';
  const v = raw.trim().toLowerCase();
  if (v === 'all' || v === 'agent' || v === 'human') return v;
  return null;
}

function parseRingKey(raw: string | null): string | undefined | null {
  if (raw === null || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (!VALID_RING_KEY_RE.test(trimmed)) return null;
  return trimmed;
}

function buildWhereClause(
  ringKey: string | undefined,
  authorFilter: AdminActivityAuthorFilter,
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

function emptyActivityResponse(
  dbName: 'prod' | 'preview',
  ringKey: string | undefined,
  authorFilter: AdminActivityAuthorFilter,
  limit: number,
): AdminActivityResponse {
  return {
    db: dbName,
    scope: ringKey ? 'ring' : 'global',
    ringKey: ringKey ?? null,
    authorFilter,
    limit,
    summary: {
      totalOps: 0,
      humanOps: 0,
      agentOps: 0,
      sharedEditsCount: 0,
      worldOpsCount: 0,
      distinctHumans: 0,
      distinctAgents: 0,
      activeWorldsCount: 0,
    },
    activeWorlds: [],
    entries: [],
  };
}

function selectDatabase(
  env: Env,
  which: 'prod' | 'preview',
): { readonly db?: D1Database; readonly error?: string } {
  if (which === 'preview') {
    if (env.ENV !== 'prod' || !env.OBS_DB_PREVIEW) {
      return { error: 'the preview database is readable only from production' };
    }
    return { db: env.OBS_DB_PREVIEW };
  }
  return { db: env.WORLD_DB ?? env.OBS_DB };
}

/**
 * Admin API handler (`GET /admin/api/activity`, behind Cloudflare Access `/admin`).
 * Returns live Human vs AI Agent shared-world counts, active worlds, and recent activity feed.
 */
export async function handleAdminActivity(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }

  const url = new URL(request.url);
  const dbParam = url.searchParams.get('db') ?? 'prod';
  if (dbParam !== 'prod' && dbParam !== 'preview') {
    return json({ error: 'db: prod or preview' }, 400);
  }

  const ringKey = parseRingKey(url.searchParams.get('ring'));
  if (ringKey === null) {
    return json({ error: 'ring: invalid ring key' }, 400);
  }

  const authorFilter = parseAuthorFilter(url.searchParams.get('author'));
  if (authorFilter === null) {
    return json({ error: 'author: expected all, agent, or human' }, 400);
  }

  const limit = parseLimit(url.searchParams.get('limit'));
  if (limit === null) {
    return json({ error: `limit: expected an integer between 1 and ${MAX_LIMIT}` }, 400);
  }

  const selected = selectDatabase(env, dbParam);
  if (selected.error) {
    return json({ error: selected.error }, 400);
  }

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const db = selected.db;
  if (!db || typeof db.prepare !== 'function') {
    const res = json(emptyActivityResponse(dbParam, ringKey, authorFilter, limit), 200);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  // Scope totals span both humans & AI agents (within optional `ring`) so summary cards
  // remain comparable while toggling the author filter; entries & world rows honor `author`.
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

  const [editWorldRows, opWorldRows, editAuthors, opAuthors, recentEdits, recentWorldOps] =
    await Promise.all([
      safeAll<RawWorldAggRow>(
        db,
        `${aggSelect} FROM shared_edit_ops ${scopeWhere.sql} GROUP BY ring_key`,
        scopeWhere.params,
      ),
      safeAll<RawWorldAggRow>(
        db,
        `${aggSelect} FROM world_ops ${scopeWhere.sql} GROUP BY ring_key`,
        scopeWhere.params,
      ),
      safeAll<RawAuthorRow>(
        db,
        `SELECT DISTINCT author_id, author_kind FROM shared_edit_ops ${scopeWhere.sql}`,
        scopeWhere.params,
      ),
      safeAll<RawAuthorRow>(
        db,
        `SELECT DISTINCT author_id, author_kind FROM world_ops ${scopeWhere.sql}`,
        scopeWhere.params,
      ),
      safeAll<RawOpRow>(
        db,
        `${rowSelect} FROM shared_edit_ops ${feedWhere.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`,
        [...feedWhere.params, limit],
      ),
      safeAll<RawOpRow>(
        db,
        `${rowSelect} FROM world_ops ${feedWhere.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`,
        [...feedWhere.params, limit],
      ),
    ]);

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

  const accumulateWorld = (row: RawWorldAggRow, isEdit: boolean) => {
    const k = String(row.ring_key);
    const total = Number(row.total_ops) || 0;
    const h = Number(row.human_ops) || 0;
    const a = Number(row.agent_ops) || 0;
    const lastMs = Number(row.last_activity_ms) || 0;
    if (isEdit) sharedEditsCount += total;
    else worldOpsCount += total;
    humanOps += h;
    agentOps += a;

    const existing = worldsMap.get(k);
    if (existing) {
      existing.totalOps += total;
      existing.humanOps += h;
      existing.agentOps += a;
      if (isEdit) existing.sharedEdits += total;
      else existing.worldOps += total;
      existing.lastActivityMs = Math.max(existing.lastActivityMs, lastMs);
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

  for (const row of editWorldRows) accumulateWorld(row, true);
  for (const row of opWorldRows) accumulateWorld(row, false);

  const distinctHumansSet = new Set<string>();
  const distinctAgentsSet = new Set<string>();
  for (const row of [...editAuthors, ...opAuthors]) {
    const id = String(row.author_id);
    if (classifyAuthor(String(row.author_kind), id) === 'agent') {
      distinctAgentsSet.add(id);
    } else {
      distinctHumansSet.add(id);
    }
  }

  const allWorlds: AdminActivityWorldRow[] = [...worldsMap.values()]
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
    .map((w) => ({
      ...w,
      visitUrl: buildActivityVisitUrl(w.ringKey),
    }));

  const toEntry = (row: RawOpRow, source: AdminActivitySource): AdminActivityEntry => {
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
      visitUrl: buildActivityVisitUrl(k),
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

  const payload: AdminActivityResponse = {
    db: dbParam,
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
    activeWorlds: allWorlds,
    entries,
  };

  const res = json(payload, 200);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
