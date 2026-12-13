// Horizon-cue synthesis, lore concept extraction, canonical digest hashing, and O(N <= 5)
// proximity queries for Signature World Experiences (`packages/worldgen/src/features/experiences/metadata.ts`).
// Pure `@arcward/detmath` + `@arcward/rng` + `@arcward/core` (zero banned `Math.*`, zero `Date`).
import type { Rgb, RingPos } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import type { Biosphere } from '../../life/tree-of-life/index.ts';
import type { LoreConceptId, RingHistory, SiteInscription } from '../../lore/index.ts';
import { wrapFeatureAbsS } from '../profiles.ts';
import { wrappedDeltaS, wrappedDistance2D } from './corridors.ts';
import type {
  ExperiencePeakWindow,
  HorizonCueKind,
  NearestExperienceSite,
  WorldExperienceDeck,
  WorldExperienceKind,
  WorldExperienceSite,
} from './types.ts';

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;

interface KindSpecProfile {
  readonly cueKind: HorizonCueKind;
  readonly peakWindow: ExperiencePeakWindow;
  readonly cueRangeM: number;
  readonly discoveryRadiusM: number;
  readonly siteRadiusM: number;
  readonly harmonicBaseHz: number | null;
  readonly baseTint: Rgb;
}

const KIND_PROFILES: Readonly<Record<WorldExperienceKind, KindSpecProfile>> = {
  'monolith-sanctuary': {
    cueKind: 'light-shaft',
    peakWindow: 'golden-hour',
    cueRangeM: 12_000,
    discoveryRadiusM: 220,
    siteRadiusM: 180,
    harmonicBaseHz: 110,
    baseTint: [0.96, 0.88, 0.68],
  },
  'biolum-bloom-valley': {
    cueKind: 'dusk-glow',
    peakWindow: 'dusk-night',
    cueRangeM: 9_000,
    discoveryRadiusM: 260,
    siteRadiusM: 260,
    harmonicBaseHz: null,
    baseTint: [0.34, 0.92, 0.8],
  },
  'tidal-mirror-basin': {
    cueKind: 'mirror-glint',
    peakWindow: 'golden-hour',
    cueRangeM: 10_000,
    discoveryRadiusM: 300,
    siteRadiusM: 320,
    harmonicBaseHz: null,
    baseTint: [0.78, 0.91, 0.98],
  },
  'geothermal-updraft-spire': {
    cueKind: 'thermal-flock',
    peakWindow: 'any',
    cueRangeM: 14_000,
    discoveryRadiusM: 240,
    siteRadiusM: 200,
    harmonicBaseHz: 146.83,
    baseTint: [0.95, 0.76, 0.58],
  },
  'migration-corridor': {
    cueKind: 'migration-ribbon',
    peakWindow: 'midday',
    cueRangeM: 11_000,
    discoveryRadiusM: 340,
    siteRadiusM: 350,
    harmonicBaseHz: null,
    baseTint: [0.88, 0.84, 0.72],
  },
};

const FALLBACK_MONOLITH_CONCEPTS: readonly LoreConceptId[] = [
  'origin',
  'signal',
  'foundation',
  'vault',
  'quiet',
];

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

/** Computes a canonical 64-bit FNV-1a hex digest over all sites and corridor waypoints. */
export function hashWorldExperienceDeck(deck: Omit<WorldExperienceDeck, 'digest'>): string {
  let h = FNV64_OFFSET;
  h = fnvMixStr(h, deck.ringKey);
  h = fnvMixInt(h, deck.anchorPos.ts0);
  h = fnvMixInt(h, deck.anchorPos.s * 10);
  h = fnvMixInt(h, deck.anchorPos.u * 10);
  h = fnvMixInt(h, deck.sites.length);
  for (const site of deck.sites) {
    h = fnvMixStr(h, site.id);
    h = fnvMixStr(h, site.kind);
    h = fnvMixInt(h, site.pos.ts0);
    h = fnvMixInt(h, site.pos.s * 10);
    h = fnvMixInt(h, site.pos.u * 10);
    h = fnvMixInt(h, site.pos.h * 10);
    h = fnvMixStr(h, site.provinceStyleId);
    h = fnvMixInt(h, site.nameSeed);
    h = fnvMixInt(h, site.cueRangeM);
    h = fnvMixStr(h, site.cueKind);
    h = fnvMixStr(h, site.peakWindow);
    h = fnvMixInt(h, site.updraftMps * 100);
    h = fnvMixStr(h, site.builderStyleFamily);
    if (site.inscriptionConcepts) {
      for (const c of site.inscriptionConcepts) h = fnvMixStr(h, c);
    }
    if (site.corridorWaypoints) {
      h = fnvMixInt(h, site.corridorWaypoints.length);
      for (const wp of site.corridorWaypoints) {
        h = fnvMixInt(h, wp.ts0);
        h = fnvMixInt(h, wp.s * 10);
        h = fnvMixInt(h, wp.u * 10);
        h = fnvMixInt(h, wp.h * 10);
      }
    }
  }
  return h.toString(16).padStart(16, '0');
}

