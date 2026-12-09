// Continuous density/material sampling and padded block extraction for M2 sparse editable terrain
// volumes (docs/tasks/m2-digging-volume.md, docs/design/10-digging-and-building.md).
// Positive SDF denotes solid terrain (outward normals along -grad); untouched cells and unedited
// neighbourhoods stay bit-exact with `heightAt(ctx, ts0, s, u) - h` and transition C0-continuously
// into edited voxels without quantisation cliff jumps across chunk borders.
import { floorMod, type MaterialId, TILE_BASE_M, TILE_QUADS } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { classifyMaterial } from '../terrain/layers.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from '../water/carve/valley.ts';
import {
  ensureColumnFoundation,
  ensureColumnSurfaceMat,
  getColumnSlice,
  peekColumnSlice,
  type VolumeColumnSlice,
} from './column-cache.ts';
import {
  baseFoundationHeightAt,
  FOUNDATION_SHELL_MARGIN_M,
  SURFACE_SKIN_DEPTH_M,
  solidSurfaceMaterial,
  subsurfaceMaterialAt,
} from './foundation.ts';
import {
  chunksAround0,
  dequantiseSdf,
  type PaddedChunkField,
  type PaddedChunkOptions,
  paddedIndex,
  quantiseSdf,
  VOLUME_BAND_M,
  VOLUME_CHUNK_VOXELS,
  VOLUME_MATERIAL_INHERIT,
  VOLUME_PAD,
  VOLUME_SDF_MAX,
  type VolumeChunkKey,
  type VolumeChunkRecord,
  type VolumeSample,
  type VolumeStore,
  voxelIndex,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';
import {
  evalBaseHeightFast,
  evalHeightFast,
  evalHeightNormalisedFast,
  evalMaterialFast,
  getVolumeKernelRuntime,
  MAX_ACTIVE_SLAB_CHUNKS,
  MAX_PADDED_SIZE,
  MAX_SLAB_SLOTS,
  SLAB_CHUNK_CELLS,
} from './wasm/index.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_CHUNK_VOXELS = 1 / VOLUME_CHUNK_VOXELS; // 2^-4, exact
/** Maximum padded block side cached in the per-RingContext base column LRU (covers 18^3 and 34^3). */
const MAX_CACHED_PADDED_SIZE = 36;
/** Bounded LRU capacity per RingContext (~160 KiB for 18^3 blocks; allocated strictly on fillPaddedChunk). */
const MAX_PADDED_COLUMN_CACHE = 32;

const tsScratch: [number, number] = [0, 0];
const apronCarveSet = createCarveSet();
const apronWaterInfo = emptyWaterInfo();

interface PaddedColumnEntry {
  readonly ground: Float64Array;
  readonly waterSurface: Float64Array;
  readonly found: Float64Array;
  readonly mat: Uint8Array;
  readonly foundReady: Uint8Array;
  readonly matReady: Uint8Array;
}

const paddedColumnCaches = new WeakMap<RingContext, Map<string, PaddedColumnEntry>>();

let scratchSide = 0;
let scratchVs = new Float64Array(0);
let scratchCs = new Float64Array(0);
let scratchLs = new Int32Array(0);
let scratchVu = new Float64Array(0);
let scratchCu = new Float64Array(0);
let scratchLu = new Int32Array(0);
let scratchUniqueCs = new Float64Array(0);
let scratchUniqueCu = new Float64Array(0);
let scratchLsToSRun = new Int32Array(0);
let scratchLuToURun = new Int32Array(0);
let scratchSlabRecs: (VolumeChunkRecord | undefined)[] = [];
let scratchColGround = new Float64Array(0);
let scratchColWaterSurface = new Float64Array(0);
let scratchColFound = new Float64Array(0);
let scratchColMat = new Uint8Array(0);
let scratchColFoundReady = new Uint8Array(0);
let scratchColMatReady = new Uint8Array(0);
let scratchColSlice: (VolumeColumnSlice | undefined)[] = [];

function ensurePaddedScratch(size: number, needScratchCols: boolean): void {
  if (size > scratchSide) {
    scratchSide = size;
    scratchVs = new Float64Array(size);
    scratchCs = new Float64Array(size);
    scratchLs = new Int32Array(size);
    scratchVu = new Float64Array(size);
    scratchCu = new Float64Array(size);
    scratchLu = new Int32Array(size);
    scratchUniqueCs = new Float64Array(size);
    scratchUniqueCu = new Float64Array(size);
    scratchLsToSRun = new Int32Array(size);
    scratchLuToURun = new Int32Array(size);
    scratchColSlice = new Array<VolumeColumnSlice | undefined>(size * size);
  }
  const cols = size * size;
  if (needScratchCols && scratchColGround.length < cols) {
    scratchColGround = new Float64Array(cols);
    scratchColWaterSurface = new Float64Array(cols);
    scratchColFound = new Float64Array(cols);
    scratchColMat = new Uint8Array(cols);
    scratchColFoundReady = new Uint8Array(cols);
    scratchColMatReady = new Uint8Array(cols);
  }
}

function evalApronHeight(ctx: RingContext, vsWrapped: number, vu: number): number {
  voxelOriginS(vsWrapped, tsScratch);
  const ts0c = tsScratch[0];
  const sc = tsScratch[1];
  const base = evalBaseHeightFast(ctx, ts0c, sc, vu, TERRAIN_OCTAVES);
  return carveInSet(apronCarveSet, ts0c * TILE_BASE_M + sc, vu, base, true, null);
}

/** Exact base heightfield signed distance in metres (positive solid, negative air). */
export function baseDensityAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
): number {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return 0;
  }
  return evalHeightFast(ctx, ts0, s, u) - h;
}

function columnHeight(ctx: RingContext, vs: number, vu: number): number {
  voxelOriginS(vs, tsScratch);
  return evalHeightNormalisedFast(ctx, tsScratch[0], tsScratch[1], vu);
}

/**
 * Evaluates only the continuous signed density (metres; positive solid, negative open air) at
 * `(ts0, s, u, h)` without computing surface or subsurface materials. Bit-exact with
 * `sampleVolumeInto(...).densityM`, and accepts optional pre-evaluated `knownGroundH` /
 * `knownFoundationH` for callers scanning along a fixed `(ts0, s, u)` column.
 */
