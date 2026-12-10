// Remote Headless MCP v8 CLI helpers (`vista` & `profile`):
//   - `vista --url <endpoint> [--ring <name>] [--generator <id>] [--feature peak|shoreline|valley|ridge|option-b-seam] [--count 1..5] [--ends open|rim|caps] [--bands <n>] [--jump [1..5]] [--world-mode private|shared] [--json]`
//     (invokes Remote MCP v8's 18th tool `find_landmark_vista`, optionally jumping via `observe_surroundings`)
//   - `profile --url <endpoint> --ring <name> [--json]`
//     (reads Remote MCP v8's 6th resource `arcward://world/{ringKey}/terrain-profile` & renders a compact elevation + Option B strip digest)
// Zero third-party dependencies; runs natively on Node 22+.
import type { ArcwardMcpClient, McpServerInfo, RingPos } from './client.ts';

export const VISTA_FEATURES = ['peak', 'shoreline', 'valley', 'ridge', 'option-b-seam'] as const;
export type LandmarkVistaFeature = (typeof VISTA_FEATURES)[number];
export type LandmarkVistaEnds = 'open' | 'rim' | 'caps';

export const MIN_VISTA_COUNT = 1;
export const MAX_VISTA_COUNT = 5;

export interface LandmarkVistaPointRow {
  readonly rank: number;
  readonly label: string;
  readonly feature: LandmarkVistaFeature;
  readonly pos: RingPos;
  readonly lookHeadingDeg: number;
  readonly groundM: number;
  readonly cameraAltM: number;
  readonly localReliefM: number;
  readonly stripKind: string;
  readonly shareUrl: string;
}

export interface VistaJumpObservation {
  readonly rank: number;
  readonly label: string;
  readonly pos: RingPos;
  readonly yawDeg: number;
  readonly worldMode: 'private' | 'shared';
  readonly stripStatus: string;
  readonly nearbyLandmarks: number;
  readonly shareUrl: string;
}

export interface LandmarkVistaReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string;
  readonly habitatClass: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly ends: string;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly requestedFeature: LandmarkVistaFeature;
  readonly optionBSafe: boolean;
  readonly registeredGeneratorsCount: number;
  readonly vistas: readonly LandmarkVistaPointRow[];
  readonly jump: VistaJumpObservation | null;
  readonly shareUrl: string;
}

export interface FetchLandmarkVistaOptions {
  readonly ringKey?: string;
  readonly generatorId?: string;
  readonly feature?: LandmarkVistaFeature;
  readonly count?: number;
  readonly ends?: LandmarkVistaEnds;
  readonly bands?: number;
  readonly jumpRank?: number;
  readonly worldMode?: 'private' | 'shared';
}

export interface TerrainProfileSliceRow {
  readonly index: number;
  readonly sFrac: number;
  readonly sM: number;
  readonly minM: number;
  readonly meanM: number;
  readonly maxM: number;
  readonly stripKind: string;
}

export interface TerrainProfileReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly uri: string;
  readonly mimeType: string;
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly registeredGeneratorsCount: number;
  readonly habitatClass: string;
  readonly ends: string;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly isCylinder: boolean;
  readonly dimensions: {
    readonly radiusM: number;
    readonly interiorDiameterM: number;
    readonly widthM: number;
    readonly circumferenceM: number;
  };
  readonly elevationStats: {
    readonly minM: number;
    readonly maxM: number;
    readonly meanM: number;
    readonly reliefM: number;
    readonly oceanFractionPct: number;
    readonly landFractionPct: number;
    readonly sampleCount: number;
  };
  readonly highestPeak: {
    readonly groundM: number;
    readonly pos: RingPos;
    readonly sM: number;
    readonly uM: number;
    readonly stripKind: string;
  };
  readonly optionBStrips: {
    readonly isOptionB: boolean;
    readonly stripCount: number;
    readonly landStrips: number;
    readonly windowStrips: number;
    readonly stripWidthM: number;
  };
  readonly crossSection: readonly TerrainProfileSliceRow[];
  readonly recommendedRenderFlags: readonly string[];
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

function parseVistaFeature(raw: unknown, fallback: LandmarkVistaFeature): LandmarkVistaFeature {
  if (typeof raw === 'string' && (VISTA_FEATURES as readonly string[]).includes(raw)) {
    return raw as LandmarkVistaFeature;
  }
  return fallback;
}

/**
 * Invokes Remote MCP v8's 18th tool `find_landmark_vista`.
 * When `opts.jumpRank` is set (`1..count`), also calls `observe_surroundings` right at
 * the chosen vista perch so headless agents immediately arrive & survey from that viewpoint.
 */
