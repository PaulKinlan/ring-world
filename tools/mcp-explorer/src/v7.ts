// Remote Headless MCP v7 CLI helpers (`circuit` & `party`):
//   - `circuit --url <endpoint> [--ring <name>] [--generator <id>] [--stops 3..6] [--mode fly|soar|walk] [--loop|--no-loop] [--ends open|rim|caps] [--bands <n>] [--json]`
//   - `party --url <endpoint> [--ring <name>] [--party-size 1..8] [--goal <text>] [--json]`
// Zero third-party dependencies; runs natively on Node 22+.
import { fetchWorldActivity, type WorldActivityReport } from './activity.ts';
import type { ArcwardMcpClient, McpPromptResult, McpServerInfo, RingPos } from './client.ts';
import { resolveCliOptionBBands, resolveCliOptionBPairCount } from './option-b.ts';

export type ScenicCircuitMode = 'fly' | 'soar' | 'walk';
export type ScenicCircuitEnds = 'open' | 'rim' | 'caps';

export interface ScenicCircuitWaypointRow {
  readonly index: number;
  readonly label: string;
  readonly feature: string;
  readonly pos: RingPos;
  readonly sM: number;
  readonly wM: number;
  readonly groundM: number;
  readonly targetAltM: number;
  readonly legDistanceM: number;
  readonly stripKind: string;
}

export interface ScenicCircuitReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string;
  readonly habitatClass: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly ends: string;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly mode: ScenicCircuitMode;
  readonly loop: boolean;
  readonly optionBSafe: boolean;
  readonly totalDistanceM: number;
  readonly estimatedDurationS: number;
  readonly waypoints: readonly ScenicCircuitWaypointRow[];
  readonly shareUrl: string;
}

export interface FetchScenicCircuitOptions {
  readonly ringKey?: string;
  readonly generatorId?: string;
  readonly stops?: number;
  readonly mode?: ScenicCircuitMode;
  readonly loop?: boolean;
  readonly ends?: ScenicCircuitEnds;
  readonly bands?: number;
}

export interface FetchPartyExpeditionOptions {
  readonly ringKey?: string;
  readonly partySize?: number;
  readonly goal?: string;
}

export interface PartyExpeditionReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string | null;
  readonly partySize: number;
  readonly goal: string;
  readonly activity: Omit<WorldActivityReport, 'endpoint' | 'serverInfo'>;
  readonly prompt: McpPromptResult;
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

/** Invokes Remote MCP v7's 17th tool `plan_scenic_circuit`. */
export async function fetchScenicCircuit(
  client: ArcwardMcpClient,
  opts: Readonly<FetchScenicCircuitOptions> = {},
): Promise<ScenicCircuitReport> {
  const init = await client.initialize();
  const args: Record<string, unknown> = {
    ...(opts.ringKey?.trim() ? { ringKey: opts.ringKey.trim() } : {}),
    ...(opts.generatorId?.trim() ? { generatorId: opts.generatorId.trim() } : {}),
    ...(opts.stops !== undefined ? { stops: opts.stops } : {}),
    ...(opts.mode ? { mode: opts.mode } : {}),
    ...(opts.loop !== undefined ? { loop: opts.loop } : {}),
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
  };

  const res = await client.callTool<Record<string, unknown>>('plan_scenic_circuit', args);
  const sc = res.structuredContent;
  const rawWaypoints = Array.isArray(sc.waypoints) ? sc.waypoints : [];
  const waypoints: ScenicCircuitWaypointRow[] = rawWaypoints
    .map((item) => asObj(item))
    .filter((o): o is Record<string, unknown> => o !== null)
    .map((o, idx) => ({
      index: Math.trunc(asNum(o.index, idx + 1)),
      label: asStr(o.label, `Stop ${idx + 1}`),
      feature: asStr(o.feature, 'overlook'),
      pos: parseRingPos(o.pos),
      sM: asNum(o.sM, 0),
      wM: asNum(o.wM, 0),
      groundM: asNum(o.groundM, 0),
      targetAltM: asNum(o.targetAltM, 0),
      legDistanceM: asNum(o.legDistanceM, 0),
      stripKind: asStr(o.stripKind, 'continuous'),
    }));

  const modeRaw = sc.mode;
  const mode: ScenicCircuitMode =
    modeRaw === 'soar' || modeRaw === 'walk' || modeRaw === 'fly' ? modeRaw : (opts.mode ?? 'fly');

  const circuitGenId = asStr(sc.generatorId, opts.generatorId ?? 'ring-v1');
  const circuitEnds = asStr(sc.ends, 'rim');
  const circuitBands = resolveCliOptionBBands({
    ends: circuitEnds,
    bands: typeof sc.bands === 'number' ? sc.bands : undefined,
    generator: circuitGenId,
  });
  const circuitPairs =
    typeof sc.normalizedBandPairs === 'number' && Number.isFinite(sc.normalizedBandPairs)
      ? Math.trunc(sc.normalizedBandPairs)
      : resolveCliOptionBPairCount({
          ends: circuitEnds,
          bands: circuitBands,
          generator: circuitGenId,
        });

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ringKey: asStr(sc.ringKey, opts.ringKey ?? 'amber-hollow'),
    habitatClass: asStr(sc.habitatClass, 'Ringworld'),
    generatorId: circuitGenId,
    generatorLabel: asStr(sc.generatorLabel, circuitGenId),
    ends: circuitEnds,
    bands: circuitBands,
    normalizedBandPairs: circuitPairs,
    mode,
    loop: sc.loop !== false,
    optionBSafe: sc.optionBSafe !== false,
    totalDistanceM: asNum(sc.totalDistanceM, 0),
    estimatedDurationS: asNum(sc.estimatedDurationS, 0),
    waypoints,
    shareUrl: asStr(sc.shareUrl),
  };
}

