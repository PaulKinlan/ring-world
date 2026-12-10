// Live Human & AI-Agent shared-world activity (`pnpm logs activity [--remote] [--preview] [--ring <key>] [--author all|agent|human] [--generator <id>] [--habitat open|oneill-option-a|oneill-option-b] [--since <t>] [--limit <n>] [--json]`).
// Matches the exact response schema of `GET /admin/api/activity` v1 & v2 (`apps/collector/src/routes/admin-activity.ts`).
import type { DatabaseSync } from 'node:sqlite';
import {
  type ActivityFormatOptions,
  type ActivityMilestoneStat,
  buildMilestoneBreakdown,
  collectActivityJoinSpecs,
} from './activity-digest.ts';
import { time } from './format.ts';

export type ActivityAuthorFilter = 'all' | 'agent' | 'human';
export type ActivityAuthorType = 'agent' | 'human';
export type ActivitySource = 'shared_edit' | 'world_op';
export type ActivityHabitatType = 'open' | 'oneill-option-a' | 'oneill-option-b';

export const ACTIVITY_HABITAT_TYPES = ['open', 'oneill-option-a', 'oneill-option-b'] as const;
export const MAX_ACTIVITY_LIMIT = 100;
const DEFAULT_ACTIVITY_LIMIT = 50;
const MAX_ACTIVE_WORLDS = 25;
const MAX_TOP_AGENTS = 10;
const VALID_RING_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VALID_GENERATOR_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Validates a shared-world ring key, rejecting path traversal (`..`) and colons (`:`). */
export function isValidActivityRingKey(raw: string): boolean {
  const k = raw.trim();
  return VALID_RING_KEY_RE.test(k) && !k.includes('..');
}

const KNOWN_GENERATOR_SLUGS: readonly { readonly id: string; readonly prefix: string }[] = [
  { id: 'oneill-banded-v1', prefix: 'oneill-banded' },
  { id: 'oneill-habitat-v1', prefix: 'oneill-habitat' },
  { id: 'volcanic-caldera-v1', prefix: 'volcanic-caldera' },
  { id: 'terraced-garden-v1', prefix: 'terraced-garden' },
  { id: 'glacial-lagoons-v1', prefix: 'glacial-lagoons' },
  { id: 'badlands-hoodoos-v1', prefix: 'badlands-hoodoos' },
  { id: 'glacial-icecap-v1', prefix: 'glacial-icecap' },
  { id: 'basalt-columns-v1', prefix: 'basalt-columns' },
  { id: 'braided-delta-v1', prefix: 'braided-delta' },
  { id: 'cloud-forest-v1', prefix: 'cloud-forest' },
  { id: 'alpine-fjord-v1', prefix: 'alpine-fjord' },
  { id: 'desert-dunes-v1', prefix: 'desert-dunes' },
  { id: 'karst-towers-v1', prefix: 'karst-towers' },
  { id: 'fist-of-god-v1', prefix: 'fist-of-god' },
  { id: 'canyon-rift-v1', prefix: 'canyon-rift' },
  { id: 'coral-atoll-v1', prefix: 'coral-atoll' },
  { id: 'mesa-buttes-v1', prefix: 'mesa-buttes' },
  { id: 'archipelago-v1', prefix: 'archipelago' },
  { id: 'salt-flats-v1', prefix: 'salt-flats' },
  { id: 'sea-stacks-v1', prefix: 'sea-stacks' },
  { id: 'limestone-cenotes-v1', prefix: 'limestone-cenotes' },
  { id: 'mangrove-deltas-v1', prefix: 'mangrove-deltas' },
  { id: 'obsidian-steppes-v1', prefix: 'obsidian-steppes' },
  { id: 'ring-v1', prefix: 'ring' },
];

export interface ActivityWorldRow {
  readonly ringKey: string;
  readonly generator?: string;
  readonly habitatType?: ActivityHabitatType;
  readonly habitatLabel?: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
  readonly visitUrl: string | null;
}

