// WebMCP v8 pure-CPU M6 Orbital Launch Planner (`arcward_plan_orbital_launch`, 19th tool)
// and M3/M4 Transit Hubs & Cave/Starwell Explorer (`arcward_get_transit_and_caves`, 20th tool).
// Uses real `@arcward/sim` `rimPortsForRing`/`nearestRimPortInto` and `@arcward/worldgen`
// `getTransitLayout`/`stationsNear`/`caveEntrancesNear` with O'Neill Option B even (6) & odd (3)
// -> 3L+3W Land-Strip safety and <= 0.85 * R cylinder altitude clamping.
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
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
  type RingContext,
  stationsNear,
} from '@arcward/worldgen';
import { classifyWebMcpHabitatStrip, safeWebMcpAbsS } from './habitat.ts';
import { normalizeOptionBStrips, resolveWebMcpHabitatClass } from './navigation-v4.ts';
import type {
  WebMcpCaveEntranceDigest,
  WebMcpOrbitalLaunchResponse,
  WebMcpTransitAndCavesResponse,
  WebMcpTransitHubDigest,
} from './types.ts';

const LAUNCH_BASE_URL = 'https://arcward.app';
const CYLINDER_MAX_ALT_FRAC = 0.85;
const STRICT_RING_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export const WEBMCP_DEFAULT_TRANSIT_RADIUS_M = 40_000;
export const WEBMCP_MIN_TRANSIT_RADIUS_M = 1_000;
export const WEBMCP_MAX_TRANSIT_RADIUS_M = 60_000;
export const WEBMCP_MAX_HUBS = 8;
export const WEBMCP_MAX_CAVES = 8;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function posFromAbsS(spec: Readonly<RingSpec>, absS: number, u: number, h: number): RingPos {
  const wrapped = floorMod(absS, spec.circumferenceM);
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const s = wrapped - ts0 * TILE_BASE_M;
  return { ts0, s: round1(s), u: round1(u), h: round1(h) };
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

function snapOffOptionBWindow(spec: Readonly<RingSpec>, pos: Readonly<RingPos>): RingPos {
  const clamped = clampCylinderPos(spec, pos);
  const strips = normalizeOptionBStrips(spec);
  if (strips.windowStripCount <= 0 || strips.stripCount <= 0) return clamped;
  const status = classifyWebMcpHabitatStrip(spec, clamped);
  if (status.stripStatus !== 'window') return clamped;
  const stripWidthM = spec.circumferenceM / Math.max(1, strips.stripCount);
  const absS = safeWebMcpAbsS(clamped, spec.circumferenceM);
  const rawIndex = Math.floor(absS / stripWidthM);
  const targetLandIndex = floorMod(rawIndex - 1, strips.stripCount);
  const safeAbsS = (targetLandIndex + 0.5) * stripWidthM;
  return posFromAbsS(spec, safeAbsS, clamped.u, clamped.h);
}

function validateStrictTargetRingKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes(':')) return null;
  if (!STRICT_RING_KEY_RE.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function hashSeedString(seed: bigint, extra: string): number {
  let h = Number(seed & 0xffff_ffffn) ^ Number((seed >> 32n) & 0xffff_ffffn) ^ 0x811c_9dc5;
  for (let i = 0; i < extra.length; i++) {
    h ^= extra.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193);
  }
  return h >>> 0;
}

export interface PlanWebMcpOrbitalLaunchInput {
  readonly targetRingKey?: string;
}

export type PlanWebMcpOrbitalLaunchOutcome =
  | { readonly ok: true; readonly response: WebMcpOrbitalLaunchResponse }
  | { readonly ok: false; readonly error: string };

/**
 * 19th WebMCP Tool (`arcward_plan_orbital_launch`):
 * Computes nearest Rim Launch Port or O'Neill Axial Docking Hub (`<= 0.85 * R`, Option B safe),
 * launch azimuth, solar-mirror geometry, Builders' Jump Gate bearing, and direct share URL.
 */
