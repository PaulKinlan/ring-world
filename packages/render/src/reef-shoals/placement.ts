// Deterministic shallow-lagoon fish shoals & gliding manta silhouettes (`?flags=reef-shoals`,
// order 285 = PASS_ORDER.water + 5). Zero per-frame heap allocations on warm frames (cached per
// 36 m camera cell; wrap-safe across s = 0 / C via `floorMod` / `wrapDeltaS`), strictly excludes
// dry land, deep ocean, and O'Neill Option B window strips (explicit `bands >= 2` or defaulted
// `ends: 'caps'` + `generator: 'oneill-banded-v1'`).
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating coastal shallow-lagoon fish shoals & gliding manta silhouettes. */
export const REEF_SHOALS_FLAG = 'reef-shoals';

/** Pass order (285): right after water (280) & coastal-surf (284), before sea-traffic (286). */
export const REEF_SHOALS_PASS_ORDER = PASS_ORDER.water + 5;

/** Maximum concurrent instanced shoals & manta rays drawn in 1 single instanced draw call. */
export const REEF_SHOALS_MAX_INSTANCES = 128;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const REEF_SHOALS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const REEF_SHOALS_INSTANCE_BYTES = REEF_SHOALS_INSTANCE_FLOATS * 4;

/** Wrap-safe shallow-shelf probe cell size (metres). */
export const REEF_SHOALS_CELL_M = 36;

/** Half-width of local cell window around camera (`±6` cells = `~220 m` radius). */
export const REEF_SHOALS_CELL_RADIUS = 6;

/** Maximum horizontal radius from camera for visible shoals & mantas (metres). */
export const REEF_SHOALS_MAX_RADIUS_M = 216;

/** Shallow coastal lagoon seabed range (metres, signed raw elevation below sea level h = 0). */
export const REEF_SHOALS_MIN_BED_M = -16.0;
export const REEF_SHOALS_MAX_BED_M = -1.2;

/** Camera above-water altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const REEF_SHOALS_MAX_AGL_M = 350;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const REEF_SHOALS_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const REEF_SHOALS_FROZEN_TIME_S = 22.4;

/** Linear HDR radiance ceiling for sunlit turquoise/silver dorsal glints (`RS_HDR_CAP`). */
export const REEF_SHOALS_HDR_CAP = 1.35;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type ReefShoalsSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-shallows';

export interface ReefShoalsPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastSkippedReason: ReefShoalsSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable signed raw bathymetry sampler `(ring, absS, u) -> signedHeightM` (`< 0` underwater). */
export type ReefHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default raw bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultReefHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
 * Returns the number of alternating `(land, window)` band pairs on an O'Neill Option B cylinder:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) return `0`.
 * - Explicit even `bands` (`6` -> `3` pairs, `4` -> `2`, `2` -> `1`) and odd `bands` (`3` -> `3`
 *   pairs) normalize cleanly.
 * - Defaulted Option B (`ends === 'caps'` with omitted `bands` and `generator === 'oneill-banded-v1'`)
 *   returns `3` (`3L + 3W`).
 */
export function reefShoalsOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  if (typeof ring.bands === 'number' && Number.isFinite(ring.bands)) {
    const rounded = Math.round(ring.bands);
    if (rounded <= 1) return 0;
    return rounded % 2 === 0 ? rounded / 2 : rounded;
  }
  return ring.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`bands >= 2` or defaulted `oneill-banded-v1`).
 */
export function isReefInOneillWindow(ring: RingSpec | null | undefined, absSM: number): boolean {
  const pairs = reefShoalsOneillBandPairCount(ring);
  if (pairs <= 0 || !ring) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  const isStrip = (sn: number): boolean => floorMod(floorMod(sn, 1) * pairs, 1) >= 0.5;
  return isStrip(sNorm) || isStrip(sNorm - margin) || isStrip(sNorm + margin);
}

/**
 * Multi-tile overload checking whether a `RingPos` (`ts0 * TILE_BASE_M + s`) falls in an O'Neill
 * Option B glass window strip.
 */
export function isReefPosInOneillWindow(ring: RingSpec | null | undefined, pos: RingPos): boolean {
  const rawAbsS = absS(pos);
  if (!Number.isFinite(rawAbsS)) return false;
  return isReefInOneillWindow(ring, rawAbsS);
}

/**
 * Computes smooth `[0, 1]` sunlit lagoon illumination (`0.12` subtle moon/archlight floor at night,
 * `1.0` full sunlit turquoise clarity at midday).
 */
export function computeReefDaylight(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : -0.2;
  return clamp01(vis * smoothstep(-0.04, 0.36, elev));
}

/**
 * Fast-skip gate evaluated before any shallow-shelf grid probes or GPU draws.
 */
