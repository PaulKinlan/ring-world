import type { RingPos, TileKey } from './coords.ts';
import { TILE_QUADS } from './coords.ts';
import type { RingKey } from './ring-spec.ts';

/** Height samples per tile edge, including one border sample each side for normals: 67. */
export const TILE_HEIGHT_SAMPLES = TILE_QUADS + 3;
/** Material samples per tile edge (the vertices): 65. */
export const TILE_MATERIAL_SAMPLES = TILE_QUADS + 1;

/** Material ids. Colours and properties come from @arcward/content. */
export type MaterialId = number;

/** One terrain tile, produced by worldgen, consumed by render. Arrays are transferred, not copied. */
export interface TileData {
  key: TileKey;
  ringKey: RingKey;
  /** TILE_HEIGHT_SAMPLES², row-major along s then u, metres above the datum. Sample (1,1) is the tile corner. */
  heights: Float32Array;
  /** TILE_MATERIAL_SAMPLES², row-major, MaterialId per vertex. */
  material: Uint8Array;
  minH: number;
  maxH: number;
  /** TILE_MATERIAL_SAMPLES², row-major: water surface in metres above the datum, NaN where dry (35). */
  waterSurface?: Float32Array;
  /** Two per material sample (along s, along u): flow in steps of WATER_FLOW_STEP_MPS, clamped to ±127. */
  waterFlow?: Int8Array;
  /** TILE_MATERIAL_SAMPLES², row-major: a WATER_KIND_IDS value per sample. */
  waterKind?: Uint8Array;
}

/** The whole-ring low-detail map the sky pass reads (or a band of rows of it). */
export interface OverviewData {
  ringKey: RingKey;
  /** Texels along s (wraps) and across u. */
  width: number;
  height: number;
  /** The rows this object covers: [start, end). The full map is [0, height). */
  rows: readonly [number, number];
  /** RGBA8 per texel, row-major; A = water mask (255 = water). */
  albedo: Uint8Array;
  /** Metres per texel, row-major. */
  heights: Float32Array;
}

/** What the low-detail world function says about a place. */
export interface CoarseSample {
  heightM: number;
  albedo: readonly [number, number, number];
  water: boolean;
  material: MaterialId;
}

export interface CapsuleHit {
  pos: RingPos;
  /** Local frame normal of what stopped the capsule, if anything did. */
  hitNormal?: readonly [number, number, number];
}

/**
 * The terrain service seam (21): the player controller and survey ask a Ground, never
 * worldgen directly, so dug volumes (10) can slot in behind it later.
 */
export interface Ground {
  heightAt(ts0: number, s: number, u: number): number;
  sweepCapsule(from: RingPos, to: RingPos, radiusM: number, heightM: number): CapsuleHit;
}
