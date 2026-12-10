// Remote Headless MCP v4 CLI helpers:
//   - `habitat-profile` (`get_habitat_profile`)
//   - `preview-generator` (`preview_world_generator`)
// Zero third-party dependencies; runs natively on Node 22+.
import type { ArcwardMcpClient, McpServerInfo } from './client.ts';
import {
  formatCliOptionBStripLabel,
  resolveCliOptionBBands,
  resolveCliOptionBPairCount,
} from './option-b.ts';

export interface GravityProfileRow {
  readonly altitudeM: number;
  readonly gravityG: number;
  readonly gravityMps2: number;
  readonly effectiveWeightPct: number;
}

export interface CoriolisReadout {
  readonly omegaRadPerS: number;
  readonly at10MpsMps2: number;
  readonly at100MpsMps2: number;
  readonly at10MpsG: number;
  readonly at100MpsG: number;
}

export interface OptionBStripReadout {
  readonly stripCount: number;
  readonly landStripCount: number;
  readonly windowStripCount: number;
  readonly stripWidthM: number;
  readonly stripArcDeg: number;
  readonly currentStripStatus: string;
  readonly currentStripIndex: number;
  readonly mirrorAngleDeg: number;
}

export interface HabitatProfileData {
  readonly name: string;
  readonly ringClass: string;
  readonly condition: string;
  readonly ends: string;
  readonly bands: number;
  readonly generator: string;
  readonly isCylinder: boolean;
  readonly radiusM: number;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly rimWallHeightM: number;
  readonly surfaceGravityG: number;
  readonly surfaceGravityMps2: number;
  readonly rimSpeedMps: number;
  readonly spinPeriodS: number;
  readonly dayLengthS: number;
  readonly lightKind: string;
  readonly atmosphereDensity: number;
  readonly atmosphereHaze: number;
  readonly gravityProfile: readonly GravityProfileRow[];
  readonly coriolis: CoriolisReadout;
  readonly optionBStrips: OptionBStripReadout | null;
}

export interface HabitatProfileReport {
  readonly endpoint: string;
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly serverInfo: McpServerInfo;
  readonly profile: HabitatProfileData;
}

export interface FetchHabitatProfileOptions {
  readonly ringKey: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
}

export interface GeneratorPreviewReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly generator: {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
    readonly supportsEnds: readonly string[];
    readonly supportsBanded: boolean;
  };
  readonly ringKey: string;
  readonly ends: string;
  readonly bands: number;
  readonly spec: {
    readonly radiusM: number;
    readonly interiorDiameterM: number;
    readonly widthM: number;
    readonly circumferenceM: number;
    readonly gravityG: number;
  };
  readonly terrainPreview: {
    readonly sampleCount: number;
    readonly minElevationM: number;
    readonly maxElevationM: number;
    readonly meanElevationM: number;
    readonly oceanFraction: number;
  };
  readonly launchUrl: string;
}

