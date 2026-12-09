// Deterministic dynamic-soaring pelagic albatross placement
// (`?flags=ocean-albatross`, order 393 = PASS_ORDER.clouds + 83).
// High-aspect-ratio white-and-slate pelagic seabirds dynamic-soaring smoothly `4-42 m` above
// open-ring ocean swells, fjords, lagoons & coastal archipelagos. Concentric outward
// wrap-safe `96 m` open-ocean grid (`h <= -2.0 m`, `~660 m` radius) with warm-frame `0`-probe
// cell & AGL caches, zero per-frame heap allocations, strict O'Neill Option B glass window-strip
// exclusion (`windowBandPairCount` + `isOneillWindowStrip`, normalizing even `6` & odd `3` bands,
// `1.5%` margin checked at cell center, orbit center & `±glideSpanM` so recessed `-8 m` glass
// strips never spawn seabirds), and strict `0`-draw / `0`-`writeBuffer` skips on inactive,
// night (`sunElevRad < 0.08`), arid/volcanic (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`,
// `volcanic-caldera-v1`, or `luminositySun < 0.25`), airless (`<= 0.02`), wrecked, high-altitude
// (`AGL > 320 m`), no-ocean, or zero-viewport.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createOceanAlbatrossWasmViews,
  isOceanAlbatrossTsFallbackForced,
  OA_F64_ACTUAL_CELL_S,
  OA_F64_CELL_M,
  OA_F64_CIRC_M,
  OA_F64_SPAWN_THRESH,
  OA_F64_U_LIMIT,
  OA_I32_CAM_CELL_S,
  OA_I32_CAM_CELL_U,
  OA_I32_CELLS_AROUND,
  OA_I32_MAX_PER_CELL,
  OA_I32_PAIRS,
  OA_I32_SEED_HI,
  OA_I32_SEED_LO,
  OA_PROP_AXIS_S,
  OA_PROP_AXIS_U,
  OA_PROP_DIVE_AMP,
  OA_PROP_GLIDE_SPAN,
  OA_PROP_MEAN_ALT,
  OA_PROP_PHASE,
  OA_PROP_SOAR_SPEED,
  OA_PROP_VARIANT,
  OA_PROP_WINGSPAN,
  OCEAN_ALBATROSS_WASM_MAX_CANDIDATES,
  OCEAN_ALBATROSS_WASM_MAX_INSTANCES,
  OCEAN_ALBATROSS_WASM_MAX_RECORDS,
  OCEAN_ALBATROSS_WASM_PROP_F64S,
  type OceanAlbatrossWasmViews,
} from './wasm/runtime.ts';

/** Feature flag gating dynamic-soaring pelagic albatross. */
export const OCEAN_ALBATROSS_FLAG = 'ocean-albatross';

/** Pass order (393): strictly after caldera-glow (392), well before post (400). */
export const OCEAN_ALBATROSS_PASS_ORDER = PASS_ORDER.clouds + 83;

/** Maximum concurrent instanced pelagic albatross drawn in 1 single instanced draw call. */
export const OCEAN_ALBATROSS_MAX_INSTANCES = 80;

