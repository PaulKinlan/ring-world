// Shared-Worlds Activity Directory (`GET /_/w/directory?limit=<n>`) and Admin Multiplayer
// Health Summary (`GET /admin/api/world/summary`, behind Cloudflare Access `/admin`).
// Public directory exposes strictly aggregate counts and booleans (ZERO author IDs, IPs, or PII).
import type { Env } from '../env.ts';
import { json, methodNotAllowed } from '../lib/body.ts';

export const SHARED_DIRECTORY_ENDPOINT = '/_/w/directory';

const DEFAULT_DIRECTORY_LIMIT = 20;
const MAX_DIRECTORY_LIMIT = 50;
const DAY_MS = 86_400_000;
const TOP_LIST_LIMIT = 10;

export interface SharedDirectoryWorldEntry {
  readonly ringKey: string;
  readonly worldOpCount: number;
  readonly editOpCount: number;
  readonly regionCount: number;
  readonly lastActivityMs: number;
  readonly hasAgentActivity: boolean;
}

export interface SharedDirectoryResponse {
  readonly worlds: readonly SharedDirectoryWorldEntry[];
  readonly totalActiveRings: number;
  readonly limit: number;
}

export interface AdminWorldAgentStat {
  readonly authorId: string;
  readonly worldOps: number;
  readonly sharedEdits: number;
  readonly totalOps: number;
  readonly lastActivityMs: number;
}

export interface AdminWorldSummaryResponse {
  readonly totalWorldOps: number;
  readonly totalSharedEdits: number;
  readonly totalSnapshots: number;
  readonly hiddenOpsCount: number;
  readonly activeRings24h: number;
  readonly actorCounts: {
    readonly humanOps: number;
    readonly agentOps: number;
    readonly distinctHumans: number;
    readonly distinctAgents: number;
  };
  readonly topAgents: readonly AdminWorldAgentStat[];
  readonly topRings: readonly SharedDirectoryWorldEntry[];
}

interface RingAggRow {
  ring_key: string;
  op_count: number;
  last_activity_ms: number;
  has_agent: number;
}

interface RegionCountRow {
  ring_key: string;
  region_count: number;
}

interface CountRow {
  cnt: number;
}

interface ActorBreakdownRow {
  author_kind: string;
  op_count: number;
  distinct_authors: number;
}

interface AgentAuthorRow {
  author_id: string;
  op_count: number;
  last_activity_ms: number;
}

function worldDb(env: Env): D1Database | undefined {
  return env.WORLD_DB ?? env.OBS_DB;
}

