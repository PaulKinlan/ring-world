// Remote Headless MCP v5 CLI helpers for collaborative multiplayer commands:
//   - `activity --url <endpoint> [--ring <name>] [--author all|agent|human] [--limit <n>] [--json]`
//   - `join --url <endpoint> [--ring <name>] [--goal <text>] [--avoid-windows] [--json]`
// Zero third-party dependencies; runs natively on Node 22+.
import type { ArcwardMcpClient, McpPromptResult, McpServerInfo, RingPos } from './client.ts';
import {
  formatCliOptionBStripLabel,
  resolveCliOptionBBands,
  resolveCliOptionBPairCount,
} from './option-b.ts';
import type { HabitatProfileData } from './v4.ts';

export type ActivityAuthorFilter = 'all' | 'agent' | 'human';

export interface WorldActivityEntryItem {
  readonly source: string;
  readonly seq: number;
  readonly ringKey: string;
  readonly region: { readonly rs: number; readonly ru: number };
  readonly kind: string;
  readonly action: string;
  readonly entityId: string;
  readonly authorId: string;
  readonly authorType: 'agent' | 'human';
  readonly createdAt: number;
  readonly simTimeS: number;
  readonly pos: RingPos;
  readonly safePos: RingPos;
  readonly stripStatus: string;
  readonly optionBSafe: boolean;
  readonly summary: string;
}

export interface ActiveWorldRow {
  readonly ringKey: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly lastActivityMs: number;
}

export interface WorldActivityMilestoneBreakdown {
  readonly m3World: number;
  readonly m4Multiplayer: number;
  readonly m5Survival: number;
  readonly m6Orbital: number;
  readonly other: number;
}

export interface WorldActivityHabitatSummary {
  readonly ends: string;
  readonly bands: number;
  readonly generator: string;
  readonly isCylinder: boolean;
  readonly optionBPairCount: number;
  readonly stripLabel: string;
}

export interface WorldActivityReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly scope: 'ring' | 'global';
  readonly ringKey: string | null;
  readonly authorType: ActivityAuthorFilter;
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
    readonly activeRings: readonly ActiveWorldRow[];
    readonly milestoneBreakdown: WorldActivityMilestoneBreakdown;
  };
  readonly collaborators: {
    readonly humans: readonly string[];
    readonly agents: readonly string[];
  };
  readonly entries: readonly WorldActivityEntryItem[];
}

export interface FetchWorldActivityOptions {
  readonly ringKey?: string;
  readonly authorType?: ActivityAuthorFilter;
  readonly limit?: number;
}

export interface CollaborativeRouteSummary {
  readonly totalDistanceM: number;
  readonly recommendedMode: string;
  readonly reroutedAroundWindowStrip: boolean;
  readonly waypointCount: number;
  readonly warningCount: number;
}

export interface CollaborativeJoinOptions {
  readonly ringKey?: string;
  readonly goal?: string;
  readonly avoidWindowStrips?: boolean;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
}

export interface CollaborativeJoinReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string;
  readonly goal: string;
  readonly avoidWindowStrips: boolean;
  readonly prompt: McpPromptResult;
  readonly activity: Omit<WorldActivityReport, 'endpoint' | 'serverInfo'>;
  readonly habitatProfile: Partial<HabitatProfileData> | null;
  readonly targetEntry: WorldActivityEntryItem | null;
  readonly plannedRoute: CollaborativeRouteSummary | null;
}

