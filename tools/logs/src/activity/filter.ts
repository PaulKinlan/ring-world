// Generator / habitat filtering that recomputes totals and breakdowns (split from `activity.ts`, #7094).
import { buildMilestoneBreakdown } from '../activity-digest.ts';
import { extractAgentProvider, habitatLabelFor, inferWorldMetadata } from './parse.ts';
import {
  type ActivityAgentSummary,
  type ActivityFilterOptions,
  type ActivityGeneratorStat,
  type ActivityHabitatStat,
  type ActivityHabitatType,
  type ActivityReport,
  MAX_TOP_AGENTS,
} from './types.ts';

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
