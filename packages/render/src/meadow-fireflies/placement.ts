// Deterministic placement, day/night crossfade, per-cell height caching, and O'Neill Option B
// window-strip exclusion for `?flags=meadow-fireflies` (Twilight Meadow Fireflies & Daytime
// Sunlit Butterflies / Pollen Drift, order 308).
//
// Zero per-frame heap allocations on warm frames (cached per 16 m camera cell; wrap-safe across
// s = 0 / C via `floorMod` / `deltaAlong`), zero `Math.random` / `Date.now`.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

/** Feature flag gating twilight fireflies & daytime sunlit meadow butterflies/pollen. */
export const MEADOW_FIREFLIES_FLAG = 'meadow-fireflies';

/** Pass order (308): right after atmosphere (300) / spindrift (307), before clouds (310). */
export const MEADOW_FIREFLIES_PASS_ORDER = PASS_ORDER.atmosphere + 8;

/** Maximum concurrent instanced meadow particles drawn in 1 single instanced draw call. */
export const MEADOW_FIREFLIES_MAX_INSTANCES = 192;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const MEADOW_FIREFLIES_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const MEADOW_FIREFLIES_INSTANCE_BYTES = MEADOW_FIREFLIES_INSTANCE_FLOATS * 4;

/** Local wrap-safe meadow grid cell size (metres). */
export const MEADOW_FIREFLIES_CELL_M = 16;

/** Half-width of the local cell window around camera (`±5` cells = `~88 m` radius). */
export const MEADOW_FIREFLIES_CELL_RADIUS = 5;

/** Maximum horizontal radius from camera for visible meadow particles (metres). */
export const MEADOW_FIREFLIES_MAX_RADIUS_M = 84;

/** Minimum terrain elevation (metres) to qualify as meadow (excludes ocean & wet surf). */
export const MEADOW_FIREFLIES_MIN_GROUND_M = 1.5;

/** Above-ground altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const MEADOW_FIREFLIES_MAX_AGL_M = 140;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const MEADOW_FIREFLIES_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const MEADOW_FIREFLIES_FROZEN_TIME_S = 18.25;
/** Hue-preserving finite HDR luminance ceiling matching `MF_HDR_CAP` in WGSL. */
export const MEADOW_FIREFLIES_HDR_CAP = 2.4;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type MeadowFirefliesSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-meadow';

export interface MeadowFirefliesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastFireflyGain: number;
  lastDayFloraGain: number;
  lastSkippedReason: MeadowFirefliesSkipReason;
  lastBindGroupRebuilds: number;
  lastUploadedBytes?: number;
}

/** Injectable terrain height sampler `(ring, absS, u) -> heightM` (zero allocations). */
export type MeadowHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default height sampler delegating to `@arcward/render`'s `syntheticHeightAt`. */
export function defaultMeadowHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
 * Climate-adapted meadow snowline ceiling (metres). Keeps fireflies & butterflies below alpine
 * snow/glacier zones while adapting gracefully to closed O'Neill cylinders and warmer/cooler stars.
 */
