// Synchronous zero-import WebAssembly runtime for `@arcward/worldgen` `telescopeView` and
// `telescopePatch` (issue #5268; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// Two zero-import <= 4,096 B WAT/WASM kernels with static L1/L2-resident linear memory:
//   1. `telescope-base-kernel.wasm` (<= 4,096 B, 17 pages = 1,088 KiB): strip-batched uncarved
//      `ring-v1` base heightfield (`MAX_COLS = 258`, `MAX_ROWS = 32`), matching
//      `evalBaseHeightNormalisedTs` to 0 ULP across all octaves `0..12`, ridged provinces,
//      terraced provinces (exact `@arcward/detmath` `dsin` on active terraced cells), rims,
//      and `s = 0` wrap seams.
//   2. `telescope-compose-kernel.wasm` (<= 4,096 B, 2 pages = 128 KiB): strip-batched (`16` rows
//      x `N <= 256` cols) finite-difference slope + `classifyMaterialAtSnowLine`, cover classes,
//      3-channel bilinear province RGB offset blending -> RGBA8 albedo, cloud pack, and min/max
//      reduction for both `telescopeView` and `telescopePatch`.
import { dsin, dsinBatch } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  type RingContext,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { evalRimScale, snowLineForUAbs } from '../../terrain/layers.ts';
import {
  ensureBaseTables,
  ensureComposeTables,
  getRuntime,
  INV_LOCAL_CELL0,
  INV_LOCAL_TILES,
  INV_TILE_BASE,
  INV_TWO_PI,
  LOCAL_OCTAVE_NORM,
  MAX_BASE_STRIP_ROWS,
  MAX_COLS,
  MAX_COMPOSE_N,
  MAX_TERR_ITEMS,
  NODE_STEP,
  TWO_PI,
} from './tables.ts';

export {
  getTelescopeBaseKernelWasmBytes,
  getTelescopeComposeKernelWasmBytes,
  isTelescopeWasmAvailable,
  setForceTelescopeWasmFallback,
} from './tables.ts';

const rowBuilderScratch = { yB: 0, bands: 0 };
const terrSinArgs = new Float64Array(MAX_TERR_ITEMS);
const terrSinOut = new Float64Array(MAX_TERR_ITEMS);

/**
 * Batch-evaluates uncarved `ring-v1` base heights on a `(W x W)` rectilinear grid (`W <= 258`)
 * into `outBorder` with exact 0-ULP IEEE-754 parity vs `evalBaseHeightNormalisedTs`.
 * Rows with `rowValid[r] === 0` are zeroed. Returns `false` if WASM is disabled/unavailable
 * or parameters exceed kernel limits so callers can fall back to pure TypeScript.
 */