export function reefShoalsSkipReason(
  ring: RingSpec,
  camHeightM: number,
  enabled = true,
): ReefShoalsSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const air = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (air <= REEF_SHOALS_MIN_AIR_DENSITY) return 'airless';
  if (!Number.isFinite(camHeightM) || camHeightM > REEF_SHOALS_MAX_AGL_M || camHeightM < -30) {
    return 'high-altitude';
  }
  return 'none';
}

/**
 * Pre-allocated shallow-shelf anchor cache + GPU instance upload staging buffer (zero per-frame
 * heap allocations on warm frames).
 */
export interface ReefShoalsScratch {
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorSwimDepthM: Float32Array;
  readonly anchorRadiusM: Float32Array;
  readonly anchorOrbitR: Float32Array;
  readonly anchorSpeedRadS: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorHeadingOff: Float32Array;
  readonly anchorKind: Uint8Array;
  readonly anchorHueSeed: Float32Array;
  readonly anchorClarity: Float32Array;
  readonly anchorBedNorm: Float32Array;
  anchorCount: number;

  cachedRing: RingSpec | null;
  cachedSeed: bigint;
  cachedC: number;
  cachedBands: number;
  cachedEnds: string;
  cachedSampler: ReefHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  lastCacheHit: boolean;
  lastProbeCount: number;

  readonly instances: Float32Array;
  readonly capacity: number;
}

export function createReefShoalsScratch(capacity = REEF_SHOALS_MAX_INSTANCES): ReefShoalsScratch {
  const cap = Math.max(1, Math.floor(capacity));
  return {
    anchorAbsS: new Float64Array(cap),
    anchorU: new Float32Array(cap),
    anchorSwimDepthM: new Float32Array(cap),
    anchorRadiusM: new Float32Array(cap),
    anchorOrbitR: new Float32Array(cap),
    anchorSpeedRadS: new Float32Array(cap),
    anchorPhaseRad: new Float32Array(cap),
    anchorHeadingOff: new Float32Array(cap),
    anchorKind: new Uint8Array(cap),
    anchorHueSeed: new Float32Array(cap),
    anchorClarity: new Float32Array(cap),
    anchorBedNorm: new Float32Array(cap),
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
    instances: new Float32Array(cap * REEF_SHOALS_INSTANCE_FLOATS),
    capacity: cap,
  };
}

/**
 * Populates `scratch.instances` for the current camera position with zero heap allocations.
 * Warm frames staying within the same `36 m` cell perform `0` bathymetry probes.
 */