export function computeMeadowSnowlineM(ring: RingSpec): number {
  const lum =
    Number.isFinite(ring.star?.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1.0;
  const baseSnowline = 220 + 180 * smoothstep(0.45, 1.85, lum);
  if (ring.ends === 'caps') {
    const rCap = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM * 0.14 : 260;
    return Math.max(85, Math.min(baseSnowline, rCap));
  }
  return baseSnowline;
}

function addModSafe(x: number, y: number, mod: number): number {
  const rem = mod - x;
  return y >= rem ? y - rem : x + y;
}

function mulModFinite(a: number, b: number, mod: number): number {
  const ma = floorMod(a, mod);
  const mb = floorMod(b, mod);
  const prod = ma * mb;
  if (Number.isFinite(prod) && prod < Number.MAX_SAFE_INTEGER) {
    return floorMod(prod, mod);
  }
  if (Number.isSafeInteger(mb) && mb >= 0) {
    let acc = 0;
    let base = ma;
    let k = mb;
    while (k > 0) {
      if ((k & 1) === 1) acc = addModSafe(acc, base, mod);
      base = addModSafe(base, base, mod);
      k = Math.floor(k / 2);
    }
    return acc === 0 ? 0 : acc;
  }
  return floorMod(ma * mb, mod);
}

/**
 * Overflow-safe wrapped circumferential coordinate in `[0, circumferenceM)` from `(ts0, s)`.
 * Exact even when `ts0 * TILE_BASE_M` would overflow IEEE-754 float64 (`-0 -> 0`).
 */
export function wrapMeadowFirefliesAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tilePart = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const remPart = floorMod(s, circumferenceM);
  const wrapped = addModSafe(tilePart, remPart, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous land). Normalizes even (`bands: 6` -> 3), odd (`bands: 3` -> 3), and
 * omitted/defaulted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` (-> 3 pairs).
 */
export function meadowFirefliesOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  return windowBandPairCount(ring);
}

function isSNormOnOneillWindowPair(sNorm: number, pairs: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5;
}

/**
 * Returns true if circumferential position `absSM` falls inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`3L+3W`, including omitted `bands` on
 * `oneill-banded-v1`).
 */
export function isMeadowInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = meadowFirefliesOneillBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(absSM)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    isSNormOnOneillWindowPair(sNorm, pairs) ||
    isSNormOnOneillWindowPair(floorMod(sNorm - margin, 1), pairs) ||
    isSNormOnOneillWindowPair(floorMod(sNorm + margin, 1), pairs)
  );
}

/** Multi-tile O'Neill Option B glass-bay exclusion helper for any `RingPos` without float64 overflow. */
export function isMeadowPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!ring || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  return isMeadowInOneillWindow(ring, wrapMeadowFirefliesAbsS(pos, C));
}

/**
 * Computes smooth `[0, 1]` local meadow daylight from `@arcward/light`'s `sunVisible` and
 * `sunDirLocal[2]`. Returns `0` at night or during shadow-square eclipses, `~0.35` across golden
 * twilight, and `1.0` in full sun.
 */
export function computeMeadowDaylight(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : -0.2;
  const solarCurve = smoothstep(-0.08, 0.34, elev);
  return clamp01(vis * solarCurve);
}

/** Computes twilight/night firefly visibility gain (`[0, 1]`, strongest when `daylight < 0.45`). */
export function computeFireflyGain(daylight: number): number {
  const d = Number.isFinite(daylight) ? clamp01(daylight) : 0;
  return 1 - smoothstep(0.28, 0.54, d);
}

/** Computes daytime butterfly & sunlit pollen visibility gain (`[0, 1]`, active when `daylight >= 0.45`). */
export function computeDayFloraGain(daylight: number): number {
  const d = Number.isFinite(daylight) ? clamp01(daylight) : 0;
  return smoothstep(0.32, 0.56, d);
}

/**
 * Fast-skip gate evaluated before any grid probes or GPU draws.
 */
export function meadowFirefliesSkipReason(
  ring: RingSpec,
  camAglM: number,
  enabled = true,
): MeadowFirefliesSkipReason {
  if (!enabled) return 'inactive';
  if (typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked') {
    return 'wrecked';
  }
  const air = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (air <= MEADOW_FIREFLIES_MIN_AIR_DENSITY) return 'airless';
  if (!Number.isFinite(camAglM) || camAglM > MEADOW_FIREFLIES_MAX_AGL_M || camAglM < -15) {
    return 'high-altitude';
  }
  return 'none';
}

/**
 * Pre-allocated anchor cache + GPU instance upload scratch buffer (zero per-frame heap
 * allocations on warm frames).
 */
export interface MeadowFirefliesScratch {
  /** Cached absolute anchor positions & deterministic particle traits. */
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorGroundH: Float32Array;
  readonly anchorAgl: Float32Array;
  readonly anchorDriftR: Float32Array;
  readonly anchorFreqHz: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorSizeM: Float32Array;
  readonly anchorKind: Uint8Array;
  readonly anchorHueSeed: Float32Array;
  anchorCount: number;

  // Cache invalidation key
  cachedRing: RingSpec | null;
  cachedSeed: bigint;
  cachedC: number;
  cachedBands: number;
  cachedEnds: string;
  cachedSampler: MeadowHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  lastCacheHit: boolean;
  lastProbeCount: number;

  /** Packed GPU storage buffer staging array (`maxInstances * 12` f32). */
  readonly instances: Float32Array;
  readonly capacity: number;
}

export function createMeadowFirefliesScratch(
  capacity = MEADOW_FIREFLIES_MAX_INSTANCES,
): MeadowFirefliesScratch {
  const cap = Math.max(1, Math.floor(capacity));
  return {
    anchorAbsS: new Float64Array(cap),
    anchorU: new Float32Array(cap),
    anchorGroundH: new Float32Array(cap),
    anchorAgl: new Float32Array(cap),
    anchorDriftR: new Float32Array(cap),
    anchorFreqHz: new Float32Array(cap),
    anchorPhaseRad: new Float32Array(cap),
    anchorSizeM: new Float32Array(cap),
    anchorKind: new Uint8Array(cap),
    anchorHueSeed: new Float32Array(cap),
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
    instances: new Float32Array(cap * MEADOW_FIREFLIES_INSTANCE_FLOATS),
    capacity: cap,
  };
}

/**
 * Populates `scratch.instances` for the current camera position & daylight level with zero heap
 * allocations. Warm frames inside the same `16 m` cell perform `0` height probes.
 */
export function packMeadowFirefliesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  daylight: number,
  sampler: MeadowHeightSampler,
  scratch: MeadowFirefliesScratch,
): number {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (C <= 0 || !Number.isFinite(camAbsS) || !Number.isFinite(camU)) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }

  const totalCellsS = Math.max(1, Math.round(C / MEADOW_FIREFLIES_CELL_M));
  const cellStepS = C / totalCellsS;
  const wrappedCamS = floorMod(camAbsS, C);
  const centerCellS = Math.floor(wrappedCamS / cellStepS) % totalCellsS;
  const centerCellU = Math.floor(camU / MEADOW_FIREFLIES_CELL_M);
  const bands = meadowFirefliesOneillBandPairCount(ring);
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
    const snowlineM = computeMeadowSnowlineM(ring);
    const seed = ring.seed;
    const R = MEADOW_FIREFLIES_CELL_RADIUS;
    const cap = scratch.capacity;
    let count = 0;
    let probes = 0;

    for (let du = -R; du <= R && count < cap; du++) {
      const cu = centerCellU + du;
      const cellCenterU = (cu + 0.5) * MEADOW_FIREFLIES_CELL_M;
      if (halfW > 0 && Math.abs(cellCenterU) > halfW - MEADOW_FIREFLIES_CELL_M) continue;

      for (let ds = -R; ds <= R && count < cap; ds++) {
        // Circular cell footprint
        if (ds * ds + du * du > R * R + 2) continue;

        const cs = (((centerCellS + ds) % totalCellsS) + totalCellsS) % totalCellsS;
        const cellCenterS = (cs + 0.5) * cellStepS;

        // Strict O'Neill Option B window-strip exclusion
        if (isMeadowInOneillWindow(ring, cellCenterS)) continue;

        probes++;
        const groundH = sampler(ring, cellCenterS, cellCenterU);
        if (
          !Number.isFinite(groundH) ||
          groundH <= MEADOW_FIREFLIES_MIN_GROUND_M ||
          groundH >= snowlineM
        ) {
          continue;
        }

        // Deterministic 2–3 micro-fauna slots per eligible meadow cell
        const cellKey =
          (seed ^
            (BigInt(cs) * 0x517cc1b727220a95n) ^
            (BigInt(cu + 0x40000000) * 0x2545f4914f6cdd1dn)) &
          MASK64;
        const hCell = mix64(cellKey);
        const perCell = u01(hCell) < 0.55 ? 2 : 3;

        for (let k = 0; k < perCell && count < cap; k++) {
          const hk = mix64(hCell ^ (BigInt(k + 1) * 0x94d049bb133111ebn));
          const h2 = mix64(hk ^ 0xbf58476d1ce4e5b9n);
          const h3 = mix64(h2 ^ 0x9e3779b97f4a7c15n);

          const offS = (u01(hk) - 0.5) * cellStepS * 0.92;
          const offU = (u01(h2) - 0.5) * MEADOW_FIREFLIES_CELL_M * 0.92;
          const anchorS = floorMod(cellCenterS + offS, C);
          if (isMeadowInOneillWindow(ring, anchorS)) continue;
          const anchorU = cellCenterU + offU;

          // Assign deterministic role: 50% fireflies (active twilight/night), 30% sunlit butterflies, 20% sunlit pollen
          const roleRoll = u01(h3);
          let kind: number;
          let agl: number;
          let driftR: number;
          let freqHz: number;
          let sizeM: number;

          if (roleRoll < 0.52) {
            // Twilight/night bioluminescent firefly: 0.8..10 m AGL, 0.4..1.1 Hz staggered glow pulse
            kind = 0;
            agl = 0.8 + u01(mix64(hk ^ 0x11n)) * 9.2;
            driftR = 0.9 + u01(mix64(h2 ^ 0x22n)) * 2.1;
            freqHz = 0.4 + u01(mix64(h3 ^ 0x33n)) * 0.7;
            sizeM = 0.13 + u01(mix64(hk ^ 0x44n)) * 0.11;
          } else if (roleRoll < 0.82) {
            // Daytime fluttering sunlit meadow butterfly: 1.0..12 m AGL, 2.8..5.2 Hz wing flutter
            kind = 1;
            agl = 1.0 + u01(mix64(hk ^ 0x55n)) * 11.0;
            driftR = 1.4 + u01(mix64(h2 ^ 0x66n)) * 2.6;
            freqHz = 2.8 + u01(mix64(h3 ^ 0x77n)) * 2.4;
            sizeM = 0.24 + u01(mix64(hk ^ 0x88n)) * 0.14;
          } else {
            // Daytime drifting sunlit pollen mote: 1.2..16 m AGL, slow golden drift
            kind = 2;
            agl = 1.2 + u01(mix64(hk ^ 0x99n)) * 14.8;
            driftR = 1.6 + u01(mix64(h2 ^ 0xaan)) * 3.0;
            freqHz = 0.25 + u01(mix64(h3 ^ 0xbbn)) * 0.45;
            sizeM = 0.14 + u01(mix64(hk ^ 0xccn)) * 0.08;
          }

          scratch.anchorAbsS[count] = anchorS;
          scratch.anchorU[count] = anchorU;
          scratch.anchorGroundH[count] = groundH;
          scratch.anchorAgl[count] = agl;
          scratch.anchorDriftR[count] = driftR;
          scratch.anchorFreqHz[count] = freqHz;
          scratch.anchorPhaseRad[count] = u01(mix64(h2 ^ 0xddn)) * Math.PI * 2;
          scratch.anchorSizeM[count] = sizeM;
          scratch.anchorKind[count] = kind;
          scratch.anchorHueSeed[count] = u01(mix64(h3 ^ 0xeen));
          count++;
        }
      }
    }

    scratch.anchorCount = count;
    scratch.lastProbeCount = probes;
  } else {
    scratch.lastProbeCount = 0;
  }

  const fireflyGain = computeFireflyGain(daylight);
  const dayFloraGain = computeDayFloraGain(daylight);
  const maxR2 = MEADOW_FIREFLIES_MAX_RADIUS_M * MEADOW_FIREFLIES_MAX_RADIUS_M;
  const out = scratch.instances;
  let visible = 0;

  for (let i = 0; i < scratch.anchorCount; i++) {
    const kind = scratch.anchorKind[i] ?? 0;
    const isFirefly = kind === 0;
    const activeWeight = isFirefly ? fireflyGain : dayFloraGain;
    if (activeWeight <= 0.02) continue;

    const aS = scratch.anchorAbsS[i] ?? 0;
    const aU = scratch.anchorU[i] ?? 0;
    const relS = wrapDeltaS(wrappedCamS, aS, C);
    const relU = aU - camU;
    if (relS * relS + relU * relU > maxR2) continue;

    const base = visible * MEADOW_FIREFLIES_INSTANCE_FLOATS;
    out[base] = relS;
    out[base + 1] = relU;
    out[base + 2] = scratch.anchorGroundH[i] ?? 0;
    out[base + 3] = scratch.anchorAgl[i] ?? 2;

    out[base + 4] = scratch.anchorDriftR[i] ?? 1.5;
    out[base + 5] = scratch.anchorFreqHz[i] ?? 0.7;
    out[base + 6] = scratch.anchorPhaseRad[i] ?? 0;
    out[base + 7] = scratch.anchorSizeM[i] ?? 0.14;

    out[base + 8] = kind;
    out[base + 9] = scratch.anchorHueSeed[i] ?? 0.5;
    out[base + 10] = isFirefly ? activeWeight : 0;
    out[base + 11] = isFirefly ? 0 : activeWeight;
    visible++;
  }

  return visible;
}
