// Shared-Worlds Activity Directory (`GET /_/w/directory?limit=<n>`) and Admin Multiplayer
// Health Summary (`GET /admin/api/world/summary`, behind Cloudflare Access `/admin`).
// Public directory exposes strictly aggregate counts and booleans (ZERO author IDs, IPs, or PII).
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type RingEnds,
  type RingOverrides,
  type WorldGeneratorId,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl } from '../lib/body.ts';
import { parseRingKey } from './world-validate.ts';

export const SHARED_DIRECTORY_ENDPOINT = '/_/w/directory';

const DEFAULT_DIRECTORY_LIMIT = 20;
const MAX_DIRECTORY_LIMIT = 50;
const DAY_MS = 86_400_000;
const TOP_LIST_LIMIT = 10;

export type SharedDirectoryMilestoneBucket =
  | 'm3World'
  | 'm4Multiplayer'
  | 'm5Survival'
  | 'm6Orbital'
  | 'other';

export interface SharedDirectoryMilestoneBreakdown {
  readonly m3World: number;
  readonly m4Multiplayer: number;
  readonly m5Survival: number;
  readonly m6Orbital: number;
  readonly other: number;
}

export interface SharedDirectoryHabitatMeta {
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly isCylinder: boolean;
  readonly optionBPairCount: number;
  readonly stripLabel: string;
}

export interface SharedDirectoryWorldEntry {
  readonly ringKey: string;
  readonly worldOpCount: number;
  readonly editOpCount: number;
  readonly regionCount: number;
  readonly lastActivityMs: number;
  readonly hasAgentActivity: boolean;
  readonly habitat: SharedDirectoryHabitatMeta;
}

