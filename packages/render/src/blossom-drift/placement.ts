// Deterministic wind-swept forest blossom petals & golden leaf drift (`?flags=blossom-drift`,
// order 319 = PASS_ORDER.clouds + 9). Zero per-frame heap allocations on warm frames (cached per
// 18 m camera cell; wrap-safe across s = 0 / C via `floorMod`/`wrapDeltaS`), strictly excludes
// ocean, bare high snow, high altitude (> 110 m AGL), and O'Neill Option B glass window strips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  BLOSSOM_DRIFT_WASM_MAX_CAP,
  type BlossomDriftWasmRuntime,
  getBlossomDriftWasmRuntime,
  invalidateBlossomDriftWasmOwner,
} from './wasm/index.ts';

/** Feature flag gating wind-swept forest blossom petals & golden leaf drift. */
export const BLOSSOM_DRIFT_FLAG = 'blossom-drift';

/** Pass order (319): cleanly between canopy-mist (318) and micro-life (320). */
export const BLOSSOM_DRIFT_PASS_ORDER = PASS_ORDER.clouds + 9;

/** Maximum concurrent tumbling petals & golden leaves drawn in 1 single instanced draw call. */
export const BLOSSOM_DRIFT_MAX_INSTANCES = 192;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const BLOSSOM_DRIFT_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const BLOSSOM_DRIFT_INSTANCE_BYTES = BLOSSOM_DRIFT_INSTANCE_FLOATS * 4;

/** Wrap-safe woodland probe cell size (metres). */
export const BLOSSOM_DRIFT_CELL_M = 18;

/** Half-width of local cell window around camera (`±5` cells = `~90 m` radius). */
export const BLOSSOM_DRIFT_CELL_RADIUS = 5;

/** Maximum horizontal radius from camera for visible petals & leaves (metres). */
export const BLOSSOM_DRIFT_MAX_RADIUS_M = 90;

/** Temperate wooded lowland elevation bounds (metres, clamped below climate snowline). */
export const BLOSSOM_DRIFT_MIN_GROUND_M = 3.0;
export const BLOSSOM_DRIFT_MAX_GROUND_M = 380.0;

