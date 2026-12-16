// Runtime wrapper for the 5 zero-import <= 4,096 B Pass-2 batch WAT/WASM kernels:
//   1. `pass2-prep-prov.wasm`    : Morton Z-order spatial sort + coords + active Voronoi blends
//   2. `pass2-noise-single.wasm` : 2-point packed f64x2 SIMD builder / fbm / sparse ridged
//   3. `pass2-noise-dual.wasm`   : 2-point packed f64x2 SIMD co-evaluated fbm + ridged
//   4. `pass2-gully.wasm`        : multi-cell gullies (modes 1..4) + single-province rivers (mode 5)
//   5. `pass2-filter-emit.wasm`  : habitat/slope filter + exact rank sort + collision + instance pack
//
// Delivers 0-ULP bit-exact parity with the scalar Pass-2 loop in `place.ts` / `density.ts` while
// reducing JS<->WASM crossings from ~6,000/tile to ~12/tile.
import { PLANT_INSTANCE_FLOATS, TILE_BASE_M } from '@arcward/core';
import type { ProvinceStyleEntry, RingContext } from '../../../../context/ring-context.ts';
import { resolveTerrainVersion } from '../../../../terrain/v2.ts';
import type { CarveSet } from '../../../../water/carve/valley.ts';
import {
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  type PlantContext,
  type TileCarveFast,
  type TileProvinceBounds,
} from '../../density.ts';
import { isOptionBPhaseInWindow } from '../../profiles.ts';
import {
  PASS2_FILTER_EMIT_WASM_B64,
  PASS2_GULLY_WASM_B64,
  PASS2_NOISE_SINGLE_WASM_B64,
  PASS2_PREP_PROV_WASM_B64,
} from './bytes.ts';
import {
  decodeBase64,
  type Pass2BatchKernel,
  type Pass2BatchModules,
  type Pass2NoiseDualKernel,
  type Pass2NoiseV2Kernel,
} from './kernel-types.ts';
import { setupGullyTile } from './runtime-gully.ts';
import { ensureRingConfig, instantiatePass2BatchKernel } from './runtime-kernel.ts';
import { evalNoiseAndCombineStage } from './runtime-noise.ts';
import { canUsePass2BatchV2, ensurePass2DualKernel, ensurePass2V2Kernel } from './v2-noise.ts';

export type { Pass2BatchKernel };
export { canUsePass2BatchV2 };

export const PASS2_BATCH_CHUNK_CAP = 2048;
export const PASS2_BATCH_MAX_SPECIES = 32;
export const PASS2_BATCH_MAX_SITES = 16;

const PASS2_BATCH_IDLE_RELEASE_MS = 1000;

let cachedModules: Pass2BatchModules | null | undefined;
let cachedKernel: Pass2BatchKernel | null = null;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let disabledForTest = false;

function clearPass2BatchIdleTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 51-page linear WASM instances while keeping compiled Modules cached. */
export function disposePass2BatchWasmInstances(): void {
  clearPass2BatchIdleTimer();
  cachedKernel = null;
}

function schedulePass2BatchIdleRelease(): void {
  clearPass2BatchIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedKernel = null;
  }, PASS2_BATCH_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

function getPass2BatchModules(): Pass2BatchModules | null {
  if (cachedModules !== undefined) return cachedModules;
  if (typeof WebAssembly === 'undefined') {
    cachedModules = null;
    return null;
  }
  try {
    cachedModules = {
      prep: new WebAssembly.Module(decodeBase64(PASS2_PREP_PROV_WASM_B64)),
      single: new WebAssembly.Module(decodeBase64(PASS2_NOISE_SINGLE_WASM_B64)),
      gully: new WebAssembly.Module(decodeBase64(PASS2_GULLY_WASM_B64)),
      filt: new WebAssembly.Module(decodeBase64(PASS2_FILTER_EMIT_WASM_B64)),
    };
    return cachedModules;
  } catch {
    cachedModules = null;
    return null;
  }
}