export interface FetchGeneratorPreviewOptions {
  readonly generator: string;
  readonly seed?: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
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

/** Calls `get_habitat_profile` on a Remote Headless MCP v4 server. */
export async function fetchHabitatProfile(
  client: ArcwardMcpClient,
  opts: FetchHabitatProfileOptions,
): Promise<HabitatProfileReport> {
  const ringKey = opts.ringKey.trim();
  if (!ringKey) throw new RangeError('habitat-profile requires a non-empty --ring key');

  const init = await client.initialize();
  const res = await client.callTool<{
    ringKey?: string;
    canonicalRingKey?: string;
    profile?: Record<string, unknown>;
  }>('get_habitat_profile', {
    ringKey,
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
    ...(opts.generator ? { generator: opts.generator } : {}),
  });

  const p = asObj(res.structuredContent.profile);
  if (!p) {
    throw new Error('MCP server returned an unexpected get_habitat_profile payload');
  }
  const rawCoriolis = asObj(p.coriolis) ?? {};
  const rawStrips = asObj(p.optionBStrips);
  const gravityProfile: GravityProfileRow[] = [];
  if (Array.isArray(p.gravityProfile)) {
    for (const item of p.gravityProfile) {
      const g = asObj(item);
      if (!g) continue;
      gravityProfile.push({
        altitudeM: asNum(g.altitudeM),
        gravityG: asNum(g.gravityG),
        gravityMps2: asNum(g.gravityMps2),
        effectiveWeightPct: asNum(g.effectiveWeightPct),
      });
    }
  }

  const profEnds = asStr(p.ends, 'rim');
  const profGenerator = asStr(p.generator, 'ring-v1');
  const profBands = resolveCliOptionBBands({
    ends: profEnds,
    bands: typeof p.bands === 'number' ? p.bands : undefined,
    generator: profGenerator,
  });

  return {
    endpoint: client.url,
    ringKey: asStr(res.structuredContent.ringKey, ringKey),
    canonicalRingKey: asStr(res.structuredContent.canonicalRingKey, ringKey),
    serverInfo: init.serverInfo,
    profile: {
      name: asStr(p.name, ringKey),
      ringClass: asStr(p.ringClass, 'unknown'),
      condition: asStr(p.condition, 'pristine'),
      ends: profEnds,
      bands: profBands,
      generator: profGenerator,
      isCylinder: Boolean(p.isCylinder),
      radiusM: asNum(p.radiusM),
      interiorDiameterM: asNum(p.interiorDiameterM),
      widthM: asNum(p.widthM),
      circumferenceM: asNum(p.circumferenceM),
      rimWallHeightM: asNum(p.rimWallHeightM),
      surfaceGravityG: asNum(p.surfaceGravityG),
      surfaceGravityMps2: asNum(p.surfaceGravityMps2),
      rimSpeedMps: asNum(p.rimSpeedMps),
      spinPeriodS: asNum(p.spinPeriodS),
      dayLengthS: asNum(p.dayLengthS),
      lightKind: asStr(p.lightKind, 'squares'),
      atmosphereDensity: asNum(p.atmosphereDensity),
      atmosphereHaze: asNum(p.atmosphereHaze),
      gravityProfile,
      coriolis: {
        omegaRadPerS: asNum(rawCoriolis.omegaRadPerS),
        at10MpsMps2: asNum(rawCoriolis.at10MpsMps2),
        at100MpsMps2: asNum(rawCoriolis.at100MpsMps2),
        at10MpsG: asNum(rawCoriolis.at10MpsG),
        at100MpsG: asNum(rawCoriolis.at100MpsG),
      },
      optionBStrips: rawStrips
        ? {
            stripCount: Math.floor(asNum(rawStrips.stripCount)),
            landStripCount: Math.floor(asNum(rawStrips.landStripCount)),
            windowStripCount: Math.floor(asNum(rawStrips.windowStripCount)),
            stripWidthM: asNum(rawStrips.stripWidthM),
            stripArcDeg: asNum(rawStrips.stripArcDeg),
            currentStripStatus: asStr(rawStrips.currentStripStatus, 'land'),
            currentStripIndex: Math.floor(asNum(rawStrips.currentStripIndex)),
            mirrorAngleDeg: asNum(rawStrips.mirrorAngleDeg, 45),
          }
        : null,
    },
  };
}

/** Calls `preview_world_generator` on a Remote Headless MCP v4 server. */
export async function fetchGeneratorPreview(
  client: ArcwardMcpClient,
  opts: FetchGeneratorPreviewOptions,
): Promise<GeneratorPreviewReport> {
  const generator = opts.generator.trim();
  if (!generator) {
    throw new RangeError('preview-generator requires --generator <id>');
  }

  const init = await client.initialize();
  const res = await client.callTool<Record<string, unknown>>('preview_world_generator', {
    generator,
    ...(opts.seed ? { seed: opts.seed } : {}),
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
  });

  const sc = res.structuredContent;
  const rawGen = asObj(sc.generator);
  const rawSpec = asObj(sc.spec);
  const rawTerrain = asObj(sc.terrainPreview);
  if (!rawGen || !rawSpec || !rawTerrain) {
    throw new Error('MCP server returned an unexpected preview_world_generator payload');
  }

  const previewEnds = asStr(sc.ends, 'rim');
  const previewGenId = asStr(rawGen.id, generator);
  const previewBands = resolveCliOptionBBands({
    ends: previewEnds,
    bands: typeof sc.bands === 'number' ? sc.bands : undefined,
    generator: previewGenId,
  });

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    generator: {
      id: previewGenId,
      label: asStr(rawGen.label, generator),
      summary: asStr(rawGen.summary),
      supportsEnds: Array.isArray(rawGen.supportsEnds)
        ? rawGen.supportsEnds.filter((e): e is string => typeof e === 'string')
        : [],
      supportsBanded: Boolean(rawGen.supportsBanded),
    },
    ringKey: asStr(sc.ringKey),
    ends: previewEnds,
    bands: previewBands,
    spec: {
      radiusM: asNum(rawSpec.radiusM),
      interiorDiameterM: asNum(rawSpec.interiorDiameterM),
      widthM: asNum(rawSpec.widthM),
      circumferenceM: asNum(rawSpec.circumferenceM),
      gravityG: asNum(rawSpec.gravityG),
    },
    terrainPreview: {
      sampleCount: Math.floor(asNum(rawTerrain.sampleCount)),
      minElevationM: asNum(rawTerrain.minElevationM),
      maxElevationM: asNum(rawTerrain.maxElevationM),
      meanElevationM: asNum(rawTerrain.meanElevationM),
      oceanFraction: asNum(rawTerrain.oceanFraction),
    },
    launchUrl: asStr(sc.launchUrl),
  };
}

