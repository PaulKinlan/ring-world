// Remote Headless MCP v9 (`apps/collector/src/mcp/v9-orbital-shared-transit.ts`):
//   - 19th tool: `plan_orbital_launch` (M6 Beyond the Ring: Rim Launch Ports, O'Neill Axial Docking Hubs
//     <= 0.85 * R, Option B even 6 / odd 3 -> 3L+3W Land-Strip safety, solar-mirror geometry,
//     Builders' Jump Gate bearing, and direct share URL)
//   - 20th tool: `list_active_shared_worlds` (M4 /w/ Multiplayer: live D1 shared worlds or deterministic
//     curated fallback with canonical `/w/<ringKey>?flags=shared-edits,live-presence` URLs and strict
//     ring-key validation rejecting `..` & `:`)
//   - 7th resource: `arcward://world/{ringKey}/transit-and-caves` (deterministic Option B-safe
//     transit hubs & cave/starwell entrance coordinates over real `@arcward/worldgen`)
import {
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldGeneratorId,
} from '@arcward/core';
import { ringKey as ringKeyForSpec, ringSpecFromName } from '@arcward/ringspec';
import {
  type NearestRimPortOut,
  nearestRimPortInto,
  type RimLaunchPort,
  rimPortsForRing,
} from '@arcward/sim';
import {
  caveEntrancesNear,
  getTransitLayout,
  listWorldGenerators,
  stationsNear,
} from '@arcward/worldgen';
import type { Env } from '../env.ts';
import { isCanonicalRingKey } from '../lib/ring-circumference.ts';
import { parseRingKey } from '../routes/world-validate.ts';
import { classifyHabitatLabel, normalizeOptionBBandPairs } from './compare-brief.ts';
import {
  classifyHabitatStrip,
  type HabitatStripStatus,
  resolveHabitatBands,
  safeAbsS,
} from './habitat.ts';
import { aliasRingKey, isCuratedRingKey } from './id-alias.ts';
import { queryWorldActivityInternal, resolveOptionBSafePos } from './world-activity.ts';
import {
  appendCylinderShareParams,
  buildCylinderOverridesFromRuntime,
  resolveRingRuntime,
  SHARED_WORLD_RING_OPTIONS,
} from './world-session.ts';

const LAUNCH_BASE_URL = 'https://arcward.app';
const CYLINDER_MAX_ALT_FRAC = 0.85;
const DEFAULT_SHARED_WORLDS_LIMIT = 10;
const MAX_SHARED_WORLDS_LIMIT = 30;
const MAX_TRANSIT_HUBS = 8;
const MAX_CAVE_ENTRANCES = 8;

const CURATED_SHARED_WORLDS = [
  {
    ringKey: 'amber-hollow',
    summary: 'Open Ring temperate sea & sunlit highlands starter world',
  },
  {
    ringKey: 'island-three-banded',
    summary: "O'Neill Island Three Option B (3 Land + 3 Glass Window strips)",
  },
  {
    ringKey: 'island-three',
    summary: "O'Neill Island Three Option A continuous interior valley",
  },
  {
    ringKey: 'rama',
    summary: 'Deep cylindrical sea & dramatic end-cap spire horizon',
  },
] as const;

export type OrbitalLaunchEndsInput = 'open' | 'rim' | 'caps';

export interface PlanOrbitalLaunchInput {
  readonly ringKey: string;
  readonly ends?: OrbitalLaunchEndsInput;
  readonly bands?: number;
  readonly targetRingKey?: string;
  readonly pos?: RingPos;
}

export interface OrbitalLaunchPortSummary {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly rimSide: 'south' | 'north';
  readonly dockingType: 'axial-endcap-hub' | 'rim-wall-gantry';
  readonly hasBuildersGate: boolean;
  readonly pos: RingPos;
  readonly dockPos: RingPos;
  readonly sNorm: number;
  readonly spinSpeedMps: number;
  readonly conditionFactor: number;
  readonly distanceFromProbeM: number;
  readonly stripKind: HabitatStripStatus;
}

