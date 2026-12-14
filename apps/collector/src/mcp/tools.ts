// Worker-local handlers for the remote MCP tools. Only the request context holds identity and bindings.
import type { RingEnds, RingPos, WorldGeneratorId } from '@arcward/core';
import {
  type AgentAutopilotConfig,
  type AgentNavMode,
  type AgentScoutGoal,
  observeSurroundings,
  runAutopilotSimulation,
  scoutCandidates,
} from '@arcward/sim';
import type { Env } from '../env.ts';
import { checkDualRateLimit, RateLimiter, tokenBucketQuota } from '../lib/rate-limit.ts';
import { checkWorldOpInput, isWorldOpKind, WORLD_REGION_EDGE_M } from '../routes/world-validate.ts';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  submitSharedEditOp,
} from '../shared-edits/store.ts';
import {
  type ProtectedZoneAnchor,
  SHARED_EDIT_PROTECTED_ZONE_M,
} from '../shared-edits/validate.ts';
import { buildWorldGeneratorCatalog } from './catalog.ts';
import { compareWorldGenerators, MAX_COMPARE_GENERATORS } from './compare-brief.ts';
import { describeHabitatGeometry } from './habitat.ts';
import {
  aliasAuthorId,
  aliasCourseId,
  aliasEntityId,
  aliasRingKey,
  isAgentAuthorId,
} from './id-alias.ts';
import { sampleLocalGridFast } from './local-grid.ts';
import {
  listNearbyLandmarks,
  type NearbyLandmarkCategory,
  type PlanRouteTarget,
  planRoute,
} from './navigation.ts';
import {
  classifyWorldAccess,
  emitAgentPresencePose,
  type McpAgentPresenceEvent,
} from './presence-hook.ts';
import { buildHabitatProfile, previewWorldGenerator } from './profile.ts';
import {
  MAX_CIRCUIT_STOPS,
  MIN_CIRCUIT_STOPS,
  planScenicCircuit,
  type ScenicCircuitEndsInput,
  type ScenicCircuitMode,
} from './scenic-circuit.ts';
import { createRemoteRegistry, perMinute } from './tool-catalog.ts';
import { renderTopoCard, type TopoCardView } from './topo-card.ts';
import {
  MCP_MAX_MOVE_DURATION_S,
  type McpAgentIdentity,
  type McpToolCallResult,
  type McpToolName,
  parseOptionalRingPos,
} from './types.ts';
import {
  listActiveSharedWorlds,
  type OrbitalLaunchEndsInput,
  planOrbitalLaunch,
} from './v9-orbital-shared-transit.ts';
import {
  findLandmarkVista,
  type LandmarkVistaEndsInput,
  type LandmarkVistaFeature,
  MAX_VISTA_COUNT,
  MIN_VISTA_COUNT,
  VISTA_FEATURES,
} from './vista-profile.ts';
import { queryWorldActivity, type WorldActivityAuthorFilter } from './world-activity.ts';
import {
  createHeadlessMcpSession,
  createHeadlessWalkSystem,
  type HeadlessMcpSession,
  neighborRegionCoords,
  parseMcpRingKey,
  type RingHabitatOverrides,
  regionCoordForPos,
} from './world-session.ts';

const AGENT_CAIRN_REGION_CAP = 4;
const AGENT_ECHO_REGION_CAP = 4;
const VALID_SCOUT_GOALS = new Set<string>([
  'overlook',
  'waterfall',
  'ruin',
  'transit',
  'rim_cascade',
  'nearest_explorer',
]);
const VALID_NAV_MODES = new Set<string>(['walk', 'glide', 'flycycle', 'ship']);

export interface McpToolExecutionError {
  readonly kind: 'invalid_params' | 'forbidden' | 'rate_limited' | 'conflict' | 'internal';
  readonly message: string;
}

export type McpToolExecutionOutcome =
  | { readonly ok: true; readonly result: McpToolCallResult }
  | { readonly ok: false; readonly error: McpToolExecutionError };

