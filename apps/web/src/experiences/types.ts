// Types, constants, and local WorldExperienceDeck mirror for Wave 40 Pillar 4B (#5678).
// Mirrors `#5674` `WorldExperienceDeck` / `WorldExperienceSite` cleanly until `#5674` merges on `main`,
// plus discovery payloads for unique ring morphology (`#5671`) and alien flora lineages (`#5673`).
import type { Rgb, RingKey, RingPos } from '@arcward/core';
import type {
  ExperiencePeakWindow,
  HorizonCueKind,
  HorizonCueSiteInput,
  WorldExperienceKind,
} from '@arcward/render';

export type { ExperiencePeakWindow, HorizonCueKind, HorizonCueSiteInput, WorldExperienceKind };

/** CustomEvent dispatched on `document` when a Signature World Experience is discovered. */
export const WORLD_EXPERIENCE_EVENT = 'arcward:world-experience';

/** CustomEvent dispatched on `document` when a ring-unique fauna morphology or flora lineage is logged. */
export const RING_SPECIMEN_EVENT = 'arcward:ring-specimen';

/** Non-blocking spatial harmonic resonance event emitted for opt-in audio integration (`<= 1,200 m`). */
export const EXPERIENCE_HARMONIC_EVENT = 'arcward:experience-harmonic';

/** LocalStorage key persisting discovered Signature World Experiences across sessions. */
export const EXPERIENCES_STORAGE_KEY = 'arcward.experiences.v1';

/** Strict byte cap guarding `localStorage` reads/writes against quota or storage DoS. */
export const MAX_EXPERIENCES_STORAGE_BYTES = 16_384;

/** Maximum persisted discovery records retained in `arcward.experiences.v1`. */
export const MAX_EXPERIENCE_RECORDS = 128;

/** Proximity evaluation cadence (`2 Hz` => `500 ms` minimum step interval, `<= 0.05 ms` CPU). */
export const EXPERIENCE_PROXIMITY_INTERVAL_MS = 500;

/** Range (m) inside which monolith sanctuaries and geothermal spires emit spatial harmonic cues. */
export const HARMONIC_CUE_RANGE_M = 1_200;

export type BuilderStyleFamily = 'monolith' | 'lattice' | 'terraced' | 'radial';

/**
 * Local mirror of `#5674` `WorldExperienceSite` (extends `HorizonCueSiteInput` with discovery &
 * lore metadata). Swap to `@arcward/worldgen` imports once `#5674` merges on `main`.
 */
export interface WorldExperienceSite extends HorizonCueSiteInput {
  readonly ringKey: RingKey;
  readonly provinceStyleId: string;
  readonly discoveryRadiusM: number;
  readonly inscriptionConcepts?: readonly string[];
  readonly builderStyleFamily?: BuilderStyleFamily;
  readonly loreHook?: string;
}

/** Local mirror of `#5674` `WorldExperienceDeck` (`3–5` rare regional experiences, `2–12 km` apart). */
export interface WorldExperienceDeck {
  readonly ringKey: RingKey;
  readonly anchorPos: RingPos;
  readonly sites: readonly WorldExperienceSite[];
}

export interface PersistedExperienceRecord {
  readonly ringKey: RingKey;
  readonly siteId: string;
  readonly kind: WorldExperienceKind;
  readonly provinceStyleId: string;
  readonly discoveredAtMs: number;
  readonly sharePath: string;
}

export interface WorldExperienceDiscoveryDetail {
  readonly ringKey: RingKey;
  readonly ringName: string;
  readonly siteId: string;
  readonly kind: WorldExperienceKind;
  readonly label: string;
  readonly provinceStyleId: string;
  readonly peakWindow: ExperiencePeakWindow;
  readonly builderStyleFamily?: BuilderStyleFamily;
  readonly inscriptionConcepts?: readonly string[];
  readonly updraftMps?: number;
  readonly corridorLengthKm?: number;
  readonly sharePath: string;
  readonly discoveredAtMs: number;
}

export type RingSpecimenCategory = 'fauna-morphology' | 'flora-lineage' | 'province-anomaly';

export interface RingSpecimenDiscoveryDetail {
  readonly category: RingSpecimenCategory;
  readonly ringKey: RingKey;
  readonly specimenId: string;
  readonly name: string;
  readonly archetype: string;
  readonly traitsSummary: string;
  readonly gravityG?: number;
  readonly starClass?: string;
  readonly sharePath?: string;
}

export interface HarmonicCueDetail {
  readonly active: boolean;
  readonly siteId: string | null;
  readonly kind: 'monolith-sanctuary' | 'geothermal-updraft-spire' | null;
  /** Smooth inverse-distance gain `[0, 1]`. */
  readonly gain: number;
  /** Relative bearing in radians (`[-pi, pi]`). */
  readonly bearingRad: number;
  /** Distance in metres from player to cue source. */
  readonly distanceM: number;
  /** Fundamental drone/resonance frequency in Hz (`55..140`). */
  readonly fundamentalHz: number;
  /** Secondary harmonic overtone ratio (e.g. `1.5` fifth or `1.333` fourth). */
  readonly overtoneRatio: number;
}

export interface HorizonCuesSink {
  setSites(sites: readonly HorizonCueSiteInput[]): void;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface EventTargetLike {
  dispatchEvent(event: Event): boolean;
}

export interface WorldExperienceControllerOptions {
  readonly ringName: string;
  readonly circumferenceM: number;
  readonly sink?: HorizonCuesSink | null;
  readonly storage?: StorageLike | null;
  readonly target?: EventTargetLike | null;
  readonly minStepIntervalMs?: number;
}

/** Optional cue colour helper for deterministic fallback when sites omit RGB. */
export const DEFAULT_EXPERIENCE_CUE_RGB: Readonly<Record<WorldExperienceKind, Rgb>> = {
  'monolith-sanctuary': [0.92, 0.84, 0.6],
  'biolum-bloom-valley': [0.34, 0.9, 0.76],
  'tidal-mirror-basin': [0.86, 0.9, 0.96],
  'geothermal-updraft-spire': [0.94, 0.7, 0.46],
  'migration-corridor': [0.68, 0.76, 0.86],
};
