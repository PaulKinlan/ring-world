// Deterministic thermal-circling broad-winged raptor placement
// (`?flags=thermal-eagles`, order 389 = PASS_ORDER.clouds + 79).
// Majestic eagles & condors banking smoothly in wide `35-95 m` helical updraft spirals along
// sunlit mountain ridges, mesas, tepuis, fjords, and coastal cliffs (`40-280 m` AGL — visible
// right alongside explorers when flying and gliding). Wrap-safe concentric `110 m` thermal
// cell grid (`~760 m` radius) with warm-frame `0`-probe cache, zero per-frame heap allocations,
// strict O'Neill Option B glass window-strip exclusion (`windowBandPairCount`, normalizing
// even `6` & odd `3` bands, `1.5%` margin checked at cell center, orbit center & `±orbitRadiusM`),
// and strict `0`-draw / `0`-`writeBuffer` skips on inactive, night (`sunElevRad < 0.08`),
// airless (`<= 0.02`), wrecked, barren-biome (`glacial-icecap-v1`, `salt-flats-v1`, or
// `luminositySun < 0.25`), no-thermals, or zero-viewport.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createThermalEaglesWasmViews,
  getThermalEaglesWasmGeneration,
  isThermalEaglesWasmDisabledForTest,
  type ThermalEaglesWasmViews,
} from './wasm/runtime.ts';

/** Feature flag gating thermal-circling broad-winged raptors. */
export const THERMAL_EAGLES_FLAG = 'thermal-eagles';

/** Pass order (389): strictly after cloud-level spectacles, well before post (400). */
export const THERMAL_EAGLES_PASS_ORDER = PASS_ORDER.clouds + 79;

/** Maximum concurrent instanced thermal eagles drawn in 1 single instanced draw call. */
export const THERMAL_EAGLES_MAX_INSTANCES = 96;

/** Quality-tier instance caps (`low` / `high`). */
export const THERMAL_EAGLES_CAPS = {
  low: 40,
  high: THERMAL_EAGLES_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const THERMAL_EAGLES_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const THERMAL_EAGLES_INSTANCE_BYTES = THERMAL_EAGLES_INSTANCE_FLOATS * 4;

/** Wrap-safe thermal updraft probe cell size (metres). */
export const THERMAL_EAGLES_CELL_M = 110;

/** Half-width of local cell window around camera (`±7` cells = `~770 m` radius). */
export const THERMAL_EAGLES_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible thermal raptors (metres). */
export const THERMAL_EAGLES_MAX_RADIUS_M = 760;

/** Minimum ridge/cliff/mesa elevation (metres above sea level) to generate sunlit thermals. */
export const THERMAL_EAGLES_MIN_H_M = 18.0;

/** Minimum terrain slope (rise/run) for ridge/mesa/fjord/cliff updraft columns. */
export const THERMAL_EAGLES_MIN_SLOPE = 0.22;

/** Thermal spiral radius bounds (metres). */
export const THERMAL_EAGLES_MIN_ORBIT_R_M = 35.0;
export const THERMAL_EAGLES_MAX_ORBIT_R_M = 95.0;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const THERMAL_EAGLES_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const THERMAL_EAGLES_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const THERMAL_EAGLES_FROZEN_TIME_S = 24.8;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Lifeless icecap / salt-flat generators strictly excluded with 0 draws. */
const BARREN_THERMAL_GENERATORS = new Set<string>(['glacial-icecap-v1', 'salt-flats-v1']);

/** Dramatic ridge/mesa/fjord/tepui generators celebrated with fuller thermal kettles. */
const THERMAL_RICH_GENERATORS = new Set<string>([
  'mesa-buttes-v1',
  'karst-towers-v1',
  'canyon-rift-v1',
  'alpine-fjord-v1',
  'cloud-forest-v1',
  'fist-of-god-v1',
  'basalt-columns-v1',
]);

export type ThermalEaglesSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'barren-biome'
  | 'airless'
  | 'wrecked'
  | 'no-thermals'
  | 'zero-viewport';

export interface ThermalEaglesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: ThermalEaglesSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type ThermalEaglesHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default terrain height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultThermalEaglesHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
export function isThermalEaglesInOneillWindow(ring: RingSpec, absSM: number): boolean {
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
export function thermalEaglesStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): ThermalEaglesSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density ?? 1;
  if (airDensity <= THERMAL_EAGLES_MIN_AIR_DENSITY) return 'airless';
  const generatorId = ring.generator ?? '';
  if (BARREN_THERMAL_GENERATORS.has(generatorId)) return 'barren-biome';
  const lum = ring.star?.luminositySun ?? 1;
  if (lum < THERMAL_EAGLES_MIN_LUMINOSITY_SUN) return 'barren-biome';
  return 'none';
}

