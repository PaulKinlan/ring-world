// Payload coercion helpers and `GET /admin/api/activity` v1/v2/v3 response parsing (split from `activity.ts`, #7094).
import {
  type ActivityAgentProviderStat,
  type ActivityAgentStat,
  type ActivityAgentSummary,
  type ActivityAuthorFilter,
  type ActivityAuthorType,
  type ActivityEntry,
  type ActivityGeneratorStat,
  type ActivityHabitatStat,
  type ActivityHabitatType,
  type ActivityReport,
  type ActivityWorldRow,
  DEFAULT_ACTIVITY_LIMIT,
  isValidActivityRingKey,
  KNOWN_GENERATOR_SLUGS,
  type PayloadHints,
  VALID_GENERATOR_ID_RE,
} from './types.ts';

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

export function habitatLabelFor(habitatType: ActivityHabitatType): string {
  if (habitatType === 'oneill-option-b') return "O'Neill Option B";
  if (habitatType === 'oneill-option-a') return "O'Neill Option A";
  return 'Open Ringworld';
}

export function buildVisitUrl(ringKey: string): string | null {
  const k = ringKey.trim();
  if (!isValidActivityRingKey(k)) return null;
  return `/w/${encodeURIComponent(k)}?flags=shared-edits`;
}

export function classifyAuthor(authorKind: string, authorId: string): ActivityAuthorType {
  if (authorKind === 'agent' || authorId.startsWith('agent:')) return 'agent';
  return 'human';
}

export function extractAgentProvider(authorId: string): string {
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

export function parsePayloadHints(payloadJson: string): PayloadHints | null {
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

export function inferWorldMetadata(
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

export function summarizeOp(kind: string, action: string, payloadJson: string): string {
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