export function sampleDensityAt(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  knownGroundH?: number,
  knownFoundationH?: number,
): number {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !store ||
    typeof store !== 'object' ||
    Array.isArray(store) ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return 0;
  }
  const safeKnownGroundH =
    knownGroundH !== undefined && Number.isFinite(knownGroundH) ? knownGroundH : undefined;
  const safeKnownFoundationH =
    knownFoundationH !== undefined && Number.isFinite(knownFoundationH)
      ? knownFoundationH
      : undefined;
  const tilesAround = ctx.tilesAround0;
  let nTs0 = ts0;
  let nS = s;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS * INV_TILE_BASE);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= tilesAround) {
    nTs0 = floorMod(nTs0, tilesAround);
  }

  if (store.editedChunkCount === 0) {
    return (safeKnownGroundH ?? evalHeightNormalisedFast(ctx, nTs0, nS, u)) - h;
  }

  const totalVoxels = voxelsAround0(ctx);
  const sFloor = Math.floor(nS);
  const fs = nS - sFloor;
  const vs0 = nTs0 * TILE_QUADS + sFloor;
  const vs1 = vs0 + 1 >= totalVoxels ? 0 : vs0 + 1;
  const vu0 = Math.floor(u);
  const fu = u - vu0;
  const vu1 = vu0 + 1;
  const vh0 = Math.floor(h);
  const fh = h - vh0;
  const vh1 = vh0 + 1;

  const cs0 = Math.floor(vs0 * INV_CHUNK_VOXELS);
  const cs1 = Math.floor(vs1 * INV_CHUNK_VOXELS);
  const cu0 = Math.floor(vu0 * INV_CHUNK_VOXELS);
  const cu1 = Math.floor(vu1 * INV_CHUNK_VOXELS);
  const ch0 = Math.floor(vh0 * INV_CHUNK_VOXELS);
  const ch1 = Math.floor(vh1 * INV_CHUNK_VOXELS);

  const r000 = store.getRecord(cs0, cu0, ch0);
  const r100 = cs1 === cs0 ? r000 : store.getRecord(cs1, cu0, ch0);
  const r010 = cu1 === cu0 ? r000 : store.getRecord(cs0, cu1, ch0);
  const r110 = cu1 === cu0 ? r100 : cs1 === cs0 ? r010 : store.getRecord(cs1, cu1, ch0);
  let r001: VolumeChunkRecord | undefined;
  let r101: VolumeChunkRecord | undefined;
  let r011: VolumeChunkRecord | undefined;
  let r111: VolumeChunkRecord | undefined;
  if (ch1 === ch0) {
    r001 = r000;
    r101 = r100;
    r011 = r010;
    r111 = r110;
  } else {
    r001 = store.getRecord(cs0, cu0, ch1);
    r101 = cs1 === cs0 ? r001 : store.getRecord(cs1, cu0, ch1);
    r011 = cu1 === cu0 ? r001 : store.getRecord(cs0, cu1, ch1);
    r111 = cu1 === cu0 ? r101 : cs1 === cs0 ? r011 : store.getRecord(cs1, cu1, ch1);
  }

  const g = safeKnownGroundH ?? evalHeightNormalisedFast(ctx, nTs0, nS, u);
  const baseD = g - h;
  if (
    r000 === undefined &&
    r100 === undefined &&
    r010 === undefined &&
    r110 === undefined &&
    r001 === undefined &&
    r101 === undefined &&
    r011 === undefined &&
    r111 === undefined
  ) {
    return baseD;
  }

  const ls0 = vs0 - cs0 * VOLUME_CHUNK_VOXELS;
  const ls1 = vs1 - cs1 * VOLUME_CHUNK_VOXELS;
  const lu0 = vu0 - cu0 * VOLUME_CHUNK_VOXELS;
  const lu1 = vu1 - cu1 * VOLUME_CHUNK_VOXELS;
  const lh0 = vh0 - ch0 * VOLUME_CHUNK_VOXELS;
  const lh1 = vh1 - ch1 * VOLUME_CHUNK_VOXELS;

  let g00: number;
  let g10: number;
  let g01: number;
  let g11: number;
  if (
    ls0 >= 0 &&
    ls0 < VOLUME_CHUNK_VOXELS &&
    ls1 >= 0 &&
    ls1 < VOLUME_CHUNK_VOXELS &&
    lu0 >= 0 &&
    lu0 < VOLUME_CHUNK_VOXELS &&
    lu1 >= 0 &&
    lu1 < VOLUME_CHUNK_VOXELS &&
    Number.isSafeInteger(vu0) &&
    Number.isSafeInteger(vu1)
  ) {
    const row0 = lu0 * VOLUME_CHUNK_VOXELS;
    const row1 = lu1 * VOLUME_CHUNK_VOXELS;
    const s00 = getColumnSlice(ctx, cs0, cu0).ground;
    const s10 = cs1 === cs0 ? s00 : getColumnSlice(ctx, cs1, cu0).ground;
    const s01 = cu1 === cu0 ? s00 : getColumnSlice(ctx, cs0, cu1).ground;
    const s11 = cu1 === cu0 ? s10 : cs1 === cs0 ? s01 : getColumnSlice(ctx, cs1, cu1).ground;
    g00 = s00[row0 + ls0] as number;
    g10 = s10[row0 + ls1] as number;
    g01 = s01[row1 + ls0] as number;
    g11 = s11[row1 + ls1] as number;
  } else {
    g00 = columnHeight(ctx, vs0, vu0);
    g10 = columnHeight(ctx, vs1, vu0);
    g01 = columnHeight(ctx, vs0, vu1);
    g11 = columnHeight(ctx, vs1, vu1);
  }

  const b000 = quantiseSdf(g00 - vh0);
  const b100 = quantiseSdf(g10 - vh0);
  const b010 = quantiseSdf(g01 - vh0);
  const b110 = quantiseSdf(g11 - vh0);
  const b001 = quantiseSdf(g00 - vh1);
  const b101 = quantiseSdf(g10 - vh1);
  const b011 = quantiseSdf(g01 - vh1);
  const b111 = quantiseSdf(g11 - vh1);

  const q000 = r000 !== undefined ? (r000.sdf[voxelIndex(ls0, lu0, lh0)] as number) : b000;
  const q100 = r100 !== undefined ? (r100.sdf[voxelIndex(ls1, lu0, lh0)] as number) : b100;
  const q010 = r010 !== undefined ? (r010.sdf[voxelIndex(ls0, lu1, lh0)] as number) : b010;
  const q110 = r110 !== undefined ? (r110.sdf[voxelIndex(ls1, lu1, lh0)] as number) : b110;
  const q001 = r001 !== undefined ? (r001.sdf[voxelIndex(ls0, lu0, lh1)] as number) : b001;
  const q101 = r101 !== undefined ? (r101.sdf[voxelIndex(ls1, lu0, lh1)] as number) : b101;
  const q011 = r011 !== undefined ? (r011.sdf[voxelIndex(ls0, lu1, lh1)] as number) : b011;
  const q111 = r111 !== undefined ? (r111.sdf[voxelIndex(ls1, lu1, lh1)] as number) : b111;

  const m000 = q000 !== b000 ? 1 : 0;
  const m100 = q100 !== b100 ? 1 : 0;
  const m010 = q010 !== b010 ? 1 : 0;
  const m110 = q110 !== b110 ? 1 : 0;
  const m001 = q001 !== b001 ? 1 : 0;
  const m101 = q101 !== b101 ? 1 : 0;
  const m011 = q011 !== b011 ? 1 : 0;
  const m111 = q111 !== b111 ? 1 : 0;

  const m00 = m000 + (m100 - m000) * fs;
  const m10 = m010 + (m110 - m010) * fs;
  const m01 = m001 + (m101 - m001) * fs;
  const m11 = m011 + (m111 - m011) * fs;
  const m0 = m00 + (m10 - m00) * fu;
  const m1 = m01 + (m11 - m01) * fu;
  const w = m0 + (m1 - m0) * fh;
  if (w === 0) {
    return baseD;
  }

  const d000 = dequantiseSdf(q000);
  const d100 = dequantiseSdf(q100);
  const d010 = dequantiseSdf(q010);
  const d110 = dequantiseSdf(q110);
  const d001 = dequantiseSdf(q001);
  const d101 = dequantiseSdf(q101);
  const d011 = dequantiseSdf(q011);
  const d111 = dequantiseSdf(q111);
  const d00 = d000 + (d100 - d000) * fs;
  const d10 = d010 + (d110 - d010) * fs;
  const d01 = d001 + (d101 - d001) * fs;
  const d11 = d011 + (d111 - d011) * fs;
  const d0 = d00 + (d10 - d00) * fu;
  const d1 = d01 + (d11 - d01) * fu;
  const dTrilin = d0 + (d1 - d0) * fh;
  const blended = w === 1 ? dTrilin : baseD + w * (dTrilin - baseD);
  // Foundation elevation `f <= g` always, so `min(VOLUME_BAND_M, f - h) <= min(VOLUME_BAND_M, baseD)`.
  if (blended >= VOLUME_BAND_M || blended >= baseD) {
    return blended;
  }
  const f = safeKnownFoundationH ?? baseFoundationHeightAt(ctx, nTs0, nS, u, g);
  return Math.max(blended, Math.min(VOLUME_BAND_M, f - h));
}