export interface ThermalEagleRecord {
  /** Thermal orbit center absolute circumferential coordinate (m). */
  absS: number;
  /** Thermal orbit center cross-ring coordinate (m). */
  u: number;
  /** Base soaring altitude above sea level (m, 40..220 m above local ridge). */
  baseAltHM: number;
  /** Wide helical spiral radius (35..95 m). */
  orbitRadiusM: number;
  /** Helical vertical climb excursion (m, 24..60 m -> total 40..280 m AGL). */
  climbSpanM: number;
  /** Broad raptor wingspan (m, 2.4..3.8 m). */
  wingspanM: number;
  /** Normalized orbit phase [0, 1). */
  phase: number;
  /** Signed angular velocity around the thermal spiral (rad/s, ±0.14..0.26). */
  angularSpeed: number;
  /** Plumage & species variant [0, 1) (0 = golden eagle, 1 = dark ridge condor). */
  variant: number;
}

const MAX_CACHED_EAGLES = THERMAL_EAGLES_MAX_INSTANCES * 2;

export interface PackThermalEaglesResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: ThermalEaglesSkipReason;
}

function writeThermalEaglesResult(
  out: PackThermalEaglesResult,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: ThermalEaglesSkipReason,
): PackThermalEaglesResult {
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.skipReason = skipReason;
  return out;
}

export interface ThermalEaglesScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached raptor records for warm-frame 0-probe packing. */
  readonly records: ThermalEagleRecord[];
  /** Number of valid cached raptor records. */
  recordCount: number;
  /** Scalar ring fingerprint for zero-alloc cache invalidation. */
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
  /** Whether the local thermal cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  /** Preallocated pack result object reused on every frame. */
  readonly result: PackThermalEaglesResult;
  /** Backing WASM/ArrayBuffer views for zero-copy, zero-alloc placement & packing. */
  wasmViews: ThermalEaglesWasmViews;
  cacheWasmSynced: boolean;
}

export function createThermalEaglesScratch(): ThermalEaglesScratch {
  const records: ThermalEagleRecord[] = new Array(MAX_CACHED_EAGLES);
  for (let i = 0; i < MAX_CACHED_EAGLES; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      baseAltHM: 120,
      orbitRadiusM: 58,
      climbSpanM: 36,
      wingspanM: 3.1,
      phase: 0,
      angularSpeed: 0.18,
      variant: 0,
    };
  }
  const wasmViews = createThermalEaglesWasmViews();
  return {
    packed: wasmViews.outPacked,
    records,
    recordCount: 0,
    cacheSeed: 0n,
    cacheCircM: 0,
    cacheWidthM: 0,
    cacheEnds: '',
    cacheBands: 0,
    cacheGen: '',
    cacheCond: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheValid: false,
    sortIdx: wasmViews.sortIdx,
    sortDistSq: wasmViews.sortDistSq,
    result: { visibleCount: 0, cacheHit: false, skipReason: 'none' },
    wasmViews,
    cacheWasmSynced: false,
  };
}

/**
 * Probes sunlit ridge, mesa, tepui, fjord & cliff thermal columns (`h >= 18 m`, `slope >= 0.22`)
 * in the wrap-safe concentric `110 m` cell window, caches soaring eagle/condor records, and packs
 * up to `cap` visible instances into `scratch.packed` with zero per-frame allocations.
 */
