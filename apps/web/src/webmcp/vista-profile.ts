// WebMCP v7 pure helpers for the 17th (`arcward_find_landmark_vista`) and 18th
// (`arcward_get_terrain_profile`) in-browser AI agent tools.
// Deterministically sweeps the active world's heightfield (all 20+ registered @arcward/worldgen
// generators), normalizes O'Neill Option B even `6` & odd `3` bands -> `3L+3W` so perches stay
// strictly on solid Land Strips (with `option-b-seam` facing the 60° glass star-window), and
// clamps camera altitude <= 0.85 * R on closed cylinders. Zero DOM / WebGPU dependencies.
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
  WebMcpLandmarkVistaFeature,
  WebMcpLandmarkVistaPoint,
  WebMcpLandmarkVistaResponse,
  WebMcpTerrainProfileResponse,
  WebMcpTerrainProfileSlice,
} from './types.ts';

export const WEBMCP_VISTA_FEATURES = [
  'peak',
  'shoreline',
  'valley',
  'ridge',
  'option-b-seam',
] as const;

export const WEBMCP_MIN_VISTA_COUNT = 1;
export const WEBMCP_MAX_VISTA_COUNT = 5;
export const WEBMCP_DEFAULT_VISTA_COUNT = 3;

const LAUNCH_BASE_URL = 'https://arcward.app';
const CYLINDER_MAX_ALT_FRAC = 0.85;

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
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

