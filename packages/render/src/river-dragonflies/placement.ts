// Deterministic sunlit wetland & riverbank iridescent dragonfly darter placement
// (`?flags=river-dragonflies`, order 386 = PASS_ORDER.clouds + 76).
// Wrap-safe 16 m riverbank grid (`~105 m` radius) with warm-frame `0`-probe cell & AGL caches,
// zero per-frame heap allocations, shoreline/wetland margin detection (`-2.5 m <= h <= +3.5 m`
// with adjacent water & emergent bank, hovering `0.3-4.5 m` above sunlit shallows & reeds),
// celebrating `braided-delta-v1`, `karst-towers-v1`, `cloud-forest-v1`, `terraced-garden-v1`,
// and lush Ringworld/O'Neill river margins; strictly excluding deep open ocean, dry uplands
// (`h > 3.5 m`), barren/arid/glacial biomes (`glacial-icecap-v1`, `desert-dunes-v1`,
// `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`), frigid stars (`luminositySun < 0.25`),
// night (`sunElevRad < 0.08`), airless (`<= 0.02`), wrecked, high altitude (`AGL > 38 m`), and
// O'Neill Option B glass window strips (even `6` & odd `3` bands, `1.5%` margin checked at cell
// center, dragonfly anchor & dart excursion).
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createRiverDragonfliesWasmViews,
  isRiverDragonfliesTsFallbackForced,
  RD_F64_ACTUAL_CELL_S,
  RD_F64_CELL_M,
  RD_F64_CIRC_M,
  RD_F64_INV_TWO_STEP,
  RD_F64_SPAWN_THRESH,
  RD_F64_U_LIMIT,
  RD_I32_CAM_CELL_S,
  RD_I32_CAM_CELL_U,
  RD_I32_CELLS_AROUND,
  RD_I32_MAX_PER_CELL,
  RD_I32_PAIRS,
  RD_I32_SEED_HI,
  RD_I32_SEED_LO,
  RD_PROP_DART_DIR_S,
  RD_PROP_DART_DIR_U,
  RD_PROP_DART_FREQ_HZ,
  RD_PROP_DART_SPAN,
  RD_PROP_HOVER_H,
  RD_PROP_PALETTE_MIX,
  RD_PROP_PHASE,
  RD_PROP_WINGSPAN,
  RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES,
  RIVER_DRAGONFLIES_WASM_MAX_INSTANCES,
  RIVER_DRAGONFLIES_WASM_MAX_RECORDS,
  RIVER_DRAGONFLIES_WASM_PROP_F64S,
  type RiverDragonfliesWasmViews,
} from './wasm/runtime.ts';

/** Feature flag gating sunlit wetland & riverbank iridescent dragonfly darters. */
export const RIVER_DRAGONFLIES_FLAG = 'river-dragonflies';

/** Pass order (386): strictly after sea-smoke (385), well before post (400). */
export const RIVER_DRAGONFLIES_PASS_ORDER = PASS_ORDER.clouds + 76;

/** Maximum concurrent instanced river dragonflies drawn in 1 single instanced draw call. */
export const RIVER_DRAGONFLIES_MAX_INSTANCES = 144;

