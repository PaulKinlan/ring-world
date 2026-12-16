import {
  deltaPosS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import { lineageEntry } from '../../shared/generator-lineage.ts';
import { CURATED_SPOTS_A } from './curated-spots-a.ts';
import { CURATED_SPOTS_B } from './curated-spots-b.ts';
import {
  clampUInsideRing,
  formatDistanceM,
  posFromAbsS,
  resolveOneillBandPairs,
  safeSampleH,
  snapToSafeLandStripS,
} from './geometry.ts';
import {
  CYLINDER_ARRIVAL_MAX_ALT_FRAC,
  FAST_TRAVEL_CATEGORIES,
  FAST_TRAVEL_GENERATOR_CATALOG,
  type FastTravelCategoryId,
  type FastTravelMode,
  FLY_WATER_CLEARANCE_M,
  type GeneratorCuratedSpot,
  getFastTravelGeneratorMeta,
  type HeightSampler,
  type ScenicDestination,
  WALK_EYE_CLEARANCE_M,
} from './types.ts';

export const GENERATOR_CURATED_SPOTS: Readonly<Record<string, readonly GeneratorCuratedSpot[]>> =
  Object.freeze({
    ...CURATED_SPOTS_A,
    ...CURATED_SPOTS_B,
  });

function buildCuratedSpotsForGenerator(
  genId: string,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
  includeGeneratorTag = false,
): readonly ScenicDestination[] {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const halfW = Math.max(64, (Number.isFinite(spec.widthM) ? spec.widthM : 64_000) * 0.5);
  const normOrigin = normalisePos(origin, C);
  const normalizedGenId = genId.trim().toLowerCase();
  const spots =
    lineageEntry(GENERATOR_CURATED_SPOTS, normalizedGenId) ??
    GENERATOR_CURATED_SPOTS['ring-v1'] ??
    [];
  const bandPairs = resolveOneillBandPairs(spec);
  const isCylinder = spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0;
  const cylCapM = isCylinder
    ? Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC))
    : Number.POSITIVE_INFINITY;
  const genMeta = getFastTravelGeneratorMeta(genId);

  return spots.map((spot) => {
    const rawS = floorMod(spot.sFrac * C, C);
    const safeS = bandPairs > 0 ? snapToSafeLandStripS(spec, rawS) : rawS;
    const safeU = clampUInsideRing(spec, spot.uFrac * halfW);
    const basePos = posFromAbsS(safeS, safeU, 0, C);
    const groundH = safeSampleH(sampleHeightM, basePos);
    const overWater = groundH <= 0.25;
    const mode: FastTravelMode = spot.preferFly || overWater ? 'fly' : 'walk';
    let targetH =
      mode === 'fly'
        ? Math.max(
            overWater ? FLY_WATER_CLEARANCE_M : 24,
            Math.max(0, groundH) + spot.preferredAglM,
          )
        : groundH + WALK_EYE_CLEARANCE_M;
    if (isCylinder && targetH > cylCapM) {
      targetH = cylCapM;
    }
    const dist = dhypot(deltaPosS(normOrigin, basePos, C), basePos.u - normOrigin.u);
    return {
      id: `curated-${spot.id}`,
      kind: 'curated',
      label: spot.label,
      subtitle: includeGeneratorTag
        ? `${genMeta.name} · ${spot.tagline} · ${formatDistanceM(dist)} away`
        : `${spot.tagline} · ${formatDistanceM(dist)} away`,
      pos: { ...basePos, h: targetH },
      look: [spot.look[0], clamp(spot.look[1], -1.45, 1.45)],
      mode,
      groundH,
      distanceM: dist,
    };
  });
}

/**
 * Builds 3 generator-curated quick destinations matching `spec.generator`, automatically snapping
 * circumferential positions onto habitable Land Strips on O'Neill Option B cylinders (`bands: 6`
 * & `bands: 3`) and clamping altitudes strictly `<= 0.85 * R` on closed cylinders.
 */
export function buildGeneratorCuratedDestinations(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): readonly ScenicDestination[] {
  const genId =
    typeof spec.generator === 'string' && spec.generator.trim() ? spec.generator.trim() : 'ring-v1';
  return buildCuratedSpotsForGenerator(genId, spec, origin, sampleHeightM, false);
}

/** Filters destinations by whitespace-separated case-insensitive query tokens. */
export function filterFastTravelDestinations(
  destinations: readonly ScenicDestination[],
  rawQuery: string,
): readonly ScenicDestination[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return destinations;
  return destinations.filter((dest) => {
    const hay = `${dest.label} ${dest.subtitle} ${dest.kind} ${dest.mode}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/**
 * Filters curated destinations by biome category chip (`all | habitats | oceans-ice | peaks-canyons |
 * arid-volcanic | lush-wetlands`) and search query. When `category === 'all'` and `rawQuery` is empty,
 * returns the active world's 3 curated stops; otherwise explores matching curated generators safely
 * clamped onto `spec` (Option B Land Strips & `<= 0.85 * R`).
 */
export function filterCuratedCatalogDestinations(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
  category: FastTravelCategoryId,
  rawQuery: string,
): readonly ScenicDestination[] {
  const trimmed = rawQuery.trim();
  if (category === 'all' && !trimmed) {
    return buildGeneratorCuratedDestinations(spec, origin, sampleHeightM);
  }
  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const matchingGens = FAST_TRAVEL_GENERATOR_CATALOG.filter(
    (entry) => category === 'all' || entry.category === category,
  );
  const out: ScenicDestination[] = [];
  for (const meta of matchingGens) {
    const spots = buildCuratedSpotsForGenerator(meta.id, spec, origin, sampleHeightM, true);
    const catLabel = FAST_TRAVEL_CATEGORIES.find((c) => c.id === meta.category)?.label ?? '';
    for (const dest of spots) {
      if (tokens.length === 0) {
        out.push(dest);
        continue;
      }
      const hay =
        `${dest.label} ${dest.subtitle} ${meta.id} ${meta.name} ${catLabel}`.toLowerCase();
      if (tokens.every((t) => hay.includes(t))) {
        out.push(dest);
      }
    }
  }
  return out;
}
