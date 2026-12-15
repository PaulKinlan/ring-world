// Shared render-side types, constants, and closed Stamp & Stencil / Mineral Pigment tables
// for projected WebGPU surface decals (`?flags=world-markings`, #172).
import { PASS_ORDER, type RingPos } from '@arcward/core';

/** Feature flag gating World Markings (`?flags=world-markings`). */
export const WORLD_MARKINGS_FLAG = 'world-markings';

/**
 * Pass order: strictly after opaque `terrain` (200), `digging` (205), `trees` (220),
 * `groundcover` (240), and strictly before `sky` (260), `sceneCopy` (270), `reflections` (275),
 * `water` (280), `atmosphere` (300), `clouds` (310), `resolve` (800), and `post` (850).
 */
export const WORLD_MARKINGS_PASS_ORDER = PASS_ORDER.groundcover + 5; // 245

/** Maximum visible decals packed and drawn per frame (sorted nearest camera). */
export const MAX_VISIBLE_DECALS = 64;

/** Maximum draw distance (metres) from camera for projected markings. */
export const MARKING_DRAW_DISTANCE_M = 160;

/** Distance (metres) where smooth fadeout begins before `MARKING_DRAW_DISTANCE_M`. */
export const MARKING_FADE_START_M = 128;

/** Procedural stamp atlas resolution (`512x512` `r8unorm` = 256 KB VRAM). */
export const MARKING_ATLAS_SIZE = 512;
export const MARKING_ATLAS_COLS = 4;
export const MARKING_ATLAS_ROWS = 4;
export const MARKING_STAMP_COUNT = MARKING_ATLAS_COLS * MARKING_ATLAS_ROWS; // 16

/** Closed Tier 1 Stamp & Stencil Kit vocabulary (stable 0..15 atlas indices, never renumbered). */
export const MARKING_STAMP_IDS = [
  'handprint',
  'arrow',
  'water-tally',
  'camp-tally',
  'danger-tally',
  'arch-motif',
  'eclipse-motif',
  'flora-silhouette',
  'glyph-water',
  'glyph-station',
  'glyph-passage',
  'glyph-plates',
  'glyph-foundation',
  'glyph-shelter',
  'glyph-danger',
  'glyph-star',
] as const;

export type MarkingStampId = (typeof MARKING_STAMP_IDS)[number];

/** Map from closed `MarkingStampId` to its deterministic 0..15 4x4 atlas tile index. */
export const MARKING_STAMP_INDEX: Readonly<Record<MarkingStampId, number>> = {
  handprint: 0,
  arrow: 1,
  'water-tally': 2,
  'camp-tally': 3,
  'danger-tally': 4,
  'arch-motif': 5,
  'eclipse-motif': 6,
  'flora-silhouette': 7,
  'glyph-water': 8,
  'glyph-station': 9,
  'glyph-passage': 10,
  'glyph-plates': 11,
  'glyph-foundation': 12,
  'glyph-shelter': 13,
  'glyph-danger': 14,
  'glyph-star': 15,
};

/** Closed natural mineral pigment vocabulary (6 pigments). */
export const MARKING_PIGMENT_IDS = [
  'ochre',
  'chalk',
  'charcoal',
  'copper-oxide',
  'iron-red',
  'spore-ink',
] as const;

export type MarkingPigmentId = (typeof MARKING_PIGMENT_IDS)[number];

export interface MarkingPigmentRenderSpec {
  /** Linear-space diffuse pigment albedo RGB (0..1). */
  readonly albedo: readonly [number, number, number];
  /** Linear-space HDR emissive RGB (nonzero only for bioluminescent `spore-ink`). */
  readonly emissive: readonly [number, number, number];
  /** Surface roughness in [0, 1] (matte mineral earth/soot/chalk). */
  readonly roughness: number;
}

/** Physically calibrated linear-space mineral pigment responses. */
export const MARKING_PIGMENT_RENDER_SPECS: Readonly<
  Record<MarkingPigmentId, MarkingPigmentRenderSpec>
> = {
  ochre: {
    albedo: [0.58, 0.34, 0.12],
    emissive: [0, 0, 0],
    roughness: 0.9,
  },
  chalk: {
    albedo: [0.78, 0.76, 0.7],
    emissive: [0, 0, 0],
    roughness: 0.94,
  },
  charcoal: {
    albedo: [0.045, 0.045, 0.05],
    emissive: [0, 0, 0],
    roughness: 0.96,
  },
  'copper-oxide': {
    albedo: [0.16, 0.44, 0.36],
    emissive: [0, 0, 0],
    roughness: 0.86,
  },
  'iron-red': {
    albedo: [0.46, 0.12, 0.08],
    emissive: [0, 0, 0],
    roughness: 0.91,
  },
  'spore-ink': {
    albedo: [0.18, 0.56, 0.48],
    emissive: [0.22, 0.95, 0.78],
    roughness: 0.78,
  },
};

/** One surface marking delivered from sim/web to `WorldMarkingsPass.setMarkings(...)`. */
export interface WorldMarkingRenderItem {
  readonly ownedByLocal?: boolean;
  readonly id: string;
  readonly pos: RingPos;
  readonly normal: readonly [number, number, number];
  readonly tangent: readonly [number, number, number];
  readonly radiusM: number;
  readonly stampId: MarkingStampId;
  readonly pigment: MarkingPigmentId;
  /** Weathering erosion factor in [0, 1] (`0` = fresh, `1` = heavily faded). */
  readonly weathering: number;
  /** True when sheltered beneath rock/cave roof (reduces ambient daylight, boosts spore-ink). */
  readonly sheltered?: boolean;
}

export interface StampAtlasTexture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** 6 vec4<f32> (24 floats = 96 bytes) per instanced decal in the GPU storage buffer. */
export const DECAL_INSTANCE_FLOATS = 24;
export const DECAL_INSTANCE_BYTES = DECAL_INSTANCE_FLOATS * 4;
