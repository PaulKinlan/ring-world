// Local dev SQLite activity query (`shared_edit_ops` + `world_ops`) (split from `activity.ts`, #7094).
import type { DatabaseSync } from 'node:sqlite';
import { buildMilestoneBreakdown } from '../activity-digest.ts';
import { filterActivityReport } from './filter.ts';
import {
  buildVisitUrl,
  classifyAuthor,
  extractAgentProvider,
  inferWorldMetadata,
  parsePayloadHints,
  summarizeOp,
} from './parse.ts';
import {
  type ActivityAuthorFilter,
  type ActivityEntry,
  type ActivityHabitatType,
  type ActivityReport,
  type ActivitySource,
  type ActivityWorldRow,
  DEFAULT_ACTIVITY_LIMIT,
  type LocalActivityOptions,
  MAX_ACTIVE_WORLDS,
  MAX_ACTIVITY_LIMIT,
  MAX_TOP_AGENTS,
  type PayloadHints,
  type RawAgentAggRow,
  type RawAuthorRow,
  type RawOpRow,
  type RawWorldAggRow,
} from './types.ts';

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table/i.test(msg);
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
  sinceMs: number | undefined,
): { readonly sql: string; readonly params: (string | number)[] } {
  const clauses: string[] = ['hidden = 0'];
  const params: (string | number)[] = [];
  if (ringKey) {
    clauses.push('ring_key = ?');
    params.push(ringKey);
  }
  if (sinceMs !== undefined && Number.isFinite(sinceMs)) {
    clauses.push('created_at >= ?');
    params.push(Math.floor(sinceMs));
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
 * (`shared_edit_ops` + `world_ops`, `hidden = 0`), returning v2 generator/habitat breakdowns
 * and Agent/MCP Explorer summary while degrading cleanly if tables are absent.
 */
export function queryLocalActivity(
  db: DatabaseSync,
  opts: Readonly<LocalActivityOptions> = {},
): ActivityReport {
  const ringKey = opts.ring?.trim() || undefined;
  const authorFilter: ActivityAuthorFilter = opts.author ?? 'all';
  const sinceMs =
    typeof opts.since === 'number' && Number.isFinite(opts.since) ? opts.since : undefined;
  const rawLimit = opts.limit ?? DEFAULT_ACTIVITY_LIMIT;
  const limit = Math.max(1, Math.min(MAX_ACTIVITY_LIMIT, Math.floor(rawLimit)));

  const scopeWhere = buildWhereClause(ringKey, 'all', sinceMs);
  const feedWhere = buildWhereClause(ringKey, authorFilter, sinceMs);
  const agentWhere = buildWhereClause(ringKey, 'agent', sinceMs);

  const aggSelect = `
    SELECT ring_key,
           COUNT(*) AS total_ops,
           SUM(CASE WHEN author_kind = 'agent' OR author_id LIKE 'agent:%' THEN 1 ELSE 0 END) AS agent_ops,
           SUM(CASE WHEN author_kind != 'agent' AND author_id NOT LIKE 'agent:%' THEN 1 ELSE 0 END) AS human_ops,
           MAX(created_at) AS last_activity_ms`;

  const agentAggSelect = `
    SELECT author_id, ring_key,
           COUNT(*) AS total_ops,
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
  const editAgentAggRows = safeAll<RawAgentAggRow>(
    db,
    `${agentAggSelect} FROM shared_edit_ops ${agentWhere.sql} GROUP BY author_id, ring_key`,
    agentWhere.params,
  );
  const opAgentAggRows = safeAll<RawAgentAggRow>(
    db,
    `${agentAggSelect} FROM world_ops ${agentWhere.sql} GROUP BY author_id, ring_key`,
    agentWhere.params,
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

  // Harvest optional generator/ends/bands payload hints per ring.
  const worldHints = new Map<string, PayloadHints>();
  for (const row of [...recentEdits, ...recentWorldOps].sort(
    (a, b) => Number(b.created_at) - Number(a.created_at) || Number(b.seq) - Number(a.seq),
  )) {
    const k = String(row.ring_key);
    const prev = worldHints.get(k);
    if (prev?.generator && prev.ends && prev.bands !== undefined) continue;
    const hints = parsePayloadHints(String(row.payload_json ?? ''));
    if (!hints) continue;
    worldHints.set(k, {
      generator: prev?.generator ?? hints.generator,
      ends: prev?.ends ?? hints.ends,
      bands: prev?.bands ?? hints.bands,
    });
  }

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

  const generatorMap = new Map<
    string,
    {
      generator: string;
      worldsCount: number;
      totalOps: number;
      humanOps: number;
      agentOps: number;
      sharedEdits: number;
      worldOps: number;
      lastActivityMs: number;
    }
  >();
  const habitatMap = new Map<
    ActivityHabitatType,
    {
      habitatType: ActivityHabitatType;
      habitatLabel: string;
      worldsCount: number;
      totalOps: number;
      humanOps: number;
      agentOps: number;
      sharedEdits: number;
      worldOps: number;
      lastActivityMs: number;
    }
  >();

  let agentActiveWorlds = 0;
  const enrichedWorlds: ActivityWorldRow[] = [];

  for (const w of worldsMap.values()) {
    if (w.agentOps > 0) agentActiveWorlds += 1;
    const meta = inferWorldMetadata(w.ringKey, worldHints.get(w.ringKey));

    const gPrev = generatorMap.get(meta.generator);
    if (gPrev) {
      gPrev.worldsCount += 1;
      gPrev.totalOps += w.totalOps;
      gPrev.humanOps += w.humanOps;
      gPrev.agentOps += w.agentOps;
      gPrev.sharedEdits += w.sharedEdits;
      gPrev.worldOps += w.worldOps;
      gPrev.lastActivityMs = Math.max(gPrev.lastActivityMs, w.lastActivityMs);
    } else {
      generatorMap.set(meta.generator, {
        generator: meta.generator,
        worldsCount: 1,
        totalOps: w.totalOps,
        humanOps: w.humanOps,
        agentOps: w.agentOps,
        sharedEdits: w.sharedEdits,
        worldOps: w.worldOps,
        lastActivityMs: w.lastActivityMs,
      });
    }

    const hPrev = habitatMap.get(meta.habitatType);
    if (hPrev) {
      hPrev.worldsCount += 1;
      hPrev.totalOps += w.totalOps;
      hPrev.humanOps += w.humanOps;
      hPrev.agentOps += w.agentOps;
      hPrev.sharedEdits += w.sharedEdits;
      hPrev.worldOps += w.worldOps;
      hPrev.lastActivityMs = Math.max(hPrev.lastActivityMs, w.lastActivityMs);
    } else {
      habitatMap.set(meta.habitatType, {
        habitatType: meta.habitatType,
        habitatLabel: meta.habitatLabel,
        worldsCount: 1,
        totalOps: w.totalOps,
        humanOps: w.humanOps,
        agentOps: w.agentOps,
        sharedEdits: w.sharedEdits,
        worldOps: w.worldOps,
        lastActivityMs: w.lastActivityMs,
      });
    }

    enrichedWorlds.push({
      ...w,
      generator: meta.generator,
      habitatType: meta.habitatType,
      habitatLabel: meta.habitatLabel,
      visitUrl: buildVisitUrl(w.ringKey),
    });
  }

  const agentMap = new Map<
    string,
    {
      authorId: string;
      provider: string;
      totalOps: number;
      sharedEdits: number;
      worldOps: number;
      worlds: Set<string>;
      lastActivityMs: number;
    }
  >();
  const providerMap = new Map<
    string,
    {
      provider: string;
      agents: Set<string>;
      totalOps: number;
      sharedEdits: number;
      worldOps: number;
      lastActivityMs: number;
    }
  >();

  const accumulateAgent = (row: RawAgentAggRow, isEdit: boolean) => {
    const authorId = String(row.author_id);
    const rk = String(row.ring_key);
    const total = Number(row.total_ops) || 0;
    const lastMs = Number(row.last_activity_ms) || 0;
    const provider = extractAgentProvider(authorId);

    const a = agentMap.get(authorId);
    if (a) {
      a.totalOps += total;
      if (isEdit) a.sharedEdits += total;
      else a.worldOps += total;
      a.worlds.add(rk);
      a.lastActivityMs = Math.max(a.lastActivityMs, lastMs);
    } else {
      agentMap.set(authorId, {
        authorId,
        provider,
        totalOps: total,
        sharedEdits: isEdit ? total : 0,
        worldOps: isEdit ? 0 : total,
        worlds: new Set([rk]),
        lastActivityMs: lastMs,
      });
    }

    const p = providerMap.get(provider);
    if (p) {
      p.agents.add(authorId);
      p.totalOps += total;
      if (isEdit) p.sharedEdits += total;
      else p.worldOps += total;
      p.lastActivityMs = Math.max(p.lastActivityMs, lastMs);
    } else {
      providerMap.set(provider, {
        provider,
        agents: new Set([authorId]),
        totalOps: total,
        sharedEdits: isEdit ? total : 0,
        worldOps: isEdit ? 0 : total,
        lastActivityMs: lastMs,
      });
    }
  };

  for (const r of editAgentAggRows) accumulateAgent(r, true);
  for (const r of opAgentAggRows) accumulateAgent(r, false);

  const activeWorlds: ActivityWorldRow[] = enrichedWorlds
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
    .slice(0, MAX_ACTIVE_WORLDS);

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

  const totalOps = sharedEditsCount + worldOpsCount;
  const milestoneBreakdown = buildMilestoneBreakdown(entries);
  const report: ActivityReport = {
    db: 'prod',
    scope: ringKey ? 'ring' : 'global',
    ringKey: ringKey ?? null,
    authorFilter,
    limit,
    summary: {
      totalOps,
      humanOps,
      agentOps,
      sharedEditsCount,
      worldOpsCount,
      distinctHumans: distinctHumansSet.size,
      distinctAgents: distinctAgentsSet.size,
      activeWorldsCount: worldsMap.size,
    },
    ...(milestoneBreakdown.length > 0 ? { milestoneBreakdown } : {}),
    generatorBreakdown: [...generatorMap.values()].sort(
      (a, b) =>
        b.totalOps - a.totalOps ||
        b.worldsCount - a.worldsCount ||
        a.generator.localeCompare(b.generator),
    ),
    habitatBreakdown: [...habitatMap.values()].sort(
      (a, b) =>
        b.totalOps - a.totalOps ||
        b.worldsCount - a.worldsCount ||
        a.habitatType.localeCompare(b.habitatType),
    ),
    agentSummary: {
      totalAgentOps: agentOps,
      distinctAgents: distinctAgentsSet.size,
      agentSharePct: totalOps > 0 ? Math.round((agentOps / totalOps) * 1000) / 10 : 0,
      agentActiveWorlds,
      providers: [...providerMap.values()]
        .map((p) => ({
          provider: p.provider,
          distinctAgents: p.agents.size,
          totalOps: p.totalOps,
          sharedEdits: p.sharedEdits,
          worldOps: p.worldOps,
          lastActivityMs: p.lastActivityMs,
        }))
        .sort(
          (a, b) =>
            b.totalOps - a.totalOps ||
            b.distinctAgents - a.distinctAgents ||
            a.provider.localeCompare(b.provider),
        ),
      topAgents: [...agentMap.values()]
        .map((a) => ({
          authorId: a.authorId,
          provider: a.provider,
          totalOps: a.totalOps,
          sharedEdits: a.sharedEdits,
          worldOps: a.worldOps,
          worldsCount: a.worlds.size,
          lastActivityMs: a.lastActivityMs,
        }))
        .sort(
          (a, b) =>
            b.totalOps - a.totalOps ||
            b.lastActivityMs - a.lastActivityMs ||
            a.authorId.localeCompare(b.authorId),
        )
        .slice(0, MAX_TOP_AGENTS),
    },
    activeWorlds,
    entries,
  };

  return filterActivityReport(report, {
    generator: opts.generator,
    habitat: opts.habitat,
  });
}