/** Quality-tier instance caps (`low` / `high`). */
export const RIVER_DRAGONFLIES_CAPS = {
  low: 64,
  high: RIVER_DRAGONFLIES_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const RIVER_DRAGONFLIES_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const RIVER_DRAGONFLIES_INSTANCE_BYTES = RIVER_DRAGONFLIES_INSTANCE_FLOATS * 4;

/** Wrap-safe riverbank probe cell size (metres). */
export const RIVER_DRAGONFLIES_CELL_M = 16;

/** Half-width of local cell window around camera (`±7` cells = `~112 m` radius). */
export const RIVER_DRAGONFLIES_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible dragonfly darters (metres). */
export const RIVER_DRAGONFLIES_MAX_RADIUS_M = 105;

/** Shallow shoreline & emergent riverbank elevation band (metres relative to sea level). */
export const RIVER_DRAGONFLIES_MIN_H_M = -2.5;
export const RIVER_DRAGONFLIES_MAX_H_M = 3.5;

/** Maximum camera height above ground/water level (AGL, metres) before fast-skip with 0 draws. */
export const RIVER_DRAGONFLIES_MAX_AGL_M = 38;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const RIVER_DRAGONFLIES_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const RIVER_DRAGONFLIES_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const RIVER_DRAGONFLIES_FROZEN_TIME_S = 12.4;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Barren, frozen, arid, or volcanic generators strictly excluded with 0 draws. */
const BARREN_BIOME_GENERATORS = new Set<string>([
  'glacial-icecap-v1',
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

/** Wetland & riverbank generators celebrated with denser dragonfly darter patrols. */
const WETLAND_RICH_GENERATORS = new Set<string>([
  'braided-delta-v1',
  'karst-towers-v1',
  'cloud-forest-v1',
  'terraced-garden-v1',
  'oneill-banded-v1',
  'ring-v1',
]);

export type RiverDragonfliesSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'barren-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-riverbanks'
  | 'zero-viewport';

export interface RiverDragonfliesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: RiverDragonfliesSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type RiverDragonfliesHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default terrain/water height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultRiverDragonfliesHeightSampler(
  ring: RingSpec,
  absS: number,
  u: number,
): number {
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const sOff = absS - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOff, u, 0);
}

const MASK64 = (1n << 64n) - 1n;

function mix64(x: bigint): bigint {
  let z = (x + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function u01(h: bigint): number {
  return Number((h >> 11n) & 0x1fffffffffffffn) / 9007199254740992;
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let d = floorMod(toS - fromS, circumferenceM);
  if (d > 0.5 * circumferenceM) d -= circumferenceM;
  return d;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps' && bands >= 2`).
 * Handles both even (`bands: 6`) and odd (`bands: 3`) band counts cleanly via `windowBandPairCount`.
 */
export function isRiverDragonfliesInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}

/**
 * Evaluates static world-level skip reason before any terrain sampling or GPU buffer work.
 */
export function riverDragonfliesStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): RiverDragonfliesSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density ?? 1;
  if (airDensity <= RIVER_DRAGONFLIES_MIN_AIR_DENSITY) return 'airless';
  const generatorId = ring.generator ?? '';
  if (BARREN_BIOME_GENERATORS.has(generatorId)) return 'barren-biome';
  const lum = ring.star?.luminositySun ?? 1;
  if (lum < RIVER_DRAGONFLIES_MIN_LUMINOSITY_SUN) return 'barren-biome';
  return 'none';
}

export interface RiverDragonflyRecord {
  /** Absolute circumferential coordinate (m). */
  absS: number;
  /** Cross-ring coordinate (m). */
  u: number;
  /** Hover elevation above sea level (m, strictly 0.3..4.5 m above local bank/water). */
  hoverHM: number;
  /** Piecewise dart span distance along riverbank (m). */
  dartSpanM: number;
  /** Unit dart direction along the sunlit shoreline/channel. */
  dartDirS: number;
  dartDirU: number;
  /** Dragonfly wingspan (m). */
  wingspanM: number;
  /** Normalized cycle phase [0, 1). */
  phase: number;
  /** Hover-and-dart cycle frequency (Hz, ~0.26..0.42 Hz). */
  dartFreqHz: number;
  /** Iridescent palette blend: 0 = metallic emerald-teal, 1 = electric cobalt-blue. */
  paletteMix: number;
}

const MAX_CACHED_DRAGONFLIES = RIVER_DRAGONFLIES_MAX_INSTANCES * 2;

export interface RiverDragonfliesScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached dragonfly records for warm-frame 0-probe packing. */
  readonly records: RiverDragonflyRecord[];
  /** Number of valid cached dragonfly records. */
  recordCount: number;
  /** Last ring/world fingerprint for cache invalidation. */
  cacheKey: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Last cached camera ground/water height (m) for warm-frame 0-probe AGL checks. */
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local riverbank cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  /** WASM linear-memory / TS-fallback buffer views. */
  readonly wasmViews: RiverDragonfliesWasmViews;
  /** Preallocated return slot so packRiverDragonfliesInto performs 0 heap allocations. */
  readonly result: PackRiverDragonfliesResult;
  cacheSeed: bigint | number;
  cacheCirc: number;
  cacheWidth: number;
  cacheEnds: string;
  cacheBands: number;
  cacheGen: string;
  cacheCond: string;
  cacheGroundSeed: bigint | number;
  cacheGroundCirc: number;
  cacheGroundWidth: number;
  cacheGroundEnds: string;
  cacheGroundBands: number;
  cacheGroundGen: string;
  cacheGroundCond: string;
}

function isWindowStripByPairs(circM: number, pairs: number, absSM: number): boolean {
  if (pairs <= 0 || !Number.isFinite(circM) || circM <= 0) return false;
  const sNorm = floorMod(absSM, circM) / circM;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  const checkStrip = (sn: number): boolean => {
    const f = floorMod(sn, 1);
    const p = floorMod(f * pairs, 1);
    return p >= 0.5;
  };
  return (
    checkStrip(sNorm) ||
    checkStrip(floorMod(sNorm - margin, 1)) ||
    checkStrip(floorMod(sNorm + margin, 1))
  );
}

function cosSmall(x: number): number {
  const x2 = x * x;
  return (
    1.0 +
    x2 *
      (-0.5 +
        x2 *
          (0.041666666666666664 +
            x2 *
              (-0.001388888888888889 + x2 * (0.0000248015873015873 + x2 * -2.755731922398589e-7))))
  );
}

function sinSmall(x: number): number {
  const x2 = x * x;
  return (
    x *
    (1.0 +
      x2 *
        (-0.16666666666666666 +
          x2 *
            (0.008333333333333333 +
              x2 *
                (-0.0001984126984126984 +
                  x2 * (0.0000027557319223985893 + x2 * -2.505210838544172e-8)))))
  );
}

function prepDragonflyCellsTs(v: RiverDragonfliesWasmViews): number {
  const iv = v.cfgI32;
  const fv = v.cfgF64;
  const cellsAround = iv[RD_I32_CELLS_AROUND] ?? 0;
  const camCellS = iv[RD_I32_CAM_CELL_S] ?? 0;
  const camCellU = iv[RD_I32_CAM_CELL_U] ?? 0;
  const seedLo = BigInt((iv[RD_I32_SEED_LO] ?? 0) >>> 0);
  const seedHi = BigInt((iv[RD_I32_SEED_HI] ?? 0) >>> 0);
  const pairs = iv[RD_I32_PAIRS] ?? 0;
  const maxPerCell = iv[RD_I32_MAX_PER_CELL] ?? 0;

  const actualCellS = fv[RD_F64_ACTUAL_CELL_S] ?? 0;
  const cellM = fv[RD_F64_CELL_M] ?? 0;
  const circM = fv[RD_F64_CIRC_M] ?? 0;
  const uLimit = fv[RD_F64_U_LIMIT] ?? 0;
  const spawnThreshold = fv[RD_F64_SPAWN_THRESH] ?? 0;

  if (
    cellsAround <= 0 ||
    maxPerCell < 2 ||
    !Number.isFinite(actualCellS) ||
    actualCellS <= 0 ||
    !Number.isFinite(cellM) ||
    cellM <= 0 ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }

  const seed64 = seedLo | (seedHi << 32n);
  const seedBig = (seed64 * 0x5851f42d4c957f2dn) & MASK64;
  const r = RIVER_DRAGONFLIES_CELL_RADIUS;
  let candCount = 0;

  for (let ringDist = 0; ringDist <= r; ringDist++) {
    for (let dcu = -ringDist; dcu <= ringDist; dcu++) {
      for (let dcs = -ringDist; dcs <= ringDist; dcs++) {
        if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
        if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;
        if (candCount >= RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES) continue;

        const cu = camCellU + dcu;
        const cellCenterU = (cu + 0.5) * cellM;
        if (Math.abs(cellCenterU) > uLimit) continue;

        const cs = floorMod(camCellS + dcs, cellsAround);
        const cellCenterS = (cs + 0.5) * actualCellS;
        if (isWindowStripByPairs(circM, pairs, cellCenterS)) continue;

        const hCell = mix64(
          seedBig ^
            (BigInt(cs) * 0x9e3779b185ebca87n) ^
            (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
        );
        if (u01(hCell) > spawnThreshold) continue;

        v.candCellS[candCount] = cellCenterS;
        v.candCellU[candCount] = cellCenterU;
        v.candHCell[candCount] = hCell;
        v.candCountIn[candCount] = 2 + Math.floor(u01(mix64(hCell ^ 0x41n)) * (maxPerCell - 1));
        candCount++;
      }
    }
  }
  return candCount;
}

function evalDragonflyCellTs(
  v: RiverDragonfliesWasmViews,
  candIdx: number,
  hC: number,
  hSP: number,
  hSM: number,
  hUP: number,
  hUM: number,
  recordCount: number,
): number {
  let count = Math.max(0, Math.min(recordCount, RIVER_DRAGONFLIES_WASM_MAX_RECORDS));
  if (count >= RIVER_DRAGONFLIES_WASM_MAX_RECORDS) return RIVER_DRAGONFLIES_WASM_MAX_RECORDS;
  if (candIdx < 0 || candIdx >= RIVER_DRAGONFLIES_WASM_MAX_CANDIDATES) return count;

  if (!Number.isFinite(hC) || hC < RIVER_DRAGONFLIES_MIN_H_M || hC > RIVER_DRAGONFLIES_MAX_H_M) {
    return count;
  }
  if (
    !Number.isFinite(hSP) ||
    !Number.isFinite(hSM) ||
    !Number.isFinite(hUP) ||
    !Number.isFinite(hUM)
  ) {
    return count;
  }

  const minH = Math.min(hC, hSP, hSM, hUP, hUM);
  const maxH = Math.max(hC, hSP, hSM, hUP, hUM);
  if (minH > 0.35 || maxH < 0.0) return count;

  const pairs = v.cfgI32[RD_I32_PAIRS] ?? 0;
  const actualCellS = v.cfgF64[RD_F64_ACTUAL_CELL_S] ?? 0;
  const cellM = v.cfgF64[RD_F64_CELL_M] ?? 0;
  const circM = v.cfgF64[RD_F64_CIRC_M] ?? 0;
  const uLimit = v.cfgF64[RD_F64_U_LIMIT] ?? 0;
  const invTwoStep = v.cfgF64[RD_F64_INV_TWO_STEP] ?? 0;
  if (!Number.isFinite(circM) || circM <= 0) return count;

  const cellCenterS = v.candCellS[candIdx] ?? 0;
  const cellCenterU = v.candCellU[candIdx] ?? 0;
  const hCell = v.candHCell[candIdx] ?? 0n;
  const countIn = v.candCountIn[candIdx] ?? 0;
  if (countIn <= 0) return count;

  const gradS = (hSP - hSM) * invTwoStep;
  const gradU = (hUP - hUM) * invTwoStep;
  const hi = Math.max(Math.abs(gradS), Math.abs(gradU));
  const gradLen =
    hi > 1e150
      ? hi * Math.sqrt((gradS / hi) * (gradS / hi) + (gradU / hi) * (gradU / hi))
      : Math.sqrt(gradS * gradS + gradU * gradU);
  const baseTanS = gradLen > 1e-4 ? -gradU / gradLen : 1;
  const baseTanU = gradLen > 1e-4 ? gradS / gradLen : 0;
  const surfaceBase = Math.max(0, hC);

  for (let b = 0; b < countIn && count < RIVER_DRAGONFLIES_WASM_MAX_RECORDS; b++) {
    const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
    const offS = (u01(mix64(hB ^ 0x01n)) - 0.5) * actualCellS * 0.78;
    const offU = (u01(mix64(hB ^ 0x02n)) - 0.5) * cellM * 0.78;
    const bugS = floorMod(cellCenterS + offS, circM);
    const bugU = cellCenterU + offU;
    if (Math.abs(bugU) > uLimit) continue;

    const dartSpan = 2.0 + u01(mix64(hB ^ 0x03n)) * 3.2;
    if (
      isWindowStripByPairs(circM, pairs, bugS) ||
      isWindowStripByPairs(circM, pairs, floorMod(bugS + dartSpan, circM)) ||
      isWindowStripByPairs(circM, pairs, floorMod(bugS - dartSpan, circM))
    ) {
      continue;
    }

    const jitterAng = (u01(mix64(hB ^ 0x04n)) - 0.5) * 0.9;
    const ca = cosSmall(jitterAng);
    const sa = sinSmall(jitterAng);
    const dirS = baseTanS * ca - baseTanU * sa;
    const dirU = baseTanS * sa + baseTanU * ca;
    const liftM = 0.45 + u01(mix64(hB ^ 0x05n)) * 3.75;

    v.recAbsS[count] = bugS;
    v.recU[count] = bugU;
    const pOff = count * RIVER_DRAGONFLIES_WASM_PROP_F64S;
    v.recProps[pOff + RD_PROP_HOVER_H] = surfaceBase + liftM;
    v.recProps[pOff + RD_PROP_DART_SPAN] = dartSpan;
    v.recProps[pOff + RD_PROP_DART_DIR_S] = dirS;
    v.recProps[pOff + RD_PROP_DART_DIR_U] = dirU;
    v.recProps[pOff + RD_PROP_WINGSPAN] = 0.24 + u01(mix64(hB ^ 0x06n)) * 0.14;
    v.recProps[pOff + RD_PROP_PHASE] = u01(mix64(hB ^ 0x07n));
    v.recProps[pOff + RD_PROP_DART_FREQ_HZ] = 0.26 + u01(mix64(hB ^ 0x08n)) * 0.16;
    v.recProps[pOff + RD_PROP_PALETTE_MIX] = u01(mix64(hB ^ 0x09n));
    count++;
  }
  return count;
}

function packDragonflyInstancesTs(
  v: RiverDragonfliesWasmViews,
  recordCount: number,
  camAbsS: number,
  camU: number,
  circM: number,
  cap: number,
  maxR: number,
): number {
  const safeCount = Math.max(0, Math.min(recordCount, RIVER_DRAGONFLIES_WASM_MAX_RECORDS));
  const safeCap = Math.max(0, Math.min(cap, RIVER_DRAGONFLIES_WASM_MAX_INSTANCES));
  if (
    safeCount <= 0 ||
    safeCap <= 0 ||
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camU)
  ) {
    return 0;
  }

  const maxRSq = maxR * maxR;
  let candidateCount = 0;
  const sortIdx = v.sortIdx;
  const sortDistSq = v.sortDistSq;

  for (let i = 0; i < safeCount; i++) {
    const absS = v.recAbsS[i] ?? 0;
    const u = v.recU[i] ?? 0;
    const ds = wrapDeltaS(camAbsS, absS, circM);
    const du = u - camU;
    const dSq = ds * ds + du * du;
    if (dSq > maxRSq) continue;
    sortIdx[candidateCount] = i;
    sortDistSq[candidateCount] = dSq;
    candidateCount++;
  }

  if (candidateCount === 0) return 0;

  const visibleCount = Math.min(candidateCount, safeCap);
  if (candidateCount > safeCap) {
    for (let i = 0; i < visibleCount; i++) {
      let best = i;
      let bestD = sortDistSq[i] ?? Number.POSITIVE_INFINITY;
      for (let j = i + 1; j < candidateCount; j++) {
        const d = sortDistSq[j] ?? Number.POSITIVE_INFINITY;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      if (best !== i) {
        const ti = sortIdx[i] ?? 0;
        sortIdx[i] = sortIdx[best] ?? 0;
        sortIdx[best] = ti;
        const td = sortDistSq[i] ?? 0;
        sortDistSq[i] = bestD;
        sortDistSq[best] = td;
      }
    }
  }

  const packed = v.packed;
  const recProps = v.recProps;
  for (let i = 0; i < visibleCount; i++) {
    const idx = sortIdx[i] ?? 0;
    const absS = v.recAbsS[idx] ?? 0;
    const u = v.recU[idx] ?? 0;
    const ds = wrapDeltaS(camAbsS, absS, circM);
    const du = u - camU;
    const dist = Math.sqrt(sortDistSq[i] ?? ds * ds + du * du);
    const nearFade = smoothstep(1.0, 4.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.65, maxR, dist);
    const distFade = nearFade * farFade;

    const pOff = idx * RIVER_DRAGONFLIES_WASM_PROP_F64S;
    const base = i * RIVER_DRAGONFLIES_INSTANCE_FLOATS;
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = recProps[pOff + RD_PROP_HOVER_H] ?? 0;
    packed[base + 3] = recProps[pOff + RD_PROP_DART_SPAN] ?? 0;
    packed[base + 4] = recProps[pOff + RD_PROP_DART_DIR_S] ?? 0;
    packed[base + 5] = recProps[pOff + RD_PROP_DART_DIR_U] ?? 0;
    packed[base + 6] = recProps[pOff + RD_PROP_WINGSPAN] ?? 0;
    packed[base + 7] = recProps[pOff + RD_PROP_PHASE] ?? 0;
    packed[base + 8] = recProps[pOff + RD_PROP_DART_FREQ_HZ] ?? 0;
    packed[base + 9] = recProps[pOff + RD_PROP_PALETTE_MIX] ?? 0;
    packed[base + 10] = distFade;
    packed[base + 11] = 0;
  }
  return visibleCount;
}

function syncRecordsPool(
  records: RiverDragonflyRecord[],
  v: RiverDragonfliesWasmViews,
  recordCount: number,
): void {
  const recAbsS = v.recAbsS;
  const recU = v.recU;
  const recProps = v.recProps;
  for (let i = 0; i < recordCount; i++) {
    const rec = records[i];
    if (!rec) break;
    const pOff = i * RIVER_DRAGONFLIES_WASM_PROP_F64S;
    rec.absS = recAbsS[i] ?? 0;
    rec.u = recU[i] ?? 0;
    rec.hoverHM = recProps[pOff + RD_PROP_HOVER_H] ?? 0;
    rec.dartSpanM = recProps[pOff + RD_PROP_DART_SPAN] ?? 0;
    rec.dartDirS = recProps[pOff + RD_PROP_DART_DIR_S] ?? 0;
    rec.dartDirU = recProps[pOff + RD_PROP_DART_DIR_U] ?? 0;
    rec.wingspanM = recProps[pOff + RD_PROP_WINGSPAN] ?? 0;
    rec.phase = recProps[pOff + RD_PROP_PHASE] ?? 0;
    rec.dartFreqHz = recProps[pOff + RD_PROP_DART_FREQ_HZ] ?? 0;
    rec.paletteMix = recProps[pOff + RD_PROP_PALETTE_MIX] ?? 0;
  }
}

export function createRiverDragonfliesScratch(): RiverDragonfliesScratch {
  const wasmViews = createRiverDragonfliesWasmViews();
  const records: RiverDragonflyRecord[] = new Array(MAX_CACHED_DRAGONFLIES);
  for (let i = 0; i < MAX_CACHED_DRAGONFLIES; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      hoverHM: 1.5,
      dartSpanM: 3.2,
      dartDirS: 1,
      dartDirU: 0,
      wingspanM: 0.28,
      phase: 0,
      dartFreqHz: 0.32,
      paletteMix: 0,
    };
  }
  return {
    packed: wasmViews.packed,
    records,
    recordCount: 0,
    cacheKey: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: wasmViews.sortIdx,
    sortDistSq: wasmViews.sortDistSq,
    wasmViews,
    result: { visibleCount: 0, cacheHit: false, skipReason: 'none' },
    cacheSeed: 0,
    cacheCirc: Number.NaN,
    cacheWidth: Number.NaN,
    cacheEnds: '',
    cacheBands: 0,
    cacheGen: '',
    cacheCond: '',
    cacheGroundSeed: 0,
    cacheGroundCirc: Number.NaN,
    cacheGroundWidth: Number.NaN,
    cacheGroundEnds: '',
    cacheGroundBands: 0,
    cacheGroundGen: '',
    cacheGroundCond: '',
  };
}

export interface PackRiverDragonfliesResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: RiverDragonfliesSkipReason;
}