function parsePositiveLimit(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') return DEFAULT_DIRECTORY_LIMIT;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return Math.min(MAX_DIRECTORY_LIMIT, n);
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

async function safeFirstCount(
  db: D1Database,
  sql: string,
  params: readonly (string | number)[] = [],
): Promise<number> {
  try {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const res = await stmt.all<CountRow>();
    const val = res.results?.[0]?.cnt;
    return typeof val === 'number' && Number.isFinite(val) ? val : 0;
  } catch (err) {
    if (isMissingTableError(err)) return 0;
    throw err;
  }
}

async function queryDirectoryEntries(db: D1Database): Promise<SharedDirectoryWorldEntry[]> {
  const [worldRows, editRows, unionRegionRows] = await Promise.all([
    safeAll<RingAggRow>(
      db,
      `SELECT ring_key, COUNT(*) AS op_count, MAX(created_at) AS last_activity_ms,
              MAX(CASE WHEN author_kind = 'agent' THEN 1 ELSE 0 END) AS has_agent
       FROM world_ops
       WHERE hidden = 0
       GROUP BY ring_key`,
    ),
    safeAll<RingAggRow>(
      db,
      `SELECT ring_key, COUNT(*) AS op_count, MAX(created_at) AS last_activity_ms,
              MAX(CASE WHEN author_kind = 'agent' THEN 1 ELSE 0 END) AS has_agent
       FROM shared_edit_ops
       WHERE hidden = 0
       GROUP BY ring_key`,
    ),
    safeAll<RegionCountRow>(
      db,
      `SELECT ring_key, COUNT(*) AS region_count FROM (
         SELECT DISTINCT ring_key, rs, ru FROM world_ops WHERE hidden = 0
         UNION
         SELECT DISTINCT ring_key, rs, ru FROM shared_edit_ops WHERE hidden = 0
       ) GROUP BY ring_key`,
    ),
  ]);

  // Fallback per-table region counts if one table does not exist yet in an older DB.
  const regionMap = new Map<string, number>();
  if (unionRegionRows.length > 0) {
    for (const r of unionRegionRows) {
      regionMap.set(String(r.ring_key), Number(r.region_count) || 0);
    }
  } else if (worldRows.length > 0 || editRows.length > 0) {
    const fallbackWorld = await safeAll<RegionCountRow>(
      db,
      `SELECT ring_key, COUNT(*) AS region_count FROM (
         SELECT DISTINCT ring_key, rs, ru FROM world_ops WHERE hidden = 0
       ) GROUP BY ring_key`,
    );
    const fallbackEdit = await safeAll<RegionCountRow>(
      db,
      `SELECT ring_key, COUNT(*) AS region_count FROM (
         SELECT DISTINCT ring_key, rs, ru FROM shared_edit_ops WHERE hidden = 0
       ) GROUP BY ring_key`,
    );
    for (const r of fallbackWorld) {
      regionMap.set(String(r.ring_key), Number(r.region_count) || 0);
    }
    for (const r of fallbackEdit) {
      const k = String(r.ring_key);
      regionMap.set(k, Math.max(regionMap.get(k) ?? 0, Number(r.region_count) || 0));
    }
  }

  const merged = new Map<
    string,
    {
      ringKey: string;
      worldOpCount: number;
      editOpCount: number;
      regionCount: number;
      lastActivityMs: number;
      hasAgentActivity: boolean;
    }
  >();

  for (const row of worldRows) {
    const ringKey = String(row.ring_key);
    merged.set(ringKey, {
      ringKey,
      worldOpCount: Number(row.op_count) || 0,
      editOpCount: 0,
      regionCount: regionMap.get(ringKey) ?? 0,
      lastActivityMs: Number(row.last_activity_ms) || 0,
      hasAgentActivity: Number(row.has_agent) > 0,
    });
  }

  for (const row of editRows) {
    const ringKey = String(row.ring_key);
    const existing = merged.get(ringKey);
    const editOps = Number(row.op_count) || 0;
    const lastMs = Number(row.last_activity_ms) || 0;
    const hasAgent = Number(row.has_agent) > 0;
    if (existing) {
      existing.editOpCount = editOps;
      existing.lastActivityMs = Math.max(existing.lastActivityMs, lastMs);
      existing.hasAgentActivity = existing.hasAgentActivity || hasAgent;
    } else {
      merged.set(ringKey, {
        ringKey,
        worldOpCount: 0,
        editOpCount: editOps,
        regionCount: regionMap.get(ringKey) ?? 0,
        lastActivityMs: lastMs,
        hasAgentActivity: hasAgent,
      });
    }
  }

  const entries = [...merged.values()];
  entries.sort(
    (a, b) =>
      b.lastActivityMs - a.lastActivityMs ||
      b.worldOpCount + b.editOpCount - (a.worldOpCount + a.editOpCount) ||
      a.ringKey.localeCompare(b.ringKey),
  );
  return entries;
}

/**
 * Public read-only, privacy-safe directory of recently active `/w/<ring>` shared worlds.
 * Returns strictly aggregate counts (`ZERO` author IDs, IPs, or PII) with `Cache-Control: public, max-age=15`.
 */
export async function handleSharedDirectory(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }
  const url = new URL(request.url);
  const limit = parsePositiveLimit(url.searchParams.get('limit'));
  if (limit === null) {
    const bad = json({ error: 'invalid limit parameter (must be integer >= 1)' }, 400);
    bad.headers.set('Cache-Control', 'no-store');
    return bad;
  }

  const db = worldDb(env);
  if (!db) {
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
    const empty: SharedDirectoryResponse = { worlds: [], totalActiveRings: 0, limit };
    const res = json(empty, 200);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  let allEntries: SharedDirectoryWorldEntry[];
  try {
    allEntries = await queryDirectoryEntries(db);
  } catch {
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
    const errRes = json({ error: 'service_unavailable' }, 503);
    errRes.headers.set('Cache-Control', 'no-store');
    return errRes;
  }

  const body: SharedDirectoryResponse = {
    worlds: allEntries.slice(0, limit),
    totalActiveRings: allEntries.length,
    limit,
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=15',
      },
    });
  }

  const res = json(body, 200);
  res.headers.set('Cache-Control', 'public, max-age=15');
  return res;
}

