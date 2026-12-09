// Remote Headless MCP v4 pure-CPU astrophysics profile (`get_habitat_profile`) and
// pluggable world-generator terrain preview (`preview_world_generator`).
// All physical quantities derive from `docs/design/01-physics-and-scale.md` and `RingSpec`.
import { normaliseRingName } from '@arcward/address';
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
import { classifyHabitatStrip, type HabitatStripStatus } from './habitat.ts';

const STANDARD_GRAVITY_MPS2 = 9.80665;
const PREVIEW_GRID_S = 8;
const PREVIEW_GRID_U = 8;
const DEFAULT_PREVIEW_SEED = 'amber-hollow';
const LAUNCH_BASE_URL = 'https://arcward.app';

export interface GravityProfileSample {
  readonly altitudeM: number;
  readonly gravityG: number;
  readonly gravityMps2: number;
  readonly effectiveWeightPct: number;
}

export interface CoriolisProfile {
  readonly omegaRadPerS: number;
  readonly at10MpsMps2: number;
  readonly at100MpsMps2: number;
  readonly at10MpsG: number;
  readonly at100MpsG: number;
}

export interface OptionBStripProfile {
  readonly stripCount: number;
  readonly landStripCount: number;
  readonly windowStripCount: number;
  readonly stripWidthM: number;
  readonly stripArcDeg: number;
  readonly currentStripStatus: HabitatStripStatus;
  readonly currentStripIndex: number;
  readonly mirrorAngleDeg: number;
}

export interface HabitatPhysicsProfile {
  readonly name: string;
  readonly ringClass: string;
  readonly condition: string;
  readonly ends: RingEnds;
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
  readonly lightKind: RingSpec['light']['kind'];
  readonly atmosphereDensity: number;
  readonly atmosphereHaze: number;
  readonly gravityProfile: readonly GravityProfileSample[];
  readonly coriolis: CoriolisProfile;
  readonly optionBStrips: OptionBStripProfile | null;
}

export interface PreviewWorldGeneratorInput {
  readonly generator: string;
  readonly seed?: string;
  readonly ends?: RingEnds;
  readonly bands?: number;
}

export interface PreviewWorldGeneratorResult {
  readonly generator: {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
    readonly supportsEnds: readonly RingEnds[];
    readonly supportsBanded: boolean;
  };
  readonly ringKey: string;
  readonly ends: RingEnds;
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

export type PreviewWorldGeneratorOutcome =
  | { readonly ok: true; readonly preview: PreviewWorldGeneratorResult }
  | { readonly ok: false; readonly message: string };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1_000) / 1_000;
}

function round5(n: number): number {
  return Math.round(n * 100_000) / 100_000;
}

function deriveDayLengthS(spec: RingSpec): number {
  if (spec.light.kind === 'orbital') return spec.light.orbit.dayLengthS;
  if (spec.light.kind === 'artificial') return spec.light.artificial.dayLengthS;
  const count = Math.max(1, spec.light.plates.count);
  return spec.light.plates.periodS / count;
}

/**
 * Computes physical astrophysics for the active Ringworld or O'Neill Cylinder (`get_habitat_profile`).
 * Gravity profile evaluates `g(h) = g_surface * max(0, 1 - h / R)` at `0 m`, `500 m`, `1,500 m`,
 * and `0.9 * R`, plus Coriolis acceleration `2 * omega * v` and Option B strip geometry.
 */
