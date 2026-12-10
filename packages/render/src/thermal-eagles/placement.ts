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
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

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

/** WCAG-calm HDR per-channel ceiling (`<= 0.46`). */
export const THERMAL_EAGLES_HDR_CAP = 0.46;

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
  lastUsedF16: boolean;
  lastUploadedBytes: number;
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
 * Returns the number of O'Neill Option B alternating `(land + window)` strip pairs for `ring`:
 * explicit `bands >= 2` (even or odd) via `windowBandPairCount`, or `3` for defaulted capped
 * `oneill-banded-v1` cylinders with omitted/non-finite `bands`; `0` for Option A (`bands <= 1`)
 * or open rings.
 */
export function thermalEaglesOneillBandPairCount(ring: RingSpec): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const gen = (ring.generator ?? '').trim().toLowerCase();
  if (gen === 'oneill-banded-v1' && (ring.bands === undefined || !Number.isFinite(ring.bands))) {
    return 3;
  }
  return 0;
}

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  const f = floorMod(sNorm, 1);
  return floorMod(f * pairs, 1) >= 0.5;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps'` with explicit `bands >= 2`
 * or defaulted `oneill-banded-v1`).
 */
export function isThermalEaglesInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = thermalEaglesOneillBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(absSM)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    isWindowStripPhase(sNorm, pairs) ||
    isWindowStripPhase(floorMod(sNorm - margin, 1), pairs) ||
    isWindowStripPhase(floorMod(sNorm + margin, 1), pairs)
  );
}

/**
 * Zero-allocation multi-tile wrapper around `isThermalEaglesInOneillWindow` accepting any
 * `RingPos`-like `{ ts0, s }` coordinate.
 */
export function isThermalEaglesPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = thermalEaglesOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const rawAbsS = safeTs0 * TILE_BASE_M + safeS;
  if (!Number.isFinite(rawAbsS)) return false;
  return isThermalEaglesInOneillWindow(ring, rawAbsS);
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
  if (!Number.isFinite(airDensity) || airDensity <= THERMAL_EAGLES_MIN_AIR_DENSITY) {
    return 'airless';
  }
  const generatorId = (ring.generator ?? '').trim().toLowerCase();
  if (BARREN_THERMAL_GENERATORS.has(generatorId)) return 'barren-biome';
  const lum = ring.star?.luminositySun ?? 1;
  if (!Number.isFinite(lum) || lum < THERMAL_EAGLES_MIN_LUMINOSITY_SUN) return 'barren-biome';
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
  return {
    packed: new Float32Array(THERMAL_EAGLES_MAX_INSTANCES * THERMAL_EAGLES_INSTANCE_FLOATS),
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
    sortIdx: new Int32Array(MAX_CACHED_EAGLES),
    sortDistSq: new Float32Array(MAX_CACHED_EAGLES),
    result: { visibleCount: 0, cacheHit: false, skipReason: 'none' },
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
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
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
  const ringBands = thermalEaglesOneillBandPairCount(ring);
  const ringGen = (ring.generator ?? '').trim().toLowerCase();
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

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 110);
    const seedBig = (BigInt.asUintN(64, ring.seed) * 0x7f4a7c15f39cc061n) & MASK64;
    const probeStep = 20.0;
    const invTwoStep = 1 / (2 * probeStep);
    const isThermalRich = THERMAL_RICH_GENERATORS.has(ringGen);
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
