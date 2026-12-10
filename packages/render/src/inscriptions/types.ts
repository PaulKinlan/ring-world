// Types, 24-concept table, and packed OBB decal instance layout for procedural builders'
// glyph inscriptions (`?flags=lore-decoder`, #1347). Matches `worldgen-lore` (#1282) contracts
// structurally so runtime integration needs zero adapters or @arcward/worldgen imports.
import { PASS_ORDER, type RingPos } from '@arcward/core';

/** Feature flag gating builders' inscription decals (`?flags=lore-decoder`). */
export const INSCRIPTIONS_FLAG = 'lore-decoder';

/**
 * Runs immediately after `fauna` (250) and strictly before `sceneCopy` (270), `water` (280),
 * `atmosphere` (300), and `resolve` (800) so carved glyphs reflect in water, receive haze,
 * and participate in TAA upscaling cleanly.
 */
export const INSCRIPTIONS_PASS_ORDER = PASS_ORDER.groundcover + 15; // 255

/** Maximum visible multi-glyph inscription OBB bands packed and drawn per frame. */
export const MAX_VISIBLE_INSCRIPTIONS = 64;

/** Maximum draw distance (metres) for carved glyph inscriptions. */
export const INSCRIPTION_DRAW_DISTANCE_M = 180;

/** Distance (metres) where smooth distance fade begins before `INSCRIPTION_DRAW_DISTANCE_M`. */
export const INSCRIPTION_FADE_START_M = 144;

/** 6x4 cell signed-distance glyph atlas (`768x512` `r8unorm` = 384 KB VRAM, 128x128 per glyph). */
export const GLYPH_ATLAS_COLS = 6;
export const GLYPH_ATLAS_ROWS = 4;
export const GLYPH_CELL_PX = 128;
export const GLYPH_ATLAS_WIDTH = GLYPH_ATLAS_COLS * GLYPH_CELL_PX; // 768
export const GLYPH_ATLAS_HEIGHT = GLYPH_ATLAS_ROWS * GLYPH_CELL_PX; // 512

/** Fixed 24 universal ring-engineering concepts matching `packages/worldgen/src/lore/types.ts`. */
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

export type LoreConceptId = (typeof LORE_CONCEPT_IDS)[number];

export const LORE_CONCEPT_INDEX: Readonly<Record<LoreConceptId, number>> = {
  water: 0,
  station: 1,
  rim: 2,
  plates: 3,
  sun: 4,
  breach: 5,
  spinward: 6,
  antispin: 7,
  north: 8,
  south: 9,
  depth: 10,
  foundation: 11,
  danger: 12,
  repair: 13,
  machine: 14,
  garden: 15,
  sea: 16,
  river: 17,
  vault: 18,
  gate: 19,
  signal: 20,
  origin: 21,
  fall: 22,
  quiet: 23,
};

export const BUILDER_STYLE_FAMILIES = ['monolith', 'lattice', 'terraced', 'radial'] as const;
export type BuilderStyleFamily = (typeof BUILDER_STYLE_FAMILIES)[number];

/** Structural match for `GlyphStroke` in `worldgen-lore` (`[0, 1]^2` normalized coordinates). */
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

export interface BuilderGlyph {
  readonly concept: LoreConceptId;
  readonly strokes: readonly GlyphStroke[];
}

export interface RingHistoryRenderSpec {
  readonly styleFamily: BuilderStyleFamily;
  readonly glyphs: Readonly<Record<LoreConceptId, BuilderGlyph>>;
}

/** Structural input accepted by `InscriptionPass.setInscriptions(...)` (compatible with `SiteInscription`). */
export interface InscriptionRenderItem {
  readonly siteId: string;
  readonly pos: RingPos;
  readonly concepts: readonly LoreConceptId[];
  /** Outward surface normal in local tangent frame `(ds, du, dh)`. Defaults to `[-1, 0, 0]`. */
  readonly normal?: readonly [number, number, number];
  /** Along-band glyph reading tangent in local tangent frame. Computed automatically if omitted. */
  readonly tangent?: readonly [number, number, number];
  /** Glyph cell size in metres (`0.3..3.5`, default `0.75 m`). */
  readonly glyphSizeM?: number;
  /** Projection depth half-extent along surface normal in metres (default `0.45 m`). */
  readonly depthHalfM?: number;
  /** Surface weathering in `[0, 1]` (default `0.25`). */
  readonly weathering?: number;
  /** Optional linear inlay tint override for decoded glyphs. */
  readonly inlayRgb?: readonly [number, number, number];
}

/** `6 * vec4<f32>` = `24` floats = `96` bytes per OBB inscription band instance. */
export const INSCRIPTION_INSTANCE_FLOATS = 24;
export const INSCRIPTION_INSTANCE_BYTES = INSCRIPTION_INSTANCE_FLOATS * 4;

export interface InscriptionPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastAtlasBakes: number;
  lastBindGroupRebuilds: number;
  lastUploadedBytes?: number;
}
