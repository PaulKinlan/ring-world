// Shared-worlds multiplayer & AI-agent health summary (`pnpm logs worlds [--remote] [--json]`).
// Matches the exact response schema of `GET /admin/api/world/summary` (`apps/collector`).
import type { DatabaseSync } from 'node:sqlite';
import { time } from './format.ts';

const DAY_MS = 86_400_000;
const TOP_LIMIT = 10;

export interface WorldRingEntry {
  readonly ringKey: string;
  readonly worldOpCount: number;
  readonly editOpCount: number;
  readonly regionCount: number;
  readonly lastActivityMs: number;
  readonly hasAgentActivity: boolean;
}

export interface WorldAgentStat {
  readonly authorId: string;
  readonly worldOps: number;
  readonly sharedEdits: number;
  readonly totalOps: number;
  readonly lastActivityMs: number;
}

export interface WorldSummary {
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
  readonly topAgents: readonly WorldAgentStat[];
  readonly topRings: readonly WorldRingEntry[];
}

function asNonNegNum(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** Validates a JSON object returned by `GET /admin/api/world/summary` (returns `null` if malformed). */
export function parseWorldSummary(body: Record<string, unknown>): WorldSummary | null {
  const totalWorldOps = asNonNegNum(body.totalWorldOps);
  const totalSharedEdits = asNonNegNum(body.totalSharedEdits);
  const totalSnapshots = asNonNegNum(body.totalSnapshots);
  const hiddenOpsCount = asNonNegNum(body.hiddenOpsCount);
  const activeRings24h = asNonNegNum(body.activeRings24h);
  if (
    totalWorldOps === null ||
    totalSharedEdits === null ||
    totalSnapshots === null ||
    hiddenOpsCount === null ||
    activeRings24h === null
  ) {
    return null;
  }

  const rawActors =
    typeof body.actorCounts === 'object' &&
    body.actorCounts !== null &&
    !Array.isArray(body.actorCounts)
      ? (body.actorCounts as Record<string, unknown>)
      : null;
  if (!rawActors) return null;
  const humanOps = asNonNegNum(rawActors.humanOps);
  const agentOps = asNonNegNum(rawActors.agentOps);
  const distinctHumans = asNonNegNum(rawActors.distinctHumans);
  const distinctAgents = asNonNegNum(rawActors.distinctAgents);
  if (
    humanOps === null ||
    agentOps === null ||
    distinctHumans === null ||
    distinctAgents === null
  ) {
    return null;
  }

  const topRings: WorldRingEntry[] = [];
  if (Array.isArray(body.topRings)) {
    for (const item of body.topRings) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      if (typeof r.ringKey !== 'string') continue;
      topRings.push({
        ringKey: r.ringKey,
        worldOpCount: asNonNegNum(r.worldOpCount) ?? 0,
        editOpCount: asNonNegNum(r.editOpCount) ?? 0,
        regionCount: asNonNegNum(r.regionCount) ?? 0,
        lastActivityMs: asNonNegNum(r.lastActivityMs) ?? 0,
        hasAgentActivity: Boolean(r.hasAgentActivity),
      });
    }
  }

  const topAgents: WorldAgentStat[] = [];
  if (Array.isArray(body.topAgents)) {
    for (const item of body.topAgents) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
      const a = item as Record<string, unknown>;
      if (typeof a.authorId !== 'string') continue;
      const worldOps = asNonNegNum(a.worldOps) ?? 0;
      const sharedEdits = asNonNegNum(a.sharedEdits) ?? 0;
      topAgents.push({
        authorId: a.authorId,
        worldOps,
        sharedEdits,
        totalOps: asNonNegNum(a.totalOps) ?? worldOps + sharedEdits,
        lastActivityMs: asNonNegNum(a.lastActivityMs) ?? 0,
      });
    }
  }

  return {
    totalWorldOps,
    totalSharedEdits,
    totalSnapshots,
    hiddenOpsCount,
    activeRings24h,
    actorCounts: { humanOps, agentOps, distinctHumans, distinctAgents },
    topAgents,
    topRings,
  };
}

function safeAll<T>(db: DatabaseSync, sql: string, params: readonly (string | number)[] = []): T[] {
  try {
    return db.prepare(sql).all(...params) as T[];
  } catch {
    return [];
  }
}

