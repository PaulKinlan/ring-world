// WebMCP v6 pure helper for the 16th in-browser agent tool (`arcward_plan_scenic_circuit`).
// Deterministically builds a wrap-safe multi-waypoint scenic circuit on the live active world
// (all 18+ registered @arcward/worldgen generators), normalizing Option B even `6` & odd `3`
// bands -> `3L+3W` so stops sit strictly on Land Strips, with ocean-surface floor and
// closed O'Neill cylinder `<= 0.85 * R` ceiling guards. Zero DOM / WebGPU dependencies.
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
import { listWorldGenerators } from '@arcward/worldgen';
import { classifyWebMcpHabitatStrip, safeWebMcpAbsS } from './habitat.ts';
import { normalizeOptionBStrips, resolveWebMcpHabitatClass } from './navigation-v4.ts';
import type {
  WebMcpScenicCircuitMode,
  WebMcpScenicCircuitResponse,
  WebMcpScenicCircuitWaypoint,
} from './types.ts';

export const WEBMCP_MIN_CIRCUIT_STOPS = 3;
export const WEBMCP_MAX_CIRCUIT_STOPS = 6;
export const WEBMCP_DEFAULT_CIRCUIT_STOPS = 4;

const LAUNCH_BASE_URL = 'https://arcward.app';
const CRUISE_SPEED_MPS: Record<WebMcpScenicCircuitMode, number> = {
  walk: 6.5,
  soar: 38,
  fly: 95,
};
const TARGET_AGL_M: Record<WebMcpScenicCircuitMode, number> = {
  walk: 2,
  soar: 180,
  fly: 320,
};

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function shortestWrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return toS - fromS;
  let d = floorMod(toS - fromS, circumferenceM);
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  return d;
}

function posFromAbsS(spec: Readonly<RingSpec>, absS: number, u: number, h: number): RingPos {
  const safeC = Math.max(TILE_BASE_M, spec.circumferenceM);
  const tilesPerRing = Math.max(1, Math.floor(safeC / TILE_BASE_M));
  const wrapped = floorMod(absS, safeC);
  const rawTile = Math.floor(wrapped / TILE_BASE_M);
  const ts0 = floorMod(rawTile, tilesPerRing);
  const s = round1(wrapped - rawTile * TILE_BASE_M);
  return { ts0, s, u: round1(u), h: round1(h) };
}

function snapOffOptionBWindow(spec: Readonly<RingSpec>, pos: Readonly<RingPos>): RingPos {
  const classified = classifyWebMcpHabitatStrip(spec, pos);
  if (classified.stripStatus !== 'window') {
    return { ts0: pos.ts0, s: round1(pos.s), u: round1(pos.u), h: round1(pos.h) };
  }
  const strips = normalizeOptionBStrips(spec);
  const stripWidthM = spec.circumferenceM / Math.max(1, strips.stripCount);
  const absS = safeWebMcpAbsS(pos, spec.circumferenceM);
  const rawIndex = Math.floor(absS / stripWidthM);
  const targetLandIndex = floorMod(rawIndex - 1, strips.stripCount);
  const safeAbsS = (targetLandIndex + 0.5) * stripWidthM;
  return posFromAbsS(spec, safeAbsS, pos.u, pos.h);
}

function classifyScenicFeature(
  groundM: number,
  isCylinder: boolean,
): { readonly feature: string; readonly labelPrefix: string } {
  if (groundM <= 0) {
    return {
      feature: isCylinder ? 'axial-basin' : 'coastal-sea',
      labelPrefix: isCylinder ? 'Axial Sea Basin' : 'Ring Sea Overflight',
    };
  }
  if (groundM >= 450) return { feature: 'high-ridge', labelPrefix: 'High Summit Ridge' };
  if (groundM >= 140) return { feature: 'highland-overlook', labelPrefix: 'Highland Overlook' };
  if (groundM >= 25) return { feature: 'valley-terrace', labelPrefix: 'Sunlit Valley Terrace' };
  return { feature: 'shoreline-plain', labelPrefix: 'Shoreline Plain' };
}

