// Core constants, coordinates, and SDF quantisation for M2 sparse editable terrain volumes
// (docs/tasks/m2-digging-volume.md, docs/design/10-digging-and-building.md).
// Pure exact arithmetic + @arcward/detmath (safe at great-ring circumferences up to 2^53).
import { floorMod, type MaterialId, type RingPos, TILE_BASE_M, TILE_QUADS } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';

/** Interior voxel count along each axis of a sparse volume storage chunk (16^3 = 4,096). */
export const VOLUME_CHUNK_VOXELS = 16;
/** Base grid spacing in metres, matching level-0 terrain vertex spacing (TILE_BASE_M / TILE_QUADS). */
export const VOLUME_VOXEL_M = TILE_BASE_M / TILE_QUADS; // 1 m
/** Side length of one storage chunk in metres. */
export const VOLUME_CHUNK_SPAN_M = VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M; // 16 m
/** Horizontal storage chunks per level-0 terrain tile edge (64 / 16 = 4). */
export const VOLUME_CHUNKS_PER_TILE = TILE_BASE_M / VOLUME_CHUNK_SPAN_M; // 4
/** Total interior voxels in one storage chunk. */
export const VOLUME_CHUNK_CELL_COUNT =
  VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
/** Ghost-apron width (voxels per side) emitted by `fillPaddedChunk` for meshing and gradients. */
export const VOLUME_PAD = 1;
/** Narrow-band signed-distance half-width (metres) mapped linearly to Int8 [-127, 127]. */
export const VOLUME_BAND_M = 2;
/** Maximum signed quantised magnitude (-128 is reserved so negation stays symmetric). */
export const VOLUME_SDF_MAX = 127;
/** Sentinel material byte meaning "inherit subsurfaceMaterialAt". */
export const VOLUME_MATERIAL_INHERIT = 0xff;
/** Binary header version emitted by `VolumeStore.packChunk`. */
export const VOLUME_CHUNK_FORMAT_VERSION = 1;

const INV_CHUNK_SPAN = 1 / VOLUME_CHUNK_SPAN_M; // 2^-4, exact
const INV_BAND_M = 1 / VOLUME_BAND_M; // 2^-1, exact
const DEQUANT_SCALE = VOLUME_BAND_M / VOLUME_SDF_MAX;

/** Canonical integer coordinates of one 16 × 16 × 16 m sparse volume chunk. */
export interface VolumeChunkKey {
  /** Wrapped circumferential chunk index in `[0, chunksAround0(ctx))`. */
  readonly cs: number;
  /** Across-ring chunk index `Math.floor(u / 16)`. */
  readonly cu: number;
  /** Radial (height) chunk index `Math.floor(h / 16)`. */
  readonly ch: number;
}

/** Mutable output scratch populated by `sampleVolumeInto`. */
export interface VolumeSample {
  /** Positive solid inside ground, negative open air above, 0 on the isosurface (metres). */
  densityM: number;
  /** Effective terrain material id at the queried point. */
  material: MaterialId;
}

/** Deterministic spherical terraforming operation applied through `VolumeStore.applyBrush`. */
export type VolumeBrushOp =
  | {
      readonly kind: 'dig';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly strength?: number;
    }
  | {
      readonly kind: 'fill';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly material: MaterialId;
      readonly strength?: number;
    }
  | {
      readonly kind: 'flatten';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly targetHM: number;
      readonly strength?: number;
    }
  | {
      readonly kind: 'smooth';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly strength?: number;
    };

/** Summary returned by `VolumeStore.applyBrush`. */
export interface VolumeEditResult {
  /** Distinct chunks whose stored state changed (including newly pruned chunks). */
  readonly touched: readonly VolumeChunkKey[];
  /** True when the brush tried to remove material at or below the unbreakable ring foundation. */
  readonly hitFoundation: boolean;
  /** Count of voxel writes clamped upward by the unbreakable ring foundation. */
  readonly clampedVoxels: number;
}

/** Optional sampling dimensions for `fillPaddedChunk` (e.g. `spanVoxels: 32` for `m2-digging-mesh`). */
export interface PaddedChunkOptions {
  /** Interior voxels per axis (`default = VOLUME_CHUNK_VOXELS = 16`, giving `size = 18`). */
  readonly spanVoxels?: number;
  /** Power-of-two sample stride (`0` -> 1 m, `1` -> 2 m; `default = 0`). */
  readonly lod?: 0 | 1;
}

/**
 * Dense padded density + material block baked for meshing (`idx = (lh * size + lu) * size + ls`,
 * with `size = spanVoxels + 2 * VOLUME_PAD`).
 */
export interface PaddedChunkField {
  key: VolumeChunkKey;
  readonly size: number;
  readonly sdf: Int8Array;
  readonly material: Uint8Array;
  hasEdits: boolean;
}

/** Internal record stored only for edited chunks (never allocated for untouched terrain). */
export interface VolumeChunkRecord {
  readonly cs: number;
  readonly cu: number;
  readonly ch: number;
  readonly sdf: Int8Array;
  material: Uint8Array | null;
}

/** Vertical span (inclusive `ch` bounds) of edited chunks occupying one `(cs, cu)` column. */
export interface VolumeColumnSpan {
  minCh: number;
  maxCh: number;
  count: number;
}

