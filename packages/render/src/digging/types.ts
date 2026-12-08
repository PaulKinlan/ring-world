// Shared constants and CPU/GPU mesh types for M2 smooth terrain-volume meshing
// (`docs/tasks/m2-digging-mesh.md`, behind `?flags=digging`).
// Structurally accepts `m2-digging-volume`'s `PaddedChunkField` (`size`, `sdf`, `material`,
// row-major `idx = (lh * size + lu) * size + ls`, positive density = solid by default) with
// zero repacking, while supporting any uniform padded grid (e.g. 16^3 -> size 18, 32^3 -> size 34).

export const DIG_FLAG = 'digging';

/** High bit set in `DigChunkMesh.materials` when a vertex touches the unbreakable foundation. */
export const DIG_FOUNDATION_FLAG = 0x80;
/** Low 7 bits store the numeric `@arcward/core` `MaterialId`. */
export const DIG_MATERIAL_MASK = 0x7f;

/** Interleaved GPU vertex stride: f32x3 pos (12 B) + snorm8x4 normal (4 B) + u8 material + 3 B pad. */
export const DIG_VERTEX_STRIDE_BYTES = 20;

/** Default per-frame upload caps for bounded streaming work in `DiggingPass`. */
export const DIG_MAX_UPLOADS_PER_FRAME = 4;
export const DIG_UPLOAD_SLICE_MS = 0.5;

/** Bitmask marking chunk boundary faces that border untouched height-field terrain. */
export const UNTOUCHED_FACE = {
  negS: 1 << 0,
  posS: 1 << 1,
  negU: 1 << 2,
  posU: 1 << 3,
} as const;

/** Read-only padded scalar density chunk consumed by `meshDensityChunk`. */
export interface DensityChunkView {
  /** Samples per axis including symmetric outer ghost apron (`span + 2 * pad`). */
  readonly size: number;
  /** Row-major scalar field indexed by `(lh * size + lu) * size + ls`. */
  readonly sdf: Int8Array | Float32Array;
  /** Row-major primary `MaterialId` per sample corner (same layout as `sdf`). */
  readonly material: Uint8Array;
  /** Ghost-apron thickness in samples on each side (default `1`). */
  readonly pad?: number;
  /** Physical spacing in metres between adjacent samples in `sdf` (default `1`). */
  readonly voxelSizeM?: number;
  /**
   * Stride in source samples per meshed cell (`1` = native resolution, `2` = half-resolution
   * far-LOD extraction; requires `pad >= subsample` for crack-free cross-chunk seams, or pass a
   * pre-coarsened `pad: 1, voxelSizeM: 2, subsample: 1` field from `fillPaddedChunk`). Default `1`.
   */
  readonly subsample?: 1 | 2;
  /**
   * Density polarity: `true` means `sdf >= 0` is solid and `sdf < 0` is air (`heightAt - h`,
   * matching `m2-digging-volume`); `false` flips the sign for negative-inside SDFs. Default `true`.
   */
  readonly positiveIsSolid?: boolean;
  /** Optional `MaterialId` treated as the unbreakable ring foundation (`DIG_FOUNDATION_FLAG`). */
  readonly foundationMaterialId?: number;
  /** Bitmask from `UNTOUCHED_FACE` indicating vertical perimeter borders snapped to `heightAt`. */
  readonly untouchedFaces?: number;
  /** Chunk-local `h = 0` elevation in metres (subtracted from `heightAt` results; default `0`). */
  readonly originH?: number;
  /** Height-field elevation in metres at chunk-local `(localS, localU)` for perimeter snapping. */
  readonly heightAt?: (localS: number, localU: number) => number;
  /** Optional outward unit height-field normal writer for snapped perimeter vertices. */
  readonly normalAt?: (localS: number, localU: number, out: [number, number, number]) => void;
}

/** Tight chunk-local axis-aligned bounding box in metres `(s, u, h)`. */
export interface DigChunkBounds {
  minS: number;
  minU: number;
  minH: number;
  maxS: number;
  maxU: number;
  maxH: number;
}

/** Indexed smooth triangle mesh produced in chunk-local coordinates with `frontFace: 'cw'` winding. */
export interface DigChunkMesh {
  /** Vertex offsets `(ds, du, dh)` in metres (`length === vertexCount * 3`). */
  readonly positions: Float32Array;
  /** Packed outward-into-air unit normals as `snorm8x4` (`[-127, 127]`, `w = 0`, `length === vertexCount * 4`). */
  readonly normals: Int8Array;
  /** Material id in bits 0..6 plus `DIG_FOUNDATION_FLAG` in bit 7 (`length === vertexCount`). */
  readonly materials: Uint8Array;
  /** Clockwise triangle index buffer where `(v1 - v0) x (v2 - v0)` points outward into air. */
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly bounds: DigChunkBounds;
}

/** Byte span allocated inside a sub-allocated GPU or virtual pool buffer. */
export interface BufferSpan {
  readonly offset: number;
  readonly size: number;
}

/** Resident chunk entry tracked by `DigAtlasPool`. */
export interface DigChunkSlot {
  readonly key: string;
  readonly vertexOffset: number;
  readonly vertexCapacity: number;
  readonly vertexCount: number;
  readonly indexOffset: number;
  readonly indexCapacity: number;
  readonly indexCount: number;
  readonly bounds: DigChunkBounds;
}

export interface DigAtlasStats {
  readonly residentChunks: number;
  readonly vertexBytesUsed: number;
  readonly vertexBytesCapacity: number;
  readonly indexBytesUsed: number;
  readonly indexBytesCapacity: number;
  readonly freeVertexSpans: number;
  readonly freeIndexSpans: number;
}

export type DigAtlasUpsertResult =
  | { readonly ok: true; readonly slot: DigChunkSlot | null; readonly reused: boolean }
  | { readonly ok: false; readonly reason: 'vertex-capacity' | 'index-capacity' };
