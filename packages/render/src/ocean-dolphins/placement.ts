// Deterministic breaching coastal dolphin pods & sunlit silver splash arcs placement
// (`?flags=ocean-dolphins`, order 372 = PASS_ORDER.clouds + 62).
// Wrap-safe 80 m coastal-bay grid (`~640 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, coastal-bay seabed gating (`-45 m <= h <= -4 m`), strict exclusion
// of `glacial-icecap-v1`, frigid stars, dry land, shallow mudflats, deep abyssal ocean, night,
// and O'Neill Option B glass window strips (explicit `bands >= 2` or defaulted `ends: 'caps'`
// + `generator: 'oneill-banded-v1'`).
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating breaching coastal dolphin pods & sunlit silver splash arcs. */
export const OCEAN_DOLPHINS_FLAG = 'ocean-dolphins';

/** Pass order (372): strictly after oneill-mirror-glint (371), well before post (400). */
export const OCEAN_DOLPHINS_PASS_ORDER = PASS_ORDER.clouds + 62;

/** Maximum concurrent instanced dolphins drawn in 1 single instanced draw call. */
export const OCEAN_DOLPHINS_MAX_INSTANCES = 128;

/** Quality-tier instance caps (`low` / `high`). */
export const OCEAN_DOLPHINS_CAPS = {
  low: 56,
  high: OCEAN_DOLPHINS_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const OCEAN_DOLPHINS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const OCEAN_DOLPHINS_INSTANCE_BYTES = OCEAN_DOLPHINS_INSTANCE_FLOATS * 4;

/** Wrap-safe coastal-bay probe cell size (metres). */
export const OCEAN_DOLPHINS_CELL_M = 80;

/** Half-width of local cell window around camera (`±8` cells = `~640 m` radius). */
export const OCEAN_DOLPHINS_CELL_RADIUS = 8;

/** Maximum horizontal radius from camera for visible dolphin pods (metres). */
export const OCEAN_DOLPHINS_MAX_RADIUS_M = 640;

/** Coastal-bay signed bathymetry range (metres below sea level h = 0). */
export const OCEAN_DOLPHINS_MIN_BED_M = -45.0;
export const OCEAN_DOLPHINS_MAX_BED_M = -4.0;

/** Minimum solar elevation (radians) for sunlit coastal breaching visibility. */
export const OCEAN_DOLPHINS_MIN_SUN_ELEV_RAD = 0.04;

/** Camera altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const OCEAN_DOLPHINS_MAX_ALT_M = 900;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const OCEAN_DOLPHINS_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const OCEAN_DOLPHINS_FROZEN_TIME_S = 11.2;

/** WCAG-calm HDR linear radiance ceiling (`OD_HDR_CAP <= 0.42`). */
export const OCEAN_DOLPHINS_HDR_CAP = 0.42;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type OceanDolphinsSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'frozen-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-bays';

export interface OceanDolphinsPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastSkippedReason: OceanDolphinsSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable signed raw bathymetry sampler `(ring, absS, u) -> signedHeightM` (`< 0` underwater). */
export type OceanDolphinsHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default raw bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultOceanDolphinsHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
 * - Explicit even `bands` (`6 -> 3`, `4 -> 2`, `2 -> 1`) and odd `bands` (`3 -> 3`) normalize cleanly.
 * - Defaulted Option B (`ends === 'caps'` with omitted/non-finite `bands` and
 *   `generator === 'oneill-banded-v1'`) returns `3` (`3L + 3W`).
 */
export function oceanDolphinsOneillBandPairCount(ring: RingSpec | null | undefined): number {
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
export function isOceanDolphinsInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
): boolean {
  const pairs = oceanDolphinsOneillBandPairCount(ring);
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
export function isOceanDolphinsPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
): boolean {
  const rawAbsS = absS(pos);
  if (!Number.isFinite(rawAbsS)) return false;
  return isOceanDolphinsInOneillWindow(ring, rawAbsS);
}

/**
 * Returns true if the world generator or stellar climate is frozen (`glacial-icecap-v1` or
 * frigid low-luminosity star `< 0.25`), strictly excluding coastal dolphins.
 */
export function isOceanDolphinsFrozenBiome(ring: RingSpec): boolean {
  if (ring.generator === 'glacial-icecap-v1') return true;
  const lum = ring.star?.luminositySun;
  if (typeof lum === 'number' && Number.isFinite(lum) && lum < 0.25) return true;
  return false;
}

/**
 * Computes sunlit coastal breaching visibility in `[0, 1]` from solar elevation (rad) & visibility.
 */
export function computeDolphinDaylight(sunElevRad: number, sunVisible: number): number {
  if (!Number.isFinite(sunElevRad) || !Number.isFinite(sunVisible)) return 0;
  const vis = clamp01(sunVisible);
  if (vis <= 0.08 || sunElevRad <= OCEAN_DOLPHINS_MIN_SUN_ELEV_RAD) return 0;
  return clamp01(vis * smoothstep(OCEAN_DOLPHINS_MIN_SUN_ELEV_RAD, 0.32, sunElevRad));
}

/**
 * Fast-skip gate evaluated before any GPU buffer writes or render-pass setup.
 */
export function oceanDolphinsSkipReason(
  ring: RingSpec,
  camH: number,
  sunElevRad: number,
  sunVisible: number,
  enabled: boolean,
): OceanDolphinsSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const air = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (air <= OCEAN_DOLPHINS_MIN_AIR_DENSITY) return 'airless';
  if (isOceanDolphinsFrozenBiome(ring)) return 'frozen-biome';
  if (!Number.isFinite(camH) || camH > OCEAN_DOLPHINS_MAX_ALT_M) return 'high-altitude';
  const oceanFrac = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (oceanFrac <= 0.005) return 'no-bays';
  if (computeDolphinDaylight(sunElevRad, sunVisible) <= 0.005) return 'night';
  return 'none';
}

