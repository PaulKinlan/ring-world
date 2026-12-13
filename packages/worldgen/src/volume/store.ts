// Sparse in-memory repository of edited 16^3 narrow-band SDF terrain chunks
// (docs/tasks/m2-digging-volume.md, docs/design/10-digging-and-building.md).
// Allocates strictly on edit, clamps against the unbreakable foundation, wraps circumferential
// coordinates modulo `chunksAround0(ctx)` in exact float64 arithmetic, and prunes restored chunks.
import { floorMod, TILE_QUADS } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { decodeVolumeChunk, encodeVolumeChunk } from './codec.ts';
import { ensureColumnFoundation, getColumnSlice, type VolumeColumnSlice } from './column-cache.ts';
import { FOUNDATION_SHELL_MARGIN_M } from './foundation.ts';
import {
  chunkKeyId,
  chunksAround0,
  columnKeyId,
  dequantiseSdf,
  normaliseSU,
  quantiseSdf,
  tryPackChunkKey,
  tryPackColumnKey,
  VOLUME_BAND_M,
  VOLUME_CHUNK_CELL_COUNT,
  VOLUME_CHUNK_VOXELS,
  VOLUME_MATERIAL_INHERIT,
  VOLUME_SDF_MAX,
  type VolumeBrushOp,
  type VolumeChunkKey,
  type VolumeChunkRecord,
  type VolumeColumnSpan,
  type VolumeEditResult,
  type VolumeStore,
  voxelIndex,
  voxelsAround0,
} from './types.ts';

const INV_CHUNK_VOXELS = 1 / VOLUME_CHUNK_VOXELS; // 2^-4, exact
const CHUNK_COL_COUNT = VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS; // 256
const MAX_BRUSH_RADIUS_M = 64;
const MAX_BRUSH_COORD_M = 1_000_000_000;
const INT32_MIN = -0x8000_0000;
const INT32_MAX = 0x7fff_ffff;
const EMPTY_EDIT: VolumeEditResult = { touched: [], hitFoundation: false, clampedVoxels: 0 };

function isBrushValid(op: VolumeBrushOp): boolean {
  if (!op || typeof op !== 'object') return false;
  const c = op.centre;
  if (!c || typeof c !== 'object') return false;
  if (
    !Number.isFinite(c.ts0) ||
    !Number.isFinite(c.s) ||
    !Number.isFinite(c.u) ||
    !Number.isFinite(c.h)
  ) {
    return false;
  }
  if (
    Math.abs(c.ts0) > Number.MAX_SAFE_INTEGER ||
    Math.abs(c.s) > Number.MAX_SAFE_INTEGER ||
    Math.abs(c.u) > MAX_BRUSH_COORD_M ||
    Math.abs(c.h) > MAX_BRUSH_COORD_M
  ) {
    return false;
  }
  if (!Number.isFinite(op.radiusM) || op.radiusM <= 0 || op.radiusM > MAX_BRUSH_RADIUS_M) {
    return false;
  }
  if (op.strength !== undefined && (!Number.isFinite(op.strength) || op.strength <= 0)) {
    return false;
  }
  if (op.kind === 'fill') return Number.isFinite(op.material);
  if (op.kind === 'flatten') return Number.isFinite(op.targetHM);
  return op.kind === 'dig' || op.kind === 'smooth';
}