/** Derives cue visual/acoustic metadata and thermal updraft parameters for `kind`. */
export function synthesizeSiteMetadata(
  kind: WorldExperienceKind,
  biosphere: Biosphere,
  rng: Pcg32,
): {
  readonly cueKind: HorizonCueKind;
  readonly peakWindow: ExperiencePeakWindow;
  readonly cueRangeM: number;
  readonly discoveryRadiusM: number;
  readonly radiusM: number;
  readonly updraftMps: number;
  readonly harmonicHz: number | null;
  readonly cueRgb: Rgb;
} {
  const cfg = KIND_PROFILES[kind];
  const updraftMps =
    kind === 'geothermal-updraft-spire' ? Math.round((6.0 + rng.nextFloat() * 8.0) * 100) / 100 : 0;
  const harmonicHz =
    cfg.harmonicBaseHz !== null
      ? Math.round(cfg.harmonicBaseHz * (0.92 + rng.nextFloat() * 0.24) * 100) / 100
      : null;

  const bioTint =
    kind === 'biolum-bloom-valley' ? biosphere.secondaryLeafRgb : biosphere.primaryLeafRgb;
  const bioMix = kind === 'biolum-bloom-valley' ? 0.55 : 0.28;
  const baseMix = 1 - bioMix;
  const cueRgb: Rgb = [
    Math.round(clamp(cfg.baseTint[0] * baseMix + bioTint[0] * bioMix, 0, 1) * 1000) / 1000,
    Math.round(clamp(cfg.baseTint[1] * baseMix + bioTint[1] * bioMix, 0, 1) * 1000) / 1000,
    Math.round(clamp(cfg.baseTint[2] * baseMix + bioTint[2] * bioMix, 0, 1) * 1000) / 1000,
  ];

  return {
    cueKind: cfg.cueKind,
    peakWindow: cfg.peakWindow,
    cueRangeM: cfg.cueRangeM,
    discoveryRadiusM: cfg.discoveryRadiusM,
    radiusM: cfg.siteRadiusM,
    updraftMps,
    harmonicHz,
    cueRgb,
  };
}

/** Extracts exactly 3 coherent `LoreConceptId`s matching `RingHistory` for a monolith sanctuary. */
export function selectMonolithConcepts(
  inscription: SiteInscription,
  history: RingHistory,
): readonly LoreConceptId[] {
  const out: LoreConceptId[] = [];
  const pushUnique = (c: LoreConceptId | undefined): void => {
    if (c && !out.includes(c) && out.length < 3) out.push(c);
  };
  for (const c of inscription.concepts) pushUnique(c);
  for (const ev of history.events) pushUnique(ev.concept);
  for (const c of FALLBACK_MONOLITH_CONCEPTS) pushUnique(c);
  return Object.freeze(out);
}

/**
 * Returns the nearest Signature World Experience site in `deck` relative to `pos` on a ring of
 * `circumferenceM` metres, along with diegetic cue/discovery radius flags (`O(N <= 5)`).
 */
export function nearestWorldExperience(
  deck: WorldExperienceDeck,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'>,
  circumferenceM: number,
): NearestExperienceSite | null {
  if (!deck || !Array.isArray(deck.sites) || deck.sites.length === 0) return null;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  const queryAbsS = wrapFeatureAbsS(
    Number.isFinite(pos?.ts0) ? pos.ts0 : 0,
    Number.isFinite(pos?.s) ? pos.s : 0,
    circumferenceM,
  );
  const queryU = Number.isFinite(pos?.u) ? pos.u : 0;

  let best: NearestExperienceSite | null = null;
  for (let i = 0; i < deck.sites.length; i++) {
    const site = deck.sites[i] as WorldExperienceSite;
    const siteAbsS = wrapFeatureAbsS(site.pos.ts0, site.pos.s, circumferenceM);
    const ds = wrappedDeltaS(queryAbsS, siteAbsS, circumferenceM);
    const du = site.pos.u - queryU;
    const dist = wrappedDistance2D(queryAbsS, queryU, siteAbsS, site.pos.u, circumferenceM);
    if (!best || dist < best.distanceM) {
      best = {
        site,
        distanceM: dist,
        deltaS: ds,
        deltaU: du,
        insideCueRange: dist <= site.cueRangeM,
        insideDiscoveryRadius: dist <= site.discoveryRadiusM,
      };
    }
  }
  return best;
}

/** Returns all sites in `deck` within `radiusM` of `pos`, sorted nearest-first. */
export function experiencesWithinRadius(
  deck: WorldExperienceDeck,
  pos: Pick<RingPos, 'ts0' | 's' | 'u'>,
  radiusM: number,
  circumferenceM: number,
): readonly NearestExperienceSite[] {
  if (!deck || !Array.isArray(deck.sites) || deck.sites.length === 0) return [];
  if (!Number.isFinite(radiusM) || radiusM < 0) return [];
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return [];

  const queryAbsS = wrapFeatureAbsS(
    Number.isFinite(pos?.ts0) ? pos.ts0 : 0,
    Number.isFinite(pos?.s) ? pos.s : 0,
    circumferenceM,
  );
  const queryU = Number.isFinite(pos?.u) ? pos.u : 0;

  const hits: NearestExperienceSite[] = [];
  for (let i = 0; i < deck.sites.length; i++) {
    const site = deck.sites[i] as WorldExperienceSite;
    const siteAbsS = wrapFeatureAbsS(site.pos.ts0, site.pos.s, circumferenceM);
    const ds = wrappedDeltaS(queryAbsS, siteAbsS, circumferenceM);
    const du = site.pos.u - queryU;
    const dist = wrappedDistance2D(queryAbsS, queryU, siteAbsS, site.pos.u, circumferenceM);
    if (dist <= radiusM) {
      hits.push({
        site,
        distanceM: dist,
        deltaS: ds,
        deltaU: du,
        insideCueRange: dist <= site.cueRangeM,
        insideDiscoveryRadius: dist <= site.discoveryRadiusM,
      });
    }
  }
  hits.sort((a, b) => a.distanceM - b.distanceM);
  return hits;
}
