// Deterministic gliding subsurface shallow-lagoon manta rays & reef schools placement
// (`?flags=lagoon-manta`, order 368 = PASS_ORDER.clouds + 58).
// Wrap-safe 48 m shallow-lagoon grid (`~480 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, shallow turquoise seabed gating (`-18 m <= h <= -1.5 m`), strict
// exclusion of `glacial-icecap-v1`, deep open ocean, dry land, night, and O'Neill Option B glass
// window strips (`bands >= 2`, even, odd, and defaulted `oneill-banded-v1`), and exact `0`-px
// `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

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

/**
 * Hue-preserving linear HDR ceiling for subsurface lagoon manta rays & reef schools
 * (well below bloom threshold so sunlit dorsal highlights never clip or sparkle).
 */
export const LAGOON_MANTA_HDR_CAP = 0.45;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Default number of land/window band pairs on capped `oneill-banded-v1` rings with omitted `bands`. */
const DEFAULT_ONEILL_BAND_PAIRS = 3;

const TROPICAL_LAGOON_GENERATORS = new Set([
  'coral-atoll-v1',
  'braided-delta-v1',
  'archipelago-v1',
  'bioluminescent-fjords-v1',
]);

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
  lastUsedF16: boolean;
  lastUploadedBytes: number;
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

function normaliseGenerator(generator: string | undefined): string {
  return typeof generator === 'string' ? generator.trim().toLowerCase() : '';
}

/**
 * Resolves the effective O'Neill Option B land/window band-pair count for lagoon placement:
 * - Open rings (`ends !== 'caps'`) -> `0`
 * - Explicit finite `bands <= 1` (Option A solid cylinder) -> `0`
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`)
 * - Omitted or non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` -> `3` (`3L+3W`)
 */
export function lagoonMantaOneillBandPairCount(ring: RingSpec): number {
  if (ring.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    return 0;
  }
  return normaliseGenerator(ring.generator) === 'oneill-banded-v1' ? DEFAULT_ONEILL_BAND_PAIRS : 0;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps' && bands >= 2`, or
 * defaulted capped `oneill-banded-v1`).
 */
export function isLagoonMantaInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairCount = lagoonMantaOneillBandPairCount(ring);
  if (pairCount <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return false;
  const effectiveRing = windowBandPairCount(ring) > 0 ? ring : { ...ring, bands: pairCount * 2 };
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairCount;
  return (
    isOneillWindowStrip(effectiveRing, sNorm) ||
    isOneillWindowStrip(effectiveRing, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(effectiveRing, floorMod(sNorm + margin, 1))
  );
}

/**
 * Multi-tile-safe helper checking whether a `ViewState` position `(ts0, s)` lies inside an
 * O'Neill Option B glass window strip.
 */
export function isLagoonMantaPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  return isLagoonMantaInOneillWindow(ring, safeTs0 * TILE_BASE_M + safeS);
}

/**
 * Returns true if the world generator or stellar climate is frozen (e.g. `glacial-icecap-v1`),
 * strictly excluding tropical/temperate lagoon mantas.
 */
export function isLagoonMantaFrozenBiome(ring: RingSpec): boolean {
  if (normaliseGenerator(ring.generator) === 'glacial-icecap-v1') return true;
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
  const airDensity = ring.atmosphere?.density;
  if (!Number.isFinite(airDensity) || (airDensity ?? 0) <= LAGOON_MANTA_MIN_AIR_DENSITY) {
    return 'airless';
  }
  if (isLagoonMantaFrozenBiome(ring)) return 'frozen-biome';
  if (!Number.isFinite(camH) || camH > LAGOON_MANTA_MAX_ALT_M) return 'high-altitude';
  const oceanFrac = ring.oceanFraction;
  if (!Number.isFinite(oceanFrac) || oceanFrac <= 0.005) return 'no-lagoon';
  if (computeLagoonDaylight(sunElevRad, sunVisible) <= 0.005) return 'night';
  return 'none';
}

interface CachedLagoonAnchor {
  absS: number;
  u: number;
  /** Wingspan / school size (metres). */
  sizeM: number;
  /** Banking circular cruise radius (metres). */
  orbitRadiusM: number;
  /** Angular glide rate (rad/s, signed for CW/CCW arcs). */
  angularSpeed: number;
  /** Initial glide phase `[0, 2π)`. */
  phase: number;
  /** `0` = winged manta ray silhouette, `1` = companion reef-fish school. */
  kind: number;
  /** Water-depth visibility factor `[0.35, 1.0]` (crisper in shallow `-2..-7 m`, softer deeper). */
  depthVis: number;
  /** Wing-flap cadence / shimmer frequency (rad/s). */
  flapRate: number;
}