/**
 * Admin API handler (`GET /admin/api/world/summary`, behind Cloudflare Access `/admin`).
 * Returns 1-glance multiplayer and AI-agent operations health across D1 shared-world tables.
 */
export async function handleAdminWorldSummary(
  request: Request,
  env: Env,
  nowMs = Date.now(),
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }

  const db = worldDb(env);
  if (!db) {
    const empty: AdminWorldSummaryResponse = {
      totalWorldOps: 0,
      totalSharedEdits: 0,
      totalSnapshots: 0,
      hiddenOpsCount: 0,
      activeRings24h: 0,
      actorCounts: { humanOps: 0, agentOps: 0, distinctHumans: 0, distinctAgents: 0 },
      topAgents: [],
      topRings: [],
    };
    const res = json(empty, 200);
    res.headers.set('Cache-Control', 'no-store');
    return res;
  }

  const since24h = Math.max(0, Math.floor(nowMs) - DAY_MS);

  const [
    totalWorldOps,
    totalSharedEdits,
    totalSnapshots,
    hiddenWorldOps,
    hiddenSharedEdits,
    activeRings24hUnion,
    worldActorRows,
    editActorRows,
    worldAgentRows,
    editAgentRows,
    distinctAuthorRows,
    directoryEntries,
  ] = await Promise.all([
    safeFirstCount(db, 'SELECT COUNT(*) AS cnt FROM world_ops WHERE hidden = 0'),
    safeFirstCount(db, 'SELECT COUNT(*) AS cnt FROM shared_edit_ops WHERE hidden = 0'),
    safeFirstCount(db, 'SELECT COUNT(*) AS cnt FROM shared_chunk_snapshots'),
    safeFirstCount(db, 'SELECT COUNT(*) AS cnt FROM world_ops WHERE hidden = 1'),
    safeFirstCount(db, 'SELECT COUNT(*) AS cnt FROM shared_edit_ops WHERE hidden = 1'),
    safeFirstCount(
      db,
      `SELECT COUNT(*) AS cnt FROM (
         SELECT DISTINCT ring_key FROM world_ops WHERE hidden = 0 AND created_at >= ?1
         UNION
         SELECT DISTINCT ring_key FROM shared_edit_ops WHERE hidden = 0 AND created_at >= ?2
       )`,
      [since24h, since24h],
    ),
    safeAll<ActorBreakdownRow>(
      db,
      `SELECT author_kind, COUNT(*) AS op_count, COUNT(DISTINCT author_id) AS distinct_authors
       FROM world_ops WHERE hidden = 0 GROUP BY author_kind`,
    ),
    safeAll<ActorBreakdownRow>(
      db,
      `SELECT author_kind, COUNT(*) AS op_count, COUNT(DISTINCT author_id) AS distinct_authors
       FROM shared_edit_ops WHERE hidden = 0 GROUP BY author_kind`,
    ),
    safeAll<AgentAuthorRow>(
      db,
      `SELECT author_id, COUNT(*) AS op_count, MAX(created_at) AS last_activity_ms
       FROM world_ops
       WHERE hidden = 0 AND author_kind = 'agent'
       GROUP BY author_id`,
    ),
    safeAll<AgentAuthorRow>(
      db,
      `SELECT author_id, COUNT(*) AS op_count, MAX(created_at) AS last_activity_ms
       FROM shared_edit_ops
       WHERE hidden = 0 AND author_kind = 'agent'
       GROUP BY author_id`,
    ),
    safeAll<{ author_kind: string; cnt: number }>(
      db,
      `SELECT author_kind, COUNT(*) AS cnt FROM (
         SELECT DISTINCT author_kind, author_id FROM world_ops WHERE hidden = 0
         UNION
         SELECT DISTINCT author_kind, author_id FROM shared_edit_ops WHERE hidden = 0
       ) GROUP BY author_kind`,
    ),
    queryDirectoryEntries(db),
  ]);

  let activeRings24h = activeRings24hUnion;
  if (activeRings24h === 0 && (totalWorldOps > 0 || totalSharedEdits > 0)) {
    activeRings24h = directoryEntries.filter((e) => e.lastActivityMs >= since24h).length;
  }

  let humanOps = 0;
  let agentOps = 0;
  for (const r of [...worldActorRows, ...editActorRows]) {
    if (r.author_kind === 'agent') agentOps += Number(r.op_count) || 0;
    else humanOps += Number(r.op_count) || 0;
  }

  let distinctHumans = 0;
  let distinctAgents = 0;
  for (const r of distinctAuthorRows) {
    if (r.author_kind === 'agent') distinctAgents = Number(r.cnt) || 0;
    else distinctHumans += Number(r.cnt) || 0;
  }

  const agentMap = new Map<
    string,
    { authorId: string; worldOps: number; sharedEdits: number; lastActivityMs: number }
  >();
  for (const r of worldAgentRows) {
    const id = String(r.author_id);
    agentMap.set(id, {
      authorId: id,
      worldOps: Number(r.op_count) || 0,
      sharedEdits: 0,
      lastActivityMs: Number(r.last_activity_ms) || 0,
    });
  }
  for (const r of editAgentRows) {
    const id = String(r.author_id);
    const prev = agentMap.get(id);
    const count = Number(r.op_count) || 0;
    const lastMs = Number(r.last_activity_ms) || 0;
    if (prev) {
      prev.sharedEdits = count;
      prev.lastActivityMs = Math.max(prev.lastActivityMs, lastMs);
    } else {
      agentMap.set(id, {
        authorId: id,
        worldOps: 0,
        sharedEdits: count,
        lastActivityMs: lastMs,
      });
    }
  }

  const topAgents: AdminWorldAgentStat[] = [...agentMap.values()]
    .map((a) => ({
      authorId: a.authorId,
      worldOps: a.worldOps,
      sharedEdits: a.sharedEdits,
      totalOps: a.worldOps + a.sharedEdits,
      lastActivityMs: a.lastActivityMs,
    }))
    .sort(
      (a, b) =>
        b.totalOps - a.totalOps ||
        b.lastActivityMs - a.lastActivityMs ||
        a.authorId.localeCompare(b.authorId),
    )
    .slice(0, TOP_LIST_LIMIT);

  const summary: AdminWorldSummaryResponse = {
    totalWorldOps,
    totalSharedEdits,
    totalSnapshots,
    hiddenOpsCount: hiddenWorldOps + hiddenSharedEdits,
    activeRings24h,
    actorCounts: {
      humanOps,
      agentOps,
      distinctHumans,
      distinctAgents,
    },
    topAgents,
    topRings: directoryEntries.slice(0, TOP_LIST_LIMIT),
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const res = json(summary, 200);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
