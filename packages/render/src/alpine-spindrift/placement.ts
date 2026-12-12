// Deterministic wrap-safe alpine ridge-crest & summit snow-spindrift probe grid and zero-alloc
// instance packing (`?flags=alpine-spindrift`, order 307). Works across any pluggable world
// generator via injectable `AlpineHeightSampler`, strictly excludes O'Neill Option B window
// strips (`bands >= 2`), and fast-skips airless, wrecked, warm lowlands/oceans, or inactive states.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

export const ALPINE_SPINDRIFT_FLAG = 'alpine-spindrift';
export const ALPINE_SPINDRIFT_PASS_ORDER = PASS_ORDER.atmosphere + 7; // 307: after waterfalls (305), before clouds (310)

export const ALPINE_SPINDRIFT_CELL_M = 160;
export const ALPINE_SPINDRIFT_GRID_RADIUS = 12; // 25x25 cells => +-1,920 m range
export const ALPINE_SPINDRIFT_MAX_RANGE_M = ALPINE_SPINDRIFT_CELL_M * ALPINE_SPINDRIFT_GRID_RADIUS; // 1,920 m
export const ALPINE_SPINDRIFT_MIN_AIR_DENSITY = 0.02;
export const ALPINE_SPINDRIFT_MAX_BANNERS = 48;

const ALPINE_SPINDRIFT_NON_ALPINE_GENERATORS = new Set([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'badlands-hoodoos-v1',
  'coral-atoll-v1',
  'volcanic-caldera-v1',
]);

export function isAlpineSpindriftExcludedGenerator(
  ring: Readonly<RingSpec> | null | undefined,
): boolean {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen.length > 0 && ALPINE_SPINDRIFT_NON_ALPINE_GENERATORS.has(gen);
}
export const ALPINE_SPINDRIFT_VERTS_PER_BANNER = 10; // 4 curved leeward segments (triangle-strip)
export const ALPINE_SPINDRIFT_UNIFORM_FLOATS = 16; // 64 bytes (4 x vec4f)
export const ALPINE_SPINDRIFT_UNIFORM_BYTES = ALPINE_SPINDRIFT_UNIFORM_FLOATS * 4;
export const ALPINE_SPINDRIFT_INSTANCE_FLOATS = 12; // 48 bytes (3 x vec4f)
export const ALPINE_SPINDRIFT_INSTANCE_BYTES = ALPINE_SPINDRIFT_INSTANCE_FLOATS * 4;
export const ALPINE_SPINDRIFT_STORAGE_FLOATS =
  ALPINE_SPINDRIFT_MAX_BANNERS * ALPINE_SPINDRIFT_INSTANCE_FLOATS;
export const ALPINE_SPINDRIFT_STORAGE_BYTES = ALPINE_SPINDRIFT_STORAGE_FLOATS * 4;

export type AlpineHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type AlpineSpindriftSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'no-peaks';

export interface AlpineSpindriftViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface AlpineSpindriftDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly skyLight?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly snowlineM?: number;
}

interface CachedPeakBanner {
  worldS: number;
  worldU: number;
  worldH: number;
  windS: number;
  windU: number;
  lengthM: number;
  thicknessM: number;
  curlDropM: number;
  intensity: number;
  phaseSeed: number;
  prominence01: number;
}

export interface AlpineSpindriftScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly peaks: CachedPeakBanner[];
  readonly peakDist2: Float64Array;
  readonly cellCache: BoundedCellCache<CachedPeakBanner>;
  peakCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedSnowlineM: number;
  cachedSampler: AlpineHeightSampler | null;
  cachedCenterCellS: number;
  cachedCenterCellU: number;
  cacheValid: boolean;
}

export interface AlpineSpindriftPackResult {
  readonly skip: boolean;
  readonly reason: AlpineSpindriftSkipReason;
  readonly bannerCount: number;
  readonly cacheHit: boolean;
  readonly snowlineM: number;
}

