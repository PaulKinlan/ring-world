// Types and invariants for deterministic regional Signature World Experiences
// (`packages/worldgen/src/features/experiences/types.ts`, Wave 40 Pillar 4A, #5674).
import type { Rgb, RingKey, RingPos } from '@arcward/core';
import type { Biosphere, DuskResponse, TreeOfLife } from '../../life/tree-of-life/index.ts';
import type { BuilderStyleFamily, LoreConceptId, RingHistory } from '../../lore/index.ts';

/** Five rare regional Signature World Experience archetypes rolled per ring window. */
export const WORLD_EXPERIENCE_KINDS = [
  'monolith-sanctuary',
  'biolum-bloom-valley',
  'tidal-mirror-basin',
  'geothermal-updraft-spire',
  'migration-corridor',
] as const;

export type WorldExperienceKind = (typeof WORLD_EXPERIENCE_KINDS)[number];

/** Diegetic atmospheric horizon-pull cue types consumed by Wave 40 Pillar 4B (`#5678`). */
export type HorizonCueKind =
  | 'light-shaft'
  | 'dusk-glow'
  | 'mirror-glint'
  | 'thermal-flock'
  | 'migration-ribbon';

/** Preferred time-of-day window when the diegetic horizon cue peaks in salience. */
export type ExperiencePeakWindow = 'any' | 'dusk-night' | 'golden-hour' | 'midday';

export const WORLD_EXPERIENCE_MIN_COUNT = 3;
export const WORLD_EXPERIENCE_MAX_COUNT = 5;
export const WORLD_EXPERIENCE_MIN_SPACING_M = 2_000;
export const WORLD_EXPERIENCE_MIN_RANGE_M = 2_000;
export const WORLD_EXPERIENCE_MAX_RANGE_M = 12_000;
export const WORLD_EXPERIENCE_REGION_CELL_M = 16_000;

/** One rare regional Signature World Experience site inside a `WorldExperienceDeck`. */
export interface WorldExperienceSite {
  readonly id: string;
  readonly kind: WorldExperienceKind;
  readonly ringKey: RingKey;
  readonly pos: RingPos;
  readonly provinceStyleId: string;
  readonly nameSeed: number;
  readonly radiusM: number;
  /** Maximum distance (m) at which the atmospheric horizon-pull cue becomes visible (`2_500..14_000`). */
  readonly cueRangeM: number;
  readonly cueKind: HorizonCueKind;
  readonly peakWindow: ExperiencePeakWindow;
  /** Arrival distance (m) at which the experience registers as discovered (`120..350`). */
  readonly discoveryRadiusM: number;
  /** Persistent vertical thermal updraft (m/s); `6..14` for `geothermal-updraft-spire`, `0` otherwise. */
  readonly updraftMps: number;
  /** Terrain-grounded cross-province waypoints spanning `3–8 km` for `migration-corridor` sites. */
  readonly corridorWaypoints?: readonly RingPos[];
  /** Three coherent `LoreConceptId` tokens matching `RingHistory` for `monolith-sanctuary` sites. */
  readonly inscriptionConcepts?: readonly LoreConceptId[];
  readonly builderStyleFamily: BuilderStyleFamily;
  /** Subtle deterministic atmospheric cue tint in linear RGB `[0, 1]`. */
  readonly cueRgb: Rgb;
  /** Optional opt-in acoustic resonance base frequency (Hz) for sanctuaries and updraft spires. */
  readonly harmonicHz: number | null;
  /** Ring biosphere dusk response guiding twilight cue modulation. */
  readonly duskResponse: DuskResponse;
}

/** Configuration overrides for `generateWorldExperienceDeck(ctx, anchorPos, opts)`. */
export interface ExperienceDeckOptions {
  /** Minimum sites per deck (`3..5`, default `3`). */
  readonly minCount?: number;
  /** Maximum sites per deck (`minCount..5`, default `5`). */
  readonly maxCount?: number;
  /** Minimum anchor distance from `anchorPos` in metres (default `2_000`). */
  readonly minRadiusM?: number;
  /** Maximum anchor distance from `anchorPos` in metres (default `12_000`). */
  readonly maxRadiusM?: number;
  /** Minimum pairwise wrapped spacing between sites in metres (default `2_000`). */
  readonly minSpacingM?: number;
  /** Optional precomputed `RingHistory` to reuse across subsystems. */
  readonly history?: RingHistory;
  /** Optional precomputed `Biosphere` or `TreeOfLife` to reuse across subsystems. */
  readonly biosphere?: Biosphere;
  readonly treeOfLife?: TreeOfLife;
}

/** Deterministic regional deck of 3–5 Signature World Experiences around `anchorPos`. */
export interface WorldExperienceDeck {
  readonly ringKey: RingKey;
  readonly anchorPos: RingPos;
  readonly sites: readonly WorldExperienceSite[];
  /** Canonical 64-bit FNV-1a hex digest for golden parity verification. */
  readonly digest: string;
}

/** Proximity query result for diegetic Horizon Pull cues and discovery tracking. */
export interface NearestExperienceSite {
  readonly site: WorldExperienceSite;
  readonly distanceM: number;
  readonly deltaS: number;
  readonly deltaU: number;
  readonly insideCueRange: boolean;
  readonly insideDiscoveryRadius: boolean;
}
