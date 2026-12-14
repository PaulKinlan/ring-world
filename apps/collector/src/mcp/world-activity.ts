// Multi-agent shared-world activity aggregator for Remote Headless MCP v5:
//   - Tool: `list_world_activity` (optional `ringKey`, `limit`, `authorType`)
//   - Resource template: `arcward://world/{ringKey}/activity`
// Queries D1 `shared_edit_ops` + `world_ops` cleanly (with graceful fallback when D1 or a
// table is absent), classifies human vs AI-agent collaborators, and computes Option B
// land-strip-safe `safePos` coordinates ready for `observe_surroundings` / `plan_route`.
import {
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import type { Env } from '../env.ts';
import { WORLD_REGION_EDGE_M } from '../routes/world-validate.ts';
import {
  classifyHabitatStrip,
  type HabitatStripStatus,
  resolveHabitatBands,
  resolveOptionBPairCount,
  safeAbsS,
} from './habitat.ts';
import { aliasAuthorId, aliasEntityId, aliasRingKey, isAgentAuthorId } from './id-alias.ts';
import { parseOptionalRingPos } from './types.ts';
import { resolveRingRuntime, SHARED_WORLD_RING_OPTIONS } from './world-session.ts';

export type WorldActivityAuthorFilter = 'all' | 'agent' | 'human';
export type WorldActivityAuthorType = 'agent' | 'human';
export type WorldActivitySource = 'shared_edit' | 'world_op';
export type WorldActivityMilestoneBucket =
  | 'm3World'
  | 'm4Multiplayer'
  | 'm5Survival'
  | 'm6Orbital'
  | 'other';

export interface WorldActivityMilestoneBreakdown {
  readonly m3World: number;
  readonly m4Multiplayer: number;
  readonly m5Survival: number;
  readonly m6Orbital: number;
  readonly other: number;
}

export interface WorldActivityHabitatSummary {
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly isCylinder: boolean;
  readonly optionBPairCount: number;
  readonly stripLabel: string;
}

export interface WorldActivityEntry {
  readonly source: WorldActivitySource;
  readonly seq: number;
  readonly ringKey: string;
  readonly region: { readonly rs: number; readonly ru: number };
  readonly kind: string;
  readonly action: string;
  readonly entityId: string;
  readonly authorId: string;
  readonly authorType: WorldActivityAuthorType;
  readonly createdAt: number;
  readonly simTimeS: number;
  readonly pos: RingPos;
  readonly safePos: RingPos;
  readonly stripStatus: HabitatStripStatus;
  readonly optionBSafe: boolean;
  readonly summary: string;
}

export interface ActiveWorldSummary {
  readonly ringKey: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly lastActivityMs: number;
}

export interface WorldActivitySnapshot {
  readonly scope: 'ring' | 'global';
  readonly ringKey: string | null;
  readonly authorType: WorldActivityAuthorFilter;
  readonly habitat: WorldActivityHabitatSummary | null;
  readonly stats: {
    readonly totalEntries: number;
    readonly sharedEditsCount: number;
    readonly worldOpsCount: number;
    readonly humanEntries: number;
    readonly agentEntries: number;
    readonly uniqueAuthors: number;
    readonly uniqueHumans: number;
    readonly uniqueAgents: number;
    readonly activeRings: readonly ActiveWorldSummary[];
    readonly milestoneBreakdown: WorldActivityMilestoneBreakdown;
  };
  readonly collaborators: {
    readonly humans: readonly string[];
    readonly agents: readonly string[];
  };
  readonly entries: readonly WorldActivityEntry[];
}

export interface QueryWorldActivityOptions {
  readonly ringKey?: string;
  readonly limit?: number;
  readonly authorType?: WorldActivityAuthorFilter;
}

interface SharedEditRow {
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

interface WorldOpRow {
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

const DEFAULT_ACTIVITY_LIMIT = 20;
const MAX_ACTIVITY_LIMIT = 50;

function resolveSpec(ringKey: string): RingSpec {
  const runtime = resolveRingRuntime(ringKey);
  if (runtime) return runtime.spec;
  return ringSpecFromName(ringKey, undefined, SHARED_WORLD_RING_OPTIONS).spec;
}

function classifyAuthor(authorKind: string, authorId: string): WorldActivityAuthorType {
  return isAgentAuthorId(authorId, authorKind) ? 'agent' : 'human';
}

const M6_ORBITAL_RE = /orbital|launch|gate|relay|system-space|dock|plume|star-?port/i;
const M5_SURVIVAL_RE = /shelter|camp|craft|harvest|forage|dig|excavat|hearth|tool|consum/i;
const M3_WORLD_RE = /sculpt|terrain|transit|rail|cave|starwell|landmark|vista|geology|hydro/i;
const M4_MULTIPLAYER_RE =
  /build|cairn|beacon|annotat|presence|collab|share|chat|emote|place|remove/i;

/** Classifies a shared-world activity record into M3–M6 milestone buckets for observatory parity. */
export function classifyWorldActivityMilestone(
  source: WorldActivitySource,
  kind: string,
  action: string,
  entityId: string,
): WorldActivityMilestoneBucket {
  const haystack = `${kind} ${action} ${entityId}`;
  if (M6_ORBITAL_RE.test(haystack)) return 'm6Orbital';
  if (M5_SURVIVAL_RE.test(haystack)) return 'm5Survival';
  if (M3_WORLD_RE.test(haystack)) return 'm3World';
  if (M4_MULTIPLAYER_RE.test(haystack)) return 'm4Multiplayer';
  if (source === 'shared_edit' || source === 'world_op') return 'other';
  return 'other';
}

/** Builds a compact habitat summary (including Option B 3L+3W normalization) for a ring spec. */
export function summarizeActivityHabitat(spec: Readonly<RingSpec>): WorldActivityHabitatSummary {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = resolveHabitatBands(spec);
  const generator = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const isCylinder = ends === 'caps';
  const optionBPairCount = resolveOptionBPairCount(spec);
  const stripLabel = !isCylinder
    ? 'Open Ring (continuous)'
    : optionBPairCount > 0
      ? `Option B (${optionBPairCount}L+${optionBPairCount}W)`
      : 'Cylinder (continuous)';
  return {
    ends,
    bands,
    generator,
    isCylinder,
    optionBPairCount,
    stripLabel,
  };
}

function isMissingTableOrUnavailable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/no such table|not a function|cannot read/i.test(msg)) return true;
  const cause =
    err instanceof Error && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  if (cause !== undefined) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause ?? '');
    if (/no such table/i.test(causeMsg)) return true;
  }
  return false;
}