export function planWebMcpOrbitalLaunch(
  spec: Readonly<RingSpec>,
  ringKey: string,
  currentPos: Readonly<RingPos>,
  input: Readonly<PlanWebMcpOrbitalLaunchInput> = {},
): PlanWebMcpOrbitalLaunchOutcome {
  let targetRingKey: string | null = null;
  if (input.targetRingKey !== undefined && input.targetRingKey !== '') {
    const valid = validateStrictTargetRingKey(input.targetRingKey);
    if (!valid) {
      return {
        ok: false,
        error: 'targetRingKey must be a valid canonical ring key (no ".." or ":")',
      };
    }
    targetRingKey = valid;
  }

  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = spec.bands ?? DEFAULT_RING_BANDS;
  const strips = normalizeOptionBStrips(spec);
  const bandPairs = strips.windowStripCount > 0 ? strips.landStripCount : 0;
  const isCylinder = ends === 'caps';
  const safeRing = ringKey.trim() || spec.name;
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const catalog = listWorldGenerators();

  const ports = rimPortsForRing(spec);
  const nearestOut: NearestRimPortOut = {
    port: null,
    distM: Number.POSITIVE_INFINITY,
  };
  nearestRimPortInto(spec, currentPos, nearestOut);
  const selectedPort: RimLaunchPort | null = nearestOut.port ?? ports[0] ?? null;
  if (!selectedPort) {
    return { ok: false, error: `No orbital launch ports available for "${safeRing}".` };
  }

  const safePortPos = snapOffOptionBWindow(spec, selectedPort.pos);
  const safeDockPos = snapOffOptionBWindow(spec, selectedPort.dockPos);
  const stripKind = classifyWebMcpHabitatStrip(spec, safePortPos).stripStatus;
  const distM = Number.isFinite(nearestOut.distM) ? round1(nearestOut.distM) : 0;

  const launchAzimuthDeg = isCylinder ? (selectedPort.rimSide === 'north' ? 90 : 270) : 0;
  const gateHash = hashSeedString(spec.seed, targetRingKey ?? safeRing);
  const jumpGateBearingDeg = isCylinder
    ? launchAzimuthDeg
    : round1(floorMod((gateHash % 3600) / 10, 360));
  const jumpGateElevationDeg = isCylinder ? 0 : round1(14 + ((gateHash >>> 12) % 240) / 10);

  const params = new URLSearchParams();
  if (isCylinder) {
    params.set('ends', 'caps');
    params.set('cylinder', bandPairs > 0 ? 'island-three-banded' : 'island-three');
    if (bandPairs > 0) params.set('bands', String(bands));
  }
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  if (targetRingKey) params.set('target', targetRingKey);
  params.set('flags', 'system-space,builders-gate,rim-launch-plumes,orbital-relays');

  return {
    ok: true,
    response: {
      ringKey: safeRing,
      habitatClass: resolveWebMcpHabitatClass(spec),
      generatorId: genId,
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
      shareUrl: `${LAUNCH_BASE_URL}/r/${encodeURIComponent(safeRing)}?${params.toString()}`,
    },
  };
}

export interface QueryWebMcpTransitAndCavesInput {
  readonly radiusM?: number;
  readonly maxHubs?: number;
  readonly maxCaves?: number;
  readonly jumpToHubIndex?: number;
}

export interface FoundWebMcpTransitAndCaves {
  readonly response: WebMcpTransitAndCavesResponse;
  readonly jumpTarget?: {
    readonly pos: RingPos;
    readonly look: readonly [number, number];
  };
}

export type QueryWebMcpTransitAndCavesOutcome =
  | { readonly ok: true; readonly found: FoundWebMcpTransitAndCaves }
  | { readonly ok: false; readonly error: string };

/**
 * 20th WebMCP Tool (`arcward_get_transit_and_caves`):
 * Queries nearby Option B-safe Rim/Tube transit hubs & natural cave/starwell entrances
 * on the active ring, with optional `jumpToHubIndex` (1-based) camera teleport target.
 */
