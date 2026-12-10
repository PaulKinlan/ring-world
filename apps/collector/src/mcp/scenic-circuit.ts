// Remote Headless MCP v7 pure-CPU multi-waypoint expedition circuit planner (`plan_scenic_circuit`).
// Deterministically builds a wrap-safe scenic circuit across any Open Ring or O'Neill cylinder
// (all 18+ registered @arcward/worldgen generators), guaranteeing Option B land-strip targeting
// (normalizing even `6` & odd `3` bands -> `3L+3W`) and cylinder interior ceiling clamping (`<= 0.85 R`).
import {
  DEFAULT_RING_BANDS,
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
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, listWorldGenerators, ringContext } from '@arcward/worldgen';
import { classifyHabitatLabel, normalizeOptionBBandPairs } from './compare-brief.ts';
import { classifyHabitatStrip, type HabitatStripStatus } from './habitat.ts';
import { resolveOptionBSafePos } from './world-activity.ts';
import { resolveRingRuntime } from './world-session.ts';

export type ScenicCircuitMode = 'fly' | 'soar' | 'walk';
export type ScenicCircuitEndsInput = 'open' | 'rim' | 'caps';

export const MIN_CIRCUIT_STOPS = 3;
export const MAX_CIRCUIT_STOPS = 6;
export const DEFAULT_CIRCUIT_STOPS = 4;

const LAUNCH_BASE_URL = 'https://arcward.app';
const CRUISE_SPEED_MPS: Record<ScenicCircuitMode, number> = {
  walk: 6.5,
  soar: 38,
  fly: 95,
};
const TARGET_AGL_M: Record<ScenicCircuitMode, number> = {
  walk: 2,
  soar: 180,
  fly: 320,
};

export interface PlanScenicCircuitInput {
  readonly ringKey?: string;
  readonly generatorId?: string;
  readonly stops?: number;
  readonly mode?: ScenicCircuitMode;
  readonly loop?: boolean;
  readonly ends?: ScenicCircuitEndsInput;
  readonly bands?: number;
}

export interface ScenicCircuitWaypoint {
  readonly index: number;
  readonly label: string;
  readonly feature: string;
  readonly pos: RingPos;
  readonly sM: number;
  readonly wM: number;
  readonly groundM: number;
  readonly targetAltM: number;
  readonly legDistanceM: number;
  readonly stripKind: HabitatStripStatus;
}

export interface PlanScenicCircuitResult {
  readonly ringKey: string;
  readonly habitatClass: 'Open Ring' | 'Island Three' | 'Deep Cylinder';
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly mode: ScenicCircuitMode;
  readonly loop: boolean;
  readonly optionBSafe: boolean;
  readonly totalDistanceM: number;
  readonly estimatedDurationS: number;
  readonly waypoints: readonly ScenicCircuitWaypoint[];
  readonly shareUrl: string;
}

export type PlanScenicCircuitOutcome =
  | { readonly ok: true; readonly circuit: PlanScenicCircuitResult }
  | { readonly ok: false; readonly message: string };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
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