export interface SharedDirectoryResponse {
  readonly worlds: readonly SharedDirectoryWorldEntry[];
  readonly totalActiveRings: number;
  readonly limit: number;
  readonly registeredGeneratorsCount: number;
  readonly milestoneBreakdown: SharedDirectoryMilestoneBreakdown;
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
  readonly registeredGeneratorsCount: number;
  readonly milestoneBreakdown: SharedDirectoryMilestoneBreakdown;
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

interface MilestoneKindRow {
  kind: string;
  action: string;
  op_count: number;
}

const M6_ORBITAL_RE = /orbital|launch|gate|relay|system[-_ ]?space|dock|plume|star-?port/i;
const M5_SURVIVAL_RE = /shelter|camp|craft|harvest|forage|dig|excavat|hearth|tool|consum/i;
const M3_WORLD_RE = /sculpt|terrain|transit|rail|cave|starwell|landmark|vista|geology|hydro/i;
const M4_MULTIPLAYER_RE =
  /build|cairn|beacon|annotat|echo[-_ ]?stone|presence|collab|share|chat|emote|place|remove/i;

function emptyMilestoneBreakdown(): SharedDirectoryMilestoneBreakdown {
  return {
    m3World: 0,
    m4Multiplayer: 0,
    m5Survival: 0,
    m6Orbital: 0,
    other: 0,
  };
}

const SAFE_SECTOR_SEG_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const SAFE_SIGNED_COORD_SEG_RE =
  /^(?:-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?|[a-z0-9][a-z0-9._,-]{0,47})$/i;

export interface ParsedSharedWorldLocation {
  readonly ringKey: string;
  readonly sector: string | null;
  readonly coords: string | null;
  readonly canonicalPath: string;
  readonly habitat: SharedDirectoryHabitatMeta;
}

/**
 * Parses and validates a canonical `/w/<ring>[/<sector>[/<x>,<y>]]` shared-world location path,
 * preserving signed negative decimal coordinates (e.g. `/w/delvor-furraszen/ba-bil/-2.5,1`) while
 * rejecting traversal (`..`), double-dash sequences (`--`), control characters, and malformed keys.
 */
export function parseSharedWorldLocationPath(rawPath: string): ParsedSharedWorldLocation | null {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().split(/[?#]/, 1)[0] ?? '';
  if (!trimmed.startsWith('/w/')) return null;
  const rawSegs = trimmed
    .slice(3)
    .split('/')
    .filter((s) => s.length > 0);
  if (rawSegs.length < 1 || rawSegs.length > 3) return null;

  const ringKey = parseRingKey(rawSegs[0]);
  if (!ringKey) return null;

  let sector: string | null = null;
  if (rawSegs[1] !== undefined) {
    let decodedSector: string;
    try {
      decodedSector = decodeURIComponent(rawSegs[1]).trim().toLowerCase();
    } catch {
      return null;
    }
    if (
      decodedSector.length === 0 ||
      decodedSector.length > 48 ||
      decodedSector.includes('..') ||
      decodedSector.includes('--') ||
      !SAFE_SECTOR_SEG_RE.test(decodedSector)
    ) {
      return null;
    }
    sector = decodedSector;
  }

  let coords: string | null = null;
  if (rawSegs[2] !== undefined) {
    let decodedCoords: string;
    try {
      decodedCoords = decodeURIComponent(rawSegs[2]).trim();
    } catch {
      return null;
    }
    if (
      decodedCoords.length === 0 ||
      decodedCoords.length > 48 ||
      decodedCoords.includes('..') ||
      decodedCoords.includes('--') ||
      !SAFE_SIGNED_COORD_SEG_RE.test(decodedCoords)
    ) {
      return null;
    }
    coords = decodedCoords;
  }

  const parts = ['/w', ringKey];
  if (sector !== null) parts.push(sector);
  if (coords !== null) parts.push(coords);
  return {
    ringKey,
    sector,
    coords,
    canonicalPath: parts.join('/'),
    habitat: resolveSharedWorldHabitat(ringKey),
  };
}

/**
 * Resolves effective O'Neill Option B band count:
 * - Open rings (`ends !== 'caps'`) -> `1`.
 * - Enclosed cylinders with explicit finite `bands >= 1` honor that value (incl. explicit `bands: 1` Option A).
 * - Enclosed cylinders with omitted `bands` and `generator === 'oneill-banded-v1'` default to `6` (`3L+3W`).
 */
export function resolveSharedDirectoryBands(
  ends: RingEnds,
  bands: number | undefined,
  generator: string,
): number {
  if (ends !== 'caps') return DEFAULT_RING_BANDS;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 1) {
    return Math.floor(bands);
  }
  const normalizedGen = typeof generator === 'string' ? generator.trim().toLowerCase() : '';
  if (normalizedGen === 'oneill-banded-v1') return 6;
  return DEFAULT_RING_BANDS;
}

/**
 * Normalizes even (`6`), odd (`3`), and defaulted `oneill-banded-v1` (omitted `bands`) Option B
 * cylinder configurations to exact Land/Window pair count (`0` for Option A or open rings).
 */
export function resolveSharedDirectoryOptionBPairCount(
  ends: RingEnds,
  bands: number | undefined,
  generator: string,
): number {
  if (ends !== 'caps') return 0;
  const effectiveBands = resolveSharedDirectoryBands(ends, bands, generator);
  if (effectiveBands <= 1) return 0;
  return effectiveBands % 2 === 0 ? effectiveBands / 2 : effectiveBands;
}

/** Classifies a shared-world operation into M3–M6 milestone buckets (strictly aggregate, zero PII). */
export function classifySharedDirectoryMilestone(
  kind: string,
  action: string,
  entityId = '',
): SharedDirectoryMilestoneBucket {
  const haystack = `${kind} ${action} ${entityId}`;
  if (M6_ORBITAL_RE.test(haystack)) return 'm6Orbital';
  if (M5_SURVIVAL_RE.test(haystack)) return 'm5Survival';
  if (M3_WORLD_RE.test(haystack)) return 'm3World';
  if (M4_MULTIPLAYER_RE.test(haystack)) return 'm4Multiplayer';
  return 'other';
}

/**
 * Resolves authoritative habitat & live registered generator metadata for a canonical `/w/<ringKey>`,
 * supporting all 26+ `@arcward/worldgen` generators and defaulted O'Neill Option B `3L+3W` normalization.
 */
export function resolveSharedWorldHabitat(ringKey: string): SharedDirectoryHabitatMeta {
  const key = ringKey.trim().toLowerCase();
  let overrides: RingOverrides | undefined;
  if (key === 'island-three-banded' || key.includes('oneill-banded')) {
    overrides = {
      ...cylinderPresets.islandThree,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
  } else if (key === 'island-three' || key.includes('oneill-habitat')) {
    overrides = {
      ...cylinderPresets.islandThree,
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
    };
  } else if (key === 'rama' || key.startsWith('rama-')) {
    overrides = cylinderPresets.rama;
  } else {
    // Match longest generator slug first so more specific generators always beat shorter prefixes.
    const candidates = listWorldGenerators()
      .filter((g) => g.id !== DEFAULT_WORLD_GENERATOR)
      .map((g) => ({ gen: g, slug: g.id.replace(/-v\d+$/, '') }))
      .sort((a, b) => b.slug.length - a.slug.length || a.gen.id.localeCompare(b.gen.id));
    const matchedGen = candidates.find(
      ({ gen, slug }) =>
        key === gen.id ||
        key === slug ||
        key.startsWith(`${slug}-`) ||
        key.endsWith(`-${slug}`) ||
        key.includes(`-${slug}-`),
    )?.gen;
    if (matchedGen) {
      const capsOnly =
        matchedGen.supportsEnds.length === 1 && matchedGen.supportsEnds[0] === 'caps';
      overrides = capsOnly
        ? {
            ...cylinderPresets.islandThree,
            ends: 'caps',
            bands: matchedGen.id === 'oneill-banded-v1' ? 6 : 1,
            generator: matchedGen.id as WorldGeneratorId,
          }
        : {
            generator: matchedGen.id as WorldGeneratorId,
          };
    }
  }

  const { spec } = ringSpecFromName(ringKey, overrides);
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const generator = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const bands = resolveSharedDirectoryBands(ends, spec.bands, generator);
  const isCylinder = ends === 'caps';
  const optionBPairCount = resolveSharedDirectoryOptionBPairCount(ends, bands, generator);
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

async function queryMilestoneBreakdown(db: D1Database): Promise<SharedDirectoryMilestoneBreakdown> {
  const [worldKindRows, editKindRows] = await Promise.all([
    safeAll<MilestoneKindRow>(
      db,
      `SELECT kind, action, COUNT(*) AS op_count
       FROM world_ops
       WHERE hidden = 0
       GROUP BY kind, action`,
    ),
    safeAll<MilestoneKindRow>(
      db,
      `SELECT kind, action, COUNT(*) AS op_count
       FROM shared_edit_ops
       WHERE hidden = 0
       GROUP BY kind, action`,
    ),
  ]);
  const counts = {
    m3World: 0,
    m4Multiplayer: 0,
    m5Survival: 0,
    m6Orbital: 0,
    other: 0,
  };
  for (const row of [...worldKindRows, ...editKindRows]) {
    const n = Number(row.op_count) || 0;
    if (n <= 0) continue;
    counts[classifySharedDirectoryMilestone(String(row.kind), String(row.action))] += n;
  }
  return counts;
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
      habitat: SharedDirectoryHabitatMeta;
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
      habitat: resolveSharedWorldHabitat(ringKey),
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
        habitat: resolveSharedWorldHabitat(ringKey),
      });
    }
  }