/**
 * Evaluates the effective signed density (metres; positive solid, negative open air, outward
 * normals along `-grad`) and solid terrain material id at `(ts0, s, u, h)` into `out`, returning
 * `out` without allocating on the heap.
 *
 * When all 8 enclosing voxel corners match the untouched quantised heightfield (even inside a
 * chunk that holds an edit elsewhere), `densityM` equals the exact analytic `heightAt - h`. Near
 * edited corners it blends continuously (`w = trilinear(editedMask)`) into the trilinear stored
 * narrow-band SDF so chunk boundaries introduce zero quantisation jumps while deep cavities stay
 * exact inside `[-VOLUME_BAND_M, VOLUME_BAND_M]`.
 */
export function sampleVolumeInto(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  out: VolumeSample,
): VolumeSample {
  if (!out || typeof out !== 'object' || Array.isArray(out)) {
    throw new RangeError('sampleVolumeInto: out must be a VolumeSample object');
  }
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !store ||
    typeof store !== 'object' ||
    Array.isArray(store) ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    out.densityM = 0;
    out.material = ctx?.materialIds?.rock ?? 0;
    return out;
  }
  const tilesAround = ctx.tilesAround0;
  let nTs0 = ts0;
  let nS = s;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS * INV_TILE_BASE);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= tilesAround) {
    nTs0 = floorMod(nTs0, tilesAround);
  }

  let r000: VolumeChunkRecord | undefined;
  let r100: VolumeChunkRecord | undefined;
  let r010: VolumeChunkRecord | undefined;
  let r110: VolumeChunkRecord | undefined;
  let r001: VolumeChunkRecord | undefined;
  let r101: VolumeChunkRecord | undefined;
  let r011: VolumeChunkRecord | undefined;
  let r111: VolumeChunkRecord | undefined;

  let vs0 = 0;
  let vs1 = 0;
  let vu0 = 0;
  let vu1 = 0;
  let vh0 = 0;
  let vh1 = 0;
  let cs0 = 0;
  let cs1 = 0;
  let cu0 = 0;
  let cu1 = 0;
  let ls0 = 0;
  let ls1 = 0;
  let lu0 = 0;
  let lu1 = 0;
  let lh0 = 0;
  let lh1 = 0;
  let fs = 0;
  let fu = 0;
  let fh = 0;

  if (store.editedChunkCount > 0) {
    const totalVoxels = voxelsAround0(ctx);
    const sFloor = Math.floor(nS);
    fs = nS - sFloor;
    vs0 = nTs0 * TILE_QUADS + sFloor;
    vs1 = vs0 + 1 >= totalVoxels ? 0 : vs0 + 1;
    vu0 = Math.floor(u);
    fu = u - vu0;
    vu1 = vu0 + 1;
    vh0 = Math.floor(h);
    fh = h - vh0;
    vh1 = vh0 + 1;

    cs0 = Math.floor(vs0 * INV_CHUNK_VOXELS);
    cs1 = Math.floor(vs1 * INV_CHUNK_VOXELS);
    cu0 = Math.floor(vu0 * INV_CHUNK_VOXELS);
    cu1 = Math.floor(vu1 * INV_CHUNK_VOXELS);
    const ch0 = Math.floor(vh0 * INV_CHUNK_VOXELS);
    const ch1 = Math.floor(vh1 * INV_CHUNK_VOXELS);

    ls0 = vs0 - cs0 * VOLUME_CHUNK_VOXELS;
    ls1 = vs1 - cs1 * VOLUME_CHUNK_VOXELS;
    lu0 = vu0 - cu0 * VOLUME_CHUNK_VOXELS;
    lu1 = vu1 - cu1 * VOLUME_CHUNK_VOXELS;
    lh0 = vh0 - ch0 * VOLUME_CHUNK_VOXELS;
    lh1 = vh1 - ch1 * VOLUME_CHUNK_VOXELS;

    r000 = store.getRecord(cs0, cu0, ch0);
    r100 = cs1 === cs0 ? r000 : store.getRecord(cs1, cu0, ch0);
    r010 = cu1 === cu0 ? r000 : store.getRecord(cs0, cu1, ch0);
    r110 = cu1 === cu0 ? r100 : cs1 === cs0 ? r010 : store.getRecord(cs1, cu1, ch0);
    if (ch1 === ch0) {
      r001 = r000;
      r101 = r100;
      r011 = r010;
      r111 = r110;
    } else {
      r001 = store.getRecord(cs0, cu0, ch1);
      r101 = cs1 === cs0 ? r001 : store.getRecord(cs1, cu0, ch1);
      r011 = cu1 === cu0 ? r001 : store.getRecord(cs0, cu1, ch1);
      r111 = cu1 === cu0 ? r101 : cs1 === cs0 ? r011 : store.getRecord(cs1, cu1, ch1);
    }
  }

  const g = evalHeightNormalisedFast(ctx, nTs0, nS, u);
  const baseD = g - h;

  if (
    r000 === undefined &&
    r100 === undefined &&
    r010 === undefined &&
    r110 === undefined &&
    r001 === undefined &&
    r101 === undefined &&
    r011 === undefined &&
    r111 === undefined
  ) {
    out.densityM = baseD;
    if (ctx.foundationBandM <= 0 && h > g - SURFACE_SKIN_DEPTH_M) {
      out.material = solidSurfaceMaterial(ctx, evalMaterialFast(ctx, nTs0, nS, u));
    } else {
      out.material = subsurfaceMaterialAt(ctx, nTs0, nS, u, h, g);
    }
    return out;
  }

  let g00: number;
  let g10: number;
  let g01: number;
  let g11: number;
  if (
    ls0 >= 0 &&
    ls0 < VOLUME_CHUNK_VOXELS &&
    ls1 >= 0 &&
    ls1 < VOLUME_CHUNK_VOXELS &&
    lu0 >= 0 &&
    lu0 < VOLUME_CHUNK_VOXELS &&
    lu1 >= 0 &&
    lu1 < VOLUME_CHUNK_VOXELS &&
    Number.isSafeInteger(vu0) &&
    Number.isSafeInteger(vu1)
  ) {
    const row0 = lu0 * VOLUME_CHUNK_VOXELS;
    const row1 = lu1 * VOLUME_CHUNK_VOXELS;
    const s00 = getColumnSlice(ctx, cs0, cu0).ground;
    const s10 = cs1 === cs0 ? s00 : getColumnSlice(ctx, cs1, cu0).ground;
    const s01 = cu1 === cu0 ? s00 : getColumnSlice(ctx, cs0, cu1).ground;
    const s11 = cu1 === cu0 ? s10 : cs1 === cs0 ? s01 : getColumnSlice(ctx, cs1, cu1).ground;
    g00 = s00[row0 + ls0] as number;
    g10 = s10[row0 + ls1] as number;
    g01 = s01[row1 + ls0] as number;
    g11 = s11[row1 + ls1] as number;
  } else {
    g00 = columnHeight(ctx, vs0, vu0);
    g10 = columnHeight(ctx, vs1, vu0);
    g01 = columnHeight(ctx, vs0, vu1);
    g11 = columnHeight(ctx, vs1, vu1);
  }

  const b000 = quantiseSdf(g00 - vh0);
  const b100 = quantiseSdf(g10 - vh0);
  const b010 = quantiseSdf(g01 - vh0);
  const b110 = quantiseSdf(g11 - vh0);
  const b001 = quantiseSdf(g00 - vh1);
  const b101 = quantiseSdf(g10 - vh1);
  const b011 = quantiseSdf(g01 - vh1);
  const b111 = quantiseSdf(g11 - vh1);

  const q000 = r000 !== undefined ? (r000.sdf[voxelIndex(ls0, lu0, lh0)] as number) : b000;
  const q100 = r100 !== undefined ? (r100.sdf[voxelIndex(ls1, lu0, lh0)] as number) : b100;
  const q010 = r010 !== undefined ? (r010.sdf[voxelIndex(ls0, lu1, lh0)] as number) : b010;
  const q110 = r110 !== undefined ? (r110.sdf[voxelIndex(ls1, lu1, lh0)] as number) : b110;
  const q001 = r001 !== undefined ? (r001.sdf[voxelIndex(ls0, lu0, lh1)] as number) : b001;
  const q101 = r101 !== undefined ? (r101.sdf[voxelIndex(ls1, lu0, lh1)] as number) : b101;
  const q011 = r011 !== undefined ? (r011.sdf[voxelIndex(ls0, lu1, lh1)] as number) : b011;
  const q111 = r111 !== undefined ? (r111.sdf[voxelIndex(ls1, lu1, lh1)] as number) : b111;

  const m000 = q000 !== b000 ? 1 : 0;
  const m100 = q100 !== b100 ? 1 : 0;
  const m010 = q010 !== b010 ? 1 : 0;
  const m110 = q110 !== b110 ? 1 : 0;
  const m001 = q001 !== b001 ? 1 : 0;
  const m101 = q101 !== b101 ? 1 : 0;
  const m011 = q011 !== b011 ? 1 : 0;
  const m111 = q111 !== b111 ? 1 : 0;

  const m00 = m000 + (m100 - m000) * fs;
  const m10 = m010 + (m110 - m010) * fs;
  const m01 = m001 + (m101 - m001) * fs;
  const m11 = m011 + (m111 - m011) * fs;
  const m0 = m00 + (m10 - m00) * fu;
  const m1 = m01 + (m11 - m01) * fu;
  const w = m0 + (m1 - m0) * fh;

  let f = Number.NaN;
  if (w === 0) {
    out.densityM = baseD;
  } else {
    const d000 = dequantiseSdf(q000);
    const d100 = dequantiseSdf(q100);
    const d010 = dequantiseSdf(q010);
    const d110 = dequantiseSdf(q110);
    const d001 = dequantiseSdf(q001);
    const d101 = dequantiseSdf(q101);
    const d011 = dequantiseSdf(q011);
    const d111 = dequantiseSdf(q111);
    const d00 = d000 + (d100 - d000) * fs;
    const d10 = d010 + (d110 - d010) * fs;
    const d01 = d001 + (d101 - d001) * fs;
    const d11 = d011 + (d111 - d011) * fs;
    const d0 = d00 + (d10 - d00) * fu;
    const d1 = d01 + (d11 - d01) * fu;
    const dTrilin = d0 + (d1 - d0) * fh;
    const blended = w === 1 ? dTrilin : baseD + w * (dTrilin - baseD);
    if (blended >= VOLUME_BAND_M || blended >= baseD) {
      out.densityM = blended;
    } else {
      f = baseFoundationHeightAt(ctx, nTs0, nS, u, g);
      out.densityM = Math.max(blended, Math.min(VOLUME_BAND_M, f - h));
    }
  }

  const foundationId = ctx.materialIds.foundation;
  const aboveFoundation =
    h > g + FOUNDATION_SHELL_MARGIN_M ||
    (h >= g - SURFACE_SKIN_DEPTH_M && (ctx.foundationBandM <= 0 || g > ctx.foundationBandM));
  if (!aboveFoundation) {
    if (Number.isNaN(f)) f = baseFoundationHeightAt(ctx, nTs0, nS, u, g);
    if (h <= f + FOUNDATION_SHELL_MARGIN_M) {
      out.material = foundationId;
      return out;
    }
  }

  const pickS = fs >= 0.5;
  const pickU = fu >= 0.5;
  const pickH = fh >= 0.5;
  const nearRec = pickH
    ? pickU
      ? pickS
        ? r111
        : r011
      : pickS
        ? r101
        : r001
    : pickU
      ? pickS
        ? r110
        : r010
      : pickS
        ? r100
        : r000;
  if (nearRec !== undefined && nearRec.material !== null) {
    const ov = nearRec.material[
      voxelIndex(pickS ? ls1 : ls0, pickU ? lu1 : lu0, pickH ? lh1 : lh0)
    ] as MaterialId;
    if (ov !== VOLUME_MATERIAL_INHERIT && ov !== foundationId) {
      out.material = ov;
      return out;
    }
  }

  out.material = subsurfaceMaterialAt(ctx, nTs0, nS, u, h, g, Number.isNaN(f) ? undefined : f);
  return out;
}

