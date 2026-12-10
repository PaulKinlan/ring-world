// Public types and fixed concept catalog for deterministic Ringworld lore, builder culture,
// visual glyph script, and site inscriptions (docs/tasks/worldgen-lore.md, #1266).
// Pure TypeScript contracts — zero borrowed external story terms.
import type { Feature, RingPos } from '@arcward/core';

/** Feature flag gating procedural ring lore & inscriptions (`?flags=ring-lore`). */
export const RING_LORE_FLAG = 'ring-lore';

/** Fixed 24 universal ring-engineering concepts represented in every ring's glyph script. */
export const LORE_CONCEPT_IDS = [
  'water',
  'station',
  'rim',
  'plates',
  'sun',
  'breach',
  'spinward',
  'antispin',
  'north',
  'south',
  'depth',
  'foundation',
  'danger',
  'repair',
  'machine',
  'garden',
  'sea',
  'river',
  'vault',
  'gate',
  'signal',
  'origin',
  'fall',
  'quiet',
] as const;

/** Fixed union of all 24 universal ring-engineering concepts. */
export type LoreConceptId = (typeof LORE_CONCEPT_IDS)[number];

/** Visual calligraphic style families shared by all glyphs, ruins, and inscriptions on a ring. */
export const BUILDER_STYLE_FAMILIES = ['monolith', 'lattice', 'terraced', 'radial'] as const;

export type BuilderStyleFamily = (typeof BUILDER_STYLE_FAMILIES)[number];

/** Geometric stroke primitives in normalized `[0, 1]^2` glyph coordinates. */
export type GlyphStroke =
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | {
      readonly kind: 'arc';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly startRad: number;
      readonly endRad: number;
    }
  | {
      readonly kind: 'dot';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    };

export type GlyphSymmetry = 'vertical' | 'horizontal' | 'radial' | 'asymmetric';

/** Deterministic vector glyph recipe inside `[0, 1]^2` (`2–5` strokes) for one `LoreConceptId`. */
export interface BuilderGlyph {
  readonly concept: LoreConceptId;
  readonly strokes: readonly GlyphStroke[];
  readonly symmetry: GlyphSymmetry;
  readonly signature: string;
}

/** Ordered milestone kinds recorded in a ring's generated historical timeline. */
export type HistoryEventKind =
  | 'construction'
  | 'garden-zenith'
  | 'plate-stall'
  | 'orbital-precession'
  | 'rail-quench'
  | 'pump-failure'
  | 'sea-drainage'
  | 'breach'
  | 'last-maintenance';

export type AffectedRingSystem =
  | 'foundation'
  | 'biosphere'
  | 'shadow-plates'
  | 'orbital-tilt'
  | 'axis-luminaire'
  | 'return-works'
  | 'hydrosphere'
  | 'hull-plating';

/** Single deterministic historical event for a ring. */
export interface HistoryEvent {
  readonly id: string;
  readonly kind: HistoryEventKind;
  /** Billions of years before the player's arrival (`>= 0`, monotonically decreasing). */
  readonly yearsAgoB: number;
  readonly affectedSystem: AffectedRingSystem;
  readonly headline: string;
  readonly concept: LoreConceptId;
}

/** Coherent, seed-deterministic builder culture, timeline, and 24-glyph script for one ring. */
export interface RingHistory {
  readonly cultureSeed: number;
  readonly styleFamily: BuilderStyleFamily;
  readonly ageBillionsY: number;
  readonly events: readonly HistoryEvent[];
  readonly glyphs: Readonly<Record<LoreConceptId, BuilderGlyph>>;
}

export type LoreBearing = 'spinward' | 'antispin' | 'north' | 'south' | 'depth' | 'local';

export type LoreLandmarkKind =
  | 'station'
  | 'vault'
  | 'gate'
  | 'breach'
  | 'beacon'
  | 'peak'
  | 'ridge'
  | 'canyon'
  | 'basin'
  | 'vista'
  | 'shore'
  | 'waterfall';

/** Deterministic short inscription found on a builder ruin, station sign, or buried vault. */
export interface SiteInscription {
  readonly siteId: string;
  readonly pos: RingPos;
  readonly concepts: readonly LoreConceptId[];
  readonly glyphs: readonly BuilderGlyph[];
  readonly bearing: LoreBearing;
  /** Quantized distance hint (km) to the nearest landmark or undercroft vault (`0` when local). */
  readonly distanceKm: number;
  readonly targetKind: LoreLandmarkKind;
  readonly summaryKey: string;
}

/** Optional landmark inputs overriding/augmenting the O(1) builder anchor grid. */
export interface GenerateSiteInscriptionOptions {
  readonly landmarks?: readonly Feature[];
  /**
   * When `true`, grounds the inscription monument's returned `pos` onto the active pluggable
   * generator's terrain (and snaps Option B glass bays onto solid Land Strips). Defaults to
   * `false` so zero-terrain-query golden fingerprints stay bit-exact.
   */
  readonly groundToTerrain?: boolean;
}

export interface DecodedToken {
  readonly concept: LoreConceptId;
  readonly decoded: boolean;
  readonly label: string;
}

/** Result of progressively decoding a `SiteInscription` against a set of learned concepts. */
export interface DecodedInscription {
  readonly inscription: SiteInscription;
  readonly decodedCount: number;
  readonly totalCount: number;
  readonly ratio: number;
  readonly tokens: readonly DecodedToken[];
  readonly text: string;
}
