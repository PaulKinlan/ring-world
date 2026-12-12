// Deterministic sunbaked desert dust devils & windblown sand-crest veils (`?flags=sand-devils`,
// order 306 = PASS_ORDER.atmosphere + 6). Zero per-frame heap allocations on warm frames (cached
// per 180 m camera cell; wrap-safe across s = 0 / C via `floorMod` / `wrapDeltaS`), strictly
// excludes ocean, alpine snow, night (`daylight < 0.30`), and O'Neill Option B window strips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

/** Feature flag gating sunbaked desert dust devils & windblown sand-crest veils. */
export const SAND_DEVILS_FLAG = 'sand-devils';

/** Pass order (306): cleanly between waterfalls (305) and alpine-spindrift (307). */
export const SAND_DEVILS_PASS_ORDER = PASS_ORDER.atmosphere + 6;

/** Maximum concurrent vortices & blowing sand veils drawn in 1 single instanced draw call. */
export const SAND_DEVILS_MAX_INSTANCES = 64;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const SAND_DEVILS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const SAND_DEVILS_INSTANCE_BYTES = SAND_DEVILS_INSTANCE_FLOATS * 4;

/** Wrap-safe dry-basin probe cell size (metres). */
export const SAND_DEVILS_CELL_M = 180;

/** Half-width of local cell window around camera (`±6` cells = `~1,080 m` radius). */
export const SAND_DEVILS_CELL_RADIUS = 6;

/** Maximum horizontal radius from camera for visible dust devils & veils (metres). */
export const SAND_DEVILS_MAX_RADIUS_M = 1080;

/** Dry midland basin/plateau elevation bounds (metres, clamped below climate snowline). */
export const SAND_DEVILS_MIN_GROUND_M = 18.0;
export const SAND_DEVILS_MAX_GROUND_M = 680.0;

/** Minimum solar daylight threshold required for convective desert dust devils (`0`-draw skip below). */
export const SAND_DEVILS_MIN_DAYLIGHT = 0.3;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const SAND_DEVILS_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const SAND_DEVILS_FROZEN_TIME_S = 31.5;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

const SAND_DEVILS_NON_ARID_GENERATORS = new Set([
  'glacial-icecap-v1',
  'glacial-lagoons-v1',
  'alpine-fjord-v1',
  'coral-atoll-v1',
  'braided-delta-v1',
  'cloud-forest-v1',
]);

export function isSandDevilsExcludedGenerator(ring: RingSpec | null | undefined): boolean {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen.length > 0 && SAND_DEVILS_NON_ARID_GENERATORS.has(gen);
}

export type SandDevilsSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'night'
  | 'no-basins';

export interface SandDevilsPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastSkippedReason: SandDevilsSkipReason;
  lastBindGroupRebuilds: number;
  lastUploadedBytes: number;
  usedF16: boolean;
}