function safeCount(
  db: DatabaseSync,
  sql: string,
  params: readonly (string | number)[] = [],
): number {
  const rows = safeAll<{ cnt: number }>(db, sql, params);
  const val = rows[0]?.cnt;
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

/** Queries shared-world health totals from a local dev SQLite database (gracefully zero if tables absent). */
export function queryLocalWorlds(db: DatabaseSync, nowMs = Date.now()): WorldSummary {
  const since24h = Math.max(0, Math.floor(nowMs) - DAY_MS);
  const totalWorldOps = safeCount(db, 'SELECT COUNT(*) AS cnt FROM world_ops WHERE hidden = 0');
  const totalSharedEdits = safeCount(
    db,
    'SELECT COUNT(*) AS cnt FROM shared_edit_ops WHERE hidden = 0',
  );
  const totalSnapshots = safeCount(db, 'SELECT COUNT(*) AS cnt FROM shared_chunk_snapshots');
  const hiddenOpsCount =
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM world_ops WHERE hidden = 1') +
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM shared_edit_ops WHERE hidden = 1');

  const worldRings = safeAll<{
    ring_key: string;
    cnt: number;
    last_ms: number;
    has_agent: number;
  }>(
    db,
    `SELECT ring_key, COUNT(*) AS cnt, MAX(created_at) AS last_ms,
            MAX(CASE WHEN author_kind = 'agent' THEN 1 ELSE 0 END) AS has_agent
     FROM world_ops WHERE hidden = 0 GROUP BY ring_key`,
  );
  const editRings = safeAll<{
    ring_key: string;
    cnt: number;
    last_ms: number;
    has_agent: number;
  }>(
    db,
    `SELECT ring_key, COUNT(*) AS cnt, MAX(created_at) AS last_ms,
            MAX(CASE WHEN author_kind = 'agent' THEN 1 ELSE 0 END) AS has_agent
     FROM shared_edit_ops WHERE hidden = 0 GROUP BY ring_key`,
  );
  const regionKeysByRing = new Map<string, Set<string>>();
  for (const r of [
    ...safeAll<{ ring_key: string; rs: number; ru: number }>(
      db,
      'SELECT DISTINCT ring_key, rs, ru FROM world_ops WHERE hidden = 0',
    ),
    ...safeAll<{ ring_key: string; rs: number; ru: number }>(
      db,
      'SELECT DISTINCT ring_key, rs, ru FROM shared_edit_ops WHERE hidden = 0',
    ),
  ]) {
    const k = String(r.ring_key);
    let set = regionKeysByRing.get(k);
    if (!set) {
      set = new Set();
      regionKeysByRing.set(k, set);
    }
    set.add(`${r.rs},${r.ru}`);
  }
  const regionMap = new Map([...regionKeysByRing.entries()].map(([k, set]) => [k, set.size]));

  const ringMap = new Map<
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
  for (const r of worldRings) {
    const k = String(r.ring_key);
    ringMap.set(k, {
      ringKey: k,
      worldOpCount: Number(r.cnt) || 0,
      editOpCount: 0,
      regionCount: regionMap.get(k) ?? 0,
      lastActivityMs: Number(r.last_ms) || 0,
      hasAgentActivity: Number(r.has_agent) > 0,
    });
  }
  for (const r of editRings) {
    const k = String(r.ring_key);
    const prev = ringMap.get(k);
    if (prev) {
      prev.editOpCount = Number(r.cnt) || 0;
      prev.lastActivityMs = Math.max(prev.lastActivityMs, Number(r.last_ms) || 0);
      prev.hasAgentActivity = prev.hasAgentActivity || Number(r.has_agent) > 0;
    } else {
      ringMap.set(k, {
        ringKey: k,
        worldOpCount: 0,
        editOpCount: Number(r.cnt) || 0,
        regionCount: regionMap.get(k) ?? 0,
        lastActivityMs: Number(r.last_ms) || 0,
        hasAgentActivity: Number(r.has_agent) > 0,
      });
    }
  }

  const allRings = [...ringMap.values()].sort(
    (a, b) =>
      b.lastActivityMs - a.lastActivityMs ||
      b.worldOpCount + b.editOpCount - (a.worldOpCount + a.editOpCount) ||
      a.ringKey.localeCompare(b.ringKey),
  );
  const activeRings24h = allRings.filter((r) => r.lastActivityMs >= since24h).length;

  const actorRows = [
    ...safeAll<{ author_kind: string; cnt: number }>(
      db,
      'SELECT author_kind, COUNT(*) AS cnt FROM world_ops WHERE hidden = 0 GROUP BY author_kind',
    ),
    ...safeAll<{ author_kind: string; cnt: number }>(
      db,
      'SELECT author_kind, COUNT(*) AS cnt FROM shared_edit_ops WHERE hidden = 0 GROUP BY author_kind',
    ),
  ];
  let humanOps = 0;
  let agentOps = 0;
  for (const r of actorRows) {
    if (r.author_kind === 'agent') agentOps += Number(r.cnt) || 0;
    else humanOps += Number(r.cnt) || 0;
  }

  const distinctHumanSet = new Set<string>();
  const distinctAgentSet = new Set<string>();
  for (const r of [
    ...safeAll<{ author_kind: string; author_id: string }>(
      db,
      'SELECT DISTINCT author_kind, author_id FROM world_ops WHERE hidden = 0',
    ),
    ...safeAll<{ author_kind: string; author_id: string }>(
      db,
      'SELECT DISTINCT author_kind, author_id FROM shared_edit_ops WHERE hidden = 0',
    ),
  ]) {
    if (r.author_kind === 'agent') distinctAgentSet.add(String(r.author_id));
    else distinctHumanSet.add(String(r.author_id));
  }
  const distinctHumans = distinctHumanSet.size;
  const distinctAgents = distinctAgentSet.size;

  const agentMap = new Map<
    string,
    { authorId: string; worldOps: number; sharedEdits: number; lastActivityMs: number }
  >();
  for (const r of safeAll<{ author_id: string; cnt: number; last_ms: number }>(
    db,
    `SELECT author_id, COUNT(*) AS cnt, MAX(created_at) AS last_ms
     FROM world_ops WHERE hidden = 0 AND author_kind = 'agent' GROUP BY author_id`,
  )) {
    const id = String(r.author_id);
    agentMap.set(id, {
      authorId: id,
      worldOps: Number(r.cnt) || 0,
      sharedEdits: 0,
      lastActivityMs: Number(r.last_ms) || 0,
    });
  }
  for (const r of safeAll<{ author_id: string; cnt: number; last_ms: number }>(
    db,
    `SELECT author_id, COUNT(*) AS cnt, MAX(created_at) AS last_ms
     FROM shared_edit_ops WHERE hidden = 0 AND author_kind = 'agent' GROUP BY author_id`,
  )) {
    const id = String(r.author_id);
    const prev = agentMap.get(id);
    if (prev) {
      prev.sharedEdits = Number(r.cnt) || 0;
      prev.lastActivityMs = Math.max(prev.lastActivityMs, Number(r.last_ms) || 0);
    } else {
      agentMap.set(id, {
        authorId: id,
        worldOps: 0,
        sharedEdits: Number(r.cnt) || 0,
        lastActivityMs: Number(r.last_ms) || 0,
      });
    }
  }

  const topAgents: WorldAgentStat[] = [...agentMap.values()]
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
    .slice(0, TOP_LIMIT);

  return {
    totalWorldOps,
    totalSharedEdits,
    totalSnapshots,
    hiddenOpsCount,
    activeRings24h,
    actorCounts: { humanOps, agentOps, distinctHumans, distinctAgents },
    topAgents,
    topRings: allRings.slice(0, TOP_LIMIT),
  };
}

/** Plain-text operator report for `pnpm logs worlds [--remote]`. */
export function formatWorldSummary(s: WorldSummary): string {
  const lines: string[] = [
    `Shared worlds: ${s.totalWorldOps} world ops, ${s.totalSharedEdits} shared edits, ${s.totalSnapshots} snapshots, ${s.activeRings24h} active rings (24h), ${s.hiddenOpsCount} rolled-back`,
    `Actors: ${s.actorCounts.humanOps} human ops (${s.actorCounts.distinctHumans} humans) · ${s.actorCounts.agentOps} AI agent ops (${s.actorCounts.distinctAgents} agents)`,
  ];

  if (s.topRings.length > 0) {
    lines.push(
      '',
      'Top active shared worlds:',
      `${'ring'.padEnd(24)} ${'world'.padStart(6)} ${'edits'.padStart(6)} ${'regions'.padStart(7)} ${'ai'.padStart(4)}  last activity`,
    );
    for (const r of s.topRings) {
      const last = r.lastActivityMs > 0 ? time(r.lastActivityMs) : '—';
      lines.push(
        `${r.ringKey.padEnd(24)} ${String(r.worldOpCount).padStart(6)} ${String(r.editOpCount).padStart(6)} ${String(r.regionCount).padStart(7)} ${(r.hasAgentActivity ? 'yes' : 'no').padStart(4)}  ${last}`,
      );
    }
  } else {
    lines.push('', 'No active shared worlds yet.');
  }

  if (s.topAgents.length > 0) {
    lines.push(
      '',
      'Top active AI agents:',
      `${'author'.padEnd(32)} ${'world'.padStart(6)} ${'edits'.padStart(6)} ${'total'.padStart(6)}  last activity`,
    );
    for (const a of s.topAgents) {
      const last = a.lastActivityMs > 0 ? time(a.lastActivityMs) : '—';
      lines.push(
        `${a.authorId.padEnd(32)} ${String(a.worldOps).padStart(6)} ${String(a.sharedEdits).padStart(6)} ${String(a.totalOps).padStart(6)}  ${last}`,
      );
    }
  }

  return lines.join('\n');
}