export interface McpExecutionOptions {
  readonly readLimiter?: RateLimiter;
  readonly readIpLimiter?: RateLimiter;
  readonly writeLimiter?: RateLimiter;
  /** Per-IP bucket for write tools, checked in `handler.ts` before the tool runs. */
  readonly writeIpLimiter?: RateLimiter;
  readonly sharedEditLimiter?: HourlyEditRateLimiter;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly clientIpKey?: string;
  readonly skipHandlerIpLimit?: boolean;
  readonly verifiedAgent?: boolean;
  readonly onAgentPose?: (event: McpAgentPresenceEvent) => void | Promise<void>;
  readonly now?: () => number;
}

const defaultReadLimiter = new RateLimiter(6, perMinute.read / 60);
const defaultReadIpLimiter = new RateLimiter(60, 10);
const defaultWriteLimiter = new RateLimiter(4, perMinute['world-edit'] / 60);
const defaultWriteIpLimiter = new RateLimiter(8, 0.05);
const defaultSharedEditLimiter = new HourlyEditRateLimiter();
const DEFAULT_SPAWN_PROTECTED_ZONES: readonly ProtectedZoneAnchor[] = Object.freeze([
  Object.freeze({
    id: 'spawn-origin',
    kind: 'spawn',
    pos: Object.freeze({ ts0: 0, s: 0, u: 0, h: 0 }),
    radiusM: SHARED_EDIT_PROTECTED_ZONE_M,
  }),
]);

function okResult(
  structured: Record<string, unknown>,
  textSummary?: string,
): McpToolExecutionOutcome {
  return {
    ok: true,
    result: {
      content: [{ type: 'text', text: textSummary ?? JSON.stringify(structured) }],
      structuredContent: structured,
    },
  };
}

