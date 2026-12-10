// Autonomous MCP explorer expedition journal & world-generator comparison logic.
// Runs natively on Node 22+ with zero external dependencies against Arcward's
// Streamable HTTP Remote Headless MCP server (`POST /mcp`).
import type { ArcwardMcpClient, McpServerInfo, RingPos } from './client.ts';
import { resolveCliOptionBBands, shouldAutoAvoidOptionBWindows } from './option-b.ts';

export type OutputFormat = 'text' | 'md' | 'json';

export interface ExpeditionLandmark {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly elevationM: number;
  readonly pos: RingPos | null;
}

export interface ExpeditionStep {
  readonly step: number;
  readonly status: string;
  readonly elapsedSimS: number;
  readonly distanceRemainingM: number;
  readonly finalPos: RingPos;
  readonly surface: string | null;
  readonly gridSummary: string | null;
}

export interface ElevationProfile {
  readonly startM: number | null;
  readonly endM: number | null;
  readonly minM: number | null;
  readonly maxM: number | null;
  readonly totalClimbM: number;
  readonly totalDescentM: number;
  readonly samplesM: readonly number[];
}

export interface BeaconPlacementReport {
  readonly requested: boolean;
  readonly placed: boolean;
  readonly toolUsed: 'submit_shared_edit' | 'place_cairn' | null;
  readonly entityId: string | null;
  readonly seq: number | null;
  readonly reason: string | null;
}

export interface ExpeditionJournal {
  readonly ringKey: string;
  readonly worldMode: 'private' | 'shared';
  readonly agentId: string;
  readonly serverInfo: McpServerInfo;
  readonly toolNames: readonly string[];
  readonly habitat: Record<string, unknown> | null;
  readonly initialPos: RingPos | null;
  readonly finalPos: RingPos | null;
  readonly plannedRoute: Record<string, unknown> | null;
  readonly steps: readonly ExpeditionStep[];
  readonly elevationProfile: ElevationProfile;
  readonly biomesVisited: readonly string[];
  readonly landmarksDiscovered: readonly ExpeditionLandmark[];
  readonly landmarksReached: readonly string[];
  readonly asciiTopoMap: string | null;
  readonly topoCardSvg: string | null;
  readonly beacon: BeaconPlacementReport;
}

export interface AutonomousExpeditionOptions {
  readonly ringKey: string;
  readonly steps?: number;
  readonly bearingDeg?: number;
  readonly stepDistM?: number;
  readonly mode?: 'walk' | 'glide' | 'flycycle' | 'ship';
  readonly worldMode?: 'private' | 'shared';
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: string;
  readonly avoidWindowStrips?: boolean;
  readonly leaveBeacon?: boolean;
  readonly renderCard?: boolean;
  readonly cardView?: 'horizon' | 'topdown';
}

export interface GeneratorSummaryRow {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly string[];
  readonly supportsRing: boolean;
  readonly supportsOneill: boolean;
  readonly supportsCaps: boolean;
  readonly supportsBanded: boolean;
  readonly defaultBands: number;
}

export interface PresetSummaryRow {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly generator: string;
  readonly ends: string;
  readonly bands: number;
  readonly radiusM: number;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly rimSpeedMps: number;
  readonly rotationPeriodS: number;
}

export interface GeneratorComparisonReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly generators: readonly GeneratorSummaryRow[];
  readonly presets: readonly PresetSummaryRow[];
}

const ASCII_HEIGHT_RAMP = ' .:-=+*#%@';
const LANDMARK_REACH_RADIUS_M = 80;
const SURFACE_CODE_NAMES: Readonly<Record<string, string>> = {
  W: 'water',
  S: 'sand',
  G: 'grass',
  R: 'rock',
  I: 'snow',
  F: 'foundation',
  B: 'building',
};

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asNum(raw: unknown, fallback = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function asRingPos(raw: unknown): RingPos | null {
  const o = asRecord(raw);
  if (!o) return null;
  const ts0 = o.ts0;
  const s = o.s;
  const u = o.u;
  const h = o.h;
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0, s, u, h };
}