interface CachedDolphinAnchor {
  absS: number;
  u: number;
  /** Pod travel direction unit vector `(dirS, dirU)`. */
  dirS: number;
  dirU: number;
  /** Maximum parabolic breach apex height (`2.2..4.5 m`). */
  arcHeightM: number;
  /** Horizontal leap span (`7..12 m`). */
  leapSpanM: number;
  /** Body length scale (`2.8..4.0 m`). */
  bodyLenM: number;
  /** Periodic leap cadence (cycles/s, ~0.18..0.28 Hz -> 3.5..5.5 s per cycle). */
  cycleHz: number;
  /** Deterministic staggered leap phase `[0, 1)`. */
  phase: number;
  /** Facing flip (`+1` or `-1` left/right in screen projection). */
  facing: number;
}

export interface PackOceanDolphinsResult {
  readonly visibleCount: number;
  readonly cacheHit: boolean;
}

export interface MutablePackOceanDolphinsResult {
  visibleCount: number;
  cacheHit: boolean;
}

export interface OceanDolphinsScratch {
  readonly packed: Float32Array;
  readonly anchors: CachedDolphinAnchor[];
  readonly result: MutablePackOceanDolphinsResult;
  anchorCount: number;
  cacheValid: boolean;
  cacheRingSeed: bigint;
  cacheCircumferenceM: number;
  cacheHalfWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheGenerator: string;
  cacheCellS: number;
  cacheCellU: number;
  cacheSampler: OceanDolphinsHeightSampler | null;
  cacheMaxInstances: number;
}

export function createOceanDolphinsScratch(): OceanDolphinsScratch {
  const anchors: CachedDolphinAnchor[] = [];
  for (let i = 0; i < OCEAN_DOLPHINS_MAX_INSTANCES; i++) {
    anchors.push({
      absS: 0,
      u: 0,
      dirS: 1,
      dirU: 0,
      arcHeightM: 3.4,
      leapSpanM: 9.5,
      bodyLenM: 3.4,
      cycleHz: 0.22,
      phase: 0,
      facing: 1,
    });
  }
  return {
    packed: new Float32Array(OCEAN_DOLPHINS_MAX_INSTANCES * OCEAN_DOLPHINS_INSTANCE_FLOATS),
    anchors,
    result: { visibleCount: 0, cacheHit: false },
    anchorCount: 0,
    cacheValid: false,
    cacheRingSeed: 0n,
    cacheCircumferenceM: 0,
    cacheHalfWidthM: 0,
    cacheEnds: '',
    cacheBands: 0,
    cacheGenerator: '',
    cacheCellS: 0,
    cacheCellU: 0,
    cacheSampler: null,
    cacheMaxInstances: 0,
  };
}

