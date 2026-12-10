// Remote Headless MCP v8 pure-CPU scenic vista finder (`find_landmark_vista`, 18th MCP tool)
// and geographic terrain cross-section resource (`arcward://world/{ringKey}/terrain-profile`, 6th resource).
// Deterministically probes the live @arcward/worldgen heightfield across all 20+ registered generators,
// normalizes O'Neill Option B even (6) & odd (3) bands -> 3L+3W so perches stay strictly on solid
// Land Strips (with `option-b-seam` perching on the Land Strip rim facing the glass star-window),
// and clamps camera altitude <= 0.85 * R on closed cylinders.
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
import { cylinderPresets, ringKey as ringKeyForSpec, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, listWorldGenerators, ringContext } from '@arcward/worldgen';
import { classifyHabitatLabel, normalizeOptionBBandPairs } from './compare-brief.ts';
import { classifyHabitatStrip, type HabitatStripStatus } from './habitat.ts';
import { resolveOptionBSafePos } from './world-activity.ts';
import { resolveRingRuntime } from './world-session.ts';

export const VISTA_FEATURES = ['peak', 'shoreline', 'valley', 'ridge', 'option-b-seam'] as const;
export type LandmarkVistaFeature = (typeof VISTA_FEATURES)[number];
export type LandmarkVistaEndsInput = 'open' | 'rim' | 'caps';

export const MIN_VISTA_COUNT = 1;
export const MAX_VISTA_COUNT = 5;
export const DEFAULT_VISTA_COUNT = 3;

const LAUNCH_BASE_URL = 'https://arcward.app';
const CYLINDER_MAX_ALT_FRAC = 0.85;

export interface FindLandmarkVistaInput {
  readonly ringKey?: string;
  readonly generatorId?: string;
  readonly feature?: LandmarkVistaFeature;
  readonly ends?: LandmarkVistaEndsInput;
  readonly bands?: number;
  readonly count?: number;
}

export interface LandmarkVistaPoint {
  readonly rank: number;
  readonly label: string;
  readonly feature: LandmarkVistaFeature;
  readonly pos: RingPos;
  readonly lookHeadingDeg: number;
  readonly groundM: number;
  readonly cameraAltM: number;
  readonly localReliefM: number;
  readonly stripKind: HabitatStripStatus;
  readonly shareUrl: string;
}

export interface FindLandmarkVistaResult {
  readonly ringKey: string;
  readonly habitatClass: 'Ringworld' | 'Island Three' | 'Rama';
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly requestedFeature: LandmarkVistaFeature;
  readonly optionBSafe: boolean;
  readonly registeredGeneratorsCount: number;
  readonly vistas: readonly LandmarkVistaPoint[];
  readonly shareUrl: string;
}

export type FindLandmarkVistaOutcome =
  | { readonly ok: true; readonly result: FindLandmarkVistaResult }
  | { readonly ok: false; readonly message: string };

export interface TerrainProfileSlice {
  readonly index: number;
  readonly sFrac: number;
  readonly sM: number;
  readonly minM: number;
  readonly meanM: number;
  readonly maxM: number;
  readonly stripKind: HabitatStripStatus;
}

export interface WorldTerrainProfile {
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly registeredGeneratorsCount: number;
  readonly habitatClass: 'Ringworld' | 'Island Three' | 'Rama';
  readonly ends: RingEnds;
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
    readonly stripKind: HabitatStripStatus;
  };
  readonly optionBStrips: {
    readonly isOptionB: boolean;
    readonly stripCount: number;
    readonly landStrips: number;
    readonly windowStrips: number;
    readonly stripWidthM: number;
  };
  readonly crossSection: readonly TerrainProfileSlice[];
  readonly recommendedRenderFlags: readonly string[];
  readonly shareUrl: string;
}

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