/** Quality-tier instance caps (`low` / `high`). */
export const OCEAN_ALBATROSS_CAPS = {
  low: 36,
  high: OCEAN_ALBATROSS_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const OCEAN_ALBATROSS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const OCEAN_ALBATROSS_INSTANCE_BYTES = OCEAN_ALBATROSS_INSTANCE_FLOATS * 4;

/** Wrap-safe open-ocean probe cell size (metres). */
export const OCEAN_ALBATROSS_CELL_M = 96;

/** Half-width of local cell window around camera (`±7` cells = `~672 m` radius). */
export const OCEAN_ALBATROSS_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible pelagic albatross (metres). */
export const OCEAN_ALBATROSS_MAX_RADIUS_M = 660;

/** Maximum seafloor height (metres) for open ocean swells, fjords & lagoons (`h <= -2.0 m`). */
export const OCEAN_ALBATROSS_MAX_SEAFLOOR_H_M = -2.0;

/** Maximum camera height above ground/sea level (AGL, metres) before fast-skip with 0 draws. */
export const OCEAN_ALBATROSS_MAX_AGL_M = 320;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const OCEAN_ALBATROSS_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const OCEAN_ALBATROSS_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const OCEAN_ALBATROSS_FROZEN_TIME_S = 19.6;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Arid & volcanic generators strictly excluded with 0 draws. */
const ARID_VOLCANIC_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

/** Pelagic & coastal-swell generators celebrated with fuller albatross flights. */
const PELAGIC_RICH_GENERATORS = new Set<string>([
  'ring-v1',
  'coral-atoll-v1',
  'alpine-fjord-v1',
  'glacial-lagoons-v1',
  'braided-delta-v1',
]);

export type OceanAlbatrossSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'arid-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-ocean'
  | 'zero-viewport';

export interface OceanAlbatrossPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: OceanAlbatrossSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type OceanAlbatrossHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default ocean/terrain height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultOceanAlbatrossHeightSampler(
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
export function isOceanAlbatrossInOneillWindow(ring: RingSpec, absSM: number): boolean {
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
 * Evaluates static world-level skip reason before any ocean sampling or GPU buffer work.
 */
export function oceanAlbatrossStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): OceanAlbatrossSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density ?? 1;
  if (airDensity <= OCEAN_ALBATROSS_MIN_AIR_DENSITY) return 'airless';
  const generatorId = ring.generator ?? '';
  if (ARID_VOLCANIC_GENERATORS.has(generatorId)) return 'arid-biome';
  const lum = ring.star?.luminositySun ?? 1;
  if (lum < OCEAN_ALBATROSS_MIN_LUMINOSITY_SUN) return 'arid-biome';
  if (ring.oceanFraction <= 0.005) return 'no-ocean';
  return 'none';
}

export interface OceanAlbatrossRecord {
  /** S-curve soaring center absolute circumferential coordinate (m). */
  absS: number;
  /** S-curve soaring center cross-ring coordinate (m). */
  u: number;
  /** Mean dynamic-soaring altitude above sea level (m, 10..32 m). */
  meanAltHM: number;
  /** Sweeping S-curve horizontal glide span (m, 36..78 m). */
  glideSpanM: number;
  /** Vertical dynamic-soaring swell-skim climb/dip amplitude (m, 4..10 m -> strictly 4..42 m). */
  diveAmpM: number;
  /** High-aspect-ratio slender albatross wingspan (m, 2.6..3.6 m). */
  wingspanM: number;
  /** Normalized soaring phase [0, 1). */
  phase: number;
  /** Signed soaring angular speed (rad/s, ±0.20..0.34). */
  soarSpeed: number;
  /** Unit wind-axis alignment S/U along the S-curve trajectory. */
  axisS: number;
  axisU: number;
  /** Plumage variant [0, 1) (0 = snowy wandering albatross, 1 = dark-mantled black-browed). */
  variant: number;
}

const MAX_CACHED_ALBATROSS = OCEAN_ALBATROSS_MAX_INSTANCES * 2;

export interface OceanAlbatrossScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached seabird records for warm-frame 0-probe packing. */
  readonly records: OceanAlbatrossRecord[];
  /** Number of valid cached seabird records. */
  recordCount: number;
  /** Scalar ring fingerprint for warm-frame 0-probe cell cache validation. */
  cacheSeed: bigint;
  cacheCircM: number;
  cacheWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheGen: string;
  cacheCond: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Scalar ring fingerprint & camera surface height (m) for warm-frame 0-probe AGL checks. */
  cacheGroundSeed: bigint;
  cacheGroundCircM: number;
  cacheGroundWidthM: number;
  cacheGroundEnds: string;
  cacheGroundBands: number;
  cacheGroundGen: string;
  cacheGroundCond: string;
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local ocean cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  /** WASM linear-memory / TS-fallback buffer views. */
  readonly wasmViews: OceanAlbatrossWasmViews;
  /** Preallocated return object reused across frames (zero per-frame heap allocs). */
  readonly result: PackOceanAlbatrossResult;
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

function prepAlbatrossCellsTs(v: OceanAlbatrossWasmViews): number {
  const iv = v.cfgI32;
  const fv = v.cfgF64;
  const cellsAround = iv[OA_I32_CELLS_AROUND] ?? 0;
  const camCellS = iv[OA_I32_CAM_CELL_S] ?? 0;
  const camCellU = iv[OA_I32_CAM_CELL_U] ?? 0;
  const seedLo = BigInt((iv[OA_I32_SEED_LO] ?? 0) >>> 0);
  const seedHi = BigInt((iv[OA_I32_SEED_HI] ?? 0) >>> 0);
  const pairs = iv[OA_I32_PAIRS] ?? 0;
  const maxPerCell = iv[OA_I32_MAX_PER_CELL] ?? 0;

  const actualCellS = fv[OA_F64_ACTUAL_CELL_S] ?? 0;
  const cellM = fv[OA_F64_CELL_M] ?? 0;
  const circM = fv[OA_F64_CIRC_M] ?? 0;
  const uLimit = fv[OA_F64_U_LIMIT] ?? 0;
  const spawnThreshold = fv[OA_F64_SPAWN_THRESH] ?? 0;

  if (
    cellsAround <= 0 ||
    maxPerCell <= 0 ||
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
  const seedBig = (seed64 * 0x9e3779b97f4a7c15n) & MASK64;
  const r = OCEAN_ALBATROSS_CELL_RADIUS;
  let candCount = 0;

  for (let ringDist = 0; ringDist <= r; ringDist++) {
    for (let dcu = -ringDist; dcu <= ringDist; dcu++) {
      for (let dcs = -ringDist; dcs <= ringDist; dcs++) {
        if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
        if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;
        if (candCount >= OCEAN_ALBATROSS_WASM_MAX_CANDIDATES) continue;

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

        const jS = (u01(mix64(hCell ^ 0x11n)) - 0.5) * actualCellS * 0.62;
        const jU = (u01(mix64(hCell ^ 0x22n)) - 0.5) * cellM * 0.62;
        const orbitS = floorMod(cellCenterS + jS, circM);
        const orbitU = cellCenterU + jU;
        if (Math.abs(orbitU) > uLimit) continue;
        if (isWindowStripByPairs(circM, pairs, orbitS)) continue;

        v.candOrbitS[candCount] = orbitS;
        v.candOrbitU[candCount] = orbitU;
        v.candHCell[candCount] = hCell;
        v.candBaseGlide[candCount] = 36 + u01(mix64(hCell ^ 0x33n)) * 42;
        v.candBaseAngle[candCount] = u01(mix64(hCell ^ 0x44n)) * Math.PI * 2;
        v.candCountIn[candCount] = 1 + Math.floor(u01(mix64(hCell ^ 0x55n)) * maxPerCell);
        v.candBasePhase[candCount] = u01(mix64(hCell ^ 0x66n));
        v.candBaseDir[candCount] = u01(mix64(hCell ^ 0x77n)) > 0.5 ? 1 : -1;
        candCount++;
      }
    }
  }
  return candCount;
}

function evalAlbatrossCellTs(
  v: OceanAlbatrossWasmViews,
  candIdx: number,
  axisS: number,
  axisU: number,
  recordCount: number,
): number {
  let count = Math.max(0, Math.min(recordCount, OCEAN_ALBATROSS_WASM_MAX_RECORDS));
  if (count >= OCEAN_ALBATROSS_WASM_MAX_RECORDS) return OCEAN_ALBATROSS_WASM_MAX_RECORDS;
  if (candIdx < 0 || candIdx >= OCEAN_ALBATROSS_WASM_MAX_CANDIDATES) return count;

  const pairs = v.cfgI32[OA_I32_PAIRS] ?? 0;
  const circM = v.cfgF64[OA_F64_CIRC_M] ?? 0;
  const uLimit = v.cfgF64[OA_F64_U_LIMIT] ?? 0;
  if (!Number.isFinite(circM) || circM <= 0) return count;

  const orbitS = v.candOrbitS[candIdx] ?? 0;
  const orbitU = v.candOrbitU[candIdx] ?? 0;
  const hCell = v.candHCell[candIdx] ?? 0n;
  const baseGlide = v.candBaseGlide[candIdx] ?? 36;
  const basePhase = v.candBasePhase[candIdx] ?? 0;
  const countIn = v.candCountIn[candIdx] ?? 0;
  const baseDir = v.candBaseDir[candIdx] ?? 1;
  if (countIn <= 0) return count;

  if (
    isWindowStripByPairs(circM, pairs, floorMod(orbitS + baseGlide, circM)) ||
    isWindowStripByPairs(circM, pairs, floorMod(orbitS - baseGlide, circM))
  ) {
    return count;
  }

  for (let b = 0; b < countIn && count < OCEAN_ALBATROSS_WASM_MAX_RECORDS; b++) {
    const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
    const birdGlideSpan = Math.min(
      78,
      Math.max(36, baseGlide * (0.88 + u01(mix64(hB ^ 0x01n)) * 0.24)),
    );
    const birdS = floorMod(orbitS + (u01(mix64(hB ^ 0x02n)) - 0.5) * 28, circM);
    const birdU = orbitU + (u01(mix64(hB ^ 0x03n)) - 0.5) * 28;
    if (Math.abs(birdU) > uLimit) continue;
    if (
      isWindowStripByPairs(circM, pairs, birdS) ||
      isWindowStripByPairs(circM, pairs, floorMod(birdS + birdGlideSpan, circM)) ||
      isWindowStripByPairs(circM, pairs, floorMod(birdS - birdGlideSpan, circM))
    ) {
      continue;
    }

    const diveAmp = 4.0 + u01(mix64(hB ^ 0x04n)) * 6.0;
    const minMean = 4.0 + diveAmp;
    const maxMean = 42.0 - diveAmp;
    const meanAlt = minMean + u01(mix64(hB ^ 0x05n)) * (maxMean - minMean);

    v.recAbsS[count] = birdS;
    v.recU[count] = birdU;
    const pOff = count * OCEAN_ALBATROSS_WASM_PROP_F64S;
    v.recProps[pOff + OA_PROP_MEAN_ALT] = meanAlt;
    v.recProps[pOff + OA_PROP_GLIDE_SPAN] = birdGlideSpan;
    v.recProps[pOff + OA_PROP_DIVE_AMP] = diveAmp;
    v.recProps[pOff + OA_PROP_WINGSPAN] = 2.6 + u01(mix64(hB ^ 0x06n)) * 1.0;
    v.recProps[pOff + OA_PROP_PHASE] =
      (basePhase + b / countIn + u01(mix64(hB ^ 0x07n)) * 0.14) % 1;
    v.recProps[pOff + OA_PROP_SOAR_SPEED] = (0.2 + u01(mix64(hB ^ 0x08n)) * 0.14) * baseDir;
    v.recProps[pOff + OA_PROP_AXIS_S] = axisS;
    v.recProps[pOff + OA_PROP_AXIS_U] = axisU;
    v.recProps[pOff + OA_PROP_VARIANT] = u01(mix64(hB ^ 0x09n));
    count++;
  }
  return count;
}

function packAlbatrossInstancesTs(
  v: OceanAlbatrossWasmViews,
  recordCount: number,
  camAbsS: number,
  camU: number,
  circM: number,
  cap: number,
  maxR: number,
): number {
  const safeCount = Math.max(0, Math.min(recordCount, OCEAN_ALBATROSS_WASM_MAX_RECORDS));
  const safeCap = Math.max(0, Math.min(cap, OCEAN_ALBATROSS_WASM_MAX_INSTANCES));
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
    const nearFade = smoothstep(8.0, 22.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.68, maxR, dist);
    const distFade = nearFade * farFade;

    const pOff = idx * OCEAN_ALBATROSS_WASM_PROP_F64S;
    const base = i * OCEAN_ALBATROSS_INSTANCE_FLOATS;
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = recProps[pOff + OA_PROP_MEAN_ALT] ?? 0;
    packed[base + 3] = recProps[pOff + OA_PROP_GLIDE_SPAN] ?? 0;
    packed[base + 4] = recProps[pOff + OA_PROP_DIVE_AMP] ?? 0;
    packed[base + 5] = recProps[pOff + OA_PROP_WINGSPAN] ?? 0;
    packed[base + 6] = recProps[pOff + OA_PROP_PHASE] ?? 0;
    packed[base + 7] = recProps[pOff + OA_PROP_SOAR_SPEED] ?? 0;
    packed[base + 8] = recProps[pOff + OA_PROP_AXIS_S] ?? 0;
    packed[base + 9] = recProps[pOff + OA_PROP_AXIS_U] ?? 0;
    packed[base + 10] = recProps[pOff + OA_PROP_VARIANT] ?? 0;
    packed[base + 11] = distFade;
  }
  return visibleCount;
}

function syncRecordsPool(
  records: OceanAlbatrossRecord[],
  v: OceanAlbatrossWasmViews,
  recordCount: number,
): void {
  const recAbsS = v.recAbsS;
  const recU = v.recU;
  const recProps = v.recProps;
  for (let i = 0; i < recordCount; i++) {
    const rec = records[i];
    if (!rec) break;
    const pOff = i * OCEAN_ALBATROSS_WASM_PROP_F64S;
    rec.absS = recAbsS[i] ?? 0;
    rec.u = recU[i] ?? 0;
    rec.meanAltHM = recProps[pOff + OA_PROP_MEAN_ALT] ?? 0;
    rec.glideSpanM = recProps[pOff + OA_PROP_GLIDE_SPAN] ?? 0;
    rec.diveAmpM = recProps[pOff + OA_PROP_DIVE_AMP] ?? 0;
    rec.wingspanM = recProps[pOff + OA_PROP_WINGSPAN] ?? 0;
    rec.phase = recProps[pOff + OA_PROP_PHASE] ?? 0;
    rec.soarSpeed = recProps[pOff + OA_PROP_SOAR_SPEED] ?? 0;
    rec.axisS = recProps[pOff + OA_PROP_AXIS_S] ?? 0;
    rec.axisU = recProps[pOff + OA_PROP_AXIS_U] ?? 0;
    rec.variant = recProps[pOff + OA_PROP_VARIANT] ?? 0;
  }
}

export function createOceanAlbatrossScratch(): OceanAlbatrossScratch {
  const wasmViews = createOceanAlbatrossWasmViews();
  const records: OceanAlbatrossRecord[] = new Array(MAX_CACHED_ALBATROSS);
  for (let i = 0; i < MAX_CACHED_ALBATROSS; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      meanAltHM: 18,
      glideSpanM: 52,
      diveAmpM: 7,
      wingspanM: 3.1,
      phase: 0,
      soarSpeed: 0.25,
      axisS: 1,
      axisU: 0,
      variant: 0,
    };
  }
  return {
    packed: wasmViews.packed,
    records,
    recordCount: 0,
    cacheSeed: 0n,
    cacheCircM: Number.NaN,
    cacheWidthM: Number.NaN,
    cacheEnds: '',
    cacheBands: 0,
    cacheGen: '',
    cacheCond: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheGroundSeed: 0n,
    cacheGroundCircM: Number.NaN,
    cacheGroundWidthM: Number.NaN,
    cacheGroundEnds: '',
    cacheGroundBands: 0,
    cacheGroundGen: '',
    cacheGroundCond: '',
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: wasmViews.sortIdx,
    sortDistSq: wasmViews.sortDistSq,
    wasmViews,
    result: { visibleCount: 0, cacheHit: false, skipReason: 'no-ocean' },
  };
}

