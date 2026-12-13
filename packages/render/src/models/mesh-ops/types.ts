// Shared mesh representation and option types for packages/render/src/models/mesh-ops/.

export type Vec3 = readonly [number, number, number];

export interface MeshGeometry {
  /** Tightly packed `[x0, y0, z0, ...]` (`3 * vertexCount` floats). */
  readonly positions: Float32Array;
  /** Tightly packed unit outward normals `[nx0, ny0, nz0, ...]` (`3 * vertexCount` floats). */
  readonly normals: Float32Array;
  /** Optional texture/curve UVs `[u0, v0, ...]` (`2 * vertexCount` floats). */
  readonly uvs?: Float32Array;
  /** Optional scalar per-vertex tag (e.g., `partTag`, `matZone`, material id) (`vertexCount` floats). */
  readonly tags?: Float32Array;
  /** Outward clockwise triangle list (`frontFace: 'cw'`), `3 * triangleCount` indices. */
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

export interface MeshInput {
  readonly positions: Float32Array;
  readonly indices: Uint32Array | Uint16Array;
  readonly normals?: Float32Array;
  readonly uvs?: Float32Array;
  readonly tags?: Float32Array;
}

export interface WeldVerticesOptions {
  /** Spatial weld radius in metres (defaults to `1e-5`; `0` welds exact positions). */
  readonly tolerance?: number;
  /** Preserve distinct vertex `tags` across coincident positions (defaults to `true`). */
  readonly preserveTags?: boolean;
  /** Preserve distinct `uvs` within `uvTolerance` (defaults to `false`). */
  readonly preserveUvs?: boolean;
  /** UV weld radius when `preserveUvs` is enabled (defaults to `1e-4`). */
  readonly uvTolerance?: number;
  /** Drop zero-index or zero-area triangles after welding (defaults to `true`). */
  readonly dropDegenerate?: boolean;
}

export type OutwardOrientationMode = 'centroid' | 'closed-volume' | 'hints';

export interface OrientOutwardCwOptions {
  /** Orientation strategy (defaults to `'hints'` if `hints` provided, else `'centroid'`). */
  readonly mode?: OutwardOrientationMode;
  /** Explicit reference center for `'centroid'` mode. */
  readonly center?: Vec3;
  /** Per-triangle outward hint vectors (`3 * triangleCount` floats) for `'hints'` mode. */
  readonly hints?: Float32Array;
  /** Mutate input `indices` array in place instead of cloning (defaults to `false`). */
  readonly inPlace?: boolean;
}

export interface OrientOutwardCwResult {
  readonly indices: Uint32Array;
  readonly flippedCount: number;
}

export interface VerifyOutwardCwResult {
  readonly valid: boolean;
  readonly invertedCount: number;
  readonly degenerateCount: number;
  readonly signedVolume: number;
}

export type NormalWeightMode = 'area' | 'angle';

export interface ComputeCreaseNormalsOptions {
  /** Crease angle threshold in degrees (defaults to `38`; `0` = flat, `180` = fully smooth). */
  readonly creaseDeg?: number;
  /** Face weighting mode (`'area'` uses WASM `v128` SIMD; `'angle'` uses TS corner angles). */
  readonly weightMode?: NormalWeightMode;
  /** Optional outward CW orientation pass applied before computing normals. */
  readonly orient?: OrientOutwardCwOptions;
  /** Enable bounded WASM `v128` SIMD acceleration when supported (defaults to `true`). */
  readonly useWasm?: boolean;
}

export interface BezierPoint2D {
  readonly r: number;
  readonly z: number;
}

export interface CubicBezierSegment2D {
  readonly p0: BezierPoint2D;
  readonly p1: BezierPoint2D;
  readonly p2: BezierPoint2D;
  readonly p3: BezierPoint2D;
  readonly steps?: number;
  /** Optional material/part tag emitted onto vertices sampled along this segment. */
  readonly tag?: number;
  /** Mark a sharp crease transition after `p3` when stitching multiple segments. */
  readonly hardAfter?: boolean;
}

export interface ProfilePoint2D {
  readonly r: number;
  readonly z: number;
  readonly v?: number;
  readonly tag?: number;
  readonly hardAfter?: boolean;
}

export interface LatheBezierOptions {
  /** Cubic Bézier profile curve segments evaluated from bottom to top. */
  readonly segments?: readonly CubicBezierSegment2D[];
  /** Explicit sampled 2D profile points (alternative to `segments`). */
  readonly profile?: readonly ProfilePoint2D[];
  /** Default steps per cubic Bézier segment when `seg.steps` is omitted (defaults to `8`). */
  readonly curveSteps?: number;
  /** Radial revolution segments around the axis (defaults to `20`). */
  readonly radialSegments?: number;
  /** Starting azimuth angle in radians (defaults to `0`). */
  readonly startAngle?: number;
  /** Total revolution sweep in radians (defaults to `2 * Math.PI`). */
  readonly arcAngle?: number;
  /** Emit bottom pole cap when starting radius > 0 (defaults to `false`). */
  readonly capBottom?: boolean;
  /** Emit top pole cap when ending radius > 0 (defaults to `false`). */
  readonly capTop?: boolean;
  /** Crease angle in degrees for smooth normal splitting (defaults to `38`). */
  readonly creaseDeg?: number;
  /** Origin translation in local model metres (defaults to `[0, 0, 0]`). */
  readonly center?: Vec3;
  /** Revolution axis (`'z'` matches Ringworld Z-up; `'y'` also supported). */
  readonly axis?: 'z' | 'y';
  /** Default scalar `tag` when segment/point omits one (defaults to `0`). */
  readonly defaultTag?: number;
  /** Allow toggling WASM SIMD normal computation (defaults to `true`). */
  readonly useWasm?: boolean;
}

export interface BeveledPrismOptions {
  /** Number of polygon sides before corner chamfering (e.g., `4`, `6`, `8`, `24`). */
  readonly sides: number;
  /** Bottom z elevation in local model metres. */
  readonly z0: number;
  /** Top z elevation in local model metres. */
  readonly z1: number;
  /** Bottom X radius (m). */
  readonly rx0: number;
  /** Bottom Y radius (m; defaults to `rx0`). */
  readonly ry0?: number;
  /** Top X radius (m; defaults to `rx0`). */
  readonly rx1?: number;
  /** Top Y radius (m; defaults to `ry0 ?? rx1`). */
  readonly ry1?: number;
  /** XY corner chamfer width in metres (`0` = sharp polygonal corners). */
  readonly cornerBevel?: number;
  /** Segments across each chamfered XY corner (defaults to `1`). */
  readonly cornerSegments?: number;
  /** Bottom rim edge bevel height/inset in metres (`0` = sharp edge). */
  readonly bevelBottom?: number;
  /** Top rim edge bevel height/inset in metres (`0` = sharp edge). */
  readonly bevelTop?: number;
  /** Segments across top/bottom edge bevels (defaults to `1`). */
  readonly bevelSegments?: number;
  /** Initial angular phase in radians (defaults to `0`). */
  readonly phaseRad?: number;
  /** Center XY offset `[cx, cy]` (defaults to `[0, 0]`). */
  readonly centerXY?: readonly [number, number];
  /** Cap bottom end (defaults to `true`). */
  readonly capBottom?: boolean;
  /** Cap top end (defaults to `true`). */
  readonly capTop?: boolean;
  /** Scalar per-vertex tag (defaults to `0`). */
  readonly tag?: number;
  /** Crease angle in degrees (defaults to `38`). */
  readonly creaseDeg?: number;
  /** Allow toggling WASM SIMD normal computation (defaults to `true`). */
  readonly useWasm?: boolean;
}

export interface ChamferBoxOptions {
  /** Box width along X (m). */
  readonly width: number;
  /** Box depth along Y (m). */
  readonly depth: number;
  /** Box height along Z (m). */
  readonly height: number;
  /** Edge chamfer/fillet size in metres (clamped below 45% of min half-extent). */
  readonly bevel: number;
  /** `1` emits a crisp 45-degree architectural chamfer; `>= 2` emits a curved fillet. */
  readonly bevelSegments?: number;
  /** Box center in local metres (defaults to `[0, 0, 0]`). */
  readonly center?: Vec3;
  /** Scalar per-vertex tag (defaults to `0`). */
  readonly tag?: number;
  /** Crease angle in degrees (defaults to `38`). */
  readonly creaseDeg?: number;
  /** Allow toggling WASM SIMD normal computation (defaults to `true`). */
  readonly useWasm?: boolean;
}

/**
 * Packs `MeshGeometry` into an interleaved 8-float (`32 B`) vertex buffer
 * `[x, y, z, w0, nx, ny, nz, w1]` compatible with `ArtifactsPass` and `HeroLandmarksPass`.
 */
export function packMeshVec4Pair(
  mesh: Pick<MeshGeometry, 'positions' | 'normals' | 'tags' | 'vertexCount'>,
  w0: number | Float32Array = 0,
  w1: number | Float32Array = 0,
): Float32Array {
  const n = mesh.vertexCount;
  const out = new Float32Array(n * 8);
  const pos = mesh.positions;
  const norm = mesh.normals;
  const w0Arr = typeof w0 === 'number' ? null : w0;
  const w1Arr = typeof w1 === 'number' ? null : w1;
  const w0Val = typeof w0 === 'number' ? w0 : 0;
  const w1Val = typeof w1 === 'number' ? w1 : 0;

  for (let i = 0; i < n; i++) {
    const p = i * 3;
    const o = i * 8;
    out[o] = pos[p] ?? 0;
    out[o + 1] = pos[p + 1] ?? 0;
    out[o + 2] = pos[p + 2] ?? 0;
    out[o + 3] = w0Arr ? (w0Arr[i] ?? 0) : w0Val;
    out[o + 4] = norm[p] ?? 0;
    out[o + 5] = norm[p + 1] ?? 0;
    out[o + 6] = norm[p + 2] ?? 1;
    out[o + 7] = w1Arr ? (w1Arr[i] ?? 0) : w1Val;
  }
  return out;
}