/**
 * Extracts a dense padded `size × size × size` (`size = spanVoxels + 2 * VOLUME_PAD`) quantised
 * positive-solid SDF and resolved solid material block anchored at `key`, indexed by
 * `(lh * size + lu) * size + ls`. To keep a 32 m physical footprint across LODs, sample
 * `{ spanVoxels: 32, lod: 0 }` (1 m stride) for near and `{ spanVoxels: 16, lod: 1 }` (2 m stride)
 * for far. Reuses `out` when its dimensions match so meshing queues avoid per-chunk allocations.
 */
export function fillPaddedChunk(
  ctx: RingContext,
  store: VolumeStore,
  key: VolumeChunkKey,
  out?: PaddedChunkField,
  opts?: PaddedChunkOptions,
): PaddedChunkField {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    throw new RangeError('fillPaddedChunk: ctx must have valid RingContext bounds');
  }
  if (!store || typeof store !== 'object' || Array.isArray(store)) {
    throw new RangeError('fillPaddedChunk: store must be a VolumeStore object');
  }
  if (!key || typeof key !== 'object' || Array.isArray(key)) {
    throw new RangeError('fillPaddedChunk: chunk key must be an object');
  }
  const spanVoxels = opts?.spanVoxels ?? VOLUME_CHUNK_VOXELS;
  const lod = opts?.lod ?? 0;
  if (!Number.isSafeInteger(spanVoxels) || spanVoxels <= 0 || spanVoxels > 64) {
    throw new RangeError(`fillPaddedChunk: invalid spanVoxels ${spanVoxels}`);
  }
  if (lod !== 0 && lod !== 1) {
    throw new RangeError(`fillPaddedChunk: invalid lod ${String(lod)}`);
  }
  if (!Number.isFinite(key.cs) || !Number.isFinite(key.cu) || !Number.isFinite(key.ch)) {
    throw new RangeError(
      `fillPaddedChunk: non-finite chunk coordinate (${key.cs}, ${key.cu}, ${key.ch})`,
    );
  }

  const stride = lod === 0 ? 1 : 2;
  const size = spanVoxels + 2 * VOLUME_PAD;
  const cellCount = size * size * size;
  const totalChunks = chunksAround0(ctx);
  const totalVoxels = voxelsAround0(ctx);
  const rawBaseCs = floorMod(Math.trunc(key.cs), totalChunks);
  const rawBaseCu = Math.trunc(key.cu);
  const rawBaseCh = Math.trunc(key.ch);
  const canonical: VolumeChunkKey = {
    cs: rawBaseCs === 0 ? 0 : rawBaseCs,
    cu: rawBaseCu === 0 ? 0 : rawBaseCu,
    ch: rawBaseCh === 0 ? 0 : rawBaseCh,
  };
  const baseCs = canonical.cs;
  const baseCu = canonical.cu;
  const baseCh = canonical.ch;

  const field: PaddedChunkField =
    out !== undefined &&
    out.size === size &&
    out.sdf.length === cellCount &&
    out.material.length === cellCount
      ? out
      : {
          key: canonical,
          size,
          sdf: new Int8Array(cellCount),
          material: new Uint8Array(cellCount),
          hasEdits: false,
        };
  field.key = canonical;

  const cacheable = size <= MAX_CACHED_PADDED_SIZE;
  ensurePaddedScratch(size, !cacheable);
  const originVs = baseCs * VOLUME_CHUNK_VOXELS - VOLUME_PAD * stride;
  const originVu = baseCu * VOLUME_CHUNK_VOXELS - VOLUME_PAD * stride;
  const originVh = baseCh * VOLUME_CHUNK_VOXELS - VOLUME_PAD * stride;

  let sRunCount = 0;
  for (let ls = 0; ls < size; ls++) {
    const vs = floorMod(originVs + ls * stride, totalVoxels);
    const cs = Math.floor(vs * INV_CHUNK_VOXELS);
    scratchVs[ls] = vs;
    scratchCs[ls] = cs;
    scratchLs[ls] = vs - cs * VOLUME_CHUNK_VOXELS;
    if (sRunCount === 0 || scratchUniqueCs[sRunCount - 1] !== cs) {
      scratchUniqueCs[sRunCount++] = cs;
    }
    scratchLsToSRun[ls] = sRunCount - 1;
  }

  let uRunCount = 0;
  for (let lu = 0; lu < size; lu++) {
    const vu = originVu + lu * stride;
    const cu = Math.floor(vu * INV_CHUNK_VOXELS);
    scratchVu[lu] = vu;
    scratchCu[lu] = cu;
    scratchLu[lu] = vu - cu * VOLUME_CHUNK_VOXELS;
    if (uRunCount === 0 || scratchUniqueCu[uRunCount - 1] !== cu) {
      scratchUniqueCu[uRunCount++] = cu;
    }
    scratchLuToURun[lu] = uRunCount - 1;
  }

  const cols = size * size;
  let colGround: Float64Array;
  let colWaterSurface: Float64Array;
  let colFound: Float64Array;
  let colMat: Uint8Array;
  let colFoundReady: Uint8Array;
  let colMatReady: Uint8Array;
  let cacheHit = false;

  if (cacheable) {
    let map = paddedColumnCaches.get(ctx);
    if (map === undefined) {
      map = new Map();
      paddedColumnCaches.set(ctx, map);
    }
    const colCacheKey = `${baseCs}:${baseCu}:${spanVoxels}:${stride}`;
    const existing = map.get(colCacheKey);
    if (existing !== undefined) {
      map.delete(colCacheKey);
      map.set(colCacheKey, existing);
      colGround = existing.ground;
      colWaterSurface = existing.waterSurface;
      colFound = existing.found;
      colMat = existing.mat;
      colFoundReady = existing.foundReady;
      colMatReady = existing.matReady;
      cacheHit = true;
    } else {
      const entry: PaddedColumnEntry = {
        ground: new Float64Array(cols),
        waterSurface: new Float64Array(cols),
        found: new Float64Array(cols),
        mat: new Uint8Array(cols),
        foundReady: new Uint8Array(cols),
        matReady: new Uint8Array(cols),
      };
      map.set(colCacheKey, entry);
      if (map.size > MAX_PADDED_COLUMN_CACHE) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      colGround = entry.ground;
      colWaterSurface = entry.waterSurface;
      colFound = entry.found;
      colMat = entry.mat;
      colFoundReady = entry.foundReady;
      colMatReady = entry.matReady;
    }
  } else {
    scratchColFoundReady.fill(0, 0, cols);
    scratchColMatReady.fill(0, 0, cols);
    colGround = scratchColGround;
    colWaterSurface = scratchColWaterSurface;
    colFound = scratchColFound;
    colMat = scratchColMat;
    colFoundReady = scratchColFoundReady;
    colMatReady = scratchColMatReady;
  }

  let apronGathered = false;
  const ensureApronGathered = (): void => {
    if (apronGathered) return;
    apronGathered = true;
    const halfSpanM = (size - 1) * stride * 0.5;
    gatherRegion(
      ctx,
      floorMod(originVs + halfSpanM, totalVoxels),
      halfSpanM + 1,
      originVu - 1,
      originVu + (size - 1) * stride + 1,
      apronCarveSet,
    );
  };

  if (!cacheHit) {
    const innerEnd = size - VOLUME_PAD;
    for (let lu = 0; lu < size; lu++) {
      const vu = scratchVu[lu] as number;
      const cu = scratchCu[lu] as number;
      const sliceRow = (scratchLu[lu] as number) * VOLUME_CHUNK_VOXELS;
      const innerU = lu >= VOLUME_PAD && lu < innerEnd;
      const rowOff = lu * size;
      let cachedCs = -1;
      let cachedInner = false;
      let slice: VolumeColumnSlice | undefined;
      for (let ls = 0; ls < size; ls++) {
        const cs = scratchCs[ls] as number;
        const isInner = innerU && ls >= VOLUME_PAD && ls < innerEnd;
        if (cs !== cachedCs || (isInner && !cachedInner && slice === undefined)) {
          cachedCs = cs;
          cachedInner = isInner;
          slice = isInner ? getColumnSlice(ctx, cs, cu) : peekColumnSlice(ctx, cs, cu);
        }
        const ci = rowOff + ls;
        scratchColSlice[ci] = slice;
        if (slice !== undefined) {
          const si = sliceRow + (scratchLs[ls] as number);
          colGround[ci] = slice.ground[si] as number;
          colWaterSurface[ci] = slice.waterSurface[si] as number;
        } else {
          ensureApronGathered();
          voxelOriginS(scratchVs[ls] as number, tsScratch);
          const ts0c = tsScratch[0];
          const sc = tsScratch[1];
          const base = evalBaseHeightFast(ctx, ts0c, sc, vu, TERRAIN_OCTAVES);
          colGround[ci] = carveInSet(
            apronCarveSet,
            ts0c * TILE_BASE_M + sc,
            vu,
            base,
            true,
            apronWaterInfo,
          );
          colWaterSurface[ci] = apronWaterInfo.surfaceM;
        }
      }
    }
  }

  const sdf = field.sdf;
  const material = field.material;
  const foundationId = ctx.materialIds.foundation;
  const rockId = ctx.materialIds.rock;
  const sandId = ctx.materialIds.sand;
  const waterLevelM = ctx.waterLevelM;
  const invHalfW = ctx.invHalfWidthM;
  const unitStride = stride === 1;
  const lastIdx = size - 1;
  const hasFoundationBand = ctx.foundationBandM > 0;
  const storeHasEdits = store.editedChunkCount > 0;
  const volRt = getVolumeKernelRuntime();
  if (volRt !== null && size <= MAX_PADDED_SIZE) {
    const chMin = Math.floor(originVh * INV_CHUNK_VOXELS);
    const chMax = Math.floor((originVh + lastIdx * stride) * INV_CHUNK_VOXELS);
    const chSpan = chMax - chMin + 1;
    const slabSlotCount = chSpan * uRunCount * sRunCount;
    if (slabSlotCount <= MAX_SLAB_SLOTS) {
      let fitsActive = true;
      if (storeHasEdits) {
        let sdfSlots = 0;
        let matSlots = 0;
        for (let ci = 0; ci < chSpan; ci++) {
          const ch = chMin + ci;
          const chOff = ci * uRunCount * sRunCount;
          for (let ur = 0; ur < uRunCount; ur++) {
            const cu = scratchUniqueCu[ur] as number;
            const uOff = chOff + ur * sRunCount;
            for (let sr = 0; sr < sRunCount; sr++) {
              const slotIdx = uOff + sr;
              const rec = store.getRecord(scratchUniqueCs[sr] as number, cu, ch);
              if (rec === undefined) {
                volRt.slabSdfSlot[slotIdx] = -1;
                volRt.slabMatSlot[slotIdx] = -1;
              } else {
                if (sdfSlots >= MAX_ACTIVE_SLAB_CHUNKS) {
                  fitsActive = false;
                  break;
                }
                const sSlot = sdfSlots++;
                volRt.slabSdfSlot[slotIdx] = sSlot;
                volRt.slabSdf.set(rec.sdf, sSlot * SLAB_CHUNK_CELLS);
                if (rec.material !== null) {
                  const mSlot = matSlots++;
                  volRt.slabMatSlot[slotIdx] = mSlot;
                  volRt.slabMat.set(rec.material, mSlot * SLAB_CHUNK_CELLS);
                } else {
                  volRt.slabMatSlot[slotIdx] = -1;
                }
              }
            }
            if (!fitsActive) break;
          }
          if (!fitsActive) break;
        }
      }

      if (fitsActive) {
        const minVh = originVh;
        const maxVh = originVh + lastIdx * stride;
        for (let lu = 0; lu < size; lu++) {
          const vu = scratchVu[lu] as number;
          const cu = scratchCu[lu] as number;
          const sliceRow = (scratchLu[lu] as number) * VOLUME_CHUNK_VOXELS;
          const rowOff = lu * size;
          for (let ls = 0; ls < size; ls++) {
            const ci = rowOff + ls;
            const g = colGround[ci] as number;
            if (hasFoundationBand || minVh <= g - SURFACE_SKIN_DEPTH_M) {
              if (colFoundReady[ci] === 0) {
                const slice = cacheHit
                  ? peekColumnSlice(ctx, scratchCs[ls] as number, cu)
                  : scratchColSlice[ci];
                if (slice !== undefined) {
                  colFound[ci] = ensureColumnFoundation(ctx, slice)[
                    sliceRow + (scratchLs[ls] as number)
                  ] as number;
                } else {
                  voxelOriginS(scratchVs[ls] as number, tsScratch);
                  colFound[ci] = baseFoundationHeightAt(ctx, tsScratch[0], tsScratch[1], vu, g);
                }
                colFoundReady[ci] = 1;
              }
            }
            if (maxVh >= g - SURFACE_SKIN_DEPTH_M && colMatReady[ci] === 0) {
              const slice = cacheHit
                ? peekColumnSlice(ctx, scratchCs[ls] as number, cu)
                : scratchColSlice[ci];
              if (slice !== undefined) {
                colMat[ci] = ensureColumnSurfaceMat(ctx, slice)[
                  sliceRow + (scratchLs[ls] as number)
                ] as number;
              } else {
                const surface = colWaterSurface[ci] as number;
                if (g <= waterLevelM || g < surface) {
                  colMat[ci] = sandId;
                } else {
                  ensureApronGathered();
                  const vs = scratchVs[ls] as number;
                  const hSm =
                    unitStride && ls > 0
                      ? (colGround[ci - 1] as number)
                      : evalApronHeight(ctx, vs === 0 ? totalVoxels - 1 : vs - 1, vu);
                  const hSp =
                    unitStride && ls < lastIdx
                      ? (colGround[ci + 1] as number)
                      : evalApronHeight(ctx, vs + 1 >= totalVoxels ? 0 : vs + 1, vu);
                  const hUm =
                    unitStride && lu > 0
                      ? (colGround[ci - size] as number)
                      : evalApronHeight(ctx, vs, vu - 1);
                  const hUp =
                    unitStride && lu < lastIdx
                      ? (colGround[ci + size] as number)
                      : evalApronHeight(ctx, vs, vu + 1);
                  const dhds = (hSp - hSm) * 0.5;
                  const dhdu = (hUp - hUm) * 0.5;
                  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
                  colMat[ci] = solidSurfaceMaterial(
                    ctx,
                    classifyMaterial(ctx, g, slope, Math.abs(vu * invHalfW), surface),
                  );
                }
              }
              colMatReady[ci] = 1;
            }
          }
        }

        volRt.colGround.set(colGround.subarray(0, cols));
        volRt.colFound.set(colFound.subarray(0, cols));
        volRt.colSurfMat.set(colMat.subarray(0, cols));
        volRt.lsToSRun.set(scratchLsToSRun.subarray(0, size));
        volRt.luToURun.set(scratchLuToURun.subarray(0, size));
        volRt.localS.set(scratchLs.subarray(0, size));
        volRt.localU.set(scratchLu.subarray(0, size));

        try {
          const edited = volRt.exports.fillPaddedVoxels(
            size,
            originVh,
            stride,
            sRunCount,
            uRunCount,
            chMin,
            storeHasEdits ? 1 : 0,
            hasFoundationBand ? 1 : 0,
            foundationId,
            rockId,
          );
          sdf.set(volRt.outSdf.subarray(0, cellCount));
          material.set(volRt.outMat.subarray(0, cellCount));
          field.hasEdits = edited !== 0;
          return field;
        } catch {
          // Fall through cleanly to deterministic TS path if WASM kernel traps.
        }
      }
    }
  }

  const slabCells = uRunCount * sRunCount;
  if (storeHasEdits && scratchSlabRecs.length < slabCells) {
    scratchSlabRecs = new Array<VolumeChunkRecord | undefined>(slabCells);
  }
  let hasEdits = false;
  let prevCh = Number.NaN;
  let slabHasEdit = false;

  for (let lh = 0; lh < size; lh++) {
    const vh = originVh + lh * stride;
    const ch = Math.floor(vh * INV_CHUNK_VOXELS);
    const localH = vh - ch * VOLUME_CHUNK_VOXELS;
    if (storeHasEdits && ch !== prevCh) {
      prevCh = ch;
      slabHasEdit = false;
      for (let ur = 0; ur < uRunCount; ur++) {
        const cu = scratchUniqueCu[ur] as number;
        const baseOff = ur * sRunCount;
        for (let sr = 0; sr < sRunCount; sr++) {
          const rec = store.getRecord(scratchUniqueCs[sr] as number, cu, ch);
          scratchSlabRecs[baseOff + sr] = rec;
          if (rec !== undefined) {
            slabHasEdit = true;
            hasEdits = true;
          }
        }
      }
    }

    for (let lu = 0; lu < size; lu++) {
      const vu = scratchVu[lu] as number;
      const cu = scratchCu[lu] as number;
      const localU = scratchLu[lu] as number;
      const sliceRow = localU * VOLUME_CHUNK_VOXELS;
      const colRow = lu * size;
      const outRow = paddedIndex(0, lu, lh, size);
      const slabRowOff = (scratchLuToURun[lu] as number) * sRunCount;

      for (let ls = 0; ls < size; ls++) {
        const ci = colRow + ls;
        const localS = scratchLs[ls] as number;
        const g = colGround[ci] as number;
        const rec = slabHasEdit
          ? scratchSlabRecs[slabRowOff + (scratchLsToSRun[ls] as number)]
          : undefined;

        const outIdx = outRow + ls;
        let f = Number.NEGATIVE_INFINITY;
        if (hasFoundationBand || vh <= g - SURFACE_SKIN_DEPTH_M) {
          if (colFoundReady[ci] === 0) {
            const slice = cacheHit
              ? peekColumnSlice(ctx, scratchCs[ls] as number, cu)
              : scratchColSlice[ci];
            if (slice !== undefined) {
              colFound[ci] = ensureColumnFoundation(ctx, slice)[sliceRow + localS] as number;
            } else {
              voxelOriginS(scratchVs[ls] as number, tsScratch);
              colFound[ci] = baseFoundationHeightAt(ctx, tsScratch[0], tsScratch[1], vu, g);
            }
            colFoundReady[ci] = 1;
          }
          f = colFound[ci] as number;
        }

        if (rec !== undefined) {
          const vIdx = voxelIndex(localS, localU, localH);
          sdf[outIdx] = rec.sdf[vIdx] as number;
          if (vh <= f + FOUNDATION_SHELL_MARGIN_M) {
            material[outIdx] = foundationId;
            continue;
          }
          if (rec.material !== null) {
            const ov = rec.material[vIdx] as number;
            if (ov !== VOLUME_MATERIAL_INHERIT && ov !== foundationId) {
              material[outIdx] = ov;
              continue;
            }
          }
        } else {
          const d = g - vh;
          sdf[outIdx] =
            d >= VOLUME_BAND_M
              ? VOLUME_SDF_MAX
              : d <= -VOLUME_BAND_M
                ? -VOLUME_SDF_MAX
                : quantiseSdf(d);
          if (vh <= f + FOUNDATION_SHELL_MARGIN_M) {
            material[outIdx] = foundationId;
            continue;
          }
        }

        if (vh >= g - SURFACE_SKIN_DEPTH_M) {
          if (colMatReady[ci] === 0) {
            const slice = cacheHit
              ? peekColumnSlice(ctx, scratchCs[ls] as number, cu)
              : scratchColSlice[ci];
            if (slice !== undefined) {
              colMat[ci] = ensureColumnSurfaceMat(ctx, slice)[sliceRow + localS] as number;
            } else {
              const surface = colWaterSurface[ci] as number;
              if (g <= waterLevelM || g < surface) {
                colMat[ci] = sandId;
              } else {
                ensureApronGathered();
                const vs = scratchVs[ls] as number;
                const hSm =
                  unitStride && ls > 0
                    ? (colGround[ci - 1] as number)
                    : evalApronHeight(ctx, vs === 0 ? totalVoxels - 1 : vs - 1, vu);
                const hSp =
                  unitStride && ls < lastIdx
                    ? (colGround[ci + 1] as number)
                    : evalApronHeight(ctx, vs + 1 >= totalVoxels ? 0 : vs + 1, vu);
                const hUm =
                  unitStride && lu > 0
                    ? (colGround[ci - size] as number)
                    : evalApronHeight(ctx, vs, vu - 1);
                const hUp =
                  unitStride && lu < lastIdx
                    ? (colGround[ci + size] as number)
                    : evalApronHeight(ctx, vs, vu + 1);
                const dhds = (hSp - hSm) * 0.5;
                const dhdu = (hUp - hUm) * 0.5;
                const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
                colMat[ci] = solidSurfaceMaterial(
                  ctx,
                  classifyMaterial(ctx, g, slope, Math.abs(vu * invHalfW), surface),
                );
              }
            }
            colMatReady[ci] = 1;
          }
          material[outIdx] = colMat[ci] as number;
        } else {
          material[outIdx] = rockId;
        }
      }
    }
  }

  field.hasEdits = hasEdits;
  return field;
}