export function fillTelescopeBaseHeightsWasm(
  ctx: RingContext,
  W: number,
  colTs0: Float64Array,
  colS: Float64Array,
  rowU: Float64Array,
  rowValid: Uint8Array,
  octaveEnd: number,
  outBorder: Float64Array,
): boolean {
  if (
    W <= 0 ||
    W > MAX_COLS ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    colTs0.length < W ||
    colS.length < W ||
    rowU.length < W ||
    rowValid.length < W ||
    outBorder.length < W * W
  ) {
    return false;
  }
  const rt = getRuntime();
  if (rt === null || !ensureBaseTables(rt, ctx)) return false;

  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;
  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;

  const colSNorm = rt.colSNorm;
  const colXB = rt.colXB;
  const colXL = rt.colXL;
  for (let col = 0; col < W; col++) {
    const cTs = colTs0[col] as number;
    const cS = colS[col] as number;
    if (!Number.isFinite(cTs) || cTs < 0 || !Number.isFinite(cS) || cS < 0) return false;
    const tilePosS = cTs + cS * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return false;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }

  const rowUNorm = rt.rowUNorm;
  const rowYB = rt.rowYB;
  const rowBands = rt.rowBands;
  const rowRimScale = rt.rowRimScale;
  const rowYL = rt.rowYL;
  const outBaseH = rt.outBaseH;
  const terrIdx = rt.terrIdx;
  const terrStep = rt.terrStep;
  const terrW = rt.terrW;
  const styleCount = ctx.provinceStyles.length;

  for (let r0 = 0; r0 < W; r0 += MAX_BASE_STRIP_ROWS) {
    const stripRows = Math.min(MAX_BASE_STRIP_ROWS, W - r0);
    let anyValid = false;
    let allRowsValid = true;
    for (let j = 0; j < stripRows; j++) {
      if ((rowValid[r0 + j] as number) !== 0) {
        anyValid = true;
        const u = rowU[r0 + j] as number;
        if (!Number.isFinite(u)) return false;
        const uNorm = u * invHalfW;
        rowUNorm[j] = uNorm;
        evalBuilderRowTerms(
          builderSkew,
          builderBandPhase,
          builderBandAmp,
          uNorm,
          rowBuilderScratch,
        );
        rowYB[j] = rowBuilderScratch.yB;
        rowBands[j] = rowBuilderScratch.bands;
        rowRimScale[j] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
        rowYL[j] = u * INV_LOCAL_CELL0;
      } else {
        allRowsValid = false;
        rowUNorm[j] = 0;
        evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, 0, rowBuilderScratch);
        rowYB[j] = rowBuilderScratch.yB;
        rowBands[j] = rowBuilderScratch.bands;
        rowRimScale[j] = 0;
        rowYL[j] = 0;
      }
    }

    if (!anyValid) {
      outBorder.fill(0, r0 * W, (r0 + stripRows) * W);
      continue;
    }

    let terrCount = 0;
    try {
      terrCount = rt.baseExports.evalBaseStrip(
        W,
        stripRows,
        builderPeriodS,
        ctx.builderSeaOffset,
        ctx.provincePeriodS,
        ctx.provinceSeed | 0,
        styleCount,
        localPeriodS,
        octaveEnd,
        LOCAL_OCTAVE_NORM,
      );
    } catch {
      rt.lastBaseCtx = null;
      return false;
    }

    if (terrCount < 0) return false;

    if (terrCount > 0) {
      // Exact bit-for-bit accumulation order of terrain/layers.ts: batch `dsin` across the
      // strip via `dsinBatch` (avoiding thousands of scalar JS<->WASM crossings), sum
      // terraceDelta per pixel, then finish remaining local octaves `1..octaveEnd`.
      if (terrCount >= 8) {
        for (let t = 0; t < terrCount; t++) {
          const baseH = outBaseH[terrIdx[t] as number] as number;
          terrSinArgs[t] = (TWO_PI * baseH) / (terrStep[t] as number);
        }
        const sinArgsView = terrSinArgs.subarray(0, terrCount);
        const sinOutView = terrSinOut.subarray(0, terrCount);
        dsinBatch(sinArgsView, sinOutView);
        let t = 0;
        while (t < terrCount) {
          const idx = terrIdx[t] as number;
          const baseH = outBaseH[idx] as number;
          let delta = 0;
          do {
            const step = terrStep[t] as number;
            const w = terrW[t] as number;
            delta += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * (sinOutView[t] as number));
            t++;
          } while (t < terrCount && (terrIdx[t] as number) === idx);
          outBaseH[idx] = baseH + delta;
        }
      } else {
        let t = 0;
        while (t < terrCount) {
          const idx = terrIdx[t] as number;
          const baseH = outBaseH[idx] as number;
          let delta = 0;
          do {
            const step = terrStep[t] as number;
            const w = terrW[t] as number;
            delta += w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
            t++;
          } while (t < terrCount && (terrIdx[t] as number) === idx);
          outBaseH[idx] = baseH + delta;
        }
      }
      if (octaveEnd > 1) {
        try {
          rt.baseExports.finishTerracedRest(
            W,
            stripRows,
            localPeriodS,
            octaveEnd,
            LOCAL_OCTAVE_NORM,
          );
        } catch {
          rt.lastBaseCtx = null;
          return false;
        }
      }
    }

    if (allRowsValid) {
      const len = stripRows * W;
      const src =
        len === 8256
          ? rt.subBaseH32_258
          : len === 4160
            ? rt.subBaseH32_130
            : outBaseH.subarray(0, len);
      outBorder.set(src, r0 * W);
    } else {
      for (let j = 0; j < stripRows; j++) {
        const dstOff = (r0 + j) * W;
        if ((rowValid[r0 + j] as number) !== 0) {
          const srcOff = j * W;
          outBorder.set(outBaseH.subarray(srcOff, srcOff + W), dstOff);
        } else {
          outBorder.fill(0, dstOff, dstOff + W);
        }
      }
    }
  }

  return true;
}

