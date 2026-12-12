// Admin Live AI-Agent & Multiplayer Activity Observatory (`GET /admin/api/activity`, behind
// Cloudflare Access `/admin`). Queries D1 `shared_edit_ops` + `world_ops` (`hidden = 0`) with
// clean missing-table and absent-D1 fallback, returning Human vs AI Agent counts, World Generator
// & Habitat breakdowns, Agent/MCP Explorer summaries, active worlds, and recent activity feed
// with validated 1-click `/w/<ringKey>?flags=shared-edits` deep links.
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type RingEnds,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl } from '../lib/body.ts';

export const ADMIN_ACTIVITY_ENDPOINT = '/admin/api/activity';

export type AdminActivityAuthorFilter = 'all' | 'agent' | 'human';
export type AdminActivityAuthorType = 'agent' | 'human';
export type AdminActivitySource = 'shared_edit' | 'world_op';
export type AdminActivityHabitatType = 'open' | 'oneill-option-a' | 'oneill-option-b';
export type AdminActivityMilestoneId =
  | 'm3-living-world'
  | 'm4-shared-transit'
  | 'm5-survival-building'
  | 'm6-orbital-mcp';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_ACTIVE_WORLDS = 25;
const MAX_TOP_AGENTS = 10;
const MAX_ACTIVITY_HINT_ROWS = 500;
const VALID_RING_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VALID_GENERATOR_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VALID_ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i;

export const ADMIN_ACTIVITY_MILESTONE_LABELS: Readonly<Record<AdminActivityMilestoneId, string>> = {
  'm3-living-world': 'M3 Living World',
  'm4-shared-transit': 'M4 Shared Worlds & Transit',
  'm5-survival-building': 'M5 Survival, Building & Digging',
  'm6-orbital-mcp': 'M6 System Space, Orbital & MCP',
};

const MILESTONE_ORDER: readonly AdminActivityMilestoneId[] = [
  'm3-living-world',
  'm4-shared-transit',
  'm5-survival-building',
  'm6-orbital-mcp',
];

const M6_ACTIVITY_RE =
  /\b(orbital|system[-_ ]?space|launch|gantry|jump[-_ ]?gate|builders[-_ ]?gate|mcp|webmcp|starship|docking|rim[-_ ]?port|axial|mirror)\b/i;
const M5_ACTIVITY_RE =
  /\b(build|dig|digging|excavat\w*|carve|voxel|survival|shelter|hearth|forag\w*|craft|workbench|enclosure|beacon[-_ ]?mount)\b/i;
const M3_ACTIVITY_RE =
  /\b(fauna|ecology|cave|caves|flora|migration|flock|wildlife|canopy|reef|cenote|sea[-_ ]?stack|waterfall|biome|glory)\b/i;

/** Validates a canonical shared-world ring key, rejecting path traversal (`..`) and colons (`:`). */
export function isValidAdminRingKey(raw: string): boolean {
  const k = typeof raw === 'string' ? raw.trim() : '';
  return VALID_RING_KEY_RE.test(k) && !k.includes('..');
}

export interface AdminActivityWorldMetadata {
  readonly generator: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly habitatType: AdminActivityHabitatType;
  readonly habitatLabel: string;
}

export interface AdminActivityWorldRow {
  readonly ringKey: string;
  readonly generator: string;
  readonly habitatType: AdminActivityHabitatType;
  readonly habitatLabel: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
  readonly visitUrl: string | null;
  readonly agentCliJoinCommand: string | null;
}

export interface AdminActivityMilestoneStat {
  readonly milestone: AdminActivityMilestoneId;
  readonly label: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharePct: number;
  readonly worldsCount: number;
  readonly lastActivityMs: number;
}

