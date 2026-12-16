// World-aware deterministic scenic tour routes for `?flags=scenic-tour`.
// Generates 5 tailored stops for Open Ring architectures vs O'Neill Cylinders (Option A & Option B)
// using WeakMap-cached `@arcward/worldgen` terrain heights and wrap-safe ring coordinates.
import type { RingPos, RingSpec } from '@arcward/core';
import { buildOneillRoute, buildOpenRingRoutePayload } from './routes/builder.ts';
import {
  buildScenicTourShareUrl,
  classifyOneillWorldKind,
  computeScenicLegMetrics,
  formatScenicLegDistance,
  getGround,
  isScenicPosOnOptionBWindow,
  normalizeAltitudeProfile,
  normalizeOptionBBandPairs,
  wrapScenicAbsS,
} from './routes/geometry.ts';
import { createScenicProfileRegistry } from './routes/profiles.ts';
import {
  type BuildScenicTourOptions,
  CYLINDER_MAX_H_FRAC,
  SCENIC_ALTITUDE_PROFILE_LABELS,
  SCENIC_ALTITUDE_PROFILE_SCALES,
  SCENIC_ALTITUDE_PROFILES,
  SCENIC_TOUR_FLAG,
  SCENIC_TOUR_HOTKEY_CODE,
  type ScenicAltitudeProfile,
  type ScenicCylinderWorldKind,
  type ScenicGeneratorStopCopy,
  type ScenicGeneratorTourProfile,
  type ScenicLegMetrics,
  type ScenicTourShareUrlOptions,
  type ScenicTourStop,
} from './routes/types.ts';

export type ScenicTourWorldKind = 'ringworld' | ScenicCylinderWorldKind;

export interface ScenicTourRoute {
  readonly kind: ScenicTourWorldKind;
  readonly generatorId: string;
  readonly title: string;
  readonly altitudeProfile: ScenicAltitudeProfile;
  readonly stops: readonly ScenicTourStop[];
}

export {
  type BuildScenicTourOptions,
  buildScenicTourShareUrl,
  CYLINDER_MAX_H_FRAC,
  computeScenicLegMetrics,
  formatScenicLegDistance,
  isScenicPosOnOptionBWindow,
  normalizeOptionBBandPairs,
  SCENIC_ALTITUDE_PROFILE_LABELS,
  SCENIC_ALTITUDE_PROFILE_SCALES,
  SCENIC_ALTITUDE_PROFILES,
  SCENIC_TOUR_FLAG,
  SCENIC_TOUR_HOTKEY_CODE,
  type ScenicAltitudeProfile,
  type ScenicGeneratorStopCopy,
  type ScenicGeneratorTourProfile,
  type ScenicLegMetrics,
  type ScenicTourShareUrlOptions,
  type ScenicTourStop,
  wrapScenicAbsS,
};

const IMPACT_SPIRE_PROFILE: Readonly<Record<string, ScenicGeneratorTourProfile>> = {
  'fist-of-god-v1': {
    generatorId: 'fist-of-god-v1',
    title: 'Impact Spire & Basin Tour',
    stops: [
      {
        label: 'Basalt Crater Rim',
        subtitle: 'Low pass across the volcanic impact rim and sunken turquoise moat',
        aglM: 42,
      },
      {
        label: 'Impact Spire Crest',
        subtitle: 'Climbing beside the monumental terraced mountain piercing the cloud deck',
        aglM: 88,
      },
      {
        label: 'Ejecta Valley Sweep',
        subtitle: 'Gliding across radiating impact valleys and highland scree fans',
        aglM: 60,
      },
      {
        label: 'Spire Shadow Arch Vista',
        subtitle: 'Framing the towering peak silhouette beneath the overhead Open Ring arch',
        aglM: 195,
      },
      {
        label: 'Titan Crater Horizon Cruise',
        subtitle: '720 m AGL panorama circling the Impact Spire summit and outer plains',
        aglM: 720,
      },
    ],
  },
};

const profileRegistry = createScenicProfileRegistry(IMPACT_SPIRE_PROFILE);

/** Generator ids with a hand-written Scenic Tour itinerary. Any other generator gets a derived one. */
export const SCENIC_TOUR_CURATED_GENERATORS: readonly string[] = profileRegistry.curatedGenerators;

/** Returns true when `generatorId` has a bespoke hand-written Scenic Tour itinerary. */
export function hasCuratedScenicGeneratorProfile(generatorId?: string): boolean {
  return profileRegistry.hasCuratedScenicGeneratorProfile(generatorId);
}

/** Resolves a tailored scenic tour profile for any pluggable world generator ID (with graceful fallback). */
export function getScenicGeneratorProfile(generatorId?: string): ScenicGeneratorTourProfile {
  return profileRegistry.getScenicGeneratorProfile(generatorId);
}

/** Classifies a ring spec as an open-arch ring, Continuous O'Neill, or Banded O'Neill habitat. */
export function classifyScenicWorldKind(spec: RingSpec | null | undefined): ScenicTourWorldKind {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return 'ringworld';
  }
  return classifyOneillWorldKind(spec);
}

/** Builds a deterministic 5-stop scenic flyover route tailored to `spec` around `originPos`. */
export function buildScenicTourRoute(
  spec: RingSpec,
  originPos: RingPos,
  opts: BuildScenicTourOptions = {},
): ScenicTourRoute {
  const safeOpts: BuildScenicTourOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const ground = safeOpts.ground ?? getGround(spec);
  const altitudeProfile = normalizeAltitudeProfile(safeOpts.altitudeProfile);
  if (spec.ends === 'caps') {
    return buildOneillRoute(spec, originPos, ground, altitudeProfile);
  }
  const profile = getScenicGeneratorProfile(spec.generator);
  return {
    kind: 'ringworld',
    ...buildOpenRingRoutePayload(spec, originPos, ground, altitudeProfile, profile),
  };
}