export function packReefShoalsInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  sampler: ReefHeightSampler,
  scratch: ReefShoalsScratch,
): number {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (C <= 0) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }

  const safeCamAbsS = Number.isFinite(camAbsS) ? camAbsS : 0;
  const safeCamU = Number.isFinite(camU) ? camU : 0;
  const totalCellsS = Math.max(1, Math.round(C / REEF_SHOALS_CELL_M));
  const cellStepS = C / totalCellsS;
  const wrappedCamS = floorMod(safeCamAbsS, C);
  const centerCellS = Math.floor(wrappedCamS / cellStepS) % totalCellsS;
  const centerCellU = Math.floor(safeCamU / REEF_SHOALS_CELL_M);
  const bands = reefShoalsOneillBandPairCount(ring);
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
    const seed = ring.seed;
    const R = REEF_SHOALS_CELL_RADIUS;
    const cap = scratch.capacity;
    let count = 0;
    let probes = 0;

    for (let du = -R; du <= R && count < cap; du++) {
      const cu = centerCellU + du;
      const cellCenterU = (cu + 0.5) * REEF_SHOALS_CELL_M;
      if (halfW > 0 && Math.abs(cellCenterU) > halfW - REEF_SHOALS_CELL_M) continue;

      for (let ds = -R; ds <= R && count < cap; ds++) {
        if (ds * ds + du * du > R * R + 2) continue;

        const cs = (((centerCellS + ds) % totalCellsS) + totalCellsS) % totalCellsS;
        const cellCenterS = (cs + 0.5) * cellStepS;

        // Strict O'Neill Option B window-strip exclusion
        if (isReefInOneillWindow(ring, cellCenterS)) continue;

        probes++;
        const bedH = sampler(ring, cellCenterS, cellCenterU);
        if (
          !Number.isFinite(bedH) ||
          bedH > REEF_SHOALS_MAX_BED_M ||
          bedH < REEF_SHOALS_MIN_BED_M
        ) {
          continue;
        }

        const cellKey =
          (seed ^
            (BigInt(cs) * 0x517cc1b727220a95n) ^
            (BigInt(cu + 0x40000000) * 0x2545f4914f6cdd1dn)) &
          MASK64;
        const hCell = mix64(cellKey);
        const perCell = u01(hCell) < 0.6 ? 1 : 2;
        const bedDepth = -bedH; // positive depth in [1.2, 16.0] m
        const bedNorm = clamp01((bedDepth - 1.2) / (16.0 - 1.2));
        const clarity = 1.0 - 0.45 * bedNorm;

        for (let k = 0; k < perCell && count < cap; k++) {
          const hk = mix64(hCell ^ (BigInt(k + 1) * 0x94d049bb133111ebn));
          const h2 = mix64(hk ^ 0xbf58476d1ce4e5b9n);
          const h3 = mix64(h2 ^ 0x9e3779b97f4a7c15n);

          const offS = (u01(hk) - 0.5) * cellStepS * 0.75;
          const offU = (u01(h2) - 0.5) * REEF_SHOALS_CELL_M * 0.75;
          const anchorS = floorMod(cellCenterS + offS, C);
          if (isReefInOneillWindow(ring, anchorS)) continue;
          const anchorU = cellCenterU + offU;

          // 68% schooling fish shoals, 32% gliding giant manta silhouettes
          const isManta = u01(h3) >= 0.68;
          const kind = isManta ? 1 : 0;

          // Swim strictly below surface (-0.4..-2.5 m) and safely above seabed (bedH + 0.35 m).
          const desiredDepth = -(0.45 + u01(mix64(hk ^ 0x11n)) * 2.05);
          const swimDepthM = Math.max(bedH + 0.35, Math.min(-0.38, desiredDepth));
          const radiusM = isManta
            ? 2.1 + u01(mix64(h2 ^ 0x22n)) * 1.4
            : 3.0 + u01(mix64(h2 ^ 0x22n)) * 2.4;
          const orbitR = isManta
            ? 5.0 + u01(mix64(h3 ^ 0x33n)) * 6.5
            : 3.5 + u01(mix64(h3 ^ 0x33n)) * 5.0;
          const speedSign = u01(mix64(hk ^ 0x44n)) < 0.5 ? -1 : 1;
          const speedRadS = speedSign * (isManta ? 0.11 + u01(h2) * 0.09 : 0.16 + u01(h2) * 0.12);

          scratch.anchorAbsS[count] = anchorS;
          scratch.anchorU[count] = anchorU;
          scratch.anchorSwimDepthM[count] = swimDepthM;
          scratch.anchorRadiusM[count] = radiusM;
          scratch.anchorOrbitR[count] = orbitR;
          scratch.anchorSpeedRadS[count] = speedRadS;
          scratch.anchorPhaseRad[count] = u01(mix64(h2 ^ 0x55n)) * Math.PI * 2;
          scratch.anchorHeadingOff[count] = (u01(mix64(h3 ^ 0x66n)) - 0.5) * 0.4;
          scratch.anchorKind[count] = kind;
          scratch.anchorHueSeed[count] = u01(mix64(hk ^ 0x77n));
          scratch.anchorClarity[count] = clarity;
          scratch.anchorBedNorm[count] = bedNorm;
          count++;
        }
      }
    }

    scratch.anchorCount = count;
    scratch.lastProbeCount = probes;
  } else {
    scratch.lastProbeCount = 0;
  }

  const maxR2 = REEF_SHOALS_MAX_RADIUS_M * REEF_SHOALS_MAX_RADIUS_M;
  const out = scratch.instances;
  let visible = 0;

  for (let i = 0; i < scratch.anchorCount; i++) {
    const aS = scratch.anchorAbsS[i] ?? 0;
    const aU = scratch.anchorU[i] ?? 0;
    const relS = wrapDeltaS(wrappedCamS, aS, C);
    const relU = aU - safeCamU;
    if (relS * relS + relU * relU > maxR2) continue;

    const base = visible * REEF_SHOALS_INSTANCE_FLOATS;
    out[base] = relS;
    out[base + 1] = relU;
    out[base + 2] = scratch.anchorSwimDepthM[i] ?? -0.8;
    out[base + 3] = scratch.anchorRadiusM[i] ?? 3.2;

    out[base + 4] = scratch.anchorOrbitR[i] ?? 5.0;
    out[base + 5] = scratch.anchorSpeedRadS[i] ?? 0.16;
    out[base + 6] = scratch.anchorPhaseRad[i] ?? 0;
    out[base + 7] = scratch.anchorHeadingOff[i] ?? 0;

    out[base + 8] = scratch.anchorKind[i] ?? 0;
    out[base + 9] = scratch.anchorHueSeed[i] ?? 0.5;
    out[base + 10] = scratch.anchorClarity[i] ?? 0.8;
    out[base + 11] = scratch.anchorBedNorm[i] ?? 0.3;
    visible++;
  }

  return visible;
}
