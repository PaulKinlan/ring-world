// Types and invariants for deterministic regional Signature World Experiences
// (`packages/worldgen/src/features/experiences/types.ts`, Wave 40 Pillar 4A, #5674).
import type { Rgb, RingPos, Seed } from '@arcward/core';
import type {
  DuskResponse,
  EcologicalRole,
  Habitat,
  KingdomId,
  TreeOfLife,
} from '../../life/tree-of-life/index.ts';
import type { BuilderStyleFamily, RingHistory, SiteInscription } from '../../lore/index.ts';

/** Five rare regional Signature World Experience archetypes rolled per ring region. */
export const WORLD_EXPERIENCE_KINDS = [
  'monolith-sanctuary',
  'biolum-bloom-valley',
  'tidal-mirror-basin',
  'geothermal-updraft-spire',
  'migration-corridor',
] as const;

export type WorldExperienceKind = (typeof WORLD_EXPERIENCE_KINDS)[number];

/** Diegetic atmospheric horizon-pull cue types consumed by Wave 40 Pillar 4B (`#5678`). */
export type ExperienceHorizonCueKind =
  | 'light-shaft'
  | 'dusk-bloom-glow'
  | 'tidal-glint'
  | 'thermal-plume'
  | 'migration-ribbon';

export type ExperienceDielWindow = 'dawn' | 'day' | 'dusk' | 'any';

export const WORLD_EXPERIENCE_MIN_COUNT = 3;
export const WORLD_EXPERIENCE_MAX_COUNT = 5;
export const WORLD_EXPERIENCE_MIN_SPACING_M = 2_000;
export const WORLD_EXPERIENCE_DEFAULT_MIN_RADIUS_M = 2_000;
export const WORLD_EXPERIENCE_DEFAULT_MAX_RADIUS_M = 12_000;
export const WORLD_EXPERIENCE_REGION_CELL_M = 16_000;

/** Diegetic horizon-pull cue parameters (zero floating HUD waypoint spam). */
export interface ExperienceHorizonCue {
  readonly kind: ExperienceHorizonCueKind;
  /** Maximum distance (m) at which the atmospheric horizon-pull cue becomes visible. */
  readonly cueRadiusM: number;
  /** Arrival distance (m) at which the experience registers as discovered. */
  readonly discoveryRadiusM: number;
  /** Optional opt-in acoustic resonance base frequency (Hz) for sanctuaries and spires. */
  readonly harmonicHz: number | null;
  /** Preferred time-of-day window when the diegetic cue peaks in salience. */
  readonly peakWindow: ExperienceDielWindow;
  /** Subtle deterministic atmospheric tint in linear RGB `[0, 1]`. */
  readonly tintRgb: Rgb;
}

/** Builder culture & inscription provenance attached to a Signature World Experience. */
export interface ExperienceCultureLink {
  readonly styleFamily: BuilderStyleFamily;
  readonly cultureSeed: number;
  readonly ageBillionsY: number;
  readonly inscription: SiteInscription | null;
}

/** TreeOfLife ecological lineage & dominant province assemblage link. */
export interface ExperienceEcologyLink {
  readonly kingdom: KingdomId;
  readonly primarySpeciesId: string;
  readonly lineageIndex: number;
  readonly habitat: Habitat;
  readonly role: EcologicalRole;
  readonly duskResponse: DuskResponse;
  readonly assemblageSpeciesIds: readonly string[];
}

/** Single terrain-grounded waypoint along a regional fauna migration corridor. */
export interface ExperienceCorridorWaypoint {
  readonly pos: RingPos;
  readonly absS: number;
  readonly distanceFromStartM: number;
  readonly groundHeightM: number;
  readonly cruiseAltitudeM: number;
  readonly onDryLand: boolean;
}

/** Terrain-grounded multi-waypoint ribbon for `'migration-corridor'` experiences. */
export interface ExperienceCorridor {
  readonly totalLengthM: number;
  readonly headingRad: number;
  readonly widthM: number;
  readonly waypoints: readonly ExperienceCorridorWaypoint[];
}

/** One rare regional Signature World Experience rolled inside a `WorldExperienceDeck`. */
export interface WorldExperience {
  readonly id: string;
  readonly kind: WorldExperienceKind;
  readonly title: string;
  readonly fieldNote: string;
  readonly pos: RingPos;
  readonly absS: number;
  readonly elevationM: number;
  readonly onDryLand: boolean;
  readonly snappedFromOptionBWindow: boolean;
  readonly provinceIndex: number;
  readonly provinceId: string;
  readonly provinceName: string;
  readonly distanceFromOriginM: number;
  readonly bearingRad: number;
  readonly horizonCue: ExperienceHorizonCue;
  readonly culture: ExperienceCultureLink;
  readonly ecology: ExperienceEcologyLink;
  readonly corridor: ExperienceCorridor | null;
}

/** Configuration for `generateWorldExperienceDeck(ctx, opts)`. */
export interface WorldExperienceDeckOptions {
  /** Center position on the ring; quantized to a regional cell for stable caching. */
  readonly origin?: Pick<RingPos, 'ts0' | 's' | 'u'>;
  /** Minimum experiences per deck (`3..5`, default `3`). */
  readonly minCount?: number;
  /** Maximum experiences per deck (`minCount..5`, default `5`). */
  readonly maxCount?: number;
  /** Minimum anchor distance from region center in metres (default `2_000`). */
  readonly minRadiusM?: number;
  /** Maximum anchor distance from region center in metres (default `12_000`). */
  readonly maxRadiusM?: number;
  /** Minimum pairwise wrapped spacing between experiences in metres (default `2_000`). */
  readonly minSpacingM?: number;
  /** Optional precomputed `RingHistory` to avoid recomputation across subsystems. */
  readonly history?: RingHistory;
  /** Optional precomputed `TreeOfLife` to avoid recomputation across subsystems. */
  readonly treeOfLife?: TreeOfLife;
}

/** Deterministic regional deck of 3–5 Signature World Experiences for one ring region. */
export interface WorldExperienceDeck {
  readonly ringKey: string;
  readonly seed: Seed;
  readonly regionIndexS: number;
  readonly regionIndexU: number;
  readonly originPos: RingPos;
  readonly originAbsS: number;
  readonly minSpacingM: number;
  readonly experiences: readonly WorldExperience[];
  /** Canonical deterministic hex digest of the deck for golden parity verification. */
  readonly digest: string;
}

/** Proximity query result for diegetic Horizon Pull cues and discovery tracking. */
export interface NearestWorldExperience {
  readonly experience: WorldExperience;
  readonly distanceM: number;
  readonly deltaS: number;
  readonly deltaU: number;
  readonly insideCueRadius: boolean;
  readonly insideDiscoveryRadius: boolean;
}