export async function fetchLandmarkVista(
  client: ArcwardMcpClient,
  opts: Readonly<FetchLandmarkVistaOptions> = {},
): Promise<LandmarkVistaReport> {
  const init = await client.initialize();
  const feature = opts.feature ?? 'peak';
  const args: Record<string, unknown> = {
    ...(opts.ringKey?.trim() ? { ringKey: opts.ringKey.trim() } : {}),
    ...(opts.generatorId?.trim() ? { generatorId: opts.generatorId.trim() } : {}),
    feature,
    ...(opts.count !== undefined ? { count: opts.count } : {}),
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
  };

  const res = await client.callTool<Record<string, unknown>>('find_landmark_vista', args);
  const sc = res.structuredContent;
  const rawVistas = Array.isArray(sc.vistas) ? sc.vistas : [];
  const vistas: LandmarkVistaPointRow[] = rawVistas
    .map((item) => asObj(item))
    .filter((o): o is Record<string, unknown> => o !== null)
    .map((o, idx) => ({
      rank: Math.trunc(asNum(o.rank, idx + 1)),
      label: asStr(o.label, `Vista ${idx + 1}`),
      feature: parseVistaFeature(o.feature, feature),
      pos: parseRingPos(o.pos),
      lookHeadingDeg: asNum(o.lookHeadingDeg, 0),
      groundM: asNum(o.groundM, 0),
      cameraAltM: asNum(o.cameraAltM, 0),
      localReliefM: asNum(o.localReliefM, 0),
      stripKind: asStr(o.stripKind, 'continuous'),
      shareUrl: asStr(o.shareUrl),
    }));

  const resolvedRing = asStr(sc.ringKey, opts.ringKey ?? 'amber-hollow');
  const resolvedGen = asStr(sc.generatorId, opts.generatorId ?? 'ring-v1');
  const resolvedEnds = asStr(sc.ends, opts.ends === 'caps' ? 'caps' : 'rim');
  const resolvedBands = Math.trunc(asNum(sc.bands, opts.bands ?? 1));

  let jump: VistaJumpObservation | null = null;
  if (opts.jumpRank !== undefined) {
    if (
      !Number.isSafeInteger(opts.jumpRank) ||
      opts.jumpRank < 1 ||
      opts.jumpRank > vistas.length
    ) {
      throw new RangeError(
        `--jump rank ${opts.jumpRank} is out of range for ${vistas.length} returned vista(s)`,
      );
    }
    const chosen = vistas[opts.jumpRank - 1] as LandmarkVistaPointRow;
    const worldMode = opts.worldMode ?? 'private';
    const obsArgs: Record<string, unknown> = {
      ringKey: resolvedRing,
      ...(resolvedEnds === 'caps' || resolvedEnds === 'rim' ? { ends: resolvedEnds } : {}),
      ...(resolvedBands >= 1 ? { bands: resolvedBands } : {}),
      ...(resolvedGen ? { generator: resolvedGen } : {}),
      pos: chosen.pos,
      yawDeg: chosen.lookHeadingDeg,
      worldMode,
    };
    const obs = await client.callTool<Record<string, unknown>>('observe_surroundings', obsArgs);
    const osc = obs.structuredContent;
    const habitatObj = asObj(osc.habitat);
    const radarList = Array.isArray(osc.radar) ? osc.radar : [];
    jump = {
      rank: chosen.rank,
      label: chosen.label,
      pos: chosen.pos,
      yawDeg: chosen.lookHeadingDeg,
      worldMode,
      stripStatus: asStr(habitatObj?.stripStatus, chosen.stripKind),
      nearbyLandmarks: radarList.length,
      shareUrl: chosen.shareUrl,
    };
  }

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ringKey: resolvedRing,
    habitatClass: asStr(sc.habitatClass, 'Ringworld'),
    generatorId: resolvedGen,
    generatorLabel: asStr(sc.generatorLabel, resolvedGen),
    ends: resolvedEnds,
    bands: resolvedBands,
    normalizedBandPairs: Math.trunc(asNum(sc.normalizedBandPairs, 0)),
    requestedFeature: parseVistaFeature(sc.requestedFeature, feature),
    optionBSafe: sc.optionBSafe !== false,
    registeredGeneratorsCount: Math.trunc(asNum(sc.registeredGeneratorsCount, 0)),
    vistas,
    jump,
    shareUrl: asStr(sc.shareUrl),
  };
}

/**
 * Fetches Remote MCP v8's 6th resource (`arcward://world/{ringKey}/terrain-profile`):
 * structured 12-slice geographic cross-section digest and Option B strip geometry.
 */
