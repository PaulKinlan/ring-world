// Metadata, horizon-cue synthesis, ecological species matching, canonical digest hashing,
// and proximity queries for Signature World Experiences (`packages/worldgen/src/features/experiences/metadata.ts`).
// Pure `@arcward/detmath` + `@arcward/rng` + `@arcward/core` (zero banned `Math.*`, zero `Date`).
import type { Rgb, RingPos } from '@arcward/core';
import type { Pcg32 } from '@arcward/rng';
import type { Species } from '../../life/tree-of-life/index.ts';
import { wrapFeatureAbsS } from '../profiles.ts';
import { wrappedDeltaS, wrappedDistance2D } from './corridors.ts';
import type {
  ExperienceDielWindow,
  ExperienceHorizonCue,
  ExperienceHorizonCueKind,
  NearestWorldExperience,
  WorldExperience,
  WorldExperienceDeck,
  WorldExperienceKind,
} from './types.ts';

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;

const CUE_DEFAULTS: Readonly<
  Record<
    WorldExperienceKind,
    {
      readonly kind: ExperienceHorizonCueKind;
      readonly cueRadiusM: number;
      readonly discoveryRadiusM: number;
      readonly harmonicBaseHz: number | null;
      readonly peakWindow: ExperienceDielWindow;
      readonly fallbackTint: Rgb;
    }
  >
> = {
  'monolith-sanctuary': {
    kind: 'light-shaft',
    cueRadiusM: 5_400,
    discoveryRadiusM: 240,
    harmonicBaseHz: 110,
    peakWindow: 'dawn',
    fallbackTint: [0.96, 0.86, 0.62],
  },
  'biolum-bloom-valley': {
    kind: 'dusk-bloom-glow',
    cueRadiusM: 4_200,
    discoveryRadiusM: 280,
    harmonicBaseHz: null,
    peakWindow: 'dusk',
    fallbackTint: [0.34, 0.92, 0.78],
  },
  'tidal-mirror-basin': {
    kind: 'tidal-glint',
    cueRadiusM: 4_800,
    discoveryRadiusM: 320,
    harmonicBaseHz: null,
    peakWindow: 'day',
    fallbackTint: [0.76, 0.9, 0.98],
  },
  'geothermal-updraft-spire': {
    kind: 'thermal-plume',
    cueRadiusM: 6_000,
    discoveryRadiusM: 260,
    harmonicBaseHz: 146.83,
    peakWindow: 'any',
    fallbackTint: [0.95, 0.74, 0.56],
  },
  'migration-corridor': {
    kind: 'migration-ribbon',
    cueRadiusM: 5_200,
    discoveryRadiusM: 360,
    harmonicBaseHz: null,
    peakWindow: 'dawn',
    fallbackTint: [0.88, 0.84, 0.72],
  },
};

const TITLE_ADJECTIVES: Readonly<Record<WorldExperienceKind, readonly string[]>> = {
  'monolith-sanctuary': ['Silent', 'Resonant', 'Sunken', 'Weathered', 'Astral', 'Carved'],
  'biolum-bloom-valley': ['Luminous', 'Twilight', 'Sporelit', 'Lantern', 'Glimmer', 'Nocturne'],
  'tidal-mirror-basin': ['Stillwater', 'Silver', 'Glass', 'Calm', 'Becalmed', 'Reflective'],
  'geothermal-updraft-spire': ['Thermal', 'Rising', 'Vapour', 'Cinder', 'Updraft', 'Vented'],
  'migration-corridor': ['Wandering', 'Windborne', 'Seasonal', 'Pilgrim', 'Drifting', 'Crossing'],
};

const TITLE_NOUNS: Readonly<Record<WorldExperienceKind, readonly string[]>> = {
  'monolith-sanctuary': ['Monolith Sanctuary', 'Stele Court', 'Pillar Cloister', 'Relay Shrine'],
  'biolum-bloom-valley': ['Bloom Valley', 'Canopy Hollow', 'Glow Basin', 'Frond Glen'],
  'tidal-mirror-basin': ['Mirror Basin', 'Tidal Flats', 'Sky Lagoon', 'Salt Mirror'],
  'geothermal-updraft-spire': ['Updraft Spire', 'Thermal Chimney', 'Plume Crag', 'Vent Needle'],
  'migration-corridor': ['Migration Corridor', 'Crossing Ribbon', 'Herd Way', 'Skyway Pass'],
};

function fnvMixStr(hash: bigint, value: string): bigint {
  let h = hash;
  for (let i = 0; i < value.length; i++) {
    h ^= BigInt(value.charCodeAt(i) & 0xff);
    h = (h * FNV64_PRIME) & MASK64;
  }
  h ^= 0x1fn;
  return (h * FNV64_PRIME) & MASK64;
}