function buildShareUrl(ringKey: string, genId: string, ends: RingEnds, bands: number): string {
  const flags = ['living-explore', ...(ends === 'caps' ? ['oneill-cylinder'] : [])];
  const params = new URLSearchParams();
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('cylinder', bands >= 2 ? 'island-three-banded' : 'island-three');
    if (bands >= 2) params.set('bands', String(bands));
  }
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  params.set('flags', flags.join(','));
  return `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;
}

export interface PlanWebMcpScenicCircuitInput {
  readonly stops?: number;
  readonly mode?: WebMcpScenicCircuitMode;
  readonly loop?: boolean;
  readonly startNow?: boolean;
}

export interface PlannedWebMcpScenicCircuit {
  readonly response: WebMcpScenicCircuitResponse;
  readonly startLook: readonly [number, number];
}

export type PlanWebMcpScenicCircuitOutcome =
  | { readonly ok: true; readonly planned: PlannedWebMcpScenicCircuit }
  | { readonly ok: false; readonly error: string };

/**
 * Computes a deterministic wrap-safe scenic circuit on the active world (`arcward_plan_scenic_circuit`)
 * along with the initial camera orientation `(yaw, pitch)` aimed from Stop 1 toward Stop 2.
 */
export function planWebMcpScenicCircuit(
  spec: Readonly<RingSpec>,
  ringKey: string,
  input: Readonly<PlanWebMcpScenicCircuitInput> = {},
  sampleGroundH?: (ts0: number, s: number, u: number) => number,
): PlanWebMcpScenicCircuitOutcome {
  const stops = input.stops ?? WEBMCP_DEFAULT_CIRCUIT_STOPS;
  if (
    !Number.isSafeInteger(stops) ||
    stops < WEBMCP_MIN_CIRCUIT_STOPS ||
    stops > WEBMCP_MAX_CIRCUIT_STOPS
  ) {
    return {
      ok: false,
      error: `stops must be an integer between ${WEBMCP_MIN_CIRCUIT_STOPS} and ${WEBMCP_MAX_CIRCUIT_STOPS}.`,
    };
  }

  const mode: WebMcpScenicCircuitMode = input.mode ?? 'fly';
  const loop = input.loop !== false;
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const isCylinder = ends === 'caps';
  const bands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 1
      ? Math.floor(spec.bands)
      : DEFAULT_RING_BANDS;
  const strips = normalizeOptionBStrips(spec);
  const isOptionB = isCylinder && strips.windowStripCount > 0;
  const bandPairs = isOptionB ? strips.landStripCount : 0;

  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const genEntry = listWorldGenerators().find((g) => g.id === genId);

  const maxU = Math.max(100, spec.widthM * 0.35);
  const maxAltM = isCylinder ? spec.radiusM * 0.85 : Number.POSITIVE_INFINITY;
  const aglOffsetM = TARGET_AGL_M[mode];

  const circuitSpanM =
    mode === 'walk'
      ? Math.min(
          spec.circumferenceM,
          isOptionB ? (spec.circumferenceM / strips.stripCount) * 0.65 : 2_400,
        )
      : spec.circumferenceM;

  const uPattern = [0, 0.42, -0.36, 0.28, -0.45, 0.18];

  const rawPoints: {
    readonly index: number;
    readonly absS: number;
    readonly pos: RingPos;
    readonly groundM: number;
    readonly targetAltM: number;
    readonly stripKind: WebMcpScenicCircuitWaypoint['stripKind'];
    readonly label: string;
    readonly feature: string;
  }[] = [];

  for (let i = 0; i < stops; i++) {
    let targetAbsS: number;
    if (isOptionB && mode !== 'walk') {
      const stripWidthM = spec.circumferenceM / strips.stripCount;
      const landIndex = i % bandPairs;
      const passOffset = Math.floor(i / bandPairs) % 2 === 0 ? 0.45 : 0.65;
      targetAbsS = (landIndex * 2 + passOffset) * stripWidthM;
    } else if (isOptionB && mode === 'walk') {
      const stripWidthM = spec.circumferenceM / strips.stripCount;
      const frac = 0.2 + (i / Math.max(1, stops - 1)) * 0.6;
      targetAbsS = frac * stripWidthM;
    } else {
      targetAbsS = ((i + 0.5) / stops) * circuitSpanM;
    }

    const rawU = (uPattern[i % uPattern.length] ?? 0) * maxU;
    let bestPos: RingPos | null = null;
    let bestGroundH = Number.NEGATIVE_INFINITY;

    for (const uDelta of [0, -180, 180]) {
      const probeU = Math.max(-maxU, Math.min(maxU, rawU + uDelta));
      const basePos = posFromAbsS(spec, targetAbsS, probeU, 0);
      const safe = snapOffOptionBWindow(spec, basePos);
      const sampled = sampleGroundH?.(safe.ts0, safe.s, safe.u);
      const finiteH = sampled !== undefined && Number.isFinite(sampled) ? sampled : 0;
      if (finiteH > bestGroundH) {
        bestGroundH = finiteH;
        bestPos = safe;
      }
    }

    const chosen = bestPos ?? snapOffOptionBWindow(spec, posFromAbsS(spec, targetAbsS, rawU, 0));
    const groundM = round1(bestGroundH);
    const targetAltM = round1(Math.min(maxAltM, Math.max(0, groundM) + aglOffsetM));
    const finalPos: RingPos = {
      ts0: chosen.ts0,
      s: round1(chosen.s),
      u: round1(chosen.u),
      h: targetAltM,
    };
    const strip = classifyWebMcpHabitatStrip(spec, finalPos);
    const absS = safeWebMcpAbsS(finalPos, spec.circumferenceM);
    const { feature, labelPrefix } = classifyScenicFeature(groundM, isCylinder);
    const stripSuffix =
      isOptionB && strip.stripStatus === 'land'
        ? ` · Land Strip ${Math.floor(strip.stripIndex / 2) + 1}/${bandPairs}`
        : '';

    rawPoints.push({
      index: i + 1,
      absS,
      pos: finalPos,
      groundM,
      targetAltM,
      stripKind: strip.stripStatus,
      label: `Stop ${i + 1}: ${labelPrefix}${stripSuffix}`,
      feature,
    });
  }

  const waypoints: WebMcpScenicCircuitWaypoint[] = [];
  let totalDistanceM = 0;

  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i];
    if (!cur) continue;
    let legDistanceM = 0;
    if (i > 0) {
      const prev = rawPoints[i - 1];
      if (prev) {
        const ds = shortestWrapDeltaS(prev.absS, cur.absS, spec.circumferenceM);
        const du = cur.pos.u - prev.pos.u;
        const dh = cur.targetAltM - prev.targetAltM;
        legDistanceM = round1(Math.hypot(ds, du, dh));
        totalDistanceM += legDistanceM;
      }
    }
    waypoints.push({
      index: cur.index,
      label: cur.label,
      feature: cur.feature,
      pos: cur.pos,
      sM: round1(cur.absS),
      wM: round1(cur.pos.u),
      groundM: cur.groundM,
      targetAltM: cur.targetAltM,
      legDistanceM,
      stripKind: cur.stripKind,
    });
  }

  if (loop && rawPoints.length >= 2) {
    const first = rawPoints[0];
    const last = rawPoints[rawPoints.length - 1];
    if (first && last) {
      const ds = shortestWrapDeltaS(last.absS, first.absS, spec.circumferenceM);
      const du = first.pos.u - last.pos.u;
      const dh = first.targetAltM - last.targetAltM;
      totalDistanceM += round1(Math.hypot(ds, du, dh));
    }
  }

  totalDistanceM = round1(totalDistanceM);
  const totalKm = round2(totalDistanceM / 1_000);
  const estimatedDurationS = round1(totalDistanceM / CRUISE_SPEED_MPS[mode]);

  // Orient Stop 1 camera toward Stop 2 smoothly.
  let startYaw = 0;
  const startPitch = mode === 'walk' ? -0.04 : -0.14;
  const p0 = rawPoints[0];
  const p1 = rawPoints[1];
  if (p0 && p1) {
    const ds = shortestWrapDeltaS(p0.absS, p1.absS, spec.circumferenceM);
    const du = p1.pos.u - p0.pos.u;
    startYaw = Math.atan2(du, ds);
  }

  const safeRing = ringKey.trim() || spec.name;
  return {
    ok: true,
    planned: {
      response: {
        ringKey: safeRing,
        habitatClass: resolveWebMcpHabitatClass(spec),
        generatorId: genId,
        generatorLabel: genEntry?.label ?? genId,
        ends,
        bands,
        normalizedBandPairs: bandPairs,
        mode,
        loop,
        started: Boolean(input.startNow),
        optionBSafe: waypoints.every((w) => w.stripKind !== 'window'),
        totalDistanceM,
        totalKm,
        estimatedDurationS,
        waypoints,
        shareUrl: buildShareUrl(safeRing, genId, ends, bands),
      },
      startLook: [startYaw, startPitch],
    },
  };
}
