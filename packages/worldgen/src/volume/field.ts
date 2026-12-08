// Continuous density/material sampling and padded block extraction for M2 sparse editable terrain
// volumes (docs/tasks/m2-digging-volume.md, docs/design/10-digging-and-building.md).
// Positive SDF denotes solid terrain (outward normals along -grad); untouched cells and unedited
// neighbourhoods stay bit-exact with `heightAt(ctx, ts0, s, u) - h` and transition C0-continuously
// into edited voxels without quantisation cliff jumps across chunk borders.
import { floorMod, type MaterialId, TILE_BASE_M, TILE_QUADS } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  heightAt,
  materialAt,
} from '../terrain/layers.ts';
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
  type VolumeChunkKey,
  type VolumeChunkRecord,
  type VolumeSample,
  type VolumeStore,
  voxelIndex,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_CHUNK_VOXELS = 1 / VOLUME_CHUNK_VOXELS; // 2^-4, exact

const tsScratch: [number, number] = [0, 0];
const apronCarveSet = createCarveSet();
const apronWaterInfo = emptyWaterInfo();

let scratchSide = 0;
let scratchVs = new Float64Array(0);
let scratchCs = new Float64Array(0);
let scratchLs = new Int32Array(0);
let scratchColGround = new Float64Array(0);
let scratchColWaterSurface = new Float64Array(0);
let scratchColFound = new Float64Array(0);
let scratchColMat = new Uint8Array(0);
let scratchColFoundReady = new Uint8Array(0);
let scratchColMatReady = new Uint8Array(0);
let scratchColSlice: (VolumeColumnSlice | undefined)[] = [];

function ensurePaddedScratch(size: number): void {
  if (size <= scratchSide) return;
  scratchSide = size;
  scratchVs = new Float64Array(size);
  scratchCs = new Float64Array(size);
  scratchLs = new Int32Array(size);
  const cols = size * size;
  scratchColGround = new Float64Array(cols);
  scratchColWaterSurface = new Float64Array(cols);
  scratchColFound = new Float64Array(cols);
  scratchColMat = new Uint8Array(cols);
  scratchColFoundReady = new Uint8Array(cols);
  scratchColMatReady = new Uint8Array(cols);
  scratchColSlice = new Array<VolumeColumnSlice | undefined>(cols);
}

function evalApronHeight(ctx: RingContext, vsWrapped: number, vu: number): number {
  voxelOriginS(vsWrapped, tsScratch);
  const ts0c = tsScratch[0];
  const sc = tsScratch[1];
  const base = evalBaseHeightNormalised(ctx, ts0c, sc, vu, TERRAIN_OCTAVES);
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
  return heightAt(ctx, ts0, s, u) - h;
}

