// Deterministic gliding subsurface shallow-lagoon manta rays & reef schools placement
// (`?flags=lagoon-manta`, order 368 = PASS_ORDER.clouds + 58).
// Wrap-safe 48 m shallow-lagoon grid (`~480 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, shallow turquoise seabed gating (`-18 m <= h <= -1.5 m`), strict
// exclusion of `glacial-icecap-v1`, deep open ocean, dry land, night, and O'Neill Option B glass
// window strips (`bands >= 2`, even & odd band counts), and exact `0`-px `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  ANCHOR_F32_ANG_SPEED,
  ANCHOR_F32_DEPTH_VIS,
  ANCHOR_F32_FLAP_RATE,
  ANCHOR_F32_KIND,
  ANCHOR_F32_ORBIT_R,
  ANCHOR_F32_PHASE,
  ANCHOR_F32_SIZE,
  CAND_F32_ANG_SPEED,
  CAND_F32_FLAP_RATE,
  CAND_F32_KIND,
  CAND_F32_ORBIT_R,
  CAND_F32_PHASE,
  CAND_F32_SIZE,
  createLagoonMantaWasmViews,
  isLagoonMantaTsFallbackForced,
  LAGOON_MANTA_ANCHOR_PROPS_STRIDE,
  LAGOON_MANTA_CAND_PROPS_STRIDE,
  type LagoonMantaWasmViews,
} from './wasm/runtime.ts';

/** Feature flag gating gliding subsurface shallow-lagoon manta rays & reef schools. */
export const LAGOON_MANTA_FLAG = 'lagoon-manta';

/** Pass order (368): strictly after arch-earthshine (367), well before post (400). */
export const LAGOON_MANTA_PASS_ORDER = PASS_ORDER.clouds + 58;

/** Maximum concurrent instanced manta rays & reef schools drawn in 1 single instanced draw call. */
export const LAGOON_MANTA_MAX_INSTANCES = 128;