export interface AdminActivityGeneratorStat {
  readonly generator: string;
  readonly worldsCount: number;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface AdminActivityHabitatStat {
  readonly habitatType: AdminActivityHabitatType;
  readonly habitatLabel: string;
  readonly worldsCount: number;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface AdminActivityAgentProviderStat {
  readonly provider: string;
  readonly distinctAgents: number;
  readonly totalOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface AdminActivityAgentStat {
  readonly authorId: string;
  readonly provider: string;
  readonly totalOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly worldsCount: number;
  readonly lastActivityMs: number;
}

export interface AdminActivityAgentSummary {
  readonly totalAgentOps: number;
  readonly distinctAgents: number;
  readonly agentSharePct: number;
  readonly agentActiveWorlds: number;
  readonly providers: readonly AdminActivityAgentProviderStat[];
  readonly topAgents: readonly AdminActivityAgentStat[];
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
  readonly generatorBreakdown: readonly AdminActivityGeneratorStat[];
  readonly habitatBreakdown: readonly AdminActivityHabitatStat[];
  readonly milestoneBreakdown: readonly AdminActivityMilestoneStat[];
  readonly agentSummary: AdminActivityAgentSummary;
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

interface RawAgentAggRow {
  readonly author_id: string;
  readonly ring_key: string;
  readonly total_ops: number;
  readonly last_activity_ms: number;
}

interface PayloadWorldHints {
  readonly generator?: string;
  readonly ends?: RingEnds;
  readonly bands?: number;
}

/**
 * Builds a validated 1-click Visit World deep link (`/w/<ringKey>?flags=shared-edits`)
 * for `/admin#activity`. Returns `null` if `ringKey` fails the canonical ring-key pattern.
 */
export function buildActivityVisitUrl(ringKey: string): string | null {
  const k = typeof ringKey === 'string' ? ringKey.trim() : '';
  if (!isValidAdminRingKey(k)) return null;
  return `/w/${encodeURIComponent(k)}?flags=shared-edits`;
}

/**
 * Builds a strict-ring-key-validated (`no .. or :`, zero shell injection) `tools/mcp-explorer`
 * CLI join command for a shared `/w/` world row.
 */
export function buildActivityAgentCliJoinCommand(
  world: {
    readonly ringKey: string;
    readonly generator?: string | null;
    readonly habitatType?: AdminActivityHabitatType | null;
  },
  rawOrigin?: string | null,
): string | null {
  const k = typeof world.ringKey === 'string' ? world.ringKey.trim() : '';
  if (!isValidAdminRingKey(k)) return null;

  let origin = 'https://arcward.app';
  if (typeof rawOrigin === 'string') {
    const trimmed = rawOrigin.trim().replace(/\/+$/, '');
    if (VALID_ORIGIN_RE.test(trimmed)) origin = trimmed;
  }

  const rawGen = typeof world.generator === 'string' ? world.generator.trim().toLowerCase() : '';
  const safeGen =
    rawGen && rawGen !== DEFAULT_WORLD_GENERATOR && VALID_GENERATOR_ID_RE.test(rawGen)
      ? rawGen
      : null;

  const parts = [
    'node tools/mcp-explorer/src/cli.ts explore',
    `--url ${origin}/mcp`,
    `--ring ${k}`,
    '--agent explorer',
    '--steps 6',
    '--leave-beacon',
  ];
  if (safeGen) parts.push(`--generator ${safeGen}`);
  if (world.habitatType === 'oneill-option-b') {
    parts.push('--ends caps', '--bands 6', '--avoid-windows');
  } else if (world.habitatType === 'oneill-option-a') {
    parts.push('--ends caps', '--bands 1');
  }
  return parts.join(' ');
}

/** Classifies a shared-world activity entry into M3, M4, M5, or M6 feature buckets. */
export function classifyAdminActivityMilestone(
  entry: Pick<AdminActivityEntry, 'kind' | 'action' | 'summary'>,
): AdminActivityMilestoneId {
  const haystack = `${entry.kind} ${entry.action} ${entry.summary}`.toLowerCase();
  if (M6_ACTIVITY_RE.test(haystack)) return 'm6-orbital-mcp';
  if (M5_ACTIVITY_RE.test(haystack)) return 'm5-survival-building';
  if (M3_ACTIVITY_RE.test(haystack)) return 'm3-living-world';
  return 'm4-shared-transit';
}

/** Aggregates activity entries into an M3/M4/M5/M6 feature breakdown for `/admin#activity`. */
export function buildAdminMilestoneBreakdown(
  entries: readonly AdminActivityEntry[],
): readonly AdminActivityMilestoneStat[] {
  if (entries.length === 0) return [];
  const buckets = new Map<
    AdminActivityMilestoneId,
    {
      totalOps: number;
      humanOps: number;
      agentOps: number;
      worlds: Set<string>;
      lastActivityMs: number;
    }
  >();

  for (const e of entries) {
    const id = classifyAdminActivityMilestone(e);
    let cur = buckets.get(id);
    if (!cur) {
      cur = { totalOps: 0, humanOps: 0, agentOps: 0, worlds: new Set(), lastActivityMs: 0 };
      buckets.set(id, cur);
    }
    cur.totalOps += 1;
    if (e.authorType === 'agent') cur.agentOps += 1;
    else cur.humanOps += 1;
    cur.worlds.add(e.ringKey);
    if (e.createdAt > cur.lastActivityMs) cur.lastActivityMs = e.createdAt;
  }

  const total = entries.length;
  const out: AdminActivityMilestoneStat[] = [];
  for (const id of MILESTONE_ORDER) {
    const cur = buckets.get(id);
    if (!cur) continue;
    out.push({
      milestone: id,
      label: ADMIN_ACTIVITY_MILESTONE_LABELS[id],
      totalOps: cur.totalOps,
      humanOps: cur.humanOps,
      agentOps: cur.agentOps,
      sharePct: Math.round((cur.totalOps / total) * 1000) / 10,
      worldsCount: cur.worlds.size,
      lastActivityMs: cur.lastActivityMs,
    });
  }
  return out;
}

/** Classifies a habitat (`open` vs `oneill-option-a` vs `oneill-option-b`) from ends/bands/generator. */
export function classifyActivityHabitat(
  ends: RingEnds,
  bands: number,
  generator: string,
): { readonly habitatType: AdminActivityHabitatType; readonly habitatLabel: string } {
  const isCylinder =
    ends === 'caps' || generator === 'oneill-banded-v1' || generator === 'oneill-habitat-v1';
  if (!isCylinder) {
    return { habitatType: 'open', habitatLabel: 'Open Ring' };
  }
  const safeBands = Number.isFinite(bands) ? Math.floor(bands) : DEFAULT_RING_BANDS;
  if (safeBands >= 2 || generator === 'oneill-banded-v1') {
    return { habitatType: 'oneill-option-b', habitatLabel: "O'Neill Option B" };
  }
  return { habitatType: 'oneill-option-a', habitatLabel: "O'Neill Option A" };
}

/** Extracts provider namespace from an agent author ID (e.g. `agent:claude:scout-1` -> `claude`). */
export function extractAgentProvider(authorId: string): string {
  const trimmed = typeof authorId === 'string' ? authorId.trim() : '';
  if (!trimmed) return 'unknown';
  const parts = trimmed.split(':').filter(Boolean);
  if (parts[0]?.toLowerCase() === 'agent') {
    const candidate = parts[1]?.toLowerCase() ?? '';
    return candidate && /^[a-z0-9._-]{1,32}$/.test(candidate) ? candidate : 'unknown';
  }
  const first = parts[0]?.toLowerCase() ?? '';
  return first && /^[a-z0-9._-]{1,32}$/.test(first) ? first : 'unknown';
}

function parsePayloadHints(payloadJson: string): PayloadWorldHints | null {
  if (!payloadJson || payloadJson === '{}') return null;
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const rawGen = typeof rec.generator === 'string' ? rec.generator.trim() : '';
    const generator = rawGen && VALID_GENERATOR_ID_RE.test(rawGen) ? rawGen : undefined;
    const rawEnds = typeof rec.ends === 'string' ? rec.ends.trim().toLowerCase() : '';
    const ends: RingEnds | undefined =
      rawEnds === 'caps' ? 'caps' : rawEnds === 'rim' || rawEnds === 'open' ? 'rim' : undefined;
    const rawBands =
      typeof rec.bands === 'number' && Number.isFinite(rec.bands)
        ? Math.max(1, Math.min(12, Math.floor(rec.bands)))
        : undefined;
    if (!generator && !ends && rawBands === undefined) return null;
    return { generator, ends, bands: rawBands };
  } catch {
    return null;
  }
}

let cachedGeneratorSlugs: readonly { readonly id: string; readonly prefix: string }[] | null = null;

function getGeneratorSlugs(): readonly { readonly id: string; readonly prefix: string }[] {
  if (!cachedGeneratorSlugs) {
    cachedGeneratorSlugs = listWorldGenerators()
      .map((g) => ({
        id: g.id,
        prefix: g.id.replace(/-v\d+$/i, '').toLowerCase(),
      }))
      .sort((a, b) => b.prefix.length - a.prefix.length);
  }
  return cachedGeneratorSlugs;
}

/**
 * Resolves World Generator & Habitat metadata for a `ringKey`, layering explicit op-payload hints
 * over canonical O'Neill presets, registered `@arcward/worldgen` slug matches, and deterministic
 * `@arcward/ringspec` defaults when metadata is absent.
 */
export function resolveActivityWorldMetadata(
  ringKey: string,
  hints?: PayloadWorldHints | null,
): AdminActivityWorldMetadata {
  const lower = ringKey.trim().toLowerCase();

  let baseEnds: RingEnds = DEFAULT_RING_ENDS;
  let baseBands: number = DEFAULT_RING_BANDS;
  let baseGenerator: string = DEFAULT_WORLD_GENERATOR;

  if (lower === 'island-three-banded' || lower.includes('island-three-banded')) {
    baseEnds = cylinderPresets.islandThreeBanded.ends ?? 'caps';
    baseBands = cylinderPresets.islandThreeBanded.bands ?? 6;
    baseGenerator = cylinderPresets.islandThreeBanded.generator ?? 'oneill-banded-v1';
  } else if (lower === 'island-three' || lower.startsWith('island-three-')) {
    baseEnds = cylinderPresets.islandThree.ends ?? 'caps';
    baseBands = cylinderPresets.islandThree.bands ?? 1;
    baseGenerator = cylinderPresets.islandThree.generator ?? 'oneill-habitat-v1';
  } else if (lower === 'deep-cylinder' || lower.startsWith('deep-cylinder-')) {
    baseEnds = 'caps';
    baseBands = 1;
    baseGenerator = 'oneill-habitat-v1';
  } else {
    const matchedGen = getGeneratorSlugs().find(
      (g) => lower === g.id.toLowerCase() || lower === g.prefix || lower.startsWith(`${g.prefix}-`),
    );
    if (matchedGen) {
      baseGenerator = matchedGen.id;
      if (matchedGen.id === 'oneill-banded-v1') {
        baseEnds = 'caps';
        baseBands = 6;
      } else if (matchedGen.id === 'oneill-habitat-v1') {
        baseEnds = 'caps';
        baseBands = 1;
      }
    } else if (lower.includes('oneill') && lower.includes('band')) {
      baseEnds = 'caps';
      baseBands = 6;
      baseGenerator = 'oneill-banded-v1';
    } else if (lower.includes('oneill') || lower.includes('cylinder')) {
      baseEnds = 'caps';
      baseBands = 1;
      baseGenerator = 'oneill-habitat-v1';
    } else {
      try {
        const { spec } = ringSpecFromName(ringKey);
        baseEnds = spec.ends ?? DEFAULT_RING_ENDS;
        baseBands = spec.bands ?? DEFAULT_RING_BANDS;
        baseGenerator = spec.generator ?? DEFAULT_WORLD_GENERATOR;
      } catch {
        // Safe defaults already initialized above.
      }
    }
  }

  const generator = hints?.generator ?? baseGenerator;
  const ends: RingEnds =
    hints?.ends ??
    (generator === 'oneill-banded-v1' || generator === 'oneill-habitat-v1' ? 'caps' : baseEnds);
  const bands = hints?.bands ?? (generator === 'oneill-banded-v1' && baseBands < 2 ? 6 : baseBands);

  const { habitatType, habitatLabel } = classifyActivityHabitat(ends, bands, generator);
  return { generator, ends, bands, habitatType, habitatLabel };
}

function classifyAuthor(authorKind: string, authorId: string): AdminActivityAuthorType {
  if (authorKind === 'agent' || authorId.toLowerCase().startsWith('agent:')) return 'agent';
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
  if (!isValidAdminRingKey(trimmed)) return null;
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
    generatorBreakdown: [],
    habitatBreakdown: [],
    milestoneBreakdown: [],
    agentSummary: {
      totalAgentOps: 0,
      distinctAgents: 0,
      agentSharePct: 0,
      agentActiveWorlds: 0,
      providers: [],
      topAgents: [],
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
 * Returns live Human vs AI Agent shared-world counts, World Generator & Habitat breakdowns,
 * Agent & MCP Explorer activity summary, active worlds, and recent activity feed.
 */
export async function handleAdminActivity(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }

  const url = parseRequestUrl(request);
  if (!url) {
    return json({ error: 'invalid url' }, 400);
  }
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
  const agentWhere = buildWhereClause(ringKey, 'agent');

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

  const hintWhereSql = scopeWhere.sql
    ? `${scopeWhere.sql} AND payload_json IS NOT NULL AND payload_json != '{}'`
    : `WHERE payload_json IS NOT NULL AND payload_json != '{}'`;

  interface RawHintRow {
    readonly ring_key: string;
    readonly payload_json: string;
    readonly created_at: number;
    readonly seq: number;
  }

  const [
    editWorldRows,
    opWorldRows,
    editAuthors,
    opAuthors,
    editAgentAggRows,
    opAgentAggRows,
    editHintRows,
    opHintRows,
    recentEdits,
    recentWorldOps,
  ] = await Promise.all([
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
    safeAll<RawAgentAggRow>(
      db,
      `${agentAggSelect} FROM shared_edit_ops ${agentWhere.sql} GROUP BY author_id, ring_key`,
      agentWhere.params,
    ),
    safeAll<RawAgentAggRow>(
      db,
      `${agentAggSelect} FROM world_ops ${agentWhere.sql} GROUP BY author_id, ring_key`,
      agentWhere.params,
    ),
    safeAll<RawHintRow>(
      db,
      `SELECT ring_key, payload_json, created_at, seq FROM shared_edit_ops ${hintWhereSql} ORDER BY created_at DESC, seq DESC LIMIT ?`,
      [...scopeWhere.params, MAX_ACTIVITY_HINT_ROWS],
    ),
    safeAll<RawHintRow>(
      db,
      `SELECT ring_key, payload_json, created_at, seq FROM world_ops ${hintWhereSql} ORDER BY created_at DESC, seq DESC LIMIT ?`,
      [...scopeWhere.params, MAX_ACTIVITY_HINT_ROWS],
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

  // Harvest optional generator/ends/bands hints across the full scope (independent of `?author=` / `?limit=`).
  const worldHints = new Map<string, PayloadWorldHints>();
  const allHintRows = [...editHintRows, ...opHintRows].sort(
    (a, b) => Number(b.created_at) - Number(a.created_at) || Number(b.seq) - Number(a.seq),
  );
  for (const row of allHintRows) {
    const k = String(row.ring_key);
    const existing = worldHints.get(k);
    if (existing?.generator && existing.ends && existing.bands !== undefined) continue;
    const hints = parsePayloadHints(String(row.payload_json ?? ''));
    if (!hints) continue;
    worldHints.set(k, {
      generator: existing?.generator ?? hints.generator,
      ends: existing?.ends ?? hints.ends,
      bands: existing?.bands ?? hints.bands,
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

  // Enrich every world with deterministic generator & habitat metadata and build breakdowns.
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
    AdminActivityHabitatType,
    {
      habitatType: AdminActivityHabitatType;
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
  const enrichedWorlds: AdminActivityWorldRow[] = [];

  for (const w of worldsMap.values()) {
    if (w.agentOps > 0) agentActiveWorlds += 1;
    const meta = resolveActivityWorldMetadata(w.ringKey, worldHints.get(w.ringKey));
    const genEntry = generatorMap.get(meta.generator);
    if (genEntry) {
      genEntry.worldsCount += 1;
      genEntry.totalOps += w.totalOps;
      genEntry.humanOps += w.humanOps;
      genEntry.agentOps += w.agentOps;
      genEntry.sharedEdits += w.sharedEdits;
      genEntry.worldOps += w.worldOps;
      genEntry.lastActivityMs = Math.max(genEntry.lastActivityMs, w.lastActivityMs);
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

    const habEntry = habitatMap.get(meta.habitatType);
    if (habEntry) {
      habEntry.worldsCount += 1;
      habEntry.totalOps += w.totalOps;
      habEntry.humanOps += w.humanOps;
      habEntry.agentOps += w.agentOps;
      habEntry.sharedEdits += w.sharedEdits;
      habEntry.worldOps += w.worldOps;
      habEntry.lastActivityMs = Math.max(habEntry.lastActivityMs, w.lastActivityMs);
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
      visitUrl: buildActivityVisitUrl(w.ringKey),
      agentCliJoinCommand: buildActivityAgentCliJoinCommand(
        { ringKey: w.ringKey, generator: meta.generator, habitatType: meta.habitatType },
        url.origin,
      ),
    });
  }

  const generatorBreakdown: AdminActivityGeneratorStat[] = [...generatorMap.values()].sort(
    (a, b) =>
      b.totalOps - a.totalOps ||
      b.worldsCount - a.worldsCount ||
      a.generator.localeCompare(b.generator),
  );

  const habitatBreakdown: AdminActivityHabitatStat[] = [...habitatMap.values()].sort(
    (a, b) =>
      b.totalOps - a.totalOps ||
      b.worldsCount - a.worldsCount ||
      a.habitatType.localeCompare(b.habitatType),
  );

  // Build Agent & MCP Explorer summary across providers and top active agents.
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

  for (const row of editAgentAggRows) accumulateAgent(row, true);
  for (const row of opAgentAggRows) accumulateAgent(row, false);

  const providers: AdminActivityAgentProviderStat[] = [...providerMap.values()]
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
    );

  const topAgents: AdminActivityAgentStat[] = [...agentMap.values()]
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
    .slice(0, MAX_TOP_AGENTS);

  const totalOps = sharedEditsCount + worldOpsCount;
  const agentSharePct = totalOps > 0 ? Math.round((agentOps / totalOps) * 1000) / 10 : 0;

  const allWorlds: AdminActivityWorldRow[] = enrichedWorlds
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

  const milestoneBreakdown = buildAdminMilestoneBreakdown(entries);

  const payload: AdminActivityResponse = {
    db: dbParam,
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
    generatorBreakdown,
    habitatBreakdown,
    milestoneBreakdown,
    agentSummary: {
      totalAgentOps: agentOps,
      distinctAgents: distinctAgentsSet.size,
      agentSharePct,
      agentActiveWorlds,
      providers,
      topAgents,
    },
    activeWorlds: allWorlds,
    entries,
  };

  const res = json(payload, 200);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