function fnvMixInt(hash: bigint, value: number): bigint {
  return fnvMixStr(hash, String(Math.round(value)));
}

/** Computes a canonical 64-bit FNV-1a hex digest for golden parity verification. */
export function hashWorldExperienceDeck(deck: Omit<WorldExperienceDeck, 'digest'>): string {
  let h = FNV64_OFFSET;
  h = fnvMixStr(h, deck.ringKey);
  h = fnvMixStr(h, deck.seed.toString(16));
  h = fnvMixInt(h, deck.regionIndexS);
  h = fnvMixInt(h, deck.regionIndexU);
  h = fnvMixInt(h, deck.experiences.length);
  for (const exp of deck.experiences) {
    h = fnvMixStr(h, exp.id);
    h = fnvMixStr(h, exp.kind);
    h = fnvMixInt(h, exp.absS * 10);
    h = fnvMixInt(h, exp.pos.u * 10);
    h = fnvMixInt(h, exp.elevationM * 10);
    h = fnvMixStr(h, exp.provinceId);
    h = fnvMixStr(h, exp.culture.styleFamily);
    h = fnvMixInt(h, exp.culture.cultureSeed);
    h = fnvMixStr(h, exp.ecology.primarySpeciesId);
    h = fnvMixStr(h, exp.horizonCue.kind);
    h = fnvMixInt(h, (exp.horizonCue.harmonicHz ?? 0) * 100);
    if (exp.corridor) {
      h = fnvMixInt(h, exp.corridor.totalLengthM * 10);
      for (const wp of exp.corridor.waypoints) {
        h = fnvMixInt(h, wp.absS * 10);
        h = fnvMixInt(h, wp.pos.u * 10);
        h = fnvMixInt(h, wp.groundHeightM * 10);
      }
    }
  }
  return h.toString(16).padStart(16, '0');
}

/** Picks the best-fitting native species from a province assemblage for `kind`. */
export function pickSpeciesForKind(
  kind: WorldExperienceKind,
  speciesList: readonly Species[],
  assemblageIds: readonly string[],
): Species | null {
  if (speciesList.length === 0) return null;
  const byId = new Map<string, Species>();
  for (const s of speciesList) byId.set(s.id, s);

  const pool: Species[] = [];
  for (const id of assemblageIds) {
    const sp = byId.get(id);
    if (sp) pool.push(sp);
  }
  const searchList = pool.length > 0 ? pool : speciesList;

  let best = searchList[0] ?? null;
  let bestScore = -1e9;
  for (const sp of searchList) {
    let score = 0;
    if (kind === 'biolum-bloom-valley') {
      score += sp.kingdom === 'flora' ? 40 : sp.kingdom === 'drifters' ? 15 : 0;
      if (sp.habitat === 'land') score += 10;
    } else if (kind === 'migration-corridor') {
      score += sp.kingdom === 'fauna' ? 40 : sp.kingdom === 'drifters' ? 20 : 0;
      if (sp.habitat === 'land' || sp.habitat === 'air') score += 15;
    } else if (kind === 'geothermal-updraft-spire') {
      score += sp.habitat === 'air' ? 45 : sp.kingdom === 'fauna' ? 25 : 5;
    } else if (kind === 'tidal-mirror-basin') {
      score += sp.habitat === 'sea' ? 45 : sp.kingdom === 'drifters' ? 20 : 5;
    } else {
      score += sp.habitat === 'land' ? 25 : 10;
    }
    if (score > bestScore) {
      bestScore = score;
      best = sp;
    }
  }
  return best;
}

/** Synthesizes deterministic naturalist title and 1-sentence field note for an experience. */
export function buildExperienceText(
  kind: WorldExperienceKind,
  provinceName: string,
  styleFamily: string,
  duskResponse: string,
  rng: Pcg32,
): { readonly title: string; readonly fieldNote: string } {
  const adj = rng.pick(TITLE_ADJECTIVES[kind]);
  const noun = rng.pick(TITLE_NOUNS[kind]);
  const title = `${adj} ${noun}`;

  switch (kind) {
    case 'monolith-sanctuary':
      return {
        title,
        fieldNote: `Weathered ${styleFamily} steles rise above ${provinceName}, catching low shafts of ringlight across carved terraces.`,
      };
    case 'biolum-bloom-valley':
      return {
        title,
        fieldNote: `Native canopy flora in ${provinceName} gathers into a sheltered hollow whose dusk ${duskResponse} lights the valley floor.`,
      };
    case 'tidal-mirror-basin':
      return {
        title,
        fieldNote: `A wide shallow basin along ${provinceName} reflects the overhead arc in a calm metallic sheen visible from afar.`,
      };
    case 'geothermal-updraft-spire':
      return {
        title,
        fieldNote: `Warm convective plumes lift off high bedrock in ${provinceName}, drawing soaring wildlife into steady thermal columns.`,
      };
    case 'migration-corridor':
      return {
        title,
        fieldNote: `Ring-native herds and flyers trace a recurring seasonal ribbon across ${provinceName} between sheltered foraging grounds.`,
      };
  }
}