export interface ComposeTelescopeInput {
  readonly ctx: RingContext;
  readonly N: number;
  readonly u0: number;
  readonly stepM: number;
  readonly borderH: Float64Array | null;
  readonly flatHeights: Float32Array | null;
  readonly borderWater: Uint8Array | null;
  readonly flatWater: Uint8Array | null;
  readonly rawMaterial: Uint8Array | null;
  readonly nodeWetness: Float64Array;
  readonly nodeCloud: Float64Array;
  readonly nodeOffsets: Float64Array;
  readonly useF32MinMax: boolean;
  readonly cloudTopBot: boolean;
  readonly outHeights: Float32Array;
  readonly outCover: Uint8Array;
  readonly outWater: Uint8Array;
  readonly outCloud: Uint8Array | null;
  readonly outAlbedo: Uint8Array;
}

export interface ComposeTelescopeMinMax {
  readonly minHeightM: number;
  readonly maxHeightM: number;
}

/**
 * Strip-batched WebAssembly pixel composition for both `telescopeView` and `telescopePatch`
 * with exact 0-ULP IEEE-754 parity vs pure TypeScript. Returns `null` when WASM is unavailable
 * or inputs fall outside static kernel bounds.
 */
export function composeTelescopeWasm(input: ComposeTelescopeInput): ComposeTelescopeMinMax | null {
  const {
    ctx,
    N,
    u0,
    stepM,
    borderH,
    flatHeights,
    borderWater,
    flatWater,
    rawMaterial,
    nodeWetness,
    nodeCloud,
    nodeOffsets,
    useF32MinMax,
    cloudTopBot,
    outHeights,
    outCover,
    outWater,
    outCloud,
    outAlbedo,
  } = input;

  if (
    N <= 0 ||
    N > MAX_COMPOSE_N ||
    N % NODE_STEP !== 0 ||
    !Number.isFinite(stepM) ||
    stepM <= 0 ||
    !Number.isFinite(u0) ||
    (borderH === null && (flatHeights === null || rawMaterial === null))
  ) {
    return null;
  }

  const rt = getRuntime();
  if (rt === null || !ensureComposeTables(rt, ctx)) return null;

  const W = N + 2;
  const nodes = N / NODE_STEP + 1;
  const materialCount = ctx.maxMaterialId + 1;
  const stride = materialCount * 3;
  const ids = ctx.materialIds;
  const invHalfW = ctx.invHalfWidthM;
  const halfW = ctx.halfWidthM;
  const useRawMat = rawMaterial !== null ? 1 : 0;
  const useInWater = borderWater !== null || flatWater !== null ? 1 : 0;

  rt.outMinMax[0] = Number.POSITIVE_INFINITY;
  rt.outMinMax[1] = Number.NEGATIVE_INFINITY;

  for (let j0 = 0; j0 < N; j0 += NODE_STEP) {
    const stripRows = Math.min(NODE_STEP, N - j0);
    const nodeRow = (j0 / NODE_STEP) * nodes;
    const nodeBase = nodeRow;
    const twoNodeCount = Math.min(nodes * 2, nodeWetness.length - nodeBase);
    rt.nodeWet.set(nodeWetness.subarray(nodeBase, nodeBase + twoNodeCount));
    rt.nodeCloud.set(nodeCloud.subarray(nodeBase, nodeBase + twoNodeCount));
    const offBase = nodeBase * stride;
    rt.nodeOffsets.set(nodeOffsets.subarray(offBase, offBase + twoNodeCount * stride));

    for (let jr = 0; jr < stripRows; jr++) {
      const u = u0 + (j0 + jr) * stepM;
      const onRing = u <= halfW && u >= -halfW;
      rt.rowOnRing[jr] = onRing ? 1 : 0;
      rt.rowSnowLine[jr] = onRing ? snowLineForUAbs(Math.abs(u * invHalfW)) : 0;
    }

    if (borderH !== null) {
      // Copy `(stripRows + 2) * W` height rows into `inBorderH`.
      const borderStart = j0 * W;
      const borderLen = (stripRows + 2) * W;
      rt.inBorderH.set(borderH.subarray(borderStart, borderStart + borderLen));
    } else if (flatHeights !== null) {
      for (let jr = 0; jr < stripRows; jr++) {
        const srcRow = (j0 + jr) * N;
        const dstRow = (jr + 1) * W + 1;
        for (let i = 0; i < N; i++) {
          rt.inBorderH[dstRow + i] = flatHeights[srcRow + i] as number;
        }
      }
    }

    if (flatWater !== null) {
      const srcOff = j0 * N;
      rt.inWater.set(flatWater.subarray(srcOff, srcOff + stripRows * N));
    } else if (borderWater !== null) {
      for (let jr = 0; jr < stripRows; jr++) {
        const bwOff = (j0 + jr + 1) * W + 1;
        rt.inWater.set(borderWater.subarray(bwOff, bwOff + N), jr * N);
      }
    }

    if (rawMaterial !== null) {
      const rmOff = j0 * N;
      rt.inRawMat.set(rawMaterial.subarray(rmOff, rmOff + stripRows * N));
    }

    try {
      rt.composeExports.composeStrip(
        N,
        stripRows,
        nodes,
        materialCount,
        stride,
        0.5 / stepM,
        ctx.waterLevelM,
        ctx.foundationBandM,
        useRawMat,
        useInWater,
        useF32MinMax ? 1 : 0,
        cloudTopBot ? 1 : 0,
        ids.water,
        ids.sand,
        ids.grass,
        ids.rock,
        ids.snow,
        ids.foundation,
      );
    } catch {
      rt.lastComposeCtx = null;
      return null;
    }

    const pixCount = stripRows * N;
    const dstPix = j0 * N;
    if (pixCount === 4096) {
      outHeights.set(rt.subH4096, dstPix);
      outCover.set(rt.subC4096, dstPix);
      outWater.set(rt.subW4096, dstPix);
      if (outCloud !== null) outCloud.set(rt.subCl4096, dstPix);
      outAlbedo.set(rt.subA4096, dstPix * 4);
    } else if (pixCount === 2048) {
      outHeights.set(rt.subH2048, dstPix);
      outCover.set(rt.subC2048, dstPix);
      outWater.set(rt.subW2048, dstPix);
      if (outCloud !== null) outCloud.set(rt.subCl2048, dstPix);
      outAlbedo.set(rt.subA2048, dstPix * 4);
    } else {
      outHeights.set(rt.outHeights.subarray(0, pixCount), dstPix);
      outCover.set(rt.outCover.subarray(0, pixCount), dstPix);
      outWater.set(rt.outWater.subarray(0, pixCount), dstPix);
      if (outCloud !== null) outCloud.set(rt.outCloud.subarray(0, pixCount), dstPix);
      outAlbedo.set(rt.outAlbedo.subarray(0, pixCount * 4), dstPix * 4);
    }
  }

  const minH = rt.outMinMax[0] as number;
  const maxH = rt.outMinMax[1] as number;
  return {
    minHeightM: Number.isFinite(minH) ? minH : 0,
    maxHeightM: Number.isFinite(maxH) ? maxH : 0,
  };
}