/** Curated live render flags tailored to the active generator & habitat geometry. */
export function recommendRenderFlagsForSpec(
  generatorId: string,
  ends: RingEnds,
  bandPairs: number,
): readonly string[] {
  const flags: string[] = ['living-explore'];
  if (ends === 'caps') {
    flags.push('oneill-cylinder');
    if (bandPairs > 0) {
      flags.push('oneill-mirror-glint');
    } else {
      flags.push('endcap-veil');
    }
  } else {
    flags.push('arch-earthshine');
  }
  if (generatorId === 'volcanic-caldera-v1' || generatorId === 'basalt-columns-v1') {
    flags.push('volcanic-embers');
  } else if (
    generatorId === 'glacial-icecap-v1' ||
    generatorId === 'glacial-lagoons-v1' ||
    generatorId === 'alpine-fjord-v1'
  ) {
    flags.push('glacier-calving', 'diamond-dust');
  } else if (generatorId === 'salt-flats-v1') {
    flags.push('salt-mirage');
  } else if (
    generatorId === 'canyon-rift-v1' ||
    generatorId === 'badlands-hoodoos-v1' ||
    generatorId === 'mesa-buttes-v1'
  ) {
    flags.push('canyon-swifts');
  } else if (generatorId === 'coral-atoll-v1' || generatorId === 'archipelago-v1') {
    flags.push('ocean-dolphins', 'lagoon-manta');
  } else if (generatorId === 'cloud-forest-v1' || generatorId === 'terraced-garden-v1') {
    flags.push('blossom-drift');
  }
  return flags;
}