/**
 * Bootstraps a shared multi-agent expedition in 1 command (`party`):
 * fetches `list_world_activity` + renders Remote MCP v7's 5th prompt `plan_multi_agent_expedition`.
 */
export async function fetchPartyExpedition(
  client: ArcwardMcpClient,
  opts: Readonly<FetchPartyExpeditionOptions> = {},
): Promise<PartyExpeditionReport> {
  const explicitRing = opts.ringKey?.trim() || undefined;
  const partySize = opts.partySize ?? 2;
  const goal = opts.goal?.trim() || 'scenic-circuit-survey';

  const actReport = await fetchWorldActivity(client, {
    ...(explicitRing ? { ringKey: explicitRing } : {}),
    limit: 20,
    authorType: 'all',
  });
  const resolvedRing =
    explicitRing ??
    actReport.stats.activeRings[0]?.ringKey ??
    actReport.entries[0]?.ringKey ??
    null;

  const promptArgs: Record<string, string> = {
    ...(resolvedRing ? { ringKey: resolvedRing } : {}),
    partySize: String(partySize),
    goal,
  };
  const prompt = await client.getPrompt('plan_multi_agent_expedition', promptArgs);

  const { endpoint, serverInfo, ...activity } = actReport;
  return {
    endpoint,
    serverInfo,
    ringKey: resolvedRing,
    partySize,
    goal,
    activity,
    prompt,
  };
}

export function formatScenicCircuit(report: Readonly<ScenicCircuitReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const totalKm = (report.totalDistanceM / 1_000).toFixed(2);
  const durMin = (report.estimatedDurationS / 60).toFixed(1);
  const geom =
    report.ends === 'caps'
      ? `${report.habitatClass} (caps · ${report.bands}b${report.normalizedBandPairs > 0 ? ` / ${report.normalizedBandPairs}L+${report.normalizedBandPairs}W` : ''})`
      : `${report.habitatClass} (rim)`;

  const lines: string[] = [
    `Arcward Scenic Expedition Circuit — ${report.ringKey} [${geom}]`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version}`,
    `Generator: ${report.generatorId} (${report.generatorLabel}) · mode=${report.mode} · loop=${report.loop} · total=${totalKm} km (~${durMin} min) · optionBSafe=${report.optionBSafe}`,
    '',
    `${'#'.padEnd(3)} ${'s (m)'.padStart(9)} ${'w (m)'.padStart(8)} ${'ground'.padStart(8)} ${'alt (m)'.padStart(8)} ${'leg km'.padStart(7)} ${'strip'.padEnd(11)} label`,
  ];

  for (const wp of report.waypoints) {
    const legKm = wp.legDistanceM > 0 ? (wp.legDistanceM / 1_000).toFixed(2) : '—';
    const stripBadge = `[${wp.stripKind.toUpperCase()}]`;
    lines.push(
      `${String(wp.index).padEnd(3)} ${wp.sM.toFixed(0).padStart(9)} ${wp.wM.toFixed(0).padStart(8)} ${wp.groundM.toFixed(1).padStart(8)} ${wp.targetAltM.toFixed(1).padStart(8)} ${legKm.padStart(7)} ${stripBadge.padEnd(11)} ${wp.label}`,
    );
  }

  if (report.shareUrl) {
    lines.push('', `Share URL: ${report.shareUrl}`);
  }
  return lines.join('\n');
}

export function formatPartyExpedition(
  report: Readonly<PartyExpeditionReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  const targetLabel = report.ringKey ? `/w/${report.ringKey}` : 'all shared worlds';
  const lines: string[] = [
    `Arcward Multi-Agent Party Expedition — ${targetLabel} (party=${report.partySize}, goal=${report.goal})`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version}`,
    `Activity: ${report.activity.stats.totalEntries} recent ops (${report.activity.stats.humanEntries} human, ${report.activity.stats.agentEntries} AI agent)`,
  ];

  if (
    report.activity.collaborators.humans.length > 0 ||
    report.activity.collaborators.agents.length > 0
  ) {
    const h =
      report.activity.collaborators.humans.length > 0
        ? report.activity.collaborators.humans.join(', ')
        : '(none)';
    const a =
      report.activity.collaborators.agents.length > 0
        ? report.activity.collaborators.agents.join(', ')
        : '(none)';
    lines.push(`Collaborators — Humans: ${h} | AI Agents: ${a}`);
  }

  if (report.prompt.messages.length > 0) {
    lines.push('', 'Party Briefing (plan_multi_agent_expedition):');
    for (const msg of report.prompt.messages) {
      lines.push(msg.content.text.trimEnd());
    }
  }

  const nextRing = report.ringKey ?? 'amber-hollow';
  lines.push(
    '',
    `Next Step: node tools/mcp-explorer/src/cli.ts circuit --url ${report.endpoint} --ring ${nextRing} --stops 4 --mode soar`,
  );
  return lines.join('\n');
}
