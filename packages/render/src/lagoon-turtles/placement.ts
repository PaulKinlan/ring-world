// Deterministic shallow-reef & turquoise-lagoon placement for gliding sea turtles
// (`?flags=lagoon-turtles`, order 326 = PASS_ORDER.clouds + 16).
import { PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  beginLagoonTurtlesColdScanWasm,
  markLagoonTurtlesScratchUpdated,
  packLagoonTurtlesWasm,
} from './wasm/runtime.ts';

/** Query/feature flag enabling translucent sunlit lagoon sea turtles (`?flags=lagoon-turtles`). */
export const LAGOON_TURTLES_FLAG = 'lagoon-turtles';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 16 = 326` (confirmed unused on `main` — strictly
 * after `caves-lighting` `324` & `ecology` `325`, before `signal-cairns` `328` and
 * `PASS_ORDER.resolve` `800`). Coalesces into `SharedColorPassContext` with reversed-Z depth test
 * (`depthWriteEnabled: false`, `depthCompare: 'greater-equal'`).
 */
export const LAGOON_TURTLES_PASS_ORDER = PASS_ORDER.clouds + 16; // 326

/** Concentric outward wrap-safe shallow-reef cell size (m). */
export const LAGOON_TURTLES_CELL_M = 36;

/** Concentric cell radius around camera (`7 * 36 m = 252 m`). */
export const LAGOON_TURTLES_CELL_RADIUS = 7;

/** Maximum horizontal visibility radius for gliding lagoon sea turtles (m). */
export const LAGOON_TURTLES_MAX_RADIUS_M = 252;

/** Quality caps (`low: 32`, `high: 64`) for a single coalesced instanced draw call. */
export const LAGOON_TURTLES_CAPS = {
  low: 32,
  high: 64,
} as const;

export const LAGOON_TURTLES_MAX_INSTANCES = LAGOON_TURTLES_CAPS.high;

/** Packed instance layout: `12 × f32` (`48 B`, `3 × vec4<f32>`). */
export const LAGOON_TURTLES_INSTANCE_FLOATS = 12;
export const LAGOON_TURTLES_INSTANCE_BYTES = LAGOON_TURTLES_INSTANCE_FLOATS * 4;

/** Maximum camera AGL (m) above local water/ground for rendering subsurface sea turtles. */
export const LAGOON_TURTLES_MAX_AGL_M = 160;

/** Minimum solar elevation (rad) for sunlit lagoon sea turtles; below this skips cleanly with 0 draws. */
export const LAGOON_TURTLES_MIN_SUN_ELEV_RAD = 0.08;

/** Shallow turquoise reef & atoll seabed elevation band (m, strictly below sea level `0`). */
export const LAGOON_TURTLES_MIN_BED_H_M = -12.0;
export const LAGOON_TURTLES_MAX_BED_H_M = -1.2;

/** Neighbor water check threshold (m): `>= 3` of 4 neighbors must be `<= -0.8 m`. */
export const LAGOON_TURTLES_NEIGHBOR_WATER_H_M = -0.8;

/** Subsurface glide depth bounds (m below sea level `0`, strictly `0.5..4.0 m` deep). */
export const LAGOON_TURTLES_MIN_DEPTH_M = 0.5;
export const LAGOON_TURTLES_MAX_DEPTH_M = 4.0;

/** WCAG 2.3.1 calm rhythmic fore-flipper stroke frequency bounds (Hz). */
export const LAGOON_TURTLES_MIN_STROKE_HZ = 0.24;
export const LAGOON_TURTLES_MAX_STROKE_HZ = 0.44;

/** Hue-preserving WCAG-calm linear HDR radiance cap. */
export const LAGOON_TURTLES_HDR_CAP = 0.44;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const LAGOON_TURTLES_FROZEN_TIME_S = 22.8;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Arid, polar & volcanic generators strictly excluded with 0 draws. */
const EXCLUDED_BIOME_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
  'glacial-icecap-v1',
  'badlands-hoodoos-v1',
]);

/** Warm reef, coral-atoll & archipelago generators celebrated with fuller turtle presence. */
const REEF_RICH_GENERATORS = new Set<string>([
  'coral-atoll-v1',
  'archipelago-v1',
  'braided-delta-v1',
  'sea-stacks-v1',
  'limestone-cenotes-v1',
  'ring-v1',
  'oneill-banded-v1',
]);

export type LagoonTurtlesSkipReason =
  | 'none'
  | 'inactive'
  | 'excluded-biome'
  | 'wrecked'
  | 'night'
  | 'high-altitude'
  | 'no-shallows'
  | 'zero-viewport';

export interface LagoonTurtlesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: LagoonTurtlesSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type LagoonTurtlesHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default bathymetry/terrain sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultLagoonTurtlesHeightSampler(ring: RingSpec, absS: number, u: number): number {
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const sOff = absS - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOff, u, 0);
}

// ---------------------------------------------------------------------------
// Deterministic 64-bit SplitMix hashing & wrap math
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;

function mix64(x: bigint): bigint {
  let z = (x + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function hashToUnit(h: bigint): number {
  return Number(h & 0x1fffffffn) / 0x20000000;
}

function floorMod(x: number, m: number): number {
  if (m <= 0 || !Number.isFinite(m)) return x;
  const r = x % m;
  return r < 0 ? r + m : r;
}

/** Shortest signed circumferential delta `targetS - refS` wrapped into `[-C/2, +C/2)`. */
export function wrapDeltaS(refS: number, targetS: number, circumferenceM: number): number {
  if (circumferenceM <= 0 || !Number.isFinite(circumferenceM)) return targetS - refS;
  let d = (targetS - refS) % circumferenceM;
  const half = circumferenceM * 0.5;
  if (d >= half) d -= circumferenceM;
  if (d < -half) d += circumferenceM;
  return d;
}

/**
 * Returns `true` if `absS` (plus `±marginM` swim/shell safety envelope) falls inside or within
 * `1.5%` of an O'Neill Option B recessed `-8 m` glass window strip (normalizing both even `6`
 * and odd `3` bands via `windowBandPairCount` + `isOneillWindowStrip`).
 */
export function isLagoonTurtlesInOneillWindow(ring: RingSpec, absS: number, marginM = 0): boolean {
  if (windowBandPairCount(ring) <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absS, C) / C;
  const extraFrac = marginM > 0 ? Math.min(0.25, marginM / C) : 0;
  const margin = ONEILL_WINDOW_MARGIN_FRAC + extraFrac;
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}

/** Static habitat/generator/flag skip check (0 probes, 0 draws, 0 `writeBuffer`). */
export function lagoonTurtlesStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): LagoonTurtlesSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (ring.oceanFraction !== undefined && ring.oceanFraction <= 0.01) return 'excluded-biome';
  const gen = ring.generator ?? '';
  if (EXCLUDED_BIOME_GENERATORS.has(gen)) return 'excluded-biome';
  return 'none';
}

// ---------------------------------------------------------------------------
// Preallocated scratch & warm-frame 0-probe caching
// ---------------------------------------------------------------------------

export interface LagoonTurtleRecord {
  /** Absolute circumferential coordinate (m). */
  absS: number;
  /** Cross-ring coordinate (m). */
  u: number;
  /** Subsurface glide elevation (m, strictly -4.0..-0.5 m below sea level). */
  subHM: number;
  /** Carapace length scale (m, 1.15..1.95 m). */
  shellLenM: number;
  /** Base cruise heading azimuth (rad). */
  headingRad: number;
  /** Smooth figure-8 / elliptical cruise span (m, 5.0..11.0 m). */
  swimSpanM: number;
  /** Calm WCAG 2.3.1 fore-flipper stroke frequency (Hz, 0.24..0.44). */
  strokeFreqHz: number;
  /** Normalized phase [0, 1). */
  phase: number;
  /** Carapace warm amber-olive palette variant [0, 1). */
  variant: number;
  /** Angular cruise speed around the shallow glide loop (rad/s, 0.14..0.28). */
  speedRadS: number;
  /** Sunlight clarity factor [0.65, 1.0] based on subsurface depth. */
  depthVis: number;
}

const MAX_CACHED_TURTLES = LAGOON_TURTLES_MAX_INSTANCES * 2;

export interface LagoonTurtlesScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached sea-turtle records for warm-frame 0-probe packing. */
  readonly records: LagoonTurtleRecord[];
  /** Number of valid cached sea-turtle records. */
  recordCount: number;
  /** Last ring/world fingerprint for shallow-reef cell window invalidation. */
  cacheKey: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Dedicated ring/world fingerprint + camera ground height cache for 0-probe AGL checks. */
  cacheCamGroundKey: string;
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local shallow-reef cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
}

export function createLagoonTurtlesScratch(): LagoonTurtlesScratch {
  const records: LagoonTurtleRecord[] = new Array(MAX_CACHED_TURTLES);
  for (let i = 0; i < MAX_CACHED_TURTLES; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      subHM: -1.6,
      shellLenM: 1.5,
      headingRad: 0,
      swimSpanM: 7.5,
      strokeFreqHz: 0.32,
      phase: 0,
      variant: 0,
      speedRadS: 0.2,
      depthVis: 0.9,
    };
  }
  return {
    packed: new Float32Array(LAGOON_TURTLES_MAX_INSTANCES * LAGOON_TURTLES_INSTANCE_FLOATS),
    records,
    recordCount: 0,
    cacheKey: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheCamGroundKey: '',
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: new Int32Array(MAX_CACHED_TURTLES),
    sortDistSq: new Float32Array(MAX_CACHED_TURTLES),
  };
}

export interface PackLagoonTurtlesResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: LagoonTurtlesSkipReason;
}

function ringCacheKey(ring: RingSpec): string {
  return [
    ring.seed.toString(),
    ring.circumferenceM,
    ring.widthM,
    ring.ends ?? '',
    ring.bands ?? 0,
    ring.generator ?? '',
    ring.condition ?? '',
  ].join('|');
}

/**
 * Resolves camera AGL (metres above local sea/ground level) with a dedicated warm-frame `0`-probe
 * cache (`cacheCamGroundKey`), so steady frames — including high-altitude `AGL > 160 m` skips —
 * perform zero bathymetry probes until the camera moves `> 6 m` horizontally or the ring changes.
 */
export function resolveLagoonTurtlesAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: LagoonTurtlesScratch,
  heightSampler: LagoonTurtlesHeightSampler = defaultLagoonTurtlesHeightSampler,
): number {
  const key = ringCacheKey(ring);
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || scratch.cacheCamGroundKey !== key;
  if (!needsGroundProbe && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const ds = wrapDeltaS(scratch.cacheCamGroundS, camAbsS, circumferenceM);
    const du = camU - scratch.cacheCamGroundU;
    if (ds * ds + du * du > 36) {
      needsGroundProbe = true;
    }
  }
  if (needsGroundProbe) {
    const rawH = heightSampler(ring, camAbsS, camU);
    scratch.cacheCamGroundKey = key;
    scratch.cacheCamGroundH = Number.isFinite(rawH) ? Math.max(0, rawH) : 0;
    scratch.cacheCamGroundS = camAbsS;
    scratch.cacheCamGroundU = camU;
    scratch.cacheCamGroundValid = true;
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes sunlit shallow turquoise reef & atoll water (`-12.0 m <= h <= -1.2 m` with `>= 3` water
 * neighbors `<= -0.8 m`) in a concentric outward wrap-safe `36 m` cell window, caches deterministic
 * sea-turtle glide records, and packs up to `cap` visible instances into `scratch.packed` with zero
 * per-frame heap allocations.
 */
export function packLagoonTurtlesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: LagoonTurtlesScratch,
  heightSampler: LagoonTurtlesHeightSampler = defaultLagoonTurtlesHeightSampler,
): PackLagoonTurtlesResult {
  const staticSkip = lagoonTurtlesStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return { visibleCount: 0, cacheHit: false, skipReason: staticSkip };
  }

  const aglM = resolveLagoonTurtlesAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > LAGOON_TURTLES_MAX_AGL_M) {
    return { visibleCount: 0, cacheHit: true, skipReason: 'high-altitude' };
  }

  const circumferenceM = ring.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { visibleCount: 0, cacheHit: false, skipReason: 'no-shallows' };
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / LAGOON_TURTLES_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / LAGOON_TURTLES_CELL_M);
  const key = ringCacheKey(ring);

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheKey === key &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  if (!cacheHit) {
    scratch.cacheKey = key;
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 40);
    const probeStep = 8.0;
    const genId = ring.generator ?? 'ring-v1';
    const isReefRich = REEF_RICH_GENERATORS.has(genId) || genId === '';
    const spawnChance = isReefRich ? 0.72 : 0.42;
    const windowPairs = windowBandPairCount(ring);

    const wasmScan = beginLagoonTurtlesColdScanWasm(
      scratch,
      camCellS,
      camCellU,
      cellsAround,
      actualCellS,
      circumferenceM,
      uLimit,
      spawnChance,
      isReefRich,
      windowPairs,
      ring.seed,
    );
    if (wasmScan) {
      let accCount = 0;
      let projectedRecords = 0;
      for (let k = 0; k < wasmScan.candCount && projectedRecords < MAX_CACHED_TURTLES; k++) {
        const cellCenterS = wasmScan.candCenterS[k] as number;
        const cellCenterU = wasmScan.candCenterU[k] as number;
        const centerH = heightSampler(ring, cellCenterS, cellCenterU);
        if (
          !Number.isFinite(centerH) ||
          centerH < LAGOON_TURTLES_MIN_BED_H_M ||
          centerH > LAGOON_TURTLES_MAX_BED_H_M
        ) {
          continue;
        }
        let wetNeighbors = 0;
        if (
          heightSampler(ring, floorMod(cellCenterS + probeStep, circumferenceM), cellCenterU) <=
          LAGOON_TURTLES_NEIGHBOR_WATER_H_M
        ) {
          wetNeighbors++;
        }
        if (
          heightSampler(ring, floorMod(cellCenterS - probeStep, circumferenceM), cellCenterU) <=
          LAGOON_TURTLES_NEIGHBOR_WATER_H_M
        ) {
          wetNeighbors++;
        }
        if (
          heightSampler(ring, cellCenterS, cellCenterU + probeStep) <=
          LAGOON_TURTLES_NEIGHBOR_WATER_H_M
        ) {
          wetNeighbors++;
        }
        if (
          heightSampler(ring, cellCenterS, cellCenterU - probeStep) <=
          LAGOON_TURTLES_NEIGHBOR_WATER_H_M
        ) {
          wetNeighbors++;
        }
        if (wetNeighbors < 3) continue;

        wasmScan.accCandIndex[accCount] = k;
        wasmScan.accCenterH[accCount] = centerH;
        accCount++;
        projectedRecords += wasmScan.candChildCount[k] as number;
      }
      wasmScan.commit(accCount);
    } else {
      const seedBig = (BigInt.asUintN(64, ring.seed) * 0x517cc1b727220a95n) & MASK64;

      // Concentric outward ring scan for symmetric 360° coverage even when hitting MAX_CACHED_TURTLES.
      for (
        let ringDist = 0;
        ringDist <= LAGOON_TURTLES_CELL_RADIUS && scratch.recordCount < MAX_CACHED_TURTLES;
        ringDist++
      ) {
        for (
          let duCell = -ringDist;
          duCell <= ringDist && scratch.recordCount < MAX_CACHED_TURTLES;
          duCell++
        ) {
          for (
            let dsCell = -ringDist;
            dsCell <= ringDist && scratch.recordCount < MAX_CACHED_TURTLES;
            dsCell++
          ) {
            if (Math.max(Math.abs(dsCell), Math.abs(duCell)) !== ringDist) continue;

            const cellS = floorMod(camCellS + dsCell, cellsAround);
            const cellU = camCellU + duCell;
            const cellCenterS = (cellS + 0.5) * actualCellS;
            const cellCenterU = (cellU + 0.5) * LAGOON_TURTLES_CELL_M;

            if (Math.abs(cellCenterU) > uLimit) continue;

            // Strict O'Neill Option B pre-probe window exclusion so recessed -8 m glass never probes.
            if (isLagoonTurtlesInOneillWindow(ring, cellCenterS, actualCellS * 0.5)) continue;

            const cellHash = mix64(
              seedBig ^
                (BigInt(cellS) * 0x9e3779b185ebca87n) ^
                (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
            );
            if (hashToUnit(cellHash) > spawnChance) continue;

            const centerH = heightSampler(ring, cellCenterS, cellCenterU);
            if (
              !Number.isFinite(centerH) ||
              centerH < LAGOON_TURTLES_MIN_BED_H_M ||
              centerH > LAGOON_TURTLES_MAX_BED_H_M
            ) {
              continue;
            }

            // Require >= 3 of 4 orthogonal neighbors to also be shallow/open water (<= -0.8 m).
            let wetNeighbors = 0;
            if (
              heightSampler(ring, floorMod(cellCenterS + probeStep, circumferenceM), cellCenterU) <=
              LAGOON_TURTLES_NEIGHBOR_WATER_H_M
            ) {
              wetNeighbors++;
            }
            if (
              heightSampler(ring, floorMod(cellCenterS - probeStep, circumferenceM), cellCenterU) <=
              LAGOON_TURTLES_NEIGHBOR_WATER_H_M
            ) {
              wetNeighbors++;
            }
            if (
              heightSampler(ring, cellCenterS, cellCenterU + probeStep) <=
              LAGOON_TURTLES_NEIGHBOR_WATER_H_M
            ) {
              wetNeighbors++;
            }
            if (
              heightSampler(ring, cellCenterS, cellCenterU - probeStep) <=
              LAGOON_TURTLES_NEIGHBOR_WATER_H_M
            ) {
              wetNeighbors++;
            }
            if (wetNeighbors < 3) continue;

            // 1-2 gliding sea turtles per qualifying shallow reef cell (solo or loose cruising pair).
            const countHash = mix64(cellHash ^ 0x243f6a8885a308d3n);
            const countInCell = isReefRich && hashToUnit(countHash) < 0.42 ? 2 : 1;

            for (let k = 0; k < countInCell && scratch.recordCount < MAX_CACHED_TURTLES; k++) {
              const h0 = mix64(cellHash ^ (BigInt(k + 1) * 0x13198a2e03707344n));
              const h1 = mix64(h0 ^ 0xa4093822299f31d0n);
              const h2 = mix64(h1 ^ 0x082efa98ec4e6c89n);
              const h3 = mix64(h2 ^ 0x452821e638d01377n);

              const jitterS = (hashToUnit(h0) - 0.5) * actualCellS * 0.72;
              const jitterU = (hashToUnit(h0 >> 17n) - 0.5) * LAGOON_TURTLES_CELL_M * 0.72;
              const absS = floorMod(cellCenterS + jitterS, circumferenceM);
              const u = cellCenterU + jitterU;
              if (Math.abs(u) > uLimit) continue;

              const shellLenM = 1.15 + hashToUnit(h1) * 0.8; // 1.15..1.95 m
              const swimSpanM = 5.0 + hashToUnit(h1 >> 17n) * 6.0; // 5.0..11.0 m

              // Guard anchor + full ±swimSpanM + shellLenM envelope against O'Neill Option B glass!
              if (isLagoonTurtlesInOneillWindow(ring, absS, swimSpanM + shellLenM)) continue;

              // Keep turtle strictly 0.5..4.0 m below sea level and >= 0.35 m clear above local bed.
              const maxSafeDepth = Math.min(
                LAGOON_TURTLES_MAX_DEPTH_M,
                Math.max(LAGOON_TURTLES_MIN_DEPTH_M, -centerH - 0.35),
              );
              const depthM =
                LAGOON_TURTLES_MIN_DEPTH_M +
                hashToUnit(h2) * Math.max(0, maxSafeDepth - LAGOON_TURTLES_MIN_DEPTH_M);
              const subHM = -depthM;

              const headingRad = hashToUnit(h2 >> 17n) * Math.PI * 2;
              const strokeFreqHz =
                LAGOON_TURTLES_MIN_STROKE_HZ +
                hashToUnit(h3) * (LAGOON_TURTLES_MAX_STROKE_HZ - LAGOON_TURTLES_MIN_STROKE_HZ);
              const phase = hashToUnit(h3 >> 17n);
              const variant = hashToUnit(mix64(h3 ^ 0xbe5466cf34e90c6cn));
              const speedRadS = 0.14 + hashToUnit(mix64(h2 ^ 0xc0ac29b7c97c50ddn)) * 0.14;
              const depthVis = Math.max(0.65, 1.0 - (depthM - 0.5) * 0.09);

              const rec = scratch.records[scratch.recordCount];
              if (!rec) break;
              rec.absS = absS;
              rec.u = u;
              rec.subHM = subHM;
              rec.shellLenM = shellLenM;
              rec.headingRad = headingRad;
              rec.swimSpanM = swimSpanM;
              rec.strokeFreqHz = strokeFreqHz;
              rec.phase = phase;
              rec.variant = variant;
              rec.speedRadS = speedRadS;
              rec.depthVis = depthVis;
              scratch.recordCount++;
            }
          }
        }
      }
      markLagoonTurtlesScratchUpdated(scratch);
    }
  }

  if (scratch.recordCount <= 0) {
    return { visibleCount: 0, cacheHit, skipReason: 'no-shallows' };
  }

  const cap = quality === 'low' ? LAGOON_TURTLES_CAPS.low : LAGOON_TURTLES_CAPS.high;
  const wasmVisible = packLagoonTurtlesWasm(
    scratch,
    camAbsS,
    camU,
    circumferenceM,
    LAGOON_TURTLES_MAX_RADIUS_M,
    cap,
  );
  if (wasmVisible >= 0) {
    return {
      visibleCount: wasmVisible,
      cacheHit,
      skipReason: wasmVisible === 0 ? 'no-shallows' : 'none',
    };
  }

  const maxRadiusSq = LAGOON_TURTLES_MAX_RADIUS_M * LAGOON_TURTLES_MAX_RADIUS_M;
  let candCount = 0;

  for (let i = 0; i < scratch.recordCount; i++) {
    const rec = scratch.records[i];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const distSq = ds * ds + du * du;
    if (distSq > maxRadiusSq) continue;
    scratch.sortIdx[candCount] = i;
    scratch.sortDistSq[candCount] = distSq;
    candCount++;
  }

  if (candCount <= 0) {
    return { visibleCount: 0, cacheHit, skipReason: 'no-shallows' };
  }

  // Insertion sort closest-first when candidates exceed quality cap (<= 128 elements, zero alloc).
  if (candCount > cap) {
    for (let i = 1; i < candCount; i++) {
      const idx = scratch.sortIdx[i] ?? 0;
      const d = scratch.sortDistSq[i] ?? 0;
      let j = i - 1;
      while (j >= 0 && (scratch.sortDistSq[j] ?? 0) > d) {
        scratch.sortIdx[j + 1] = scratch.sortIdx[j] ?? 0;
        scratch.sortDistSq[j + 1] = scratch.sortDistSq[j] ?? 0;
        j--;
      }
      scratch.sortIdx[j + 1] = idx;
      scratch.sortDistSq[j + 1] = d;
    }
  }

  const visibleCount = Math.min(candCount, cap);
  const out = scratch.packed;
  for (let i = 0; i < visibleCount; i++) {
    const rec = scratch.records[scratch.sortIdx[i] ?? 0];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const base = i * LAGOON_TURTLES_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = rec.subHM;
    out[base + 3] = rec.shellLenM;
    out[base + 4] = rec.headingRad;
    out[base + 5] = rec.swimSpanM;
    out[base + 6] = rec.strokeFreqHz;
    out[base + 7] = rec.phase;
    out[base + 8] = rec.variant;
    out[base + 9] = rec.speedRadS;
    out[base + 10] = rec.depthVis;
    out[base + 11] = 0;
  }

  return { visibleCount, cacheHit, skipReason: 'none' };
}