/** Enable or disable the Pass-2 batch WASM path (testing / bit-exact fallback verification). */
export function setPass2BatchWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Compile or return the cached 5-module Pass-2 batch WASM kernel (`null` if unsupported). */
export function getPass2BatchKernel(): Pass2BatchKernel | null {
  if (disabledForTest) return null;
  if (cachedKernel) {
    schedulePass2BatchIdleRelease();
    return cachedKernel;
  }
  const mods = getPass2BatchModules();
  if (!mods) return null;

  try {
    cachedKernel = instantiatePass2BatchKernel(mods, PASS2_BATCH_CHUNK_CAP);
    schedulePass2BatchIdleRelease();
    return cachedKernel;
  } catch {
    cachedKernel = null;
    return null;
  }
}

export interface Pass2BatchInput {
  readonly ctx: RingContext;
  readonly pctx: PlantContext;
  readonly bounds: TileProvinceBounds;
  readonly carveSet: CarveSet;
  readonly carveFast: TileCarveFast;
  readonly baseTs0: number;
  readonly uTileMin: number;
  readonly uTileMax: number;
  readonly baseCellHi: number;
  readonly baseCellU: number;
  readonly optionBBandPairs: number;
  readonly preCount: number;
  /** Optional rank-sorted index array when `preCount > PASS2_BATCH_CHUNK_CAP`. */
  readonly rankOrder: Int32Array | null;
  readonly candDs: Float32Array;
  readonly candDu: Float32Array;
  readonly candSpecies: Int32Array;
  readonly candRank: Uint32Array;
  readonly candCell: Uint16Array;
  readonly preUAccept: Float64Array;
  readonly preWeight: Float64Array;
  readonly preCover: Float64Array;
  readonly preCellLo: Int32Array;
}

/**
 * Executes Pass 2 for all pre-terrain candidates in 1..N spatially ordered chunks using the
 * 4-module zero-import WASM batch pipeline (`0`-ULP bit-exact with scalar `evalCellTerrainProb`).
 * Returns `{ count, instances }` packed with 8 floats per instance, or `null` if the batch kernel
 * is disabled/unsupported or tile bounds exceed static capacity.
 */
