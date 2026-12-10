// Remote Headless MCP v9 CLI helpers (`launch`, `worlds`, `transit-caves`):
//   - `launch --url <endpoint> --ring <name> [--target <ringKey>] [--ends open|rim|caps] [--bands <n>] [--json]`
//     (invokes Remote MCP v9's 19th tool `plan_orbital_launch`)
//   - `worlds --url <endpoint> [--limit 1..30] [--no-fallback] [--json]`
//     (invokes Remote MCP v9's 20th tool `list_active_shared_worlds`)
//   - `transit-caves --url <endpoint> --ring <name> [--json]`
//     (reads Remote MCP v9's 7th resource `arcward://world/{ringKey}/transit-and-caves`)
// Zero third-party dependencies; runs natively on Node 22+.
import type { ArcwardMcpClient, McpServerInfo, RingPos } from './client.ts';
import { resolveCliOptionBBands, resolveCliOptionBPairCount } from './option-b.ts';

export type OrbitalLaunchEnds = 'open' | 'rim' | 'caps';
export const MAX_ACTIVE_WORLDS_LIMIT = 30;
const STRICT_RING_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface OrbitalLaunchPortRow {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly rimSide: string;
  readonly dockingType: string;
  readonly hasBuildersGate: boolean;
  readonly pos: RingPos;
  readonly dockPos: RingPos;
  readonly sNorm: number;
  readonly spinSpeedMps: number;
  readonly conditionFactor: number;
  readonly distanceFromProbeM: number;
  readonly stripKind: string;
}

export interface OrbitalLaunchReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly habitatClass: string;
  readonly generatorId: string;
  readonly ends: string;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly isCylinder: boolean;
  readonly optionBSafe: boolean;
  readonly registeredGeneratorsCount: number;
  readonly port: OrbitalLaunchPortRow;
  readonly allPortsCount: number;
  readonly launchAzimuthDeg: number;
  readonly solarMirrors: {
    readonly mirrorCount: number;
    readonly mirrorTiltDeg: number;
    readonly mirrorDeploy: number;
  };
  readonly buildersJumpGate: {
    readonly bearingDeg: number;
    readonly elevationDeg: number;
    readonly targetRingKey: string | null;
    readonly availableAtNearestPort: boolean;
  };
  readonly shareUrl: string;
}

export interface FetchOrbitalLaunchOptions {
  readonly ringKey: string;
  readonly ends?: OrbitalLaunchEnds;
  readonly bands?: number;
  readonly targetRingKey?: string;
}

export interface ActiveSharedWorldRow {
  readonly ringKey: string;
  readonly joinUrl: string;
  readonly source: 'live-d1' | 'curated-fallback';
  readonly habitatClass: string;
  readonly ends: string;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly optionBSafe: boolean;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly lastActivityMs: number;
  readonly recentSummary: string;
}

export interface ActiveSharedWorldsReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly source: 'live-d1' | 'curated-fallback';
  readonly totalWorlds: number;
  readonly registeredGeneratorsCount: number;
  readonly worlds: readonly ActiveSharedWorldRow[];
}

export interface FetchActiveSharedWorldsOptions {
  readonly limit?: number;
  readonly includeCuratedFallback?: boolean;
}

export interface TransitHubRow {
  readonly id: string;
  readonly kind: string;
  readonly accessibleFromSurface: boolean;
  readonly lineIds: readonly number[];
  readonly pos: RingPos;
  readonly safeApproachPos: RingPos;
  readonly stripKind: string;
}

export interface CaveEntranceRow {
  readonly id: number;
  readonly kind: string;
  readonly theme: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly depthM: number;
  readonly stripKind: string;
}

