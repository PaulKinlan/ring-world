// Deterministic level-2 (256 m) tree placement (task `worldgen-plants`).
// Places trees inside 4 m jittered cells from `speciesDensity`, sorted by per-plant
// rank hash and capped at PLANT_TILE_CAP (4,096) keeping lowest ranks.
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  TILE_BASE_M,
  type TileKey,
  tilesAround,
} from '@arcward/core';
import { hash2, hash3, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import { clearCarveSet, createCarveSet, gatherRegion } from '../../water/carve/valley.ts';
import { getLifePass2Kernel, MAX_LIFE_PASS2_CANDIDATES } from '../wasm/runtime.ts';
import {
  type CompiledPlantSpecies,
  createTileCarveFast,
  createTileProvinceBounds,
  ensureLifePass2RingParams,
  evalCellPreTerrain,
  evalCellTerrainProb,
  getPlantContext,
  PLANT_CELL_SIZE_M,
  PLANT_CELLS_PER_TILE,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  prepareTileCarveFast,
  type TileProvinceBounds,
  updateTileProvinceBounds,
} from './density.ts';
import { isOptionBPhaseInWindow, isPlantTileEntirelyInOptionBWindow } from './profiles.ts';
import {
  getPass2BatchKernel,
  PASS2_BATCH_CHUNK_CAP,
  PASS2_BATCH_MAX_SITES,
  PASS2_BATCH_MAX_SPECIES,
  runPass2BatchWasm,
} from './wasm/pass2-batch/runtime.ts';
import { getPlacementNoiseKernel } from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const INV_65536 = 1 / 65536;
const CELL_MARGIN_M = 0.25; // keeps >= 0.5 m spacing across every cell/tile edge (and wrap seam)
const CELL_JITTER_SPAN_M = PLANT_CELL_SIZE_M - 2 * CELL_MARGIN_M; // 3.5 m
const MIN_SAME_CELL_DIST_SQ = 0.25; // 0.5 m^2

const ACCEPT_SALT = 0x517c_c1b7;
const ATTR2_SALT = 0x9e37_79b9;
const HI_S_CELL_MUL = 0x9e37_79b1;
const HI_S_ATTR_MUL = 0x85eb_ca6b;
const HI_S_RANK_MUL = 0xc2b2_ae3d;

// Single-worker transient candidate scratch buffers, resized dynamically if species count grows.
const INITIAL_SCRATCH_CAP = PLANT_TILE_CAP * 8;
let scratchCap = INITIAL_SCRATCH_CAP;
let candDs = new Float32Array(scratchCap);
let candDu = new Float32Array(scratchCap);
let candSpecies = new Int32Array(scratchCap);
let candRank = new Uint32Array(scratchCap);
let candCell = new Uint16Array(scratchCap);
let candNext = new Int32Array(scratchCap);
let orderIdx = new Int32Array(scratchCap);
// Pass 1 -> Pass 2 transient state per pre-terrain candidate.
let preNTs0 = new Float64Array(scratchCap);
let preNS = new Float64Array(scratchCap);
let preU = new Float64Array(scratchCap);
let preUAbs = new Float64Array(scratchCap);
let preUAccept = new Float64Array(scratchCap);
let preWeight = new Float64Array(scratchCap);
let preCover = new Float64Array(scratchCap);
let preCellLo = new Int32Array(scratchCap);
let preCellHi = new Int32Array(scratchCap);

const CELL_COUNT = PLANT_CELLS_PER_TILE * PLANT_CELLS_PER_TILE; // 4,096
const cellHead = new Int32Array(CELL_COUNT);
const outBuf = new Float32Array(PLANT_TILE_CAP * PLANT_INSTANCE_FLOATS);
const preFactorsScratch = new Float64Array(2);
const tileCarveSet = createCarveSet();
const tileCarveFast = createTileCarveFast();
let cachedTileBounds: TileProvinceBounds | null = null;

function getTileBounds(ctx: RingContext): TileProvinceBounds {
  if (!cachedTileBounds || cachedTileBounds.mask.length < ctx.provinceStyles.length) {
    cachedTileBounds = createTileProvinceBounds(ctx);
  }
  return cachedTileBounds;
}

function ensureScratch(needed: number): void {
  if (needed <= scratchCap) return;
  let nextCap = scratchCap;
  while (nextCap < needed) nextCap *= 2;
  const growF32 = (src: Float32Array) => {
    const dst = new Float32Array(nextCap);
    dst.set(src);
    return dst;
  };
  const growF64 = (src: Float64Array) => {
    const dst = new Float64Array(nextCap);
    dst.set(src);
    return dst;
  };
  const growI32 = (src: Int32Array) => {
    const dst = new Int32Array(nextCap);
    dst.set(src);
    return dst;
  };
  const growU32 = (src: Uint32Array) => {
    const dst = new Uint32Array(nextCap);
    dst.set(src);
    return dst;
  };
  const growU16 = (src: Uint16Array) => {
    const dst = new Uint16Array(nextCap);
    dst.set(src);
    return dst;
  };
  candDs = growF32(candDs);
  candDu = growF32(candDu);
  candSpecies = growI32(candSpecies);
  candRank = growU32(candRank);
  candCell = growU16(candCell);
  candNext = growI32(candNext);
  orderIdx = growI32(orderIdx);
  preNTs0 = growF64(preNTs0);
  preNS = growF64(preNS);
  preU = growF64(preU);
  preUAbs = growF64(preUAbs);
  preUAccept = growF64(preUAccept);
  preWeight = growF64(preWeight);
  preCover = growF64(preCover);
  preCellLo = growI32(preCellLo);
  preCellHi = growI32(preCellHi);
  scratchCap = nextCap;
}

function isLessRank(a: number, b: number): boolean {
  const ra = candRank[a] as number;
  const rb = candRank[b] as number;
  if (ra !== rb) return ra < rb;
  const sa = candSpecies[a] as number;
  const sb = candSpecies[b] as number;
  if (sa !== sb) return sa < sb;
  return (candCell[a] as number) < (candCell[b] as number);
}

/** In-place iterative merge/quicksort comparator helper without allocating closures over objects. */
function sortOrder(arr: Int32Array, len: number): void {
  // Simple iterative/recursive introsort-style quicksort + insertion sort for deterministic speed.
  sortRange(arr, 0, len - 1);
}

function sortRange(arr: Int32Array, lo: number, hi: number): void {
  while (hi - lo > 16) {
    const mid = (lo + hi) >> 1;
    // Median-of-three pivot
    const a = arr[lo] as number;
    const b = arr[mid] as number;
    const c = arr[hi] as number;
    let pivotIdx = mid;
    if (isLessRank(a, b)) {
      if (isLessRank(b, c)) pivotIdx = mid;
      else pivotIdx = isLessRank(a, c) ? hi : lo;
    } else {
      if (isLessRank(a, c)) pivotIdx = lo;
      else pivotIdx = isLessRank(b, c) ? hi : mid;
    }
    const pivot = arr[pivotIdx] as number;
    arr[pivotIdx] = arr[hi] as number;
    arr[hi] = pivot;

    let i = lo;
    for (let j = lo; j < hi; j++) {
      const cur = arr[j] as number;
      if (isLessRank(cur, pivot)) {
        arr[j] = arr[i] as number;
        arr[i] = cur;
        i++;
      }
    }
    arr[hi] = arr[i] as number;
    arr[i] = pivot;

    if (i - lo < hi - i) {
      sortRange(arr, lo, i - 1);
      lo = i + 1;
    } else {
      sortRange(arr, i + 1, hi);
      hi = i - 1;
    }
  }
  for (let i = lo + 1; i <= hi; i++) {
    const key = arr[i] as number;
    let j = i - 1;
    while (j >= lo && isLessRank(key, arr[j] as number)) {
      arr[j + 1] = arr[j] as number;
      j--;
    }
    arr[j + 1] = key;
  }
}

function emitInstance(
  idx: number,
  sp: CompiledPlantSpecies,
  h: number,
  baseCellU: number,
  acceptedCount: number,
): void {
  const cellIdx = candCell[idx] as number;
  const cellLo = preCellLo[idx] as number;
  const cellHi = preCellHi[idx] as number;
  const cellU = baseCellU + (cellIdx >> 6);
  const attrSeedEff =
    cellHi === 0 ? sp.attrSeed : (sp.attrSeed ^ Math.imul(cellHi, HI_S_ATTR_MUL)) | 0;
  const hAttr1 = hash2(attrSeedEff, cellLo, cellU);
  const hAttr2 = hash2(attrSeedEff ^ ATTR2_SALT, cellLo, cellU);

  candNext[idx] = cellHead[cellIdx] as number;
  cellHead[cellIdx] = idx;

  const base = acceptedCount * PLANT_INSTANCE_FLOATS;
  outBuf[base + PLANT_FIELD.ds] = candDs[idx] as number;
  outBuf[base + PLANT_FIELD.du] = candDu[idx] as number;
  outBuf[base + PLANT_FIELD.h] = h;
  outBuf[base + PLANT_FIELD.yaw] = (hAttr1 & 0xffff) * INV_65536 * TWO_PI;
  outBuf[base + PLANT_FIELD.scale] = 0.75 + (hAttr1 >>> 16) * INV_65536 * 0.5;
  outBuf[base + PLANT_FIELD.species] = candSpecies[idx] as number;
  outBuf[base + PLANT_FIELD.variant] = (hAttr2 >>> 30) & 3;
  outBuf[base + PLANT_FIELD.tint] = (hAttr2 & 0xffff) * INV_65536;
}

function isBlockedInCell(idx: number, ds: number, du: number): boolean {
  let existing = cellHead[candCell[idx] as number] as number;
  while (existing !== -1) {
    const dds = ds - (candDs[existing] as number);
    const ddu = du - (candDu[existing] as number);
    if (dds * dds + ddu * ddu < MIN_SAME_CELL_DIST_SQ) return true;
    existing = candNext[existing] as number;
  }
  return false;
}

/**
 * Place all trees inside a 256 m × 256 m tile (`level === PLANT_TILE_LEVEL`),
 * sorted by per-plant rank hash and capped at `PLANT_TILE_CAP` (4,096).
 */
export function placePlants(ctx: RingContext, key: TileKey): PlantTile {
  if (!key || typeof key !== 'object') {
    throw new RangeError('placePlants: tile key must be an object');
  }
  if (key.level !== PLANT_TILE_LEVEL) {
    throw new RangeError(
      `placePlants: tile level must be ${PLANT_TILE_LEVEL} (256 m), got ${key.level}`,
    );
  }
  if (!Number.isSafeInteger(key.ts) || !Number.isSafeInteger(key.tu)) {
    throw new RangeError(
      `placePlants: tile coordinates (${key.ts}, ${key.tu}) must be safe integers`,
    );
  }
  if (
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0
  ) {
    return {
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: key.tu },
      ringKey: ctx.ringKey,
      count: 0,
      instances: new Float32Array(0),
    };
  }
  const tilesAround2 = tilesAround(PLANT_TILE_LEVEL, ctx.spec.circumferenceM);
  if (!Number.isFinite(tilesAround2) || tilesAround2 <= 0) {
    return {
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: key.tu },
      ringKey: ctx.ringKey,
      count: 0,
      instances: new Float32Array(0),
    };
  }
  const wrappedTs = floorMod(key.ts, tilesAround2);
  const canonicalKey: TileKey = { level: PLANT_TILE_LEVEL, ts: wrappedTs, tu: key.tu };

  const uTileMin = key.tu * PLANT_TILE_EDGE_M;
  const uTileMax = uTileMin + PLANT_TILE_EDGE_M;
  if (uTileMax < -ctx.halfWidthM || uTileMin > ctx.halfWidthM) {
    return {
      key: canonicalKey,
      ringKey: ctx.ringKey,
      count: 0,
      instances: new Float32Array(0),
    };
  }

  const pctx = getPlantContext(ctx);
  const baseTs0 = wrappedTs * (PLANT_TILE_EDGE_M / TILE_BASE_M);
  const optionBBandPairs = pctx.optionBBandPairs;
  if (
    optionBBandPairs > 0 &&
    isPlantTileEntirelyInOptionBWindow(
      baseTs0 * ctx.invTilesAround0,
      (PLANT_TILE_EDGE_M / TILE_BASE_M) * ctx.invTilesAround0,
      optionBBandPairs,
    )
  ) {
    return {
      key: canonicalKey,
      ringKey: ctx.ringKey,
      count: 0,
      instances: new Float32Array(0),
    };
  }
  const baseCellS = wrappedTs * PLANT_CELLS_PER_TILE;
  const baseCellU = key.tu * PLANT_CELLS_PER_TILE;
  const invHalfW = ctx.invHalfWidthM;
  const halfW = ctx.halfWidthM;

  // Compute tight per-species probability bounds from center + 4 corners (or exact single-province
  // interior via Voronoi triangle inequality so absent species skip all 4,096 cells and Pass 1/2
  // skip per-sample Voronoi blending).
  const bounds = getTileBounds(ctx);
  updateTileProvinceBounds(ctx, pctx, baseTs0 + 2, 0, uTileMin + PLANT_TILE_EDGE_M * 0.5, bounds);
  const singleStyle = bounds.singleStyle;
  const activeExact = bounds.activeExact;
  const nProv = ctx.provinceStyles.length;
  const kernel = getPlacementNoiseKernel();
  // baseCellS = wrappedTs * 64 is always a multiple of 64, and 2^32 is divisible by 64,
  // so every cx in [0, 63] shares the exact same high 32-bit word `baseCellHi`.
  const baseCellHi = Math.floor(baseCellS / 0x1_0000_0000) | 0;
  const baseCellLo = baseCellS | 0;
  const placeSeedEff =
    baseCellHi === 0 ? pctx.placeSeed : (pctx.placeSeed ^ Math.imul(baseCellHi, HI_S_RANK_MUL)) | 0;

  const useWasmPass1 = kernel !== null && (singleStyle >= 0 || activeExact);
  if (kernel) {
    kernel.ensureRingSeeds(
      ctx.builderSeed,
      ctx.fbmSeed,
      ctx.ridgedSeed,
      ctx.localPeriodS,
      ctx.builderPeriodS,
    );
    if (useWasmPass1) {
      kernel.ensureCoverSeed(pctx.coverSeed, pctx.coverPeriodS);
      kernel.prepareTileRank(placeSeedEff, baseCellLo);
      if (singleStyle < 0) {
        const siteF64 = kernel.siteF64;
        for (let i = 0; i < bounds.activeCount; i++) {
          const o = i * 4;
          siteF64[o] = bounds.activeSx[i] as number;
          siteF64[o + 1] = bounds.activeSy[i] as number;
          siteF64[o + 2] = bounds.activeProvCover[i] as number;
        }
      }
    }
  }

  // Contiguous [cyStart, cyEnd) row range whose cells overlap [-halfW, +halfW].
  let cyStart = PLANT_CELLS_PER_TILE;
  let cyEnd = 0;
  for (let cy = 0; cy < PLANT_CELLS_PER_TILE; cy++) {
    const uOrigin = uTileMin + cy * PLANT_CELL_SIZE_M;
    if (uOrigin + PLANT_CELL_SIZE_M < -halfW || uOrigin > halfW) continue;
    if (cy < cyStart) cyStart = cy;
    cyEnd = cy + 1;
  }
  if (cyStart >= cyEnd) {
    return {
      key: canonicalKey,
      ringKey: ctx.ringKey,
      count: 0,
      instances: new Float32Array(0),
    };
  }

  ensureScratch(CELL_COUNT * Math.max(1, pctx.treeIndices.length));
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const canUsePass2Batch =
    customGen === null &&
    getPass2BatchKernel() !== null &&
    pctx.species.length <= PASS2_BATCH_MAX_SPECIES &&
    (singleStyle >= 0 || (activeExact && bounds.activeCount <= PASS2_BATCH_MAX_SITES));
  const pass2 = getLifePass2Kernel();

  // Pass 1: collect pre-terrain surviving candidates across active species.
  let preCount = 0;
  const singleProvCover = singleStyle >= 0 ? (pctx.provinceCoverFactor[singleStyle] as number) : 0;

  for (let sIdx = 0; sIdx < pctx.treeIndices.length; sIdx++) {
    const spIndex = pctx.treeIndices[sIdx] as number;
    const sp = pctx.species[spIndex] as CompiledPlantSpecies;

    let spMaxProvW: number;
    if (singleStyle >= 0) {
      if (sp.allowedProv[singleStyle] === 0) continue;
      spMaxProvW = 1;
    } else {
      let hasAnyAllowed = false;
      for (let p = 0; p < nProv; p++) {
        if (sp.allowedProv[p] !== 0 && (!activeExact || bounds.mask[p] !== 0)) {
          hasAnyAllowed = true;
          break;
        }
      }
      if (!hasAnyAllowed) continue;

      spMaxProvW = 0;
      for (let sample = 0; sample < bounds.sampleCount; sample++) {
        const offset = sample * nProv;
        let wSum = 0;
        for (let p = 0; p < nProv; p++) {
          if (sp.allowedProv[p] !== 0) {
            wSum += bounds.sampleWeights[offset + p] as number;
          }
        }
        if (wSum > spMaxProvW) spMaxProvW = wSum;
      }
      spMaxProvW = Math.min(1, spMaxProvW + bounds.slack);
    }
    const pMax = sp.maxCellProb * spMaxProvW * bounds.maxProvCover;
    if (pMax <= 0) continue;
    const pMaxU32 = pMax >= 1 ? 0x1_0000_0000 : pMax * 0x1_0000_0000;
    if (pMaxU32 <= 0) continue;
    const cellSeedEff =
      baseCellHi === 0 ? sp.cellSeed : (sp.cellSeed ^ Math.imul(baseCellHi, HI_S_CELL_MUL)) | 0;
    const acceptSeedEff = cellSeedEff ^ ACCEPT_SALT;

    if (useWasmPass1 && kernel) {
      const clump = sp.data.clumping;
      if (clump > 0) {
        kernel.ensureClumpSeed(sp.clumpSeed, pctx.clumpPeriodS);
      }
      let activeCountArg = 0;
      if (singleStyle < 0) {
        activeCountArg = bounds.activeCount;
        const siteI32 = kernel.siteI32;
        for (let i = 0; i < activeCountArg; i++) {
          siteI32[i * 8 + 6] = sp.allowedProv[bounds.activeStyle[i] as number] as number;
        }
      }
      const maxAcceptU32 = (Math.ceil(pMaxU32) - 1) >>> 0;
      const survCount = kernel.scanSpeciesPass1(
        spIndex,
        acceptSeedEff,
        cellSeedEff,
        baseCellLo,
        baseCellU,
        cyStart,
        cyEnd,
        maxAcceptU32,
        baseTs0,
        uTileMin,
        invHalfW,
        ctx.invTilesAround0,
        ctx.provincePeriodS,
        pctx.coverPeriodS,
        pctx.clumpPeriodS,
        sp.maxCellProb,
        sp.densityPerM2,
        sp.maxMatCover,
        clump,
        singleProvCover,
        activeCountArg,
      );
      const survF64 = kernel.survF64;
      const survU32 = kernel.survU32;
      if (canUsePass2Batch) {
        for (let k = 0; k < survCount; k++) {
          const fOff = k * 6;
          const uOff = k * 12;
          const cellIdx = survU32[uOff + 10] as number;
          const idx = preCount++;
          candDs[idx] = survF64[fOff] as number;
          candDu[idx] = survF64[fOff + 1] as number;
          candSpecies[idx] = spIndex;
          candRank[idx] = survU32[uOff + 11] as number;
          candCell[idx] = cellIdx;
          preUAccept[idx] = survF64[fOff + 2] as number;
          preWeight[idx] = survF64[fOff + 3] as number;
          preCover[idx] = survF64[fOff + 4] as number;
          preCellLo[idx] = (baseCellLo + (cellIdx & 63)) | 0;
        }
      } else {
        for (let k = 0; k < survCount; k++) {
          const fOff = k * 6;
          const uOff = k * 12;
          const ds = survF64[fOff] as number;
          const du = survF64[fOff + 1] as number;
          const uAccept = survF64[fOff + 2] as number;
          const wVal = survF64[fOff + 3] as number;
          const cVal = survF64[fOff + 4] as number;
          const cellIdx = survU32[uOff + 10] as number;
          const rank = survU32[uOff + 11] as number;
          const cx = cellIdx & 63;
          const subTileS = cx >> 4;
          const u = uTileMin + du;
          const uNorm = u * invHalfW;

          const idx = preCount++;
          candDs[idx] = ds;
          candDu[idx] = du;
          candSpecies[idx] = spIndex;
          candRank[idx] = rank;
          candCell[idx] = cellIdx;
          orderIdx[idx] = idx;
          preNTs0[idx] = baseTs0 + subTileS;
          preNS[idx] = ds - subTileS * TILE_BASE_M;
          preU[idx] = u;
          preUAbs[idx] = uNorm < 0 ? -uNorm : uNorm;
          preUAccept[idx] = uAccept;
          preWeight[idx] = wVal;
          preCover[idx] = cVal;
          preCellLo[idx] = (baseCellLo + cx) | 0;
          preCellHi[idx] = baseCellHi;
        }
      }
      continue;
    }

    for (let cy = cyStart; cy < cyEnd; cy++) {
      const cellU = baseCellU + cy;
      const rowBase = cy * PLANT_CELLS_PER_TILE;
      for (let cx = 0; cx < PLANT_CELLS_PER_TILE; cx++) {
        const cellLo = (baseCellLo + cx) | 0;

        const hAccept = hash2(acceptSeedEff, cellLo, cellU) >>> 0;
        if (hAccept >= pMaxU32) continue;
        const uAccept = toUnit(hAccept);

        const hPos = hash2(cellSeedEff, cellLo, cellU);
        const dx = CELL_MARGIN_M + (hPos & 0xffff) * INV_65536 * CELL_JITTER_SPAN_M;
        const dy = CELL_MARGIN_M + (hPos >>> 16) * INV_65536 * CELL_JITTER_SPAN_M;
        // Round to Float32 before evaluating terrain so callers reading `instances` get
        // bit-identical coordinates for heightAt, materialAt and slope checks.
        const ds = Math.fround(cx * PLANT_CELL_SIZE_M + dx);
        const du = Math.fround(cy * PLANT_CELL_SIZE_M + dy);
        const u = uTileMin + du;
        const uNorm = u * invHalfW;
        const uAbs = uNorm < 0 ? -uNorm : uNorm;
        if (uAbs > 1) continue;

        const subTileS = cx >> 4;
        const nTs0 = baseTs0 + subTileS;
        const nS = ds - subTileS * TILE_BASE_M;
        if (
          evalCellPreTerrain(
            ctx,
            pctx,
            sp,
            nTs0,
            nS,
            u,
            uNorm,
            uAccept,
            preFactorsScratch,
            bounds,
          ) === 0
        ) {
          continue;
        }

        const rank = hash3(placeSeedEff, cellLo, cellU, spIndex) >>> 0;

        const idx = preCount++;
        candDs[idx] = ds;
        candDu[idx] = du;
        candSpecies[idx] = spIndex;
        candRank[idx] = rank;
        candCell[idx] = rowBase + cx;
        orderIdx[idx] = idx;
        preNTs0[idx] = nTs0;
        preNS[idx] = nS;
        preU[idx] = u;
        preUAbs[idx] = uAbs;
        preUAccept[idx] = uAccept;
        preWeight[idx] = preFactorsScratch[0] as number;
        preCover[idx] = preFactorsScratch[1] as number;
        preCellLo[idx] = cellLo;
        preCellHi[idx] = baseCellHi;
      }
    }
  }

  if (preCount === 0) {
    return {
      key: canonicalKey,
      ringKey: ctx.ringKey,
      count: 0,
      instances: new Float32Array(0),
    };
  }

  // Gather river/lake carve contributors once for the entire 256 m tile (+1 m border for
  // central-difference slopes) so rank-sorted Pass 2 never thrashes carvePoint's 64 m block cache.
  // Non-default pluggable world generators bypass ring-v1 river carving and evaluate their own
  // `heightAt` / `materialAt` directly inside `evalCellTerrainProb`.
  try {
    if (customGen === null) {
      const tileSMin = baseTs0 * TILE_BASE_M - 1;
      const tileSMax = baseTs0 * TILE_BASE_M + PLANT_TILE_EDGE_M + 1;
      gatherRegion(
        ctx,
        baseTs0 * TILE_BASE_M + PLANT_TILE_EDGE_M * 0.5,
        PLANT_TILE_EDGE_M * 0.5 + 1,
        uTileMin - 1,
        uTileMax + 1,
        tileCarveSet,
      );
      prepareTileCarveFast(
        ctx,
        tileCarveSet,
        tileSMin,
        tileSMax,
        uTileMin - 1,
        uTileMax + 1,
        tileCarveFast,
      );

      if (canUsePass2Batch) {
        let rankOrder: Int32Array | null = null;
        if (preCount > PASS2_BATCH_CHUNK_CAP) {
          if (pass2 && preCount <= MAX_LIFE_PASS2_CANDIDATES) {
            pass2.candRankU32.set(candRank.subarray(0, preCount));
            pass2.candSpI32.set(candSpecies.subarray(0, preCount));
            pass2.candCellU16.set(candCell.subarray(0, preCount));
            pass2.sortCandidates(preCount);
            rankOrder = pass2.orderI32;
          } else {
            for (let i = 0; i < preCount; i++) orderIdx[i] = i;
            sortOrder(orderIdx, preCount);
            rankOrder = orderIdx;
          }
        }
        const batchRes = runPass2BatchWasm({
          ctx,
          pctx,
          bounds,
          carveSet: tileCarveSet,
          carveFast: tileCarveFast,
          baseTs0,
          uTileMin,
          uTileMax,
          baseCellHi,
          baseCellU,
          optionBBandPairs,
          preCount,
          rankOrder,
          candDs,
          candDu,
          candSpecies,
          candRank,
          candCell,
          preUAccept,
          preWeight,
          preCover,
          preCellLo,
        });
        if (batchRes !== null) {
          return {
            key: canonicalKey,
            ringKey: ctx.ringKey,
            count: batchRes.count,
            instances: batchRes.instances,
          };
        }
      }
    }

    // Sort by ascending rank BEFORE terrain evaluation so same-cell suppression never lets a
    // higher-rank candidate evict an already-accepted lower-rank tree or run heightAt past cap/block.
    if (pass2 && preCount <= MAX_LIFE_PASS2_CANDIDATES) {
      ensureLifePass2RingParams(ctx, pass2);
      pass2.candRankU32.set(candRank.subarray(0, preCount));
      pass2.candSpI32.set(candSpecies.subarray(0, preCount));
      pass2.candCellU16.set(candCell.subarray(0, preCount));
      pass2.candDsF32.set(candDs.subarray(0, preCount));
      pass2.candDuF32.set(candDu.subarray(0, preCount));
      pass2.sortCandidates(preCount);
      pass2.resetCellHeads();

      const ord = pass2.orderI32;
      let acceptedCount = 0;
      for (let k = 0; k < preCount; k++) {
        if (acceptedCount >= PLANT_TILE_CAP) break;
        const idx = ord[k] as number;
        const cellIdx = candCell[idx] as number;
        const ds = candDs[idx] as number;
        const du = candDu[idx] as number;
        if (pass2.isBlockedInCell(cellIdx, ds, du) !== 0) continue;
        if (optionBBandPairs > 0) {
          let sNormCand = (baseTs0 + ds / TILE_BASE_M) * ctx.invTilesAround0;
          if (sNormCand >= 1) sNormCand = 0;
          if (isOptionBPhaseInWindow(sNormCand, optionBBandPairs)) continue;
        }

        const sp = pctx.species[candSpecies[idx] as number] as CompiledPlantSpecies;
        const h = evalCellTerrainProb(
          ctx,
          sp,
          preNTs0[idx] as number,
          preNS[idx] as number,
          preU[idx] as number,
          preUAbs[idx] as number,
          preUAccept[idx] as number,
          preWeight[idx] as number,
          preCover[idx] as number,
          tileCarveSet,
          bounds,
          kernel,
          tileCarveFast,
          pass2,
        );
        if (!(h > ctx.waterLevelM)) continue;
        const cellHi = preCellHi[idx] as number;
        const attrSeedEff =
          cellHi === 0 ? sp.attrSeed : (sp.attrSeed ^ Math.imul(cellHi, HI_S_ATTR_MUL)) | 0;
        acceptedCount = pass2.emitInstance(
          idx,
          cellIdx,
          h,
          attrSeedEff,
          preCellLo[idx] as number,
          baseCellU + (cellIdx >> 6),
        );
      }

      return {
        key: canonicalKey,
        ringKey: ctx.ringKey,
        count: acceptedCount,
        instances: pass2.outInstancesF32.slice(0, acceptedCount * PLANT_INSTANCE_FLOATS),
      };
    }

    cellHead.fill(-1);
    if (preCount > 1) sortOrder(orderIdx, preCount);

    let acceptedCount = 0;
    for (let k = 0; k < preCount; k++) {
      if (acceptedCount >= PLANT_TILE_CAP) break;
      const idx = orderIdx[k] as number;
      const dsCand = candDs[idx] as number;
      if (isBlockedInCell(idx, dsCand, candDu[idx] as number)) continue;
      if (optionBBandPairs > 0) {
        let sNormCand = (baseTs0 + dsCand / TILE_BASE_M) * ctx.invTilesAround0;
        if (sNormCand >= 1) sNormCand = 0;
        if (isOptionBPhaseInWindow(sNormCand, optionBBandPairs)) continue;
      }

      const sp = pctx.species[candSpecies[idx] as number] as CompiledPlantSpecies;
      const h = evalCellTerrainProb(
        ctx,
        sp,
        preNTs0[idx] as number,
        preNS[idx] as number,
        preU[idx] as number,
        preUAbs[idx] as number,
        preUAccept[idx] as number,
        preWeight[idx] as number,
        preCover[idx] as number,
        tileCarveSet,
        bounds,
        kernel,
        tileCarveFast,
        pass2,
      );
      if (!(h > ctx.waterLevelM)) continue;
      emitInstance(idx, sp, h, baseCellU, acceptedCount++);
    }

    return {
      key: canonicalKey,
      ringKey: ctx.ringKey,
      count: acceptedCount,
      instances: outBuf.slice(0, acceptedCount * PLANT_INSTANCE_FLOATS),
    };
  } finally {
    clearCarveSet(tileCarveSet);
    tileCarveFast.block = null;
    tileCarveFast.blockB = null;
  }
}
