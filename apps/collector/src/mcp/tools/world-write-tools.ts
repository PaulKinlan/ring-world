// Shared-world write and per-world activity query MCP handlers.
import type { Env } from '../../env.ts';
import {
  checkWorldOpInput,
  isWorldOpKind,
  WORLD_REGION_EDGE_M,
} from '../../routes/world-validate.ts';
import { compactChunkSnapshot, submitSharedEditOp } from '../../shared-edits/store.ts';
import {
  aliasAuthorId,
  aliasCourseId,
  aliasEntityId,
  aliasRingKey,
  isAgentAuthorId,
} from '../id-alias.ts';
import { classifyWorldAccess } from '../presence-hook.ts';
import { ringKeySqlFilter } from '../shared-world-key.ts';
import type { McpAgentIdentity, parseOptionalRingPos } from '../types.ts';
import {
  createHeadlessMcpSession,
  neighborRegionCoords,
  parseMcpRingKey,
  regionCoordForPos,
} from '../world-session.ts';
import {
  AGENT_CAIRN_REGION_CAP,
  AGENT_ECHO_REGION_CAP,
  DEFAULT_SPAWN_PROTECTED_ZONES,
  defaultSharedEditLimiter,
  finiteOpt,
  type Handler,
  invalidParams,
  type McpToolExecutionOutcome,
  makeDeterministicId,
  okResult,
  unsupportedRing,
  withPosition,
} from './common.ts';

interface ActivityDbRow {
  seq: number;
  rs: number;
  ru: number;
  kind: string;
  action: string;
  entity_id: string;
  author_id: string;
  author_kind: string;
  sim_time_s: number;
  created_at: number;
  payload_json: string;
}