export function packThermalEaglesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: ThermalEaglesScratch,
  heightSampler: ThermalEaglesHeightSampler = defaultThermalEaglesHeightSampler,
): PackThermalEaglesResult {
  const staticSkip = thermalEaglesStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return writeThermalEaglesResult(scratch.result, 0, false, staticSkip);
  }

  const circumferenceM = ring.circumferenceM;
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camU)
  ) {
    return writeThermalEaglesResult(scratch.result, 0, false, 'no-thermals');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / THERMAL_EAGLES_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / THERMAL_EAGLES_CELL_M);
  const ringEnds = ring.ends ?? '';
  const ringBands = ring.bands ?? 0;
  const ringGen = ring.generator ?? '';
  const ringCond = ring.condition ?? '';

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheSeed === ring.seed &&
    scratch.cacheCircM === circumferenceM &&
    scratch.cacheWidthM === ring.widthM &&
    scratch.cacheEnds === ringEnds &&
    scratch.cacheBands === ringBands &&
    scratch.cacheGen === ringGen &&
    scratch.cacheCond === ringCond &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  if (!isThermalEaglesWasmDisabledForTest()) {
    if (
      !scratch.wasmViews.isWasm ||
      scratch.wasmViews.generation !== getThermalEaglesWasmGeneration()
    ) {
      scratch.wasmViews = createThermalEaglesWasmViews();
      scratch.cacheWasmSynced = false;
    }
    const v = scratch.wasmViews;
    if (
      v.isWasm &&
      v.prepareThermalProbes &&
      v.buildThermalRecords &&
      v.packThermalInstances &&
      Number.isFinite(camAbsS) &&
      Number.isFinite(camU) &&
      Number.isInteger(cellsAround) &&
      cellsAround > 0
    ) {
      if (!cacheHit) {
        scratch.cacheSeed = ring.seed;
        scratch.cacheCircM = circumferenceM;
        scratch.cacheWidthM = ring.widthM;
        scratch.cacheEnds = ringEnds;
        scratch.cacheBands = ringBands;
        scratch.cacheGen = ringGen;
        scratch.cacheCond = ringCond;
        scratch.cacheCellS = camCellS;
        scratch.cacheCellU = camCellU;
        scratch.cacheValid = true;
        scratch.recordCount = 0;

        const uLimit = Math.max(0, ring.widthM * 0.5 - 110);
        const probeStep = 20.0;
        const invTwoStep = 1 / (2 * probeStep);
        const isThermalRich = THERMAL_RICH_GENERATORS.has(ring.generator ?? '');
        const spawnThreshold = isThermalRich ? 0.68 : 0.48;
        const maxKettleSize = isThermalRich ? 3 : 2;
        const cylCeilingM =
          ring.ends === 'caps' && Number.isFinite(ring.radiusM) && ring.radiusM > 0
            ? ring.radiusM * 0.78
            : Number.POSITIVE_INFINITY;
        const rawSeed = BigInt.asUintN(64, ring.seed);

        v.cfgF64[0] = circumferenceM;
        v.cfgF64[1] = actualCellS;
        v.cfgF64[2] = uLimit;
        v.cfgF64[3] = spawnThreshold;
        v.cfgF64[4] = cylCeilingM;
        v.cfgF64[7] = THERMAL_EAGLES_MAX_RADIUS_M;

        v.cfgI32[0] = windowBandPairCount(ring);
        v.cfgI32[1] = camCellS | 0;
        v.cfgI32[2] = camCellU | 0;
        v.cfgI32[3] = cellsAround | 0;
        v.cfgI32[4] = maxKettleSize | 0;
        v.cfgI32[5] = Number(rawSeed & 0xffff_ffffn) | 0;
        v.cfgI32[6] = Number((rawSeed >> 32n) & 0xffff_ffffn) | 0;

        const probeCount = v.prepareThermalProbes();
        for (let k = 0; k < probeCount; k++) {
          const orbitS = v.candOrbitS[k] ?? 0;
          const orbitU = v.candOrbitU[k] ?? 0;
          const hC = heightSampler(ring, orbitS, orbitU);
          if (!Number.isFinite(hC) || hC < THERMAL_EAGLES_MIN_H_M) {
            v.candHC[k] = -1;
            continue;
          }
          const hSP = heightSampler(ring, floorMod(orbitS + probeStep, circumferenceM), orbitU);
          const hSM = heightSampler(ring, floorMod(orbitS - probeStep, circumferenceM), orbitU);
          const hUP = heightSampler(ring, orbitS, orbitU + probeStep);
          const hUM = heightSampler(ring, orbitS, orbitU - probeStep);
          if (
            !Number.isFinite(hSP) ||
            !Number.isFinite(hSM) ||
            !Number.isFinite(hUP) ||
            !Number.isFinite(hUM)
          ) {
            v.candHC[k] = -1;
            continue;
          }
          const gradS = (hSP - hSM) * invTwoStep;
          const gradU = (hUP - hUM) * invTwoStep;
          v.candHC[k] = Math.hypot(gradS, gradU) >= THERMAL_EAGLES_MIN_SLOPE ? hC : -1;
        }

        const recCount = v.buildThermalRecords(probeCount);
        scratch.recordCount = recCount;
        for (let i = 0; i < recCount; i++) {
          const rec = scratch.records[i];
          if (!rec) break;
          rec.absS = v.recAbsS[i] ?? 0;
          rec.u = v.recU[i] ?? 0;
          rec.baseAltHM = v.recBaseAltH[i] ?? 120;
          rec.orbitRadiusM = v.recOrbitR[i] ?? 58;
          rec.climbSpanM = v.recClimbSpan[i] ?? 36;
          rec.wingspanM = v.recWingspan[i] ?? 3.1;
          rec.phase = v.recPhase[i] ?? 0;
          rec.angularSpeed = v.recAngSpeed[i] ?? 0.18;
          rec.variant = v.recVariant[i] ?? 0;
        }
        scratch.cacheWasmSynced = true;
      } else if (!scratch.cacheWasmSynced) {
        const recCount = scratch.recordCount;
        v.cfgF64[0] = circumferenceM;
        v.cfgF64[7] = THERMAL_EAGLES_MAX_RADIUS_M;
        v.cfgI32[8] = recCount;
        for (let i = 0; i < recCount; i++) {
          const rec = scratch.records[i];
          if (!rec) continue;
          v.recAbsS[i] = rec.absS;
          v.recU[i] = rec.u;
          v.recBaseAltH[i] = rec.baseAltHM;
          v.recOrbitR[i] = rec.orbitRadiusM;
          v.recClimbSpan[i] = rec.climbSpanM;
          v.recWingspan[i] = rec.wingspanM;
          v.recPhase[i] = rec.phase;
          v.recAngSpeed[i] = rec.angularSpeed;
          v.recVariant[i] = rec.variant;
        }
        scratch.cacheWasmSynced = true;
      }

      if (scratch.recordCount === 0) {
        return writeThermalEaglesResult(scratch.result, 0, cacheHit, 'no-thermals');
      }

      v.cfgF64[5] = camAbsS;
      v.cfgF64[6] = camU;
      v.cfgI32[9] = THERMAL_EAGLES_CAPS[quality];
      const visibleCount = v.packThermalInstances();
      if (scratch.packed !== v.outPacked) {
        const totalFloats = visibleCount * THERMAL_EAGLES_INSTANCE_FLOATS;
        for (let i = 0; i < totalFloats; i++) {
          scratch.packed[i] = v.outPacked[i] ?? 0;
        }
      }
      return writeThermalEaglesResult(
        scratch.result,
        visibleCount,
        cacheHit,
        visibleCount > 0 ? 'none' : 'no-thermals',
      );
    }
  }

  if (!cacheHit) {
    scratch.cacheWasmSynced = false;
    scratch.cacheSeed = ring.seed;
    scratch.cacheCircM = circumferenceM;
    scratch.cacheWidthM = ring.widthM;
    scratch.cacheEnds = ringEnds;
    scratch.cacheBands = ringBands;
    scratch.cacheGen = ringGen;
    scratch.cacheCond = ringCond;
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 110);
    const seedBig = (BigInt.asUintN(64, ring.seed) * 0x7f4a7c15f39cc061n) & MASK64;
    const probeStep = 20.0;
    const invTwoStep = 1 / (2 * probeStep);
    const isThermalRich = THERMAL_RICH_GENERATORS.has(ring.generator ?? '');
    const spawnThreshold = isThermalRich ? 0.68 : 0.48;
    const maxKettleSize = isThermalRich ? 3 : 2;
    const cylCeilingM =
      ring.ends === 'caps' && Number.isFinite(ring.radiusM) && ring.radiusM > 0
        ? ring.radiusM * 0.78
        : Number.POSITIVE_INFINITY;

    const r = THERMAL_EAGLES_CELL_RADIUS;
    for (let ringDist = 0; ringDist <= r && scratch.recordCount < MAX_CACHED_EAGLES; ringDist++) {
      for (let dcu = -ringDist; dcu <= ringDist && scratch.recordCount < MAX_CACHED_EAGLES; dcu++) {
        for (
          let dcs = -ringDist;
          dcs <= ringDist && scratch.recordCount < MAX_CACHED_EAGLES;
          dcs++
        ) {
          if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
          if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;

          const cu = camCellU + dcu;
          const cellCenterU = (cu + 0.5) * THERMAL_EAGLES_CELL_M;
          if (Math.abs(cellCenterU) > uLimit) continue;

          const cs = floorMod(camCellS + dcs, cellsAround);
          const cellCenterS = (cs + 0.5) * actualCellS;
          if (isThermalEaglesInOneillWindow(ring, cellCenterS)) continue;

          const hCell = mix64(
            seedBig ^
              (BigInt(cs) * 0x9e3779b185ebca87n) ^
              (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
          );
          if (u01(hCell) > spawnThreshold) continue;

          const jS = (u01(mix64(hCell ^ 0x11n)) - 0.5) * actualCellS * 0.6;
          const jU = (u01(mix64(hCell ^ 0x22n)) - 0.5) * THERMAL_EAGLES_CELL_M * 0.6;
          const orbitS = floorMod(cellCenterS + jS, circumferenceM);
          const orbitU = cellCenterU + jU;
          if (Math.abs(orbitU) > uLimit) continue;

          const hC = heightSampler(ring, orbitS, orbitU);
          if (!Number.isFinite(hC) || hC < THERMAL_EAGLES_MIN_H_M) continue;

          const hSP = heightSampler(ring, floorMod(orbitS + probeStep, circumferenceM), orbitU);
          const hSM = heightSampler(ring, floorMod(orbitS - probeStep, circumferenceM), orbitU);
          const hUP = heightSampler(ring, orbitS, orbitU + probeStep);
          const hUM = heightSampler(ring, orbitS, orbitU - probeStep);
          if (
            !Number.isFinite(hSP) ||
            !Number.isFinite(hSM) ||
            !Number.isFinite(hUP) ||
            !Number.isFinite(hUM)
          ) {
            continue;
          }

          const gradS = (hSP - hSM) * invTwoStep;
          const gradU = (hUP - hUM) * invTwoStep;
          const slope = Math.hypot(gradS, gradU);
          if (slope < THERMAL_EAGLES_MIN_SLOPE) continue;

          const kettleOrbitR =
            THERMAL_EAGLES_MIN_ORBIT_R_M +
            u01(mix64(hCell ^ 0x33n)) *
              (THERMAL_EAGLES_MAX_ORBIT_R_M - THERMAL_EAGLES_MIN_ORBIT_R_M);

          // Keep the entire wide 35..95 m helical thermal spiral strictly clear of O'Neill Option B windows.
          if (
            isThermalEaglesInOneillWindow(ring, orbitS) ||
            isThermalEaglesInOneillWindow(ring, floorMod(orbitS + kettleOrbitR, circumferenceM)) ||
            isThermalEaglesInOneillWindow(ring, floorMod(orbitS - kettleOrbitR, circumferenceM))
          ) {
            continue;
          }

          const kettleDir = u01(mix64(hCell ^ 0x44n)) > 0.5 ? 1 : -1;
          const kettleSpeed = (0.14 + u01(mix64(hCell ^ 0x55n)) * 0.12) * kettleDir;
          const kettleCount = 1 + Math.floor(u01(mix64(hCell ^ 0x66n)) * maxKettleSize);
          const basePhase = u01(mix64(hCell ^ 0x77n));
          const kettleBaseLift = 42 + u01(mix64(hCell ^ 0x88n)) * 120; // 42..162 m above ridge

          for (let b = 0; b < kettleCount && scratch.recordCount < MAX_CACHED_EAGLES; b++) {
            const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
            const birdOrbitR = Math.min(
              THERMAL_EAGLES_MAX_ORBIT_R_M,
              Math.max(
                THERMAL_EAGLES_MIN_ORBIT_R_M,
                kettleOrbitR * (0.88 + u01(mix64(hB ^ 0x01n)) * 0.24),
              ),
            );
            if (
              isThermalEaglesInOneillWindow(ring, floorMod(orbitS + birdOrbitR, circumferenceM)) ||
              isThermalEaglesInOneillWindow(ring, floorMod(orbitS - birdOrbitR, circumferenceM))
            ) {
              continue;
            }

            const tierLift = kettleBaseLift + b * 24 + (u01(mix64(hB ^ 0x02n)) - 0.5) * 18;
            const climbSpan = 24 + u01(mix64(hB ^ 0x03n)) * 36; // 24..60 m helical climb
            const cappedLift = Math.min(280 - climbSpan, Math.max(40, tierLift));
            const rawAltH = hC + cappedLift;
            if (rawAltH + climbSpan > cylCeilingM) continue;

            const rec = scratch.records[scratch.recordCount++];
            if (!rec) break;
            rec.absS = orbitS;
            rec.u = orbitU;
            rec.baseAltHM = rawAltH;
            rec.orbitRadiusM = birdOrbitR;
            rec.climbSpanM = climbSpan;
            rec.wingspanM = 2.4 + u01(mix64(hB ^ 0x04n)) * 1.4; // 2.4..3.8 m broad wingspan
            rec.phase = (basePhase + b / kettleCount + u01(mix64(hB ^ 0x05n)) * 0.12) % 1;
            rec.angularSpeed = kettleSpeed * (0.94 + u01(mix64(hB ^ 0x06n)) * 0.12);
            rec.variant = u01(mix64(hB ^ 0x07n));
          }
        }
      }
    }
  }

  if (scratch.recordCount === 0) {
    return writeThermalEaglesResult(scratch.result, 0, cacheHit, 'no-thermals');
  }

  const maxR = THERMAL_EAGLES_MAX_RADIUS_M;
  const maxRSq = maxR * maxR;
  let candidateCount = 0;

  for (let i = 0; i < scratch.recordCount; i++) {
    const rec = scratch.records[i];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const dSq = ds * ds + du * du;
    if (dSq > maxRSq) continue;
    scratch.sortIdx[candidateCount] = i;
    scratch.sortDistSq[candidateCount] = dSq;
    candidateCount++;
  }

  if (candidateCount === 0) {
    return writeThermalEaglesResult(scratch.result, 0, cacheHit, 'no-thermals');
  }

  const cap = THERMAL_EAGLES_CAPS[quality];
  const visibleCount = Math.min(candidateCount, cap);

  if (candidateCount > cap) {
    for (let i = 0; i < visibleCount; i++) {
      let best = i;
      let bestD = scratch.sortDistSq[i] ?? Number.POSITIVE_INFINITY;
      for (let j = i + 1; j < candidateCount; j++) {
        const d = scratch.sortDistSq[j] ?? Number.POSITIVE_INFINITY;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      if (best !== i) {
        const ti = scratch.sortIdx[i] ?? 0;
        scratch.sortIdx[i] = scratch.sortIdx[best] ?? 0;
        scratch.sortIdx[best] = ti;
        const td = scratch.sortDistSq[i] ?? 0;
        scratch.sortDistSq[i] = bestD;
        scratch.sortDistSq[best] = td;
      }
    }
  }

  const packed = scratch.packed;
  for (let i = 0; i < visibleCount; i++) {
    const idx = scratch.sortIdx[i] ?? 0;
    const rec = scratch.records[idx];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const dist = Math.sqrt(scratch.sortDistSq[i] ?? ds * ds + du * du);
    const nearFade = smoothstep(8.0, 24.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.68, maxR, dist);
    const distFade = nearFade * farFade;

    const base = i * THERMAL_EAGLES_INSTANCE_FLOATS;
    // vec4 orbit: ds, du, baseAltHM, orbitRadiusM
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = rec.baseAltHM;
    packed[base + 3] = rec.orbitRadiusM;
    // vec4 flight: climbSpanM, wingspanM, phase, angularSpeed
    packed[base + 4] = rec.climbSpanM;
    packed[base + 5] = rec.wingspanM;
    packed[base + 6] = rec.phase;
    packed[base + 7] = rec.angularSpeed;
    // vec4 style: variant, distFade, unused, unused
    packed[base + 8] = rec.variant;
    packed[base + 9] = distFade;
    packed[base + 10] = 0;
    packed[base + 11] = 0;
  }

  return writeThermalEaglesResult(scratch.result, visibleCount, cacheHit, 'none');
}