export interface ActivityGeneratorStat {
  readonly generator: string;
  readonly worldsCount: number;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface ActivityHabitatStat {
  readonly habitatType: ActivityHabitatType;
  readonly habitatLabel: string;
  readonly worldsCount: number;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface ActivityAgentProviderStat {
  readonly provider: string;
  readonly distinctAgents: number;
  readonly totalOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly lastActivityMs: number;
}

export interface ActivityAgentStat {
  readonly authorId: string;
  readonly provider: string;
  readonly totalOps: number;
  readonly sharedEdits: number;
  readonly worldOps: number;
  readonly worldsCount: number;
  readonly lastActivityMs: number;
}

export interface ActivityAgentSummary {
  readonly totalAgentOps: number;
  readonly distinctAgents: number;
  readonly agentSharePct: number;
  readonly agentActiveWorlds: number;
  readonly providers: readonly ActivityAgentProviderStat[];
  readonly topAgents: readonly ActivityAgentStat[];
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
  readonly generatorBreakdown?: readonly ActivityGeneratorStat[];
  readonly habitatBreakdown?: readonly ActivityHabitatStat[];
  readonly agentSummary?: ActivityAgentSummary;
  readonly milestoneBreakdown?: readonly ActivityMilestoneStat[];
  readonly activeWorlds: readonly ActivityWorldRow[];
  readonly entries: readonly ActivityEntry[];
}

export interface ActivityFilterOptions {
  readonly generator?: string;
  readonly habitat?: ActivityHabitatType;
  readonly since?: number;
}

export interface LocalActivityOptions extends ActivityFilterOptions {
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

interface RawAgentAggRow {
  readonly author_id: string;
  readonly ring_key: string;
  readonly total_ops: number;
  readonly last_activity_ms: number;
}

interface PayloadHints {
  readonly generator?: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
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

function asHabitatType(raw: unknown): ActivityHabitatType | undefined {
  if (raw === 'open' || raw === 'oneill-option-a' || raw === 'oneill-option-b') return raw;
  return undefined;
}

function habitatLabelFor(habitatType: ActivityHabitatType): string {
  if (habitatType === 'oneill-option-b') return "O'Neill Option B";
  if (habitatType === 'oneill-option-a') return "O'Neill Option A";
  return 'Open Ringworld';
}

function buildVisitUrl(ringKey: string): string | null {
  const k = ringKey.trim();
  if (!isValidActivityRingKey(k)) return null;
  return `/w/${encodeURIComponent(k)}?flags=shared-edits`;
}

function classifyAuthor(authorKind: string, authorId: string): ActivityAuthorType {
  if (authorKind === 'agent' || authorId.startsWith('agent:')) return 'agent';
  return 'human';
}

function extractAgentProvider(authorId: string): string {
  const trimmed = authorId.trim();
  if (!trimmed) return 'unknown';
  const parts = trimmed.split(':').filter(Boolean);
  if (parts[0]?.toLowerCase() === 'agent') {
    const candidate = parts[1]?.toLowerCase() ?? '';
    return candidate && /^[a-z0-9._-]{1,32}$/.test(candidate) ? candidate : 'unknown';
  }
  const first = parts[0]?.toLowerCase() ?? '';
  return first && /^[a-z0-9._-]{1,32}$/.test(first) ? first : 'unknown';
}

function parsePayloadHints(payloadJson: string): PayloadHints | null {
  if (!payloadJson || payloadJson === '{}') return null;
  try {
    const p = asObj(JSON.parse(payloadJson));
    if (!p) return null;
    const rawGen = typeof p.generator === 'string' ? p.generator.trim() : '';
    const generator = rawGen && VALID_GENERATOR_ID_RE.test(rawGen) ? rawGen : undefined;
    const rawEnds = typeof p.ends === 'string' ? p.ends.trim().toLowerCase() : '';
    const ends: 'rim' | 'caps' | undefined =
      rawEnds === 'caps' ? 'caps' : rawEnds === 'rim' || rawEnds === 'open' ? 'rim' : undefined;
    const bands =
      typeof p.bands === 'number' && Number.isFinite(p.bands)
        ? Math.max(1, Math.min(12, Math.floor(p.bands)))
        : undefined;
    if (!generator && !ends && bands === undefined) return null;
    return { generator, ends, bands };
  } catch {
    return null;
  }
}

function inferWorldMetadata(
  ringKey: string,
  hints?: PayloadHints | null,
): {
  readonly generator: string;
  readonly habitatType: ActivityHabitatType;
  readonly habitatLabel: string;
} {
  const lower = ringKey.trim().toLowerCase();
  let baseGen = 'ring-v1';
  let baseEnds: 'rim' | 'caps' = 'rim';
  let baseBands = 1;

  if (lower === 'island-three-banded' || lower.includes('island-three-banded')) {
    baseGen = 'oneill-banded-v1';
    baseEnds = 'caps';
    baseBands = 6;
  } else if (
    lower === 'island-three' ||
    lower.startsWith('island-three-') ||
    lower === 'rama' ||
    lower.startsWith('rama-')
  ) {
    baseGen = 'oneill-habitat-v1';
    baseEnds = 'caps';
    baseBands = 1;
  } else {
    const matched = KNOWN_GENERATOR_SLUGS.find(
      (g) => lower === g.id || lower === g.prefix || lower.startsWith(`${g.prefix}-`),
    );
    if (matched) {
      baseGen = matched.id;
      if (matched.id === 'oneill-banded-v1') {
        baseEnds = 'caps';
        baseBands = 6;
      } else if (matched.id === 'oneill-habitat-v1') {
        baseEnds = 'caps';
        baseBands = 1;
      }
    } else if (lower.includes('oneill') && lower.includes('band')) {
      baseGen = 'oneill-banded-v1';
      baseEnds = 'caps';
      baseBands = 6;
    } else if (lower.includes('oneill') || lower.includes('cylinder')) {
      baseGen = 'oneill-habitat-v1';
      baseEnds = 'caps';
      baseBands = 1;
    }
  }

  const generator = hints?.generator ?? baseGen;
  const ends: 'rim' | 'caps' =
    hints?.ends ??
    (generator === 'oneill-banded-v1' || generator === 'oneill-habitat-v1' ? 'caps' : baseEnds);
  const bands = hints?.bands ?? (generator === 'oneill-banded-v1' && baseBands < 2 ? 6 : baseBands);

  const isCylinder =
    ends === 'caps' || generator === 'oneill-banded-v1' || generator === 'oneill-habitat-v1';
  const habitatType: ActivityHabitatType = !isCylinder
    ? 'open'
    : bands >= 2 || generator === 'oneill-banded-v1'
      ? 'oneill-option-b'
      : 'oneill-option-a';

  return { generator, habitatType, habitatLabel: habitatLabelFor(habitatType) };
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

function parseGeneratorBreakdown(raw: unknown): ActivityGeneratorStat[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ActivityGeneratorStat[] = [];
  for (const item of raw) {
    const g = asObj(item);
    if (!g || typeof g.generator !== 'string' || !g.generator.trim()) continue;
    out.push({
      generator: g.generator,
      worldsCount: asNonNegNum(g.worldsCount) ?? 0,
      totalOps: asNonNegNum(g.totalOps) ?? 0,
      humanOps: asNonNegNum(g.humanOps) ?? 0,
      agentOps: asNonNegNum(g.agentOps) ?? 0,
      sharedEdits: asNonNegNum(g.sharedEdits) ?? 0,
      worldOps: asNonNegNum(g.worldOps) ?? 0,
      lastActivityMs: asNonNegNum(g.lastActivityMs) ?? 0,
    });
  }
  return out;
}

function parseHabitatBreakdown(raw: unknown): ActivityHabitatStat[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ActivityHabitatStat[] = [];
  for (const item of raw) {
    const h = asObj(item);
    const habitatType = h ? asHabitatType(h.habitatType) : undefined;
    if (!h || !habitatType) continue;
    out.push({
      habitatType,
      habitatLabel:
        typeof h.habitatLabel === 'string' && h.habitatLabel.trim()
          ? h.habitatLabel
          : habitatLabelFor(habitatType),
      worldsCount: asNonNegNum(h.worldsCount) ?? 0,
      totalOps: asNonNegNum(h.totalOps) ?? 0,
      humanOps: asNonNegNum(h.humanOps) ?? 0,
      agentOps: asNonNegNum(h.agentOps) ?? 0,
      sharedEdits: asNonNegNum(h.sharedEdits) ?? 0,
      worldOps: asNonNegNum(h.worldOps) ?? 0,
      lastActivityMs: asNonNegNum(h.lastActivityMs) ?? 0,
    });
  }
  return out;
}

function parseAgentSummary(raw: unknown): ActivityAgentSummary | undefined {
  const s = asObj(raw);
  if (!s) return undefined;
  const totalAgentOps = asNonNegNum(s.totalAgentOps);
  const distinctAgents = asNonNegNum(s.distinctAgents);
  if (totalAgentOps === null || distinctAgents === null) return undefined;

  const providers: ActivityAgentProviderStat[] = [];
  if (Array.isArray(s.providers)) {
    for (const item of s.providers) {
      const p = asObj(item);
      if (!p || typeof p.provider !== 'string' || !p.provider.trim()) continue;
      providers.push({
        provider: p.provider,
        distinctAgents: asNonNegNum(p.distinctAgents) ?? 0,
        totalOps: asNonNegNum(p.totalOps) ?? 0,
        sharedEdits: asNonNegNum(p.sharedEdits) ?? 0,
        worldOps: asNonNegNum(p.worldOps) ?? 0,
        lastActivityMs: asNonNegNum(p.lastActivityMs) ?? 0,
      });
    }
  }

  const topAgents: ActivityAgentStat[] = [];
  if (Array.isArray(s.topAgents)) {
    for (const item of s.topAgents) {
      const a = asObj(item);
      if (!a || typeof a.authorId !== 'string' || !a.authorId.trim()) continue;
      topAgents.push({
        authorId: a.authorId,
        provider:
          typeof a.provider === 'string' && a.provider.trim()
            ? a.provider
            : extractAgentProvider(a.authorId),
        totalOps: asNonNegNum(a.totalOps) ?? 0,
        sharedEdits: asNonNegNum(a.sharedEdits) ?? 0,
        worldOps: asNonNegNum(a.worldOps) ?? 0,
        worldsCount: asNonNegNum(a.worldsCount) ?? 0,
        lastActivityMs: asNonNegNum(a.lastActivityMs) ?? 0,
      });
    }
  }

  return {
    totalAgentOps,
    distinctAgents,
    agentSharePct: asNonNegNum(s.agentSharePct) ?? 0,
    agentActiveWorlds: asNonNegNum(s.agentActiveWorlds) ?? 0,
    providers,
    topAgents,
  };
}

/**
 * Validates a JSON object returned by `GET /admin/api/activity` v1 or v2
 * (returns `null` if malformed). Stays 100% backward-compatible with v1 payloads
 * that omit `generatorBreakdown`, `habitatBreakdown`, and `agentSummary`.
 */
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
    const habitatType = asHabitatType(w.habitatType);
    const generator =
      typeof w.generator === 'string' && w.generator.trim() ? w.generator : undefined;
    const habitatLabel =
      typeof w.habitatLabel === 'string' && w.habitatLabel.trim()
        ? w.habitatLabel
        : habitatType
          ? habitatLabelFor(habitatType)
          : undefined;
    activeWorlds.push({
      ringKey: w.ringKey,
      ...(generator ? { generator } : {}),
      ...(habitatType ? { habitatType } : {}),
      ...(habitatLabel ? { habitatLabel } : {}),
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

  const generatorBreakdown = parseGeneratorBreakdown(body.generatorBreakdown);
  const habitatBreakdown = parseHabitatBreakdown(body.habitatBreakdown);
  const agentSummary = parseAgentSummary(body.agentSummary);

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
    ...(generatorBreakdown !== undefined ? { generatorBreakdown } : {}),
    ...(habitatBreakdown !== undefined ? { habitatBreakdown } : {}),
    ...(agentSummary !== undefined ? { agentSummary } : {}),
    activeWorlds,
    entries,
  };
}

/**
 * Applies optional `--generator`, `--habitat`, and `--since` filters to an `ActivityReport`,
 * keeping worlds, entries, breakdowns, and summary counts internally consistent (and working
 * cleanly against both v1 and v2 payloads).
 */
export function filterActivityReport(
  report: Readonly<ActivityReport>,
  opts: Readonly<ActivityFilterOptions> = {},
): ActivityReport {
  const genFilter = opts.generator?.trim().toLowerCase() || undefined;
  const habFilter = opts.habitat;
  const sinceMs =
    typeof opts.since === 'number' && Number.isFinite(opts.since) ? opts.since : undefined;

  if (!genFilter && !habFilter && sinceMs === undefined) {
    return report;
  }

  const worldMetaByRing = new Map<
    string,
    { generator: string; habitatType: ActivityHabitatType; habitatLabel: string }
  >();
  for (const w of report.activeWorlds) {
    const inferred = inferWorldMetadata(w.ringKey);
    const generator = w.generator ?? inferred.generator;
    const habitatType = w.habitatType ?? inferred.habitatType;
    const habitatLabel = w.habitatLabel ?? habitatLabelFor(habitatType);
    worldMetaByRing.set(w.ringKey, { generator, habitatType, habitatLabel });
  }

  const matchesWorld = (ringKey: string): boolean => {
    const meta = worldMetaByRing.get(ringKey) ?? inferWorldMetadata(ringKey);
    if (genFilter && meta.generator.toLowerCase() !== genFilter) return false;
    if (habFilter && meta.habitatType !== habFilter) return false;
    return true;
  };

  const filteredEntries = report.entries.filter((e) => {
    if (!matchesWorld(e.ringKey)) return false;
    if (sinceMs !== undefined && e.createdAt < sinceMs) return false;
    return true;
  });

  const entryRings = new Set(filteredEntries.map((e) => e.ringKey));
  const filteredWorlds = report.activeWorlds.filter((w) => {
    if (!matchesWorld(w.ringKey)) return false;
    if (sinceMs !== undefined && w.lastActivityMs < sinceMs && !entryRings.has(w.ringKey)) {
      return false;
    }
    return true;
  });

  const generatorMap = new Map<string, ActivityGeneratorStat & { worldsCount: number }>();
  const habitatMap = new Map<ActivityHabitatType, ActivityHabitatStat & { worldsCount: number }>();

  let totalOps = 0;
  let humanOps = 0;
  let agentOps = 0;
  let sharedEditsCount = 0;
  let worldOpsCount = 0;
  let agentActiveWorlds = 0;

  for (const w of filteredWorlds) {
    totalOps += w.totalOps;
    humanOps += w.humanOps;
    agentOps += w.agentOps;
    sharedEditsCount += w.sharedEdits;
    worldOpsCount += w.worldOps;
    if (w.agentOps > 0) agentActiveWorlds += 1;

    const meta = worldMetaByRing.get(w.ringKey) ?? inferWorldMetadata(w.ringKey);
    const gPrev = generatorMap.get(meta.generator);
    if (gPrev) {
      generatorMap.set(meta.generator, {
        generator: meta.generator,
        worldsCount: gPrev.worldsCount + 1,
        totalOps: gPrev.totalOps + w.totalOps,
        humanOps: gPrev.humanOps + w.humanOps,
        agentOps: gPrev.agentOps + w.agentOps,
        sharedEdits: gPrev.sharedEdits + w.sharedEdits,
        worldOps: gPrev.worldOps + w.worldOps,
        lastActivityMs: Math.max(gPrev.lastActivityMs, w.lastActivityMs),
      });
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
      habitatMap.set(meta.habitatType, {
        habitatType: meta.habitatType,
        habitatLabel: meta.habitatLabel,
        worldsCount: hPrev.worldsCount + 1,
        totalOps: hPrev.totalOps + w.totalOps,
        humanOps: hPrev.humanOps + w.humanOps,
        agentOps: hPrev.agentOps + w.agentOps,
        sharedEdits: hPrev.sharedEdits + w.sharedEdits,
        worldOps: hPrev.worldOps + w.worldOps,
        lastActivityMs: Math.max(hPrev.lastActivityMs, w.lastActivityMs),
      });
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
  }

  const distinctHumans = new Set(
    filteredEntries.filter((e) => e.authorType === 'human').map((e) => e.authorId),
  ).size;
  const distinctAgents = new Set(
    filteredEntries.filter((e) => e.authorType === 'agent').map((e) => e.authorId),
  ).size;

  const generatorBreakdown =
    report.generatorBreakdown !== undefined
      ? [...generatorMap.values()].sort(
          (a, b) =>
            b.totalOps - a.totalOps ||
            b.worldsCount - a.worldsCount ||
            a.generator.localeCompare(b.generator),
        )
      : undefined;

  const habitatBreakdown =
    report.habitatBreakdown !== undefined
      ? [...habitatMap.values()].sort(
          (a, b) =>
            b.totalOps - a.totalOps ||
            b.worldsCount - a.worldsCount ||
            a.habitatType.localeCompare(b.habitatType),
        )
      : undefined;

  let agentSummary: ActivityAgentSummary | undefined;
  if (report.agentSummary !== undefined) {
    const agentEntries = filteredEntries.filter((e) => e.authorType === 'agent');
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
    for (const e of agentEntries) {
      const provider = extractAgentProvider(e.authorId);
      const isEdit = e.source === 'shared_edit';
      const a = agentMap.get(e.authorId);
      if (a) {
        a.totalOps += 1;
        if (isEdit) a.sharedEdits += 1;
        else a.worldOps += 1;
        a.worlds.add(e.ringKey);
        a.lastActivityMs = Math.max(a.lastActivityMs, e.createdAt);
      } else {
        agentMap.set(e.authorId, {
          authorId: e.authorId,
          provider,
          totalOps: 1,
          sharedEdits: isEdit ? 1 : 0,
          worldOps: isEdit ? 0 : 1,
          worlds: new Set([e.ringKey]),
          lastActivityMs: e.createdAt,
        });
      }
      const p = providerMap.get(provider);
      if (p) {
        p.agents.add(e.authorId);
        p.totalOps += 1;
        if (isEdit) p.sharedEdits += 1;
        else p.worldOps += 1;
        p.lastActivityMs = Math.max(p.lastActivityMs, e.createdAt);
      } else {
        providerMap.set(provider, {
          provider,
          agents: new Set([e.authorId]),
          totalOps: 1,
          sharedEdits: isEdit ? 1 : 0,
          worldOps: isEdit ? 0 : 1,
          lastActivityMs: e.createdAt,
        });
      }
    }
    agentSummary = {
      totalAgentOps: agentOps,
      distinctAgents,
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
    };
  }

  const milestoneBreakdown = buildMilestoneBreakdown(filteredEntries);
  return {
    ...report,
    summary: {
      totalOps,
      humanOps,
      agentOps,
      sharedEditsCount,
      worldOpsCount,
      distinctHumans,
      distinctAgents,
      activeWorldsCount: filteredWorlds.length,
    },
    ...(generatorBreakdown !== undefined ? { generatorBreakdown } : {}),
    ...(habitatBreakdown !== undefined ? { habitatBreakdown } : {}),
    ...(agentSummary !== undefined ? { agentSummary } : {}),
    ...(milestoneBreakdown.length > 0 ? { milestoneBreakdown } : {}),
    activeWorlds: filteredWorlds,
    entries: filteredEntries,
  };
}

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

/** Plain-text operator report for `pnpm logs activity [--remote]` (supports v1, v2 & v3 payloads). */
export function formatActivityReport(
  r: Readonly<ActivityReport>,
  opts: Readonly<ActivityFormatOptions> = {},
): string {
  const s = r.summary;
  const scopeLabel = r.ringKey ? `ring ${r.ringKey}` : 'all shared worlds';
  const lines: string[] = [
    `Shared world activity (${scopeLabel}, filter: ${r.authorFilter}): ${s.totalOps} total ops (${s.sharedEditsCount} edits, ${s.worldOpsCount} world ops, ${s.activeWorldsCount} active worlds)`,
    `Actors: ${s.humanOps} human ops (${s.distinctHumans} humans) · ${s.agentOps} AI agent ops (${s.distinctAgents} AI agents)`,
  ];

  if (r.agentSummary) {
    const ag = r.agentSummary;
    lines.push(
      `AI & MCP Explorer summary: ${ag.agentSharePct}% of ops · ${ag.distinctAgents} distinct agent(s) across ${ag.agentActiveWorlds} world(s)`,
    );
    if (ag.providers.length > 0) {
      lines.push(
        '',
        'Agent & MCP providers:',
        `${'provider'.padEnd(20)} ${'agents'.padStart(6)} ${'total'.padStart(6)} ${'edits'.padStart(6)} ${'world'.padStart(6)}  last activity`,
      );
      for (const p of ag.providers) {
        const last = p.lastActivityMs > 0 ? time(p.lastActivityMs) : '—';
        lines.push(
          `${p.provider.padEnd(20)} ${String(p.distinctAgents).padStart(6)} ${String(p.totalOps).padStart(6)} ${String(p.sharedEdits).padStart(6)} ${String(p.worldOps).padStart(6)}  ${last}`,
        );
      }
    }
    if (ag.topAgents.length > 0) {
      lines.push(
        '',
        'Top active AI agents:',
        `${'agent'.padEnd(28)} ${'provider'.padEnd(14)} ${'worlds'.padStart(6)} ${'total'.padStart(6)}  last activity`,
      );
      for (const a of ag.topAgents) {
        const last = a.lastActivityMs > 0 ? time(a.lastActivityMs) : '—';
        lines.push(
          `${a.authorId.padEnd(28)} ${a.provider.padEnd(14)} ${String(a.worldsCount).padStart(6)} ${String(a.totalOps).padStart(6)}  ${last}`,
        );
      }
    }
  }

  if (r.habitatBreakdown && r.habitatBreakdown.length > 0) {
    lines.push(
      '',
      'Habitat breakdown:',
      `${'habitat'.padEnd(20)} ${'worlds'.padStart(6)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)}  last activity`,
    );
    for (const h of r.habitatBreakdown) {
      const last = h.lastActivityMs > 0 ? time(h.lastActivityMs) : '—';
      lines.push(
        `${h.habitatLabel.padEnd(20)} ${String(h.worldsCount).padStart(6)} ${String(h.totalOps).padStart(6)} ${String(h.humanOps).padStart(6)} ${String(h.agentOps).padStart(6)}  ${last}`,
      );
    }
  }

  if (r.generatorBreakdown && r.generatorBreakdown.length > 0) {
    lines.push(
      '',
      'Generator breakdown:',
      `${'generator'.padEnd(24)} ${'worlds'.padStart(6)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)}  last activity`,
    );
    for (const g of r.generatorBreakdown) {
      const last = g.lastActivityMs > 0 ? time(g.lastActivityMs) : '—';
      lines.push(
        `${g.generator.padEnd(24)} ${String(g.worldsCount).padStart(6)} ${String(g.totalOps).padStart(6)} ${String(g.humanOps).padStart(6)} ${String(g.agentOps).padStart(6)}  ${last}`,
      );
    }
  }

  if (r.milestoneBreakdown && r.milestoneBreakdown.length > 0) {
    lines.push(
      '',
      'M3/M4/M5/M6 feature breakdown:',
      `${'milestone'.padEnd(42)} ${'ops'.padStart(6)} ${'share'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)} ${'worlds'.padStart(6)}`,
    );
    for (const m of r.milestoneBreakdown) {
      lines.push(
        `${m.label.padEnd(42)} ${String(m.totalOps).padStart(6)} ${`${m.sharePct}%`.padStart(6)} ${String(m.humanOps).padStart(6)} ${String(m.agentOps).padStart(6)} ${String(m.worldsCount).padStart(6)}`,
      );
    }
  }

  if (r.activeWorlds.length > 0) {
    const hasMeta = r.activeWorlds.some((w) => w.generator || w.habitatLabel);
    if (hasMeta) {
      lines.push(
        '',
        'Active shared worlds:',
        `${'ring'.padEnd(24)} ${'generator'.padEnd(20)} ${'habitat'.padEnd(17)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)}  last activity`,
      );
      for (const w of r.activeWorlds) {
        const last = w.lastActivityMs > 0 ? time(w.lastActivityMs) : '—';
        lines.push(
          `${w.ringKey.padEnd(24)} ${(w.generator ?? '—').padEnd(20)} ${(w.habitatLabel ?? '—').padEnd(17)} ${String(w.totalOps).padStart(6)} ${String(w.humanOps).padStart(6)} ${String(w.agentOps).padStart(6)}  ${last}`,
        );
      }
    } else {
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

  if (opts.joinCmd) {
    const joins = collectActivityJoinSpecs(r, opts.origin);
    lines.push('', 'Shared /w/ join URLs & MCP Explorer CLI commands:');
    if (joins.length > 0) {
      for (const j of joins) {
        lines.push(`  [${j.ringKey}]`);
        lines.push(`    URL: ${j.sharedUrl}`);
        lines.push(`    CLI: ${j.cliCommand}`);
      }
    } else {
      lines.push('  No valid ring keys available for join commands.');
    }
  }

  return lines.join('\n');
}