/** Injectable terrain height sampler `(ring, absS, u) -> heightM` (zero allocations). */
export type SandHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default height sampler delegating to `@arcward/render`'s `syntheticHeightAt`. */
export function defaultSandHeightSampler(ring: RingSpec, absS: number, u: number): number {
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

/** Overflow-safe wrapped circumferential position in `[0, circumferenceM)` (`-0 -> 0`). */
export function wrapSandDevilsAbsS(
  view: Readonly<Pick<ViewState, 'ts0' | 's'>> | null | undefined,
  circumferenceM: number,
): number {
  if (!view || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
  const s = Number.isFinite(view.s) ? view.s : 0;
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(ts0Mod * tileMod + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

function seedToBigInt(seed: bigint | number | undefined): bigint {
  if (typeof seed === 'bigint') return seed & MASK64;
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return BigInt(Math.trunc(seed)) & MASK64;
  }
  return 0x6a09e667bb67ae85n;
}

function isSandWrecked(ring: RingSpec | null | undefined): boolean {
  if (!ring || typeof ring !== 'object') return false;
  if ((ring as { wrecked?: unknown }).wrecked === true) return true;
  return typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked';
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  if (!Number.isFinite(fromS) || !Number.isFinite(toS)) return 0;
  let d = floorMod(toS - fromS, circumferenceM);
  if (d > 0.5 * circumferenceM) d -= circumferenceM;
  return d === 0 ? 0 : d;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Climate-adapted upper elevation ceiling (metres) for sunbaked basins: capped at `680 m` and
 * strictly below snowline (with graceful scaling on closed O'Neill cylinders).
 */
export function computeSandBasinCeilingM(ring: RingSpec): number {
  const lum =
    Number.isFinite(ring.star?.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1.0;
  const climateSnowline = 260 + 420 * smoothstep(0.45, 1.85, lum);
  const capped = Math.min(SAND_DEVILS_MAX_GROUND_M, climateSnowline);
  if (ring.ends === 'caps') {
    const rCap = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM * 0.14 : 320;
    return Math.max(95, Math.min(capped, rCap));
  }
  return capped;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`bands >= 2`).
 */
export function isSandInOneillWindow(ring: RingSpec, absSM: number): boolean {
  if (!ring || !Number.isFinite(absSM)) return false;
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
 * Computes smooth `[0, 1]` solar surface-heating daylight metric (`0` at night/eclipse, `1` at noon).
 */
export function computeSandDaylight(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : -0.2;
  return clamp01(vis * smoothstep(-0.02, 0.34, elev));
}

/**
 * Fast-skip gate evaluated before any dry-basin probes or GPU draws.
 */
export function sandDevilsSkipReason(
  ring: RingSpec,
  daylight: number,
  enabled = true,
  camH?: number,
): SandDevilsSkipReason {
  if (!enabled || !ring) return 'inactive';
  if (isSandWrecked(ring)) return 'wrecked';
  const air = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (air <= SAND_DEVILS_MIN_AIR_DENSITY) return 'airless';
  if (isSandDevilsExcludedGenerator(ring)) return 'no-basins';
  if (!Number.isFinite(daylight) || daylight < SAND_DEVILS_MIN_DAYLIGHT) return 'night';
  if (
    camH !== undefined &&
    (!Number.isFinite(camH) ||
      camH > computeSandBasinCeilingM(ring) + 70 + SAND_DEVILS_MAX_RADIUS_M)
  ) {
    return 'no-basins';
  }
  return 'none';
}

interface CachedSandDevilCell {
  readonly anchorS: number;
  readonly anchorU: number;
  readonly groundH: number;
  readonly heightM: number;
  readonly baseWidthM: number;
  readonly topWidthM: number;
  readonly driftSpeed: number;
  readonly phaseRad: number;
  readonly kind: number;
  readonly hueSeed: number;
  readonly spinSign: number;
  readonly tiltFrac: number;
}

/**
 * Pre-allocated dry-basin anchor cache + GPU instance upload staging buffer (zero per-frame heap
 * allocations on warm frames).
 */
export interface SandDevilsScratch {
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorGroundH: Float32Array;
  readonly anchorHeightM: Float32Array;
  readonly anchorBaseWidthM: Float32Array;
  readonly anchorTopWidthM: Float32Array;
  readonly anchorDriftSpeed: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorKind: Uint8Array;
  readonly anchorHueSeed: Float32Array;
  readonly anchorSpinSign: Float32Array;
  readonly anchorTiltFrac: Float32Array;
  readonly cellCache: BoundedCellCache<CachedSandDevilCell>;
  anchorCount: number;

  cachedRing: RingSpec | null;
  cachedSeed: bigint;
  cachedC: number;
  cachedBands: number;
  cachedEnds: string;
  cachedSampler: SandHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  lastCacheHit: boolean;
  lastProbeCount: number;

  readonly instances: Float32Array;
  readonly capacity: number;
}

export function createSandDevilsScratch(capacity = SAND_DEVILS_MAX_INSTANCES): SandDevilsScratch {
  const cap = Math.max(1, Math.floor(capacity));
  return {
    anchorAbsS: new Float64Array(cap),
    anchorU: new Float32Array(cap),
    anchorGroundH: new Float32Array(cap),
    anchorHeightM: new Float32Array(cap),
    anchorBaseWidthM: new Float32Array(cap),
    anchorTopWidthM: new Float32Array(cap),
    anchorDriftSpeed: new Float32Array(cap),
    anchorPhaseRad: new Float32Array(cap),
    anchorKind: new Uint8Array(cap),
    anchorHueSeed: new Float32Array(cap),
    anchorSpinSign: new Float32Array(cap),
    anchorTiltFrac: new Float32Array(cap),
    cellCache: new BoundedCellCache<CachedSandDevilCell>(),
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
    instances: new Float32Array(cap * SAND_DEVILS_INSTANCE_FLOATS),
    capacity: cap,
  };
}

/**
 * Populates `scratch.instances` for the current camera position with zero heap allocations.
 * Warm frames staying within the same `180 m` cell perform `0` height probes.
 */
export function packSandDevilsInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  sampler: SandHeightSampler,
  scratch: SandDevilsScratch,
  camH?: number,
): number {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (C <= 0 || !Number.isFinite(camAbsS) || !Number.isFinite(camU)) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }
  if (isSandDevilsExcludedGenerator(ring)) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }
  if (
    camH !== undefined &&
    (!Number.isFinite(camH) ||
      camH > computeSandBasinCeilingM(ring) + 70 + SAND_DEVILS_MAX_RADIUS_M)
  ) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    return 0;
  }

  const totalCellsS = Math.max(1, Math.round(C / SAND_DEVILS_CELL_M));
  const cellStepS = C / totalCellsS;
  const wrappedCamS = floorMod(camAbsS, C);
  const centerCellS = Math.floor(wrappedCamS / cellStepS) % totalCellsS;
  const centerCellU = Math.floor(camU / SAND_DEVILS_CELL_M);
  const bands = typeof ring.bands === 'number' ? ring.bands : 0;
  const ends = ring.ends ?? 'rim';
  const seed = seedToBigInt(ring.seed);

  const cacheHit =
    scratch.cachedRing === ring &&
    scratch.cachedSeed === seed &&
    scratch.cachedC === C &&
    scratch.cachedBands === bands &&
    scratch.cachedEnds === ends &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === centerCellS &&
    scratch.cachedCellU === centerCellU;

  scratch.lastCacheHit = cacheHit;

  if (!cacheHit) {
    scratch.cachedRing = ring;
    scratch.cachedSeed = seed;
    scratch.cachedC = C;
    scratch.cachedBands = bands;
    scratch.cachedEnds = ends;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = centerCellS;
    scratch.cachedCellU = centerCellU;

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
    const ceilingM = computeSandBasinCeilingM(ring);
    const R = SAND_DEVILS_CELL_RADIUS;
    const cap = scratch.capacity;
    const cellCache = scratch.cellCache;
    cellCache.ensureScope(
      ring,
      seed,
      C,
      ring.widthM,
      ends,
      bands,
      ring.generator ?? '',
      sampler,
      SAND_DEVILS_CELL_M,
      ceilingM,
      halfW,
      centerCellS,
      centerCellU,
      totalCellsS,
    );
    let count = 0;
    let probes = 0;

    for (let du = -R; du <= R && count < cap; du++) {
      const cu = centerCellU + du;
      const cellCenterU = (cu + 0.5) * SAND_DEVILS_CELL_M;
      if (halfW > 0 && Math.abs(cellCenterU) > halfW - SAND_DEVILS_CELL_M) continue;

      for (let ds = -R; ds <= R && count < cap; ds++) {
        if (ds * ds + du * du > R * R + 2) continue;

        const cs = (((centerCellS + ds) % totalCellsS) + totalCellsS) % totalCellsS;
        const cacheKey = cellCache.keyFor(cs, cu, totalCellsS);
        let cellEntry = cacheKey !== null ? cellCache.get(cacheKey) : undefined;

        if (cellEntry === undefined) {
          cellEntry = null;
          const cellCenterS = (cs + 0.5) * cellStepS;

          // Strict O'Neill Option B window-strip exclusion
          if (!isSandInOneillWindow(ring, cellCenterS)) {
            probes++;
            const groundH = sampler(ring, cellCenterS, cellCenterU);
            if (
              Number.isFinite(groundH) &&
              groundH >= SAND_DEVILS_MIN_GROUND_M &&
              groundH <= ceilingM
            ) {
              const cellKey =
                (seed ^
                  (BigInt(cs) * 0x517cc1b727220a95n) ^
                  (BigInt(cu + 0x40000000) * 0x2545f4914f6cdd1dn)) &
                MASK64;
              const hCell = mix64(cellKey);
              // Sparse natural desert spacing (~60% of eligible dry basin cells spawn 1 feature)
              if (u01(hCell) <= 0.62) {
                const h1 = mix64(hCell ^ 0x94d049bb133111ebn);
                const h2 = mix64(h1 ^ 0xbf58476d1ce4e5b9n);
                const h3 = mix64(h2 ^ 0x9e3779b97f4a7c15n);

                const offS = (u01(h1) - 0.5) * cellStepS * 0.72;
                const offU = (u01(h2) - 0.5) * SAND_DEVILS_CELL_M * 0.72;
                const anchorS = floorMod(cellCenterS + offS, C);
                if (!isSandInOneillWindow(ring, anchorS)) {
                  const anchorU = cellCenterU + offU;

                  // 58% tall swirling dust-devil vortices (18..65 m), 42% low windblown sand-crest veils (7..15 m)
                  const isVeil = u01(h3) >= 0.58;
                  const kind = isVeil ? 1 : 0;

                  let heightM: number;
                  let baseWidthM: number;
                  let topWidthM: number;
                  let driftSpeed: number;
                  if (!isVeil) {
                    heightM = 18 + u01(mix64(h1 ^ 0x11n)) * 47;
                    baseWidthM = 3.0 + u01(mix64(h2 ^ 0x22n)) * 3.2;
                    topWidthM = baseWidthM * (2.2 + u01(mix64(h3 ^ 0x33n)) * 1.1);
                    driftSpeed = 1.8 + u01(mix64(h1 ^ 0x44n)) * 2.4;
                  } else {
                    heightM = 7 + u01(mix64(h1 ^ 0x55n)) * 8;
                    baseWidthM = 18 + u01(mix64(h2 ^ 0x66n)) * 16;
                    topWidthM = baseWidthM * 1.15;
                    driftSpeed = 3.2 + u01(mix64(h3 ^ 0x77n)) * 3.0;
                  }

                  cellEntry = {
                    anchorS,
                    anchorU,
                    groundH,
                    heightM,
                    baseWidthM,
                    topWidthM,
                    driftSpeed,
                    phaseRad: u01(mix64(h2 ^ 0x88n)) * Math.PI * 2,
                    kind,
                    hueSeed: u01(mix64(h3 ^ 0x99n)),
                    spinSign: u01(mix64(h1 ^ 0xaan)) < 0.72 ? 1 : -1,
                    tiltFrac: 0.08 + u01(mix64(h2 ^ 0xbbn)) * 0.16,
                  };
                }
              }
            }
          }
          if (cacheKey !== null) {
            cellCache.set(cacheKey, cellEntry);
          }
        }

        if (cellEntry === null) continue;

        scratch.anchorAbsS[count] = cellEntry.anchorS;
        scratch.anchorU[count] = cellEntry.anchorU;
        scratch.anchorGroundH[count] = cellEntry.groundH;
        scratch.anchorHeightM[count] = cellEntry.heightM;
        scratch.anchorBaseWidthM[count] = cellEntry.baseWidthM;
        scratch.anchorTopWidthM[count] = cellEntry.topWidthM;
        scratch.anchorDriftSpeed[count] = cellEntry.driftSpeed;
        scratch.anchorPhaseRad[count] = cellEntry.phaseRad;
        scratch.anchorKind[count] = cellEntry.kind;
        scratch.anchorHueSeed[count] = cellEntry.hueSeed;
        scratch.anchorSpinSign[count] = cellEntry.spinSign;
        scratch.anchorTiltFrac[count] = cellEntry.tiltFrac;
        count++;
      }
    }

    scratch.anchorCount = count;
    scratch.lastProbeCount = probes;
  } else {
    scratch.lastProbeCount = 0;
  }

  const maxR2 = SAND_DEVILS_MAX_RADIUS_M * SAND_DEVILS_MAX_RADIUS_M;
  const hasCamH = camH !== undefined && Number.isFinite(camH);
  const curveMargin = Math.min(
    300,
    maxR2 /
      (2 * Math.max(500, Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3200)),
  );
  const out = scratch.instances;
  let visible = 0;

  for (let i = 0; i < scratch.anchorCount; i++) {
    const aS = scratch.anchorAbsS[i] ?? 0;
    const aU = scratch.anchorU[i] ?? 0;
    const relS = wrapDeltaS(wrappedCamS, aS, C);
    const relU = aU - camU;
    const d2dSq = relS * relS + relU * relU;
    if (d2dSq > maxR2) continue;

    const groundH = scratch.anchorGroundH[i] ?? 40;
    const heightM = scratch.anchorHeightM[i] ?? 32;
    if (hasCamH) {
      const rawDh = Math.abs(groundH + 0.5 * heightM - camH);
      const minDh = rawDh > curveMargin ? rawDh - curveMargin : 0;
      if (d2dSq + minDh * minDh > maxR2) continue;
    }

    const base = visible * SAND_DEVILS_INSTANCE_FLOATS;
    out[base] = relS;
    out[base + 1] = relU;
    out[base + 2] = groundH;
    out[base + 3] = heightM;

    out[base + 4] = scratch.anchorBaseWidthM[i] ?? 4;
    out[base + 5] = scratch.anchorTopWidthM[i] ?? 10;
    out[base + 6] = scratch.anchorDriftSpeed[i] ?? 2.5;
    out[base + 7] = scratch.anchorPhaseRad[i] ?? 0;

    out[base + 8] = scratch.anchorKind[i] ?? 0;
    out[base + 9] = scratch.anchorHueSeed[i] ?? 0.5;
    out[base + 10] = scratch.anchorSpinSign[i] ?? 1;
    out[base + 11] = scratch.anchorTiltFrac[i] ?? 0.14;
    visible++;
  }

  return visible;
}