export function createAlpineSpindriftScratch(): AlpineSpindriftScratch {
  const peaks: CachedPeakBanner[] = [];
  for (let i = 0; i < ALPINE_SPINDRIFT_MAX_BANNERS; i++) {
    peaks.push({
      worldS: 0,
      worldU: 0,
      worldH: 300,
      windS: 1,
      windU: 0,
      lengthM: 110,
      thicknessM: 22,
      curlDropM: -14,
      intensity: 0.8,
      phaseSeed: 0,
      prominence01: 0.5,
    });
  }
  return {
    uniforms: new Float32Array(ALPINE_SPINDRIFT_UNIFORM_FLOATS),
    instances: new Float32Array(ALPINE_SPINDRIFT_STORAGE_FLOATS),
    light: createLightSample(),
    peaks,
    peakDist2: new Float64Array(ALPINE_SPINDRIFT_MAX_BANNERS),
    cellCache: new BoundedCellCache<CachedPeakBanner>(),
    peakCount: 0,
    cachedRing: null,
    cachedRingSeed: -1n,
    cachedRingCirc: 0,
    cachedRingBands: -1,
    cachedSnowlineM: Number.NaN,
    cachedSampler: null,
    cachedCenterCellS: Number.NaN,
    cachedCenterCellU: Number.NaN,
    cacheValid: false,
  };
}

function mulModFinite(a: number, b: number, mod: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(mod) || mod <= 0) return 0;
  const aMod = floorMod(a, mod);
  const bMod = floorMod(b, mod);
  const direct = aMod * bMod;
  if (Number.isFinite(direct)) {
    const out = floorMod(direct, mod);
    return out === 0 ? 0 : out;
  }
  const hi = Math.floor(aMod / 65536);
  const lo = aMod - hi * 65536;
  const partHi = floorMod(floorMod(hi * bMod, mod) * 65536, mod);
  const partLo = floorMod(lo * bMod, mod);
  const out = floorMod(partHi + partLo, mod);
  return out === 0 ? 0 : out;
}

/** Overflow-safe circumferential coordinate in `[0, circumferenceM)` even at `ts0 = 1e305`. */
export function wrapAlpineSpindriftAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const tileS = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const wrapped = floorMod(tileS + floorMod(s, circumferenceM), circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Overflow-safe shortest signed delta `(to - from)` around `circumferenceM`. */
export function safeAlpineSpindriftDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const fromS = wrapAlpineSpindriftAbsS(from, circumferenceM);
  const toS = wrapAlpineSpindriftAbsS(to, circumferenceM);
  return wrapDeltaS(fromS, toS, circumferenceM);
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let d = toS - fromS;
  const half = circumferenceM * 0.5;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return d === 0 ? 0 : d;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mixSeed32(seed: bigint | undefined): number {
  const s = typeof seed === 'bigint' ? seed : 0n;
  const mask = 0xffffffffn;
  const lo = Number(s & mask) | 0;
  const hi = Number((s >> 32n) & mask) | 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) | 0;
  return (h ^ (h >>> 13)) >>> 0;
}

function hashCell01(seed32: number, cs: number, cu: number, salt: number): number {
  let h =
    (seed32 ^
      Math.imul(cs | 0, 0x27d4eb2d) ^
      Math.imul(cu | 0, 0x165667b1) ^
      Math.imul(salt | 0, 0x9e3779b9)) |
    0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) | 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function sampleWorldHeight(
  sampler: AlpineHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const C = ring.circumferenceM;
  const wrapped = floorMod(worldS, C);
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const localS = wrapped - ts0 * TILE_BASE_M;
  const h = sampler(ring, ts0, localS, worldU);
  return Number.isFinite(h) ? h : -100;
}

/** Computes climate-adapted alpine snowline elevation (m) for a ring or O'Neill cylinder. */
export function computeAlpineSnowlineM(ring: Readonly<RingSpec>): number {
  const lum = clamp(ring.star?.luminositySun ?? 1.0, 0.2, 3.0);
  // Cooler stars lower the snowline (~175 m); yellow sun (~260 m); hotter stars raise it (~380 m).
  const baseSnowline = 175 + 205 * smoothstep(0.45, 1.85, lum);
  if (ring.ends === 'caps' && Number.isFinite(ring.radiusM) && ring.radiusM > 0) {
    return Math.min(baseSnowline, Math.max(95, ring.radiusM * 0.08));
  }
  return baseSnowline;
}