function buildVistaShareUrl(
  ringKey: string,
  genId: string,
  ends: RingEnds,
  bands: number,
  bandPairs: number,
): string {
  const params = new URLSearchParams();
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('cylinder', bandPairs > 0 ? 'island-three-banded' : 'island-three');
    if (bandPairs > 0) params.set('bands', String(bands));
  }
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  params.set('flags', recommendRenderFlagsForSpec(genId, ends, bandPairs).join(','));
  return `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;
}

function headingFromDelta(ds: number, du: number): number {
  const rad = Math.atan2(du, ds);
  const deg = (rad * 180) / Math.PI;
  return round1(floorMod(deg, 360));
}

function featureLabel(
  feature: LandmarkVistaFeature,
  rank: number,
  isOptionB: boolean,
  stripIndex: number,
  bandPairs: number,
): string {
  const stripSuffix =
    isOptionB && bandPairs > 0
      ? ` · Land Strip ${Math.floor(stripIndex / 2) + 1}/${bandPairs}`
      : '';
  switch (feature) {
    case 'peak':
      return `Vista ${rank}: Summit Peak Overlook${stripSuffix}`;
    case 'shoreline':
      return `Vista ${rank}: Coastal Shoreline Promontory${stripSuffix}`;
    case 'valley':
      return `Vista ${rank}: Sunlit Valley Floor${stripSuffix}`;
    case 'ridge':
      return `Vista ${rank}: High-Relief Crest Ridge${stripSuffix}`;
    case 'option-b-seam':
      return isOptionB
        ? `Vista ${rank}: Option B Land-Strip Seam Overlook${stripSuffix}`
        : `Vista ${rank}: Rim Horizon Overlook`;
  }
}

interface CandidateSample {
  readonly absS: number;
  readonly pos: RingPos;
  readonly groundM: number;
  readonly localReliefM: number;
  readonly lookHeadingDeg: number;
  readonly stripKind: HabitatStripStatus;
  readonly stripIndex: number;
  readonly score: number;
}

/**
 * Deterministically probes `@arcward/worldgen` to find top-ranked scenic viewpoints
 * (`find_landmark_vista`, 18th Remote MCP tool).
 */
export function findLandmarkVista(
  input: Readonly<FindLandmarkVistaInput> = {},
): FindLandmarkVistaOutcome {
  const catalog = listWorldGenerators();
  const byId = new Map(catalog.map((g) => [g.id, g]));

  const count = input.count ?? DEFAULT_VISTA_COUNT;
  if (!Number.isSafeInteger(count) || count < MIN_VISTA_COUNT || count > MAX_VISTA_COUNT) {
    return {
      ok: false,
      message: `count must be an integer between ${MIN_VISTA_COUNT} and ${MAX_VISTA_COUNT}`,
    };
  }

  const feature: LandmarkVistaFeature = input.feature ?? 'peak';
  if (!(VISTA_FEATURES as readonly string[]).includes(feature)) {
    return {
      ok: false,
      message: `feature must be one of ${VISTA_FEATURES.join(', ')}`,
    };
  }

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
    input.ringKey?.trim() ||
    (requestedEnds === 'caps' || feature === 'option-b-seam'
      ? 'island-three-banded'
      : 'amber-hollow');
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
          : isBandedGen || feature === 'option-b-seam'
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
  const effectiveSpec: RingSpec =
    effectiveEnds === 'caps' && requestedBands !== undefined
      ? { ...spec, bands: requestedBands }
      : spec;

  const ctx = ringContext(effectiveSpec);
  const isCylinder = effectiveEnds === 'caps';
  const bandPairs = normalizeOptionBBandPairs(effectiveSpec);
  const isOptionB = bandPairs > 0;
  const maxU = Math.max(120, effectiveSpec.widthM * 0.36);
  const maxAltM = isCylinder
    ? effectiveSpec.radiusM * CYLINDER_MAX_ALT_FRAC
    : Number.POSITIVE_INFINITY;
  const probeStepM = Math.max(160, Math.min(480, effectiveSpec.circumferenceM / 96));

  const sampleUFracs = [-0.72, -0.36, 0, 0.36, 0.72];
  const rawAbsSList: { readonly absS: number; readonly lookTowardPlusS?: boolean }[] = [];

  if (isOptionB) {
    const stripCount = bandPairs * 2;
    const stripWidthM = effectiveSpec.circumferenceM / stripCount;
    const phases =
      feature === 'option-b-seam'
        ? [
            { phase: 0.1, towardPlus: false },
            { phase: 0.9, towardPlus: true },
          ]
        : [
            { phase: 0.18, towardPlus: false },
            { phase: 0.38, towardPlus: true },
            { phase: 0.58, towardPlus: false },
            { phase: 0.82, towardPlus: true },
          ];
    for (let l = 0; l < bandPairs; l++) {
      for (const p of phases) {
        rawAbsSList.push({
          absS: (l * 2 + p.phase) * stripWidthM,
          lookTowardPlusS: p.towardPlus,
        });
      }
    }
  } else {
    const stationCount = 24;
    for (let i = 0; i < stationCount; i++) {
      rawAbsSList.push({
        absS: ((i + 0.5) / stationCount) * effectiveSpec.circumferenceM,
      });
    }
  }

  const candidates: CandidateSample[] = [];
  const neighborOffsets: readonly [number, number][] = [
    [probeStepM, 0],
    [-probeStepM, 0],
    [0, probeStepM],
    [0, -probeStepM],
  ];

  for (const station of rawAbsSList) {
    for (const uFrac of sampleUFracs) {
      const u = uFrac * maxU;
      const basePos = posFromAbsS(effectiveSpec, station.absS, u, 0);
      const safe = resolveOptionBSafePos(effectiveSpec, basePos);
      const safePos = safe.safePos;
      const strip = classifyHabitatStrip(effectiveSpec, safePos);
      if (isOptionB && strip.stripStatus === 'window') continue;

      const rawH = heightAt(ctx, safePos.ts0, safePos.s, safePos.u);
      const groundM = Number.isFinite(rawH) ? rawH : 0;
      const absS = floorMod(safePos.ts0 * TILE_BASE_M + safePos.s, effectiveSpec.circumferenceM);

      let minNeighbor = groundM;
      let maxNeighbor = groundM;
      let lowestDelta: [number, number] = [probeStepM, 0];
      let highestDelta: [number, number] = [probeStepM, 0];

      for (const [ds, du] of neighborOffsets) {
        const nu = Math.max(-maxU, Math.min(maxU, safePos.u + du));
        const nPos = posFromAbsS(effectiveSpec, absS + ds, nu, 0);
        const nhRaw = heightAt(ctx, nPos.ts0, nPos.s, nPos.u);
        const nh = Number.isFinite(nhRaw) ? nhRaw : groundM;
        if (nh < minNeighbor) {
          minNeighbor = nh;
          lowestDelta = [ds, du];
        }
        if (nh > maxNeighbor) {
          maxNeighbor = nh;
          highestDelta = [ds, du];
        }
      }

      const localReliefM = Math.max(0, maxNeighbor - minNeighbor);
      const prominenceM = Math.max(0, groundM - minNeighbor);
      const basinDepthM = Math.max(0, maxNeighbor - groundM);

      let score = 0;
      let lookHeadingDeg = headingFromDelta(lowestDelta[0], lowestDelta[1]);

      if (feature === 'peak') {
        score = groundM + prominenceM * 0.65 + (groundM > 0 ? 150 : -500);
        lookHeadingDeg = headingFromDelta(lowestDelta[0], lowestDelta[1]);
      } else if (feature === 'shoreline') {
        const hasWaterNeighbor = minNeighbor < 0;
        const nearCoast = groundM >= 0.5 && groundM <= 45;
        score =
          (hasWaterNeighbor ? 400 : 0) +
          (nearCoast ? 250 - Math.abs(groundM - 12) * 4 : -Math.abs(groundM - 12) * 2) +
          localReliefM * 0.25;
        lookHeadingDeg = headingFromDelta(lowestDelta[0], lowestDelta[1]);
      } else if (feature === 'valley') {
        score = basinDepthM * 1.4 + (groundM > 0 ? 180 - Math.min(180, groundM * 0.25) : -350);
        lookHeadingDeg = headingFromDelta(highestDelta[0], highestDelta[1]);
      } else if (feature === 'ridge') {
        score = localReliefM * 1.35 + Math.max(0, groundM) * 0.35 + (groundM > 15 ? 120 : -200);
        lookHeadingDeg = headingFromDelta(lowestDelta[0], lowestDelta[1]);
      } else {
        // 'option-b-seam': perch on Land Strip rim looking across the adjacent 60° glass window strip
        score = (groundM > 0 ? 250 : -100) + localReliefM * 0.5 + Math.max(0, groundM) * 0.3;
        lookHeadingDeg = isOptionB
          ? station.lookTowardPlusS === false
            ? 180
            : 0
          : headingFromDelta(lowestDelta[0], lowestDelta[1]);
      }

      candidates.push({
        absS,
        pos: safePos,
        groundM,
        localReliefM,
        lookHeadingDeg,
        stripKind: strip.stripStatus,
        stripIndex: strip.stripIndex,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.absS - b.absS);

  const minSeparationM = Math.max(600, effectiveSpec.circumferenceM / (count * 4));
  const picked: CandidateSample[] = [];
  for (const c of candidates) {
    if (picked.length >= count) break;
    const tooClose = picked.some((p) => {
      const ds = shortestWrapDeltaS(p.absS, c.absS, effectiveSpec.circumferenceM);
      const du = p.pos.u - c.pos.u;
      return Math.hypot(ds, du) < minSeparationM;
    });
    if (!tooClose) picked.push(c);
  }
  for (const c of candidates) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }

  const shareUrl = buildVistaShareUrl(
    ringKey,
    genEntry.id,
    effectiveEnds,
    effectiveSpec.bands ?? DEFAULT_RING_BANDS,
    bandPairs,
  );
  const aglBoostM = feature === 'peak' || feature === 'ridge' ? 110 : 65;

  const vistas: LandmarkVistaPoint[] = picked.map((p, idx) => {
    const rank = idx + 1;
    const groundM = round1(p.groundM);
    const cameraAltM = round1(Math.min(maxAltM, Math.max(0, groundM) + aglBoostM));
    const finalPos: RingPos = {
      ts0: p.pos.ts0,
      s: round1(p.pos.s),
      u: round1(p.pos.u),
      h: cameraAltM,
    };
    return {
      rank,
      label: featureLabel(feature, rank, isOptionB, p.stripIndex, bandPairs),
      feature,
      pos: finalPos,
      lookHeadingDeg: round1(p.lookHeadingDeg),
      groundM,
      cameraAltM,
      localReliefM: round1(p.localReliefM),
      stripKind: p.stripKind,
      shareUrl,
    };
  });

  return {
    ok: true,
    result: {
      ringKey,
      habitatClass: classifyHabitatLabel(effectiveSpec),
      generatorId: genEntry.id,
      generatorLabel: genEntry.label,
      ends: effectiveEnds,
      bands: effectiveSpec.bands ?? DEFAULT_RING_BANDS,
      normalizedBandPairs: bandPairs,
      requestedFeature: feature,
      optionBSafe: vistas.every((v) => v.stripKind !== 'window'),
      registeredGeneratorsCount: catalog.length,
      vistas,
      shareUrl,
    },
  };
}

/**
 * Builds the 6th MCP resource (`arcward://world/{ringKey}/terrain-profile`):
 * structured geographic cross-section digest of any Ringworld or O'Neill cylinder.
 */