export function queryWebMcpTransitAndCaves(
  spec: Readonly<RingSpec>,
  ctx: RingContext,
  ringKey: string,
  currentPos: Readonly<RingPos>,
  input: Readonly<QueryWebMcpTransitAndCavesInput> = {},
): QueryWebMcpTransitAndCavesOutcome {
  const radiusM = input.radiusM ?? WEBMCP_DEFAULT_TRANSIT_RADIUS_M;
  if (
    typeof radiusM !== 'number' ||
    !Number.isFinite(radiusM) ||
    radiusM < WEBMCP_MIN_TRANSIT_RADIUS_M ||
    radiusM > WEBMCP_MAX_TRANSIT_RADIUS_M
  ) {
    return {
      ok: false,
      error: `radiusM must be between ${WEBMCP_MIN_TRANSIT_RADIUS_M} and ${WEBMCP_MAX_TRANSIT_RADIUS_M}.`,
    };
  }

  const maxHubs = input.maxHubs ?? WEBMCP_MAX_HUBS;
  if (!Number.isSafeInteger(maxHubs) || maxHubs < 1 || maxHubs > WEBMCP_MAX_HUBS) {
    return { ok: false, error: `maxHubs must be an integer between 1 and ${WEBMCP_MAX_HUBS}.` };
  }

  const maxCaves = input.maxCaves ?? WEBMCP_MAX_CAVES;
  if (!Number.isSafeInteger(maxCaves) || maxCaves < 1 || maxCaves > WEBMCP_MAX_CAVES) {
    return { ok: false, error: `maxCaves must be an integer between 1 and ${WEBMCP_MAX_CAVES}.` };
  }

  if (input.jumpToHubIndex !== undefined) {
    if (
      !Number.isSafeInteger(input.jumpToHubIndex) ||
      input.jumpToHubIndex < 1 ||
      input.jumpToHubIndex > maxHubs
    ) {
      return {
        ok: false,
        error: `jumpToHubIndex must be an integer between 1 and ${maxHubs}.`,
      };
    }
  }

  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = spec.bands ?? DEFAULT_RING_BANDS;
  const strips = normalizeOptionBStrips(spec);
  const bandPairs = strips.windowStripCount > 0 ? strips.landStripCount : 0;
  const isOptionB = strips.windowStripCount > 0;
  const safeRing = ringKey.trim() || spec.name;
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const catalog = listWorldGenerators();

  const safeProbe = snapOffOptionBWindow(spec, currentPos);
  const layout = getTransitLayout(ctx);
  const transitSearchR = Math.min(spec.circumferenceM * 0.45, radiusM);
  const rawStations = stationsNear(ctx, safeProbe, transitSearchR);

  const hubs: WebMcpTransitHubDigest[] = [];
  for (const st of rawStations) {
    const rawStrip = classifyWebMcpHabitatStrip(spec, st.surfacePos).stripStatus;
    if (isOptionB && rawStrip === 'window') continue;
    const safeApproachPos = snapOffOptionBWindow(spec, st.surfacePos);
    const safeStrip = classifyWebMcpHabitatStrip(spec, safeApproachPos).stripStatus;
    hubs.push({
      index: hubs.length + 1,
      id: st.id,
      kind: st.kind,
      accessibleFromSurface: st.accessibleFromSurface,
      lineIds: [...st.lineIds],
      pos: clampCylinderPos(spec, st.surfacePos),
      safeApproachPos,
      stripKind: safeStrip,
    });
    if (hubs.length >= maxHubs) break;
  }

  if (hubs.length === 0 && rawStations.length > 0) {
    const first = rawStations[0];
    if (first) {
      const safeApproachPos = snapOffOptionBWindow(spec, first.surfacePos);
      hubs.push({
        index: 1,
        id: first.id,
        kind: first.kind,
        accessibleFromSurface: first.accessibleFromSurface,
        lineIds: [...first.lineIds],
        pos: safeApproachPos,
        safeApproachPos,
        stripKind: classifyWebMcpHabitatStrip(spec, safeApproachPos).stripStatus,
      });
    }
  }

  const caveSearchR = Math.min(spec.circumferenceM * 0.4, Math.min(radiusM, 24_000));
  const rawCaves = caveEntrancesNear(ctx, safeProbe, caveSearchR);
  const entrances: WebMcpCaveEntranceDigest[] = [];
  let starwellCount = 0;

  for (const ent of rawCaves) {
    const strip = classifyWebMcpHabitatStrip(spec, ent.pos).stripStatus;
    if (isOptionB && strip === 'window') continue;
    if (ent.kind === 'starwell') starwellCount += 1;
    if (entrances.length < maxCaves) {
      const absS = safeWebMcpAbsS(ent.pos, spec.circumferenceM);
      const normTs0 = Math.floor(absS / TILE_BASE_M);
      entrances.push({
        id: ent.id,
        kind: ent.kind,
        theme: ent.theme,
        pos: clampCylinderPos(spec, {
          ts0: normTs0,
          s: round1(absS - normTs0 * TILE_BASE_M),
          u: round1(ent.pos.u),
          h: round1(ent.pos.h),
        }),
        radiusM: round1(ent.radiusM),
        depthM: round1(ent.depthM),
        stripKind: strip,
      });
    }
  }

  let jumpTarget: { readonly pos: RingPos; readonly look: readonly [number, number] } | undefined;
  let jumpedToHubIndex: number | null = null;
  if (input.jumpToHubIndex !== undefined) {
    const chosen = hubs[input.jumpToHubIndex - 1];
    if (!chosen) {
      return {
        ok: false,
        error: `jumpToHubIndex ${input.jumpToHubIndex} is out of range for ${hubs.length} discovered transit hub(s).`,
      };
    }
    const perchAlt =
      ends === 'caps'
        ? Math.min(chosen.safeApproachPos.h + 45, spec.radiusM * CYLINDER_MAX_ALT_FRAC)
        : chosen.safeApproachPos.h + 45;
    jumpTarget = {
      pos: { ...chosen.safeApproachPos, h: round1(perchAlt) },
      look: [0, -14],
    };
    jumpedToHubIndex = chosen.index;
  }

  const params = new URLSearchParams();
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('cylinder', bandPairs > 0 ? 'island-three-banded' : 'island-three');
    if (bandPairs > 0) params.set('bands', String(bands));
  }
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  params.set('flags', 'transit,underground-caves,caves-lighting,starwell-beams');

  const allSafe =
    hubs.every((h) => h.stripKind !== 'window') && entrances.every((e) => e.stripKind !== 'window');

  return {
    ok: true,
    found: {
      response: {
        ringKey: safeRing,
        habitatClass: resolveWebMcpHabitatClass(spec),
        generatorId: genId,
        registeredGeneratorsCount: catalog.length,
        ends,
        bands,
        normalizedBandPairs: bandPairs,
        optionBSafe: allSafe,
        jumpedToHubIndex,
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
        shareUrl: `${LAUNCH_BASE_URL}/r/${encodeURIComponent(safeRing)}?${params.toString()}`,
      },
      ...(jumpTarget ? { jumpTarget } : {}),
    },
  };
}