function matchesRingCellCache(scratch: RiverDragonfliesScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheSeed === ring.seed &&
    scratch.cacheCirc === ring.circumferenceM &&
    scratch.cacheWidth === ring.widthM &&
    scratch.cacheEnds === (ring.ends ?? '') &&
    scratch.cacheBands === (ring.bands ?? 0) &&
    scratch.cacheGen === (ring.generator ?? '') &&
    scratch.cacheCond === (ring.condition ?? '')
  );
}

function matchesRingGroundCache(scratch: RiverDragonfliesScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheGroundSeed === ring.seed &&
    scratch.cacheGroundCirc === ring.circumferenceM &&
    scratch.cacheGroundWidth === ring.widthM &&
    scratch.cacheGroundEnds === (ring.ends ?? '') &&
    scratch.cacheGroundBands === (ring.bands ?? 0) &&
    scratch.cacheGroundGen === (ring.generator ?? '') &&
    scratch.cacheGroundCond === (ring.condition ?? '')
  );
}

function writePackResult(
  scratch: RiverDragonfliesScratch,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: RiverDragonfliesSkipReason,
): PackRiverDragonfliesResult {
  scratch.result.visibleCount = visibleCount;
  scratch.result.cacheHit = cacheHit;
  scratch.result.skipReason = skipReason;
  return scratch.result;
}