/** Creates an empty sparse `VolumeStore` bound to `ctx`. */
export function createVolumeStore(ctx: RingContext): VolumeStore {
  const totalChunks = chunksAround0(ctx);
  const totalVoxels = voxelsAround0(ctx);
  const foundationId = ctx.materialIds.foundation;
  const rockId = ctx.materialIds.rock;
  const numChunks = new Map<number, VolumeChunkRecord>();
  const overflowChunks = new Map<string, VolumeChunkRecord>();
  const numColumns = new Map<number, VolumeColumnSpan>();
  const overflowColumns = new Map<string, VolumeColumnSpan>();
  let byteLength = 0;

  function lookupRecord(cs: number, cu: number, ch: number): VolumeChunkRecord | undefined {
    const nk = tryPackChunkKey(cs, cu, ch);
    return nk >= 0 ? numChunks.get(nk) : overflowChunks.get(chunkKeyId(cs, cu, ch));
  }

  function addColumnEntry(cs: number, cu: number, ch: number): void {
    const nk = tryPackColumnKey(cs, cu);
    const span = nk >= 0 ? numColumns.get(nk) : overflowColumns.get(columnKeyId(cs, cu));
    if (span === undefined) {
      const entry = { minCh: ch, maxCh: ch, count: 1 };
      if (nk >= 0) numColumns.set(nk, entry);
      else overflowColumns.set(columnKeyId(cs, cu), entry);
      return;
    }
    span.count += 1;
    if (ch < span.minCh) span.minCh = ch;
    if (ch > span.maxCh) span.maxCh = ch;
  }

  function removeColumnEntry(cs: number, cu: number, ch: number): void {
    const nk = tryPackColumnKey(cs, cu);
    const cid = nk >= 0 ? '' : columnKeyId(cs, cu);
    const span = nk >= 0 ? numColumns.get(nk) : overflowColumns.get(cid);
    if (span === undefined) return;
    span.count -= 1;
    if (span.count <= 0) {
      if (nk >= 0) numColumns.delete(nk);
      else overflowColumns.delete(cid);
      return;
    }
    if (ch !== span.minCh && ch !== span.maxCh) return;
    let minCh = Number.POSITIVE_INFINITY;
    let maxCh = Number.NEGATIVE_INFINITY;
    for (const rec of numChunks.values()) {
      if (rec.cs === cs && rec.cu === cu) {
        if (rec.ch < minCh) minCh = rec.ch;
        if (rec.ch > maxCh) maxCh = rec.ch;
      }
    }
    for (const rec of overflowChunks.values()) {
      if (rec.cs === cs && rec.cu === cu) {
        if (rec.ch < minCh) minCh = rec.ch;
        if (rec.ch > maxCh) maxCh = rec.ch;
      }
    }
    span.minCh = minCh;
    span.maxCh = maxCh;
  }

  function insertRecord(rec: VolumeChunkRecord): void {
    const nk = tryPackChunkKey(rec.cs, rec.cu, rec.ch);
    const prev =
      nk >= 0 ? numChunks.get(nk) : overflowChunks.get(chunkKeyId(rec.cs, rec.cu, rec.ch));
    if (prev !== undefined) {
      byteLength -=
        VOLUME_CHUNK_CELL_COUNT + (prev.material !== null ? VOLUME_CHUNK_CELL_COUNT : 0);
    } else {
      addColumnEntry(rec.cs, rec.cu, rec.ch);
    }
    if (nk >= 0) numChunks.set(nk, rec);
    else overflowChunks.set(chunkKeyId(rec.cs, rec.cu, rec.ch), rec);
    byteLength += VOLUME_CHUNK_CELL_COUNT + (rec.material !== null ? VOLUME_CHUNK_CELL_COUNT : 0);
  }

  function removeRecord(rec: VolumeChunkRecord): void {
    const nk = tryPackChunkKey(rec.cs, rec.cu, rec.ch);
    if (nk >= 0) numChunks.delete(nk);
    else overflowChunks.delete(chunkKeyId(rec.cs, rec.cu, rec.ch));
    byteLength -= VOLUME_CHUNK_CELL_COUNT + (rec.material !== null ? VOLUME_CHUNK_CELL_COUNT : 0);
    removeColumnEntry(rec.cs, rec.cu, rec.ch);
  }

  function materialiseChunk(cs: number, cu: number, ch: number): VolumeChunkRecord {
    const ground = getColumnSlice(ctx, cs, cu).ground;
    const sdf = new Int8Array(VOLUME_CHUNK_CELL_COUNT);
    const baseH = ch * VOLUME_CHUNK_VOXELS;
    for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
      const vh = baseH + lh;
      const sliceOff = lh * CHUNK_COL_COUNT;
      for (let ci = 0; ci < CHUNK_COL_COUNT; ci++) {
        sdf[sliceOff + ci] = quantiseSdf((ground[ci] as number) - vh);
      }
    }
    const rec: VolumeChunkRecord = { cs, cu, ch, sdf, material: null };
    insertRecord(rec);
    return rec;
  }

  function maybePruneChunk(rec: VolumeChunkRecord, precomputedGround?: Float64Array): void {
    if (rec.material !== null) {
      let hasOverride = false;
      const mat = rec.material;
      for (let i = 0; i < VOLUME_CHUNK_CELL_COUNT; i++) {
        if (mat[i] !== VOLUME_MATERIAL_INHERIT) {
          hasOverride = true;
          break;
        }
      }
      if (!hasOverride) {
        rec.material = null;
        byteLength -= VOLUME_CHUNK_CELL_COUNT;
      } else {
        return;
      }
    }

    const ground = precomputedGround ?? getColumnSlice(ctx, rec.cs, rec.cu).ground;
    const baseH = rec.ch * VOLUME_CHUNK_VOXELS;
    const sdf = rec.sdf;
    for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
      const vh = baseH + lh;
      const sliceOff = lh * CHUNK_COL_COUNT;
      for (let ci = 0; ci < CHUNK_COL_COUNT; ci++) {
        if (sdf[sliceOff + ci] !== quantiseSdf((ground[ci] as number) - vh)) {
          return;
        }
      }
    }
    removeRecord(rec);
  }

  function readVoxelMetres(vs: number, vu: number, vh: number): number {
    const cs = Math.floor(vs * INV_CHUNK_VOXELS);
    const cu = Math.floor(vu * INV_CHUNK_VOXELS);
    const ch = Math.floor(vh * INV_CHUNK_VOXELS);
    const ls = vs - cs * VOLUME_CHUNK_VOXELS;
    const lu = vu - cu * VOLUME_CHUNK_VOXELS;
    const rec = lookupRecord(cs, cu, ch);
    if (rec !== undefined) {
      const lh = vh - ch * VOLUME_CHUNK_VOXELS;
      return dequantiseSdf(rec.sdf[voxelIndex(ls, lu, lh)] as number);
    }
    const g = getColumnSlice(ctx, cs, cu).ground[lu * VOLUME_CHUNK_VOXELS + ls] as number;
    return dequantiseSdf(quantiseSdf(g - vh));
  }

  function normaliseKey(key: VolumeChunkKey): VolumeChunkKey | null {
    if (!key || typeof key !== 'object') return null;
    if (!Number.isFinite(key.cs) || !Number.isFinite(key.cu) || !Number.isFinite(key.ch)) {
      return null;
    }
    const csTrunc = Math.trunc(key.cs);
    const cu = Math.trunc(key.cu);
    const ch = Math.trunc(key.ch);
    if (!Number.isSafeInteger(csTrunc)) return null;
    if (cu < INT32_MIN || cu > INT32_MAX || ch < INT32_MIN || ch > INT32_MAX) {
      return null;
    }
    if (totalChunks <= 0 || !Number.isSafeInteger(totalChunks)) return null;
    return {
      cs: floorMod(csTrunc, totalChunks),
      cu,
      ch,
    };
  }

  return {
    get editedChunkCount(): number {
      return numChunks.size + overflowChunks.size;
    },
    get byteLength(): number {
      return byteLength;
    },

    hasChunk(key: VolumeChunkKey): boolean {
      const k = normaliseKey(key);
      if (k === null) return false;
      return lookupRecord(k.cs, k.cu, k.ch) !== undefined;
    },

    listEditedChunks(): VolumeChunkKey[] {
      const out: VolumeChunkKey[] = [];
      for (const rec of numChunks.values()) {
        out.push({ cs: rec.cs, cu: rec.cu, ch: rec.ch });
      }
      for (const rec of overflowChunks.values()) {
        out.push({ cs: rec.cs, cu: rec.cu, ch: rec.ch });
      }
      return out;
    },

    applyBrush(op: VolumeBrushOp): VolumeEditResult {
      if (!isBrushValid(op) || totalVoxels <= 0) return EMPTY_EDIT;
      const strength = clamp(op.strength ?? 1, 0, 1);
      const norm = normaliseSU(ctx.tilesAround0, op.centre.ts0, op.centre.s);
      if (!Number.isFinite(norm.ts0) || !Number.isFinite(norm.s)) return EMPTY_EDIT;
      const sBase = Math.floor(norm.s);
      const sFrac = norm.s - sBase;
      const anchorVs = Math.floor(norm.ts0 * TILE_QUADS + sBase);
      const reach =
        op.kind === 'dig' || op.kind === 'fill' ? op.radiusM + VOLUME_BAND_M : op.radiusM;
      const reachSq = reach * reach;

      const dsMin = Math.floor(sFrac - reach);
      const dsMax = Math.min(Math.ceil(sFrac + reach), dsMin + totalVoxels - 1);
      const vuMin = Math.floor(op.centre.u - reach);
      const vuMax = Math.ceil(op.centre.u + reach);
      const vhMin = Math.floor(op.centre.h - reach);
      const vhMax = Math.ceil(op.centre.h + reach);

      const spanS = dsMax - dsMin + 1;
      const spanU = vuMax - vuMin + 1;
      const spanH = vhMax - vhMin + 1;
      if (spanS <= 0 || spanU <= 0 || spanH <= 0) return EMPTY_EDIT;

      const colVs = new Float64Array(spanS);
      const colCs = new Float64Array(spanS);
      const colLs = new Int32Array(spanS);
      for (let ix = 0; ix < spanS; ix++) {
        const vs = floorMod(anchorVs + dsMin + ix, totalVoxels);
        const cs = Math.floor(vs * INV_CHUNK_VOXELS);
        colVs[ix] = vs;
        colCs[ix] = cs;
        colLs[ix] = vs - cs * VOLUME_CHUNK_VOXELS;
      }

      const colG = new Float64Array(spanU * spanS);
      const colF = new Float64Array(spanU * spanS);
      for (let iy = 0; iy < spanU; iy++) {
        const vu = vuMin + iy;
        const cu = Math.floor(vu * INV_CHUNK_VOXELS);
        const lu = vu - cu * VOLUME_CHUNK_VOXELS;
        const sliceRow = lu * VOLUME_CHUNK_VOXELS;
        const row = iy * spanS;
        let cachedCs = -1;
        let slice: VolumeColumnSlice | undefined;
        let found: Float64Array | undefined;
        for (let ix = 0; ix < spanS; ix++) {
          const cs = colCs[ix] as number;
          if (cs !== cachedCs) {
            cachedCs = cs;
            slice = getColumnSlice(ctx, cs, cu);
            found = ensureColumnFoundation(ctx, slice);
          }
          const si = sliceRow + (colLs[ix] as number);
          colG[row + ix] = (slice as VolumeColumnSlice).ground[si] as number;
          colF[row + ix] = (found as Float64Array)[si] as number;
        }
      }

      let snap: Float32Array | null = null;
      const snapS = spanS + 2;
      const snapU = spanU + 2;
      if (op.kind === 'smooth') {
        snap = new Float32Array((spanH + 2) * snapU * snapS);
        for (let iz = -1; iz <= spanH; iz++) {
          const vh = vhMin + iz;
          const zOff = (iz + 1) * snapU * snapS;
          for (let iy = -1; iy <= spanU; iy++) {
            const vu = vuMin + iy;
            const yOff = zOff + (iy + 1) * snapS;
            for (let ix = -1; ix <= spanS; ix++) {
              const vs =
                ix >= 0 && ix < spanS
                  ? (colVs[ix] as number)
                  : floorMod(anchorVs + dsMin + ix, totalVoxels);
              snap[yOff + ix + 1] = readVoxelMetres(vs, vu, vh);
            }
          }
        }
      }

      const dirty: VolumeChunkRecord[] = [];
      const dirtyKeys = new Set<number | string>();
      let hitFoundation = false;
      let clampedVoxels = 0;

      for (let iz = 0; iz < spanH; iz++) {
        const vh = vhMin + iz;
        const dz = vh - op.centre.h;
        const dzSq = dz * dz;
        if (dzSq > reachSq) continue;
        const ch = Math.floor(vh * INV_CHUNK_VOXELS);
        const lh = vh - ch * VOLUME_CHUNK_VOXELS;

        for (let iy = 0; iy < spanU; iy++) {
          const vu = vuMin + iy;
          const dy = vu - op.centre.u;
          const dyzSq = dy * dy + dzSq;
          if (dyzSq > reachSq) continue;
          const cu = Math.floor(vu * INV_CHUNK_VOXELS);
          const lu = vu - cu * VOLUME_CHUNK_VOXELS;
          const colRow = iy * spanS;

          let cachedCs = -1;
          let rec: VolumeChunkRecord | undefined;

          for (let ix = 0; ix < spanS; ix++) {
            const dx = dsMin + ix - sFrac;
            const distSq = dx * dx + dyzSq;
            if (distSq > reachSq) continue;
            const dist = Math.sqrt(distSq);

            const cs = colCs[ix] as number;
            if (cs !== cachedCs) {
              cachedCs = cs;
              rec = lookupRecord(cs, cu, ch);
            }

            const ls = colLs[ix] as number;
            const vIdx = voxelIndex(ls, lu, lh);
            const g = colG[colRow + ix] as number;
            const f = colF[colRow + ix] as number;
            const oldQ = rec !== undefined ? (rec.sdf[vIdx] as number) : quantiseSdf(g - vh);
            const oldD = dequantiseSdf(oldQ);
            const sphereSdf = op.radiusM - dist;

            let newD = oldD;
            if (op.kind === 'dig') {
              const targetD = Math.min(oldD, -sphereSdf);
              newD = oldD + (targetD - oldD) * strength;
            } else if (op.kind === 'fill') {
              const targetD = Math.max(oldD, sphereSdf);
              newD = oldD + (targetD - oldD) * strength;
            } else if (op.kind === 'flatten') {
              const w = smoothstep(op.radiusM, 0, dist) * strength;
              const targetD = clamp(op.targetHM - vh, -VOLUME_BAND_M, VOLUME_BAND_M);
              newD = oldD + (targetD - oldD) * w;
            } else if (snap !== null) {
              const w = smoothstep(op.radiusM, 0, dist) * strength;
              const si = ((iz + 1) * snapU + (iy + 1)) * snapS + (ix + 1);
              const avgD =
                (2 * (snap[si] as number) +
                  (snap[si - 1] as number) +
                  (snap[si + 1] as number) +
                  (snap[si - snapS] as number) +
                  (snap[si + snapS] as number) +
                  (snap[si - snapU * snapS] as number) +
                  (snap[si + snapU * snapS] as number)) *
                0.125;
              newD = oldD + (avgD - oldD) * w;
            }

            let newQ = quantiseSdf(newD);
            const minQ = quantiseSdf(f - vh);
            if (newQ < minQ) {
              newQ = minQ;
              hitFoundation = true;
              clampedVoxels += 1;
            }

            const oldMat =
              rec !== undefined && rec.material !== null
                ? (rec.material[vIdx] as number)
                : VOLUME_MATERIAL_INHERIT;
            let newMat = oldMat;
            if (vh <= f + FOUNDATION_SHELL_MARGIN_M) {
              newMat = VOLUME_MATERIAL_INHERIT;
            } else if (op.kind === 'fill' && sphereSdf >= 0 && newQ > -VOLUME_SDF_MAX) {
              const rawMat = op.material & 0xff;
              newMat = rawMat === foundationId ? rockId : rawMat;
            } else if (newQ <= -VOLUME_SDF_MAX) {
              newMat = VOLUME_MATERIAL_INHERIT;
            }

            if (newQ === oldQ && newMat === oldMat) continue;

            if (rec === undefined) {
              rec = materialiseChunk(cs, cu, ch);
            }
            rec.sdf[vIdx] = newQ;
            if (newMat !== oldMat) {
              if (rec.material === null) {
                rec.material = new Uint8Array(VOLUME_CHUNK_CELL_COUNT);
                rec.material.fill(VOLUME_MATERIAL_INHERIT);
                byteLength += VOLUME_CHUNK_CELL_COUNT;
              }
              rec.material[vIdx] = newMat;
            }
            const nk = tryPackChunkKey(cs, cu, ch);
            const dk: number | string = nk >= 0 ? nk : chunkKeyId(cs, cu, ch);
            if (!dirtyKeys.has(dk)) {
              dirtyKeys.add(dk);
              dirty.push(rec);
            }
          }
        }
      }

      if (dirty.length === 0) {
        return hitFoundation ? { touched: [], hitFoundation, clampedVoxels } : EMPTY_EDIT;
      }

      const touched: VolumeChunkKey[] = [];
      for (let i = 0; i < dirty.length; i++) {
        const rec = dirty[i] as VolumeChunkRecord;
        maybePruneChunk(rec);
        touched.push({ cs: rec.cs, cu: rec.cu, ch: rec.ch });
      }
      return { touched, hitFoundation, clampedVoxels };
    },

    deleteChunk(key: VolumeChunkKey): boolean {
      const k = normaliseKey(key);
      if (k === null) return false;
      const rec = lookupRecord(k.cs, k.cu, k.ch);
      if (rec === undefined) return false;
      removeRecord(rec);
      return true;
    },

    clear(): void {
      numChunks.clear();
      overflowChunks.clear();
      numColumns.clear();
      overflowColumns.clear();
      byteLength = 0;
    },

    packChunk(key: VolumeChunkKey): ArrayBuffer {
      const k = normaliseKey(key);
      if (k === null) {
        throw new RangeError('packChunk: invalid or out-of-range chunk coordinate');
      }
      const rec = lookupRecord(k.cs, k.cu, k.ch);
      if (rec === undefined) {
        throw new RangeError(`packChunk: chunk (${k.cs}, ${k.cu}, ${k.ch}) is not edited`);
      }
      return encodeVolumeChunk(rec.cs, rec.cu, rec.ch, rec.sdf, rec.material);
    },

    unpackChunk(buf: ArrayBuffer): VolumeChunkKey {
      const decoded = decodeVolumeChunk(buf);
      const cs = floorMod(decoded.cs, totalChunks);
      const cu = decoded.cu;
      const ch = decoded.ch;
      const slice = getColumnSlice(ctx, cs, cu);
      const ground = slice.ground;
      const foundation = ensureColumnFoundation(ctx, slice);
      const baseH = ch * VOLUME_CHUNK_VOXELS;

      for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
        const row = lu * VOLUME_CHUNK_VOXELS;
        for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
          const f = foundation[row + ls] as number;
          for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
            const vh = baseH + lh;
            const vIdx = voxelIndex(ls, lu, lh);
            const minQ = quantiseSdf(f - vh);
            if ((decoded.sdf[vIdx] as number) < minQ) {
              decoded.sdf[vIdx] = minQ;
            }
            if (decoded.material !== null) {
              if (vh <= f + FOUNDATION_SHELL_MARGIN_M) {
                decoded.material[vIdx] = VOLUME_MATERIAL_INHERIT;
              } else if (decoded.material[vIdx] === foundationId) {
                decoded.material[vIdx] = rockId;
              }
            }
          }
        }
      }

      const rec: VolumeChunkRecord = { cs, cu, ch, sdf: decoded.sdf, material: decoded.material };
      insertRecord(rec);
      maybePruneChunk(rec, ground);
      return { cs, cu, ch };
    },

    getRecord(cs: number, cu: number, ch: number): VolumeChunkRecord | undefined {
      const nk = tryPackChunkKey(cs, cu, ch);
      return nk >= 0 ? numChunks.get(nk) : overflowChunks.get(chunkKeyId(cs, cu, ch));
    },

    getColumnSpan(cs: number, cu: number): VolumeColumnSpan | undefined {
      const nk = tryPackColumnKey(cs, cu);
      return nk >= 0 ? numColumns.get(nk) : overflowColumns.get(columnKeyId(cs, cu));
    },
  };
}
