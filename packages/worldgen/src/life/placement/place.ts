// Deterministic level-2 (256 m) tree placement (task `worldgen-plants`).
// Places trees inside 4 m jittered cells from `speciesDensity`, sorted by per-plant
// rank hash and capped at PLANT_TILE_CAP (4,096) keeping lowest ranks.
import { floorMod, TILE_BASE_M, type TileKey } from '@arcward/core';
import { hash2, hash3, toUnit } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
} from './contract.ts';
import {
  type CompiledPlantSpecies,
  createTileProvinceBounds,
  evalCellPreTerrain,
  evalCellTerrainProb,
  getPlantContext,
  PLANT_CELL_SIZE_M,
  PLANT_CELLS_PER_TILE,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  type TileProvinceBounds,
  updateTileProvinceBounds,
} from './density.ts';

const TWO_PI = 2 * Math.PI;
const INV_65536 = 1 / 65536;
const CELL_MARGIN_M = 0.25; // keeps >= 0.5 m spacing across every cell/tile edge (and wrap seam)
const CELL_JITTER_SPAN_M = PLANT_CELL_SIZE_M - 2 * CELL_MARGIN_M; // 3.5 m
const MIN_SAME_CELL_DIST_SQ = 0.25; // 0.5 m^2

function clampU(u: number, halfW: number): number {
  if (u < -halfW) return -halfW;
  if (u > halfW) return halfW;
  return u;
}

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
let candH = new Float32Array(scratchCap);
let candYaw = new Float32Array(scratchCap);
let candScale = new Float32Array(scratchCap);
let candSpecies = new Int32Array(scratchCap);
let candVariant = new Uint8Array(scratchCap);
let candTint = new Float32Array(scratchCap);
let candRank = new Uint32Array(scratchCap);
let candCell = new Uint16Array(scratchCap);
let candAlive = new Uint8Array(scratchCap);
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
const preFactorsScratch = new Float64Array(2);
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
  const growU8 = (src: Uint8Array) => {
    const dst = new Uint8Array(nextCap);
    dst.set(src);
    return dst;
  };
  candDs = growF32(candDs);
  candDu = growF32(candDu);
  candH = growF32(candH);
  candYaw = growF32(candYaw);
  candScale = growF32(candScale);
  candSpecies = growI32(candSpecies);
  candVariant = growU8(candVariant);
  candTint = growF32(candTint);
  candRank = growU32(candRank);
  candCell = growU16(candCell);
  candAlive = growU8(candAlive);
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

/**
 * Place all trees inside a 256 m × 256 m tile (`level === PLANT_TILE_LEVEL`),
 * sorted by per-plant rank hash and capped at `PLANT_TILE_CAP` (4,096).
 */
