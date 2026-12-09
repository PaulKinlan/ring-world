// Deterministic wrap-safe alpine ridge-crest & summit snow-spindrift probe grid and zero-alloc
// instance packing (`?flags=alpine-spindrift`, order 307). Works across any pluggable world
// generator via injectable `AlpineHeightSampler`, strictly excludes O'Neill Option B window
// strips (`bands >= 2`), and fast-skips airless, wrecked, warm lowlands/oceans, or inactive states.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  ALPINE_SPINDRIFT_PEAK_F64_STRIDE,
  type AlpineSpindriftWasmRuntime,
  getAlpineSpindriftWasmRuntime,
} from './wasm/index.ts';

export const ALPINE_SPINDRIFT_FLAG = 'alpine-spindrift';
export const ALPINE_SPINDRIFT_PASS_ORDER = PASS_ORDER.atmosphere + 7; // 307: after waterfalls (305), before clouds (310)

export const ALPINE_SPINDRIFT_CELL_M = 160;
export const ALPINE_SPINDRIFT_GRID_RADIUS = 12; // 25x25 cells => +-1,920 m range
export const ALPINE_SPINDRIFT_MAX_RANGE_M = ALPINE_SPINDRIFT_CELL_M * ALPINE_SPINDRIFT_GRID_RADIUS; // 1,920 m
export const ALPINE_SPINDRIFT_MIN_AIR_DENSITY = 0.02;
export const ALPINE_SPINDRIFT_MAX_BANNERS = 48;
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

function roundPos(x: number): number {
  const f = Math.floor(x);
  return x - f >= 0.5 ? f + 1 : f;
}

function detRem(a: number, n: number): number {
  return a - Math.trunc(a / n) * n;
}

function detFloorMod(a: number, n: number): number {
  if (a >= 0 && a < n) return a;
  let r = detRem(a, n);
  if (r === 0) return 0;
  if (r < 0) {
    r += n;
    return r >= n ? 0 : r;
  }
  return r >= n ? 0 : r;
}

function detIsSpindriftWindow(bandPairs: number, worldS: number, circumferenceM: number): boolean {
  if (bandPairs <= 0 || !(circumferenceM > 0)) return false;
  const sNorm = detFloorMod(worldS, circumferenceM) / circumferenceM;
  const f = detFloorMod(sNorm, 1);
  const p = detFloorMod(f * bandPairs, 1);
  if (p >= 0.5) return true;
  return p >= 0.485 || p <= 0.015;
}

const scratchWasmRev = new WeakMap<object, number>();
let nextWasmRev = 0;
let loadedWasmRev = 0;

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