async function safeQueryAll<T>(
  db: D1Database | undefined,
  sql: string,
  binds: readonly (string | number)[],
): Promise<T[]> {
  if (!db || typeof db.prepare !== 'function') return [];
  try {
    const stmt = binds.length > 0 ? db.prepare(sql).bind(...binds) : db.prepare(sql);
    const res = await stmt.all<T>();
    return Array.isArray(res.results) ? res.results : [];
  } catch (err) {
    if (isMissingTableOrUnavailable(err)) return [];
    return [];
  }
}

function parsePayloadObject(raw: string): Record<string, unknown> {
  try {
    const p: unknown = JSON.parse(raw);
    if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
      return p as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed payload JSON.
  }
  return {};
}

function regionCenterPos(rs: number, ru: number, spec: RingSpec): RingPos {
  const tilesPerRegion = WORLD_REGION_EDGE_M / TILE_BASE_M; // 32 exact
  const tilesAround = Math.max(1, Math.round(spec.circumferenceM / TILE_BASE_M));
  const rawTs0 = Math.trunc(rs) * tilesPerRegion + Math.floor(tilesPerRegion / 2);
  const ts0 = floorMod(rawTs0, tilesAround);
  const halfW = spec.widthM * 0.5;
  const rawU = Math.trunc(ru) * WORLD_REGION_EDGE_M + WORLD_REGION_EDGE_M * 0.5;
  const u = Math.max(-halfW + 100, Math.min(halfW - 100, rawU));
  return { ts0, s: 0, u, h: 0 };
}

function extractPos(
  payload: Record<string, unknown>,
  rs: number,
  ru: number,
  spec: RingSpec,
): RingPos {
  const fromPos = parseOptionalRingPos(payload.pos);
  if (fromPos) return fromPos;
  const fromCenter = parseOptionalRingPos(payload.center);
  if (fromCenter) return fromCenter;
  return regionCenterPos(rs, ru, spec);
}

/**
 * Ensures Option B cylinder coordinates stay safely on a solid Land Strip (`stripStatus !== 'window'`).
 * When `pos` falls on a transparent glass window strip, snaps circumferentially onto the nearest
 * adjacent Land Strip interior margin (`15%` inside the land strip) while preserving `(u, h)`.
 */