export function buildHabitatProfile(spec: RingSpec, pos: Readonly<RingPos>): HabitatPhysicsProfile {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 1
      ? Math.floor(spec.bands)
      : DEFAULT_RING_BANDS;
  const generator = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const isCylinder = ends === 'caps';

  const radiusM = Math.max(1, spec.radiusM);
  const surfaceGravityG = Math.max(0, spec.gravityG);
  const surfaceGravityMps2 = surfaceGravityG * STANDARD_GRAVITY_MPS2;
  const rimSpeedMps =
    Number.isFinite(spec.spinMps) && spec.spinMps > 0
      ? spec.spinMps
      : Math.sqrt(Math.max(0, surfaceGravityMps2 * radiusM));
  const omegaRadPerS = rimSpeedMps / radiusM;
  const spinPeriodS =
    Number.isFinite(spec.rotationS) && spec.rotationS > 0
      ? spec.rotationS
      : rimSpeedMps > 0
        ? (2 * Math.PI * radiusM) / rimSpeedMps
        : 0;

  const sampleAltitudesM = [0, 500, 1_500, round1(radiusM * 0.9)];
  const gravityProfile: GravityProfileSample[] = sampleAltitudesM.map((altitudeM) => {
    const scale = Math.max(0, 1 - altitudeM / radiusM);
    const gG = surfaceGravityG * scale;
    const gMps2 = surfaceGravityMps2 * scale;
    return {
      altitudeM,
      gravityG: round3(gG),
      gravityMps2: round3(gMps2),
      effectiveWeightPct: round1(scale * 100),
    };
  });

  const at10MpsMps2 = 2 * omegaRadPerS * 10;
  const at100MpsMps2 = 2 * omegaRadPerS * 100;
  const coriolis: CoriolisProfile = {
    omegaRadPerS: round5(omegaRadPerS),
    at10MpsMps2: round3(at10MpsMps2),
    at100MpsMps2: round3(at100MpsMps2),
    at10MpsG: round5(at10MpsMps2 / STANDARD_GRAVITY_MPS2),
    at100MpsG: round5(at100MpsMps2 / STANDARD_GRAVITY_MPS2),
  };

  let optionBStrips: OptionBStripProfile | null = null;
  if (isCylinder && bands >= 2) {
    const stripCount = bands % 2 === 0 ? bands : bands * 2;
    const classified = classifyHabitatStrip(spec, pos);
    optionBStrips = {
      stripCount,
      landStripCount: stripCount / 2,
      windowStripCount: stripCount / 2,
      stripWidthM: round1(spec.circumferenceM / stripCount),
      stripArcDeg: round1(360 / stripCount),
      currentStripStatus: classified.stripStatus,
      currentStripIndex: classified.stripIndex,
      mirrorAngleDeg: 45,
    };
  }

  return {
    name: spec.name,
    ringClass: spec.ringClass,
    condition: spec.condition,
    ends,
    bands,
    generator,
    isCylinder,
    radiusM: round1(radiusM),
    interiorDiameterM: round1(radiusM * 2),
    widthM: round1(spec.widthM),
    circumferenceM: round1(spec.circumferenceM),
    rimWallHeightM: round1(spec.rimWallHeightM),
    surfaceGravityG: round3(surfaceGravityG),
    surfaceGravityMps2: round3(surfaceGravityMps2),
    rimSpeedMps: round1(rimSpeedMps),
    spinPeriodS: round1(spinPeriodS),
    dayLengthS: round1(deriveDayLengthS(spec)),
    lightKind: spec.light.kind,
    atmosphereDensity: round3(spec.atmosphere.density),
    atmosphereHaze: round3(spec.atmosphere.haze),
    gravityProfile,
    coriolis,
    optionBStrips,
  };
}

function sanitizePreviewRingKey(rawSeed: string | undefined, ends: RingEnds): string {
  const fallback = ends === 'caps' ? 'island-three' : DEFAULT_PREVIEW_SEED;
  const trimmed = rawSeed?.trim() ?? '';
  if (!trimmed) return fallback;
  // Normalize via @arcward/address so preview seed hashes identically to launchUrl parseAddress(),
  // then enforce a strict ASCII [a-z0-9-] slug (blocking "..", ".", "---", "_", and uppercase drift).
  const slug = normaliseRingName(trimmed)
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    return fallback;
  }
  return slug;
}

/**
 * Dynamically previews any registered `@arcward/worldgen` generator (`preview_world_generator`):
 * validates generator & `ends` compatibility, samples a fast deterministic 64-point terrain grid,
 * and constructs a validated shareable `launchUrl`.
 */
