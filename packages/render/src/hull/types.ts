// Types, constants and the uniform layout for the hull walk view (`?flags=hull-walk`, idea G10,
// design 60, task `render-hull`, #4953): the underside of the ring drawn as a hard-lit, airless
// surface with the stars and the far side of the ring behind it.
import { PASS_ORDER, type RingPos } from '@arcward/core';

/** Feature flag gating the hull walk (`?flags=hull-walk`), shared with worldgen/sim/web. */
export const HULL_WALK_FLAG = 'hull-walk';

/**
 * Late in the composite band, just before the resolve, at an order no other pass uses: outside
 * the ring the hull and its sky replace the whole picture, so nothing in `[water, resolve)` may
 * draw over it, and the resolve (TAA) and post (exposure, tone map) still run on it.
 */
export const HULL_PASS_ORDER = PASS_ORDER.resolve - 40; // 760

/** Hero GPU budget for the hull and the sky together on Apple Metal 3 (task `render-hull`). */
export const HULL_GPU_BUDGET_MS = 2;

/**
 * Hull structure, mirrored from worldgen `hull/cells.ts` (#4951) so the drawn ribs land where
 * `hullSurface` puts them. Render may not import worldgen (layer rule), so these stay in step by
 * value; every period divides `HULL_CELL_M` so one wrapped phase serves them all.
 */
export const HULL_CELL_M = 2048;
export const HULL_GIRDER_SPACING_M = 512;
export const HULL_RIB_SPACING_M = 64;
export const HULL_PLATE_SPACING_M = 32;
export const HULL_RADIATOR_CELL_M = 1024;
/** Rim-wall buttress roots start this fraction of the half width out from the centre line. */
export const HULL_RIM_ROOT_FRACTION = 0.86;
/** Default depth of the outer hull deck below the foundation datum when none is supplied, m. */
export const HULL_DEFAULT_DECK_H = -120;

/** Stable material indices, the same as worldgen `HULL_MATERIAL_IDS` (GPU packing). */
export const HULL_MATERIAL_IDS = Object.freeze({
  plate: 0,
  rib: 1,
  patch: 2,
  scar: 3,
  radiator: 4,
  'rim-root': 5,
  'spill-pipe': 6,
  hatch: 7,
  'window-frame': 8,
} as const);

/** Most hatches the pass draws collars and beacons for at once (nearest first). */
export const HULL_MAX_HATCHES = 4;
/** Samples of the far ring's light round the whole circumference, uploaded each frame. */
export const HULL_LIGHT_STRIP_SAMPLES = 128;

/** Supported square grid side limits for a near-field `HullSurfacePatch` (#5175). */
export const HULL_PATCH_MIN_SIZE = 4;
export const HULL_PATCH_MAX_SIZE = 512;
/** Signed outward relief range packed into `rgba8unorm` `R` channel, metres. */
export const HULL_PATCH_RELIEF_MIN_M = -8;
export const HULL_PATCH_RELIEF_MAX_M = 16;
export const HULL_PATCH_RELIEF_SPAN_M = HULL_PATCH_RELIEF_MAX_M - HULL_PATCH_RELIEF_MIN_M;
/** Number of dense worldgen hull material IDs (`0..8`, matching `HULL_MATERIAL_IDS`). */
export const HULL_PATCH_MATERIAL_COUNT = 9;

/** `48 * vec4<f32>` uniform block (see `scene.ts` for the lane map). */
export const HULL_UNIFORM_VEC4S = 48;
export const HULL_UNIFORM_FLOATS = HULL_UNIFORM_VEC4S * 4;
export const HULL_UNIFORM_BYTES = HULL_UNIFORM_FLOATS * 4;
/** First vec4 of the hatch list and of the light strip in the uniform block. */
export const HULL_HATCH_VEC4 = 10;
export const HULL_STRIP_VEC4 = 14;
/** Vec4 holding near-field patch transform (`offsetS`, `offsetU`, `invSpan`, `texelM`). */
export const HULL_PATCH_VEC4 = 47;

type Vec3 = readonly [number, number, number];

/**
 * A hatch to draw. Structurally a worldgen `HullHatch` fits (`pos`, `radiusM`): render takes the
 * shape, not the import.
 */
export interface HullHatchInput {
  readonly pos: Pick<RingPos, 'ts0' | 's' | 'u'>;
  readonly radiusM: number;
}

