// Types, constants, and GPU instance layout for procedural fauna rendering (`?flags=fauna`, #1304).
// Mirrors `worldgen-fauna` body plans cleanly inside `@arcward/render` without @arcward/core changes.
import { PASS_ORDER, type Rgb, type RingKey } from '@arcward/core';

/** Feature flag gating procedural fauna rendering (`?flags=fauna`). */
export const FAUNA_FLAG = 'fauna';

/**
 * Runs immediately after `groundcover` (240) and before `sceneCopy` (270) so fauna coalesce into
 * `ctx.sharedColorPass`, write reversed-Z depth, cast/appear in SSR water reflections, and
 * receive full aerial perspective cleanly.
 */
export const FAUNA_PASS_ORDER = PASS_ORDER.groundcover + 10;

/** Maximum GPU-instanced creatures uploaded and drawn per frame. */
export const MAX_VISIBLE_FAUNA = 2048;

/** Outer draw distance (metres) beyond which individual fauna instances fade out smoothly. */
export const FAUNA_DRAW_DISTANCE_M = 420;

/** Canonical ordered list of procedural body-plan archetypes shared with `worldgen-fauna`. */
export const FAUNA_BODY_PLANS = ['grazer', 'glider', 'shoaler', 'burrower', 'construct'] as const;

export type FaunaBodyPlan = (typeof FAUNA_BODY_PLANS)[number];

export type FaunaSurface = 'fur' | 'scale' | 'chitin' | 'feather' | 'ceramic';

/** Compact integer body-plan index (`0..4`) used for mesh bucket sorting and shader gait switch. */
export const FAUNA_PLAN_ID: Record<FaunaBodyPlan, number> = {
  grazer: 0,
  glider: 1,
  shoaler: 2,
  burrower: 3,
  construct: 4,
};

export const FAUNA_PLAN_COUNT = FAUNA_BODY_PLANS.length;

/**
 * Vertex stride in floats (`vec4 posTone` + `vec4 normPart` + `vec4 uvAoMat` = 12 floats = 48 bytes):
 * - `@location(0) posTone` (offset 0): `(x, y, z, tone [0..1])`
 * - `@location(1) normPart` (offset 16): `(nx, ny, nz, partId [0..5])`
 * - `@location(2) uvAoMat` (offset 32): `(u [0..1], v [0..1], ao [0..1], materialId [0..7])`
 */
export const FAUNA_VERTEX_FLOATS = 12;
export const FAUNA_VERTEX_BYTES = FAUNA_VERTEX_FLOATS * 4;

/** Anatomical material region IDs packed into `@location(2) uvAoMat.w` (#5228, #5229, #5230). */
export const FAUNA_MATERIAL_ID = {
  body: 0,
  belly: 1,
  crest: 2,
  eye: 3,
  horn: 4,
  membrane: 5,
  emissive: 6,
  trim: 7,
} as const;

export type FaunaMaterialName = keyof typeof FAUNA_MATERIAL_ID;
export type FaunaMaterialId = (typeof FAUNA_MATERIAL_ID)[FaunaMaterialName];

/** Number of geometric detail levels stored per body plan in `FaunaMeshAtlas.lodRanges`. */
export const FAUNA_LOD_COUNT = 3;
export type FaunaLodLevel = 0 | 1 | 2;

/** Distance thresholds (metres) separating LOD0 (< 35 m), LOD1 (35–90 m), and LOD2 (> 90 m). */
export const FAUNA_LOD_DISTANCES_M = [35, 90] as const;

/** GPU instance stride in floats (`4 x vec4<f32>` = 16 floats = 64 bytes). */
export const FAUNA_INSTANCE_FLOATS = 16;
export const FAUNA_INSTANCE_BYTES = FAUNA_INSTANCE_FLOATS * 4;

/** Render-relevant species traits matching `worldgen-fauna` `FaunaSpecies`. */
export interface FaunaSpeciesRenderSpec {
  readonly id: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly bodyLengthM: number;
  readonly shoulderHeightM: number;
  readonly cruiseSpeedMps: number;
  readonly baseRgb: Rgb;
  readonly accentRgb: Rgb;
}

/**
 * Struct-of-arrays batch passed to `FaunaPass.setFaunaBatch(...)` by `sim-fauna`, tests, or
 * procedural preview helpers. Accepts either `speedMps` / `phaseOffset` or `sim-fauna`'s
 * `(velS, velU)` / `gaitPhase` zero-copy typed-array buffers (`length >= count`).
 */
export interface FaunaRenderBatch {
  readonly ringKey: RingKey;
  readonly count: number;
  readonly ts0?: Float64Array | Int32Array;
  readonly s: Float64Array | Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly pitchRad?: Float32Array;
  readonly speedMps?: Float32Array;
  readonly velS?: Float32Array;
  readonly velU?: Float32Array;
  readonly phaseOffset?: Float32Array;
  readonly gaitPhase?: Float32Array;
  readonly speciesId: Uint16Array;
  readonly species: readonly FaunaSpeciesRenderSpec[];
}

/** Ergonomic object descriptor converted by `buildFaunaBatchFromItems` for tests/workbenches. */
export interface FaunaRenderItem {
  readonly ts0?: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yawRad: number;
  readonly pitchRad?: number;
  readonly speedMps: number;
  readonly phaseOffset?: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly bodyLengthM?: number;
  readonly shoulderHeightM?: number;
  readonly baseRgb?: Rgb;
  readonly accentRgb?: Rgb;
}

/** Submesh draw range inside the shared static fauna vertex/index buffer. */
export interface FaunaMeshRange {
  readonly planId: number;
  readonly lod?: FaunaLodLevel;
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly baseVertex: number;
  readonly vertexCount: number;
}

/** Combined CPU geometry payload for all 5 body-plan archetypes across LOD0/LOD1/LOD2. */
export interface FaunaMeshAtlas {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  /** LOD0 draw ranges indexed by `planId` (`0..4`, matches `lodRanges[planId][0]`). */
  readonly ranges: readonly FaunaMeshRange[];
  /** Full multi-LOD draw ranges indexed `[planId][lod]` (`5 plans × 3 LODs`). */
  readonly lodRanges: readonly (readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange])[];
}

/** Diagnostics exposed by `FaunaPass` for automated tests and benchmarks. */
export interface FaunaPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
}