export function previewWorldGenerator(
  input: PreviewWorldGeneratorInput,
): PreviewWorldGeneratorOutcome {
  const genId = input.generator.trim();
  const catalog = listWorldGenerators();
  const entry = catalog.find((g) => g.id === genId);
  if (!entry) {
    const known = catalog.map((g) => g.id).join(', ');
    return {
      ok: false,
      message: `unknown world generator "${genId}" (registered: ${known})`,
    };
  }

  const ends: RingEnds = input.ends ?? entry.supportsEnds[0] ?? DEFAULT_RING_ENDS;
  if (!entry.supportsEnds.includes(ends)) {
    return {
      ok: false,
      message: `generator "${entry.id}" does not support ends="${ends}" (supported: ${entry.supportsEnds.join(', ')})`,
    };
  }

  const supportsBanded =
    entry.supportsEnds.includes('caps') &&
    (entry.id.includes('banded') || /band|window/i.test(entry.summary));
  const defaultBands = ends === 'caps' && supportsBanded ? 6 : DEFAULT_RING_BANDS;
  const requestedBands =
    input.bands !== undefined ? Math.max(1, Math.min(12, Math.floor(input.bands))) : defaultBands;
  const bands = ends === 'caps' ? requestedBands : DEFAULT_RING_BANDS;

  const ringKey = sanitizePreviewRingKey(input.seed, ends);

  const baseOverrides: RingOverrides =
    ends === 'caps'
      ? {
          ...cylinderPresets.islandThree,
          ends: 'caps',
          bands,
          generator: entry.id as WorldGeneratorId,
        }
      : {
          ends: 'rim',
          bands: DEFAULT_RING_BANDS,
          generator: entry.id as WorldGeneratorId,
        };

  const { spec } = ringSpecFromName(ringKey, baseOverrides);
  const ctx = ringContext(spec);

  const tilesPerRing = Math.max(1, Math.floor(spec.circumferenceM / TILE_BASE_M));
  const halfSampleW = spec.widthM * 0.35;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  let sumH = 0;
  let oceanCount = 0;
  let sampleCount = 0;

  for (let si = 0; si < PREVIEW_GRID_S; si++) {
    const absS = ((si + 0.5) / PREVIEW_GRID_S) * spec.circumferenceM;
    const rawTile = Math.floor(absS / TILE_BASE_M);
    const ts0 = floorMod(rawTile, tilesPerRing);
    const s = absS - rawTile * TILE_BASE_M;
    for (let ui = 0; ui < PREVIEW_GRID_U; ui++) {
      const fracU = (ui + 0.5) / PREVIEW_GRID_U;
      const u = (fracU * 2 - 1) * halfSampleW;
      const h = heightAt(ctx, ts0, s, u);
      if (!Number.isFinite(h)) continue;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      sumH += h;
      if (h <= 0) oceanCount += 1;
      sampleCount += 1;
    }
  }

  const meanElevationM = sampleCount > 0 ? sumH / sampleCount : 0;
  const oceanFraction = sampleCount > 0 ? oceanCount / sampleCount : 0;

  const flags = ['living-explore', ...(ends === 'caps' ? ['oneill-cylinder'] : [])];
  const params = new URLSearchParams();
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('cylinder', bands >= 2 ? 'island-three-banded' : 'island-three');
    if (bands >= 2) params.set('bands', String(bands));
  }
  if (entry.id !== DEFAULT_WORLD_GENERATOR) params.set('gen', entry.id);
  params.set('flags', flags.join(','));
  const launchUrl = `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;

  return {
    ok: true,
    preview: {
      generator: {
        id: entry.id,
        label: entry.label,
        summary: entry.summary,
        supportsEnds: [...entry.supportsEnds],
        supportsBanded,
      },
      ringKey,
      ends,
      bands,
      spec: {
        radiusM: round1(spec.radiusM),
        interiorDiameterM: round1(spec.radiusM * 2),
        widthM: round1(spec.widthM),
        circumferenceM: round1(spec.circumferenceM),
        gravityG: round3(spec.gravityG),
      },
      terrainPreview: {
        sampleCount,
        minElevationM: sampleCount > 0 ? round1(minH) : 0,
        maxElevationM: sampleCount > 0 ? round1(maxH) : 0,
        meanElevationM: round1(meanElevationM),
        oceanFraction: round3(oceanFraction),
      },
      launchUrl,
    },
  };
}