export interface TransitAndCavesReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly uri: string;
  readonly mimeType: string;
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly generatorId: string;
  readonly registeredGeneratorsCount: number;
  readonly habitatClass: string;
  readonly ends: string;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly optionBSafe: boolean;
  readonly transitSummary: {
    readonly rowCount: number;
    readonly hasRimLines: boolean;
    readonly cellsS: number;
    readonly hubCount: number;
    readonly hubs: readonly TransitHubRow[];
  };
  readonly caveSummary: {
    readonly totalDiscovered: number;
    readonly starwellCount: number;
    readonly entrances: readonly CaveEntranceRow[];
  };
  readonly shareUrl: string;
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

/** Validates a canonical ring key strictly (rejects empty strings, `..`, and `:`). */
export function assertStrictRingKeyArg(raw: string, flagName: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes(':') ||
    !STRICT_RING_KEY_RE.test(trimmed)
  ) {
    throw new RangeError(`${flagName} must be a valid canonical ring key (no ".." or ":")`);
  }
  return trimmed;
}

/** Invokes Remote MCP v9's 19th tool `plan_orbital_launch`. */
export async function fetchOrbitalLaunch(
  client: ArcwardMcpClient,
  opts: Readonly<FetchOrbitalLaunchOptions>,
): Promise<OrbitalLaunchReport> {
  const ringKey = assertStrictRingKeyArg(opts.ringKey, '--ring');
  const targetRingKey = opts.targetRingKey
    ? assertStrictRingKeyArg(opts.targetRingKey, '--target')
    : undefined;

  const init = await client.initialize();
  const args: Record<string, unknown> = {
    ringKey,
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
    ...(targetRingKey ? { targetRingKey } : {}),
  };

  const res = await client.callTool<Record<string, unknown>>('plan_orbital_launch', args);
  const sc = res.structuredContent;
  const p = asObj(sc.port);
  const mirrors = asObj(sc.solarMirrors);
  const gate = asObj(sc.buildersJumpGate);

  const launchGenId = asStr(sc.generatorId, 'ring-v1');
  const launchEnds = asStr(sc.ends, 'rim');
  const launchBands = resolveCliOptionBBands({
    ends: launchEnds,
    bands: typeof sc.bands === 'number' ? sc.bands : undefined,
    generator: launchGenId,
  });
  const launchPairs =
    typeof sc.normalizedBandPairs === 'number' && Number.isFinite(sc.normalizedBandPairs)
      ? Math.trunc(sc.normalizedBandPairs)
      : resolveCliOptionBPairCount({
          ends: launchEnds,
          bands: launchBands,
          generator: launchGenId,
        });

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ringKey: asStr(sc.ringKey, ringKey),
    canonicalRingKey: asStr(sc.canonicalRingKey, ringKey),
    habitatClass: asStr(sc.habitatClass, 'Ringworld'),
    generatorId: launchGenId,
    ends: launchEnds,
    bands: launchBands,
    normalizedBandPairs: launchPairs,
    isCylinder: Boolean(sc.isCylinder),
    optionBSafe: sc.optionBSafe !== false,
    registeredGeneratorsCount: Math.trunc(asNum(sc.registeredGeneratorsCount, 0)),
    port: {
      id: asStr(p?.id),
      name: asStr(p?.name, 'Rim Port'),
      index: Math.trunc(asNum(p?.index, 0)),
      rimSide: asStr(p?.rimSide, 'north'),
      dockingType: asStr(p?.dockingType, 'rim-wall-gantry'),
      hasBuildersGate: Boolean(p?.hasBuildersGate),
      pos: parseRingPos(p?.pos),
      dockPos: parseRingPos(p?.dockPos),
      sNorm: asNum(p?.sNorm, 0),
      spinSpeedMps: asNum(p?.spinSpeedMps, 0),
      conditionFactor: asNum(p?.conditionFactor, 1),
      distanceFromProbeM: asNum(p?.distanceFromProbeM, 0),
      stripKind: asStr(p?.stripKind, 'continuous'),
    },
    allPortsCount: Math.trunc(asNum(sc.allPortsCount, 0)),
    launchAzimuthDeg: asNum(sc.launchAzimuthDeg, 0),
    solarMirrors: {
      mirrorCount: Math.trunc(asNum(mirrors?.mirrorCount, 0)),
      mirrorTiltDeg: asNum(mirrors?.mirrorTiltDeg, 0),
      mirrorDeploy: asNum(mirrors?.mirrorDeploy, 0),
    },
    buildersJumpGate: {
      bearingDeg: asNum(gate?.bearingDeg, 0),
      elevationDeg: asNum(gate?.elevationDeg, 0),
      targetRingKey: typeof gate?.targetRingKey === 'string' ? gate.targetRingKey : null,
      availableAtNearestPort: Boolean(gate?.availableAtNearestPort),
    },
    shareUrl: asStr(sc.shareUrl),
  };
}