  // Ring names a moderator removed (player reports, docs/ops/moderation.md) stay out of public lists.
  const hiddenRows = await safeAll<{ ring_key: string }>(
    db,
    'SELECT ring_key FROM moderation_hidden_names WHERE name = ring_key',
  );
  const hiddenNames = new Set(hiddenRows.map((r) => String(r.ring_key)));
  const entries = [...merged.values()].filter((e) => !hiddenNames.has(e.ringKey));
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
    const res = methodNotAllowed('GET, HEAD');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    return res;
  }
  const url = parseRequestUrl(request);
  if (!url) {
    const bad = json({ error: 'invalid url' }, 400);
    bad.headers.set('Cache-Control', 'no-store');
    bad.headers.set('X-Content-Type-Options', 'nosniff');
    return bad;
  }
  const limit = parsePositiveLimit(url.searchParams.get('limit'));
  if (limit === null) {
    const bad = json({ error: 'invalid limit parameter (must be integer >= 1)' }, 400);
    bad.headers.set('Cache-Control', 'no-store');
    bad.headers.set('X-Content-Type-Options', 'nosniff');
    return bad;
  }

  const registeredGeneratorsCount = listWorldGenerators().length;
  const db = worldDb(env);
  if (!db) {
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const empty: SharedDirectoryResponse = {
      worlds: [],
      totalActiveRings: 0,
      limit,
      registeredGeneratorsCount,
      milestoneBreakdown: emptyMilestoneBreakdown(),
    };
    const res = json(empty, 200);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    return res;
  }

  let allEntries: SharedDirectoryWorldEntry[];
  let milestoneBreakdown: SharedDirectoryMilestoneBreakdown;
  try {
    [allEntries, milestoneBreakdown] = await Promise.all([
      queryDirectoryEntries(db),
      queryMilestoneBreakdown(db),
    ]);
  } catch {
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const errRes = json({ error: 'service_unavailable' }, 503);
    errRes.headers.set('Cache-Control', 'no-store');
    errRes.headers.set('X-Content-Type-Options', 'nosniff');
    return errRes;
  }

  const body: SharedDirectoryResponse = {
    worlds: allEntries.slice(0, limit),
    totalActiveRings: allEntries.length,
    limit,
    registeredGeneratorsCount,
    milestoneBreakdown,
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=15',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const res = json(body, 200);
  res.headers.set('Cache-Control', 'public, max-age=15');
  res.headers.set('X-Content-Type-Options', 'nosniff');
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
    const res = methodNotAllowed('GET, HEAD');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    return res;
  }

  const registeredGeneratorsCount = listWorldGenerators().length;
  const db = worldDb(env);
  if (!db) {
    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const empty: AdminWorldSummaryResponse = {
      totalWorldOps: 0,
      totalSharedEdits: 0,
      totalSnapshots: 0,
      hiddenOpsCount: 0,
      activeRings24h: 0,
      registeredGeneratorsCount,
      milestoneBreakdown: emptyMilestoneBreakdown(),
      actorCounts: { humanOps: 0, agentOps: 0, distinctHumans: 0, distinctAgents: 0 },
      topAgents: [],
      topRings: [],
    };
    const res = json(empty, 200);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Content-Type-Options', 'nosniff');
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
    milestoneBreakdown,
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
    queryMilestoneBreakdown(db),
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
    registeredGeneratorsCount,
    milestoneBreakdown,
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
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const res = json(summary, 200);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  return res;
}