function asObj(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asNum(raw: unknown, fallback = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function asStr(raw: unknown, fallback = ''): string {
  return typeof raw === 'string' ? raw : fallback;
}

function parseRingPos(raw: unknown): RingPos {
  const o = asObj(raw);
  return {
    ts0: Math.trunc(asNum(o?.ts0, 0)),
    s: asNum(o?.s, 0),
    u: asNum(o?.u, 0),
    h: asNum(o?.h, 0),
  };
}

function parseActivityStructured(
  sc: Record<string, unknown>,
  fallbackAuthor: ActivityAuthorFilter,
): Omit<WorldActivityReport, 'endpoint' | 'serverInfo'> {
  const statsObj = asObj(sc.stats) ?? {};
  const collabObj = asObj(sc.collaborators) ?? {};
  const rawActiveRings = Array.isArray(statsObj.activeRings) ? statsObj.activeRings : [];
  const activeRings: ActiveWorldRow[] = rawActiveRings
    .map((item) => asObj(item))
    .filter((o): o is Record<string, unknown> => o !== null)
    .map((o) => ({
      ringKey: asStr(o.ringKey),
      totalOps: asNum(o.totalOps),
      humanOps: asNum(o.humanOps),
      agentOps: asNum(o.agentOps),
      lastActivityMs: asNum(o.lastActivityMs),
    }));

  const rawEntries = Array.isArray(sc.entries) ? sc.entries : [];
  const entries: WorldActivityEntryItem[] = rawEntries
    .map((item) => asObj(item))
    .filter((o): o is Record<string, unknown> => o !== null)
    .map((o) => {
      const reg = asObj(o.region);
      const pos = parseRingPos(o.pos);
      const safePos = o.safePos ? parseRingPos(o.safePos) : pos;
      return {
        source: asStr(o.source, 'world_op'),
        seq: asNum(o.seq),
        ringKey: asStr(o.ringKey),
        region: { rs: asNum(reg?.rs), ru: asNum(reg?.ru) },
        kind: asStr(o.kind),
        action: asStr(o.action),
        entityId: asStr(o.entityId),
        authorId: asStr(o.authorId),
        authorType: o.authorType === 'agent' ? 'agent' : 'human',
        createdAt: asNum(o.createdAt),
        simTimeS: asNum(o.simTimeS),
        pos,
        safePos,
        stripStatus: asStr(o.stripStatus, 'continuous'),
        optionBSafe: o.optionBSafe !== false,
        summary: asStr(o.summary, `${asStr(o.kind)} ${asStr(o.action)}`.trim()),
      };
    });

  const rawHumans = Array.isArray(collabObj.humans) ? collabObj.humans : [];
  const rawAgents = Array.isArray(collabObj.agents) ? collabObj.agents : [];
  const authorVal = sc.authorType;
  const authorType: ActivityAuthorFilter =
    authorVal === 'agent' || authorVal === 'human' || authorVal === 'all'
      ? authorVal
      : fallbackAuthor;

  const rawMilestones = asObj(statsObj.milestoneBreakdown);
  const milestoneBreakdown: WorldActivityMilestoneBreakdown = {
    m3World: Math.max(0, Math.trunc(asNum(rawMilestones?.m3World, 0))),
    m4Multiplayer: Math.max(0, Math.trunc(asNum(rawMilestones?.m4Multiplayer, 0))),
    m5Survival: Math.max(0, Math.trunc(asNum(rawMilestones?.m5Survival, 0))),
    m6Orbital: Math.max(0, Math.trunc(asNum(rawMilestones?.m6Orbital, 0))),
    other: Math.max(0, Math.trunc(asNum(rawMilestones?.other, 0))),
  };

  const rawHabitat = asObj(sc.habitat);
  let habitat: WorldActivityHabitatSummary | null = null;
  if (rawHabitat) {
    const ends = asStr(rawHabitat.ends, 'rim');
    const generator = asStr(rawHabitat.generator, 'ring-v1');
    const explicitBands =
      typeof rawHabitat.bands === 'number' && Number.isFinite(rawHabitat.bands)
        ? rawHabitat.bands
        : undefined;
    const bands = resolveCliOptionBBands({ ends, bands: explicitBands, generator });
    const optionBPairCount =
      typeof rawHabitat.optionBPairCount === 'number' &&
      Number.isFinite(rawHabitat.optionBPairCount)
        ? Math.max(0, Math.trunc(rawHabitat.optionBPairCount))
        : resolveCliOptionBPairCount({ ends, bands, generator });
    const stripLabel = asStr(
      rawHabitat.stripLabel,
      formatCliOptionBStripLabel({ ends, bands, generator }),
    );
    habitat = {
      ends,
      bands,
      generator,
      isCylinder:
        typeof rawHabitat.isCylinder === 'boolean' ? rawHabitat.isCylinder : ends === 'caps',
      optionBPairCount,
      stripLabel,
    };
  }

  return {
    scope: sc.scope === 'ring' ? 'ring' : 'global',
    ringKey: typeof sc.ringKey === 'string' && sc.ringKey.length > 0 ? sc.ringKey : null,
    authorType,
    habitat,
    stats: {
      totalEntries: asNum(statsObj.totalEntries, entries.length),
      sharedEditsCount: asNum(statsObj.sharedEditsCount),
      worldOpsCount: asNum(statsObj.worldOpsCount),
      humanEntries: asNum(statsObj.humanEntries),
      agentEntries: asNum(statsObj.agentEntries),
      uniqueAuthors: asNum(statsObj.uniqueAuthors),
      uniqueHumans: asNum(statsObj.uniqueHumans),
      uniqueAgents: asNum(statsObj.uniqueAgents),
      activeRings,
      milestoneBreakdown,
    },
    collaborators: {
      humans: rawHumans.filter((v): v is string => typeof v === 'string'),
      agents: rawAgents.filter((v): v is string => typeof v === 'string'),
    },
    entries,
  };
}

function fmtPos(p: Readonly<RingPos>): string {
  return `ts0=${p.ts0} s=${p.s.toFixed(1)}m u=${p.u.toFixed(1)}m h=${p.h.toFixed(1)}m`;
}

/** Fetches live multi-agent & human shared-world activity via Remote MCP v5 `list_world_activity`. */
export async function fetchWorldActivity(
  client: ArcwardMcpClient,
  opts: Readonly<FetchWorldActivityOptions> = {},
): Promise<WorldActivityReport> {
  const init = await client.initialize();
  const authorType: ActivityAuthorFilter = opts.authorType ?? 'all';
  const args: Record<string, unknown> = {
    ...(opts.ringKey?.trim() ? { ringKey: opts.ringKey.trim() } : {}),
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    authorType,
  };
  const res = await client.callTool<Record<string, unknown>>('list_world_activity', args);
  const parsed = parseActivityStructured(res.structuredContent, authorType);
  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ...parsed,
  };
}

/**
 * Runs a collaborative expedition planning workflow (`join`):
 * `list_world_activity` -> `join-live-expedition` prompt -> `get_habitat_profile` -> `plan_route`
 * toward the most recent community activity's Option B `safePos`.
 */
export async function runCollaborativeJoin(
  client: ArcwardMcpClient,
  opts: Readonly<CollaborativeJoinOptions> = {},
): Promise<CollaborativeJoinReport> {
  const init = await client.initialize();
  const explicitRing = opts.ringKey?.trim() || undefined;
  const goal = opts.goal?.trim() || 'collaborative-survey';

  const actRes = await client.callTool<Record<string, unknown>>('list_world_activity', {
    ...(explicitRing ? { ringKey: explicitRing } : {}),
    limit: 20,
    authorType: 'all',
  });
  const activity = parseActivityStructured(actRes.structuredContent, 'all');

  const ringKey =
    explicitRing ??
    activity.stats.activeRings[0]?.ringKey ??
    activity.entries[0]?.ringKey ??
    'amber-hollow';

  const promptArgs: Record<string, string> = { ringKey, goal };
  const prompt = await client.getPrompt('join-live-expedition', promptArgs);

  let habitatProfile: Partial<HabitatProfileData> | null = null;
  try {
    const profRes = await client.callTool<Record<string, unknown>>('get_habitat_profile', {
      ringKey,
      ...(opts.ends ? { ends: opts.ends } : {}),
      ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
      ...(opts.generator ? { generator: opts.generator } : {}),
    });
    const profObj = asObj(profRes.structuredContent.profile);
    if (profObj) {
      habitatProfile = profObj as Partial<HabitatProfileData>;
    }
  } catch {
    habitatProfile = null;
  }

  const targetEntry =
    activity.entries.find((e) => e.ringKey === ringKey) ?? activity.entries[0] ?? null;

  const isOptionBCylinder = Boolean(
    habitatProfile?.optionBStrips ||
      resolveCliOptionBPairCount({
        ends: habitatProfile?.ends ?? activity.habitat?.ends ?? opts.ends,
        bands: habitatProfile?.bands ?? activity.habitat?.bands ?? opts.bands,
        generator: habitatProfile?.generator ?? activity.habitat?.generator ?? opts.generator,
      }) > 0,
  );
  const avoidWindowStrips = opts.avoidWindowStrips === true || isOptionBCylinder;

  let plannedRoute: CollaborativeRouteSummary | null = null;
  try {
    const routeArgs: Record<string, unknown> = {
      ringKey,
      target: targetEntry
        ? { kind: 'pos', pos: targetEntry.safePos }
        : { kind: 'bearing', bearingDeg: 0, distM: 400 },
      steps: 10,
      avoidWindowStrips,
      ...(opts.ends ? { ends: opts.ends } : {}),
      ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
      ...(opts.generator ? { generator: opts.generator } : {}),
    };
    const routeRes = await client.callTool<Record<string, unknown>>('plan_route', routeArgs);
    const rObj = asObj(routeRes.structuredContent.route);
    if (rObj) {
      plannedRoute = {
        totalDistanceM: asNum(rObj.totalDistanceM),
        recommendedMode: asStr(rObj.recommendedMode, 'walk'),
        reroutedAroundWindowStrip: Boolean(rObj.reroutedAroundWindowStrip),
        waypointCount: Array.isArray(rObj.waypoints) ? rObj.waypoints.length : 0,
        warningCount: Array.isArray(rObj.warnings) ? rObj.warnings.length : 0,
      };
    }
  } catch {
    plannedRoute = null;
  }

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ringKey,
    goal,
    avoidWindowStrips,
    prompt,
    activity,
    habitatProfile,
    targetEntry,
    plannedRoute,
  };
}