export function buildWorldTerrainProfile(ringKey: string): WorldTerrainProfile | null {
  const runtime = resolveRingRuntime(ringKey);
  if (!runtime) return null;

  const spec = runtime.spec;
  const ctx = runtime.ctx;
  const catalog = listWorldGenerators();
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const genEntry = catalog.find((g) => g.id === genId);
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands = spec.bands ?? DEFAULT_RING_BANDS;
  const bandPairs = normalizeOptionBBandPairs(spec);
  const isCylinder = ends === 'caps';
  const isOptionB = bandPairs > 0;
  const stripCount = isOptionB ? bandPairs * 2 : 0;
  const stripWidthM = stripCount > 0 ? round1(spec.circumferenceM / stripCount) : 0;

  const sliceCount = 12;
  const uFracs = [-0.65, -0.32, 0, 0.32, 0.65];
  const maxU = Math.max(120, spec.widthM * 0.38);

  let minM = Number.POSITIVE_INFINITY;
  let maxM = Number.NEGATIVE_INFINITY;
  let sumM = 0;
  let sampleCount = 0;
  let oceanSamples = 0;
  let peakM = Number.NEGATIVE_INFINITY;
  let peakPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let peakAbsS = 0;
  let peakStrip: HabitatStripStatus = 'continuous';

  const crossSection: TerrainProfileSlice[] = [];

  for (let i = 0; i < sliceCount; i++) {
    const sFrac = (i + 0.5) / sliceCount;
    const absS = sFrac * spec.circumferenceM;
    let sliceMin = Number.POSITIVE_INFINITY;
    let sliceMax = Number.NEGATIVE_INFINITY;
    let sliceSum = 0;
    const centerPos = posFromAbsS(spec, absS, 0, 0);
    const sliceStrip = classifyHabitatStrip(spec, centerPos).stripStatus;

    for (const uf of uFracs) {
      const u = uf * maxU;
      const pos = posFromAbsS(spec, absS, u, 0);
      const rawH = heightAt(ctx, pos.ts0, pos.s, pos.u);
      const h = Number.isFinite(rawH) ? rawH : 0;

      if (h < minM) minM = h;
      if (h > maxM) maxM = h;
      if (h < sliceMin) sliceMin = h;
      if (h > sliceMax) sliceMax = h;
      sumM += h;
      sliceSum += h;
      sampleCount += 1;
      if (h <= 0) oceanSamples += 1;

      const stripStatus = classifyHabitatStrip(spec, pos).stripStatus;
      if (h > peakM && (!isOptionB || stripStatus !== 'window')) {
        peakM = h;
        peakPos = { ts0: pos.ts0, s: round1(pos.s), u: round1(pos.u), h: round1(h) };
        peakAbsS = absS;
        peakStrip = stripStatus;
      }
    }

    crossSection.push({
      index: i + 1,
      sFrac: Math.round(sFrac * 1_000) / 1_000,
      sM: round1(absS),
      minM: round1(sliceMin),
      meanM: round1(sliceSum / uFracs.length),
      maxM: round1(sliceMax),
      stripKind: sliceStrip,
    });
  }

  const safeMinM = Number.isFinite(minM) ? round1(minM) : 0;
  const safeMaxM = Number.isFinite(maxM) ? round1(maxM) : 0;
  const meanM = sampleCount > 0 ? round1(sumM / sampleCount) : 0;
  const oceanFractionPct =
    sampleCount > 0 ? Math.round((oceanSamples / sampleCount) * 1000) / 10 : 0;
  const landFractionPct = round1(Math.max(0, 100 - oceanFractionPct));
  const recommendedRenderFlags = recommendRenderFlagsForSpec(genId, ends, bandPairs);

  return {
    ringKey,
    canonicalRingKey: ringKeyForSpec(spec),
    generatorId: genId,
    generatorLabel: genEntry?.label ?? genId,
    registeredGeneratorsCount: catalog.length,
    habitatClass: classifyHabitatLabel(spec),
    ends,
    bands,
    normalizedBandPairs: bandPairs,
    isCylinder,
    dimensions: {
      radiusM: round1(spec.radiusM),
      interiorDiameterM: round1(spec.radiusM * 2),
      widthM: round1(spec.widthM),
      circumferenceM: round1(spec.circumferenceM),
    },
    elevationStats: {
      minM: safeMinM,
      maxM: safeMaxM,
      meanM,
      reliefM: round1(Math.max(0, safeMaxM - safeMinM)),
      oceanFractionPct,
      landFractionPct,
      sampleCount,
    },
    highestPeak: {
      groundM: Number.isFinite(peakM) ? round1(peakM) : safeMaxM,
      pos: peakPos,
      sM: round1(peakAbsS),
      uM: round1(peakPos.u),
      stripKind: peakStrip,
    },
    optionBStrips: {
      isOptionB,
      stripCount,
      landStrips: bandPairs,
      windowStrips: bandPairs,
      stripWidthM,
    },
    crossSection,
    recommendedRenderFlags,
    shareUrl: buildVistaShareUrl(ringKey, genId, ends, bands, bandPairs),
  };
}