/** Invokes Remote MCP v9's 20th tool `list_active_shared_worlds`. */
export async function fetchActiveSharedWorlds(
  client: ArcwardMcpClient,
  opts: Readonly<FetchActiveSharedWorldsOptions> = {},
): Promise<ActiveSharedWorldsReport> {
  if (
    opts.limit !== undefined &&
    (!Number.isSafeInteger(opts.limit) || opts.limit < 1 || opts.limit > MAX_ACTIVE_WORLDS_LIMIT)
  ) {
    throw new RangeError(
      `--limit for worlds must be an integer between 1 and ${MAX_ACTIVE_WORLDS_LIMIT}`,
    );
  }
  const init = await client.initialize();
  const args: Record<string, unknown> = {
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts.includeCuratedFallback !== undefined
      ? { includeCuratedFallback: opts.includeCuratedFallback }
      : {}),
  };

  const res = await client.callTool<Record<string, unknown>>('list_active_shared_worlds', args);
  const sc = res.structuredContent;
  const rawWorlds = Array.isArray(sc.worlds) ? sc.worlds : [];
  const worlds: ActiveSharedWorldRow[] = rawWorlds
    .map((w) => asObj(w))
    .filter((o): o is Record<string, unknown> => o !== null)
    .map((o) => ({
      ringKey: asStr(o.ringKey),
      joinUrl: asStr(o.joinUrl),
      source: o.source === 'live-d1' ? 'live-d1' : 'curated-fallback',
      habitatClass: asStr(o.habitatClass, 'Ringworld'),
      ends: asStr(o.ends, 'rim'),
      bands: Math.trunc(asNum(o.bands, 1)),
      normalizedBandPairs: Math.trunc(asNum(o.normalizedBandPairs, 0)),
      optionBSafe: o.optionBSafe !== false,
      totalOps: Math.trunc(asNum(o.totalOps, 0)),
      humanOps: Math.trunc(asNum(o.humanOps, 0)),
      agentOps: Math.trunc(asNum(o.agentOps, 0)),
      lastActivityMs: Math.trunc(asNum(o.lastActivityMs, 0)),
      recentSummary: asStr(o.recentSummary),
    }));

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    source: sc.source === 'live-d1' ? 'live-d1' : 'curated-fallback',
    totalWorlds: Math.trunc(asNum(sc.totalWorlds, worlds.length)),
    registeredGeneratorsCount: Math.trunc(asNum(sc.registeredGeneratorsCount, 0)),
    worlds,
  };
}

