// Limits and inputs of the arch telescope eyepiece (idea G4, design 54, task
// `render-arch-telescope`, #4931).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag (`?flags=arch-telescope`). */
export const ARCH_TELESCOPE_FLAG = 'arch-telescope';
/** Over the finished scene, just before the resolve; an order no other pass uses. */
export const ARCH_TELESCOPE_PASS_ORDER = PASS_ORDER.resolve - 14;

export const ARCH_TELESCOPE_MIN_ZOOM = 4;
/**
 * The page sets how deep the zoom goes on each ring (enough to see a few kilometres of the
 * far side); this only stops nonsense values.
 */
export const ARCH_TELESCOPE_MAX_ZOOM = 1_000_000;
/** The eyepiece is a circle this fraction of the picture height in radius, in the middle. */
export const ARCH_TELESCOPE_RADIUS_FRACTION = 0.3;
/** Texels each way of a patch when the input does not say: worldgen's `TELESCOPE_PATCH_SIZE`. */
export const ARCH_TELESCOPE_PATCH_SIZE = 128;
/** The largest patch the pass takes: worldgen's `TELESCOPE_VIEW_SIZE`. */
export const ARCH_TELESCOPE_MAX_PATCH_SIZE = 256;
/** Side of the square the pass keeps of the scene behind the eyepiece, px. */
export const ARCH_TELESCOPE_COPY_SIZE = 256;
/** A slope (rise over run) of this much either way fills the stored byte. */
export const ARCH_TELESCOPE_SLOPE_RANGE = 2;
/** Nearer than this the telescope has nothing to add: you are looking at the ground. */
export const ARCH_TELESCOPE_MIN_RANGE_M = 2000;

/**
 * The part of worldgen's `TelescopePatch` the eyepiece draws. Render may not import
 * worldgen (layer rule), so this is the same shape by structure: a `TelescopePatch` fits.
 */
export interface ArchTelescopePatchInput {
  readonly tilesAround0: number;
  readonly stepM: number;
  /** Texels each way, 1 to 256; 128 when left out (a `TelescopePatch`). */
  readonly size?: number;
  /** Place of texel (0, 0). */
  readonly origin: { readonly ts0: number; readonly s: number; readonly u: number };
  /** `size` x `size`, row-major, rows across the ring: metres above the datum. */
  readonly heights: Float32Array;
  /** RGBA8 linear albedo; A is 255 on water. */
  readonly albedo: Uint8Array;
  /** Cloud cover 0 to 255. */
  readonly cloud: Uint8Array;
  /** Cover class ids; 0 is off the ring. */
  readonly cover: Uint8Array;
}

export interface ArchTelescopeView {
  /** Unit direction of the aim in the local frame (s, u, h). */
  readonly dir: readonly [number, number, number];
  /** Magnification, 4 and up. */
  readonly zoom: number;
  /** The patch for the place under the aim, or null while it is being made. */
  readonly patch: ArchTelescopePatchInput | null;
}

/** Where an aim meets the ring. */
export interface ArchTelescopeAim {
  /** Metres round the ring, wrapped to [0, circumference). */
  absS: number;
  u: number;
  /** Straight-line distance from the eye, metres. */
  rangeM: number;
  /** Cosine of the angle between the line of sight and the ground's normal there. */
  cosIncidence: number;
}

/** How the ground under the aim moves per radian of aim, metres: rows (s, u), columns (right, up). */
export interface ArchTelescopeFootprint {
  sRight: number;
  sUp: number;
  uRight: number;
  uUp: number;
}