export interface PackOceanAlbatrossResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: OceanAlbatrossSkipReason;
}

function writeOceanAlbatrossResult(
  out: PackOceanAlbatrossResult,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: OceanAlbatrossSkipReason,
): PackOceanAlbatrossResult {
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.skipReason = skipReason;
  return out;
}

function matchesCellCacheRing(scratch: OceanAlbatrossScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheSeed === ring.seed &&
    scratch.cacheCircM === ring.circumferenceM &&
    scratch.cacheWidthM === ring.widthM &&
    scratch.cacheEnds === (ring.ends ?? '') &&
    scratch.cacheBands === (ring.bands ?? 0) &&
    scratch.cacheGen === (ring.generator ?? '') &&
    scratch.cacheCond === (ring.condition ?? '')
  );
}

function matchesGroundCacheRing(scratch: OceanAlbatrossScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheGroundSeed === ring.seed &&
    scratch.cacheGroundCircM === ring.circumferenceM &&
    scratch.cacheGroundWidthM === ring.widthM &&
    scratch.cacheGroundEnds === (ring.ends ?? '') &&
    scratch.cacheGroundBands === (ring.bands ?? 0) &&
    scratch.cacheGroundGen === (ring.generator ?? '') &&
    scratch.cacheGroundCond === (ring.condition ?? '')
  );
}