function approxHorizontalDistM(a: RingPos, b: RingPos): number {
  const ds = (a.ts0 - b.ts0) * 64 + (a.s - b.s);
  const du = a.u - b.u;
  return Math.hypot(ds, du);
}

function parseLandmarks(raw: unknown): ExpeditionLandmark[] {
  if (!Array.isArray(raw)) return [];
  const out: ExpeditionLandmark[] = [];
  for (const item of raw) {
    const o = asRecord(item);
    if (!o) continue;
    const id = typeof o.id === 'string' && o.id ? o.id : `lm-${out.length + 1}`;
    const name =
      typeof o.name === 'string' && o.name
        ? o.name
        : typeof o.subkind === 'string' && o.subkind
          ? o.subkind
          : id;
    const category = typeof o.category === 'string' && o.category ? o.category : 'landmark';
    const pos = asRingPos(o.pos);
    out.push({
      id,
      name,
      category,
      distanceM: asNum(o.distM ?? o.distanceM, 0),
      bearingDeg: asNum(o.bearingDeg, 0),
      elevationM: asNum(o.elevM ?? o.elevationM, pos?.h ?? 0),
      pos,
    });
  }
  return out;
}

interface ParsedGrid {
  readonly surfaces: readonly string[];
  readonly centerSurface: string | null;
  readonly asciiMap: string | null;
  readonly summary: string;
}

function decodeSurfaceCode(code: string | undefined): string | null {
  if (!code) return null;
  return SURFACE_CODE_NAMES[code] ?? null;
}