export function formatWorldActivity(report: Readonly<WorldActivityReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [];
  const scopeLabel = report.ringKey ? `Ring ${report.ringKey}` : 'All Shared Worlds';
  lines.push(`Arcward Shared World Activity — ${scopeLabel} (filter: ${report.authorType})`);
  lines.push(`Server: ${report.serverInfo.name} v${report.serverInfo.version}`);
  if (report.habitat) {
    const h = report.habitat;
    lines.push(
      `Habitat: ${h.stripLabel} · generator=${h.generator} · ends=${h.ends} (bands=${h.bands})`,
    );
  }
  lines.push(
    `Totals: ${report.stats.totalEntries} entries (${report.stats.humanEntries} human, ${report.stats.agentEntries} AI agent; ${report.stats.sharedEditsCount} edits, ${report.stats.worldOpsCount} world ops)`,
  );
  const mb = report.stats.milestoneBreakdown;
  if (mb.m3World + mb.m4Multiplayer + mb.m5Survival + mb.m6Orbital + mb.other > 0) {
    const otherPart = mb.other > 0 ? ` · Other=${mb.other}` : '';
    lines.push(
      `Milestones: M3=${mb.m3World} · M4=${mb.m4Multiplayer} · M5=${mb.m5Survival} · M6=${mb.m6Orbital}${otherPart}`,
    );
  }
  if (report.collaborators.humans.length > 0 || report.collaborators.agents.length > 0) {
    const hText =
      report.collaborators.humans.length > 0 ? report.collaborators.humans.join(', ') : '(none)';
    const aText =
      report.collaborators.agents.length > 0 ? report.collaborators.agents.join(', ') : '(none)';
    lines.push(`Collaborators — Humans: ${hText} | AI Agents: ${aText}`);
  }
  if (report.stats.activeRings.length > 0) {
    lines.push('');
    lines.push('Active Worlds:');
    for (const r of report.stats.activeRings) {
      lines.push(
        `  - ${r.ringKey}: ${r.totalOps} ops (${r.humanOps} human, ${r.agentOps} AI agent)`,
      );
    }
  }
  lines.push('');
  lines.push(`Recent Activity (${report.entries.length}):`);
  if (report.entries.length === 0) {
    lines.push('  (no recent shared-world activity found)');
  } else {
    for (const e of report.entries) {
      const roleTag = e.authorType === 'agent' ? 'AI' : 'HUMAN';
      const stripTag = e.optionBSafe ? e.stripStatus.toUpperCase() : 'WINDOW->SAFE';
      lines.push(
        `  - [${roleTag}] ${e.ringKey} · ${e.summary} by ${e.authorId} [${stripTag}] -> safePos(${fmtPos(e.safePos)})`,
      );
    }
  }
  return lines.join('\n');
}