export function resolveOptionBSafePos(
  spec: RingSpec,
  pos: Readonly<RingPos>,
): {
  readonly stripStatus: HabitatStripStatus;
  readonly optionBSafe: boolean;
  readonly safePos: RingPos;
} {
  const { stripStatus, stripIndex, windowPairCount } = classifyHabitatStrip(spec, pos);
  if (stripStatus !== 'window' || windowPairCount <= 0 || spec.circumferenceM <= 0) {
    return {
      stripStatus,
      optionBSafe: true,
      safePos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    };
  }
  const stripCount = windowPairCount * 2;
  const stripWidthM = spec.circumferenceM / stripCount;
  const absS = safeAbsS(pos, spec.circumferenceM);
  const posInStrip = absS - stripIndex * stripWidthM;
  const goPrev = posInStrip < stripWidthM * 0.5;
  const targetStrip = floorMod(goPrev ? stripIndex - 1 : stripIndex + 1, stripCount);
  const insetM = stripWidthM * (goPrev ? 0.85 : 0.15);
  const targetAbsS = floorMod(targetStrip * stripWidthM + insetM, spec.circumferenceM);
  const tilesAround = Math.max(1, Math.round(spec.circumferenceM / TILE_BASE_M));
  const ts0 = floorMod(Math.floor(targetAbsS / TILE_BASE_M), tilesAround);
  const s =
    Math.round((targetAbsS - Math.floor(targetAbsS / TILE_BASE_M) * TILE_BASE_M) * 100) / 100;
  return {
    stripStatus,
    optionBSafe: false,
    safePos: { ts0, s, u: pos.u, h: pos.h },
  };
}

function describeEntrySummary(
  source: WorldActivitySource,
  kind: string,
  action: string,
  payload: Record<string, unknown>,
): string {
  if (source === 'shared_edit') {
    const partKind = typeof payload.partKind === 'string' ? payload.partKind : '';
    const material = typeof payload.material === 'string' ? payload.material : '';
    if (kind === 'build' && partKind) {
      return material ? `${action} ${material} ${partKind}` : `${action} ${partKind}`;
    }
    const radiusM =
      typeof payload.radiusM === 'number' && Number.isFinite(payload.radiusM)
        ? ` (r=${payload.radiusM.toFixed(1)}m)`
        : '';
    return `${kind} ${action}${radiusM}`;
  }
  const cairnKind = typeof payload.cairnKind === 'string' ? payload.cairnKind : '';
  const phrase = typeof payload.phrase === 'string' ? payload.phrase : '';
  if (cairnKind) {
    return phrase ? `${cairnKind} cairn (${phrase})` : `${cairnKind} cairn`;
  }
  return phrase ? `${kind} ${action} (${phrase})` : `${kind} ${action}`;
}

export interface ActiveWorldRawSummary {
  readonly rawRingKey: string;
  readonly ringKey: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly lastActivityMs: number;
  readonly latestSummary: string | null;
}

export interface WorldActivityInternalResult {
  readonly snapshot: WorldActivitySnapshot;
  readonly activeRawRings: readonly ActiveWorldRawSummary[];
}

interface InternalMergedActivity {
  readonly entry: WorldActivityEntry;
  readonly rawRingKey: string;
  readonly milestoneBucket: WorldActivityMilestoneBucket;
}

/**
 * Internal query helper returning both the sanitized public `WorldActivitySnapshot`
 * (every identifier replaced with an opaque handle) and internal raw ring metadata so
 * server-side habitat inspection can resolve true `RingSpec` without exposing raw keys.
 */