/**
 * Strip-batched cloud layer update for cached `telescopePatch` (`patch.ts` `fillCloud` parity).
 * Returns `false` if WASM is disabled/unavailable.
 */
export function fillTelescopeCloudWasm(
  N: number,
  cover: Uint8Array,
  nodeCloud: Float64Array,
  outCloud: Uint8Array,
): boolean {
  if (N <= 0 || N > MAX_COMPOSE_N || N % NODE_STEP !== 0) return false;
  const rt = getRuntime();
  if (rt === null) return false;

  const nodes = N / NODE_STEP + 1;
  for (let j0 = 0; j0 < N; j0 += NODE_STEP) {
    const stripRows = Math.min(NODE_STEP, N - j0);
    const nodeBase = (j0 / NODE_STEP) * nodes;
    const twoNodeCount = Math.min(nodes * 2, nodeCloud.length - nodeBase);
    rt.nodeCloud.set(nodeCloud.subarray(nodeBase, nodeBase + twoNodeCount));
    for (let jr = 0; jr < stripRows; jr++) {
      rt.rowOnRing[jr] = (cover[(j0 + jr) * N] as number) !== 0 ? 1 : 0;
    }
    try {
      rt.composeExports.fillCloudStrip(N, stripRows, nodes);
    } catch {
      return false;
    }
    const pixCount = stripRows * N;
    outCloud.set(
      pixCount === 2048
        ? rt.subCl2048
        : pixCount === 4096
          ? rt.subCl4096
          : rt.outCloud.subarray(0, pixCount),
      j0 * N,
    );
  }
  return true;
}