/** Formats `get_habitat_profile` as plain text or JSON. */
export function formatHabitatProfile(report: HabitatProfileReport, jsonOutput: boolean): string {
  if (jsonOutput) return JSON.stringify(report, null, 2);
  const p = report.profile;
  const lines: string[] = [
    `Arcward Habitat Astrophysics Profile — ${report.ringKey} (${p.isCylinder ? "O'Neill Cylinder" : 'Open Ringworld'})`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version} | Class: ${p.ringClass} | Generator: ${p.generator} | Ends: ${p.ends} (bands=${p.bands})`,
    `Geometry: R=${p.radiusM.toFixed(1)}m (Ø ${(p.interiorDiameterM / 1000).toFixed(2)} km) · W=${p.widthM.toFixed(1)}m · C=${p.circumferenceM.toFixed(1)}m · Rim=${p.rimWallHeightM.toFixed(1)}m`,
    `Spin & Light: g0=${p.surfaceGravityG.toFixed(3)}g (${p.surfaceGravityMps2.toFixed(2)} m/s²) · v_rim=${p.rimSpeedMps.toFixed(1)} m/s · T_spin=${p.spinPeriodS.toFixed(1)}s · Day=${p.dayLengthS.toFixed(1)}s (${p.lightKind})`,
    `Coriolis: ω=${p.coriolis.omegaRadPerS.toFixed(5)} rad/s · @10 m/s=${p.coriolis.at10MpsMps2.toFixed(3)} m/s² (${p.coriolis.at10MpsG.toFixed(4)}g) · @100 m/s=${p.coriolis.at100MpsMps2.toFixed(3)} m/s² (${p.coriolis.at100MpsG.toFixed(4)}g)`,
    `Atmosphere: density=${p.atmosphereDensity.toFixed(2)} atm · haze=${p.atmosphereHaze.toFixed(2)}`,
  ];

  if (p.optionBStrips) {
    const s = p.optionBStrips;
    lines.push(
      `Option B Strips: ${s.landStripCount} land + ${s.windowStripCount} glass windows (${s.stripArcDeg.toFixed(1)}° / ${s.stripWidthM.toFixed(1)} m each, ${s.mirrorAngleDeg}° solar mirrors, current=${s.currentStripStatus} #${s.currentStripIndex})`,
    );
  } else if (resolveCliOptionBPairCount(p) > 0) {
    lines.push(`Option B Strips: ${formatCliOptionBStripLabel(p)}`);
  }

  if (p.gravityProfile.length > 0) {
    lines.push(
      '',
      'Centrifugal Gravity Profile g(h):',
      `${'altitude (m)'.padStart(12)} ${'gravity (g)'.padStart(12)} ${'accel (m/s²)'.padStart(13)} ${'weight (%)'.padStart(11)}`,
    );
    for (const row of p.gravityProfile) {
      lines.push(
        `${row.altitudeM.toFixed(1).padStart(12)} ${row.gravityG.toFixed(3).padStart(12)} ${row.gravityMps2.toFixed(3).padStart(13)} ${row.effectiveWeightPct.toFixed(1).padStart(11)}`,
      );
    }
  }
  return lines.join('\n');
}

/** Formats `preview_world_generator` as plain text or JSON. */
export function formatGeneratorPreview(
  report: GeneratorPreviewReport,
  jsonOutput: boolean,
): string {
  if (jsonOutput) return JSON.stringify(report, null, 2);
  const g = report.generator;
  const s = report.spec;
  const t = report.terrainPreview;
  return [
    `Arcward World Generator Preview — ${g.id} (${g.label})`,
    `Summary: ${g.summary || '(none)'}`,
    `Compatibility: ends=[${g.supportsEnds.join(', ')}] · banded=${g.supportsBanded ? 'yes' : 'no'}`,
    `Sample Spec: seed=${report.ringKey} · ends=${report.ends} · bands=${report.bands} · R=${s.radiusM.toFixed(1)}m · W=${s.widthM.toFixed(1)}m · C=${s.circumferenceM.toFixed(1)}m · g=${s.gravityG.toFixed(2)}g`,
    `Terrain (${t.sampleCount} pts): min=${t.minElevationM.toFixed(1)}m · mean=${t.meanElevationM.toFixed(1)}m · max=${t.maxElevationM.toFixed(1)}m · ocean=${(t.oceanFraction * 100).toFixed(1)}%`,
    `Launch URL: ${report.launchUrl}`,
  ].join('\n');
}