export interface LagoonMantaScratch {
  readonly packed: Float32Array;
  readonly anchors: CachedLagoonAnchor[];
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
  const anchors: CachedLagoonAnchor[] = [];
  for (let i = 0; i < LAGOON_MANTA_MAX_INSTANCES; i++) {
    anchors.push({
      absS: 0,
      u: 0,
      sizeM: 6,
      orbitRadiusM: 12,
      angularSpeed: 0.14,
      phase: 0,
      kind: 0,
      depthVis: 0.85,
      flapRate: 2.0,
    });
  }
  return {
    packed: new Float32Array(LAGOON_MANTA_MAX_INSTANCES * LAGOON_MANTA_INSTANCE_FLOATS),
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

export interface PackLagoonMantaResult {
  visibleCount: number;
  cacheHit: boolean;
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
  // Richer shallow-lagoon density in tropical atolls, braided deltas, archipelagos, and fjords.
  const normGen = normaliseGenerator(ring.generator);
  const isTropicalGen = TROPICAL_LAGOON_GENERATORS.has(normGen);
  const keepThreshold = isTropicalGen ? 0.78 : 0.62;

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

        const baseHash = mix64(
          seedKey ^
            (BigInt(cellS) * 0x9e3779b185ebca87n) ^
            (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
        );

        if (u01(baseHash) > keepThreshold) continue;

        // Spawn 1 gliding manta ray (`kind 0`) plus an occasional companion reef school (`kind 1`).
        const slotCount = bedCenter >= -10.5 && u01(mix64(baseHash ^ 0x1234n)) < 0.45 ? 2 : 1;

        for (let slot = 0; slot < slotCount && count < maxInstances; slot++) {
          const sh = mix64(baseHash ^ (BigInt(slot + 1) * 0x2545f4914f6cdd1dn));
          const sh2 = mix64(sh ^ 0x94d049bb133111ebn);
          const sh3 = mix64(sh2 ^ 0xbf58476d1ce4e5b9n);

          const jitterS = (u01(sh) - 0.5) * LAGOON_MANTA_CELL_M * 0.65;
          const jitterU = (u01(sh2) - 0.5) * LAGOON_MANTA_CELL_M * 0.65;
          const absS = floorMod(centerS + jitterS, C);
          const u = centerU + jitterU;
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

          const kind = slot === 0 ? (u01(sh3) < 0.72 ? 0 : 1) : 1;
          const depthT = clamp01(
            (-bedH - Math.abs(LAGOON_MANTA_MAX_BED_M)) /
              (Math.abs(LAGOON_MANTA_MIN_BED_M) - Math.abs(LAGOON_MANTA_MAX_BED_M)),
          );
          // Shallow turquoise water (-2..-7 m) reveals crisp dark silhouettes; deeper water attenuates softly.
          const depthVis = 0.96 - 0.56 * smoothstep(0.05, 0.95, depthT);

          const rSize = u01(mix64(sh3 ^ 0x4444n));
          const rOrbit = u01(mix64(sh2 ^ 0x8888n));
          const sign = u01(mix64(sh ^ 0xaaaaan)) < 0.5 ? 1 : -1;

          const sizeM = kind === 0 ? 4.8 + rSize * 3.0 : 3.6 + rSize * 2.4;
          const orbitRadiusM = kind === 0 ? 8.5 + rOrbit * 11.5 : 4.5 + rOrbit * 6.5;
          const angularSpeed = sign * (kind === 0 ? 0.11 + rOrbit * 0.08 : 0.18 + rOrbit * 0.12);
          const flapRate = kind === 0 ? 1.85 + rSize * 0.75 : 3.2 + rSize * 1.4;

          const dst = scratch.anchors[count];
          if (!dst) break;
          dst.absS = absS;
          dst.u = u;
          dst.sizeM = sizeM;
          dst.orbitRadiusM = orbitRadiusM;
          dst.angularSpeed = angularSpeed;
          dst.phase = u01(mix64(sh ^ 0x5555n)) * Math.PI * 2;
          dst.kind = kind;
          dst.depthVis = depthVis;
          dst.flapRate = flapRate;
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
  scratch.cacheBands = lagoonMantaOneillBandPairCount(ring);
  scratch.cacheGenerator = normGen;
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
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
  const widthM = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camU)
  ) {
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
  const cappedMax = Math.max(
    0,
    Math.min(
      LAGOON_MANTA_MAX_INSTANCES,
      Math.floor(Number.isFinite(maxInstances) ? maxInstances : 0),
    ),
  );
  const halfWidthM = widthM * 0.5;
  const ends = ring.ends ?? '';
  const bands = lagoonMantaOneillBandPairCount(ring);
  const generator = normaliseGenerator(ring.generator);
  const safeCamH = Number.isFinite(camH) ? camH : 0;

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

  const out = scratch.packed;
  const maxR2 = LAGOON_MANTA_MAX_RADIUS_M * LAGOON_MANTA_MAX_RADIUS_M;
  // Subtle altitude-aware lift above water surface h = 0 avoids reversed-Z z-fighting from high altitude.
  const hoverH = 0.08 + Math.min(0.42, Math.max(0, safeCamH - 20) * 0.00045);

  let visible = 0;
  for (let i = 0; i < scratch.anchorCount && visible < cappedMax; i++) {
    const a = scratch.anchors[i];
    if (!a) break;

    const ds = wrapDeltaS(wrappedCamS, a.absS, C);
    const du = a.u - camU;
    const d2 = ds * ds + du * du;
    if (d2 > maxR2) continue;

    const dist = Math.sqrt(d2);
    const distFade =
      1.0 - smoothstep(LAGOON_MANTA_MAX_RADIUS_M * 0.62, LAGOON_MANTA_MAX_RADIUS_M, dist);
    if (distFade <= 0.005) continue;

    const base = visible * LAGOON_MANTA_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = hoverH;
    out[base + 3] = a.sizeM;

    out[base + 4] = a.orbitRadiusM;
    out[base + 5] = a.angularSpeed;
    out[base + 6] = a.phase;
    out[base + 7] = a.flapRate;

    out[base + 8] = a.kind;
    out[base + 9] = a.depthVis;
    out[base + 10] = distFade;
    out[base + 11] = 0;

    visible++;
  }

  if (resultOut) {
    resultOut.visibleCount = visible;
    resultOut.cacheHit = cacheHit;
    return resultOut;
  }
  return { visibleCount: visible, cacheHit };
}