/**
 * Resolves camera AGL (metres above local water/bank level) with a warm-frame `0`-probe cache
 * (re-probing only when camera moves `> 4 m` horizontally or ring changes).
 */
export function resolveRiverDragonfliesAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: RiverDragonfliesScratch,
  heightSampler: RiverDragonfliesHeightSampler = defaultRiverDragonfliesHeightSampler,
): number {
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || !matchesRingGroundCache(scratch, ring);
  if (!needsGroundProbe && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const ds = wrapDeltaS(scratch.cacheCamGroundS, camAbsS, circumferenceM);
    const du = camU - scratch.cacheCamGroundU;
    if (ds * ds + du * du > 16) {
      needsGroundProbe = true;
    }
  }
  if (needsGroundProbe) {
    const rawH = heightSampler(ring, camAbsS, camU);
    scratch.cacheCamGroundH = Number.isFinite(rawH) ? Math.max(0, rawH) : 0;
    scratch.cacheCamGroundS = camAbsS;
    scratch.cacheCamGroundU = camU;
    scratch.cacheCamGroundValid = true;
    scratch.cacheGroundSeed = ring.seed;
    scratch.cacheGroundCirc = ring.circumferenceM;
    scratch.cacheGroundWidth = ring.widthM;
    scratch.cacheGroundEnds = ring.ends ?? '';
    scratch.cacheGroundBands = ring.bands ?? 0;
    scratch.cacheGroundGen = ring.generator ?? '';
    scratch.cacheGroundCond = ring.condition ?? '';
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes sunlit shallow shorelines & riverbanks (`-2.5 m <= h <= +3.5 m` with adjacent water and
 * emergent land margin) in the wrap-safe `16 m` local cell window, caches dragonfly darter records,
 * and packs up to `cap` visible instances into `scratch.packed` with zero per-frame allocations.
 */
export function packRiverDragonfliesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: RiverDragonfliesScratch,
  heightSampler: RiverDragonfliesHeightSampler = defaultRiverDragonfliesHeightSampler,
): PackRiverDragonfliesResult {
  const staticSkip = riverDragonfliesStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return writePackResult(scratch, 0, false, staticSkip);
  }

  const aglM = resolveRiverDragonfliesAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > RIVER_DRAGONFLIES_MAX_AGL_M) {
    return writePackResult(scratch, 0, true, 'high-altitude');
  }

  const circumferenceM = ring.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return writePackResult(scratch, 0, false, 'no-riverbanks');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / RIVER_DRAGONFLIES_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / RIVER_DRAGONFLIES_CELL_M);

  const cacheHit =
    scratch.cacheValid &&
    matchesRingCellCache(scratch, ring) &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  const v = scratch.wasmViews;
  const useWasm = !isRiverDragonfliesTsFallbackForced();

  if (!cacheHit) {
    scratch.cacheSeed = ring.seed;
    scratch.cacheCirc = ring.circumferenceM;
    scratch.cacheWidth = ring.widthM;
    scratch.cacheEnds = ring.ends ?? '';
    scratch.cacheBands = ring.bands ?? 0;
    scratch.cacheGen = ring.generator ?? '';
    scratch.cacheCond = ring.condition ?? '';
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 24);
    const rawSeed = typeof ring.seed === 'bigint' ? ring.seed : BigInt(Math.trunc(ring.seed ?? 0));
    const seed64 = BigInt.asUintN(64, rawSeed);
    const seedLo = Number(seed64 & 0xffffffffn) >>> 0;
    const seedHi = Number((seed64 >> 32n) & 0xffffffffn) >>> 0;
    const probeStep = 12.0;
    const invTwoStep = 1 / (2 * probeStep);
    const genId = ring.generator ?? 'ring-v1';
    const isWetlandRich = WETLAND_RICH_GENERATORS.has(genId) || genId === '';
    const spawnThreshold = isWetlandRich ? 0.82 : 0.66;
    const maxPerCell = isWetlandRich ? 4 : 3;
    const pairs = windowBandPairCount(ring);

    const iv = v.cfgI32;
    const fv = v.cfgF64;
    iv[RD_I32_CELLS_AROUND] = cellsAround;
    iv[RD_I32_CAM_CELL_S] = camCellS;
    iv[RD_I32_CAM_CELL_U] = camCellU;
    iv[RD_I32_SEED_LO] = seedLo | 0;
    iv[RD_I32_SEED_HI] = seedHi | 0;
    iv[RD_I32_PAIRS] = pairs;
    iv[RD_I32_MAX_PER_CELL] = maxPerCell;

    fv[RD_F64_ACTUAL_CELL_S] = actualCellS;
    fv[RD_F64_CELL_M] = RIVER_DRAGONFLIES_CELL_M;
    fv[RD_F64_CIRC_M] = circumferenceM;
    fv[RD_F64_U_LIMIT] = uLimit;
    fv[RD_F64_SPAWN_THRESH] = spawnThreshold;
    fv[RD_F64_INV_TWO_STEP] = invTwoStep;

    const prepWasm = useWasm ? v.prepDragonflyCells : null;
    const evalWasm = useWasm ? v.evalDragonflyCell : null;
    const candCount = prepWasm !== null ? prepWasm() : prepDragonflyCellsTs(v);

    const candCellS = v.candCellS;
    const candCellU = v.candCellU;
    let recordCount = 0;

    for (let k = 0; k < candCount && recordCount < MAX_CACHED_DRAGONFLIES; k++) {
      const cellCenterS = candCellS[k] ?? 0;
      const cellCenterU = candCellU[k] ?? 0;

      const hC = heightSampler(ring, cellCenterS, cellCenterU);
      if (
        !Number.isFinite(hC) ||
        hC < RIVER_DRAGONFLIES_MIN_H_M ||
        hC > RIVER_DRAGONFLIES_MAX_H_M
      ) {
        continue;
      }

      const hSP = heightSampler(
        ring,
        floorMod(cellCenterS + probeStep, circumferenceM),
        cellCenterU,
      );
      const hSM = heightSampler(
        ring,
        floorMod(cellCenterS - probeStep, circumferenceM),
        cellCenterU,
      );
      const hUP = heightSampler(ring, cellCenterS, cellCenterU + probeStep);
      const hUM = heightSampler(ring, cellCenterS, cellCenterU - probeStep);

      recordCount =
        evalWasm !== null
          ? evalWasm(k, hC, hSP, hSM, hUP, hUM, recordCount)
          : evalDragonflyCellTs(v, k, hC, hSP, hSM, hUP, hUM, recordCount);
    }

    syncRecordsPool(scratch.records, v, recordCount);
    scratch.recordCount = recordCount;
  }

  if (scratch.recordCount === 0) {
    return writePackResult(scratch, 0, cacheHit, 'no-riverbanks');
  }

  const maxR = RIVER_DRAGONFLIES_MAX_RADIUS_M;
  const cap = RIVER_DRAGONFLIES_CAPS[quality];
  const packWasm = useWasm ? v.packDragonflyInstances : null;
  const visibleCount =
    packWasm !== null
      ? packWasm(scratch.recordCount, camAbsS, camU, circumferenceM, cap, maxR)
      : packDragonflyInstancesTs(v, scratch.recordCount, camAbsS, camU, circumferenceM, cap, maxR);

  if (visibleCount <= 0) {
    return writePackResult(scratch, 0, cacheHit, 'no-riverbanks');
  }

  return writePackResult(scratch, visibleCount, cacheHit, 'none');
}