function rebuildOceanDolphinsCache(
  ring: RingSpec,
  camCellS: number,
  camCellU: number,
  totalCellsS: number,
  halfWidthM: number,
  maxInstances: number,
  heightSampler: OceanDolphinsHeightSampler,
  scratch: OceanDolphinsScratch,
): void {
  const C = ring.circumferenceM;
  const seedKey = BigInt.asUintN(64, ring.seed) ^ 0xd01f_14a2_9c71_0037n;
  const maxU = Math.max(0, halfWidthM - OCEAN_DOLPHINS_CELL_M * 0.75);

  const isCoastalRich =
    ring.generator === 'archipelago-v1' ||
    ring.generator === 'coral-atoll-v1' ||
    ring.generator === 'braided-delta-v1' ||
    ring.generator === 'basalt-columns-v1';
  const podKeepThreshold = isCoastalRich ? 0.56 : 0.44;

  let count = 0;

  for (
    let ringDist = 0;
    ringDist <= OCEAN_DOLPHINS_CELL_RADIUS && count < maxInstances;
    ringDist++
  ) {
    for (let duCell = -ringDist; duCell <= ringDist && count < maxInstances; duCell++) {
      for (let dsCell = -ringDist; dsCell <= ringDist && count < maxInstances; dsCell++) {
        if (Math.max(Math.abs(dsCell), Math.abs(duCell)) !== ringDist) continue;

        const cellS = floorMod(camCellS + dsCell, totalCellsS);
        const cellU = camCellU + duCell;

        const centerS = floorMod((cellS + 0.5) * OCEAN_DOLPHINS_CELL_M, C);
        const centerU = (cellU + 0.5) * OCEAN_DOLPHINS_CELL_M;
        if (Math.abs(centerU) > maxU) continue;
        if (isOceanDolphinsInOneillWindow(ring, centerS)) continue;

        const bedCenter = heightSampler(ring, centerS, centerU);
        if (
          !Number.isFinite(bedCenter) ||
          bedCenter < OCEAN_DOLPHINS_MIN_BED_M ||
          bedCenter > OCEAN_DOLPHINS_MAX_BED_M
        ) {
          continue;
        }

        const baseHash = mix64(
          seedKey ^
            (BigInt(cellS) * 0x9e3779b185ebca87n) ^
            (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
        );

        if (u01(baseHash) > podKeepThreshold) continue;

        const podHeading = u01(mix64(baseHash ^ 0x1111n)) * Math.PI * 2;
        const dirS = Math.cos(podHeading);
        const dirU = Math.sin(podHeading);
        const sideS = -dirU;
        const sideU = dirS;
        const podCycleHz = 0.19 + u01(mix64(baseHash ^ 0x2222n)) * 0.08;
        const podBasePhase = u01(mix64(baseHash ^ 0x3333n));
        const podSize = u01(mix64(baseHash ^ 0x4444n)) < 0.55 ? 3 : 4;

        const podJitterS = (u01(mix64(baseHash ^ 0x5555n)) - 0.5) * OCEAN_DOLPHINS_CELL_M * 0.45;
        const podJitterU = (u01(mix64(baseHash ^ 0x6666n)) - 0.5) * OCEAN_DOLPHINS_CELL_M * 0.45;

        for (let member = 0; member < podSize && count < maxInstances; member++) {
          const mh = mix64(baseHash ^ (BigInt(member + 1) * 0x2545f4914f6cdd1dn));
          const mh2 = mix64(mh ^ 0x94d049bb133111ebn);

          // Echelon pod formation: abreast + staggered slightly back along heading
          const lateralOff = (member - (podSize - 1) * 0.5) * 4.8 + (u01(mh) - 0.5) * 1.4;
          const trailOff = -member * 3.2 + (u01(mh2) - 0.5) * 1.6;
          const absS = floorMod(centerS + podJitterS + dirS * trailOff + sideS * lateralOff, C);
          const u = centerU + podJitterU + dirU * trailOff + sideU * lateralOff;
          if (Math.abs(u) > maxU) continue;
          if (isOceanDolphinsInOneillWindow(ring, absS)) continue;

          const rArc = u01(mix64(mh ^ 0x7777n));
          const rBody = u01(mix64(mh2 ^ 0x8888n));
          // Synchronized pod wave: staggered 0.11 phase step so dolphins arc sequentially like a real pod
          const phase = (podBasePhase + member * 0.11 + (u01(mh) - 0.5) * 0.03 + 1.0) % 1.0;

          const dst = scratch.anchors[count];
          if (!dst) break;
          dst.absS = absS;
          dst.u = u;
          dst.dirS = dirS;
          dst.dirU = dirU;
          dst.arcHeightM = 2.4 + rArc * 2.1; // 2.4..4.5 m
          dst.leapSpanM = 7.5 + rArc * 4.5; // 7.5..12.0 m
          dst.bodyLenM = 2.9 + rBody * 1.1; // 2.9..4.0 m
          dst.cycleHz = podCycleHz;
          dst.phase = phase;
          dst.facing = dirS >= 0 ? 1 : -1;
          count++;
        }
      }
    }
  }

  scratch.anchorCount = count;
  scratch.cacheValid = true;
  scratch.cacheRingSeed = ring.seed;
  scratch.cacheCircumferenceM = C;
  scratch.cacheHalfWidthM = halfWidthM;
  scratch.cacheEnds = ring.ends ?? '';
  scratch.cacheBands = oceanDolphinsOneillBandPairCount(ring);
  scratch.cacheGenerator = ring.generator ?? '';
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
}

/**
 * Packs visible coastal-bay breaching dolphin pod instances into `scratch.packed`
 * with zero per-frame heap allocations (`0` height probes on warm frames).
 *
 * Instance layout (3 × vec4<f32> = 48 B):
 * - `v0 = [dsM, duM, arcHeightM, leapSpanM]`
 * - `v1 = [dirS, dirU, bodyLenM, cycleHz]`
 * - `v2 = [phase, facing, distFade, unused]`
 */
export function packOceanDolphinsInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  maxInstances: number,
  heightSampler: OceanDolphinsHeightSampler,
  scratch: OceanDolphinsScratch,
  resultOut: MutablePackOceanDolphinsResult = scratch.result,
): PackOceanDolphinsResult {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) {
    resultOut.visibleCount = 0;
    resultOut.cacheHit = false;
    return resultOut;
  }

  const safeCamAbsS = Number.isFinite(camAbsS) ? camAbsS : 0;
  const safeCamU = Number.isFinite(camU) ? camU : 0;
  const totalCellsS = Math.max(1, Math.floor(C / OCEAN_DOLPHINS_CELL_M));
  const wrappedCamS = floorMod(safeCamAbsS, C);
  const camCellS = floorMod(Math.floor(wrappedCamS / OCEAN_DOLPHINS_CELL_M), totalCellsS);
  const camCellU = Math.floor(safeCamU / OCEAN_DOLPHINS_CELL_M);
  const cappedMax = Math.max(0, Math.min(OCEAN_DOLPHINS_MAX_INSTANCES, Math.floor(maxInstances)));
  const halfWidthM = ring.widthM * 0.5;
  const ends = ring.ends ?? '';
  const bands = oceanDolphinsOneillBandPairCount(ring);
  const generator = ring.generator ?? '';

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheRingSeed === ring.seed &&
    scratch.cacheCircumferenceM === C &&
    scratch.cacheHalfWidthM === halfWidthM &&
    scratch.cacheEnds === ends &&
    scratch.cacheBands === bands &&
    scratch.cacheGenerator === generator &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU &&
    scratch.cacheSampler === heightSampler &&
    scratch.cacheMaxInstances === cappedMax;

  if (!cacheHit) {
    rebuildOceanDolphinsCache(
      ring,
      camCellS,
      camCellU,
      totalCellsS,
      halfWidthM,
      cappedMax,
      heightSampler,
      scratch,
    );
  }

  const out = scratch.packed;
  const maxR2 = OCEAN_DOLPHINS_MAX_RADIUS_M * OCEAN_DOLPHINS_MAX_RADIUS_M;

  let visible = 0;
  for (let i = 0; i < scratch.anchorCount && visible < cappedMax; i++) {
    const a = scratch.anchors[i];
    if (!a) break;

    const ds = wrapDeltaS(wrappedCamS, a.absS, C);
    const du = a.u - safeCamU;
    const d2 = ds * ds + du * du;
    if (d2 > maxR2) continue;

    const dist = Math.sqrt(d2);
    const nearFade = smoothstep(3.0, 10.0, dist);
    const farFade =
      1.0 - smoothstep(OCEAN_DOLPHINS_MAX_RADIUS_M * 0.65, OCEAN_DOLPHINS_MAX_RADIUS_M, dist);
    const distFade = nearFade * farFade;
    if (distFade <= 0.005) continue;

    const base = visible * OCEAN_DOLPHINS_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = a.arcHeightM;
    out[base + 3] = a.leapSpanM;

    out[base + 4] = a.dirS;
    out[base + 5] = a.dirU;
    out[base + 6] = a.bodyLenM;
    out[base + 7] = a.cycleHz;

    out[base + 8] = a.phase;
    out[base + 9] = a.facing;
    out[base + 10] = distFade;
    out[base + 11] = 0;

    visible++;
  }

  resultOut.visibleCount = visible;
  resultOut.cacheHit = cacheHit;
  return resultOut;
}