/**
 * Resolves camera AGL (metres above local sea/ground surface) with a warm-frame `0`-probe cache
 * (re-probing only when camera moves `> 8 m` horizontally or ring changes).
 */
export function resolveOceanAlbatrossAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: OceanAlbatrossScratch,
  heightSampler: OceanAlbatrossHeightSampler = defaultOceanAlbatrossHeightSampler,
): number {
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || !matchesGroundCacheRing(scratch, ring);
  if (!needsGroundProbe && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const ds = wrapDeltaS(scratch.cacheCamGroundS, camAbsS, circumferenceM);
    const du = camU - scratch.cacheCamGroundU;
    if (ds * ds + du * du > 64) {
      needsGroundProbe = true;
    }
  }
  if (needsGroundProbe) {
    const rawH = heightSampler(ring, camAbsS, camU);
    scratch.cacheCamGroundH = Number.isFinite(rawH) ? Math.max(0, rawH) : 0;
    scratch.cacheCamGroundS = camAbsS;
    scratch.cacheCamGroundU = camU;
    scratch.cacheGroundSeed = ring.seed;
    scratch.cacheGroundCircM = ring.circumferenceM;
    scratch.cacheGroundWidthM = ring.widthM;
    scratch.cacheGroundEnds = ring.ends ?? '';
    scratch.cacheGroundBands = ring.bands ?? 0;
    scratch.cacheGroundGen = ring.generator ?? '';
    scratch.cacheGroundCond = ring.condition ?? '';
    scratch.cacheCamGroundValid = true;
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes open-ocean swells, fjords & lagoons (`h <= -2.0 m`) in the concentric outward wrap-safe
 * `96 m` local cell window, caches dynamic-soaring albatross records, and packs up to `cap`
 * visible instances into `scratch.packed` with zero per-frame allocations.
 */
export function packOceanAlbatrossInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: OceanAlbatrossScratch,
  heightSampler: OceanAlbatrossHeightSampler = defaultOceanAlbatrossHeightSampler,
): PackOceanAlbatrossResult {
  const staticSkip = oceanAlbatrossStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return writeOceanAlbatrossResult(scratch.result, 0, false, staticSkip);
  }

  const aglM = resolveOceanAlbatrossAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > OCEAN_ALBATROSS_MAX_AGL_M) {
    return writeOceanAlbatrossResult(scratch.result, 0, true, 'high-altitude');
  }

  const circumferenceM = ring.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return writeOceanAlbatrossResult(scratch.result, 0, false, 'no-ocean');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / OCEAN_ALBATROSS_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / OCEAN_ALBATROSS_CELL_M);

  const cacheHit =
    scratch.cacheValid &&
    matchesCellCacheRing(scratch, ring) &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  const v = scratch.wasmViews;
  const useWasm = !isOceanAlbatrossTsFallbackForced();

  if (!cacheHit) {
    scratch.cacheSeed = ring.seed;
    scratch.cacheCircM = ring.circumferenceM;
    scratch.cacheWidthM = ring.widthM;
    scratch.cacheEnds = ring.ends ?? '';
    scratch.cacheBands = ring.bands ?? 0;
    scratch.cacheGen = ring.generator ?? '';
    scratch.cacheCond = ring.condition ?? '';
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 90);
    const seed64 = BigInt.asUintN(64, ring.seed);
    const seedLo = Number(seed64 & 0xffffffffn) >>> 0;
    const seedHi = Number((seed64 >> 32n) & 0xffffffffn) >>> 0;
    const probeStep = 18.0;
    const genId = ring.generator ?? 'ring-v1';
    const isPelagicRich = PELAGIC_RICH_GENERATORS.has(genId) || genId === '';
    const spawnThreshold = isPelagicRich ? 0.68 : 0.5;
    const maxPerCell = isPelagicRich ? 3 : 2;
    const pairs = windowBandPairCount(ring);

    const iv = v.cfgI32;
    const fv = v.cfgF64;
    iv[OA_I32_CELLS_AROUND] = cellsAround;
    iv[OA_I32_CAM_CELL_S] = camCellS;
    iv[OA_I32_CAM_CELL_U] = camCellU;
    iv[OA_I32_SEED_LO] = seedLo | 0;
    iv[OA_I32_SEED_HI] = seedHi | 0;
    iv[OA_I32_PAIRS] = pairs;
    iv[OA_I32_MAX_PER_CELL] = maxPerCell;

    fv[OA_F64_ACTUAL_CELL_S] = actualCellS;
    fv[OA_F64_CELL_M] = OCEAN_ALBATROSS_CELL_M;
    fv[OA_F64_CIRC_M] = circumferenceM;
    fv[OA_F64_U_LIMIT] = uLimit;
    fv[OA_F64_SPAWN_THRESH] = spawnThreshold;

    const prepWasm = useWasm ? v.prepAlbatrossCells : null;
    const evalWasm = useWasm ? v.evalAlbatrossCell : null;
    const candCount = prepWasm !== null ? prepWasm() : prepAlbatrossCellsTs(v);

    const candOrbitS = v.candOrbitS;
    const candOrbitU = v.candOrbitU;
    const candBaseAngle = v.candBaseAngle;
    let recordCount = 0;

    for (let k = 0; k < candCount && recordCount < MAX_CACHED_ALBATROSS; k++) {
      const orbitS = candOrbitS[k] ?? 0;
      const orbitU = candOrbitU[k] ?? 0;

      const hC = heightSampler(ring, orbitS, orbitU);
      if (!Number.isFinite(hC) || hC > OCEAN_ALBATROSS_MAX_SEAFLOOR_H_M) continue;

      // Verify surrounding open water so seabirds soar over true swells/lagoons/fjords.
      const hSP = heightSampler(ring, floorMod(orbitS + probeStep, circumferenceM), orbitU);
      const hSM = heightSampler(ring, floorMod(orbitS - probeStep, circumferenceM), orbitU);
      const hUP = heightSampler(ring, orbitS, orbitU + probeStep);
      const hUM = heightSampler(ring, orbitS, orbitU - probeStep);
      let waterNeighbors = 0;
      if (Number.isFinite(hSP) && hSP <= -1.5) waterNeighbors++;
      if (Number.isFinite(hSM) && hSM <= -1.5) waterNeighbors++;
      if (Number.isFinite(hUP) && hUP <= -1.5) waterNeighbors++;
      if (Number.isFinite(hUM) && hUM <= -1.5) waterNeighbors++;
      if (waterNeighbors < 3) continue;

      const cellAngle = candBaseAngle[k] ?? 0;
      const baseAxisS = Math.cos(cellAngle);
      const baseAxisU = Math.sin(cellAngle);
      recordCount =
        evalWasm !== null
          ? evalWasm(k, baseAxisS, baseAxisU, recordCount)
          : evalAlbatrossCellTs(v, k, baseAxisS, baseAxisU, recordCount);
    }

    syncRecordsPool(scratch.records, v, recordCount);
    scratch.recordCount = recordCount;
  }

  if (scratch.recordCount === 0) {
    return writeOceanAlbatrossResult(scratch.result, 0, cacheHit, 'no-ocean');
  }

  const maxR = OCEAN_ALBATROSS_MAX_RADIUS_M;
  const cap = OCEAN_ALBATROSS_CAPS[quality];
  const packWasm = useWasm ? v.packAlbatrossInstances : null;
  const visibleCount =
    packWasm !== null
      ? packWasm(scratch.recordCount, camAbsS, camU, circumferenceM, cap, maxR)
      : packAlbatrossInstancesTs(v, scratch.recordCount, camAbsS, camU, circumferenceM, cap, maxR);

  if (visibleCount <= 0) {
    return writeOceanAlbatrossResult(scratch.result, 0, cacheHit, 'no-ocean');
  }

  return writeOceanAlbatrossResult(scratch.result, visibleCount, cacheHit, 'none');
}