async function persistAgentWorldOp(
  env: Env,
  ringKey: string,
  kind: 'cairn' | 'echo-stone',
  identity: McpAgentIdentity,
  rawOp: Record<string, unknown>,
  nowMs: number,
): Promise<McpToolExecutionOutcome> {
  const checked = checkWorldOpInput(rawOp);
  if (!checked.ok) {
    return invalidParams(checked.error);
  }
  const op = checked.value;
  const db = env.WORLD_DB ?? env.OBS_DB;
  const payloadJson = JSON.stringify(op.payload);

  // Idempotent duplicate check (mirrors routes/world.ts exact semantics).
  const existing = await db
    .prepare(
      `SELECT seq, kind, action, entity_id, author_id, payload_json
       FROM world_ops
       WHERE ring_key = ?1 AND client_op_id = ?2`,
    )
    .bind(ringKey, op.clientOpId)
    .first<{
      seq: number;
      kind: string;
      action: string;
      entity_id: string;
      author_id: string;
      payload_json: string;
    }>();

  if (existing) {
    if (
      existing.author_id !== identity.authorId ||
      existing.kind !== op.kind ||
      existing.action !== op.action ||
      existing.entity_id !== op.entityId ||
      existing.payload_json !== payloadJson
    ) {
      return {
        ok: false,
        error: {
          kind: 'conflict',
          message: 'clientOpId already used with a different op payload',
        },
      };
    }
    return okResult({
      ok: true,
      duplicate: true,
      seq: existing.seq,
      ringKey,
      region: { rs: op.rs, ru: op.ru, edgeM: WORLD_REGION_EDGE_M },
      kind: op.kind,
      entityId: op.entityId,
      clientOpId: op.clientOpId,
      authorId: identity.authorId,
      authorKind: 'agent',
    });
  }

  // Enforce per-region agent active density cap (4 cairns / 4 echo-stones).
  const cap = kind === 'cairn' ? AGENT_CAIRN_REGION_CAP : AGENT_ECHO_REGION_CAP;
  const counts = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN action = 'place' THEN 1 ELSE 0 END) AS creates,
         SUM(CASE WHEN action = 'remove' THEN 1 ELSE 0 END) AS removes
       FROM world_ops
       WHERE ring_key = ?1 AND rs = ?2 AND ru = ?3 AND kind = ?4
         AND author_id = ?5 AND hidden = 0`,
    )
    .bind(ringKey, op.rs, op.ru, kind, identity.authorId)
    .first<{ creates: number | null; removes: number | null }>();
  const activeCount = Math.max(0, (counts?.creates ?? 0) - (counts?.removes ?? 0));
  if (activeCount >= cap) {
    return {
      ok: false,
      error: {
        kind: 'rate_limited',
        message: `agent region cap reached (${cap} active ${kind}s in region ${op.rs},${op.ru})`,
      },
    };
  }

  const inserted = await db
    .prepare(
      `INSERT INTO world_ops (
         ring_key, rs, ru, kind, action, entity_id, client_op_id,
         author_id, author_kind, sim_time_s, created_at, hidden, payload_json
       ) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, ?12
       WHERE ?8 = COALESCE((SELECT author_id FROM world_ops
         WHERE ring_key = ?1 AND kind = ?4 AND entity_id = ?6 AND action = ?5 AND hidden = 0
         ORDER BY seq DESC LIMIT 1), ?8)
       RETURNING seq`,
    )
    .bind(
      ringKey,
      op.rs,
      op.ru,
      op.kind,
      op.action,
      op.entityId,
      op.clientOpId,
      identity.authorId,
      'agent',
      op.simTimeS,
      nowMs,
      payloadJson,
    )
    .first<{ seq: number }>();

  if (!inserted) {
    return { ok: false, error: { kind: 'forbidden', message: 'entity belongs to another author' } };
  }
  return okResult({
    ok: true,
    duplicate: false,
    seq: inserted.seq,
    ringKey,
    region: { rs: op.rs, ru: op.ru, edgeM: WORLD_REGION_EDGE_M },
    kind: op.kind,
    entityId: op.entityId,
    clientOpId: op.clientOpId,
    authorId: identity.authorId,
    authorKind: 'agent',
  });
}

async function querySharedWorldActivity(
  env: Env,
  ringKey: string,
  args: Record<string, unknown>,
  parsedPos: ReturnType<typeof parseOptionalRingPos>,
): Promise<McpToolExecutionOutcome> {
  const db = env.WORLD_DB ?? env.OBS_DB;
  const hideAgents = args.hideAgents === true;
  const rawKind = typeof args.kind === 'string' ? args.kind : undefined;
  if (rawKind !== undefined && !isWorldOpKind(rawKind)) {
    return invalidParams('kind must be cairn, echo-stone, marking, or craft-ghost');
  }
  const limitRaw = finiteOpt(args.limit);
  const limit = limitRaw !== undefined ? Math.max(1, Math.min(50, Math.floor(limitRaw))) : 20;
  const scope: 'region' | 'ring' = parsedPos ? 'region' : 'ring';
  const displayRingKey = aliasRingKey(ringKey);
  const session = await createHeadlessMcpSession(
    {
      ringKey,
      ...(parsedPos ? { pos: parsedPos } : {}),
      hydrateD1: false,
    },
    env,
  );
  if (!session) return unsupportedRing;
  const canonicalKey = session.canonicalRingKey;
  const kf = ringKeySqlFilter(canonicalKey, ringKey);

  if (!db) {
    return okResult({
      ringKey: displayRingKey,
      canonicalRingKey: canonicalKey,
      scope,
      hideAgents,
      counts: { total: 0, humans: 0, agents: 0, byKind: {} },
      recentOps: [],
    });
  }

  let rows: ActivityDbRow[] = [];
  const fetchWorldOps = async (coord?: { rs: number; ru: number }): Promise<ActivityDbRow[]> => {
    const binds: unknown[] = [...kf.binds];
    const clauses = [
      kf.clause,
      ...(coord ? [`rs = ?${binds.length + 1}`, `ru = ?${binds.length + 2}`] : []),
      'hidden = 0',
    ];
    if (coord) binds.push(coord.rs, coord.ru);
    if (hideAgents) clauses.push(`author_kind != 'agent'`);
    if (rawKind) {
      binds.push(rawKind);
      clauses.push(`kind = ?${binds.length}`);
    }
    binds.push(limit);
    const res = await db
      .prepare(
        `SELECT seq, rs, ru, kind, action, entity_id, author_id, author_kind,
                sim_time_s, created_at, payload_json
         FROM world_ops
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq DESC
         LIMIT ?${binds.length}`,
      )
      .bind(...binds)
      .all<ActivityDbRow>();
    return res.results ?? [];
  };
  try {
    if (parsedPos) {
      const circ = session.runtime.spec.circumferenceM;
      const coords = neighborRegionCoords(parsedPos, circ, 256);
      const collected: ActivityDbRow[] = [];
      for (const coord of coords) {
        collected.push(...(await fetchWorldOps(coord)));
      }
      collected.sort((a, b) => b.seq - a.seq);
      rows = collected.slice(0, limit);
    } else {
      rows = await fetchWorldOps();
    }
  } catch {
    rows = [];
  }

  let humans = 0;
  let agents = 0;
  const byKind: Record<string, number> = {};
  const recentOps = rows.map((r) => {
    const isAgent = isAgentAuthorId(r.author_id, r.author_kind);
    if (isAgent) agents += 1;
    else humans += 1;
    byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    let payload: Record<string, unknown> = {};
    try {
      const p: unknown = JSON.parse(r.payload_json);
      if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
        payload = p as Record<string, unknown>;
      }
    } catch {
      payload = {};
    }
    const sanitizedPayload =
      typeof payload.courseId === 'string'
        ? { ...payload, courseId: aliasCourseId(payload.courseId) }
        : payload;
    return {
      seq: r.seq,
      region: { rs: r.rs, ru: r.ru },
      kind: r.kind,
      action: r.action,
      entityId: aliasEntityId(r.entity_id),
      authorId: aliasAuthorId(r.author_id, isAgent ? 'agent' : 'human'),
      authorKind: r.author_kind,
      simTimeS: r.sim_time_s,
      createdAt: r.created_at,
      payload: sanitizedPayload,
    };
  });

  return okResult({
    ringKey: displayRingKey,
    canonicalRingKey: canonicalKey,
    scope,
    hideAgents,
    counts: {
      total: recentOps.length,
      humans,
      agents,
      byKind,
    },
    recentOps,
  });
}

function placement(toolName: 'place_cairn' | 'place_echo_stone'): Handler {
  return withPosition(async (args, { parsedPos, ringKey, identity, env, nowMs }) => {
    if (!parsedPos) {
      return invalidParams(`${toolName} requires an explicit pos`);
    }
    const session = await createHeadlessMcpSession(
      { ringKey, pos: parsedPos, hydrateD1: false },
      env,
    );
    if (!session) return unsupportedRing;
    const sharedRingKey = session.canonicalRingKey;
    const { rs, ru } = regionCoordForPos(session.footPos, session.runtime.spec.circumferenceM);
    const entityId =
      typeof args.entityId === 'string' && args.entityId.trim()
        ? args.entityId.trim()
        : makeDeterministicId(
            toolName === 'place_cairn' ? 'cairn' : 'echo',
            identity.authorId,
            sharedRingKey,
            nowMs,
          );
    const clientOpId =
      typeof args.clientOpId === 'string' && args.clientOpId.trim()
        ? args.clientOpId.trim()
        : makeDeterministicId('mcp', identity.authorId, sharedRingKey, nowMs);
    const simTimeS = finiteOpt(args.simTimeS) ?? 0;

    if (toolName === 'place_cairn') {
      return persistAgentWorldOp(
        env,
        sharedRingKey,
        'cairn',
        identity,
        {
          rs,
          ru,
          kind: 'cairn',
          action: 'place',
          entityId,
          clientOpId,
          authorId: identity.authorId,
          authorKind: 'agent',
          simTimeS,
          payload: {
            cairnKind: args.cairnKind,
            pos: session.footPos,
            phrase: args.phrase,
          },
        },
        nowMs,
      );
    }

    return persistAgentWorldOp(
      env,
      sharedRingKey,
      'echo-stone',
      identity,
      {
        rs,
        ru,
        kind: 'echo-stone',
        action: 'place',
        entityId,
        clientOpId,
        authorId: identity.authorId,
        authorKind: 'agent',
        simTimeS,
        payload: {
          pos: session.footPos,
          timbre: args.timbre,
          cadence: args.cadence,
          phrase: args.phrase,
        },
      },
      nowMs,
    );
  });
}

export const worldWriteToolHandlers = {
  async submit_shared_edit(args, { identity, env, opts, now, nowMs }) {
    const worldAccess = classifyWorldAccess(args);
    if (worldAccess === 'private') {
      return {
        ok: false,
        error: {
          kind: 'forbidden',
          message:
            'submit_shared_edit is disabled on private /r/ worlds; target a shared /w/<ring> world',
        },
      };
    }

    const ringKey = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
    if (!ringKey) {
      return invalidParams('ringKey must be a valid canonical ring key');
    }

    const db = env.WORLD_DB ?? env.OBS_DB;
    if (!db) {
      return {
        ok: false,
        error: { kind: 'internal', message: 'shared world database is not configured' },
      };
    }
    const session = await createHeadlessMcpSession({ ringKey, hydrateD1: false }, env);
    if (!session) return unsupportedRing;
    const sharedRingKey = session.canonicalRingKey;
    const entityId =
      typeof args.entityId === 'string' && args.entityId.trim()
        ? args.entityId.trim()
        : makeDeterministicId('edit', identity.authorId, sharedRingKey, nowMs);
    const clientOpId =
      typeof args.clientOpId === 'string' && args.clientOpId.trim()
        ? args.clientOpId.trim()
        : makeDeterministicId('mcpedit', identity.authorId, sharedRingKey, nowMs);
    const simTimeS = finiteOpt(args.simTimeS) ?? 0;

    const result = await submitSharedEditOp(
      db,
      sharedRingKey,
      {
        kind: args.kind,
        action: args.action,
        entityId,
        clientOpId,
        authorId: identity.authorId,
        authorKind: 'agent',
        simTimeS,
        ...(args.chunkX !== undefined ? { chunkX: args.chunkX } : {}),
        ...(args.chunkY !== undefined ? { chunkY: args.chunkY } : {}),
        ...(args.chunkZ !== undefined ? { chunkZ: args.chunkZ } : {}),
        ...(args.rs !== undefined ? { rs: args.rs } : {}),
        ...(args.ru !== undefined ? { ru: args.ru } : {}),
        payload: args.payload,
      },
      {
        circumferenceM: session.runtime.spec.circumferenceM,
        protectedZones: opts.protectedZones ?? DEFAULT_SPAWN_PROTECTED_ZONES,
        limiter: opts.sharedEditLimiter ?? defaultSharedEditLimiter,
        now,
      },
    );

    if (!result.ok) {
      if (result.status === 429) {
        return { ok: false, error: { kind: 'rate_limited', message: result.error } };
      }
      if (result.status === 409) {
        return { ok: false, error: { kind: 'conflict', message: result.error } };
      }
      if (result.status === 403) {
        return { ok: false, error: { kind: 'forbidden', message: result.error } };
      }
      return invalidParams(result.error);
    }

    let snapshotHash: string | undefined;
    if (result.needsCompaction && !result.duplicate) {
      const snap = await compactChunkSnapshot(db, sharedRingKey, result.op.chunk, { now });
      if (snap) snapshotHash = snap.snapshotHash;
    }

    return okResult({
      ok: true,
      duplicate: result.duplicate,
      seq: result.seq,
      ringKey: sharedRingKey,
      chunk: result.op.chunk,
      region: { rs: result.op.rs, ru: result.op.ru, edgeM: WORLD_REGION_EDGE_M },
      chunkOpCount: result.chunkOpCount,
      needsCompaction: result.needsCompaction,
      ...(snapshotHash !== undefined ? { compacted: true, snapshotHash } : {}),
      op: result.op,
    });
  },
  place_cairn: placement('place_cairn'),
  place_echo_stone: placement('place_echo_stone'),
  get_shared_world_activity: withPosition((args, { env, ringKey, parsedPos }) =>
    querySharedWorldActivity(env, ringKey, args, parsedPos),
  ),
} satisfies Record<string, Handler>;
