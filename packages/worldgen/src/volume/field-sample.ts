// Continuous base/edited density and material point evaluators (`baseDensityAt`, `sampleDensityAt`, `sampleVolumeInto`).
import { floorMod, type MaterialId, TILE_BASE_M, TILE_QUADS } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { getColumnSlice } from './column-cache.ts';
import { INV_CHUNK_VOXELS, INV_TILE_BASE, tsScratch } from './field-scratch.ts';
import {
  baseFoundationHeightAt,
  FOUNDATION_SHELL_MARGIN_M,
  SURFACE_SKIN_DEPTH_M,
  solidSurfaceMaterial,
  subsurfaceMaterialAt,
} from './foundation.ts';
import { resolveVolumeOptionBBandPairs } from './profiles.ts';
import {
  dequantiseSdf,
  quantiseSdf,
  VOLUME_BAND_M,
  VOLUME_CHUNK_VOXELS,
  VOLUME_MATERIAL_INHERIT,
  type VolumeChunkRecord,
  type VolumeSample,
  type VolumeStore,
  voxelIndex,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';
import { evalHeightFast, evalHeightNormalisedFast, evalMaterialFast } from './wasm/index.ts';

function normaliseTileS(ctx: RingContext, ts0: number, s: number): void {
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
  tsScratch[0] = nTs0;
  tsScratch[1] = nS;
}

/** Exact base heightfield signed distance in metres (positive solid, negative air). */
export function baseDensityAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
): number {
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
  normaliseTileS(ctx, ts0, s);
  const nTs0 = tsScratch[0];
  const nS = tsScratch[1];

  if (store.editedChunkCount === 0) {
    return (knownGroundH ?? evalHeightNormalisedFast(ctx, nTs0, nS, u)) - h;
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
  const sameCols = cs1 === cs0 && cu1 === cu0;
  const sameCh = ch1 === ch0;
  const r100 = cs1 === cs0 ? r000 : store.getRecord(cs1, cu0, ch0);
  const r010 = cu1 === cu0 ? r000 : store.getRecord(cs0, cu1, ch0);
  const r110 = cu1 === cu0 ? r100 : cs1 === cs0 ? r010 : store.getRecord(cs1, cu1, ch0);
  const r001 = sameCh ? r000 : store.getRecord(cs0, cu0, ch1);
  const r101 = sameCh ? r100 : cs1 === cs0 ? r001 : store.getRecord(cs1, cu0, ch1);
  const r011 = sameCh ? r010 : cu1 === cu0 ? r001 : store.getRecord(cs0, cu1, ch1);
  const r111 = sameCh
    ? r110
    : cu1 === cu0
      ? r101
      : cs1 === cs0
        ? r011
        : store.getRecord(cs1, cu1, ch1);

  const g = knownGroundH ?? evalHeightNormalisedFast(ctx, nTs0, nS, u);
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
    (ls0 & ~15) === 0 &&
    (ls1 & ~15) === 0 &&
    (lu0 & ~15) === 0 &&
    (lu1 & ~15) === 0 &&
    Number.isSafeInteger(vu0) &&
    Number.isSafeInteger(vu1)
  ) {
    const row0 = lu0 << 4;
    const row1 = lu1 << 4;
    const s00 = getColumnSlice(ctx, cs0, cu0).ground;
    if (sameCols) {
      g00 = s00[row0 + ls0] as number;
      g10 = s00[row0 + ls1] as number;
      g01 = s00[row1 + ls0] as number;
      g11 = s00[row1 + ls1] as number;
    } else {
      const s10 = cs1 === cs0 ? s00 : getColumnSlice(ctx, cs1, cu0).ground;
      const s01 = cu1 === cu0 ? s00 : getColumnSlice(ctx, cs0, cu1).ground;
      const s11 = cu1 === cu0 ? s10 : cs1 === cs0 ? s01 : getColumnSlice(ctx, cs1, cu1).ground;
      g00 = s00[row0 + ls0] as number;
      g10 = s10[row0 + ls1] as number;
      g01 = s01[row1 + ls0] as number;
      g11 = s11[row1 + ls1] as number;
    }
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
  if (blended >= VOLUME_BAND_M || blended >= baseD) {
    return blended;
  }
  const f = knownFoundationH ?? baseFoundationHeightAt(ctx, nTs0, nS, u, g);
  return Math.max(blended, Math.min(VOLUME_BAND_M, f - h));
}

/**
 * Evaluates the effective signed density (metres; positive solid, negative open air, outward
 * normals along `-grad`) and solid terrain material id at `(ts0, s, u, h)` into `out`, returning
 * `out` without allocating on the heap.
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
  normaliseTileS(ctx, ts0, s);
  const nTs0 = tsScratch[0];
  const nS = tsScratch[1];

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
    if (cs1 === cs0 && cu1 === cu0 && ch1 === ch0) {
      r100 = r000;
      r010 = r000;
      r110 = r000;
      r001 = r000;
      r101 = r000;
      r011 = r000;
      r111 = r000;
    } else {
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
    const optionB = resolveVolumeOptionBBandPairs(ctx.spec) > 0;
    if (!optionB && ctx.foundationBandM <= 0 && h > g - SURFACE_SKIN_DEPTH_M) {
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
  const foundationCouldReachSkin =
    resolveVolumeOptionBBandPairs(ctx.spec) > 0 ||
    (ctx.foundationBandM > 0 && g <= ctx.foundationBandM);
  const aboveFoundation =
    h > g + FOUNDATION_SHELL_MARGIN_M ||
    (h >= g - SURFACE_SKIN_DEPTH_M && !foundationCouldReachSkin);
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