/** True when `worldS` lies inside (or on the glazing margin of) an O'Neill Option B window strip. */
export function isSpindriftInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  circumferenceM: number,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0 || !(circumferenceM > 0)) return false;
  const sNorm = floorMod(worldS, circumferenceM) / circumferenceM;
  if (isOneillWindowStrip(ring, sNorm)) return true;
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
  scratchWasmRev.delete(scratch);
  const C = ring.circumferenceM;
  const cellCountS = Math.max(1, roundPos(C / ALPINE_SPINDRIFT_CELL_M));
  const cellSizeS = C / cellCountS;
  const cellSizeU = ALPINE_SPINDRIFT_CELL_M;
  const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 80) : 25_000;
  const maxRange2 = ALPINE_SPINDRIFT_MAX_RANGE_M * ALPINE_SPINDRIFT_MAX_RANGE_M;
  const seed32 = mixSeed32(ring.seed);
  const bandPairs = windowBandPairCount(ring);
  const hasOneillWindows = bandPairs > 0;
  const probeStep = 64;

  // Prevailing Coriolis spinward mountain wind (+s) with gentle ring-seeded cross-ridge angle.
  const baseWindAngle = (hashCell01(seed32, 7, 13, 1) - 0.5) * 0.7;
  const globalWindS = Math.cos(baseWindAngle);
  const globalWindU = Math.sin(baseWindAngle);

  let count = 0;

  for (let dcs = -ALPINE_SPINDRIFT_GRID_RADIUS; dcs <= ALPINE_SPINDRIFT_GRID_RADIUS; dcs++) {
    const wrappedCs = detFloorMod(centerCellS + dcs, cellCountS) | 0;
    for (let dcu = -ALPINE_SPINDRIFT_GRID_RADIUS; dcu <= ALPINE_SPINDRIFT_GRID_RADIUS; dcu++) {
      const cu = (centerCellU + dcu) | 0;
      const jS = 0.25 + 0.5 * hashCell01(seed32, wrappedCs, cu, 2);
      const jU = 0.25 + 0.5 * hashCell01(seed32, wrappedCs, cu, 3);
      const peakS = detFloorMod((wrappedCs + jS) * cellSizeS, C);
      const peakU = (centerCellU + dcu + jU) * cellSizeU;
      if (halfWidth > 0 && Math.abs(peakU) > halfWidth) continue;
      if (hasOneillWindows && detIsSpindriftWindow(bandPairs, peakS, C)) continue;

      const ds = wrapDeltaS(camS, peakS, C);
      const du = peakU - camU;
      const dist2 = ds * ds + du * du;
      if (!Number.isFinite(dist2) || dist2 > maxRange2) continue;

      const hC = sampleWorldHeight(sampler, ring, peakS, peakU);
      // Fast-reject lowlands, valleys, and oceans in a single sample.
      if (hC < snowlineM) continue;

      const hPs = sampleWorldHeight(sampler, ring, peakS + probeStep, peakU);
      const hMs = sampleWorldHeight(sampler, ring, peakS - probeStep, peakU);
      const hPu = sampleWorldHeight(sampler, ring, peakS, peakU + probeStep);
      const hMu = sampleWorldHeight(sampler, ring, peakS, peakU - probeStep);

      const meanNbr = 0.25 * (hPs + hMs + hPu + hMu);
      const laplacian = hC - meanNbr;
      const maxDrop = hC - Math.min(hPs, hMs, hPu, hMu);
      // Require true exposed summit convexity or sharp ridge lip slope break.
      if (laplacian <= 1.8 && maxDrop <= 14.0) continue;

      const aboveSnow = hC - snowlineM;
      const prominence01 = clamp(
        smoothstep(0, 260, aboveSnow) * 0.6 + smoothstep(2, 28, laplacian) * 0.4,
        0.2,
        1,
      );

      // Gently deflect prevailing mountain wind toward the steeper leeward drop.
      const leeS = hMs - hPs;
      const leeU = hMu - hPu;
      const leeLen = Math.sqrt(leeS * leeS + leeU * leeU);
      let wS = globalWindS;
      let wU = globalWindU;
      if (leeLen > 4) {
        wS = globalWindS * 0.72 + (leeS / leeLen) * 0.28;
        wU = globalWindU * 0.72 + (leeU / leeLen) * 0.28;
        const wLen = Math.sqrt(wS * wS + wU * wU);
        if (wLen > 1e-4) {
          wS /= wLen;
          wU /= wLen;
        }
      }

      const lengthM = 68 + prominence01 * 102;
      // Ensure banner downwind tail doesn't overhang an Option B window strip either.
      if (hasOneillWindows && detIsSpindriftWindow(bandPairs, peakS + wS * lengthM, C)) {
        continue;
      }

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
      const phaseSeed = hashCell01(seed32, wrappedCs, cu, 4);

      scratch.peakDist2[insertAt] = dist2;
      slot.worldS = peakS;
      slot.worldU = peakU;
      slot.worldH = hC + 1.5;
      slot.windS = wS;
      slot.windU = wU;
      slot.lengthM = lengthM;
      slot.thicknessM = 13 + prominence01 * 21;
      slot.curlDropM = -(8 + prominence01 * 18);
      slot.intensity = 0.55 + prominence01 * 0.55;
      slot.phaseSeed = phaseSeed;
      slot.prominence01 = prominence01;
    }
  }

  scratch.peakCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = typeof ring.seed === 'bigint' ? ring.seed : 0n;
  scratch.cachedRingCirc = C;
  scratch.cachedRingBands = bandPairs;
  scratch.cachedSnowlineM = snowlineM;
  scratch.cachedSampler = sampler;
  scratch.cachedCenterCellS = centerCellS;
  scratch.cachedCenterCellU = centerCellU;
  scratch.cacheValid = true;
}