/** Quality-tier instance caps (`low` / `high`). */
export const LAGOON_MANTA_CAPS = {
  low: 56,
  high: LAGOON_MANTA_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const LAGOON_MANTA_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const LAGOON_MANTA_INSTANCE_BYTES = LAGOON_MANTA_INSTANCE_FLOATS * 4;

/** Wrap-safe shallow-lagoon probe cell size (metres). */
export const LAGOON_MANTA_CELL_M = 48;

/** Half-width of local cell window around camera (`±10` cells = `~480 m` radius). */
export const LAGOON_MANTA_CELL_RADIUS = 10;

/** Maximum horizontal radius from camera for visible mantas & reef schools (metres). */
export const LAGOON_MANTA_MAX_RADIUS_M = 480;

/** Sunlit shallow turquoise lagoon signed seabed band (metres below sea level h = 0). */
export const LAGOON_MANTA_MIN_BED_M = -18.0;
export const LAGOON_MANTA_MAX_BED_M = -1.5;

/** Minimum solar elevation (radians) for sunlit subsurface visibility. */
export const LAGOON_MANTA_MIN_SUN_ELEV_RAD = 0.04;

/** Camera altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const LAGOON_MANTA_MAX_ALT_M = 1200;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const LAGOON_MANTA_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const LAGOON_MANTA_FROZEN_TIME_S = 18.8;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type LagoonMantaSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'frozen-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-lagoon';

export interface LagoonMantaPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastSkippedReason: LagoonMantaSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed raw bathymetry sampler `(ring, absS, u) -> signedHeightM` (`< 0` underwater). */
export type LagoonMantaHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default raw bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultLagoonMantaHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
export function isLagoonMantaInOneillWindow(ring: RingSpec, absSM: number): boolean {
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
 * Returns true if the world generator or stellar climate is frozen (e.g. `glacial-icecap-v1`),
 * strictly excluding tropical/temperate lagoon mantas.
 */
export function isLagoonMantaFrozenBiome(ring: RingSpec): boolean {
  if (ring.generator === 'glacial-icecap-v1') return true;
  const lum = ring.star?.luminositySun;
  if (typeof lum === 'number' && Number.isFinite(lum) && lum < 0.25) return true;
  return false;
}

/**
 * Computes sunlit subsurface visibility in `[0, 1]` from solar elevation (radians) and visibility.
 */
export function computeLagoonDaylight(sunElevRad: number, sunVisible: number): number {
  if (!Number.isFinite(sunElevRad) || !Number.isFinite(sunVisible)) return 0;
  const vis = clamp01(sunVisible);
  if (vis <= 0.08 || sunElevRad <= LAGOON_MANTA_MIN_SUN_ELEV_RAD) return 0;
  return clamp01(vis * smoothstep(LAGOON_MANTA_MIN_SUN_ELEV_RAD, 0.34, sunElevRad));
}

/**
 * Fast-skip gate evaluated before any GPU buffer writes or render-pass setup.
 */
export function lagoonMantaSkipReason(
  ring: RingSpec,
  camH: number,
  sunElevRad: number,
  sunVisible: number,
  enabled: boolean,
): LagoonMantaSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (ring.atmosphere.density <= LAGOON_MANTA_MIN_AIR_DENSITY) return 'airless';
  if (isLagoonMantaFrozenBiome(ring)) return 'frozen-biome';
  if (!Number.isFinite(camH) || camH > LAGOON_MANTA_MAX_ALT_M) return 'high-altitude';
  if (ring.oceanFraction <= 0.005) return 'no-lagoon';
  if (computeLagoonDaylight(sunElevRad, sunVisible) <= 0.005) return 'night';
  return 'none';
}

export interface LagoonMantaScratch {
  readonly packed: Float32Array;
  readonly wasmViews: LagoonMantaWasmViews;
  readonly result: PackLagoonMantaResult;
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
  cacheSampler: LagoonMantaHeightSampler | null;
  cacheMaxInstances: number;
}

export function createLagoonMantaScratch(): LagoonMantaScratch {
  const wasmViews = createLagoonMantaWasmViews();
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

export interface PackLagoonMantaResult {
  visibleCount: number;
  cacheHit: boolean;
}

function evalLagoonCellTs(
  v: LagoonMantaWasmViews,
  seedKey: bigint,
  keepThreshold: number,
  cellS: number,
  cellU: number,
  centerS: number,
  centerU: number,
  bedCenter: number,
  circ: number,
): number {
  const baseHash = mix64(
    seedKey ^
      (BigInt(cellS) * 0x9e3779b185ebca87n) ^
      (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
  );
  if (u01(baseHash) > keepThreshold) return 0;

  // Spawn 1 gliding manta ray (`kind 0`) plus an occasional companion reef school (`kind 1`).
  const slotCount = bedCenter >= -10.5 && u01(mix64(baseHash ^ 0x1234n)) < 0.45 ? 2 : 1;

  for (let slot = 0; slot < slotCount; slot++) {
    const sh = mix64(baseHash ^ (BigInt(slot + 1) * 0x2545f4914f6cdd1dn));
    const sh2 = mix64(sh ^ 0x94d049bb133111ebn);
    const sh3 = mix64(sh2 ^ 0xbf58476d1ce4e5b9n);

    const jitterS = (u01(sh) - 0.5) * LAGOON_MANTA_CELL_M * 0.65;
    const jitterU = (u01(sh2) - 0.5) * LAGOON_MANTA_CELL_M * 0.65;
    v.candAbsS[slot] = floorMod(centerS + jitterS, circ);
    v.candU[slot] = centerU + jitterU;

    const kind = slot === 0 ? (u01(sh3) < 0.72 ? 0 : 1) : 1;
    const rSize = u01(mix64(sh3 ^ 0x4444n));
    const rOrbit = u01(mix64(sh2 ^ 0x8888n));
    const sign = u01(mix64(sh ^ 0xaaaaan)) < 0.5 ? 1 : -1;

    const pOff = slot * LAGOON_MANTA_CAND_PROPS_STRIDE;
    v.candProps[pOff + CAND_F32_SIZE] = kind === 0 ? 4.8 + rSize * 3.0 : 3.6 + rSize * 2.4;
    v.candProps[pOff + CAND_F32_ORBIT_R] = kind === 0 ? 8.5 + rOrbit * 11.5 : 4.5 + rOrbit * 6.5;
    v.candProps[pOff + CAND_F32_ANG_SPEED] =
      sign * (kind === 0 ? 0.11 + rOrbit * 0.08 : 0.18 + rOrbit * 0.12);
    v.candProps[pOff + CAND_F32_PHASE] = u01(mix64(sh ^ 0x5555n)) * Math.PI * 2;
    v.candProps[pOff + CAND_F32_FLAP_RATE] = kind === 0 ? 1.85 + rSize * 0.75 : 3.2 + rSize * 1.4;
    v.candProps[pOff + CAND_F32_KIND] = kind;
  }

  return slotCount;
}

function rebuildLagoonMantaCache(
  ring: RingSpec,
  camCellS: number,
  camCellU: number,
  totalCellsS: number,
  halfWidthM: number,
  maxInstances: number,
  heightSampler: LagoonMantaHeightSampler,
  scratch: LagoonMantaScratch,
): void {
  const C = ring.circumferenceM;
  const seedKey = BigInt.asUintN(64, ring.seed) ^ 0x1a90_04a4_7a53_00c1n;
  const maxU = Math.max(0, halfWidthM - LAGOON_MANTA_CELL_M * 0.75);
  // Richer shallow-lagoon density in tropical atolls, braided deltas, and archipelagos.
  const isTropicalGen =
    ring.generator === 'coral-atoll-v1' ||
    ring.generator === 'braided-delta-v1' ||
    ring.generator === 'archipelago-v1';
  const keepThreshold = isTropicalGen ? 0.78 : 0.62;

  const v = scratch.wasmViews;
  const evalWasm = !isLagoonMantaTsFallbackForced() ? v.evalLagoonCell : null;
  if (evalWasm !== null) {
    v.seedKeyU64[0] = seedKey;
    v.keepThresholdF64[0] = keepThreshold;
  }

  let count = 0;

  for (let ringDist = 0; ringDist <= LAGOON_MANTA_CELL_RADIUS && count < maxInstances; ringDist++) {
    for (let duCell = -ringDist; duCell <= ringDist && count < maxInstances; duCell++) {
      for (let dsCell = -ringDist; dsCell <= ringDist && count < maxInstances; dsCell++) {
        if (Math.max(Math.abs(dsCell), Math.abs(duCell)) !== ringDist) continue;

        const cellS = floorMod(camCellS + dsCell, totalCellsS);
        const cellU = camCellU + duCell;

        const centerS = floorMod((cellS + 0.5) * LAGOON_MANTA_CELL_M, C);
        const centerU = (cellU + 0.5) * LAGOON_MANTA_CELL_M;
        if (Math.abs(centerU) > maxU) continue;
        if (isLagoonMantaInOneillWindow(ring, centerS)) continue;

        const bedCenter = heightSampler(ring, centerS, centerU);
        if (
          !Number.isFinite(bedCenter) ||
          bedCenter < LAGOON_MANTA_MIN_BED_M ||
          bedCenter > LAGOON_MANTA_MAX_BED_M
        ) {
          continue;
        }

        const slotCount =
          evalWasm !== null
            ? evalWasm(cellS, cellU, centerS, centerU, bedCenter, C)
            : evalLagoonCellTs(
                v,
                seedKey,
                keepThreshold,
                cellS,
                cellU,
                centerS,
                centerU,
                bedCenter,
                C,
              );

        for (let slot = 0; slot < slotCount && count < maxInstances; slot++) {
          const absS = v.candAbsS[slot] ?? 0;
          const u = v.candU[slot] ?? 0;
          if (Math.abs(u) > maxU) continue;
          if (isLagoonMantaInOneillWindow(ring, absS)) continue;

          const bedH = slot === 0 ? bedCenter : heightSampler(ring, absS, u);
          if (
            !Number.isFinite(bedH) ||
            bedH < LAGOON_MANTA_MIN_BED_M ||
            bedH > LAGOON_MANTA_MAX_BED_M
          ) {
            continue;
          }

          const depthT = clamp01(
            (-bedH - Math.abs(LAGOON_MANTA_MAX_BED_M)) /
              (Math.abs(LAGOON_MANTA_MIN_BED_M) - Math.abs(LAGOON_MANTA_MAX_BED_M)),
          );
          // Shallow turquoise water (-2..-7 m) reveals crisp dark silhouettes; deeper water attenuates softly.
          const depthVis = 0.96 - 0.56 * smoothstep(0.05, 0.95, depthT);

          const cOff = slot * LAGOON_MANTA_CAND_PROPS_STRIDE;
          const aOff = count * LAGOON_MANTA_ANCHOR_PROPS_STRIDE;
          v.anchorAbsS[count] = absS;
          v.anchorU[count] = u;
          v.anchorProps[aOff + ANCHOR_F32_SIZE] = v.candProps[cOff + CAND_F32_SIZE] ?? 0;
          v.anchorProps[aOff + ANCHOR_F32_ORBIT_R] = v.candProps[cOff + CAND_F32_ORBIT_R] ?? 0;
          v.anchorProps[aOff + ANCHOR_F32_ANG_SPEED] = v.candProps[cOff + CAND_F32_ANG_SPEED] ?? 0;
          v.anchorProps[aOff + ANCHOR_F32_PHASE] = v.candProps[cOff + CAND_F32_PHASE] ?? 0;
          v.anchorProps[aOff + ANCHOR_F32_FLAP_RATE] = v.candProps[cOff + CAND_F32_FLAP_RATE] ?? 0;
          v.anchorProps[aOff + ANCHOR_F32_KIND] = v.candProps[cOff + CAND_F32_KIND] ?? 0;
          v.anchorProps[aOff + ANCHOR_F32_DEPTH_VIS] = depthVis;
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

function packLagoonMantasTs(
  v: LagoonMantaWasmViews,
  anchorCount: number,
  cappedMax: number,
  wrappedCamS: number,
  camU: number,
  hoverH: number,
  circ: number,
): number {
  const out = v.packed;
  const maxR2 = LAGOON_MANTA_MAX_RADIUS_M * LAGOON_MANTA_MAX_RADIUS_M;
  const edge0 = LAGOON_MANTA_MAX_RADIUS_M * 0.62;
  const edge1 = LAGOON_MANTA_MAX_RADIUS_M;

  let visible = 0;
  for (let i = 0; i < anchorCount && visible < cappedMax; i++) {
    const absS = v.anchorAbsS[i] ?? 0;
    const u = v.anchorU[i] ?? 0;

    const ds = wrapDeltaS(wrappedCamS, absS, circ);
    const du = u - camU;
    const d2 = ds * ds + du * du;
    if (!(d2 <= maxR2)) continue;

    const dist = Math.sqrt(d2);
    const distFade = 1.0 - smoothstep(edge0, edge1, dist);
    if (!(distFade > 0.005)) continue;

    const aOff = i * LAGOON_MANTA_ANCHOR_PROPS_STRIDE;
    const base = visible * LAGOON_MANTA_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = hoverH;
    out[base + 3] = v.anchorProps[aOff + ANCHOR_F32_SIZE] ?? 0;

    out[base + 4] = v.anchorProps[aOff + ANCHOR_F32_ORBIT_R] ?? 0;
    out[base + 5] = v.anchorProps[aOff + ANCHOR_F32_ANG_SPEED] ?? 0;
    out[base + 6] = v.anchorProps[aOff + ANCHOR_F32_PHASE] ?? 0;
    out[base + 7] = v.anchorProps[aOff + ANCHOR_F32_FLAP_RATE] ?? 0;

    out[base + 8] = v.anchorProps[aOff + ANCHOR_F32_KIND] ?? 0;
    out[base + 9] = v.anchorProps[aOff + ANCHOR_F32_DEPTH_VIS] ?? 0;
    out[base + 10] = distFade;
    out[base + 11] = 0;

    visible++;
  }
  return visible;
}

/**
 * Packs visible gliding shallow-lagoon manta rays & reef schools into `scratch.packed`
 * with zero per-frame heap allocations (`0` height probes on warm frames).
 *
 * Instance layout (3 × vec4<f32> = 48 B):
 * - `v0 = [dsM, duM, waterHoverH, sizeM]`
 * - `v1 = [orbitRadiusM, angularSpeed, phase, flapRate]`
 * - `v2 = [kind, depthVis, distFade, unused]`
 */
export function packLagoonMantaInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camH: number,
  maxInstances: number,
  heightSampler: LagoonMantaHeightSampler,
  scratch: LagoonMantaScratch,
  resultOut?: PackLagoonMantaResult,
): PackLagoonMantaResult {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) {
    if (resultOut) {
      resultOut.visibleCount = 0;
      resultOut.cacheHit = false;
      return resultOut;
    }
    return { visibleCount: 0, cacheHit: false };
  }

  const totalCellsS = Math.max(1, Math.floor(C / LAGOON_MANTA_CELL_M));
  const wrappedCamS = floorMod(camAbsS, C);
  const camCellS = floorMod(Math.floor(wrappedCamS / LAGOON_MANTA_CELL_M), totalCellsS);
  const camCellU = Math.floor(camU / LAGOON_MANTA_CELL_M);
  const cappedMax = Math.max(0, Math.min(LAGOON_MANTA_MAX_INSTANCES, Math.floor(maxInstances)));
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
    rebuildLagoonMantaCache(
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

  // Subtle altitude-aware lift above water surface h = 0 avoids reversed-Z z-fighting from high altitude.
  const hoverH = 0.08 + Math.min(0.42, Math.max(0, camH - 20) * 0.00045);
  const v = scratch.wasmViews;
  const packWasm = !isLagoonMantaTsFallbackForced() ? v.packLagoonMantas : null;
  const visible =
    packWasm !== null
      ? packWasm(scratch.anchorCount, cappedMax, wrappedCamS, camU, hoverH, C)
      : packLagoonMantasTs(v, scratch.anchorCount, cappedMax, wrappedCamS, camU, hoverH, C);

  if (resultOut) {
    resultOut.visibleCount = visible;
    resultOut.cacheHit = cacheHit;
    return resultOut;
  }
  return { visibleCount: visible, cacheHit };
}