/** Reads Remote MCP v9's 7th resource `arcward://world/{ringKey}/transit-and-caves`. */
export async function fetchTransitAndCaves(
  client: ArcwardMcpClient,
  ringKey: string,
): Promise<TransitAndCavesReport> {
  const validRing = assertStrictRingKeyArg(ringKey, '--ring');
  const init = await client.initialize();
  const uri = `arcward://world/${encodeURIComponent(validRing)}/transit-and-caves`;
  const contents = await client.readResource(uri);
  const first = contents[0];
  if (!first?.text) {
    throw new Error(`transit-and-caves resource returned empty content for ${uri}`);
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(first.text);
  } catch (err) {
    throw new Error(
      `transit-and-caves resource is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const o = asObj(parsedRaw);
  if (!o) {
    throw new Error('transit-and-caves resource payload must be a JSON object');
  }

  const ts = asObj(o.transitSummary);
  const cs = asObj(o.caveSummary);
  const rawHubs = Array.isArray(ts?.hubs) ? ts.hubs : [];
  const hubs: TransitHubRow[] = rawHubs
    .map((h) => asObj(h))
    .filter((h): h is Record<string, unknown> => h !== null)
    .map((h) => ({
      id: asStr(h.id),
      kind: asStr(h.kind, 'surface-hub'),
      accessibleFromSurface: h.accessibleFromSurface !== false,
      lineIds: Array.isArray(h.lineIds)
        ? h.lineIds.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
        : [],
      pos: parseRingPos(h.pos),
      safeApproachPos: parseRingPos(h.safeApproachPos),
      stripKind: asStr(h.stripKind, 'continuous'),
    }));

  const rawCaves = Array.isArray(cs?.entrances) ? cs.entrances : [];
  const entrances: CaveEntranceRow[] = rawCaves
    .map((c) => asObj(c))
    .filter((c): c is Record<string, unknown> => c !== null)
    .map((c) => ({
      id: Math.trunc(asNum(c.id, 0)),
      kind: asStr(c.kind, 'sinkhole'),
      theme: asStr(c.theme, 'root-hall'),
      pos: parseRingPos(c.pos),
      radiusM: asNum(c.radiusM, 0),
      depthM: asNum(c.depthM, 0),
      stripKind: asStr(c.stripKind, 'continuous'),
    }));

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    uri: first.uri || uri,
    mimeType: first.mimeType || 'application/json',
    ringKey: asStr(o.ringKey, validRing),
    canonicalRingKey: asStr(o.canonicalRingKey, validRing),
    generatorId: asStr(o.generatorId, 'ring-v1'),
    registeredGeneratorsCount: Math.trunc(asNum(o.registeredGeneratorsCount, 0)),
    habitatClass: asStr(o.habitatClass, 'Ringworld'),
    ends: asStr(o.ends, 'rim'),
    bands: Math.trunc(asNum(o.bands, 1)),
    normalizedBandPairs: Math.trunc(asNum(o.normalizedBandPairs, 0)),
    optionBSafe: o.optionBSafe !== false,
    transitSummary: {
      rowCount: Math.trunc(asNum(ts?.rowCount, 0)),
      hasRimLines: Boolean(ts?.hasRimLines),
      cellsS: Math.trunc(asNum(ts?.cellsS, 0)),
      hubCount: Math.trunc(asNum(ts?.hubCount, hubs.length)),
      hubs,
    },
    caveSummary: {
      totalDiscovered: Math.trunc(asNum(cs?.totalDiscovered, entrances.length)),
      starwellCount: Math.trunc(asNum(cs?.starwellCount, 0)),
      entrances,
    },
    shareUrl: asStr(o.shareUrl),
  };
}

export function formatOrbitalLaunch(report: Readonly<OrbitalLaunchReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const geom = report.isCylinder
    ? `${report.habitatClass} (caps · ${report.bands}b${report.normalizedBandPairs > 0 ? ` / ${report.normalizedBandPairs}L+${report.normalizedBandPairs}W` : ''})`
    : `${report.habitatClass} (rim)`;
  const p = report.port;
  const g = report.buildersJumpGate;
  const m = report.solarMirrors;

  const lines: string[] = [
    `Arcward M6 Orbital Launch Plan — ${report.ringKey} [${geom}]`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version} (${report.registeredGeneratorsCount} generators)`,
    `Generator: ${report.generatorId} · optionBSafe=${report.optionBSafe} · ports=${report.allPortsCount}`,
    `Nearest Port: ${p.name} (${p.id}, ${p.dockingType}, ${p.rimSide} rim) [${p.stripKind.toUpperCase()}]`,
    `  Dock Pos: ts0=${p.dockPos.ts0} s=${p.dockPos.s.toFixed(1)}m u=${p.dockPos.u.toFixed(1)}m h=${p.dockPos.h.toFixed(1)}m · spin=${p.spinSpeedMps.toFixed(1)} m/s`,
    `Launch Azimuth: ${report.launchAzimuthDeg.toFixed(1)}° · Solar Mirrors: ${m.mirrorCount} (tilt=${m.mirrorTiltDeg}°, deploy=${m.mirrorDeploy})`,
    `Builders' Jump Gate: bearing=${g.bearingDeg.toFixed(1)}° elev=${g.elevationDeg.toFixed(1)}° · target=${g.targetRingKey ?? '(free orbital)'} · atPort=${g.availableAtNearestPort}`,
  ];
  if (report.shareUrl) {
    lines.push('', `Share URL: ${report.shareUrl}`);
  }
  return lines.join('\n');
}

export function formatActiveSharedWorlds(
  report: Readonly<ActiveSharedWorldsReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [
    `Arcward Active Shared Worlds (/w/) — ${report.totalWorlds} world(s) [${report.source}]`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version} (${report.registeredGeneratorsCount} generators)`,
    '',
  ];
  if (report.worlds.length === 0) {
    lines.push('No active shared worlds found.');
    return lines.join('\n');
  }
  lines.push(
    `${'ringKey'.padEnd(22)} ${'habitat'.padEnd(14)} ${'ops (H/AI)'.padStart(12)}  joinUrl`,
  );
  for (const w of report.worlds) {
    const opsStr = `${w.totalOps} (${w.humanOps}/${w.agentOps})`;
    lines.push(
      `${w.ringKey.padEnd(22)} ${w.habitatClass.padEnd(14)} ${opsStr.padStart(12)}  ${w.joinUrl}`,
    );
  }
  return lines.join('\n');
}

export function formatTransitAndCaves(
  report: Readonly<TransitAndCavesReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  const geom =
    report.ends === 'caps'
      ? `${report.habitatClass} (caps · ${report.bands}b${report.normalizedBandPairs > 0 ? ` / ${report.normalizedBandPairs}L+${report.normalizedBandPairs}W` : ''})`
      : `${report.habitatClass} (rim)`;
  const lines: string[] = [
    `Arcward Transit & Caves Digest — ${report.ringKey} [${geom}]`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version} (${report.registeredGeneratorsCount} generators)`,
    `Resource: ${report.uri} · optionBSafe=${report.optionBSafe}`,
    `Transit Lattice: rows=${report.transitSummary.rowCount} · rimLines=${report.transitSummary.hasRimLines} · hubs=${report.transitSummary.hubCount}`,
  ];

  for (const h of report.transitSummary.hubs) {
    lines.push(
      `  Hub ${h.id} (${h.kind}) [${h.stripKind.toUpperCase()}] lines=[${h.lineIds.join(',')}] safe=(ts0=${h.safeApproachPos.ts0}, s=${h.safeApproachPos.s.toFixed(1)}, u=${h.safeApproachPos.u.toFixed(1)}, h=${h.safeApproachPos.h.toFixed(1)})`,
    );
  }

  lines.push(
    `Caves & Starwells: discovered=${report.caveSummary.totalDiscovered} (starwells=${report.caveSummary.starwellCount})`,
  );
  for (const c of report.caveSummary.entrances) {
    lines.push(
      `  Cave #${c.id} (${c.kind}/${c.theme}) [${c.stripKind.toUpperCase()}] r=${c.radiusM.toFixed(1)}m depth=${c.depthM.toFixed(1)}m pos=(ts0=${c.pos.ts0}, s=${c.pos.s.toFixed(1)}, u=${c.pos.u.toFixed(1)})`,
    );
  }

  if (report.shareUrl) {
    lines.push('', `Share URL: ${report.shareUrl}`);
  }
  return lines.join('\n');
}