function parseLocalGrid(rawGrid: unknown): ParsedGrid | null {
  const g = asRecord(rawGrid);
  if (!g) return null;
  const size = Math.max(1, Math.floor(asNum(g.size, 0)));

  const surfaceCounts = new Map<string, number>();
  const heights: number[] = [];
  const surfaceList: (string | null)[] = [];

  if (Array.isArray(g.elevDeltaDm) && g.elevDeltaDm.length > 0) {
    // Real `AgentLocalGrid` wire format (`packages/sim/src/agent-api/grid.ts`):
    // heights are `originHeightM + elevDeltaDm[i] * 0.1` and `surface` is a compact code string.
    const originHeightM = asNum(g.originHeightM, 0);
    const surfaceStr = typeof g.surface === 'string' ? g.surface : '';
    for (let i = 0; i < g.elevDeltaDm.length; i++) {
      const dm = asNum(g.elevDeltaDm[i], 0);
      heights.push(originHeightM + dm * 0.1);
      const surf = decodeSurfaceCode(surfaceStr[i]);
      surfaceList.push(surf);
      if (surf) {
        surfaceCounts.set(surf, (surfaceCounts.get(surf) ?? 0) + 1);
      }
    }
  } else if (Array.isArray(g.cells) && g.cells.length > 0) {
    // Fallback `{ cells: [{ h, surface }] }` format.
    for (const rawCell of g.cells) {
      const c = asRecord(rawCell);
      const h = asNum(c?.h ?? c?.heightM, 0);
      heights.push(h);
      const surf =
        typeof c?.surface === 'string' && c.surface.trim()
          ? c.surface.trim()
          : typeof c?.biome === 'string' && c.biome.trim()
            ? c.biome.trim()
            : null;
      surfaceList.push(surf);
      if (surf) {
        surfaceCounts.set(surf, (surfaceCounts.get(surf) ?? 0) + 1);
      }
    }
  } else {
    return null;
  }

  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (const h of heights) {
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  const span = Math.max(1e-3, maxH - minH);
  const side =
    size > 1 && size * size <= heights.length ? size : Math.floor(Math.sqrt(heights.length));
  const centerIdx = Math.floor(heights.length / 2);
  const centerSurface = surfaceList[centerIdx] ?? null;

  let asciiMap: string | null = null;
  if (side >= 3) {
    const rows: string[] = [];
    const mid = Math.floor(side / 2);
    for (let r = 0; r < side; r++) {
      let line = '';
      for (let c = 0; c < side; c++) {
        if (r === mid && c === mid) {
          line += 'A';
          continue;
        }
        const idx = r * side + c;
        const surf = surfaceList[idx];
        if (surf === 'water' || surf === 'ocean' || surf === 'shallow_water') {
          line += '~';
          continue;
        }
        const h = heights[idx] ?? minH;
        const norm = (h - minH) / span;
        const rampIdx = Math.max(
          0,
          Math.min(ASCII_HEIGHT_RAMP.length - 1, Math.round(norm * (ASCII_HEIGHT_RAMP.length - 1))),
        );
        line += ASCII_HEIGHT_RAMP[rampIdx] ?? ' ';
      }
      rows.push(line);
    }
    asciiMap = [
      `ASCII Topo (${side}x${side}, A=agent, ~=water, h=${minH.toFixed(1)}..${maxH.toFixed(1)}m):`,
      ...rows,
    ].join('\n');
  }

  const surfaces = [...surfaceCounts.keys()].sort();
  const topSurf =
    [...surfaceCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ??
    'unknown';
  const summary = `h=${minH.toFixed(1)}..${maxH.toFixed(1)}m dominant=${topSurf}`;
  return { surfaces, centerSurface, asciiMap, summary };
}

function buildElevationProfile(samples: readonly number[]): ElevationProfile {
  if (samples.length === 0) {
    return {
      startM: null,
      endM: null,
      minM: null,
      maxM: null,
      totalClimbM: 0,
      totalDescentM: 0,
      samplesM: [],
    };
  }
  const first = samples[0] ?? 0;
  const last = samples[samples.length - 1] ?? first;
  let minM = first;
  let maxM = first;
  let climb = 0;
  let descent = 0;
  for (let i = 0; i < samples.length; i++) {
    const h = samples[i] ?? first;
    if (h < minM) minM = h;
    if (h > maxM) maxM = h;
    if (i > 0) {
      const prev = samples[i - 1] ?? h;
      const dh = h - prev;
      if (dh > 0) climb += dh;
      else descent += -dh;
    }
  }
  return {
    startM: Math.round(first * 10) / 10,
    endM: Math.round(last * 10) / 10,
    minM: Math.round(minM * 10) / 10,
    maxM: Math.round(maxM * 10) / 10,
    totalClimbM: Math.round(climb * 10) / 10,
    totalDescentM: Math.round(descent * 10) / 10,
    samplesM: samples.map((v) => Math.round(v * 10) / 10),
  };
}

/**
 * Runs an autonomous multi-step MCP expedition loop:
 * `initialize` -> `tools/list` -> `observe_surroundings` -> `list_nearby_landmarks` ->
 * `plan_route` -> step-by-step `move_to` + `sample_local_grid` -> `render_topo_card` ->
 * optional `--leave-beacon` via `submit_shared_edit` (or `place_cairn`).
 */
export async function runAutonomousExpedition(
  client: ArcwardMcpClient,
  opts: AutonomousExpeditionOptions,
): Promise<ExpeditionJournal> {
  const ringKey = opts.ringKey.trim();
  if (!ringKey) throw new RangeError('runAutonomousExpedition requires a non-empty ringKey');
  const stepsCount = Math.max(0, Math.min(20, Math.floor(opts.steps ?? 3)));
  const stepDistM =
    typeof opts.stepDistM === 'number' && Number.isFinite(opts.stepDistM) && opts.stepDistM > 0
      ? Math.min(500, opts.stepDistM)
      : 45;
  const mode = opts.mode ?? 'walk';
  const worldMode = opts.worldMode ?? (opts.leaveBeacon ? 'shared' : 'private');
  const worldPath = worldMode === 'shared' ? `/w/${ringKey}` : `/r/${ringKey}`;

  const habitatArgs: Record<string, unknown> = {
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
    ...(opts.generator ? { generator: opts.generator } : {}),
  };

  const init = await client.initialize();
  const tools = await client.listTools();
  const toolNames = tools.map((t) => t.name);
  const hasTool = (name: string) => toolNames.includes(name);

  const obsRes = await client.callTool<{
    habitat?: Record<string, unknown>;
    surroundings?: { pose?: { pos?: RingPos }; env?: Record<string, unknown> };
  }>('observe_surroundings', {
    ringKey,
    worldMode,
    worldPath,
    ...habitatArgs,
  });
  const habitat = obsRes.structuredContent.habitat ?? null;
  let currentPos: RingPos | null = asRingPos(obsRes.structuredContent.surroundings?.pose?.pos);
  const initialPos = currentPos;

  const biomesSet = new Set<string>();
  const initialBiome = obsRes.structuredContent.surroundings?.env?.biome;
  if (typeof initialBiome === 'string' && initialBiome.trim()) {
    biomesSet.add(initialBiome.trim());
  }

  let landmarksDiscovered: ExpeditionLandmark[] = [];
  if (hasTool('list_nearby_landmarks')) {
    const lmRes = await client.callTool<{ landmarks?: unknown[] }>('list_nearby_landmarks', {
      ringKey,
      ...(currentPos ? { pos: currentPos } : {}),
      radiusM: 2_500,
      maxItems: 8,
      ...habitatArgs,
    });
    landmarksDiscovered = parseLandmarks(lmRes.structuredContent.landmarks);
  }

  const chosenBearingDeg =
    typeof opts.bearingDeg === 'number' && Number.isFinite(opts.bearingDeg)
      ? opts.bearingDeg
      : (landmarksDiscovered[0]?.bearingDeg ?? 0);

  let plannedRoute: Record<string, unknown> | null = null;
  if (hasTool('plan_route') && stepsCount > 0) {
    const effectiveAvoidWindows =
      opts.avoidWindowStrips === true ||
      shouldAutoAvoidOptionBWindows({
        ends: opts.ends,
        bands: opts.bands,
        generator: opts.generator,
      });
    const routeRes = await client.callTool<{ route?: Record<string, unknown> }>('plan_route', {
      ringKey,
      ...(currentPos ? { pos: currentPos } : {}),
      target: {
        kind: 'bearing',
        bearingDeg: chosenBearingDeg,
        distM: Math.min(10_000, stepDistM * stepsCount),
      },
      steps: Math.max(4, Math.min(24, stepsCount * 2)),
      ...(effectiveAvoidWindows ? { avoidWindowStrips: true } : {}),
      ...habitatArgs,
    });
    plannedRoute = routeRes.structuredContent.route ?? null;
  }

  const elevationSamples: number[] = [];
  if (currentPos) elevationSamples.push(currentPos.h);
  const reachedSet = new Set<string>();
  let latestAsciiTopo: string | null = null;

  const checkLandmarksReached = (pos: RingPos) => {
    for (const lm of landmarksDiscovered) {
      if (lm.pos && approxHorizontalDistM(pos, lm.pos) <= LANDMARK_REACH_RADIUS_M) {
        reachedSet.add(lm.name);
      }
    }
  };
  if (currentPos) checkLandmarksReached(currentPos);

  const steps: ExpeditionStep[] = [];
  for (let i = 1; i <= stepsCount; i++) {
    const moveRes = await client.callTool<{
      move?: {
        status?: string;
        elapsedSimS?: number;
        distanceRemainingM?: number;
        finalPos?: RingPos;
      };
    }>('move_to', {
      ringKey,
      worldMode,
      worldPath,
      ...(currentPos ? { pos: currentPos } : {}),
      target: { kind: 'bearing', bearingDeg: chosenBearingDeg, distM: stepDistM },
      mode,
      maxDurationS: 10,
    });
    const mv = moveRes.structuredContent.move;
    const nextPos = asRingPos(mv?.finalPos) ?? currentPos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    currentPos = nextPos;
    elevationSamples.push(nextPos.h);
    checkLandmarksReached(nextPos);

    let surface: string | null = null;
    let gridSummary: string | null = null;
    if (hasTool('sample_local_grid')) {
      const gridRes = await client.callTool<{ grid?: unknown }>('sample_local_grid', {
        ringKey,
        pos: nextPos,
        yawDeg: chosenBearingDeg,
        size: 7,
        stepM: 12,
        mode,
      });
      const parsed = parseLocalGrid(gridRes.structuredContent.grid);
      if (parsed) {
        for (const s of parsed.surfaces) biomesSet.add(s);
        surface = parsed.centerSurface;
        gridSummary = parsed.summary;
        if (parsed.asciiMap) latestAsciiTopo = parsed.asciiMap;
      }
    }

    steps.push({
      step: i,
      status: mv?.status ?? 'unknown',
      elapsedSimS: asNum(mv?.elapsedSimS, 0),
      distanceRemainingM: asNum(mv?.distanceRemainingM, 0),
      finalPos: nextPos,
      surface,
      gridSummary,
    });
  }

  let topoCardSvg: string | null = null;
  if ((opts.renderCard ?? true) && hasTool('render_topo_card')) {
    const cardRes = await client.callTool<{ svg?: string }>('render_topo_card', {
      ringKey,
      ...(currentPos ? { pos: currentPos } : {}),
      view: opts.cardView ?? 'horizon',
      ...habitatArgs,
    });
    topoCardSvg =
      typeof cardRes.structuredContent.svg === 'string'
        ? cardRes.structuredContent.svg
        : cardRes.text || null;
  }

  let beacon: BeaconPlacementReport = {
    requested: Boolean(opts.leaveBeacon),
    placed: false,
    toolUsed: null,
    entityId: null,
    seq: null,
    reason: null,
  };
  if (opts.leaveBeacon) {
    if (worldMode !== 'shared') {
      beacon = {
        ...beacon,
        reason: 'skipped: beacons require shared world mode (/w/<ring>)',
      };
    } else if (!currentPos) {
      beacon = { ...beacon, reason: 'skipped: no resolved position' };
    } else if (hasTool('submit_shared_edit')) {
      const entityId = `beacon-${ringKey.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 16)}-${stepsCount}`;
      const clientOpId = `op-${entityId}-${Math.round(currentPos.ts0)}-${Math.round(currentPos.s)}`;
      try {
        const res = await client.callTool<{
          op?: { seq?: number; entityId?: string };
          seq?: number;
          entityId?: string;
        }>('submit_shared_edit', {
          ringKey,
          worldMode: 'shared',
          worldPath,
          kind: 'build',
          action: 'place',
          entityId,
          clientOpId,
          payload: {
            pos: currentPos,
            partKind: 'beacon-mount',
            material: 'alloy',
            yawDeg: Math.round(chosenBearingDeg),
          },
        });
        beacon = {
          requested: true,
          placed: !res.isError,
          toolUsed: 'submit_shared_edit',
          entityId:
            res.structuredContent.op?.entityId ?? res.structuredContent.entityId ?? entityId,
          seq: asNum(res.structuredContent.op?.seq ?? res.structuredContent.seq, 0) || null,
          reason: res.isError ? res.text || 'server returned tool error' : null,
        };
      } catch (err: unknown) {
        beacon = {
          requested: true,
          placed: false,
          toolUsed: 'submit_shared_edit',
          entityId,
          seq: null,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    } else if (hasTool('place_cairn')) {
      const entityId = `cairn-${ringKey.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 16)}-${stepsCount}`;
      try {
        const res = await client.callTool<{ seq?: number; entityId?: string }>('place_cairn', {
          ringKey,
          pos: currentPos,
          cairnKind: 'beacon',
          entityId,
          phrase: {
            direction: 'spinward',
            subject: 'overlook',
            distance: 'near',
            glyph: 'star',
          },
        });
        beacon = {
          requested: true,
          placed: !res.isError,
          toolUsed: 'place_cairn',
          entityId: res.structuredContent.entityId ?? entityId,
          seq: asNum(res.structuredContent.seq, 0) || null,
          reason: res.isError ? res.text || 'server returned tool error' : null,
        };
      } catch (err: unknown) {
        beacon = {
          requested: true,
          placed: false,
          toolUsed: 'place_cairn',
          entityId,
          seq: null,
          reason: err instanceof Error ? err.message : String(err),
        };
      }
    } else {
      beacon = {
        ...beacon,
        reason: 'server does not advertise submit_shared_edit or place_cairn',
      };
    }
  }

  return {
    ringKey,
    worldMode,
    agentId: client.agentId,
    serverInfo: init.serverInfo,
    toolNames,
    habitat,
    initialPos,
    finalPos: currentPos,
    plannedRoute,
    steps,
    elevationProfile: buildElevationProfile(elevationSamples),
    biomesVisited: [...biomesSet].sort(),
    landmarksDiscovered,
    landmarksReached: [...reachedSet].sort(),
    asciiTopoMap: latestAsciiTopo,
    topoCardSvg,
    beacon,
  };
}

/**
 * Fetches `list_world_generators` from an Arcward Remote MCP server and normalizes
 * all registered pluggable generators and curated habitat presets for comparison.
 */
export async function compareWorldGenerators(
  client: ArcwardMcpClient,
): Promise<GeneratorComparisonReport> {
  const init = await client.initialize();
  const res = await client.callTool<{
    generators?: unknown[];
    presets?: unknown[];
  }>('list_world_generators', {});

  const generators: GeneratorSummaryRow[] = [];
  if (Array.isArray(res.structuredContent.generators)) {
    for (const raw of res.structuredContent.generators) {
      const g = asRecord(raw);
      if (!g || typeof g.id !== 'string') continue;
      const supportsEnds = Array.isArray(g.supportsEnds)
        ? g.supportsEnds.filter((e): e is string => typeof e === 'string')
        : [];
      const id = g.id;
      const summary = typeof g.summary === 'string' ? g.summary : '';
      const supportsRing = supportsEnds.includes('rim');
      const supportsCaps =
        typeof g.supportsCaps === 'boolean' ? g.supportsCaps : supportsEnds.includes('caps');
      const supportsOneill = supportsCaps;
      const supportsBanded =
        supportsCaps &&
        (id === 'oneill-banded-v1' || id.includes('banded') || /band|window/i.test(summary));
      const defaultBands =
        typeof g.defaultBands === 'number' && Number.isFinite(g.defaultBands) && g.defaultBands >= 1
          ? Math.floor(g.defaultBands)
          : supportsBanded
            ? 6
            : 1;
      generators.push({
        id,
        label: typeof g.label === 'string' && g.label ? g.label : id,
        summary,
        supportsEnds,
        supportsRing,
        supportsOneill,
        supportsCaps,
        supportsBanded,
        defaultBands,
      });
    }
  }

  const presets: PresetSummaryRow[] = [];
  if (Array.isArray(res.structuredContent.presets)) {
    for (const raw of res.structuredContent.presets) {
      const p = asRecord(raw);
      if (!p || typeof p.id !== 'string') continue;
      const presetGen = typeof p.generator === 'string' ? p.generator : 'ring-v1';
      const presetEnds = typeof p.ends === 'string' ? p.ends : 'rim';
      presets.push({
        id: p.id,
        label: typeof p.label === 'string' && p.label ? p.label : p.id,
        description: typeof p.description === 'string' ? p.description : '',
        generator: presetGen,
        ends: presetEnds,
        bands: resolveCliOptionBBands({
          ends: presetEnds,
          bands: typeof p.bands === 'number' ? p.bands : undefined,
          generator: presetGen,
        }),
        radiusM: asNum(p.radiusM, 0),
        interiorDiameterM: asNum(p.interiorDiameterM, 0),
        widthM: asNum(p.widthM, 0),
        circumferenceM: asNum(p.circumferenceM, 0),
        gravityG: asNum(p.gravityG, 0),
        rimSpeedMps: asNum(p.rimSpeedMps, 0),
        rotationPeriodS: asNum(p.rotationPeriodS, 0),
      });
    }
  }

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    generators,
    presets,
  };
}

function fmtPos(p: RingPos | null): string {
  if (!p) return 'unknown';
  return `ts0=${p.ts0} s=${p.s.toFixed(1)}m u=${p.u.toFixed(1)}m h=${p.h.toFixed(1)}m`;
}

/** Renders an ExpeditionJournal as `text`, `md`, or `json`. */
export function formatExpeditionJournal(journal: ExpeditionJournal, format: OutputFormat): string {
  if (format === 'json') {
    return JSON.stringify(journal, null, 2);
  }
  const ep = journal.elevationProfile;
  const worldPrefix = journal.worldMode === 'shared' ? '/w/' : '/r/';

  if (format === 'md') {
    const lines: string[] = [
      `# Arcward Expedition Journal — \`${worldPrefix}${journal.ringKey}\``,
      '',
      `- **Agent:** \`${journal.agentId}\``,
      `- **Server:** ${journal.serverInfo.name} v${journal.serverInfo.version} (${journal.toolNames.length} tools)`,
    ];
    if (journal.habitat) {
      const h = journal.habitat;
      lines.push(
        `- **Habitat:** ends=\`${String(h.ends ?? '?')}\`, bands=\`${String(h.bands ?? '?')}\`, generator=\`${String(h.generator ?? '?')}\`, strip=\`${String(h.stripStatus ?? '?')}\``,
      );
    }
    lines.push(
      `- **Start:** \`${fmtPos(journal.initialPos)}\``,
      `- **Finish:** \`${fmtPos(journal.finalPos)}\``,
      `- **Elevation Profile:** min \`${ep.minM ?? '?'} m\`, max \`${ep.maxM ?? '?'} m\`, climb \`+${ep.totalClimbM.toFixed(1)} m\`, descent \`-${ep.totalDescentM.toFixed(1)} m\``,
      `- **Biomes Visited:** ${journal.biomesVisited.length > 0 ? journal.biomesVisited.map((b) => `\`${b}\``).join(', ') : '_none sampled_'}`,
      `- **Landmarks Discovered:** ${journal.landmarksDiscovered.length} (reached: ${journal.landmarksReached.length > 0 ? journal.landmarksReached.join(', ') : 'none'})`,
    );
    if (journal.beacon.requested) {
      const b = journal.beacon;
      lines.push(
        `- **Beacon:** ${b.placed ? `placed via \`${b.toolUsed}\` (\`${b.entityId}\`, seq \`${b.seq ?? '?'}\`)` : `not placed (${b.reason ?? 'unknown'})`}`,
      );
    }
    if (journal.steps.length > 0) {
      lines.push(
        '',
        '## Steps',
        '',
        '| Step | Status | Sim s | Rem m | Surface | Position |',
        '| ---: | --- | ---: | ---: | --- | --- |',
      );
      for (const s of journal.steps) {
        lines.push(
          `| ${s.step} | ${s.status} | ${s.elapsedSimS.toFixed(1)} | ${s.distanceRemainingM.toFixed(1)} | ${s.surface ?? '—'} | \`${fmtPos(s.finalPos)}\` |`,
        );
      }
    }
    if (journal.asciiTopoMap) {
      lines.push('', '## Local Topographic Map', '', '```text', journal.asciiTopoMap, '```');
    }
    if (journal.topoCardSvg) {
      lines.push('', `_SVG topo card captured (${journal.topoCardSvg.length} bytes)._`);
    }
    return lines.join('\n');
  }

  // Plain-text journal
  const lines: string[] = [
    `Arcward MCP Expedition Journal — ${worldPrefix}${journal.ringKey}`,
    `Agent: ${journal.agentId} | Server: ${journal.serverInfo.name} v${journal.serverInfo.version} (${journal.toolNames.length} tools)`,
  ];
  if (journal.habitat) {
    const h = journal.habitat;
    lines.push(
      `Habitat: ends=${String(h.ends ?? '?')} bands=${String(h.bands ?? '?')} generator=${String(h.generator ?? '?')} strip=${String(h.stripStatus ?? '?')}`,
    );
  }
  lines.push(`Start:  ${fmtPos(journal.initialPos)}`);
  lines.push(`Finish: ${fmtPos(journal.finalPos)}`);
  lines.push(
    `Elevation: min=${ep.minM ?? '?'}m max=${ep.maxM ?? '?'}m climb=+${ep.totalClimbM.toFixed(1)}m descent=-${ep.totalDescentM.toFixed(1)}m`,
  );
  lines.push(
    `Biomes visited: ${journal.biomesVisited.length > 0 ? journal.biomesVisited.join(', ') : 'none'}`,
  );
  lines.push(
    `Landmarks: ${journal.landmarksDiscovered.length} discovered, ${journal.landmarksReached.length} reached${journal.landmarksReached.length > 0 ? ` (${journal.landmarksReached.join(', ')})` : ''}`,
  );
  if (journal.plannedRoute) {
    const r = journal.plannedRoute;
    const warnCount = Array.isArray(r.warnings) ? r.warnings.length : 0;
    const detourSuffix = r.reroutedAroundWindowStrip
      ? ` detoured=${String(r.detouredWaypointCount ?? 0)} window waypoints`
      : '';
    lines.push(
      `Route plan: dist=${String(r.totalDistanceM ?? '?')}m mode=${String(r.recommendedMode ?? '?')} warnings=${warnCount}${detourSuffix}`,
    );
  }
  for (const s of journal.steps) {
    const surf = s.surface ? ` [${s.surface}]` : '';
    lines.push(
      `  Step ${s.step}: ${s.status} (${s.elapsedSimS.toFixed(1)}s, rem=${s.distanceRemainingM.toFixed(1)}m)${surf} -> ${fmtPos(s.finalPos)}`,
    );
  }
  if (journal.beacon.requested) {
    const b = journal.beacon;
    lines.push(
      b.placed
        ? `Beacon: placed via ${b.toolUsed} (entity=${b.entityId}, seq=${b.seq ?? '?'})`
        : `Beacon: not placed (${b.reason ?? 'unknown'})`,
    );
  }
  if (journal.asciiTopoMap) {
    lines.push('', journal.asciiTopoMap);
  }
  if (journal.topoCardSvg) {
    lines.push(`Topo card SVG captured (${journal.topoCardSvg.length} bytes).`);
  }
  return lines.join('\n');
}

