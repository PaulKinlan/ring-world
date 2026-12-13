// Shared geometry, subdivision cage, declarative SDF AST, and pipeline option types
// for tools/models/src/sculpt/ (`SourceMesh`-compatible, Layer 8 `@arcward/core` only).
import type { ModelKind, SourceMesh } from '@arcward/core';

export type Vec3 = readonly [number, number, number];

export interface CreaseEdge {
  readonly a: number;
  readonly b: number;
  /** Pixar semi-sharp crease weight: `0` = smooth, `0..1` = fractional, `>= 1` = sharp (`Infinity` = infinite). */
  readonly weight: number;
}

export interface QuadCage {
  readonly positions: Float32Array;
  readonly faces: readonly (readonly number[])[];
  readonly creases?: readonly CreaseEdge[];
  readonly materialIds?: Uint8Array;
  readonly faceMaterialIds?: Uint8Array;
  readonly uvs?: Float32Array;
}

export interface TriCage {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly creases?: readonly CreaseEdge[];
  readonly materialIds?: Uint8Array;
  readonly uvs?: Float32Array;
}

export type UvProjectionMode = 'box' | 'cylindrical' | 'planar';

export interface SubdivideOptions {
  /** Number of subdivision iterations (`>= 1`, defaults to `1`). */
  readonly levels?: number;
  /** Crease angle (degrees) for final smooth/split normal evaluation (defaults to `42`). */
  readonly creaseDeg?: number;
  /** Automatic UV projection when input omits UVs or after topology refinement (defaults to `'box'`). */
  readonly uvMode?: UvProjectionMode;
  /** Default material slot `0..7` when input omits `materialIds` (defaults to `0`). */
  readonly materialId?: number;
  /** Use bounded v128 WASM kernel when available (defaults to `true`). */
  readonly useWasm?: boolean;
}

export interface TaubinSmoothOptions {
  /** Number of `(lambda, mu)` pass pairs (defaults to `6`). */
  readonly iterations?: number;
  /** Shrinking pass weight in `(0, 1)` (defaults to `0.5`). */
  readonly lambda?: number;
  /** Inflating pass weight `< -lambda` (defaults to `-0.53`). */
  readonly mu?: number;
  /** Lock open boundary vertices in place (defaults to `true`). */
  readonly lockBoundary?: boolean;
  /** Use bounded v128 WASM kernel when available (defaults to `true`). */
  readonly useWasm?: boolean;
}

export interface BezierPoint2D {
  readonly r: number;
  readonly y: number;
}

export interface BezierLatheSegment {
  readonly p0: BezierPoint2D;
  readonly p1: BezierPoint2D;
  readonly p2: BezierPoint2D;
  readonly p3: BezierPoint2D;
  readonly steps?: number;
}

export type SdfNode =
  | { readonly kind: 'sphere'; readonly center?: Vec3; readonly radius: number }
  | {
      readonly kind: 'box';
      readonly center?: Vec3;
      readonly halfExtents: Vec3;
      readonly round?: number;
    }
  | {
      readonly kind: 'capsule';
      readonly a: Vec3;
      readonly b: Vec3;
      readonly radiusA: number;
      readonly radiusB?: number;
    }
  | {
      readonly kind: 'torus';
      readonly center?: Vec3;
      readonly majorRadius: number;
      readonly minorRadius: number;
    }
  | { readonly kind: 'ellipsoid'; readonly center?: Vec3; readonly radii: Vec3 }
  | {
      readonly kind: 'cylinder';
      readonly center?: Vec3;
      readonly radius: number;
      readonly halfHeight: number;
      readonly round?: number;
    }
  | { readonly kind: 'union'; readonly a: SdfNode; readonly b: SdfNode }
  | { readonly kind: 'subtract'; readonly a: SdfNode; readonly b: SdfNode }
  | { readonly kind: 'intersect'; readonly a: SdfNode; readonly b: SdfNode }
  | { readonly kind: 'smoothUnion'; readonly a: SdfNode; readonly b: SdfNode; readonly k: number }
  | {
      readonly kind: 'smoothSubtract';
      readonly a: SdfNode;
      readonly b: SdfNode;
      readonly k: number;
    }
  | {
      readonly kind: 'smoothIntersect';
      readonly a: SdfNode;
      readonly b: SdfNode;
      readonly k: number;
    }
  | { readonly kind: 'translate'; readonly child: SdfNode; readonly offset: Vec3 }
  | { readonly kind: 'scale'; readonly child: SdfNode; readonly factor: number }
  | { readonly kind: 'rotateEuler'; readonly child: SdfNode; readonly eulerRad: Vec3 }
  | { readonly kind: 'twistY'; readonly child: SdfNode; readonly rate: number }
  | { readonly kind: 'bendX'; readonly child: SdfNode; readonly rate: number }
  | {
      readonly kind: 'catmullRomChain';
      readonly points: readonly Vec3[];
      readonly radiusStart: number;
      readonly radiusEnd?: number;
      readonly samples?: number;
      readonly smoothK?: number;
    }
  | {
      readonly kind: 'bezierLathe';
      readonly segments: readonly BezierLatheSegment[];
      readonly center?: Vec3;
      readonly smoothK?: number;
    };

export interface ReliefStampOptions {
  /** Normalized `[0, 1]` Float32 or `[0, 255]` Uint8 grayscale height map. */
  readonly heightMap: Float32Array | Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Peak outward normal displacement in metres. */
  readonly strengthM: number;
  /** UV mapping used if mesh lacks custom UVs (defaults to `'box'`). */
  readonly projection?: UvProjectionMode;
}

export interface SurfaceNetsOptions {
  /** Isosurface bounding box in local metres (`min`, `max`). */
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
  /** Grid sample resolution along each axis (defaults to `64`). */
  readonly resolution?: number | readonly [number, number, number];
  /** Taubin `(lambda, mu)` volume-preserving smoothing iterations (defaults to `6`). */
  readonly taubinIterations?: number;
  readonly lambda?: number;
  readonly mu?: number;
  /** Optional grayscale relief stamp displacement applied along smooth surface normals. */
  readonly reliefStamp?: ReliefStampOptions;
  /** Crease angle (degrees) for final normals (defaults to `48`). */
  readonly creaseDeg?: number;
  /** UV projection mode (defaults to `'box'`). */
  readonly uvMode?: UvProjectionMode;
  /** Uniform material id slot `0..7` (defaults to `0`). */
  readonly materialId?: number;
  /** Use bounded v128 WASM kernels when available (defaults to `true`). */
  readonly useWasm?: boolean;
}

export interface SculptGlbExportOptions {
  /** Model kind (`prop` | `ruin` | `station` | `craft`) when using standard LOD ceilings. */
  readonly kind?: ModelKind;
  /** Custom `[lod0, lod1, lod2]` max triangle targets (overrides `MODEL_LIMITS[kind]`). */
  readonly lodTargets?: readonly [number, number, number];
  /** Bake AO + edge-wear masks cleanly via `bakeMasks` (defaults to `true`). */
  readonly bakeAoWear?: boolean;
}

export interface SculptGlbExportResult {
  readonly glb: Uint8Array;
  readonly lods: readonly [SourceMesh, SourceMesh, SourceMesh];
  readonly masks: Uint8Array;
  readonly triangleCounts: readonly [number, number, number];
}