/** Returns Option B window/land band-pair count (capped `<= 12`, defaulting `'oneill-banded-v1'` to `3`). */
export function alpineSpindriftOneillBandPairCount(ring: Readonly<RingSpec>): number {
  if (!isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (bands === undefined && gen === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/** True when `worldS` lies inside (or on the glazing margin of) an O'Neill Option B window strip. */
export function isSpindriftInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  circumferenceM: number,
): boolean {
  const pairs = alpineSpindriftOneillBandPairCount(ring);
  if (pairs <= 0 || !(circumferenceM > 0)) return false;
  const sNorm = floorMod(worldS, circumferenceM) / circumferenceM;
  if (windowBandPairCount(ring) > 0 && isOneillWindowStrip(ring, sNorm)) return true;
  const phase = floorMod(sNorm * pairs, 1);
  return phase >= 0.485 || phase <= 0.015;
}

function rebuildPeakCache(
  ring: RingSpec,
  camS: number,
  camU: number,
  centerCellS: number,
  centerCellU: number,
  snowlineM: number,
  sampler: AlpineHeightSampler,
  scratch: AlpineSpindriftScratch,
): void {
  const C = ring.circumferenceM;
  const cellCountS = Math.max(1, Math.round(C / ALPINE_SPINDRIFT_CELL_M));
  const cellSizeS = C / cellCountS;
  const cellSizeU = ALPINE_SPINDRIFT_CELL_M;
  const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 80) : 25_000;
  const maxRange2 = ALPINE_SPINDRIFT_MAX_RANGE_M * ALPINE_SPINDRIFT_MAX_RANGE_M;
  const seed32 = mixSeed32(ring.seed);
  const bands = alpineSpindriftOneillBandPairCount(ring);
  const hasOneillWindows = bands > 0;
  const probeStep = 64;
  const cellCache = scratch.cellCache;
  const wrappedCenterS = floorMod(centerCellS, cellCountS);
  cellCache.ensureScope(
    ring,
    ring.seed,
    C,
    ring.widthM,
    ring.ends ?? '',
    bands,
    ring.generator ?? '',
    sampler,
    ALPINE_SPINDRIFT_CELL_M,
    snowlineM,
    halfWidth,
    wrappedCenterS,
    centerCellU,
    cellCountS,
  );

  // Prevailing Coriolis spinward mountain wind (+s) with gentle ring-seeded cross-ridge angle.
  const baseWindAngle = (hashCell01(seed32, 7, 13, 1) - 0.5) * 0.7;
  const globalWindS = Math.cos(baseWindAngle);
  const globalWindU = Math.sin(baseWindAngle);

  let count = 0;

  for (let dcs = -ALPINE_SPINDRIFT_GRID_RADIUS; dcs <= ALPINE_SPINDRIFT_GRID_RADIUS; dcs++) {
    const wrappedCs = floorMod(centerCellS + dcs, cellCountS);
    for (let dcu = -ALPINE_SPINDRIFT_GRID_RADIUS; dcu <= ALPINE_SPINDRIFT_GRID_RADIUS; dcu++) {
      const cu = centerCellU + dcu;
      const cacheKey = cellCache.keyFor(wrappedCs, cu, cellCountS);
      let cellEntry = cacheKey !== null ? cellCache.get(cacheKey) : undefined;
      let dist2 = 0;

      if (cellEntry === undefined) {
        const jS = 0.25 + 0.5 * hashCell01(seed32, wrappedCs, cu, 2);
        const jU = 0.25 + 0.5 * hashCell01(seed32, wrappedCs, cu, 3);
        const peakS = floorMod((wrappedCs + jS) * cellSizeS, C);
        const peakU = (cu + jU) * cellSizeU;
        if (
          (halfWidth > 0 && Math.abs(peakU) > halfWidth) ||
          (hasOneillWindows && isSpindriftInOneillWindow(ring, peakS, C))
        ) {
          if (cacheKey !== null) cellCache.set(cacheKey, null);
          continue;
        }

        const ds = wrapDeltaS(camS, peakS, C);
        const du = peakU - camU;
        dist2 = ds * ds + du * du;
        if (!Number.isFinite(dist2) || dist2 > maxRange2) continue;

        cellEntry = null;
        const hC = sampleWorldHeight(sampler, ring, peakS, peakU);
        // Fast-reject lowlands, valleys, and oceans in a single sample.
        if (hC >= snowlineM) {
          const hPs = sampleWorldHeight(sampler, ring, peakS + probeStep, peakU);
          const hMs = sampleWorldHeight(sampler, ring, peakS - probeStep, peakU);
          const hPu = sampleWorldHeight(sampler, ring, peakS, peakU + probeStep);
          const hMu = sampleWorldHeight(sampler, ring, peakS, peakU - probeStep);

          const meanNbr = 0.25 * (hPs + hMs + hPu + hMu);
          const laplacian = hC - meanNbr;
          const maxDrop = hC - Math.min(hPs, hMs, hPu, hMu);
          // Require true exposed summit convexity or sharp ridge lip slope break.
          if (laplacian > 1.8 || maxDrop > 14.0) {
            const aboveSnow = hC - snowlineM;
            const prominence01 = clamp(
              smoothstep(0, 260, aboveSnow) * 0.6 + smoothstep(2, 28, laplacian) * 0.4,
              0.2,
              1,
            );

            // Gently deflect prevailing mountain wind toward the steeper leeward drop.
            const leeS = hMs - hPs;
            const leeU = hMu - hPu;
            const leeLen = Math.hypot(leeS, leeU);
            let wS = globalWindS;
            let wU = globalWindU;
            if (leeLen > 4) {
              wS = globalWindS * 0.72 + (leeS / leeLen) * 0.28;
              wU = globalWindU * 0.72 + (leeU / leeLen) * 0.28;
              const wLen = Math.hypot(wS, wU);
              if (wLen > 1e-4) {
                wS /= wLen;
                wU /= wLen;
              }
            }

            const lengthM = 68 + prominence01 * 102;
            // Ensure banner downwind tail doesn't overhang an Option B window strip either.
            if (!hasOneillWindows || !isSpindriftInOneillWindow(ring, peakS + wS * lengthM, C)) {
              const phaseSeed = hashCell01(seed32, wrappedCs, cu, 4);
              cellEntry = {
                worldS: peakS,
                worldU: peakU,
                worldH: hC + 1.5,
                windS: wS,
                windU: wU,
                lengthM,
                thicknessM: 13 + prominence01 * 21,
                curlDropM: -(8 + prominence01 * 18),
                intensity: 0.55 + prominence01 * 0.55,
                phaseSeed,
                prominence01,
              };
            }
          }
        }
        if (cacheKey !== null) {
          cellCache.set(cacheKey, cellEntry);
        }
      } else {
        if (cellEntry === null) continue;
        const ds = wrapDeltaS(camS, cellEntry.worldS, C);
        const du = cellEntry.worldU - camU;
        dist2 = ds * ds + du * du;
        if (!Number.isFinite(dist2) || dist2 > maxRange2) continue;
      }

      if (cellEntry === null) continue;

      // Insertion-sort nearest ALPINE_SPINDRIFT_MAX_BANNERS without heap allocation.
      let insertAt = count;
      if (count < ALPINE_SPINDRIFT_MAX_BANNERS) {
        count++;
      } else if (dist2 >= (scratch.peakDist2[ALPINE_SPINDRIFT_MAX_BANNERS - 1] ?? Infinity)) {
        continue;
      } else {
        insertAt = ALPINE_SPINDRIFT_MAX_BANNERS - 1;
      }

      while (insertAt > 0 && dist2 < (scratch.peakDist2[insertAt - 1] ?? 0)) {
        scratch.peakDist2[insertAt] = scratch.peakDist2[insertAt - 1] ?? 0;
        const dst = scratch.peaks[insertAt];
        const src = scratch.peaks[insertAt - 1];
        if (dst && src) {
          dst.worldS = src.worldS;
          dst.worldU = src.worldU;
          dst.worldH = src.worldH;
          dst.windS = src.windS;
          dst.windU = src.windU;
          dst.lengthM = src.lengthM;
          dst.thicknessM = src.thicknessM;
          dst.curlDropM = src.curlDropM;
          dst.intensity = src.intensity;
          dst.phaseSeed = src.phaseSeed;
          dst.prominence01 = src.prominence01;
        }
        insertAt--;
      }

      const slot = scratch.peaks[insertAt];
      if (!slot) continue;

      scratch.peakDist2[insertAt] = dist2;
      slot.worldS = cellEntry.worldS;
      slot.worldU = cellEntry.worldU;
      slot.worldH = cellEntry.worldH;
      slot.windS = cellEntry.windS;
      slot.windU = cellEntry.windU;
      slot.lengthM = cellEntry.lengthM;
      slot.thicknessM = cellEntry.thicknessM;
      slot.curlDropM = cellEntry.curlDropM;
      slot.intensity = cellEntry.intensity;
      slot.phaseSeed = cellEntry.phaseSeed;
      slot.prominence01 = cellEntry.prominence01;
    }
  }

  scratch.peakCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = typeof ring.seed === 'bigint' ? ring.seed : 0n;
  scratch.cachedRingCirc = C;
  scratch.cachedRingBands = alpineSpindriftOneillBandPairCount(ring);
  scratch.cachedSnowlineM = snowlineM;
  scratch.cachedSampler = sampler;
  scratch.cachedCenterCellS = centerCellS;
  scratch.cachedCenterCellU = centerCellU;
  scratch.cacheValid = true;
}

/**
 * Evaluates fast-skip conditions, updates the cached wrap-safe ridge-crest probe grid on cell
 * transitions, and packs backlit snow-spindrift banner instances into `scratch` with zero
 * per-frame heap allocations.
 */
export function packAlpineSpindriftInto(
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<AlpineSpindriftViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: AlpineHeightSampler,
  override: AlpineSpindriftDebugOverride | null,
  scratch: AlpineSpindriftScratch,
  resultOut: {
    skip: boolean;
    reason: AlpineSpindriftSkipReason;
    bannerCount: number;
    cacheHit: boolean;
    snowlineM: number;
  },
  cylinderSources: boolean,
): AlpineSpindriftPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.bannerCount = 0;
  resultOut.cacheHit = false;
  resultOut.snowlineM = 260;

  if (!ring || !view || !scratch) return resultOut;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= ALPINE_SPINDRIFT_CELL_M * 2) return resultOut;

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= ALPINE_SPINDRIFT_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const cond = typeof ring.condition === 'string' ? ring.condition.trim().toLowerCase() : '';
  if (cond === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  if (isAlpineSpindriftExcludedGenerator(ring)) {
    resultOut.reason = 'no-peaks';
    return resultOut;
  }

  const camS = wrapAlpineSpindriftAbsS(view, C);
  const camU = view.u;
  if (!Number.isFinite(camS) || !Number.isFinite(camU)) return resultOut;

  const snowlineM =
    override?.snowlineM !== undefined && Number.isFinite(override.snowlineM)
      ? override.snowlineM
      : computeAlpineSnowlineM(ring);
  resultOut.snowlineM = snowlineM;

  const cellCountS = Math.max(1, Math.round(C / ALPINE_SPINDRIFT_CELL_M));
  const cellSizeS = C / cellCountS;
  const centerCellS = floorMod(Math.floor(camS / cellSizeS), cellCountS);
  const centerCellU = Math.floor(camU / ALPINE_SPINDRIFT_CELL_M);
  const safeSampler = sampler ?? syntheticHeightAt;
  const bandPairs = alpineSpindriftOneillBandPairCount(ring);
  const ringSeed = typeof ring.seed === 'bigint' ? ring.seed : 0n;

  const isHit =
    scratch.cacheValid &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === C &&
    scratch.cachedRingBands === bandPairs &&
    scratch.cachedSnowlineM === snowlineM &&
    scratch.cachedSampler === safeSampler &&
    scratch.cachedCenterCellS === centerCellS &&
    scratch.cachedCenterCellU === centerCellU;

  if (!isHit) {
    rebuildPeakCache(
      ring as RingSpec,
      camS,
      camU,
      centerCellS,
      centerCellU,
      snowlineM,
      safeSampler,
      scratch,
    );
  }
  resultOut.cacheHit = isHit;

  if (scratch.peakCount <= 0) {
    resultOut.reason = 'no-peaks';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  let sx: number;
  let syDir: number;
  let sz: number;
  let sunVis: number;
  let skyLight: number;

  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz);
    if (Number.isFinite(len) && len > 1e-6) {
      sx = ox / len;
      syDir = oy / len;
      sz = oz / len;
    } else {
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
    skyLight = clamp(override.skyLight ?? 0.85, 0.08, 1);
  } else {
    frameLightAtInto(ring as RingSpec, camS, camU, safeTime, scratch.light, cylinderSources);
    sx = scratch.light.sunDirLocal[0];
    syDir = scratch.light.sunDirLocal[1];
    sz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(sx, syDir, sz);
    if (Number.isFinite(len) && len > 1e-6) {
      sx /= len;
      syDir /= len;
      sz /= len;
    } else {
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override?.sunVisible ?? scratch.light.sunVisible, 0, 1);
    skyLight = clamp(override?.skyLight ?? scratch.light.skyLight, 0.08, 1);
  }

  const sunR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.2, 1.5);
  const sunG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.96, 0.2, 1.5);
  const sunB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.9, 0.2, 1.5);

  const outInst = scratch.instances;
  let bannerCount = 0;

  for (let i = 0; i < scratch.peakCount; i++) {
    const p = scratch.peaks[i];
    if (!p) continue;
    const ds = wrapDeltaS(camS, p.worldS, C);
    const du = p.worldU - camU;
    const dist = Math.hypot(ds, du);
    if (!Number.isFinite(dist) || dist > ALPINE_SPINDRIFT_MAX_RANGE_M) continue;

    const distFade = 1 - smoothstep(1300, ALPINE_SPINDRIFT_MAX_RANGE_M, dist);
    if (distFade <= 0.01) continue;

    const base = bannerCount * ALPINE_SPINDRIFT_INSTANCE_FLOATS;
    outInst[base] = ds;
    outInst[base + 1] = du;
    outInst[base + 2] = p.worldH;
    outInst[base + 3] = p.lengthM;
    outInst[base + 4] = p.windS;
    outInst[base + 5] = p.windU;
    outInst[base + 6] = p.thicknessM;
    outInst[base + 7] = p.phaseSeed;
    outInst[base + 8] = p.curlDropM;
    outInst[base + 9] = p.intensity;
    outInst[base + 10] = distFade;
    outInst[base + 11] = p.prominence01;
    bannerCount++;
  }

  if (bannerCount <= 0) {
    resultOut.reason = 'no-peaks';
    return resultOut;
  }

  const u = scratch.uniforms;
  const wrappedAnimTime = floorMod(safeTime, 3600);
  // vec4[0]: info (bannerCount, frozen timeS under reducedMotion, reducedMotionFlag, airDensity)
  u[0] = bannerCount;
  u[1] = reducedMotion ? 0 : wrappedAnimTime === 0 ? 0 : wrappedAnimTime;
  u[2] = reducedMotion ? 1 : 0;
  u[3] = clamp(airDensity, 0.05, 1.5);

  // vec4[1]: sunDirXYZ + sunVisible
  u[4] = sx;
  u[5] = syDir;
  u[6] = sz;
  u[7] = sunVis;

  // vec4[2]: sunTintRGB + skyLight
  u[8] = sunR;
  u[9] = sunG;
  u[10] = sunB;
  u[11] = skyLight;

  // vec4[3]: alpenglowWarmth, maxHdrCap, spare, spare
  const alpenglow = (1 - smoothstep(0.03, 0.34, sz)) * smoothstep(-0.08, 0.04, sz) * sunVis;
  u[12] = alpenglow;
  u[13] = 1.15;
  u[14] = 0;
  u[15] = 0;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.bannerCount = bannerCount;
  return resultOut;
}