function rebuildPeakCacheWasm(
  rt: AlpineSpindriftWasmRuntime,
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
  const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 80) : 25_000;
  const seed32 = mixSeed32(ring.seed);
  const bandPairs = windowBandPairCount(ring);
  const baseWindAngle = (hashCell01(seed32, 7, 13, 1) - 0.5) * 0.7;
  const globalWindS = Math.cos(baseWindAngle);
  const globalWindU = Math.sin(baseWindAngle);

  const cellCount = rt.exports.collectSpindriftCells(
    C,
    halfWidth,
    camS,
    camU,
    centerCellS,
    centerCellU,
    seed32,
    bandPairs,
  );

  const cellF64 = rt.cellF64;
  const heightsF64 = rt.heightsF64;
  const probeStep = 64;

  for (let i = 0; i < cellCount; i++) {
    const cOff = i * 6;
    const hOff = i * 5;
    const peakS = cellF64[cOff] ?? 0;
    const peakU = cellF64[cOff + 1] ?? 0;
    const ts0 = cellF64[cOff + 3] ?? 0;
    const localS = cellF64[cOff + 4] ?? 0;

    const rawHC = sampler(ring, ts0, localS, peakU);
    const hC = Number.isFinite(rawHC) ? rawHC : -100;
    if (hC < snowlineM) {
      heightsF64[hOff] = Number.NaN;
      continue;
    }

    heightsF64[hOff] = hC;
    heightsF64[hOff + 1] = sampleWorldHeight(sampler, ring, peakS + probeStep, peakU);
    heightsF64[hOff + 2] = sampleWorldHeight(sampler, ring, peakS - probeStep, peakU);
    heightsF64[hOff + 3] = sampleWorldHeight(sampler, ring, peakS, peakU + probeStep);
    heightsF64[hOff + 4] = sampleWorldHeight(sampler, ring, peakS, peakU - probeStep);
  }

  const peakCount = rt.exports.buildSpindriftPeakCache(
    cellCount,
    C,
    snowlineM,
    seed32,
    bandPairs,
    globalWindS,
    globalWindU,
  );

  const peaksF64 = rt.peaksF64;
  const peakDist2F64 = rt.peakDist2F64;
  for (let i = 0; i < peakCount; i++) {
    const pOff = i * ALPINE_SPINDRIFT_PEAK_F64_STRIDE;
    scratch.peakDist2[i] = peakDist2F64[i] ?? 0;
    const slot = scratch.peaks[i];
    if (!slot) continue;
    slot.worldS = peaksF64[pOff] ?? 0;
    slot.worldU = peaksF64[pOff + 1] ?? 0;
    slot.worldH = peaksF64[pOff + 2] ?? 0;
    slot.windS = peaksF64[pOff + 3] ?? 0;
    slot.windU = peaksF64[pOff + 4] ?? 0;
    slot.lengthM = peaksF64[pOff + 5] ?? 0;
    slot.thicknessM = peaksF64[pOff + 6] ?? 0;
    slot.curlDropM = peaksF64[pOff + 7] ?? 0;
    slot.intensity = peaksF64[pOff + 8] ?? 0;
    slot.phaseSeed = peaksF64[pOff + 9] ?? 0;
    slot.prominence01 = peaksF64[pOff + 10] ?? 0;
  }

  scratch.peakCount = peakCount;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = typeof ring.seed === 'bigint' ? ring.seed : 0n;
  scratch.cachedRingCirc = C;
  scratch.cachedRingBands = bandPairs;
  scratch.cachedSnowlineM = snowlineM;
  scratch.cachedSampler = sampler;
  scratch.cachedCenterCellS = centerCellS;
  scratch.cachedCenterCellU = centerCellU;
  scratch.cacheValid = true;

  const rev = ++nextWasmRev;
  scratchWasmRev.set(scratch, rev);
  loadedWasmRev = rev;
}

function uploadPeaksToWasm(rt: AlpineSpindriftWasmRuntime, scratch: AlpineSpindriftScratch): void {
  const peaksF64 = rt.peaksF64;
  const peakCount = scratch.peakCount;
  for (let i = 0; i < peakCount; i++) {
    const p = scratch.peaks[i];
    if (!p) continue;
    const pOff = i * ALPINE_SPINDRIFT_PEAK_F64_STRIDE;
    peaksF64[pOff] = p.worldS;
    peaksF64[pOff + 1] = p.worldU;
    peaksF64[pOff + 2] = p.worldH;
    peaksF64[pOff + 3] = p.windS;
    peaksF64[pOff + 4] = p.windU;
    peaksF64[pOff + 5] = p.lengthM;
    peaksF64[pOff + 6] = p.thicknessM;
    peaksF64[pOff + 7] = p.curlDropM;
    peaksF64[pOff + 8] = p.intensity;
    peaksF64[pOff + 9] = p.phaseSeed;
    peaksF64[pOff + 10] = p.prominence01;
  }
  const existing = scratchWasmRev.get(scratch);
  const rev = existing !== undefined ? existing : ++nextWasmRev;
  if (existing === undefined) scratchWasmRev.set(scratch, rev);
  loadedWasmRev = rev;
}

/**
 * Pure TypeScript reference implementation of `packAlpineSpindriftInto`.
 * Uses identical range reduction (`detRem`/`detFloorMod`/`Math.sqrt`) to guarantee 0-ULP
 * `Uint32Array` parity with `alpine-spindrift-kernel.wasm` in fallback environments.
 */