/** Above-ground altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const BLOSSOM_DRIFT_MAX_AGL_M = 110;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const BLOSSOM_DRIFT_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const BLOSSOM_DRIFT_FROZEN_TIME_S = 19.75;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type BlossomDriftSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-woodland';

export interface BlossomDriftPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastSkippedReason: BlossomDriftSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable terrain height sampler `(ring, absS, u) -> heightM` (zero allocations). */
export type BlossomHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default height sampler delegating to `@arcward/render`'s `syntheticHeightAt`. */
export function defaultBlossomHeightSampler(ring: RingSpec, absS: number, u: number): number {
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const sOff = absS - ts0 * TILE_BASE_M;
  return syntheticHeightAt(ring, ts0, sOff, u, 0);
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
 * Climate-adapted woodland snowline ceiling (metres): capped at `380 m` and strictly below snowline
 * (with graceful scaling on closed O'Neill cylinders).
 */
export function computeBlossomCeilingM(ring: RingSpec): number {
  const lum =
    Number.isFinite(ring.star?.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1.0;
  const climateSnowline = 210 + 170 * smoothstep(0.45, 1.85, lum);
  const capped = Math.min(BLOSSOM_DRIFT_MAX_GROUND_M, climateSnowline);
  if (ring.ends === 'caps') {
    const rCap = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM * 0.14 : 260;
    return Math.max(85, Math.min(capped, rCap));
  }
  return capped;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`bands >= 2`).
 */
export function isBlossomInOneillWindow(ring: RingSpec, absSM: number): boolean {
  if (windowBandPairCount(ring) <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / windowBandPairCount(ring);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}

/**
 * Computes smooth `[0, 1]` solar illumination metric (`0.18` soft twilight/archlight floor at night,
 * `1.0` sunlit brilliance at noon).
 */
export function computeBlossomDaylight(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : -0.2;
  return clamp01(vis * smoothstep(-0.06, 0.34, elev));
}

/**
 * Fast-skip gate evaluated before any woodland probes or GPU draws.
 */
export function blossomDriftSkipReason(
  ring: RingSpec,
  camAglM: number,
  enabled = true,
): BlossomDriftSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const air = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (air <= BLOSSOM_DRIFT_MIN_AIR_DENSITY) return 'airless';
  if (!Number.isFinite(camAglM) || camAglM > BLOSSOM_DRIFT_MAX_AGL_M || camAglM < -15) {
    return 'high-altitude';
  }
  return 'none';
}

/**
 * Pre-allocated woodland anchor cache + GPU instance upload staging buffer (zero per-frame heap
 * allocations on warm frames).
 */
export interface BlossomDriftScratch {
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorGroundH: Float32Array;
  readonly anchorBaseAgl: Float32Array;
  readonly anchorFallSpeed: Float32Array;
  readonly anchorDriftSpeed: Float32Array;
  readonly anchorTumbleHz: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorKind: Uint8Array;
  readonly anchorHueSeed: Float32Array;
  readonly anchorSizeM: Float32Array;
  readonly anchorAspect: Float32Array;
  anchorCount: number;

  cachedRing: RingSpec | null;
  cachedSeed: bigint;
  cachedC: number;
  cachedBands: number;
  cachedEnds: string;
  cachedSampler: BlossomHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  lastCacheHit: boolean;
  lastProbeCount: number;

  readonly instances: Float32Array;
  readonly capacity: number;
}

export function createBlossomDriftScratch(
  capacity = BLOSSOM_DRIFT_MAX_INSTANCES,
): BlossomDriftScratch {
  const cap = Math.max(1, Math.floor(capacity));
  return {
    anchorAbsS: new Float64Array(cap),
    anchorU: new Float32Array(cap),
    anchorGroundH: new Float32Array(cap),
    anchorBaseAgl: new Float32Array(cap),
    anchorFallSpeed: new Float32Array(cap),
    anchorDriftSpeed: new Float32Array(cap),
    anchorTumbleHz: new Float32Array(cap),
    anchorPhaseRad: new Float32Array(cap),
    anchorKind: new Uint8Array(cap),
    anchorHueSeed: new Float32Array(cap),
    anchorSizeM: new Float32Array(cap),
    anchorAspect: new Float32Array(cap),
    anchorCount: 0,
    cachedRing: null,
    cachedSeed: 0n,
    cachedC: 0,
    cachedBands: -1,
    cachedEnds: '',
    cachedSampler: null,
    cachedCellS: Number.NaN,
    cachedCellU: Number.NaN,
    lastCacheHit: false,
    lastProbeCount: 0,
    instances: new Float32Array(cap * BLOSSOM_DRIFT_INSTANCE_FLOATS),
    capacity: cap,
  };
}

function copyWasmAnchorsToScratch(
  rt: BlossomDriftWasmRuntime,
  scratch: BlossomDriftScratch,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    scratch.anchorAbsS[i] = rt.anchorAbsS[i] as number;
    scratch.anchorU[i] = rt.anchorU[i] as number;
    scratch.anchorGroundH[i] = rt.anchorGroundH[i] as number;
    scratch.anchorBaseAgl[i] = rt.anchorBaseAgl[i] as number;
    scratch.anchorFallSpeed[i] = rt.anchorFallSpeed[i] as number;
    scratch.anchorDriftSpeed[i] = rt.anchorDriftSpeed[i] as number;
    scratch.anchorTumbleHz[i] = rt.anchorTumbleHz[i] as number;
    scratch.anchorPhaseRad[i] = rt.anchorPhaseRad[i] as number;
    scratch.anchorKind[i] = rt.anchorKind[i] as number;
    scratch.anchorHueSeed[i] = rt.anchorHueSeed[i] as number;
    scratch.anchorSizeM[i] = rt.anchorSizeM[i] as number;
    scratch.anchorAspect[i] = rt.anchorAspect[i] as number;
  }
}

function copyScratchAnchorsToWasm(
  scratch: BlossomDriftScratch,
  rt: BlossomDriftWasmRuntime,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    rt.anchorAbsS[i] = scratch.anchorAbsS[i] ?? 0;
    rt.anchorU[i] = scratch.anchorU[i] ?? 0;
    rt.anchorGroundH[i] = scratch.anchorGroundH[i] ?? 20;
    rt.anchorBaseAgl[i] = scratch.anchorBaseAgl[i] ?? 8;
    rt.anchorFallSpeed[i] = scratch.anchorFallSpeed[i] ?? 0.8;
    rt.anchorDriftSpeed[i] = scratch.anchorDriftSpeed[i] ?? 2.8;
    rt.anchorTumbleHz[i] = scratch.anchorTumbleHz[i] ?? 1.8;
    rt.anchorPhaseRad[i] = scratch.anchorPhaseRad[i] ?? 0;
    rt.anchorKind[i] = scratch.anchorKind[i] ?? 0;
    rt.anchorHueSeed[i] = scratch.anchorHueSeed[i] ?? 0.5;
    rt.anchorSizeM[i] = scratch.anchorSizeM[i] ?? 0.24;
    rt.anchorAspect[i] = scratch.anchorAspect[i] ?? 0.7;
  }
}

/**
 * Pure TypeScript reference implementation of `packBlossomDriftInto` used as automatic fallback
 * when WebAssembly is disabled or capacities/coordinates exceed kernel bounds.
 */
export function packBlossomDriftIntoTs(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  sampler: BlossomHeightSampler,
  scratch: BlossomDriftScratch,
): number {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (C <= 0) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }

  const totalCellsS = Math.max(1, Math.round(C / BLOSSOM_DRIFT_CELL_M));
  const cellStepS = C / totalCellsS;
  const wrappedCamS = floorMod(camAbsS, C);
  const centerCellS = Math.floor(wrappedCamS / cellStepS) % totalCellsS;
  const centerCellU = Math.floor(camU / BLOSSOM_DRIFT_CELL_M);
  const bands = typeof ring.bands === 'number' ? ring.bands : 0;
  const ends = ring.ends ?? 'rim';

  const cacheHit =
    scratch.cachedRing === ring &&
    scratch.cachedSeed === ring.seed &&
    scratch.cachedC === C &&
    scratch.cachedBands === bands &&
    scratch.cachedEnds === ends &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === centerCellS &&
    scratch.cachedCellU === centerCellU;

  scratch.lastCacheHit = cacheHit;

  if (!cacheHit) {
    invalidateBlossomDriftWasmOwner(scratch);
    scratch.cachedRing = ring;
    scratch.cachedSeed = ring.seed;
    scratch.cachedC = C;
    scratch.cachedBands = bands;
    scratch.cachedEnds = ends;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = centerCellS;
    scratch.cachedCellU = centerCellU;

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
    const ceilingM = computeBlossomCeilingM(ring);
    const seed = ring.seed;
    const R = BLOSSOM_DRIFT_CELL_RADIUS;
    const cap = scratch.capacity;
    let count = 0;
    let probes = 0;

    for (let du = -R; du <= R && count < cap; du++) {
      const cu = centerCellU + du;
      const cellCenterU = (cu + 0.5) * BLOSSOM_DRIFT_CELL_M;
      if (halfW > 0 && Math.abs(cellCenterU) > halfW - BLOSSOM_DRIFT_CELL_M) continue;

      for (let ds = -R; ds <= R && count < cap; ds++) {
        if (ds * ds + du * du > R * R + 2) continue;

        const cs = (((centerCellS + ds) % totalCellsS) + totalCellsS) % totalCellsS;
        const cellCenterS = (cs + 0.5) * cellStepS;

        // Strict O'Neill Option B window-strip exclusion
        if (isBlossomInOneillWindow(ring, cellCenterS)) continue;

        probes++;
        const groundH = sampler(ring, cellCenterS, cellCenterU);
        if (
          !Number.isFinite(groundH) ||
          groundH < BLOSSOM_DRIFT_MIN_GROUND_M ||
          groundH > ceilingM
        ) {
          continue;
        }

        const cellKey =
          (seed ^
            (BigInt(cs) * 0x517cc1b727220a95n) ^
            (BigInt(cu + 0x40000000) * 0x2545f4914f6cdd1dn)) &
          MASK64;
        const hCell = mix64(cellKey);
        const perCell = u01(hCell) < 0.5 ? 2 : 3;

        for (let k = 0; k < perCell && count < cap; k++) {
          const hk = mix64(hCell ^ (BigInt(k + 1) * 0x94d049bb133111ebn));
          const h2 = mix64(hk ^ 0xbf58476d1ce4e5b9n);
          const h3 = mix64(h2 ^ 0x9e3779b97f4a7c15n);

          const offS = (u01(hk) - 0.5) * cellStepS * 0.9;
          const offU = (u01(h2) - 0.5) * BLOSSOM_DRIFT_CELL_M * 0.9;
          const anchorS = floorMod(cellCenterS + offS, C);
          if (isBlossomInOneillWindow(ring, anchorS)) continue;
          const anchorU = cellCenterU + offU;

          // 55% sakura blossom petals, 45% golden woodland leaf flakes
          const kind = u01(h3) < 0.55 ? 0 : 1;
          const baseAgl = 1.0 + u01(mix64(hk ^ 0x11n)) * 25.0; // 1..26 m AGL
          const fallSpeed = 0.45 + u01(mix64(h2 ^ 0x22n)) * 0.9; // 0.45..1.35 m/s
          const driftSpeed = 1.8 + u01(mix64(h3 ^ 0x33n)) * 2.8; // 1.8..4.6 m/s spinward breeze
          const tumbleHz = 1.2 + u01(mix64(hk ^ 0x44n)) * 1.9;
          const sizeM =
            kind === 0
              ? 0.19 + u01(mix64(h2 ^ 0x55n)) * 0.11
              : 0.22 + u01(mix64(h2 ^ 0x55n)) * 0.12;
          const aspect = kind === 0 ? 0.78 : 0.58;

          scratch.anchorAbsS[count] = anchorS;
          scratch.anchorU[count] = anchorU;
          scratch.anchorGroundH[count] = groundH;
          scratch.anchorBaseAgl[count] = baseAgl;
          scratch.anchorFallSpeed[count] = fallSpeed;
          scratch.anchorDriftSpeed[count] = driftSpeed;
          scratch.anchorTumbleHz[count] = tumbleHz;
          scratch.anchorPhaseRad[count] = u01(mix64(h3 ^ 0x66n)) * Math.PI * 2;
          scratch.anchorKind[count] = kind;
          scratch.anchorHueSeed[count] = u01(mix64(hk ^ 0x77n));
          scratch.anchorSizeM[count] = sizeM;
          scratch.anchorAspect[count] = aspect;
          count++;
        }
      }
    }

    scratch.anchorCount = count;
    scratch.lastProbeCount = probes;
  } else {
    scratch.lastProbeCount = 0;
  }

  const maxR2 = BLOSSOM_DRIFT_MAX_RADIUS_M * BLOSSOM_DRIFT_MAX_RADIUS_M;
  const out = scratch.instances;
  let visible = 0;

  for (let i = 0; i < scratch.anchorCount; i++) {
    const aS = scratch.anchorAbsS[i] ?? 0;
    const aU = scratch.anchorU[i] ?? 0;
    const relS = wrapDeltaS(wrappedCamS, aS, C);
    const relU = aU - camU;
    if (relS * relS + relU * relU > maxR2) continue;

    const base = visible * BLOSSOM_DRIFT_INSTANCE_FLOATS;
    out[base] = relS;
    out[base + 1] = relU;
    out[base + 2] = scratch.anchorGroundH[i] ?? 20;
    out[base + 3] = scratch.anchorBaseAgl[i] ?? 8;

    out[base + 4] = scratch.anchorFallSpeed[i] ?? 0.8;
    out[base + 5] = scratch.anchorDriftSpeed[i] ?? 2.8;
    out[base + 6] = scratch.anchorTumbleHz[i] ?? 1.8;
    out[base + 7] = scratch.anchorPhaseRad[i] ?? 0;

    out[base + 8] = scratch.anchorKind[i] ?? 0;
    out[base + 9] = scratch.anchorHueSeed[i] ?? 0.5;
    out[base + 10] = scratch.anchorSizeM[i] ?? 0.24;
    out[base + 11] = scratch.anchorAspect[i] ?? 0.7;
    visible++;
  }

  return visible;
}

