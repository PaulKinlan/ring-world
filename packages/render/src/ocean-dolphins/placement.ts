// Deterministic breaching coastal dolphin pods & sunlit silver splash arcs placement
// (`?flags=ocean-dolphins`, order 372 = PASS_ORDER.clouds + 62).
// Wrap-safe 80 m coastal-bay grid (`~640 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, coastal-bay seabed gating (`-45 m <= h <= -4 m`), strict exclusion
// of `glacial-icecap-v1`, frigid stars, dry land, shallow mudflats, deep abyssal ocean, night,
// and O'Neill Option B glass window strips (`bands >= 2`, even & odd band counts).
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createOceanDolphinsWasmViews,
  isOceanDolphinsTsFallbackForced,
  OCEAN_DOLPHINS_PROPS_STRIDE,
  type OceanDolphinsWasmViews,
  OD_F32_ARC_H,
  OD_F32_BODY_LEN,
  OD_F32_CYCLE_HZ,
  OD_F32_DIR_S,
  OD_F32_DIR_U,
  OD_F32_FACING,
  OD_F32_LEAP_SPAN,
  OD_F32_PHASE,
} from './wasm/runtime.ts';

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
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps' && bands >= 2`).
 */
export function isOceanDolphinsInOneillWindow(ring: RingSpec, absSM: number): boolean {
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
  if (ring.atmosphere.density <= OCEAN_DOLPHINS_MIN_AIR_DENSITY) return 'airless';
  if (isOceanDolphinsFrozenBiome(ring)) return 'frozen-biome';
  if (!Number.isFinite(camH) || camH > OCEAN_DOLPHINS_MAX_ALT_M) return 'high-altitude';
  if (ring.oceanFraction <= 0.005) return 'no-bays';
  if (computeDolphinDaylight(sunElevRad, sunVisible) <= 0.005) return 'night';
  return 'none';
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
  readonly wasmViews: OceanDolphinsWasmViews;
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
  const wasmViews = createOceanDolphinsWasmViews();
  return {
    packed: wasmViews.packed,
    wasmViews,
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

function evalDolphinPodTs(
  v: OceanDolphinsWasmViews,
  seedKey: bigint,
  keepThreshold: number,
  cellS: number,
  cellU: number,
  centerS: number,
  centerU: number,
  circ: number,
): number {
  const baseHash = mix64(
    seedKey ^
      (BigInt(cellS) * 0x9e3779b185ebca87n) ^
      (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
  );
  if (u01(baseHash) > keepThreshold) return 0;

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
  const facing = dirS >= 0 ? 1 : -1;

  for (let member = 0; member < podSize; member++) {
    const mh = mix64(baseHash ^ (BigInt(member + 1) * 0x2545f4914f6cdd1dn));
    const mh2 = mix64(mh ^ 0x94d049bb133111ebn);

    // Echelon pod formation: abreast + staggered slightly back along heading
    const lateralOff = (member - (podSize - 1) * 0.5) * 4.8 + (u01(mh) - 0.5) * 1.4;
    const trailOff = -member * 3.2 + (u01(mh2) - 0.5) * 1.6;
    v.candAbsS[member] = floorMod(
      centerS + podJitterS + dirS * trailOff + sideS * lateralOff,
      circ,
    );
    v.candU[member] = centerU + podJitterU + dirU * trailOff + sideU * lateralOff;

    const rArc = u01(mix64(mh ^ 0x7777n));
    const rBody = u01(mix64(mh2 ^ 0x8888n));
    // Synchronized pod wave: staggered 0.11 phase step so dolphins arc sequentially like a real pod
    const phase = (podBasePhase + member * 0.11 + (u01(mh) - 0.5) * 0.03 + 1.0) % 1.0;

    const pOff = member * OCEAN_DOLPHINS_PROPS_STRIDE;
    v.candProps[pOff + OD_F32_ARC_H] = 2.4 + rArc * 2.1;
    v.candProps[pOff + OD_F32_LEAP_SPAN] = 7.5 + rArc * 4.5;
    v.candProps[pOff + OD_F32_DIR_S] = dirS;
    v.candProps[pOff + OD_F32_DIR_U] = dirU;
    v.candProps[pOff + OD_F32_BODY_LEN] = 2.9 + rBody * 1.1;
    v.candProps[pOff + OD_F32_CYCLE_HZ] = podCycleHz;
    v.candProps[pOff + OD_F32_PHASE] = phase;
    v.candProps[pOff + OD_F32_FACING] = facing;
  }

  return podSize;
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

  const v = scratch.wasmViews;
  const evalWasm = !isOceanDolphinsTsFallbackForced() ? v.evalDolphinPod : null;
  if (evalWasm !== null) {
    v.seedKeyU64[0] = seedKey;
    v.keepThresholdF64[0] = podKeepThreshold;
  }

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

        const podSize =
          evalWasm !== null
            ? evalWasm(cellS, cellU, centerS, centerU, C)
            : evalDolphinPodTs(v, seedKey, podKeepThreshold, cellS, cellU, centerS, centerU, C);

        for (let member = 0; member < podSize && count < maxInstances; member++) {
          const absS = v.candAbsS[member] ?? 0;
          const u = v.candU[member] ?? 0;
          if (Math.abs(u) > maxU) continue;
          if (isOceanDolphinsInOneillWindow(ring, absS)) continue;

          const cOff = member * OCEAN_DOLPHINS_PROPS_STRIDE;
          const aOff = count * OCEAN_DOLPHINS_PROPS_STRIDE;
          v.anchorAbsS[count] = absS;
          v.anchorU[count] = u;
          v.anchorProps[aOff + OD_F32_ARC_H] = v.candProps[cOff + OD_F32_ARC_H] ?? 0;
          v.anchorProps[aOff + OD_F32_LEAP_SPAN] = v.candProps[cOff + OD_F32_LEAP_SPAN] ?? 0;
          v.anchorProps[aOff + OD_F32_DIR_S] = v.candProps[cOff + OD_F32_DIR_S] ?? 0;
          v.anchorProps[aOff + OD_F32_DIR_U] = v.candProps[cOff + OD_F32_DIR_U] ?? 0;
          v.anchorProps[aOff + OD_F32_BODY_LEN] = v.candProps[cOff + OD_F32_BODY_LEN] ?? 0;
          v.anchorProps[aOff + OD_F32_CYCLE_HZ] = v.candProps[cOff + OD_F32_CYCLE_HZ] ?? 0;
          v.anchorProps[aOff + OD_F32_PHASE] = v.candProps[cOff + OD_F32_PHASE] ?? 0;
          v.anchorProps[aOff + OD_F32_FACING] = v.candProps[cOff + OD_F32_FACING] ?? 1;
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
  scratch.cacheBands = ring.bands ?? 0;
  scratch.cacheGenerator = ring.generator ?? '';
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
}

function packOceanDolphinsTs(
  v: OceanDolphinsWasmViews,
  anchorCount: number,
  cappedMax: number,
  wrappedCamS: number,
  camU: number,
  circ: number,
): number {
  const out = v.packed;
  const maxR2 = OCEAN_DOLPHINS_MAX_RADIUS_M * OCEAN_DOLPHINS_MAX_RADIUS_M;

  let visible = 0;
  for (let i = 0; i < anchorCount && visible < cappedMax; i++) {
    const absS = v.anchorAbsS[i] ?? 0;
    const u = v.anchorU[i] ?? 0;

    const ds = wrapDeltaS(wrappedCamS, absS, circ);
    const du = u - camU;
    const d2 = ds * ds + du * du;
    if (!(d2 <= maxR2)) continue;

    const dist = Math.sqrt(d2);
    const nearFade = smoothstep(3.0, 10.0, dist);
    const farFade =
      1.0 - smoothstep(OCEAN_DOLPHINS_MAX_RADIUS_M * 0.65, OCEAN_DOLPHINS_MAX_RADIUS_M, dist);
    const distFade = nearFade * farFade;
    if (!(distFade > 0.005)) continue;

    const aOff = i * OCEAN_DOLPHINS_PROPS_STRIDE;
    const base = visible * OCEAN_DOLPHINS_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = v.anchorProps[aOff + OD_F32_ARC_H] ?? 0;
    out[base + 3] = v.anchorProps[aOff + OD_F32_LEAP_SPAN] ?? 0;

    out[base + 4] = v.anchorProps[aOff + OD_F32_DIR_S] ?? 0;
    out[base + 5] = v.anchorProps[aOff + OD_F32_DIR_U] ?? 0;
    out[base + 6] = v.anchorProps[aOff + OD_F32_BODY_LEN] ?? 0;
    out[base + 7] = v.anchorProps[aOff + OD_F32_CYCLE_HZ] ?? 0;

    out[base + 8] = v.anchorProps[aOff + OD_F32_PHASE] ?? 0;
    out[base + 9] = v.anchorProps[aOff + OD_F32_FACING] ?? 1;
    out[base + 10] = distFade;
    out[base + 11] = 0;

    visible++;
  }
  return visible;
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

  const totalCellsS = Math.max(1, Math.floor(C / OCEAN_DOLPHINS_CELL_M));
  const wrappedCamS = floorMod(camAbsS, C);
  const camCellS = floorMod(Math.floor(wrappedCamS / OCEAN_DOLPHINS_CELL_M), totalCellsS);
  const camCellU = Math.floor(camU / OCEAN_DOLPHINS_CELL_M);
  const cappedMax = Math.max(0, Math.min(OCEAN_DOLPHINS_MAX_INSTANCES, Math.floor(maxInstances)));
  const halfWidthM = ring.widthM * 0.5;
  const ends = ring.ends ?? '';
  const bands = ring.bands ?? 0;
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

  const v = scratch.wasmViews;
  const packWasm = !isOceanDolphinsTsFallbackForced() ? v.packOceanDolphins : null;
  const visible =
    packWasm !== null
      ? packWasm(scratch.anchorCount, cappedMax, wrappedCamS, camU, C)
      : packOceanDolphinsTs(v, scratch.anchorCount, cappedMax, wrappedCamS, camU, C);

  resultOut.visibleCount = visible;
  resultOut.cacheHit = cacheHit;
  return resultOut;
}