/** In-memory sparse repository holding only edited 16^3 volume chunks for one `RingContext`. */
export interface VolumeStore {
  readonly editedChunkCount: number;
  readonly byteLength: number;
  hasChunk(key: VolumeChunkKey): boolean;
  listEditedChunks(): VolumeChunkKey[];
  applyBrush(op: VolumeBrushOp): VolumeEditResult;
  deleteChunk(key: VolumeChunkKey): boolean;
  clear(): void;
  packChunk(key: VolumeChunkKey): ArrayBuffer;
  unpackChunk(buf: ArrayBuffer): VolumeChunkKey;
  /** Internal read-only chunk lookup used by `field.ts` (zero allocation when queried by wrapped coords). */
  getRecord(cs: number, cu: number, ch: number): VolumeChunkRecord | undefined;
  /** Internal read-only vertical edited span for one wrapped `(cs, cu)` column. */
  getColumnSpan(cs: number, cu: number): VolumeColumnSpan | undefined;
}

/** Total circumferential volume chunks round the ring (`ctx.tilesAround0 * 4`). */
export function chunksAround0(ctx: RingContext): number {
  return ctx.tilesAround0 * VOLUME_CHUNKS_PER_TILE;
}

/** Total circumferential 1 m voxels round the ring (`ctx.tilesAround0 * 64`). */
export function voxelsAround0(ctx: RingContext): number {
  return ctx.tilesAround0 * TILE_QUADS;
}

/**
 * Normalises arbitrary `(ts0, s)` into canonical tile index `ts0` in `[0, tilesAround0)` and
 * local offset `s` in `[0, TILE_BASE_M)` using exact float64 arithmetic (no bitwise wrap).
 */
export function normaliseSU(
  tilesAround0: number,
  ts0: number,
  s: number,
): { ts0: number; s: number } {
  if (
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s)
  ) {
    return { ts0: 0, s: 0 };
  }
  let nTs0 = ts0;
  let nS = s;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= tilesAround0) {
    nTs0 = floorMod(nTs0, tilesAround0);
  }
  return { ts0: nTs0 === 0 ? 0 : nTs0, s: nS === 0 ? 0 : nS };
}

/** Splits a wrapped circumferential chunk index `cs` into `(ts0, s)` without 32-bit truncation. */
export function chunkOriginS(cs: number, outTsS: [number, number]): void {
  const ts0 = Math.floor(cs / VOLUME_CHUNKS_PER_TILE);
  outTsS[0] = ts0;
  outTsS[1] = (cs - ts0 * VOLUME_CHUNKS_PER_TILE) * VOLUME_CHUNK_SPAN_M;
}

/** Splits a wrapped circumferential voxel index `vs` into `(ts0, s)` without 32-bit truncation. */
export function voxelOriginS(vs: number, outTsS: [number, number]): void {
  const ts0 = Math.floor(vs / TILE_QUADS);
  outTsS[0] = ts0;
  outTsS[1] = (vs - ts0 * TILE_QUADS) * VOLUME_VOXEL_M;
}

/** Converts any ring coordinate `(ts0, s, u, h)` into its canonical wrapped `VolumeChunkKey`. */
export function chunkKeyAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
): VolumeChunkKey {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    return { cs: 0, cu: 0, ch: 0 };
  }
  const totalChunks = chunksAround0(ctx);
  if (!Number.isFinite(totalChunks) || totalChunks <= 0) {
    return { cs: 0, cu: 0, ch: 0 };
  }
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const sub = Math.floor(norm.s * INV_CHUNK_SPAN);
  const cs = floorMod(norm.ts0 * VOLUME_CHUNKS_PER_TILE + sub, totalChunks);
  const cu = Number.isFinite(u) ? Math.floor(u * INV_CHUNK_SPAN) : 0;
  const ch = Number.isFinite(h) ? Math.floor(h * INV_CHUNK_SPAN) : 0;
  return {
    cs: cs === 0 ? 0 : cs,
    cu: cu === 0 ? 0 : cu,
    ch: ch === 0 ? 0 : ch,
  };
}

/** Collision-free string map key for canonical wrapped chunk coordinates (safe up to 2^53). */
export function chunkKeyId(cs: number, cu: number, ch: number): string {
  return `${cs}:${cu}:${ch}`;
}

/** Collision-free string map key for one wrapped `(cs, cu)` horizontal chunk column. */
export function columnKeyId(cs: number, cu: number): string {
  return `${cs}:${cu}`;
}

/** Linear row-major index inside a `16 × 16 × 16` interior storage chunk (`s` fastest, then `u`, `h`). */
export function voxelIndex(ls: number, lu: number, lh: number): number {
  return (lh * VOLUME_CHUNK_VOXELS + lu) * VOLUME_CHUNK_VOXELS + ls;
}

/** Linear row-major index inside a padded `size × size × size` field (`s` fastest, then `u`, `h`). */
export function paddedIndex(ls: number, lu: number, lh: number, size: number): number {
  return (lh * size + lu) * size + ls;
}

/** Quantises signed distance (metres) linearly into symmetric integer range `[-127, 127]`. */
export function quantiseSdf(densityM: number): number {
  if (!Number.isFinite(densityM)) {
    if (Number.isNaN(densityM)) return 0;
    return densityM > 0 ? VOLUME_SDF_MAX : -VOLUME_SDF_MAX;
  }
  const q = Math.round(clamp(densityM * INV_BAND_M, -1, 1) * VOLUME_SDF_MAX);
  return q === 0 ? 0 : q;
}

/** Converts a quantised Int8 SDF value in `[-127, 127]` back to metres in `[-VOLUME_BAND_M, VOLUME_BAND_M]`. */
export function dequantiseSdf(q: number): number {
  if (!Number.isFinite(q)) {
    if (Number.isNaN(q)) return 0;
    return q > 0 ? VOLUME_BAND_M : -VOLUME_BAND_M;
  }
  const d = clamp(q, -VOLUME_SDF_MAX, VOLUME_SDF_MAX) * DEQUANT_SCALE;
  return d === 0 ? 0 : d;
}