function classifyScenicFeature(
  groundM: number,
  isCylinder: boolean,
): {
  readonly feature: string;
  readonly labelPrefix: string;
} {
  if (groundM <= 0) {
    return {
      feature: isCylinder ? 'axial-basin' : 'coastal-sea',
      labelPrefix: isCylinder ? 'Axial Sea Basin' : 'Ring Sea Overflight',
    };
  }
  if (groundM >= 450) {
    return { feature: 'high-ridge', labelPrefix: 'High Summit Ridge' };
  }
  if (groundM >= 140) {
    return { feature: 'highland-overlook', labelPrefix: 'Highland Overlook' };
  }
  if (groundM >= 25) {
    return { feature: 'valley-terrace', labelPrefix: 'Sunlit Valley Terrace' };
  }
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

/**
 * Deterministically plans a wrap-safe multi-waypoint scenic expedition circuit across
 * any Open Ring or O'Neill cylinder habitat (`plan_scenic_circuit`, 17th MCP tool).
 */
export function planScenicCircuit(
  input: Readonly<PlanScenicCircuitInput> = {},
): PlanScenicCircuitOutcome {
  const catalog = listWorldGenerators();
  const byId = new Map(catalog.map((g) => [g.id, g]));

  const stops = input.stops ?? DEFAULT_CIRCUIT_STOPS;
  if (!Number.isSafeInteger(stops) || stops < MIN_CIRCUIT_STOPS || stops > MAX_CIRCUIT_STOPS) {
    return {
      ok: false,
      message: `stops must be an integer between ${MIN_CIRCUIT_STOPS} and ${MAX_CIRCUIT_STOPS}`,
    };
  }

  const mode: ScenicCircuitMode = input.mode ?? 'fly';
  const loop = input.loop !== false;

  const requestedEnds: RingEnds | undefined =
    input.ends === 'open' || input.ends === 'rim'
      ? 'rim'
      : input.ends === 'caps'
        ? 'caps'
        : undefined;

  const requestedGenId = input.generatorId?.trim() || undefined;
  if (requestedGenId && !byId.has(requestedGenId)) {
    const known = catalog.map((g) => g.id).join(', ');
    return {
      ok: false,
      message: `unknown generatorId "${requestedGenId}" (registered: ${known})`,
    };
  }

  const ringKey =
    input.ringKey?.trim() || (requestedEnds === 'caps' ? 'island-three-banded' : 'amber-hollow');
  const presetRuntime = resolveRingRuntime(ringKey);

  const chosenGenId = requestedGenId ?? presetRuntime?.spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const genEntry = byId.get(chosenGenId);
  if (!genEntry) {
    return { ok: false, message: `unable to resolve generator "${chosenGenId}"` };
  }

  const effectiveEnds: RingEnds =
    requestedEnds ??
    (presetRuntime?.spec.ends && genEntry.supportsEnds.includes(presetRuntime.spec.ends)
      ? presetRuntime.spec.ends
      : (genEntry.supportsEnds[0] ?? DEFAULT_RING_ENDS));

  if (!genEntry.supportsEnds.includes(effectiveEnds)) {
    return {
      ok: false,
      message: `generator "${genEntry.id}" does not support ends="${effectiveEnds}" (supported: ${genEntry.supportsEnds.join(', ')})`,
    };
  }

  const isBandedGen = genEntry.id.includes('banded') || /band|window/i.test(genEntry.summary);
  const requestedBands =
    input.bands !== undefined ? Math.max(1, Math.min(12, Math.floor(input.bands))) : undefined;
  const effectiveBands =
    effectiveEnds === 'caps'
      ? (requestedBands ??
        (presetRuntime?.spec.ends === 'caps' && (presetRuntime.spec.bands ?? 1) >= 2
          ? (presetRuntime.spec.bands as number)
          : isBandedGen
            ? 6
            : DEFAULT_RING_BANDS))
      : DEFAULT_RING_BANDS;

  const overrides: RingOverrides =
    effectiveEnds === 'caps'
      ? {
          ...(presetRuntime?.spec.ends === 'caps'
            ? {
                radiusM: presetRuntime.spec.radiusM,
                widthM: presetRuntime.spec.widthM,
                gravityG: presetRuntime.spec.gravityG,
              }
            : cylinderPresets.islandThree),
          ends: 'caps',
          bands: effectiveBands,
          generator: genEntry.id as WorldGeneratorId,
        }
      : {
          ends: 'rim',
          bands: DEFAULT_RING_BANDS,
          generator: genEntry.id as WorldGeneratorId,
        };

  const { spec } = ringSpecFromName(ringKey, overrides);
  // Preserve caller's exact odd/even `bands` on the normalized spec so odd `bands: 3` -> `3L+3W`
  // is honored consistently across strip classification and output metadata.
  const effectiveSpec: RingSpec =
    effectiveEnds === 'caps' && requestedBands !== undefined
      ? { ...spec, bands: requestedBands }
      : spec;

  const ctx = ringContext(effectiveSpec);
  const isCylinder = effectiveEnds === 'caps';
  const bandPairs = normalizeOptionBBandPairs(effectiveSpec);
  const isOptionB = bandPairs > 0;
  const maxU = Math.max(100, effectiveSpec.widthM * 0.35);
  const maxAltM = isCylinder ? effectiveSpec.radiusM * 0.85 : Number.POSITIVE_INFINITY;
  const aglOffsetM = TARGET_AGL_M[mode];

  // For walking circuits keep a brisk scenic loop span (~2.4 km total); for soaring/flying span the ring.
  const circuitSpanM =
    mode === 'walk'
      ? Math.min(
          effectiveSpec.circumferenceM,
          isOptionB ? (effectiveSpec.circumferenceM / (bandPairs * 2)) * 0.65 : 2_400,
        )
      : effectiveSpec.circumferenceM;

  const rawPoints: {
    readonly index: number;
    readonly absS: number;
    readonly pos: RingPos;
    readonly groundM: number;
    readonly targetAltM: number;
    readonly stripKind: HabitatStripStatus;
    readonly label: string;
    readonly feature: string;
  }[] = [];

  const uPattern = [0, 0.42, -0.36, 0.28, -0.45, 0.18];

  for (let i = 0; i < stops; i++) {
    let targetAbsS: number;
    if (isOptionB && mode !== 'walk') {
      // Distribute waypoints evenly across Option B Land Strips (even indices 0, 2, 4...)
      const stripCount = bandPairs * 2;
      const stripWidthM = effectiveSpec.circumferenceM / stripCount;
      const landIndex = i % bandPairs;
      const passOffset = Math.floor(i / bandPairs) % 2 === 0 ? 0.45 : 0.65;
      targetAbsS = (landIndex * 2 + passOffset) * stripWidthM;
    } else if (isOptionB && mode === 'walk') {
      // Keep walking stops safely inside Land Strip 0 interior [18%..82%]
      const stripWidthM = effectiveSpec.circumferenceM / (bandPairs * 2);
      const frac = 0.2 + (i / Math.max(1, stops - 1)) * 0.6;
      targetAbsS = frac * stripWidthM;
    } else {
      targetAbsS = ((i + 0.5) / stops) * circuitSpanM;
    }

    const rawU = (uPattern[i % uPattern.length] ?? 0) * maxU;
    // Probe a 3-point cross-ring micro-sweep around rawU to pick the highest dry scenic perch
    let bestCandidate: RingPos | null = null;
    let bestGroundH = Number.NEGATIVE_INFINITY;
    for (const uDelta of [0, -180, 180]) {
      const probeU = Math.max(-maxU, Math.min(maxU, rawU + uDelta));
      const basePos = posFromAbsS(effectiveSpec, targetAbsS, probeU, 0);
      const safe = resolveOptionBSafePos(effectiveSpec, basePos);
      const h = heightAt(ctx, safe.safePos.ts0, safe.safePos.s, safe.safePos.u);
      const finiteH = Number.isFinite(h) ? h : 0;
      if (finiteH > bestGroundH) {
        bestGroundH = finiteH;
        bestCandidate = safe.safePos;
      }
    }

    const chosen =
      bestCandidate ??
      resolveOptionBSafePos(effectiveSpec, posFromAbsS(effectiveSpec, targetAbsS, rawU, 0)).safePos;
    const groundM = round1(bestGroundH);
    const surfaceBaseM = Math.max(0, groundM);
    const targetAltM = round1(Math.min(maxAltM, surfaceBaseM + aglOffsetM));
    const finalPos: RingPos = {
      ts0: chosen.ts0,
      s: round1(chosen.s),
      u: round1(chosen.u),
      h: targetAltM,
    };
    const strip = classifyHabitatStrip(effectiveSpec, finalPos);
    const absS = floorMod(finalPos.ts0 * TILE_BASE_M + finalPos.s, effectiveSpec.circumferenceM);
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

  const waypoints: ScenicCircuitWaypoint[] = [];
  let totalDistanceM = 0;

  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i];
    if (!cur) continue;
    let legDistanceM = 0;
    if (i > 0) {
      const prev = rawPoints[i - 1];
      if (prev) {
        const ds = shortestWrapDeltaS(prev.absS, cur.absS, effectiveSpec.circumferenceM);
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
      const ds = shortestWrapDeltaS(last.absS, first.absS, effectiveSpec.circumferenceM);
      const du = first.pos.u - last.pos.u;
      const dh = first.targetAltM - last.targetAltM;
      totalDistanceM += round1(Math.hypot(ds, du, dh));
    }
  }

  totalDistanceM = round1(totalDistanceM);
  const estimatedDurationS = round1(totalDistanceM / CRUISE_SPEED_MPS[mode]);

  return {
    ok: true,
    circuit: {
      ringKey,
      habitatClass: classifyHabitatLabel(effectiveSpec),
      generatorId: genEntry.id,
      generatorLabel: genEntry.label,
      ends: effectiveEnds,
      bands: effectiveSpec.bands ?? DEFAULT_RING_BANDS,
      normalizedBandPairs: bandPairs,
      mode,
      loop,
      optionBSafe: waypoints.every((w) => w.stripKind !== 'window'),
      totalDistanceM,
      estimatedDurationS,
      waypoints,
      shareUrl: buildShareUrl(
        ringKey,
        genEntry.id,
        effectiveEnds,
        effectiveSpec.bands ?? DEFAULT_RING_BANDS,
      ),
    },
  };
}