export async function fetchTerrainProfile(
  client: ArcwardMcpClient,
  ringKey: string,
): Promise<TerrainProfileReport> {
  const trimmedRing = ringKey.trim();
  if (!trimmedRing) {
    throw new RangeError('profile requires a non-empty --ring <name>');
  }
  const init = await client.initialize();
  const uri = `arcward://world/${encodeURIComponent(trimmedRing)}/terrain-profile`;
  const contents = await client.readResource(uri);
  const first = contents[0];
  if (!first?.text) {
    throw new Error(`terrain-profile resource returned empty content for ${uri}`);
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(first.text);
  } catch (err) {
    throw new Error(
      `terrain-profile resource is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const o = asObj(parsedRaw);
  if (!o) {
    throw new Error('terrain-profile resource payload must be a JSON object');
  }

  const dims = asObj(o.dimensions);
  const elev = asObj(o.elevationStats);
  const peak = asObj(o.highestPeak);
  const optB = asObj(o.optionBStrips);
  const rawSlices = Array.isArray(o.crossSection) ? o.crossSection : [];
  const crossSection: TerrainProfileSliceRow[] = rawSlices
    .map((item) => asObj(item))
    .filter((s): s is Record<string, unknown> => s !== null)
    .map((s, idx) => ({
      index: Math.trunc(asNum(s.index, idx + 1)),
      sFrac: asNum(s.sFrac, (idx + 0.5) / Math.max(1, rawSlices.length)),
      sM: asNum(s.sM, 0),
      minM: asNum(s.minM, 0),
      meanM: asNum(s.meanM, 0),
      maxM: asNum(s.maxM, 0),
      stripKind: asStr(s.stripKind, 'continuous'),
    }));

  const recommendedRenderFlags = Array.isArray(o.recommendedRenderFlags)
    ? o.recommendedRenderFlags.filter((f): f is string => typeof f === 'string')
    : [];

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    uri: first.uri || uri,
    mimeType: first.mimeType || 'application/json',
    ringKey: asStr(o.ringKey, trimmedRing),
    canonicalRingKey: asStr(o.canonicalRingKey, trimmedRing),
    generatorId: asStr(o.generatorId, 'ring-v1'),
    generatorLabel: asStr(o.generatorLabel, asStr(o.generatorId, 'ring-v1')),
    registeredGeneratorsCount: Math.trunc(asNum(o.registeredGeneratorsCount, 0)),
    habitatClass: asStr(o.habitatClass, 'Ringworld'),
    ends: asStr(o.ends, 'rim'),
    bands: Math.trunc(asNum(o.bands, 1)),
    normalizedBandPairs: Math.trunc(asNum(o.normalizedBandPairs, 0)),
    isCylinder: Boolean(o.isCylinder),
    dimensions: {
      radiusM: asNum(dims?.radiusM, 0),
      interiorDiameterM: asNum(dims?.interiorDiameterM, 0),
      widthM: asNum(dims?.widthM, 0),
      circumferenceM: asNum(dims?.circumferenceM, 0),
    },
    elevationStats: {
      minM: asNum(elev?.minM, 0),
      maxM: asNum(elev?.maxM, 0),
      meanM: asNum(elev?.meanM, 0),
      reliefM: asNum(elev?.reliefM, 0),
      oceanFractionPct: asNum(elev?.oceanFractionPct, 0),
      landFractionPct: asNum(elev?.landFractionPct, 0),
      sampleCount: Math.trunc(asNum(elev?.sampleCount, 0)),
    },
    highestPeak: {
      groundM: asNum(peak?.groundM, 0),
      pos: parseRingPos(peak?.pos),
      sM: asNum(peak?.sM, 0),
      uM: asNum(peak?.uM, 0),
      stripKind: asStr(peak?.stripKind, 'continuous'),
    },
    optionBStrips: {
      isOptionB: Boolean(optB?.isOptionB),
      stripCount: Math.trunc(asNum(optB?.stripCount, 0)),
      landStrips: Math.trunc(asNum(optB?.landStrips, 0)),
      windowStrips: Math.trunc(asNum(optB?.windowStrips, 0)),
      stripWidthM: asNum(optB?.stripWidthM, 0),
    },
    crossSection,
    recommendedRenderFlags,
    shareUrl: asStr(o.shareUrl),
  };
}

function renderElevationBar(val: number, minM: number, maxM: number, width = 12): string {
  const span = maxM - minM;
  if (!(span > 0)) return '─'.repeat(width);
  const norm = Math.max(0, Math.min(1, (val - minM) / span));
  const filled = Math.max(1, Math.round(norm * width));
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

export function formatLandmarkVista(report: Readonly<LandmarkVistaReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const geom =
    report.ends === 'caps'
      ? `${report.habitatClass} (caps · ${report.bands}b${report.normalizedBandPairs > 0 ? ` / ${report.normalizedBandPairs}L+${report.normalizedBandPairs}W` : ''})`
      : `${report.habitatClass} (rim)`;

  const lines: string[] = [
    `Arcward Scenic Landmark Vistas — ${report.ringKey} [${geom}]`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version} (${report.registeredGeneratorsCount} generators)`,
    `Generator: ${report.generatorId} (${report.generatorLabel}) · feature=${report.requestedFeature} · optionBSafe=${report.optionBSafe}`,
    '',
    `${'#'.padEnd(3)} ${'ground'.padStart(8)} ${'cam alt'.padStart(8)} ${'relief'.padStart(8)} ${'hdg'.padStart(6)} ${'strip'.padEnd(11)} label`,
  ];

  for (const v of report.vistas) {
    const stripBadge = `[${v.stripKind.toUpperCase()}]`;
    lines.push(
      `${String(v.rank).padEnd(3)} ${`${v.groundM.toFixed(1)}m`.padStart(8)} ${`${v.cameraAltM.toFixed(1)}m`.padStart(8)} ${`${v.localReliefM.toFixed(1)}m`.padStart(8)} ${`${v.lookHeadingDeg.toFixed(0)}°`.padStart(6)} ${stripBadge.padEnd(11)} ${v.label}`,
    );
  }

  if (report.jump) {
    const j = report.jump;
    lines.push(
      '',
      `Jumped to Vista #${j.rank} (${j.label}) [${j.worldMode}]: ts0=${j.pos.ts0} s=${j.pos.s.toFixed(1)}m u=${j.pos.u.toFixed(1)}m h=${j.pos.h.toFixed(1)}m · yaw=${j.yawDeg.toFixed(0)}° · strip=${j.stripStatus} · nearby=${j.nearbyLandmarks}`,
    );
  }

  if (report.shareUrl) {
    lines.push('', `Share URL: ${report.shareUrl}`);
  }
  return lines.join('\n');
}

export function formatTerrainProfile(report: Readonly<TerrainProfileReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const geom = report.isCylinder
    ? `${report.habitatClass} (caps · ${report.bands}b${report.normalizedBandPairs > 0 ? ` / ${report.normalizedBandPairs}L+${report.normalizedBandPairs}W` : ''})`
    : `${report.habitatClass} (rim)`;
  const d = report.dimensions;
  const e = report.elevationStats;
  const p = report.highestPeak;

  const lines: string[] = [
    `Arcward Terrain Profile — ${report.ringKey} [${geom}]`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version} (${report.registeredGeneratorsCount} generators)`,
    `Generator: ${report.generatorId} (${report.generatorLabel}) · resource=${report.uri}`,
    `Dimensions: R=${(d.radiusM / 1_000).toFixed(2)} km · D=${(d.interiorDiameterM / 1_000).toFixed(2)} km · W=${(d.widthM / 1_000).toFixed(2)} km · C=${(d.circumferenceM / 1_000).toFixed(2)} km`,
    `Elevation (${e.sampleCount} samples): min=${e.minM.toFixed(1)} m · mean=${e.meanM.toFixed(1)} m · max=${e.maxM.toFixed(1)} m · relief=${e.reliefM.toFixed(1)} m · land=${e.landFractionPct.toFixed(1)}% · ocean=${e.oceanFractionPct.toFixed(1)}%`,
    `Highest Land Peak: ${p.groundM.toFixed(1)} m at s=${p.sM.toFixed(0)} m, u=${p.uM.toFixed(0)} m [${p.stripKind.toUpperCase()}]`,
  ];

  if (report.optionBStrips.isOptionB) {
    const o = report.optionBStrips;
    lines.push(
      `Option B Strips: ${o.stripCount} total (${o.landStrips} Land + ${o.windowStrips} Glass Window, ${(o.stripWidthM / 1_000).toFixed(2)} km per strip)`,
    );
  } else {
    lines.push('Option B Strips: continuous terrain (no alternating glass window strips)');
  }

  lines.push(
    '',
    `${'slice'.padEnd(6)} ${'s (km)'.padStart(7)} ${'min m'.padStart(7)} ${'mean m'.padStart(7)} ${'max m'.padStart(7)} ${'strip'.padEnd(11)} profile`,
  );

  for (const s of report.crossSection) {
    const stripBadge = `[${s.stripKind.toUpperCase()}]`;
    const bar = renderElevationBar(s.meanM, e.minM, e.maxM);
    lines.push(
      `${`#${s.index}`.padEnd(6)} ${(s.sM / 1_000).toFixed(1).padStart(7)} ${s.minM.toFixed(0).padStart(7)} ${s.meanM.toFixed(0).padStart(7)} ${s.maxM.toFixed(0).padStart(7)} ${stripBadge.padEnd(11)} ${bar}`,
    );
  }

  if (report.recommendedRenderFlags.length > 0) {
    lines.push('', `Recommended Render Flags: ${report.recommendedRenderFlags.join(', ')}`);
  }
  if (report.shareUrl) {
    lines.push(`Share URL: ${report.shareUrl}`);
  }
  return lines.join('\n');
}