export function packAlpineSpindriftIntoTs(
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

  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const camS = detFloorMod(absS(view), C);
  const camU = view.u;
  if (!Number.isFinite(camS) || !Number.isFinite(camU)) return resultOut;

  const snowlineM =
    override?.snowlineM !== undefined && Number.isFinite(override.snowlineM)
      ? override.snowlineM
      : computeAlpineSnowlineM(ring);
  resultOut.snowlineM = snowlineM;

  const cellCountS = Math.max(1, roundPos(C / ALPINE_SPINDRIFT_CELL_M));
  const cellSizeS = C / cellCountS;
  const centerCellS = detFloorMod(Math.floor(camS / cellSizeS), cellCountS);
  const centerCellU = Math.floor(camU / ALPINE_SPINDRIFT_CELL_M);
  const safeSampler = sampler ?? syntheticHeightAt;
  const bandPairs = windowBandPairCount(ring);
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
    lightAtInto(ring as RingSpec, camS, camU, safeTime, scratch.light);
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
    const dist = Math.sqrt(ds * ds + du * du);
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
  // vec4[0]: info (bannerCount, frozen timeS under reducedMotion, reducedMotionFlag, airDensity)
  u[0] = bannerCount;
  u[1] = reducedMotion ? 0 : detRem(safeTime, 3600);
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

/**
 * Evaluates fast-skip conditions, updates the cached wrap-safe ridge-crest probe grid on cell
 * transitions, and packs backlit snow-spindrift banner instances into `scratch` with zero
 * per-frame heap allocations. Runs `alpine-spindrift-kernel.wasm` when available and falls back
 * transparently to `packAlpineSpindriftIntoTs` otherwise.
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
): AlpineSpindriftPackResult {
  const rt = getAlpineSpindriftWasmRuntime();
  if (
    rt === null ||
    !scratch ||
    scratch.peaks.length < ALPINE_SPINDRIFT_MAX_BANNERS ||
    scratch.instances.length < ALPINE_SPINDRIFT_STORAGE_FLOATS ||
    scratch.uniforms.length < ALPINE_SPINDRIFT_UNIFORM_FLOATS
  ) {
    return packAlpineSpindriftIntoTs(
      ring,
      view,
      timeS,
      reducedMotion,
      sampler,
      override,
      scratch,
      resultOut,
    );
  }

  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.bannerCount = 0;
  resultOut.cacheHit = false;
  resultOut.snowlineM = 260;

  if (!ring || !view) return resultOut;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= ALPINE_SPINDRIFT_CELL_M * 2) return resultOut;

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= ALPINE_SPINDRIFT_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const camS = detFloorMod(absS(view), C);
  const camU = view.u;
  if (!Number.isFinite(camS) || !Number.isFinite(camU)) return resultOut;

  const snowlineM =
    override?.snowlineM !== undefined && Number.isFinite(override.snowlineM)
      ? override.snowlineM
      : computeAlpineSnowlineM(ring);
  resultOut.snowlineM = snowlineM;

  const cellCountS = Math.max(1, roundPos(C / ALPINE_SPINDRIFT_CELL_M));
  const cellSizeS = C / cellCountS;
  const centerCellS = detFloorMod(Math.floor(camS / cellSizeS), cellCountS);
  const centerCellU = Math.floor(camU / ALPINE_SPINDRIFT_CELL_M);
  const safeSampler = sampler ?? syntheticHeightAt;
  const bandPairs = windowBandPairCount(ring);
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
    rebuildPeakCacheWasm(
      rt,
      ring as RingSpec,
      camS,
      camU,
      centerCellS,
      centerCellU,
      snowlineM,
      safeSampler,
      scratch,
    );
  } else if (
    scratch.peakCount > 0 &&
    (loadedWasmRev === 0 || scratchWasmRev.get(scratch) !== loadedWasmRev)
  ) {
    uploadPeaksToWasm(rt, scratch);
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
    lightAtInto(ring as RingSpec, camS, camU, safeTime, scratch.light);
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

  const bannerCount = rt.exports.packSpindriftFrame(
    scratch.peakCount,
    C,
    camS,
    camU,
    safeTime,
    reducedMotion ? 1 : 0,
    airDensity,
    sx,
    syDir,
    sz,
    sunVis,
    sunR,
    sunG,
    sunB,
    skyLight,
  );
  if (bannerCount <= 0) {
    resultOut.reason = 'no-peaks';
    return resultOut;
  }

  const outInst = scratch.instances;
  const srcInst = rt.instF32;
  const instFloatCount = bannerCount * ALPINE_SPINDRIFT_INSTANCE_FLOATS;
  for (let i = 0; i < instFloatCount; i++) {
    outInst[i] = srcInst[i] ?? 0;
  }

  const u = scratch.uniforms;
  const srcU = rt.uniformsF32;
  for (let i = 0; i < ALPINE_SPINDRIFT_UNIFORM_FLOATS; i++) {
    u[i] = srcU[i] ?? 0;
  }

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.bannerCount = bannerCount;
  return resultOut;
}