function columnHeight(ctx: RingContext, vs: number, vu: number): number {
  voxelOriginS(vs, tsScratch);
  return heightAt(ctx, tsScratch[0], tsScratch[1], vu);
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

    const cs0 = Math.floor(vs0 * INV_CHUNK_VOXELS);
    const cs1 = Math.floor(vs1 * INV_CHUNK_VOXELS);
    const cu0 = Math.floor(vu0 * INV_CHUNK_VOXELS);
    const cu1 = Math.floor(vu1 * INV_CHUNK_VOXELS);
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

  const g = heightAt(ctx, nTs0, nS, u);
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
      out.material = solidSurfaceMaterial(ctx, materialAt(ctx, nTs0, nS, u));
    } else {
      out.material = subsurfaceMaterialAt(ctx, nTs0, nS, u, h, g);
    }
    return out;
  }

  const g00 = columnHeight(ctx, vs0, vu0);
  const g10 = columnHeight(ctx, vs1, vu0);
  const g01 = columnHeight(ctx, vs0, vu1);
  const g11 = columnHeight(ctx, vs1, vu1);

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

  const f = baseFoundationHeightAt(ctx, nTs0, nS, u, g);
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
    out.densityM = Math.max(blended, clamp(f - h, -VOLUME_BAND_M, VOLUME_BAND_M));
  }

  const foundationId = ctx.materialIds.foundation;
  if (h <= f + FOUNDATION_SHELL_MARGIN_M) {
    out.material = foundationId;
    return out;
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

  out.material = subsurfaceMaterialAt(ctx, nTs0, nS, u, h, g, f);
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
  const spanVoxels = opts?.spanVoxels ?? VOLUME_CHUNK_VOXELS;
  const lod = opts?.lod ?? 0;
  if (!Number.isSafeInteger(spanVoxels) || spanVoxels <= 0) {
    throw new RangeError(`fillPaddedChunk: invalid spanVoxels ${spanVoxels}`);
  }
  if (lod !== 0 && lod !== 1) {
    throw new RangeError(`fillPaddedChunk: invalid lod ${String(lod)}`);
  }

  const stride = lod === 0 ? 1 : 2;
  const size = spanVoxels + 2 * VOLUME_PAD;
  const cellCount = size * size * size;
  const totalChunks = chunksAround0(ctx);
  const totalVoxels = voxelsAround0(ctx);
  const baseCs = floorMod(Math.trunc(key.cs), totalChunks);
  const baseCu = Math.trunc(key.cu);
  const baseCh = Math.trunc(key.ch);
  const canonical: VolumeChunkKey = { cs: baseCs, cu: baseCu, ch: baseCh };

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

  ensurePaddedScratch(size);
  const originVs = baseCs * VOLUME_CHUNK_VOXELS - VOLUME_PAD * stride;
  const originVu = baseCu * VOLUME_CHUNK_VOXELS - VOLUME_PAD * stride;
  const originVh = baseCh * VOLUME_CHUNK_VOXELS - VOLUME_PAD * stride;

  for (let ls = 0; ls < size; ls++) {
    const vs = floorMod(originVs + ls * stride, totalVoxels);
    const cs = Math.floor(vs * INV_CHUNK_VOXELS);
    scratchVs[ls] = vs;
    scratchCs[ls] = cs;
    scratchLs[ls] = vs - cs * VOLUME_CHUNK_VOXELS;
  }

  const cols = size * size;
  scratchColFoundReady.fill(0, 0, cols);
  scratchColMatReady.fill(0, 0, cols);
  const innerEnd = size - VOLUME_PAD;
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

  for (let lu = 0; lu < size; lu++) {
    const vu = originVu + lu * stride;
    const cu = Math.floor(vu * INV_CHUNK_VOXELS);
    const localU = vu - cu * VOLUME_CHUNK_VOXELS;
    const sliceRow = localU * VOLUME_CHUNK_VOXELS;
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
        scratchColGround[ci] = slice.ground[sliceRow + (scratchLs[ls] as number)] as number;
      } else {
        ensureApronGathered();
        voxelOriginS(scratchVs[ls] as number, tsScratch);
        const ts0c = tsScratch[0];
        const sc = tsScratch[1];
        const base = evalBaseHeightNormalised(ctx, ts0c, sc, vu, TERRAIN_OCTAVES);
        scratchColGround[ci] = carveInSet(
          apronCarveSet,
          ts0c * TILE_BASE_M + sc,
          vu,
          base,
          true,
          apronWaterInfo,
        );
        scratchColWaterSurface[ci] = apronWaterInfo.surfaceM;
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
  let hasEdits = false;

  for (let lh = 0; lh < size; lh++) {
    const vh = originVh + lh * stride;
    const ch = Math.floor(vh * INV_CHUNK_VOXELS);
    const localH = vh - ch * VOLUME_CHUNK_VOXELS;
    for (let lu = 0; lu < size; lu++) {
      const vu = originVu + lu * stride;
      const cu = Math.floor(vu * INV_CHUNK_VOXELS);
      const localU = vu - cu * VOLUME_CHUNK_VOXELS;
      const sliceRow = localU * VOLUME_CHUNK_VOXELS;
      const colRow = lu * size;
      const outRow = paddedIndex(0, lu, lh, size);
      let cachedCs = -1;
      let rec: VolumeChunkRecord | undefined;

      for (let ls = 0; ls < size; ls++) {
        const ci = colRow + ls;
        const localS = scratchLs[ls] as number;
        const g = scratchColGround[ci] as number;
        if (storeHasEdits) {
          const cs = scratchCs[ls] as number;
          if (cs !== cachedCs) {
            cachedCs = cs;
            rec = store.getRecord(cs, cu, ch);
            if (rec !== undefined) hasEdits = true;
          }
        }

        const outIdx = outRow + ls;
        let f = Number.NEGATIVE_INFINITY;
        if (hasFoundationBand || vh <= g - SURFACE_SKIN_DEPTH_M) {
          if (scratchColFoundReady[ci] === 0) {
            const slice = scratchColSlice[ci];
            if (slice !== undefined) {
              scratchColFound[ci] = ensureColumnFoundation(ctx, slice)[sliceRow + localS] as number;
            } else {
              voxelOriginS(scratchVs[ls] as number, tsScratch);
              scratchColFound[ci] = baseFoundationHeightAt(ctx, tsScratch[0], tsScratch[1], vu, g);
            }
            scratchColFoundReady[ci] = 1;
          }
          f = scratchColFound[ci] as number;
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
          sdf[outIdx] = quantiseSdf(g - vh);
          if (vh <= f + FOUNDATION_SHELL_MARGIN_M) {
            material[outIdx] = foundationId;
            continue;
          }
        }

        if (vh >= g - SURFACE_SKIN_DEPTH_M) {
          if (scratchColMatReady[ci] === 0) {
            const slice = scratchColSlice[ci];
            if (slice !== undefined) {
              scratchColMat[ci] = ensureColumnSurfaceMat(ctx, slice)[sliceRow + localS] as number;
            } else {
              const surface = scratchColWaterSurface[ci] as number;
              if (g <= waterLevelM || g < surface) {
                scratchColMat[ci] = sandId;
              } else {
                ensureApronGathered();
                const vs = scratchVs[ls] as number;
                const hSm =
                  unitStride && ls > 0
                    ? (scratchColGround[ci - 1] as number)
                    : evalApronHeight(ctx, vs === 0 ? totalVoxels - 1 : vs - 1, vu);
                const hSp =
                  unitStride && ls < lastIdx
                    ? (scratchColGround[ci + 1] as number)
                    : evalApronHeight(ctx, vs + 1 >= totalVoxels ? 0 : vs + 1, vu);
                const hUm =
                  unitStride && lu > 0
                    ? (scratchColGround[ci - size] as number)
                    : evalApronHeight(ctx, vs, vu - 1);
                const hUp =
                  unitStride && lu < lastIdx
                    ? (scratchColGround[ci + size] as number)
                    : evalApronHeight(ctx, vs, vu + 1);
                const dhds = (hSp - hSm) * 0.5;
                const dhdu = (hUp - hUm) * 0.5;
                const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
                scratchColMat[ci] = solidSurfaceMaterial(
                  ctx,
                  classifyMaterial(ctx, g, slope, Math.abs(vu * invHalfW), surface),
                );
              }
            }
            scratchColMatReady[ci] = 1;
          }
          material[outIdx] = scratchColMat[ci] as number;
        } else {
          material[outIdx] = rockId;
        }
      }
    }
  }

  field.hasEdits = hasEdits;
  return field;
}