/** Curated live render flags matched to the active generator & habitat geometry. */
export function recommendWebMcpRenderFlags(
  generatorId: string,
  ends: RingEnds,
  bandPairs: number,
): readonly string[] {
  const flags: string[] = ['living-explore'];
  if (ends === 'caps') {
    flags.push('oneill-cylinder');
    flags.push(bandPairs > 0 ? 'oneill-mirror-glint' : 'endcap-veil');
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

function buildShareUrl(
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
  params.set('flags', recommendWebMcpRenderFlags(genId, ends, bandPairs).join(','));
  return `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;
}

function headingFromDelta(ds: number, du: number): number {
  const deg = (Math.atan2(du, ds) * 180) / Math.PI;
  return round1(floorMod(deg, 360));
}

function featureLabel(
  feature: WebMcpLandmarkVistaFeature,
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

export interface FindWebMcpLandmarkVistaInput {
  readonly feature?: WebMcpLandmarkVistaFeature;
  readonly count?: number;
  readonly jumpToRank?: number;
}

export interface FoundWebMcpLandmarkVista {
  readonly response: WebMcpLandmarkVistaResponse;
  readonly jumpTarget?: {
    readonly pos: RingPos;
    readonly look: readonly [number, number];
  };
}

export type FindWebMcpLandmarkVistaOutcome =
  | { readonly ok: true; readonly found: FoundWebMcpLandmarkVista }
  | { readonly ok: false; readonly error: string };

interface VistaCandidate {
  readonly absS: number;
  readonly pos: RingPos;
  readonly groundM: number;
  readonly localReliefM: number;
  readonly lookHeadingDeg: number;
  readonly stripKind: WebMcpLandmarkVistaPoint['stripKind'];
  readonly stripIndex: number;
  readonly score: number;
}

/**
 * Deterministically sweeps the live active ring's heightfield for top scenic viewpoints
 * (`arcward_find_landmark_vista`, 17th WebMCP tool).
 */
export function findWebMcpLandmarkVista(
  spec: Readonly<RingSpec>,
  ringKey: string,
  input: Readonly<FindWebMcpLandmarkVistaInput> = {},
  sampleGroundH?: (ts0: number, s: number, u: number) => number,
): FindWebMcpLandmarkVistaOutcome {
  const feature: WebMcpLandmarkVistaFeature = input.feature ?? 'peak';
  if (!(WEBMCP_VISTA_FEATURES as readonly string[]).includes(feature)) {
    return {
      ok: false,
      error: `Unsupported feature "${String(feature)}". Expected ${WEBMCP_VISTA_FEATURES.join(', ')}.`,
    };
  }

  const count = input.count ?? WEBMCP_DEFAULT_VISTA_COUNT;
  if (
    !Number.isSafeInteger(count) ||
    count < WEBMCP_MIN_VISTA_COUNT ||
    count > WEBMCP_MAX_VISTA_COUNT
  ) {
    return {
      ok: false,
      error: `count must be an integer between ${WEBMCP_MIN_VISTA_COUNT} and ${WEBMCP_MAX_VISTA_COUNT}.`,
    };
  }

  if (input.jumpToRank !== undefined) {
    if (
      !Number.isSafeInteger(input.jumpToRank) ||
      input.jumpToRank < 1 ||
      input.jumpToRank > count
    ) {
      return {
        ok: false,
        error: `jumpToRank must be an integer between 1 and ${count}.`,
      };
    }
  }

  const catalog = listWorldGenerators();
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
  const genEntry = catalog.find((g) => g.id === genId);

  const maxU = Math.max(120, spec.widthM * 0.36);
  const maxAltM = isCylinder ? spec.radiusM * CYLINDER_MAX_ALT_FRAC : Number.POSITIVE_INFINITY;
  const probeStepM = Math.max(160, Math.min(480, spec.circumferenceM / 96));
  const sampleUFracs = [-0.72, -0.36, 0, 0.36, 0.72];

  const stations: { readonly absS: number; readonly lookTowardPlusS?: boolean }[] = [];
  if (isOptionB) {
    const stripWidthM = spec.circumferenceM / strips.stripCount;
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
        stations.push({
          absS: (l * 2 + p.phase) * stripWidthM,
          lookTowardPlusS: p.towardPlus,
        });
      }
    }
  } else {
    const stationCount = 24;
    for (let i = 0; i < stationCount; i++) {
      stations.push({ absS: ((i + 0.5) / stationCount) * spec.circumferenceM });
    }
  }

  const readH = (pos: Readonly<RingPos>): number => {
    const h = sampleGroundH?.(pos.ts0, pos.s, pos.u);
    return h !== undefined && Number.isFinite(h) ? h : 0;
  };

  const candidates: VistaCandidate[] = [];
  const neighborOffsets: readonly [number, number][] = [
    [probeStepM, 0],
    [-probeStepM, 0],
    [0, probeStepM],
    [0, -probeStepM],
  ];

  for (const st of stations) {
    for (const uFrac of sampleUFracs) {
      const u = uFrac * maxU;
      const basePos = posFromAbsS(spec, st.absS, u, 0);
      const safePos = snapOffOptionBWindow(spec, basePos);
      const strip = classifyWebMcpHabitatStrip(spec, safePos);
      if (isOptionB && strip.stripStatus === 'window') continue;

      const groundM = readH(safePos);
      const absS = safeWebMcpAbsS(safePos, spec.circumferenceM);

      let minNeighbor = groundM;
      let maxNeighbor = groundM;
      let lowestDelta: [number, number] = [probeStepM, 0];
      let highestDelta: [number, number] = [probeStepM, 0];

      for (const [ds, du] of neighborOffsets) {
        const nu = Math.max(-maxU, Math.min(maxU, safePos.u + du));
        const nPos = posFromAbsS(spec, absS + ds, nu, 0);
        const nh = readH(nPos);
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
      } else if (feature === 'shoreline') {
        const hasWaterNeighbor = minNeighbor < 0;
        const nearCoast = groundM >= 0.5 && groundM <= 45;
        score =
          (hasWaterNeighbor ? 400 : 0) +
          (nearCoast ? 250 - Math.abs(groundM - 12) * 4 : -Math.abs(groundM - 12) * 2) +
          localReliefM * 0.25;
      } else if (feature === 'valley') {
        score = basinDepthM * 1.4 + (groundM > 0 ? 180 - Math.min(180, groundM * 0.25) : -350);
        lookHeadingDeg = headingFromDelta(highestDelta[0], highestDelta[1]);
      } else if (feature === 'ridge') {
        score = localReliefM * 1.35 + Math.max(0, groundM) * 0.35 + (groundM > 15 ? 120 : -200);
      } else {
        score = (groundM > 0 ? 250 : -100) + localReliefM * 0.5 + Math.max(0, groundM) * 0.3;
        lookHeadingDeg = isOptionB
          ? st.lookTowardPlusS === false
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

  const minSeparationM = Math.max(600, spec.circumferenceM / (count * 4));
  const picked: VistaCandidate[] = [];
  for (const c of candidates) {
    if (picked.length >= count) break;
    const tooClose = picked.some((p) => {
      const ds = shortestWrapDeltaS(p.absS, c.absS, spec.circumferenceM);
      const du = p.pos.u - c.pos.u;
      return Math.hypot(ds, du) < minSeparationM;
    });
    if (!tooClose) picked.push(c);
  }
  for (const c of candidates) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }

  const safeRing = ringKey.trim() || spec.name;
  const shareUrl = buildShareUrl(safeRing, genId, ends, bands, bandPairs);
  const aglBoostM = feature === 'peak' || feature === 'ridge' ? 110 : 65;

  const vistas: WebMcpLandmarkVistaPoint[] = picked.map((p, idx) => {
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

  const chosenJump = input.jumpToRank !== undefined ? vistas[input.jumpToRank - 1] : undefined;
  const jumpTarget = chosenJump
    ? {
        pos: chosenJump.pos,
        look: [(chosenJump.lookHeadingDeg * Math.PI) / 180, -0.14] as readonly [number, number],
      }
    : undefined;

  return {
    ok: true,
    found: {
      response: {
        ringKey: safeRing,
        habitatClass: resolveWebMcpHabitatClass(spec),
        generatorId: genId,
        generatorLabel: genEntry?.label ?? genId,
        ends,
        bands,
        normalizedBandPairs: bandPairs,
        requestedFeature: feature,
        optionBSafe: vistas.every((v) => v.stripKind !== 'window'),
        registeredGeneratorsCount: catalog.length,
        jumpedToRank: chosenJump ? chosenJump.rank : null,
        vistas,
        shareUrl,
      },
      jumpTarget,
    },
  };
}

/**
 * Computes a compact 12-slice geographic terrain profile digest of the live active world
 * (`arcward_get_terrain_profile`, 18th WebMCP tool).
 */
export function buildWebMcpTerrainProfile(
  spec: Readonly<RingSpec>,
  ringKey: string,
  sampleGroundH?: (ts0: number, s: number, u: number) => number,
): WebMcpTerrainProfileResponse {
  const catalog = listWorldGenerators();
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const genEntry = catalog.find((g) => g.id === genId);
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 1
      ? Math.floor(spec.bands)
      : DEFAULT_RING_BANDS;
  const strips = normalizeOptionBStrips(spec);
  const isCylinder = ends === 'caps';
  const isOptionB = isCylinder && strips.windowStripCount > 0;
  const bandPairs = isOptionB ? strips.landStripCount : 0;
  const stripCount = isOptionB ? strips.stripCount : 0;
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
  let peakStrip: WebMcpTerrainProfileSlice['stripKind'] = 'continuous';

  const crossSection: WebMcpTerrainProfileSlice[] = [];

  for (let i = 0; i < sliceCount; i++) {
    const sFrac = (i + 0.5) / sliceCount;
    const absS = sFrac * spec.circumferenceM;
    let sliceMin = Number.POSITIVE_INFINITY;
    let sliceMax = Number.NEGATIVE_INFINITY;
    let sliceSum = 0;
    const centerPos = posFromAbsS(spec, absS, 0, 0);
    const sliceStrip = classifyWebMcpHabitatStrip(spec, centerPos).stripStatus;

    for (const uf of uFracs) {
      const u = uf * maxU;
      const pos = posFromAbsS(spec, absS, u, 0);
      const rawH = sampleGroundH?.(pos.ts0, pos.s, pos.u);
      const h = rawH !== undefined && Number.isFinite(rawH) ? rawH : 0;

      if (h < minM) minM = h;
      if (h > maxM) maxM = h;
      if (h < sliceMin) sliceMin = h;
      if (h > sliceMax) sliceMax = h;
      sumM += h;
      sliceSum += h;
      sampleCount += 1;
      if (h <= 0) oceanSamples += 1;

      const stripStatus = classifyWebMcpHabitatStrip(spec, pos).stripStatus;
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
  const safeRing = ringKey.trim() || spec.name;
  const recommendedRenderFlags = recommendWebMcpRenderFlags(genId, ends, bandPairs);

  return {
    ringKey: safeRing,
    generatorId: genId,
    generatorLabel: genEntry?.label ?? genId,
    registeredGeneratorsCount: catalog.length,
    habitatClass: resolveWebMcpHabitatClass(spec),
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
    shareUrl: buildShareUrl(safeRing, genId, ends, bands, bandPairs),
  };
}