function asObj(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function finiteOpt(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

let generatedIdCounter = 0;

function makeDeterministicId(
  prefix: string,
  authorId: string,
  ringKey: string,
  nowMs: number,
): string {
  generatedIdCounter = (generatedIdCounter + 1) % 1_000_000;
  const slug = authorId.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 14);
  const ring = ringKey.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 12);
  const ts = Math.floor(nowMs % 1_000_000).toString(36);
  const seq = generatedIdCounter.toString(36);
  return `${prefix}-${slug}-${ring}-${ts}-${seq}`.slice(0, 64);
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
    return {
      ok: false,
      error: { kind: 'invalid_params', message: checked.error },
    };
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

  if (!inserted)
    return { ok: false, error: { kind: 'forbidden', message: 'entity belongs to another author' } };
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

// The presence wire still caps the provider at 24 characters (#5570). Preserve every
// owner bit by moving the final ten hex digits into the slug, never into stored ops.
function presenceId(authorId: string): string {
  return authorId.replace(/^agent:(p_[a-f0-9]{22})([a-f0-9]{10}):(\d+)$/, 'agent:$1:$2-$3');
}

function parseHabitatOverrides(args: Record<string, unknown>): RingHabitatOverrides | undefined {
  const ends: RingEnds | undefined =
    args.ends === 'caps' || args.ends === 'rim' ? args.ends : undefined;
  const bands =
    typeof args.bands === 'number' &&
    Number.isSafeInteger(args.bands) &&
    args.bands >= 1 &&
    args.bands <= 12
      ? args.bands
      : undefined;
  const generator =
    typeof args.generator === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/.test(args.generator.trim())
      ? (args.generator.trim() as WorldGeneratorId)
      : undefined;
  if (ends === undefined && bands === undefined && generator === undefined) return undefined;
  return {
    ...(ends !== undefined ? { ends } : {}),
    ...(bands !== undefined ? { bands } : {}),
    ...(generator !== undefined ? { generator } : {}),
  };
}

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
    return {
      ok: false,
      error: {
        kind: 'invalid_params',
        message: 'kind must be cairn, echo-stone, marking, or craft-ghost',
      },
    };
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
  if (!session) {
    return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
  }
  const canonicalKey = session.canonicalRingKey;
  const hasLegacyNameKey = canonicalKey !== ringKey;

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
    const binds: unknown[] = hasLegacyNameKey ? [canonicalKey, ringKey] : [canonicalKey];
    const clauses = [
      hasLegacyNameKey ? 'ring_key IN (?1, ?2)' : 'ring_key = ?1',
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

/** Executes one validated MCP tool call under `identity`'s scoped rate limits. */
export async function executeMcpTool(
  toolName: McpToolName,
  rawArgs: unknown,
  identity: McpAgentIdentity,
  env: Env,
  opts: McpExecutionOptions = {},
): Promise<McpToolExecutionOutcome> {
  const args = asObj(rawArgs);
  if (!args) {
    return {
      ok: false,
      error: { kind: 'invalid_params', message: 'arguments must be a JSON object' },
    };
  }

  const now = opts.now ?? (() => Date.now());
  const nowMs = now();
  const capability = registry.resolve(toolName);
  const isWrite = capability.effect === 'world-edit';
  const limiter = isWrite
    ? (opts.writeLimiter ?? defaultWriteLimiter)
    : (opts.readLimiter ?? defaultReadLimiter);
  const ipKey = opts.clientIpKey ?? 'ip:anonymous';
  const ipLim = opts.skipHandlerIpLimit
    ? null
    : isWrite
      ? (opts.writeIpLimiter ?? (env.ENV === 'dev' ? null : defaultWriteIpLimiter))
      : (opts.readIpLimiter ?? (env.ENV === 'dev' ? null : defaultReadIpLimiter));
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(limiter, `${identity.authorId}:${isWrite ? 'w' : 'r'}`, nowMs),
    ...(ipLim
      ? { ipMemory: tokenBucketQuota(ipLim, `${ipKey}:mcp-${isWrite ? 'w' : 'r'}`, nowMs) }
      : {}),
    identityBinding: {
      binding: isWrite ? env.RL_WORLD_WRITE_ID : env.RL_MCP_READ_ID,
      key: `mcp-${isWrite ? 'w' : 'r'}:id:${identity.authorId}`,
    },
    ...(opts.skipHandlerIpLimit
      ? {}
      : {
          ipBinding: {
            binding: isWrite ? env.RL_WORLD_WRITE_IP : env.RL_MCP_READ_IP,
            key: `mcp-${isWrite ? 'w' : 'r'}:ip:${ipKey}`,
          },
        }),
  });
  if (!rl.allowed) {
    return {
      ok: false,
      error: {
        kind: 'rate_limited',
        message:
          rl.scope === 'ip'
            ? `${isWrite ? 'write' : 'read'} rate limit exceeded for this address`
            : `rate limit exceeded for ${identity.authorId}`,
      },
    };
  }

  return capability.run(args, { identity, env, opts, now, nowMs });
}

interface ToolContext {
  readonly identity: McpAgentIdentity;
  readonly env: Env;
  readonly opts: McpExecutionOptions;
  readonly now: () => number;
  readonly nowMs: number;
}

type Handler<Context = ToolContext> = (
  args: Record<string, unknown>,
  context: Context,
) => McpToolExecutionOutcome | Promise<McpToolExecutionOutcome>;

function withPosition(
  run: Handler<ToolContext & { ringKey: string; parsedPos: RingPos | undefined }>,
): Handler {
  return (args, context) => {
    const ringKey = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
    if (!ringKey) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
      };
    }

    const parsedPos = parseOptionalRingPos(args.pos);
    if (parsedPos === null) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'pos must have integer ts0 and finite s, u, h' },
      };
    }

    return run(args, { ...context, ringKey, parsedPos });
  };
}

function withSession(
  hydrateD1: boolean,
  run: Handler<ToolContext & { ringKey: string; session: HeadlessMcpSession }>,
): Handler {
  return withPosition(async (args, context) => {
    const { ringKey, parsedPos, env } = context;
    const habitatOverrides = parseHabitatOverrides(args);
    const session = await createHeadlessMcpSession(
      {
        ringKey,
        habitat: habitatOverrides,
        pos: parsedPos,
        yawDeg: finiteOpt(args.yawDeg),
        pitchDeg: finiteOpt(args.pitchDeg),
        simTimeS: finiteOpt(args.simTimeS),
        hydrateD1,
      },
      env,
    );
    if (!session) {
      return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
    }

    return run(args, { ...context, session });
  });
}

