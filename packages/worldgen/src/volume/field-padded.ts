// Dense padded voxel block extractor (`fillPaddedChunk`) with WASM fast path and pure-TS fallback.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { classifyMaterial } from '../terrain/layers.ts';
import { clearCarveSet } from '../water/carve/point-cache.ts';
import { carveInSet, gatherRegion } from '../water/carve/valley.ts';
import {
  ensureColumnFoundation,
  ensureColumnSurfaceMat,
  getColumnSlice,
  peekColumnSlice,
  type VolumeColumnSlice,
} from './column-cache.ts';
import {
  acquirePaddedColumns,
  apronCarveSet,
  apronWaterInfo,
  ensurePaddedScratch,
  ensureSlabRecScratch,
  evalApronHeight,
  INV_CHUNK_VOXELS,
  MAX_CACHED_PADDED_SIZE,
  scratchColSlice,
  scratchCs,
  scratchCu,
  scratchLs,
  scratchLsToSRun,
  scratchLu,
  scratchLuToURun,
  scratchUniqueCs,
  scratchUniqueCu,
  scratchVs,
  scratchVu,
  tsScratch,
} from './field-scratch.ts';
import {
  baseFoundationHeightAt,
  FOUNDATION_SHELL_MARGIN_M,
  SURFACE_SKIN_DEPTH_M,
  solidSurfaceMaterial,
} from './foundation.ts';
import { resolveVolumeOptionBBandPairs } from './profiles.ts';
import {
  chunksAround0,
  type PaddedChunkField,
  type PaddedChunkOptions,
  paddedIndex,
  quantiseSdf,
  VOLUME_CHUNK_VOXELS,
  VOLUME_MATERIAL_INHERIT,
  VOLUME_PAD,
  type VolumeChunkKey,
  type VolumeStore,
  voxelIndex,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';
import {
  evalBaseHeightFast,
  getVolumeKernelRuntime,
  MAX_ACTIVE_SLAB_CHUNKS,
  MAX_PADDED_SIZE,
  MAX_SLAB_SLOTS,
  SLAB_CHUNK_CELLS,
} from './wasm/index.ts';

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
  const { entry, cacheHit } = acquirePaddedColumns(
    ctx,
    baseCs,
    baseCu,
    spanVoxels,
    stride,
    size,
    cacheable,
  );
  const colGround = entry.ground;
  const colWaterSurface = entry.waterSurface;
  const colFound = entry.found;
  const colMat = entry.mat;
  const colFoundReady = entry.foundReady;
  const colMatReady = entry.matReady;

  const custom = resolveNonDefaultGenerator(ctx.spec);

  const ensureFoundAt = (ci: number, ls: number, lu: number, g: number): number => {
    if (colFoundReady[ci] === 0) {
      const slice = cacheHit
        ? peekColumnSlice(ctx, scratchCs[ls] as number, scratchCu[lu] as number)
        : scratchColSlice[ci];
      if (slice !== undefined) {
        colFound[ci] = ensureColumnFoundation(ctx, slice)[
          (scratchLu[lu] as number) * VOLUME_CHUNK_VOXELS + (scratchLs[ls] as number)
        ] as number;
      } else {
        voxelOriginS(scratchVs[ls] as number, tsScratch);
        colFound[ci] = baseFoundationHeightAt(
          ctx,
          tsScratch[0],
          tsScratch[1],
          scratchVu[lu] as number,
          g,
        );
      }
      colFoundReady[ci] = 1;
    }
    return colFound[ci] as number;
  };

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

  const ensureMatAt = (ci: number, ls: number, lu: number, g: number): number => {
    if (colMatReady[ci] === 0) {
      const vu = scratchVu[lu] as number;
      const slice = cacheHit
        ? peekColumnSlice(ctx, scratchCs[ls] as number, scratchCu[lu] as number)
        : scratchColSlice[ci];
      if (slice !== undefined) {
        colMat[ci] = ensureColumnSurfaceMat(ctx, slice)[
          (scratchLu[lu] as number) * VOLUME_CHUNK_VOXELS + (scratchLs[ls] as number)
        ] as number;
      } else if (custom !== null) {
        voxelOriginS(scratchVs[ls] as number, tsScratch);
        colMat[ci] = solidSurfaceMaterial(
          ctx,
          custom.materialAt(ctx, tsScratch[0], tsScratch[1], vu, g),
        );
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
            unitStride && ls < size - 1
              ? (colGround[ci + 1] as number)
              : evalApronHeight(ctx, vs + 1 >= totalVoxels ? 0 : vs + 1, vu);
          const hUm =
            unitStride && lu > 0
              ? (colGround[ci - size] as number)
              : evalApronHeight(ctx, vs, vu - 1);
          const hUp =
            unitStride && lu < size - 1
              ? (colGround[ci + size] as number)
              : evalApronHeight(ctx, vs, vu + 1);
          const dhds = (hSp - hSm) * 0.5;
          const dhdu = (hUp - hUm) * 0.5;
          colMat[ci] = solidSurfaceMaterial(
            ctx,
            classifyMaterial(
              ctx,
              g,
              Math.sqrt(dhds * dhds + dhdu * dhdu),
              Math.abs(vu * invHalfW),
              surface,
            ),
          );
        }
      }
      colMatReady[ci] = 1;
    }
    return colMat[ci] as number;
  };

  const sdf = field.sdf;
  const material = field.material;
  const foundationId = ctx.materialIds.foundation;
  const rockId = ctx.materialIds.rock;
  const sandId = ctx.materialIds.sand;
  const waterLevelM = ctx.waterLevelM;
  const invHalfW = ctx.invHalfWidthM;
  const unitStride = stride === 1;
  const hasFoundationBand = ctx.foundationBandM > 0 || resolveVolumeOptionBBandPairs(ctx.spec) > 0;
  const storeHasEdits = store.editedChunkCount > 0;
  const volRt = getVolumeKernelRuntime();
  try {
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
          } else if (custom !== null) {
            voxelOriginS(scratchVs[ls] as number, tsScratch);
            colGround[ci] = custom.heightAt(ctx, tsScratch[0], tsScratch[1], vu);
            colWaterSurface[ci] = Number.NaN;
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

    if (volRt !== null && size <= MAX_PADDED_SIZE) {
      const chMin = Math.floor(originVh * INV_CHUNK_VOXELS);
      const chMax = Math.floor((originVh + (size - 1) * stride) * INV_CHUNK_VOXELS);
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
          const maxVh = originVh + (size - 1) * stride;
          for (let lu = 0; lu < size; lu++) {
            const rowOff = lu * size;
            for (let ls = 0; ls < size; ls++) {
              const ci = rowOff + ls;
              const g = colGround[ci] as number;
              if (hasFoundationBand || minVh <= g - SURFACE_SKIN_DEPTH_M) {
                ensureFoundAt(ci, ls, lu, g);
              }
              if (maxVh >= g - SURFACE_SKIN_DEPTH_M) {
                ensureMatAt(ci, ls, lu, g);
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
        }
      }
    }

    const slabRecs = storeHasEdits ? ensureSlabRecScratch(uRunCount * sRunCount) : null;
    let hasEdits = false;
    let prevCh = Number.NaN;
    let slabHasEdit = false;

    for (let lh = 0; lh < size; lh++) {
      const vh = originVh + lh * stride;
      const ch = Math.floor(vh * INV_CHUNK_VOXELS);
      const localH = vh - ch * VOLUME_CHUNK_VOXELS;
      if (slabRecs !== null && ch !== prevCh) {
        prevCh = ch;
        slabHasEdit = false;
        for (let ur = 0; ur < uRunCount; ur++) {
          const cu = scratchUniqueCu[ur] as number;
          const baseOff = ur * sRunCount;
          for (let sr = 0; sr < sRunCount; sr++) {
            const rec = store.getRecord(scratchUniqueCs[sr] as number, cu, ch);
            slabRecs[baseOff + sr] = rec;
            if (rec !== undefined) {
              slabHasEdit = true;
              hasEdits = true;
            }
          }
        }
      }

      for (let lu = 0; lu < size; lu++) {
        const localU = scratchLu[lu] as number;
        const colRow = lu * size;
        const outRow = paddedIndex(0, lu, lh, size);
        const slabRowOff = (scratchLuToURun[lu] as number) * sRunCount;

        for (let ls = 0; ls < size; ls++) {
          const ci = colRow + ls;
          const localS = scratchLs[ls] as number;
          const g = colGround[ci] as number;
          const rec =
            slabHasEdit && slabRecs !== null
              ? slabRecs[slabRowOff + (scratchLsToSRun[ls] as number)]
              : undefined;

          const outIdx = outRow + ls;
          const f =
            hasFoundationBand || vh <= g - SURFACE_SKIN_DEPTH_M
              ? ensureFoundAt(ci, ls, lu, g)
              : Number.NEGATIVE_INFINITY;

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

          material[outIdx] = vh >= g - SURFACE_SKIN_DEPTH_M ? ensureMatAt(ci, ls, lu, g) : rockId;
        }
      }
    }

    field.hasEdits = hasEdits;
    return field;
  } finally {
    if (apronGathered) clearCarveSet(apronCarveSet);
  }
}