/** Synthesizes subtle diegetic Horizon Pull cue parameters blended with the species palette. */
export function buildHorizonCue(
  kind: WorldExperienceKind,
  species: Species | null,
  rng: Pcg32,
): ExperienceHorizonCue {
  const cfg = CUE_DEFAULTS[kind];
  const harmonicHz =
    cfg.harmonicBaseHz !== null
      ? Math.round(cfg.harmonicBaseHz * (0.92 + rng.nextFloat() * 0.24) * 100) / 100
      : null;
  const tintRgb: Rgb = species
    ? [
        Math.round((cfg.fallbackTint[0] * 0.55 + species.accentColour[0] * 0.45) * 1000) / 1000,
        Math.round((cfg.fallbackTint[1] * 0.55 + species.accentColour[1] * 0.45) * 1000) / 1000,
        Math.round((cfg.fallbackTint[2] * 0.55 + species.accentColour[2] * 0.45) * 1000) / 1000,
      ]
    : cfg.fallbackTint;

  return {
    kind: cfg.kind,
    cueRadiusM: cfg.cueRadiusM,
    discoveryRadiusM: cfg.discoveryRadiusM,
    harmonicHz,
    peakWindow: cfg.peakWindow,
    tintRgb,
  };
}

/**
 * Returns the nearest Signature World Experience in `deck` relative to `pos` on a ring of
 * `circumferenceM` metres, along with diegetic cue/discovery radius flags (`O(N <= 5)`).
 */
export function nearestWorldExperience(
  deck: WorldExperienceDeck,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'>,
  circumferenceM: number,
): NearestWorldExperience | null {
  if (!deck || !Array.isArray(deck.experiences) || deck.experiences.length === 0) return null;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  const queryAbsS = wrapFeatureAbsS(
    Number.isFinite(pos?.ts0) ? pos.ts0 : 0,
    Number.isFinite(pos?.s) ? pos.s : 0,
    circumferenceM,
  );
  const queryU = Number.isFinite(pos?.u) ? pos.u : 0;

  let best: NearestWorldExperience | null = null;
  for (let i = 0; i < deck.experiences.length; i++) {
    const exp = deck.experiences[i] as WorldExperience;
    const ds = wrappedDeltaS(queryAbsS, exp.absS, circumferenceM);
    const du = exp.pos.u - queryU;
    const dist = wrappedDistance2D(queryAbsS, queryU, exp.absS, exp.pos.u, circumferenceM);
    if (!best || dist < best.distanceM) {
      best = {
        experience: exp,
        distanceM: dist,
        deltaS: ds,
        deltaU: du,
        insideCueRadius: dist <= exp.horizonCue.cueRadiusM,
        insideDiscoveryRadius: dist <= exp.horizonCue.discoveryRadiusM,
      };
    }
  }
  return best;
}

/** Returns all experiences in `deck` within `radiusM` of `pos`, sorted nearest-first. */
export function experiencesWithinRadius(
  deck: WorldExperienceDeck,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'>,
  radiusM: number,
  circumferenceM: number,
): readonly NearestWorldExperience[] {
  if (!deck || !Array.isArray(deck.experiences) || deck.experiences.length === 0) return [];
  if (!Number.isFinite(radiusM) || radiusM < 0) return [];
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return [];

  const queryAbsS = wrapFeatureAbsS(
    Number.isFinite(pos?.ts0) ? pos.ts0 : 0,
    Number.isFinite(pos?.s) ? pos.s : 0,
    circumferenceM,
  );
  const queryU = Number.isFinite(pos?.u) ? pos.u : 0;

  const hits: NearestWorldExperience[] = [];
  for (let i = 0; i < deck.experiences.length; i++) {
    const exp = deck.experiences[i] as WorldExperience;
    const ds = wrappedDeltaS(queryAbsS, exp.absS, circumferenceM);
    const du = exp.pos.u - queryU;
    const dist = wrappedDistance2D(queryAbsS, queryU, exp.absS, exp.pos.u, circumferenceM);
    if (dist <= radiusM) {
      hits.push({
        experience: exp,
        distanceM: dist,
        deltaS: ds,
        deltaU: du,
        insideCueRadius: dist <= exp.horizonCue.cueRadiusM,
        insideDiscoveryRadius: dist <= exp.horizonCue.discoveryRadiusM,
      });
    }
  }
  hits.sort((a, b) => a.distanceM - b.distanceM);
  return hits;
}