/** Camera basis override in the local frame `(s, u, h)`, `h` toward the axis. */
export interface HullCameraBasis {
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
}

/**
 * What the pass needs to draw the outside view. `null` (or `active: false`) means the player is
 * inside: the pass draws nothing, uploads nothing and holds no per-view targets.
 */
export interface HullView {
  readonly active: boolean;
  /** The eye. `h` is below the hull deck (`h < deckH`): outside, further from the axis. */
  readonly pos: RingPos;
  /**
   * Ring `h` of the outer hull deck under the eye (worldgen `hullSurface(...).datumM`).
   * Defaults to `HULL_DEFAULT_DECK_H`.
   */
  readonly deckH?: number;
  /**
   * Heading round the outward "up" (`-h`, the way spin flings you), radians; 0 faces +s and
   * positive turns toward +u, as inside.
   */
  readonly yaw: number;
  /** Positive looks out at the stars, negative looks at the hull, radians. */
  readonly pitch: number;
  /** Vertical field of view, radians (default 1.15). */
  readonly fovRad?: number;
  /** Explicit camera basis (comfort modes, roll); overrides `yaw` and `pitch`. */
  readonly basis?: HullCameraBasis;
  /** Hatches near the eye (nearest `HULL_MAX_HATCHES` are drawn). */
  readonly hatches?: readonly HullHatchInput[];
  /** Suit lamp on (default true). */
  readonly lampOn?: boolean;
}

/** What one line of sight from the eye meets first, from the CPU mirror of the shader. */
export type HullRayHitKind = 'hull' | 'rim-wall' | 'far-ring' | 'star' | 'space';

export interface HullRayHit {
  kind: HullRayHitKind;
  /** Distance from the eye to the hit, metres (`Infinity` for the star and space). */
  t: number;
  /** For `far-ring`: the hit's position round the ring, `[0, 1)`. */
  sNorm: number;
  /** For `hull`, `rim-wall` and `far-ring`: `u` of the hit, metres. */
  u: number;
}

/**
 * Caller-supplied N×N near-field deck patch sampled from worldgen `hullSurfaceInto` (#5175).
 * Row-major: texel index `ju * size + is` corresponds to
 *   `s = centerS + ((is + 0.5) / size - 0.5) * spanM` (wrapped round the ring),
 *   `u = centerU + ((ju + 0.5) / size - 0.5) * spanM`.
 * Render takes this shape without importing `@arcward/worldgen` (layer rule).
 */
export interface HullSurfacePatch {
  /** Patch centre in ring coordinates (same origin convention as `HullView.pos`). */
  readonly center: Pick<RingPos, 'ts0' | 's' | 'u'>;
  /** Square world-space width and length covered by the patch, metres (`> 0`). */
  readonly spanM: number;
  /** Grid dimension along both `s` and `u` (`HULL_PATCH_MIN_SIZE..HULL_PATCH_MAX_SIZE`). */
  readonly size: number;
  /** Signed outward relief per texel in metres (`length >= size * size`), matching `HullSurfaceSample.reliefM`. */
  readonly reliefM: Float32Array;
  /** Dense `0..8` material ID per texel (`length >= size * size`), matching `HULL_MATERIAL_IDS`. */
  readonly materialId: Uint8Array;
  /** Optional thermal/beacon emissive per texel (`[0, 1]` float or `0..255` byte, `length >= size * size`). */
  readonly emissive?: Float32Array | Uint8Array;
  /** Optional surface roughness per texel (`[0, 1]` float or `0..255` byte, `length >= size * size`). */
  readonly roughness?: Float32Array | Uint8Array;
  /** Optional revision token; bumping it signals fresh data when the caller reuses the same buffers. */
  readonly revision?: number;
}

export interface HullPassStats {
  /** True when the outside view was drawn last frame. */
  lastActive: boolean;
  lastDrawCalls: number;
  /** True when the draw went into the renderer's shared colour pass. */
  lastCoalesced: boolean;
  lastUploadedBytes: number;
  /** True when a near-field `HullSurfacePatch` was active last frame (#5175). */
  lastPatchActive: boolean;
  /** Patch RGBA texel bytes uploaded to the GPU last frame (#5175). */
  lastPatchUploadedBytes: number;
  /** Times the pass has gone from inside to outside or back. */
  transitions: number;
}