export async function queryWorldActivityInternal(
  env: Env,
  opts: Readonly<QueryWorldActivityOptions> = {},
): Promise<WorldActivityInternalResult> {
  const ringKey = opts.ringKey?.trim() || null;
  const authorType: WorldActivityAuthorFilter = opts.authorType ?? 'all';
  const limit =
    typeof opts.limit === 'number' && Number.isFinite(opts.limit)
      ? Math.max(1, Math.min(MAX_ACTIVITY_LIMIT, Math.floor(opts.limit)))
      : DEFAULT_ACTIVITY_LIMIT;
  const db = env.WORLD_DB ?? env.OBS_DB;

  const editClauses = ['hidden = 0'];
  const editBinds: (string | number)[] = [];
  const opClauses = ['hidden = 0'];
  const opBinds: (string | number)[] = [];

  if (ringKey) {
    const resolved = resolveRingRuntime(ringKey);
    const canonicalKey = resolved?.canonicalRingKey ?? ringKey;
    if (canonicalKey !== ringKey) {
      editBinds.push(canonicalKey, ringKey);
      editClauses.push(`ring_key IN (?1, ?2)`);
      opBinds.push(canonicalKey, ringKey);
      opClauses.push(`ring_key IN (?1, ?2)`);
    } else {
      editBinds.push(canonicalKey);
      editClauses.push(`ring_key = ?${editBinds.length}`);
      opBinds.push(canonicalKey);
      opClauses.push(`ring_key = ?${opBinds.length}`);
    }
  }
  if (authorType !== 'all') {
    editBinds.push(authorType);
    editClauses.push(`author_kind = ?${editBinds.length}`);
    opBinds.push(authorType);
    opClauses.push(`author_kind = ?${opBinds.length}`);
  }
  editBinds.push(limit);
  opBinds.push(limit);

  const [editRows, opRows] = await Promise.all([
    safeQueryAll<SharedEditRow>(
      db,
      `SELECT seq, ring_key, rs, ru, kind, action, entity_id, author_id, author_kind,
              sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ${editClauses.join(' AND ')}
       ORDER BY created_at DESC, seq DESC
       LIMIT ?${editBinds.length}`,
      editBinds,
    ),
    safeQueryAll<WorldOpRow>(
      db,
      `SELECT seq, ring_key, rs, ru, kind, action, entity_id, author_id, author_kind,
              sim_time_s, created_at, payload_json
       FROM world_ops
       WHERE ${opClauses.join(' AND ')}
       ORDER BY created_at DESC, seq DESC
       LIMIT ?${opBinds.length}`,
      opBinds,
    ),
  ]);

  const specCache = new Map<string, RingSpec>();
  const getSpec = (rk: string): RingSpec => {
    let spec = specCache.get(rk);
    if (!spec) {
      spec = resolveSpec(rk);
      specCache.set(rk, spec);
    }
    return spec;
  };

  const merged: InternalMergedActivity[] = [];

  for (const row of editRows) {
    const rk = String(row.ring_key);
    const spec = getSpec(rk);
    const payload = parsePayloadObject(row.payload_json);
    const pos = extractPos(payload, row.rs, row.ru, spec);
    const { stripStatus, optionBSafe, safePos } = resolveOptionBSafePos(spec, pos);
    const rawEntityId = String(row.entity_id);
    const rawAuthorId = String(row.author_id);
    const kind = String(row.kind);
    const action = String(row.action);
    const resolvedType = classifyAuthor(String(row.author_kind), rawAuthorId);
    merged.push({
      rawRingKey: rk,
      milestoneBucket: classifyWorldActivityMilestone('shared_edit', kind, action, rawEntityId),
      entry: {
        source: 'shared_edit',
        seq: Number(row.seq) || 0,
        ringKey: aliasRingKey(rk),
        region: { rs: Number(row.rs) || 0, ru: Number(row.ru) || 0 },
        kind,
        action,
        entityId: aliasEntityId(rawEntityId),
        authorId: aliasAuthorId(rawAuthorId, resolvedType),
        authorType: resolvedType,
        createdAt: Number(row.created_at) || 0,
        simTimeS: Number(row.sim_time_s) || 0,
        pos,
        safePos,
        stripStatus,
        optionBSafe,
        summary: describeEntrySummary('shared_edit', kind, action, payload),
      },
    });
  }

  for (const row of opRows) {
    const rk = String(row.ring_key);
    const spec = getSpec(rk);
    const payload = parsePayloadObject(row.payload_json);
    const pos = extractPos(payload, row.rs, row.ru, spec);
    const { stripStatus, optionBSafe, safePos } = resolveOptionBSafePos(spec, pos);
    const rawEntityId = String(row.entity_id);
    const rawAuthorId = String(row.author_id);
    const kind = String(row.kind);
    const action = String(row.action);
    const resolvedType = classifyAuthor(String(row.author_kind), rawAuthorId);
    merged.push({
      rawRingKey: rk,
      milestoneBucket: classifyWorldActivityMilestone('world_op', kind, action, rawEntityId),
      entry: {
        source: 'world_op',
        seq: Number(row.seq) || 0,
        ringKey: aliasRingKey(rk),
        region: { rs: Number(row.rs) || 0, ru: Number(row.ru) || 0 },
        kind,
        action,
        entityId: aliasEntityId(rawEntityId),
        authorId: aliasAuthorId(rawAuthorId, resolvedType),
        authorType: resolvedType,
        createdAt: Number(row.created_at) || 0,
        simTimeS: Number(row.sim_time_s) || 0,
        pos,
        safePos,
        stripStatus,
        optionBSafe,
        summary: describeEntrySummary('world_op', kind, action, payload),
      },
    });
  }

  merged.sort((a, b) => {
    if (b.entry.createdAt !== a.entry.createdAt) return b.entry.createdAt - a.entry.createdAt;
    if (b.entry.seq !== a.entry.seq) return b.entry.seq - a.entry.seq;
    return a.entry.source.localeCompare(b.entry.source);
  });
  const selected = merged.slice(0, limit);
  const entries = selected.map((item) => item.entry);

  let sharedEditsCount = 0;
  let worldOpsCount = 0;
  let humanEntries = 0;
  let agentEntries = 0;
  const humanSet = new Set<string>();
  const agentSet = new Set<string>();
  const ringMap = new Map<
    string,
    { totalOps: number; humanOps: number; agentOps: number; lastActivityMs: number }
  >();
  const rawRingMap = new Map<
    string,
    {
      ringKey: string;
      totalOps: number;
      humanOps: number;
      agentOps: number;
      lastActivityMs: number;
      latestSummary: string | null;
    }
  >();

  const milestoneBreakdown = {
    m3World: 0,
    m4Multiplayer: 0,
    m5Survival: 0,
    m6Orbital: 0,
    other: 0,
  };

  for (const item of selected) {
    const e = item.entry;
    if (e.source === 'shared_edit') sharedEditsCount += 1;
    else worldOpsCount += 1;
    milestoneBreakdown[item.milestoneBucket] += 1;
    if (e.authorType === 'agent') {
      agentEntries += 1;
      agentSet.add(e.authorId);
    } else {
      humanEntries += 1;
      humanSet.add(e.authorId);
    }
    const existing = ringMap.get(e.ringKey);
    if (!existing) {
      ringMap.set(e.ringKey, {
        totalOps: 1,
        humanOps: e.authorType === 'human' ? 1 : 0,
        agentOps: e.authorType === 'agent' ? 1 : 0,
        lastActivityMs: e.createdAt,
      });
    } else {
      existing.totalOps += 1;
      if (e.authorType === 'human') existing.humanOps += 1;
      else existing.agentOps += 1;
      if (e.createdAt > existing.lastActivityMs) existing.lastActivityMs = e.createdAt;
    }
    const rawExisting = rawRingMap.get(item.rawRingKey);
    if (!rawExisting) {
      rawRingMap.set(item.rawRingKey, {
        ringKey: e.ringKey,
        totalOps: 1,
        humanOps: e.authorType === 'human' ? 1 : 0,
        agentOps: e.authorType === 'agent' ? 1 : 0,
        lastActivityMs: e.createdAt,
        latestSummary: e.summary,
      });
    } else {
      rawExisting.totalOps += 1;
      if (e.authorType === 'human') rawExisting.humanOps += 1;
      else rawExisting.agentOps += 1;
      if (e.createdAt > rawExisting.lastActivityMs) {
        rawExisting.lastActivityMs = e.createdAt;
        rawExisting.latestSummary = e.summary;
      }
    }
  }

  const activeRings: ActiveWorldSummary[] = [...ringMap.entries()]
    .map(([rk, info]) => ({ ringKey: rk, ...info }))
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs || b.totalOps - a.totalOps);

  const activeRawRings: ActiveWorldRawSummary[] = [...rawRingMap.entries()]
    .map(([rawRingKey, info]) => ({ rawRingKey, ...info }))
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs || b.totalOps - a.totalOps);

  const humans = [...humanSet];
  const agents = [...agentSet];
  const habitat = ringKey ? summarizeActivityHabitat(getSpec(ringKey)) : null;

  return {
    snapshot: {
      scope: ringKey ? 'ring' : 'global',
      ringKey: ringKey ? aliasRingKey(ringKey) : null,
      authorType,
      habitat,
      stats: {
        totalEntries: entries.length,
        sharedEditsCount,
        worldOpsCount,
        humanEntries,
        agentEntries,
        uniqueAuthors: humans.length + agents.length,
        uniqueHumans: humans.length,
        uniqueAgents: agents.length,
        activeRings,
        milestoneBreakdown,
      },
      collaborators: {
        humans,
        agents,
      },
      entries,
    },
    activeRawRings,
  };
}

/**
 * Queries recent multi-agent + human activity across `shared_edit_ops` and `world_ops`,
 * computing collaborator breakdowns and Option B safe coordinates with aliased identifiers.
 */
export async function queryWorldActivity(
  env: Env,
  opts: Readonly<QueryWorldActivityOptions> = {},
): Promise<WorldActivitySnapshot> {
  const { snapshot } = await queryWorldActivityInternal(env, opts);
  return snapshot;
}