export function runPass2BatchWasm(input: Pass2BatchInput): {
  readonly count: number;
  readonly instances: Float32Array;
} | null {
  const isV2 = resolveTerrainVersion(input.ctx) === 2;
  if (isV2 && !canUsePass2BatchV2(input.ctx, input.uTileMin - 1, input.uTileMax + 1)) return null;
  const k = getPass2BatchKernel();
  if (!k) return null;

  const { ctx, pctx, bounds, carveSet, carveFast, preCount } = input;
  if (pctx.species.length > PASS2_BATCH_MAX_SPECIES) return null;
  if (
    bounds.singleStyle < 0 &&
    (!bounds.activeExact || bounds.activeCount > PASS2_BATCH_MAX_SITES)
  ) {
    return null;
  }

  ensureRingConfig(k, ctx, pctx);

  // Select mutually exclusive noise kernel: V2 (`pass2-noise-v2`) vs V1 `dual` or `single`.
  const tileX0 = input.baseTs0 * 0.015625;
  const tileY0 = input.uTileMin * 0.000244140625;
  let dualNoise: Pass2NoiseDualKernel | null = null;
  let v2Noise: Pass2NoiseV2Kernel | null = null;
  if (isV2) {
    v2Noise = ensurePass2V2Kernel(k, ctx.fbmSeed, ctx.ridgedSeed);
    if (!v2Noise) return null;
    v2Noise.beginTile(tileX0, tileY0);
  } else {
    const useDual =
      bounds.singleStyle >= 0
        ? (ctx.provinceStyles[bounds.singleStyle] as ProvinceStyleEntry).ridgeWeight > 0
        : bounds.activeAnyRidge;
    if (useDual) {
      dualNoise = ensurePass2DualKernel(k, ctx.fbmSeed, ctx.ridgedSeed);
      if (!dualNoise) return null;
      dualNoise.beginTile(tileX0, tileY0);
    } else {
      k.singleBeginTile(tileX0, tileY0);
    }
  }

  // Per-tile config on prep-prov
  const pf = k.prepF64;
  const pi = k.prepI32;
  pf[896 >> 3] = input.baseTs0;
  pf[904 >> 3] = input.uTileMin;
  pf[912 >> 3] = bounds.activeCenterX;
  pf[920 >> 3] = bounds.stencilMargin;
  if (bounds.singleStyle >= 0) {
    const entry = ctx.provinceStyles[bounds.singleStyle] as ProvinceStyleEntry;
    pf[928 >> 3] = entry.heightAmplitudeM;
    pf[936 >> 3] = entry.ridgeWeight;
    pf[944 >> 3] = entry.terraceStepM;
    pi[952 >> 2] = bounds.singleStyle;
    pi[956 >> 2] = 0;
    pi[960 >> 2] = 0;
  } else {
    pi[952 >> 2] = -1;
    pi[956 >> 2] = bounds.activeCount;
    pi[960 >> 2] = bounds.activeWrap ? 1 : 0;
    for (let i = 0; i < bounds.activeCount; i++) {
      const bByte = 128 + i * 48;
      const b8 = bByte >> 3;
      pf[b8] = bounds.activeSx[i] as number;
      pf[b8 + 1] = bounds.activeSy[i] as number;
      pf[b8 + 2] = bounds.activeAmp[i] as number;
      pf[b8 + 3] = bounds.activeRidgeW[i] as number;
      pf[b8 + 4] = bounds.activeTerrace[i] as number;
      pi[(bByte + 40) >> 2] = bounds.activeStyle[i] as number;
    }
  }

  const tileSMin = input.baseTs0 * TILE_BASE_M - 1;
  const tileSMax = input.baseTs0 * TILE_BASE_M + PLANT_TILE_EDGE_M + 1;
  const effMode = setupGullyTile(
    k,
    ctx,
    carveSet,
    carveFast,
    tileSMin,
    tileSMax,
    input.uTileMin - 1,
    input.uTileMax + 1,
  );

  // Per-tile emission state on filter-emit
  k.filtCellHead.fill(-1);
  k.filtI32[2116 >> 2] = input.baseCellHi;
  k.filtI32[2120 >> 2] = input.baseCellU;
  k.filtI32[2124 >> 2] = 0;

  const optionBBands = input.optionBBandPairs;
  const invTiles0 = ctx.invTilesAround0;
  const rankOrder = input.rankOrder;

  let acceptedTotal = 0;
  let cursor = 0;

  const prepDs = k.prepCandDs;
  const prepDu = k.prepCandDu;
  const prepCell = k.prepCandCell;

  const tileNoWrap = input.baseTs0 >= 1 && input.baseTs0 + 4 < ctx.tilesAround0 ? 1 : 0;

  while (cursor < preCount && acceptedTotal < PLANT_TILE_CAP) {
    let chunkN = 0;

    if (rankOrder === null && optionBBands === 0 && preCount - cursor <= PASS2_BATCH_CHUNK_CAP) {
      chunkN = preCount - cursor;
      const end = cursor + chunkN;
      prepDs.set(input.candDs.subarray(cursor, end));
      prepDu.set(input.candDu.subarray(cursor, end));
      prepCell.set(input.candCell.subarray(cursor, end));

      k.filtCandDs.set(input.candDs.subarray(cursor, end));
      k.filtCandDu.set(input.candDu.subarray(cursor, end));
      k.filtCandUAccept.set(input.preUAccept.subarray(cursor, end));
      k.filtCandPreW.set(input.preWeight.subarray(cursor, end));
      k.filtCandPreCov.set(input.preCover.subarray(cursor, end));
      k.filtCandSp.set(input.candSpecies.subarray(cursor, end));
      k.filtCandRank.set(input.candRank.subarray(cursor, end));
      k.filtCandCell.set(input.candCell.subarray(cursor, end));
      k.filtCandCellLo.set(input.preCellLo.subarray(cursor, end));
      cursor = end;
    } else {
      while (cursor < preCount && chunkN < PASS2_BATCH_CHUNK_CAP) {
        const src = rankOrder !== null ? (rankOrder[cursor] as number) : cursor;
        cursor++;
        const ds = input.candDs[src] as number;
        if (optionBBands > 0) {
          let sNormCand = (input.baseTs0 + ds / TILE_BASE_M) * invTiles0;
          if (sNormCand >= 1) sNormCand = 0;
          if (isOptionBPhaseInWindow(sNormCand, optionBBands)) continue;
        }
        const du = input.candDu[src] as number;
        const cell = input.candCell[src] as number;
        prepDs[chunkN] = ds;
        prepDu[chunkN] = du;
        prepCell[chunkN] = cell;

        k.filtCandDs[chunkN] = ds;
        k.filtCandDu[chunkN] = du;
        k.filtCandUAccept[chunkN] = input.preUAccept[src] as number;
        k.filtCandPreW[chunkN] = input.preWeight[src] as number;
        k.filtCandPreCov[chunkN] = input.preCover[src] as number;
        k.filtCandSp[chunkN] = input.candSpecies[src] as number;
        k.filtCandRank[chunkN] = input.candRank[src] as number;
        k.filtCandCell[chunkN] = cell;
        k.filtCandCellLo[chunkN] = input.preCellLo[src] as number;
        chunkN++;
      }
    }

    if (chunkN === 0) break;

    // Stage 1: Morton Z-order spatial sort + center coords & provinces
    k.prepareCenter(chunkN);
    k.filtSpatialOrd.set(k.prepSpatialOrd.subarray(0, chunkN));
    k.filtSUAbs.set(k.prepSUAbs.subarray(0, chunkN));

    // Stage 2: 2-wide SIMD noise + combine + center carve + post-H filter
    evalNoiseAndCombineStage(
      k,
      ctx,
      chunkN,
      false,
      true,
      chunkN,
      effMode,
      carveSet,
      dualNoise,
      v2Noise,
      tileNoWrap,
    );
    const s1 = k.filterCenter(chunkN);
    if (s1 === 0) continue;

    // Stage 3: dx coords & provinces + 2-wide SIMD noise + dx carve + dhds upper filter
    const surv1Slice = k.filtSurv1.subarray(0, s1);
    k.prepSurvIn.set(surv1Slice);
    if (effMode > 1) k.gullySurvIn.set(surv1Slice);
    k.prepareDx(s1);
    evalNoiseAndCombineStage(
      k,
      ctx,
      s1 * 2,
      true,
      false,
      s1,
      effMode,
      carveSet,
      dualNoise,
      v2Noise,
      tileNoWrap,
    );
    const s2 = k.filterDx(s1);
    if (s2 === 0) continue;

    // Stage 4: dy coords & provinces + 2-wide SIMD noise + dy carve + final accept + rank sort + emit
    const surv2Slice = k.filtSurv2.subarray(0, s2);
    k.prepSurvIn.set(surv2Slice);
    if (effMode > 1) k.gullySurvIn.set(surv2Slice);
    k.prepareDy(s2);
    evalNoiseAndCombineStage(
      k,
      ctx,
      s2 * 2,
      false,
      false,
      s2,
      effMode,
      carveSet,
      dualNoise,
      v2Noise,
      tileNoWrap,
    );
    acceptedTotal = k.filterDyAndEmit(s2, PLANT_TILE_CAP);
  }

  return {
    count: acceptedTotal,
    instances: k.filtOutInstances.slice(0, acceptedTotal * PLANT_INSTANCE_FLOATS),
  };
}