function placement(toolName: 'place_cairn' | 'place_echo_stone'): Handler {
  return withPosition(async (args, { parsedPos, ringKey, identity, env, nowMs }) => {
    if (!parsedPos) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: `${toolName} requires an explicit pos` },
      };
    }
    const session = await createHeadlessMcpSession(
      { ringKey, pos: parsedPos, hydrateD1: false },
      env,
    );
    if (!session) {
      return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
    }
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

const handlers: Record<McpToolName, Handler> = {
  list_world_generators() {
    const catalog = buildWorldGeneratorCatalog();
    return okResult({
      generators: catalog.generators,
      presets: catalog.presets,
    });
  },

  preview_world_generator(args) {
    const generator = typeof args.generator === 'string' ? args.generator.trim() : '';
    if (!generator) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'generator must be a non-empty string' },
      };
    }
    let ends: RingEnds | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "rim" or "caps"' },
        };
      }
      ends = args.ends;
    }
    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }
    const seed = typeof args.seed === 'string' && args.seed.trim() ? args.seed.trim() : undefined;
    const outcome = previewWorldGenerator({ generator, seed, ends, bands });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.preview });
  },

  async list_world_activity(args, { env }) {
    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }
    let authorType: WorldActivityAuthorFilter = 'all';
    if (args.authorType !== undefined) {
      if (args.authorType !== 'all' && args.authorType !== 'agent' && args.authorType !== 'human') {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: 'authorType must be "all", "agent", or "human"',
          },
        };
      }
      authorType = args.authorType;
    }
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isSafeInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 50
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'limit must be an integer between 1 and 50' },
        };
      }
      limit = args.limit;
    }
    const snapshot = await queryWorldActivity(env, {
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(limit !== undefined ? { limit } : {}),
      authorType,
    });
    return okResult({ ...snapshot });
  },

  compare_world_generators(args) {
    let generators: string[] | undefined;
    if (args.generators !== undefined) {
      if (
        !Array.isArray(args.generators) ||
        args.generators.length === 0 ||
        args.generators.length > MAX_COMPARE_GENERATORS ||
        args.generators.some((g) => typeof g !== 'string' || g.trim().length === 0)
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `generators must be an array of 1..${MAX_COMPARE_GENERATORS} non-empty generator IDs`,
          },
        };
      }
      generators = args.generators as string[];
    }

    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }

    let ends: RingEnds | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "rim" or "caps"' },
        };
      }
      ends = args.ends;
    }

    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }

    const outcome = compareWorldGenerators({
      ...(generators ? { generators } : {}),
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.result });
  },

  plan_scenic_circuit(args) {
    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }

    let generatorId: string | undefined;
    if (args.generatorId !== undefined && args.generatorId !== null && args.generatorId !== '') {
      if (typeof args.generatorId !== 'string' || args.generatorId.trim().length === 0) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'generatorId must be a non-empty string' },
        };
      }
      generatorId = args.generatorId.trim();
    }

    let stops: number | undefined;
    if (args.stops !== undefined) {
      if (
        typeof args.stops !== 'number' ||
        !Number.isSafeInteger(args.stops) ||
        args.stops < MIN_CIRCUIT_STOPS ||
        args.stops > MAX_CIRCUIT_STOPS
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `stops must be an integer between ${MIN_CIRCUIT_STOPS} and ${MAX_CIRCUIT_STOPS}`,
          },
        };
      }
      stops = args.stops;
    }

    let mode: ScenicCircuitMode | undefined;
    if (args.mode !== undefined) {
      if (args.mode !== 'fly' && args.mode !== 'soar' && args.mode !== 'walk') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'mode must be "fly", "soar", or "walk"' },
        };
      }
      mode = args.mode;
    }

    let loop: boolean | undefined;
    if (args.loop !== undefined) {
      if (typeof args.loop !== 'boolean') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'loop must be a boolean' },
        };
      }
      loop = args.loop;
    }

    let ends: ScenicCircuitEndsInput | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'open' && args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "open", "rim", or "caps"' },
        };
      }
      ends = args.ends;
    }

    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }

    const outcome = planScenicCircuit({
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(generatorId ? { generatorId } : {}),
      ...(stops !== undefined ? { stops } : {}),
      ...(mode ? { mode } : {}),
      ...(loop !== undefined ? { loop } : {}),
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.circuit });
  },

  find_landmark_vista(args) {
    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseMcpRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }

    let generatorId: string | undefined;
    if (args.generatorId !== undefined && args.generatorId !== null && args.generatorId !== '') {
      if (typeof args.generatorId !== 'string' || args.generatorId.trim().length === 0) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'generatorId must be a non-empty string' },
        };
      }
      generatorId = args.generatorId.trim();
    }

    let feature: LandmarkVistaFeature | undefined;
    if (args.feature !== undefined) {
      if (
        typeof args.feature !== 'string' ||
        !(VISTA_FEATURES as readonly string[]).includes(args.feature)
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `feature must be one of ${VISTA_FEATURES.join(', ')}`,
          },
        };
      }
      feature = args.feature as LandmarkVistaFeature;
    }

    let ends: LandmarkVistaEndsInput | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'open' && args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "open", "rim", or "caps"' },
        };
      }
      ends = args.ends;
    }

    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }

    let count: number | undefined;
    if (args.count !== undefined) {
      if (
        typeof args.count !== 'number' ||
        !Number.isSafeInteger(args.count) ||
        args.count < MIN_VISTA_COUNT ||
        args.count > MAX_VISTA_COUNT
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `count must be an integer between ${MIN_VISTA_COUNT} and ${MAX_VISTA_COUNT}`,
          },
        };
      }
      count = args.count;
    }

    const outcome = findLandmarkVista({
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(generatorId ? { generatorId } : {}),
      ...(feature ? { feature } : {}),
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
      ...(count !== undefined ? { count } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.result });
  },

  plan_orbital_launch(args) {
    const rawRingKey = typeof args.ringKey === 'string' ? args.ringKey : '';
    let ends: OrbitalLaunchEndsInput | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'open' && args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "open", "rim", or "caps"' },
        };
      }
      ends = args.ends;
    }
    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }
    let targetRingKey: string | undefined;
    if (args.targetRingKey !== undefined) {
      if (typeof args.targetRingKey !== 'string') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'targetRingKey must be a string' },
        };
      }
      targetRingKey = args.targetRingKey;
    }
    const pos = parseOptionalRingPos(args.pos);
    if (pos === null) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'pos must be a valid RingPos object' },
      };
    }

    const outcome = planOrbitalLaunch({
      ringKey: rawRingKey,
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
      ...(targetRingKey !== undefined ? { targetRingKey } : {}),
      ...(pos ? { pos } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.result });
  },

  async list_active_shared_worlds(args, { env }) {
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isSafeInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 30
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'limit must be an integer between 1 and 30' },
        };
      }
      limit = args.limit;
    }
    let includeCuratedFallback: boolean | undefined;
    if (args.includeCuratedFallback !== undefined) {
      if (typeof args.includeCuratedFallback !== 'boolean') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'includeCuratedFallback must be a boolean' },
        };
      }
      includeCuratedFallback = args.includeCuratedFallback;
    }
    const result = await listActiveSharedWorlds(env, {
      ...(limit !== undefined ? { limit } : {}),
      ...(includeCuratedFallback !== undefined ? { includeCuratedFallback } : {}),
    });
    return okResult({ ...result });
  },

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
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
      };
    }

    const db = env.WORLD_DB ?? env.OBS_DB;
    if (!db) {
      return {
        ok: false,
        error: { kind: 'internal', message: 'shared world database is not configured' },
      };
    }
    const session = await createHeadlessMcpSession({ ringKey, hydrateD1: false }, env);
    if (!session) {
      return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
    }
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
      return { ok: false, error: { kind: 'invalid_params', message: result.error } };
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
  observe_surroundings: withSession(
    true,
    async (args, { ringKey, session, identity, env, opts }) => {
      const surroundings = observeSurroundings(session.world, {
        ctx: session.runtime.ctx,
        ground: session.runtime.ground,
        water: null,
        radiusM: finiteOpt(args.radiusM),
        maxItems: finiteOpt(args.maxItems),
      });
      const habitat = describeHabitatGeometry(session.runtime.spec, surroundings.pose.pos);
      if (opts.verifiedAgent && classifyWorldAccess(args) === 'shared') {
        await emitAgentPresencePose(
          {
            ringKey: session.canonicalRingKey,
            authorId: presenceId(identity.authorId),
            mode: 'walk',
            pos: surroundings.pose.pos,
            yawRad: (surroundings.pose.yawDeg * Math.PI) / 180,
            pitchRad: (surroundings.pose.pitchDeg * Math.PI) / 180,
            circumferenceM: session.runtime.spec.circumferenceM,
          },
          env,
          opts.onAgentPose,
        );
      }
      return okResult({
        ringKey,
        canonicalRingKey: session.canonicalRingKey,
        authorId: identity.authorId,
        habitat,
        surroundings,
      });
    },
  ),

  list_nearby_landmarks: withSession(false, (args, { ringKey, session }) => {
    const rawCat = typeof args.category === 'string' ? args.category : 'all';
    const validCat: NearbyLandmarkCategory =
      rawCat === 'landmark' || rawCat === 'overlook' || rawCat === 'shoreline' || rawCat === 'river'
        ? rawCat
        : 'all';
    const landmarks = listNearbyLandmarks(session, {
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
      category: validCat,
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      habitat,
      landmarks,
    });
  }),

  plan_route: withSession(false, (args, { ringKey, session }) => {
    const rawTarget = asObj(args.target);
    if (!rawTarget) {
      return { ok: false, error: { kind: 'invalid_params', message: 'target must be an object' } };
    }
    let target: PlanRouteTarget;
    if (rawTarget.kind === 'pos') {
      const targetPos = parseOptionalRingPos(rawTarget.pos);
      if (!targetPos) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'target.pos must be a valid RingPos' },
        };
      }
      target = { kind: 'pos', pos: targetPos };
    } else if (rawTarget.kind === 'bearing') {
      const bearingDeg = finiteOpt(rawTarget.bearingDeg);
      const distM = finiteOpt(rawTarget.distM);
      if (bearingDeg === undefined || distM === undefined || !(distM > 0) || distM > 10_000) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: 'bearing target requires finite bearingDeg and distM in (0, 10000]',
          },
        };
      }
      target = { kind: 'bearing', bearingDeg, distM };
    } else {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'target.kind must be "pos" or "bearing"' },
      };
    }
    const route = planRoute(session, target, finiteOpt(args.steps) ?? 12, {
      avoidWindowStrips: args.avoidWindowStrips === true,
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      habitat,
      route,
    });
  }),

  get_habitat_profile: withSession(false, (_args, { ringKey, session }) => {
    const profile = buildHabitatProfile(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      profile,
    });
  }),

  sample_local_grid: withSession(false, (args, { ringKey, session }) => {
    const grid = sampleLocalGridFast(session.world, {
      size: finiteOpt(args.size),
      stepM: finiteOpt(args.stepM),
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
    });
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      grid,
    });
  }),

  scout_for: withSession(false, (args, { ringKey, session }) => {
    const goal = typeof args.goal === 'string' ? args.goal : '';
    if (!VALID_SCOUT_GOALS.has(goal)) {
      return {
        ok: false,
        error: {
          kind: 'invalid_params',
          message:
            'goal must be one of overlook, waterfall, ruin, transit, rim_cascade, nearest_explorer',
        },
      };
    }
    const candidates = scoutCandidates(session.world, goal as AgentScoutGoal, {
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
    });
    return okResult({
      ringKey,
      goal,
      candidates,
    });
  }),

  move_to: withSession(true, async (args, { ringKey, session, identity, env, opts }) => {
    const rawTarget = asObj(args.target);
    if (!rawTarget) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'target must be an object' },
      };
    }
    let target: AgentAutopilotConfig['target'];
    if (rawTarget.kind === 'pos') {
      const targetPos = parseOptionalRingPos(rawTarget.pos);
      if (!targetPos) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'target.pos must be a valid RingPos' },
        };
      }
      target = { kind: 'pos', pos: targetPos };
    } else if (rawTarget.kind === 'bearing') {
      const bearingDeg = finiteOpt(rawTarget.bearingDeg);
      const distM = finiteOpt(rawTarget.distM);
      if (bearingDeg === undefined || distM === undefined || !(distM > 0) || distM > 2_000) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: 'bearing target requires finite bearingDeg and distM in (0, 2000]',
          },
        };
      }
      target = { kind: 'bearing', bearingDeg, distM };
    } else {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'target.kind must be "pos" or "bearing"' },
      };
    }

    const mode: AgentNavMode =
      typeof args.mode === 'string' && VALID_NAV_MODES.has(args.mode)
        ? (args.mode as AgentNavMode)
        : 'walk';
    const requestedMaxS = finiteOpt(args.maxDurationS) ?? 10;
    const maxDurationS = Math.max(0.5, Math.min(MCP_MAX_MOVE_DURATION_S, requestedMaxS));
    const walkSystem = createHeadlessWalkSystem(session.runtime.ground);
    const runResult = runAutopilotSimulation(
      session.world,
      [walkSystem],
      {
        target,
        mode,
        arrivalRadiusM: finiteOpt(args.arrivalRadiusM),
        maxDurationS,
        run: typeof args.run === 'boolean' ? args.run : true,
        ground: session.runtime.ground,
        water: null,
      },
      1 / 20, // 20 Hz headless steps keep Worker CPU < 10 ms even for full 20 s walks
    );
    if (opts.verifiedAgent && classifyWorldAccess(args) === 'shared') {
      await emitAgentPresencePose(
        {
          ringKey: session.canonicalRingKey,
          authorId: presenceId(identity.authorId),
          mode,
          pos: runResult.finalPos,
          yawRad: (runResult.surroundings.pose.yawDeg * Math.PI) / 180,
          pitchRad: (runResult.surroundings.pose.pitchDeg * Math.PI) / 180,
          circumferenceM: session.runtime.spec.circumferenceM,
        },
        env,
        opts.onAgentPose,
      );
    }
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      authorId: identity.authorId,
      move: runResult,
    });
  }),

  render_topo_card: withSession(true, (args, { ringKey, session }) => {
    const view: TopoCardView = args.view === 'horizon' ? 'horizon' : 'topdown';
    const radiusM = finiteOpt(args.radiusM);
    const surroundings =
      view === 'horizon'
        ? observeSurroundings(session.world, {
            ctx: session.runtime.ctx,
            ground: session.runtime.ground,
            water: null,
            radiusM: radiusM ?? 1_200,
            maxItems: 24,
          })
        : null;
    const card = renderTopoCard(session.world, {
      view,
      radiusM,
      widthPx: finiteOpt(args.widthPx),
      heightPx: finiteOpt(args.heightPx),
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
      radar: surroundings?.radar,
      pose: surroundings?.pose,
    });
    return okResult(
      {
        ringKey: aliasRingKey(ringKey),
        view: card.view,
        widthPx: card.widthPx,
        heightPx: card.heightPx,
        radiusM: card.radiusM,
        mimeType: card.mimeType,
        habitat: card.habitat,
        svg: card.svg,
      },
      card.svg,
    );
  }),
};

const registry = createRemoteRegistry(handlers);
export const MCP_TOOLS = registry.tools;
export const isMcpToolName = registry.isMcpToolName;
export const MCP_WRITE_TOOL_NAMES: ReadonlySet<string> = registry.writeNames;