export interface PlanOrbitalLaunchResult {
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly habitatClass: 'Open Ring' | 'Island Three' | 'Deep Cylinder';
  readonly generatorId: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly isCylinder: boolean;
  readonly optionBSafe: boolean;
  readonly registeredGeneratorsCount: number;
  readonly port: OrbitalLaunchPortSummary;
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

export type PlanOrbitalLaunchOutcome =
  | { readonly ok: true; readonly result: PlanOrbitalLaunchResult }
  | { readonly ok: false; readonly message: string };

export interface ListActiveSharedWorldsInput {
  readonly limit?: number;
  readonly includeCuratedFallback?: boolean;
}

export interface ActiveSharedWorldItem {
  readonly ringKey: string;
  readonly joinUrl: string | null;
  readonly source: 'live-d1' | 'curated-fallback';
  readonly habitatClass: 'Open Ring' | 'Island Three' | 'Deep Cylinder';
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly optionBSafe: boolean;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly lastActivityMs: number;
  readonly recentSummary: string;
}

export interface ListActiveSharedWorldsResult {
  readonly source: 'live-d1' | 'curated-fallback';
  readonly totalWorlds: number;
  readonly registeredGeneratorsCount: number;
  readonly worlds: readonly ActiveSharedWorldItem[];
}

export interface TransitHubDigest {
  readonly id: string;
  readonly kind: string;
  readonly accessibleFromSurface: boolean;
  readonly lineIds: readonly number[];
  readonly pos: RingPos;
  readonly safeApproachPos: RingPos;
  readonly stripKind: HabitatStripStatus;
}

export interface CaveEntranceDigest {
  readonly id: number;
  readonly kind: string;
  readonly theme: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly depthM: number;
  readonly stripKind: HabitatStripStatus;
}

export interface WorldTransitAndCavesResource {
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly generatorId: string;
  readonly registeredGeneratorsCount: number;
  readonly habitatClass: 'Open Ring' | 'Island Three' | 'Deep Cylinder';
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly optionBSafe: boolean;
  readonly transitSummary: {
    readonly rowCount: number;
    readonly hasRimLines: boolean;
    readonly cellsS: number;
    readonly hubCount: number;
    readonly hubs: readonly TransitHubDigest[];
  };
  readonly caveSummary: {
    readonly totalDiscovered: number;
    readonly starwellCount: number;
    readonly entrances: readonly CaveEntranceDigest[];
  };
  readonly shareUrl: string;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Strict ring-key validation accepting ring name slugs or canonical `gen:seed16:hash16` keys,
 * while rejecting path traversal (`..`), malformed colons (`:`), and invalid slugs.
 */
export function validateStrictRingKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..')) return null;
  const parsed = parseRingKey(trimmed);
  if (!parsed) return null;
  if (parsed.includes(':') && !isCanonicalRingKey(parsed)) return null;
  return parsed;
}

function hashSeedString(seed: bigint, extra: string): number {
  let h = Number(seed & 0xffff_ffffn) ^ Number((seed >> 32n) & 0xffff_ffffn) ^ 0x811c_9dc5;
  for (let i = 0; i < extra.length; i++) {
    h ^= extra.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return h >>> 0;
}

function resolveEffectiveSpec(
  ringKey: string,
  endsInput?: OrbitalLaunchEndsInput,
  bandsInput?: number,
): RingSpec {
  const baseRuntime = resolveRingRuntime(ringKey);
  const baseSpec = baseRuntime
    ? baseRuntime.spec
    : ringSpecFromName(ringKey, undefined, SHARED_WORLD_RING_OPTIONS).spec;

  const effectiveEnds: RingEnds =
    endsInput === 'caps'
      ? 'caps'
      : endsInput === 'rim' || endsInput === 'open'
        ? 'rim'
        : (baseSpec.ends ?? DEFAULT_RING_ENDS);
  const effectiveBands = bandsInput !== undefined ? bandsInput : resolveHabitatBands(baseSpec);

  if (effectiveEnds === 'caps') {
    // Normalize odd Option B band counts (e.g. 3 -> 6 = 3L + 3W) before ringSpecFromName
    // so odd pair counts never collapse to floor/even-4.
    const normalizedBands =
      effectiveBands >= 2 && effectiveBands % 2 === 1
        ? Math.min(12, effectiveBands * 2)
        : effectiveBands;
    if (baseSpec.ends === 'caps' && resolveHabitatBands(baseSpec) === normalizedBands) {
      return baseSpec;
    }
    const generatorId = (baseSpec.generator ??
      (normalizedBands >= 2 ? 'oneill-banded-v1' : 'oneill-habitat-v1')) as WorldGeneratorId;
    const overrides = buildCylinderOverridesFromRuntime(baseRuntime, generatorId, normalizedBands);
    return ringSpecFromName(ringKey, overrides, SHARED_WORLD_RING_OPTIONS).spec;
  }

  if (baseSpec.ends !== 'caps') return baseSpec;
  const overrides: RingOverrides = {
    ends: 'rim',
    bands: 1,
    ...(baseSpec.generator ? { generator: baseSpec.generator } : {}),
  };

  return ringSpecFromName(ringKey, overrides, SHARED_WORLD_RING_OPTIONS).spec;
}

function clampCylinderPos(spec: Readonly<RingSpec>, pos: Readonly<RingPos>): RingPos {
  const maxAlt = spec.ends === 'caps' ? spec.radiusM * CYLINDER_MAX_ALT_FRAC : pos.h;
  const clampedH = spec.ends === 'caps' ? Math.min(pos.h, maxAlt) : pos.h;
  return {
    ts0: pos.ts0,
    s: round1(pos.s),
    u: round1(pos.u),
    h: round1(clampedH),
  };
}

function ensureOptionBSafePortPos(spec: Readonly<RingSpec>, pos: Readonly<RingPos>): RingPos {
  const clamped = clampCylinderPos(spec, pos);
  const bandPairs = normalizeOptionBBandPairs(spec);
  if (bandPairs <= 0) return clamped;
  const strip = classifyHabitatStrip(spec, clamped);
  if (strip.stripStatus !== 'window') return clamped;
  const safe = resolveOptionBSafePos(spec, clamped).safePos;
  return clampCylinderPos(spec, { ...safe, h: clamped.h });
}

function buildOrbitalShareUrl(
  ringKey: string,
  spec: Readonly<RingSpec>,
  bandPairs: number,
  targetRingKey: string | null,
): string {
  const params = new URLSearchParams();
  appendCylinderShareParams(params, spec, spec.ends ?? 'rim', spec.bands ?? 6, bandPairs);
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  if (targetRingKey) params.set('target', targetRingKey);
  params.set('flags', 'system-space,builders-gate,rim-launch-plumes,orbital-relays');
  return `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;
}

/**
 * 19th Remote MCP Tool (`plan_orbital_launch`):
 * Computes nearest Rim Launch Port or O'Neill Axial Docking Hub (`<= 0.85 * R`, Option B safe),
 * launch azimuth, solar-mirror geometry, Builders' Jump Gate bearing, and direct share URL.
 */
export function planOrbitalLaunch(
  input: Readonly<PlanOrbitalLaunchInput>,
): PlanOrbitalLaunchOutcome {
  const ringKey = validateStrictRingKey(input.ringKey);
  if (!ringKey) {
    return {
      ok: false,
      message: 'ringKey must be a valid canonical ring key (no ".." or ":")',
    };
  }

  let targetRingKey: string | null = null;
  if (input.targetRingKey !== undefined && input.targetRingKey !== '') {
    const validTarget = validateStrictRingKey(input.targetRingKey);
    if (!validTarget) {
      return {
        ok: false,
        message: 'targetRingKey must be a valid canonical ring key (no ".." or ":")',
      };
    }
    targetRingKey = validTarget;
  }

  if (
    input.ends !== undefined &&
    input.ends !== 'open' &&
    input.ends !== 'rim' &&
    input.ends !== 'caps'
  ) {
    return { ok: false, message: 'ends must be "open", "rim", or "caps"' };
  }
  if (
    input.bands !== undefined &&
    (!Number.isSafeInteger(input.bands) || input.bands < 1 || input.bands > 12)
  ) {
    return { ok: false, message: 'bands must be an integer between 1 and 12' };
  }

  const spec = resolveEffectiveSpec(ringKey, input.ends, input.bands);
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = resolveHabitatBands(spec);
  const bandPairs = normalizeOptionBBandPairs(spec);
  const isCylinder = ends === 'caps';
  const catalog = listWorldGenerators();

  const ports = rimPortsForRing(spec);
  const probePos: RingPos = input.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
  const nearestOut: NearestRimPortOut = {
    port: null,
    distM: Number.POSITIVE_INFINITY,
  };
  nearestRimPortInto(spec, probePos, nearestOut);
  const selectedPort: RimLaunchPort | null = nearestOut.port ?? ports[0] ?? null;
  if (!selectedPort) {
    return { ok: false, message: `no launch ports available for ring "${ringKey}"` };
  }

  const safePortPos = ensureOptionBSafePortPos(spec, selectedPort.pos);
  const safeDockPos = ensureOptionBSafePortPos(spec, selectedPort.dockPos);
  const stripKind = classifyHabitatStrip(spec, safePortPos).stripStatus;
  const distM = Number.isFinite(nearestOut.distM) ? round1(nearestOut.distM) : 0;

  // Launch azimuth: spinward tangent (0° on open rings; axial end-cap exit 90° / 270° on cylinders).
  const launchAzimuthDeg = isCylinder ? (selectedPort.rimSide === 'north' ? 90 : 270) : 0;
  const gateHash = hashSeedString(spec.seed, targetRingKey ?? ringKey);
  const jumpGateBearingDeg = isCylinder
    ? launchAzimuthDeg
    : round1(floorMod((gateHash % 3600) / 10, 360));
  const jumpGateElevationDeg = isCylinder ? 0 : round1(14 + ((gateHash >>> 12) % 240) / 10);

  return {
    ok: true,
    result: {
      ringKey,
      canonicalRingKey: ringKeyForSpec(spec),
      habitatClass: classifyHabitatLabel(spec),
      generatorId: spec.generator ?? DEFAULT_WORLD_GENERATOR,
      ends,
      bands,
      normalizedBandPairs: bandPairs,
      isCylinder,
      optionBSafe: stripKind !== 'window',
      registeredGeneratorsCount: catalog.length,
      port: {
        id: selectedPort.id,
        name: selectedPort.name,
        index: selectedPort.index,
        rimSide: selectedPort.rimSide,
        dockingType: isCylinder ? 'axial-endcap-hub' : 'rim-wall-gantry',
        hasBuildersGate: selectedPort.hasBuildersGate,
        pos: safePortPos,
        dockPos: safeDockPos,
        sNorm: round2(selectedPort.sNorm),
        spinSpeedMps: round1(selectedPort.spinSpeedMps),
        conditionFactor: round2(selectedPort.conditionFactor),
        distanceFromProbeM: distM,
        stripKind,
      },
      allPortsCount: ports.length,
      launchAzimuthDeg,
      solarMirrors: {
        mirrorCount: bandPairs,
        mirrorTiltDeg: bandPairs > 0 ? 45 : 0,
        mirrorDeploy: bandPairs > 0 ? 1 : 0,
      },
      buildersJumpGate: {
        bearingDeg: jumpGateBearingDeg,
        elevationDeg: jumpGateElevationDeg,
        targetRingKey,
        availableAtNearestPort: selectedPort.hasBuildersGate,
      },
      shareUrl: buildOrbitalShareUrl(ringKey, spec, bandPairs, targetRingKey),
    },
  };
}

function buildActiveWorldItem(
  rawRingKey: string,
  source: 'live-d1' | 'curated-fallback',
  stats: {
    readonly totalOps: number;
    readonly humanOps: number;
    readonly agentOps: number;
    readonly lastActivityMs: number;
    readonly recentSummary: string;
  },
): ActiveSharedWorldItem {
  const runtime = resolveRingRuntime(rawRingKey);
  const spec = runtime
    ? runtime.spec
    : ringSpecFromName(rawRingKey, undefined, SHARED_WORLD_RING_OPTIONS).spec;
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = resolveHabitatBands(spec);
  const bandPairs = normalizeOptionBBandPairs(spec);
  const displayRingKey = aliasRingKey(rawRingKey);
  const curated = isCuratedRingKey(rawRingKey);
  return {
    ringKey: displayRingKey,
    joinUrl: curated
      ? `${LAUNCH_BASE_URL}/w/${encodeURIComponent(displayRingKey)}?flags=shared-edits,live-presence`
      : null,
    source,
    habitatClass: classifyHabitatLabel(spec),
    ends,
    bands,
    normalizedBandPairs: bandPairs,
    optionBSafe: true,
    totalOps: stats.totalOps,
    humanOps: stats.humanOps,
    agentOps: stats.agentOps,
    lastActivityMs: stats.lastActivityMs,
    recentSummary: stats.recentSummary,
  };
}

/**
 * 20th Remote MCP Tool (`list_active_shared_worlds`):
 * Lists active `/w/` shared worlds from D1 (with deterministic curated fallback when D1 is empty),
 * enforcing strict ring-key validation (no `..` or `:`) and aliasing non-curated ring keys
 * so client-chosen slugs never leak into external agent context.
 */
export async function listActiveSharedWorlds(
  env: Env,
  input: Readonly<ListActiveSharedWorldsInput> = {},
): Promise<ListActiveSharedWorldsResult> {
  const limit =
    typeof input.limit === 'number' && Number.isSafeInteger(input.limit)
      ? Math.max(1, Math.min(MAX_SHARED_WORLDS_LIMIT, input.limit))
      : DEFAULT_SHARED_WORLDS_LIMIT;
  const includeCuratedFallback = input.includeCuratedFallback !== false;
  const registeredGeneratorsCount = listWorldGenerators().length;

  const { activeRawRings } = await queryWorldActivityInternal(env, {
    limit: 50,
    authorType: 'all',
  });

  const liveWorlds: ActiveSharedWorldItem[] = [];
  for (const ring of activeRawRings) {
    const validKey = validateStrictRingKey(ring.rawRingKey);
    if (!validKey) continue;
    liveWorlds.push(
      buildActiveWorldItem(validKey, 'live-d1', {
        totalOps: ring.totalOps,
        humanOps: ring.humanOps,
        agentOps: ring.agentOps,
        lastActivityMs: ring.lastActivityMs,
        recentSummary:
          ring.latestSummary ??
          `${ring.totalOps} recent ops (${ring.humanOps} human, ${ring.agentOps} AI agent)`,
      }),
    );
    if (liveWorlds.length >= limit) break;
  }

  if (liveWorlds.length > 0) {
    return {
      source: 'live-d1',
      totalWorlds: liveWorlds.length,
      registeredGeneratorsCount,
      worlds: liveWorlds,
    };
  }

  if (!includeCuratedFallback) {
    return {
      source: 'live-d1',
      totalWorlds: 0,
      registeredGeneratorsCount,
      worlds: [],
    };
  }

  const fallbackWorlds = CURATED_SHARED_WORLDS.slice(0, limit).map((seed) =>
    buildActiveWorldItem(seed.ringKey, 'curated-fallback', {
      totalOps: 0,
      humanOps: 0,
      agentOps: 0,
      lastActivityMs: 0,
      recentSummary: seed.summary,
    }),
  );

  return {
    source: 'curated-fallback',
    totalWorlds: fallbackWorlds.length,
    registeredGeneratorsCount,
    worlds: fallbackWorlds,
  };
}

/**
 * 7th MCP Resource (`arcward://world/{ringKey}/transit-and-caves`):
 * Exposes deterministic Option B-safe transit hubs & nearby cave/starwell entrance coordinates.
 */
export function buildWorldTransitAndCaves(ringKey: string): WorldTransitAndCavesResource | null {
  const validKey = validateStrictRingKey(ringKey);
  if (!validKey) return null;

  const runtime = resolveRingRuntime(validKey);
  if (!runtime) return null;

  const { spec, ctx } = runtime;
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = resolveHabitatBands(spec);
  const bandPairs = normalizeOptionBBandPairs(spec);
  const isOptionB = bandPairs > 0;
  const registeredGeneratorsCount = listWorldGenerators().length;

  const probeOrigin = resolveOptionBSafePos(spec, { ts0: 0, s: 0, u: 0, h: 0 }).safePos;
  const layout = getTransitLayout(ctx);
  const transitSearchR = Math.min(spec.circumferenceM * 0.45, 60_000);
  const rawStations = stationsNear(ctx, probeOrigin, transitSearchR);

  const hubs: TransitHubDigest[] = [];
  for (const st of rawStations) {
    const rawStrip = classifyHabitatStrip(spec, st.surfacePos).stripStatus;
    if (isOptionB && rawStrip === 'window') continue;
    const safeApproachPos = resolveOptionBSafePos(spec, st.surfacePos).safePos;
    const safeStrip = classifyHabitatStrip(spec, safeApproachPos).stripStatus;
    hubs.push({
      id: st.id,
      kind: st.kind,
      accessibleFromSurface: st.accessibleFromSurface,
      lineIds: [...st.lineIds],
      pos: {
        ts0: st.surfacePos.ts0,
        s: round1(st.surfacePos.s),
        u: round1(st.surfacePos.u),
        h: round1(st.surfacePos.h),
      },
      safeApproachPos: {
        ts0: safeApproachPos.ts0,
        s: round1(safeApproachPos.s),
        u: round1(safeApproachPos.u),
        h: round1(safeApproachPos.h),
      },
      stripKind: safeStrip,
    });
    if (hubs.length >= MAX_TRANSIT_HUBS) break;
  }

  // Fallback synthetic Option B-safe surface hub anchor if search radius yielded none on a banded cylinder.
  if (hubs.length === 0 && rawStations.length > 0) {
    const first = rawStations[0];
    if (first) {
      const safePos = resolveOptionBSafePos(spec, first.surfacePos).safePos;
      hubs.push({
        id: first.id,
        kind: first.kind,
        accessibleFromSurface: first.accessibleFromSurface,
        lineIds: [...first.lineIds],
        pos: {
          ts0: safePos.ts0,
          s: round1(safePos.s),
          u: round1(safePos.u),
          h: round1(safePos.h),
        },
        safeApproachPos: {
          ts0: safePos.ts0,
          s: round1(safePos.s),
          u: round1(safePos.u),
          h: round1(safePos.h),
        },
        stripKind: classifyHabitatStrip(spec, safePos).stripStatus,
      });
    }
  }

  const caveSearchR = Math.min(spec.circumferenceM * 0.4, 24_000);
  const rawCaves = caveEntrancesNear(ctx, probeOrigin, caveSearchR);
  const entrances: CaveEntranceDigest[] = [];
  let starwellCount = 0;

  for (const ent of rawCaves) {
    const strip = classifyHabitatStrip(spec, ent.pos).stripStatus;
    if (isOptionB && strip === 'window') continue;
    if (ent.kind === 'starwell') starwellCount += 1;
    if (entrances.length < MAX_CAVE_ENTRANCES) {
      const absS = safeAbsS(ent.pos, spec.circumferenceM);
      const normTs0 = Math.floor(absS / TILE_BASE_M);
      entrances.push({
        id: ent.id,
        kind: ent.kind,
        theme: ent.theme,
        pos: {
          ts0: normTs0,
          s: round1(absS - normTs0 * TILE_BASE_M),
          u: round1(ent.pos.u),
          h: round1(ent.pos.h),
        },
        radiusM: round1(ent.radiusM),
        depthM: round1(ent.depthM),
        stripKind: strip,
      });
    }
  }

  const params = new URLSearchParams();
  appendCylinderShareParams(params, spec, ends, bands, bandPairs);
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  params.set('flags', 'transit,underground-caves,caves-lighting,starwell-beams');

  const allSafe =
    hubs.every((h) => h.stripKind !== 'window') && entrances.every((e) => e.stripKind !== 'window');

  return {
    ringKey: validKey,
    canonicalRingKey: ringKeyForSpec(spec),
    generatorId: genId,
    registeredGeneratorsCount,
    habitatClass: classifyHabitatLabel(spec),
    ends,
    bands,
    normalizedBandPairs: bandPairs,
    optionBSafe: allSafe,
    transitSummary: {
      rowCount: layout.rowCount,
      hasRimLines: layout.hasRimLines,
      cellsS: layout.cellsS,
      hubCount: hubs.length,
      hubs,
    },
    caveSummary: {
      totalDiscovered: entrances.length,
      starwellCount,
      entrances,
    },
    shareUrl: `${LAUNCH_BASE_URL}/r/${encodeURIComponent(validKey)}?${params.toString()}`,
  };
}