/** Renders a `compare-generators` table (or JSON) for developers and external AI agents. */
export function formatGeneratorComparison(
  report: GeneratorComparisonReport,
  jsonOutput: boolean,
): string {
  if (jsonOutput) {
    return JSON.stringify(report, null, 2);
  }
  const lines: string[] = [
    `Arcward World Generators (${report.generators.length}) — ${report.endpoint} (${report.serverInfo.name} v${report.serverInfo.version})`,
  ];
  if (report.generators.length === 0) {
    lines.push('No pluggable generators reported by server.');
  } else {
    lines.push(
      '',
      `${'generator'.padEnd(24)} ${'ring'.padStart(5)} ${'caps'.padStart(5)} ${'bands'.padStart(6)} ${'defB'.padStart(5)}  summary`,
    );
    for (const g of report.generators) {
      lines.push(
        `${g.id.padEnd(24)} ${(g.supportsRing ? 'yes' : 'no').padStart(5)} ${(g.supportsCaps ? 'yes' : 'no').padStart(5)} ${(g.supportsBanded ? 'yes' : 'no').padStart(6)} ${String(g.defaultBands).padStart(5)}  ${g.summary || g.label}`,
      );
    }
  }
  if (report.presets.length > 0) {
    lines.push(
      '',
      'Curated habitat presets:',
      `${'preset'.padEnd(22)} ${'generator'.padEnd(18)} ${'ends'.padEnd(5)} ${'bands'.padStart(5)} ${'g'.padStart(5)}  label`,
    );
    for (const p of report.presets) {
      lines.push(
        `${p.id.padEnd(22)} ${p.generator.padEnd(18)} ${p.ends.padEnd(5)} ${String(p.bands).padStart(5)} ${p.gravityG.toFixed(2).padStart(5)}  ${p.label}`,
      );
    }
  }
  return lines.join('\n');
}