/**
 * Populates `scratch.instances` for the current camera position with zero heap allocations.
 * Warm frames staying within the same `18 m` cell perform `0` height probes.
 */
export function packBlossomDriftInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  sampler: BlossomHeightSampler,
  scratch: BlossomDriftScratch,
): number {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (C <= 0) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }

  const totalCellsS = Math.max(1, Math.round(C / BLOSSOM_DRIFT_CELL_M));
  const cellStepS = C / totalCellsS;
  const wrappedCamS = floorMod(camAbsS, C);
  const centerCellS = Math.floor(wrappedCamS / cellStepS) % totalCellsS;
  const centerCellU = Math.floor(camU / BLOSSOM_DRIFT_CELL_M);

  const rt = getBlossomDriftWasmRuntime();
  if (
    rt === null ||
    scratch.capacity > BLOSSOM_DRIFT_WASM_MAX_CAP ||
    scratch.anchorCount > BLOSSOM_DRIFT_WASM_MAX_CAP ||
    !Number.isSafeInteger(totalCellsS) ||
    !Number.isFinite(wrappedCamS) ||
    !Number.isFinite(camU) ||
    Math.abs(centerCellU) + BLOSSOM_DRIFT_CELL_RADIUS >= 0x3fff0000
  ) {
    return packBlossomDriftIntoTs(ring, camAbsS, camU, sampler, scratch);
  }

  const bands = typeof ring.bands === 'number' ? ring.bands : 0;
  const ends = ring.ends ?? 'rim';

  const cacheHit =
    scratch.cachedRing === ring &&
    scratch.cachedSeed === ring.seed &&
    scratch.cachedC === C &&
    scratch.cachedBands === bands &&
    scratch.cachedEnds === ends &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === centerCellS &&
    scratch.cachedCellU === centerCellU;

  scratch.lastCacheHit = cacheHit;

  if (!cacheHit) {
    scratch.cachedRing = ring;
    scratch.cachedSeed = ring.seed;
    scratch.cachedC = C;
    scratch.cachedBands = bands;
    scratch.cachedEnds = ends;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = centerCellS;
    scratch.cachedCellU = centerCellU;

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
    const ceilingM = computeBlossomCeilingM(ring);
    const R = BLOSSOM_DRIFT_CELL_RADIUS;
    const cap = scratch.capacity;
    const pairs = windowBandPairCount(ring);
    const margin = pairs > 0 ? ONEILL_WINDOW_MARGIN_FRAC / pairs : 0;
    const uSeed = BigInt.asUintN(64, ring.seed);
    rt.exports.beginRebuild(
      Number(uSeed & 0xffffffffn) | 0,
      Number((uSeed >> 32n) & 0xffffffffn) | 0,
      C,
      pairs,
      margin,
    );

    let count = 0;
    let probes = 0;

    for (let du = -R; du <= R && count < cap; du++) {
      const cu = centerCellU + du;
      const cellCenterU = (cu + 0.5) * BLOSSOM_DRIFT_CELL_M;
      if (halfW > 0 && Math.abs(cellCenterU) > halfW - BLOSSOM_DRIFT_CELL_M) continue;

      for (let ds = -R; ds <= R && count < cap; ds++) {
        if (ds * ds + du * du > R * R + 2) continue;

        const cs = (((centerCellS + ds) % totalCellsS) + totalCellsS) % totalCellsS;
        const cellCenterS = (cs + 0.5) * cellStepS;

        // Strict O'Neill Option B window-strip exclusion
        if (pairs > 0 && rt.exports.isWindowStrip(cellCenterS) !== 0) continue;

        probes++;
        const groundH = sampler(ring, cellCenterS, cellCenterU);
        if (
          !Number.isFinite(groundH) ||
          groundH < BLOSSOM_DRIFT_MIN_GROUND_M ||
          groundH > ceilingM
        ) {
          continue;
        }

        count = rt.exports.emitCell(
          count,
          cap,
          cs,
          cu,
          cellCenterS,
          cellCenterU,
          cellStepS,
          groundH,
        );
      }
    }

    if (count > 0) {
      copyWasmAnchorsToScratch(rt, scratch, count);
    }
    scratch.anchorCount = count;
    scratch.lastProbeCount = probes;
    rt.owner = scratch;
  } else {
    scratch.lastProbeCount = 0;
    if (rt.owner !== scratch) {
      if (scratch.anchorCount > 0) {
        copyScratchAnchorsToWasm(scratch, rt, scratch.anchorCount);
      }
      rt.owner = scratch;
    }
  }

  const anchorCount = scratch.anchorCount;
  if (anchorCount <= 0) {
    return 0;
  }

  const maxR2 = BLOSSOM_DRIFT_MAX_RADIUS_M * BLOSSOM_DRIFT_MAX_RADIUS_M;
  const visible = rt.exports.packVisible(anchorCount, wrappedCamS, camU, C, maxR2);
  const out = scratch.instances;
  const src = rt.outInstances;
  for (let i = 0; i < visible; i++) {
    const b = i * BLOSSOM_DRIFT_INSTANCE_FLOATS;
    out[b] = src[b] as number;
    out[b + 1] = src[b + 1] as number;
    out[b + 2] = src[b + 2] as number;
    out[b + 3] = src[b + 3] as number;
    out[b + 4] = src[b + 4] as number;
    out[b + 5] = src[b + 5] as number;
    out[b + 6] = src[b + 6] as number;
    out[b + 7] = src[b + 7] as number;
    out[b + 8] = src[b + 8] as number;
    out[b + 9] = src[b + 9] as number;
    out[b + 10] = src[b + 10] as number;
    out[b + 11] = src[b + 11] as number;
  }
  return visible;
}