export function formatCollaborativeJoin(
  report: Readonly<CollaborativeJoinReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [];
  lines.push(`Arcward Collaborative Expedition Plan — /w/${report.ringKey} (goal: ${report.goal})`);
  lines.push(`Server: ${report.serverInfo.name} v${report.serverInfo.version}`);
  lines.push(
    `Activity: ${report.activity.stats.totalEntries} recent ops (${report.activity.stats.humanEntries} human, ${report.activity.stats.agentEntries} AI agent)`,
  );
  if (report.habitatProfile) {
    const p = report.habitatProfile;
    const ends = String(p.ends ?? 'rim');
    const generator = String(p.generator ?? 'ring-v1');
    const bands = resolveCliOptionBBands({
      ends,
      bands: typeof p.bands === 'number' ? p.bands : undefined,
      generator,
    });
    const pairs = resolveCliOptionBPairCount({ ends, bands, generator });
    const stripSuffix =
      pairs > 0 ? ` [${formatCliOptionBStripLabel({ ends, bands, generator })}]` : '';
    lines.push(
      `Habitat: ends=${ends} bands=${bands} generator=${generator} R=${asNum(p.radiusM).toFixed(0)}m C=${asNum(p.circumferenceM).toFixed(0)}m${stripSuffix}`,
    );
  }
  if (report.targetEntry) {
    const t = report.targetEntry;
    const snapNote = t.optionBSafe ? '' : ' (snapped off Option B glass window strip)';
    lines.push(
      `Rendezvous: ${t.summary} by ${t.authorId} -> safePos(${fmtPos(t.safePos)})${snapNote}`,
    );
  } else {
    lines.push('Rendezvous: quiet world — scouting outward bearing 0° (400 m).');
  }
  if (report.plannedRoute) {
    const r = report.plannedRoute;
    lines.push(
      `Planned Route: ${r.totalDistanceM.toFixed(1)} m · mode=${r.recommendedMode} · waypoints=${r.waypointCount} · warnings=${r.warningCount} · avoidWindowStrips=${report.avoidWindowStrips}${r.reroutedAroundWindowStrip ? ' (rerouted)' : ''}`,
    );
  }
  if (report.prompt.messages.length > 0) {
    lines.push('');
    lines.push('Mission Briefing (join-live-expedition):');
    for (const msg of report.prompt.messages) {
      lines.push(msg.content.text.trimEnd());
    }
  }
  lines.push('');
  lines.push(
    `Next Step: node tools/mcp-explorer/src/cli.ts explore --url ${report.endpoint} --ring ${report.ringKey} --world-mode shared${report.avoidWindowStrips ? ' --avoid-windows' : ''} --steps 5`,
  );
  return lines.join('\n');
}