export function placePlants(ctx: RingContext, key: TileKey): PlantTile {
  if (key.level !== PLANT_TILE_LEVEL) {
    throw new RangeError(
      `placePlants: tile level must be ${PLANT_TILE_LEVEL} (256 m), got ${key.level}`,
    );
  }
  const tilesAround2 = ctx.tilesAround0 >>> 2;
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
  const baseCellS = wrappedTs * PLANT_CELLS_PER_TILE;
  const baseCellU = key.tu * PLANT_CELLS_PER_TILE;
  const invHalfW = ctx.invHalfWidthM;
  const halfW = ctx.halfWidthM;

  // Skip species absent from all 5 tile sample province blends and compute tight per-species pMax.
  const bounds = getTileBounds(ctx);
  updateTileProvinceBounds(
    ctx,
    pctx,
    baseTs0 + 2,
    0,
    clampU(uTileMin + PLANT_TILE_EDGE_M * 0.5, halfW),
    bounds,
  );
  const nProv = ctx.provinceStyles.length;
  const provMask = bounds.mask;
  const singleHi = baseCellS + PLANT_CELLS_PER_TILE - 1 < 0x1_0000_0000;

  ensureScratch(CELL_COUNT * Math.max(1, pctx.treeIndices.length));
  cellHead.fill(-1);

  // Pass 1: collect pre-terrain surviving candidates across active species so coverSeed & clumpSeed
  // never thrash against terrain heightAt seeds in @arcward/noise's 4-slot seed cache.
  let preCount = 0;

  for (let sIdx = 0; sIdx < pctx.treeIndices.length; sIdx++) {
    const spIndex = pctx.treeIndices[sIdx] as number;
    const sp = pctx.species[spIndex] as CompiledPlantSpecies;

    let provMatch = false;
    for (let p = 0; p < nProv; p++) {
      if (provMask[p] !== 0 && sp.allowedProv[p] !== 0) {
        provMatch = true;
        break;
      }
    }
    if (!provMatch) continue;

    let spMaxProvW = 0;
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
    const pMax = sp.maxCellProb * spMaxProvW * bounds.maxProvCover;
    if (pMax <= 0) continue;

    for (let cy = 0; cy < PLANT_CELLS_PER_TILE; cy++) {
      const cellU = baseCellU + cy;
      const uOrigin = key.tu * PLANT_TILE_EDGE_M + cy * PLANT_CELL_SIZE_M;
      // Quick row band bounds check against [-halfW, +halfW].
      if (uOrigin + PLANT_CELL_SIZE_M < -halfW || uOrigin > halfW) continue;

      const rowBase = cy * PLANT_CELLS_PER_TILE;
      for (let cx = 0; cx < PLANT_CELLS_PER_TILE; cx++) {
        const cellS = baseCellS + cx;
        const cellLo = cellS | 0;
        const cellHi = singleHi ? 0 : Math.floor(cellS / 0x1_0000_0000) | 0;
        const cellSeedEff =
          cellHi === 0 ? sp.cellSeed : (sp.cellSeed ^ Math.imul(cellHi, HI_S_CELL_MUL)) | 0;

        const hAccept = hash2(cellSeedEff ^ ACCEPT_SALT, cellLo, cellU);
        const uAccept = toUnit(hAccept);
        if (uAccept >= pMax) continue;

        const hPos = hash2(cellSeedEff, cellLo, cellU);
        const dx = CELL_MARGIN_M + (hPos & 0xffff) * INV_65536 * CELL_JITTER_SPAN_M;
        const dy = CELL_MARGIN_M + (hPos >>> 16) * INV_65536 * CELL_JITTER_SPAN_M;
        // Round to Float32 before evaluating terrain so callers reading `instances` get
        // bit-identical coordinates for heightAt, materialAt and slope checks.
        const ds = Math.fround(cx * PLANT_CELL_SIZE_M + dx);
        const du = Math.fround(cy * PLANT_CELL_SIZE_M + dy);
        const u = key.tu * PLANT_TILE_EDGE_M + du;
        const uNorm = u * invHalfW;
        const uAbs = uNorm < 0 ? -uNorm : uNorm;
        if (uAbs > 1) continue;

        const subTileS = cx >> 4;
        const nTs0 = baseTs0 + subTileS;
        const nS = ds - subTileS * TILE_BASE_M;
        if (
          evalCellPreTerrain(ctx, pctx, sp, nTs0, nS, u, uNorm, uAccept, preFactorsScratch) === 0
        ) {
          continue;
        }

        const idx = preCount++;
        candDs[idx] = ds;
        candDu[idx] = du;
        candSpecies[idx] = spIndex;
        candCell[idx] = rowBase + cx;
        candAlive[idx] = 0;
        preNTs0[idx] = nTs0;
        preNS[idx] = nS;
        preU[idx] = u;
        preUAbs[idx] = uAbs;
        preUAccept[idx] = uAccept;
        preWeight[idx] = preFactorsScratch[0] as number;
        preCover[idx] = preFactorsScratch[1] as number;
        preCellLo[idx] = cellLo;
        preCellHi[idx] = cellHi;
      }
    }
  }

  // Pass 2: batched terrain queries + slope evaluation + same-cell overlap suppression.
  for (let idx = 0; idx < preCount; idx++) {
    const spIndex = candSpecies[idx] as number;
    const sp = pctx.species[spIndex] as CompiledPlantSpecies;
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
    );
    if (!(h > ctx.waterLevelM)) continue;

    const cellLo = preCellLo[idx] as number;
    const cellHi = preCellHi[idx] as number;
    const cellU = baseCellU + ((candCell[idx] as number) >> 6);
    const attrSeedEff =
      cellHi === 0 ? sp.attrSeed : (sp.attrSeed ^ Math.imul(cellHi, HI_S_ATTR_MUL)) | 0;
    const hAttr1 = hash2(attrSeedEff, cellLo, cellU);
    const hAttr2 = hash2(attrSeedEff ^ ATTR2_SALT, cellLo, cellU);
    const placeSeedEff =
      cellHi === 0 ? pctx.placeSeed : (pctx.placeSeed ^ Math.imul(cellHi, HI_S_RANK_MUL)) | 0;
    const rank = hash3(placeSeedEff, cellLo, cellU, spIndex) >>> 0;

    const ds = candDs[idx] as number;
    const du = candDu[idx] as number;
    const cellIdx = candCell[idx] as number;

    // Suppress overlapping trunks (< 0.5 m) inside the same 4 m cell, keeping lower rank.
    let blocked = false;
    let existing = cellHead[cellIdx] as number;
    while (existing !== -1) {
      if (candAlive[existing] === 1) {
        const dds = ds - (candDs[existing] as number);
        const ddu = du - (candDu[existing] as number);
        if (dds * dds + ddu * ddu < MIN_SAME_CELL_DIST_SQ) {
          const er = candRank[existing] as number;
          const es = candSpecies[existing] as number;
          if (rank < er || (rank === er && spIndex < es)) {
            candAlive[existing] = 0;
          } else {
            blocked = true;
            break;
          }
        }
      }
      existing = candNext[existing] as number;
    }
    if (blocked) continue;

    candH[idx] = h;
    candYaw[idx] = (hAttr1 & 0xffff) * INV_65536 * TWO_PI;
    candScale[idx] = 0.75 + (hAttr1 >>> 16) * INV_65536 * 0.5;
    candVariant[idx] = (hAttr2 >>> 30) & 3;
    candTint[idx] = (hAttr2 & 0xffff) * INV_65536;
    candRank[idx] = rank;
    candAlive[idx] = 1;
    candNext[idx] = cellHead[cellIdx] as number;
    cellHead[cellIdx] = idx;
  }

  let activeCount = 0;
  for (let i = 0; i < preCount; i++) {
    if (candAlive[i] === 1) orderIdx[activeCount++] = i;
  }

  if (activeCount > 1) sortOrder(orderIdx, activeCount);

  const count = Math.min(activeCount, PLANT_TILE_CAP);
  const instances = new Float32Array(count * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < count; i++) {
    const c = orderIdx[i] as number;
    const base = i * PLANT_INSTANCE_FLOATS;
    instances[base + PLANT_FIELD.ds] = candDs[c] as number;
    instances[base + PLANT_FIELD.du] = candDu[c] as number;
    instances[base + PLANT_FIELD.h] = candH[c] as number;
    instances[base + PLANT_FIELD.yaw] = candYaw[c] as number;
    instances[base + PLANT_FIELD.scale] = candScale[c] as number;
    instances[base + PLANT_FIELD.species] = candSpecies[c] as number;
    instances[base + PLANT_FIELD.variant] = candVariant[c] as number;
    instances[base + PLANT_FIELD.tint] = candTint[c] as number;
  }

  return {
    key: canonicalKey,
    ringKey: ctx.ringKey,
    count,
    instances,
  };
}
