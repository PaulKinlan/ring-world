// Deterministic wrap-safe solar-azimuth ocean-glitter grid & zero-allocation instance packing
// for High-Altitude Ocean Sun-Glitter Sparkle Road (`?flags=sun-glitter`, order 289).
// Works across any pluggable world generator via injectable signed bathymetry
// `SunGlitterHeightSampler` (`bedH <= -0.5 m`), strictly excludes dry land, beaches, and
// O'Neill Option B glass window strips (`bands >= 2`), and fast-skips night, airless, wrecked,
// dry-world, away-from-sun, or no-ocean frames with 0 GPU work.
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
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  getSunGlitterWasmKernel,
  SUN_GLITTER_WASM_CAND_F64_STRIDE,
  SUN_GLITTER_WASM_SLOT_F64_STRIDE,
  type SunGlitterWasmKernel,
} from './wasm/index.ts';

export const SUN_GLITTER_FLAG = 'sun-glitter';
export const SUN_GLITTER_PASS_ORDER = PASS_ORDER.water + 9; // 289: cleanly after ocean-spouts (288), before shore-glow (290)

export const SUN_GLITTER_MAX_BED_M = -0.5;
export const SUN_GLITTER_MIN_AIR_DENSITY = 0.02;
export const SUN_GLITTER_MIN_OCEAN_FRAC = 0.01;
export const SUN_GLITTER_MIN_SUN_VIS = 0.12;
export const SUN_GLITTER_MIN_SUN_ELEV_RAD = 0.01;
export const SUN_GLITTER_MAX_HDR_CAP = 0.45;
export const SUN_GLITTER_CACHE_CELL_M = 160;
export const SUN_GLITTER_RING_STEPS = 16;
export const SUN_GLITTER_CROSS_LANES = 7;
export const SUN_GLITTER_MAX_PATCHES = SUN_GLITTER_RING_STEPS * SUN_GLITTER_CROSS_LANES; // 112

export const SUN_GLITTER_UNIFORM_FLOATS = 16; // 64 bytes (4 x vec4f)
export const SUN_GLITTER_UNIFORM_BYTES = SUN_GLITTER_UNIFORM_FLOATS * 4;
export const SUN_GLITTER_INSTANCE_FLOATS = 8; // 32 bytes (2 x vec4f)
export const SUN_GLITTER_INSTANCE_BYTES = SUN_GLITTER_INSTANCE_FLOATS * 4;
export const SUN_GLITTER_STORAGE_FLOATS = SUN_GLITTER_MAX_PATCHES * SUN_GLITTER_INSTANCE_FLOATS;
export const SUN_GLITTER_STORAGE_BYTES = SUN_GLITTER_STORAGE_FLOATS * 4;

/** Signed bathymetry height sampler (negative = underwater depth in m, >= 0 = dry land). */
export type SunGlitterHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type SunGlitterSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'dry-world'
  | 'night'
  | 'away-from-sun'
  | 'no-ocean';

export interface SunGlitterViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SunGlitterDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly strength?: number;
}

interface CachedGlitterTile {
  worldS: number;
  worldU: number;
  halfLenM: number;
  halfWidM: number;
  phaseS: number;
  phaseU: number;
  weight: number;
}

export interface SunGlitterScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly tiles: CachedGlitterTile[];
  tileCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedSampler: SunGlitterHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  cachedAzBucket: number;
  hasCache: boolean;
}

export interface SunGlitterPackResult {
  skip: boolean;
  reason: SunGlitterSkipReason;
  patchCount: number;
  strength: number;
  sunElevRad: number;
  cacheHit: boolean;
  probes: number;
}

export function createSunGlitterScratch(): SunGlitterScratch {
  const tiles: CachedGlitterTile[] = [];
  for (let i = 0; i < SUN_GLITTER_MAX_PATCHES; i++) {
    tiles.push({
      worldS: 0,
      worldU: 0,
      halfLenM: 60,
      halfWidM: 60,
      phaseS: 0,
      phaseU: 0,
      weight: 1,
    });
  }
  return {
    uniforms: new Float32Array(SUN_GLITTER_UNIFORM_FLOATS),
    instances: new Float32Array(SUN_GLITTER_STORAGE_FLOATS),
    light: createLightSample(),
    tiles,
    tileCount: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingBands: 0,
    cachedSampler: null,
    cachedCellS: Number.NaN,
    cachedCellU: Number.NaN,
    cachedAzBucket: Number.NaN,
    hasCache: false,
  };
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

function detIsOneillWindowStrip(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = detFloorMod(sNorm, 1);
  const p = detFloorMod(f * pairs, 1);
  return p >= 0.5;
}

function detIsSunGlitterInWindow(
  pairs: number,
  circ: number,
  worldS: number,
  halfExtentM: number,
): boolean {
  if (pairs <= 0 || !Number.isFinite(circ) || circ <= 0) return false;
  const sNorm = detFloorMod(worldS / circ, 1);
  const marginNorm = halfExtentM / circ + 0.015 / (2 * pairs);
  return (
    detIsOneillWindowStrip(pairs, sNorm) ||
    detIsOneillWindowStrip(pairs, sNorm - marginNorm) ||
    detIsOneillWindowStrip(pairs, sNorm + marginNorm)
  );
}

function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  let d = toS - fromS;
  if (circM > 0) {
    d = detFloorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d;
}

/**
 * Returns `true` when an ocean glitter tile overlaps an O'Neill Option B transparent glass
 * window strip (`ends === 'caps'` & `bands >= 2`, with `1.5%` strip margin).
 */
export function isSunGlitterInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  halfExtentM = 80,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const sNorm = floorMod(worldS / circ, 1);
  const marginNorm = halfExtentM / circ + 0.015 / (2 * pairs);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, sNorm - marginNorm) ||
    isOneillWindowStrip(ring, sNorm + marginNorm)
  );
}

function sampleSignedHeight(
  sampler: SunGlitterHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circ = ring.circumferenceM;
  const wrappedS = circ > 0 ? detFloorMod(worldS, circ) : worldS;
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOffset = wrappedS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, sOffset, worldU);
}

/**
 * Computes physical ocean sun-glitter strength from atmospheric density, ocean fraction,
 * solar visibility, and solar elevation (> 0.01 rad).
 */
export function computeSunGlitterStrength(
  ring: Readonly<RingSpec>,
  sunVisible: number,
  sunElevRad: number,
): number {
  if (ring.condition === 'wrecked') return 0;
  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  const ocean = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (
    density <= SUN_GLITTER_MIN_AIR_DENSITY ||
    ocean <= SUN_GLITTER_MIN_OCEAN_FRAC ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= SUN_GLITTER_MIN_SUN_VIS ||
    !Number.isFinite(sunElevRad) ||
    sunElevRad <= SUN_GLITTER_MIN_SUN_ELEV_RAD
  ) {
    return 0;
  }
  const sunVisGain = smoothstep(SUN_GLITTER_MIN_SUN_VIS, 0.4, sunVisible);
  const elevGain = smoothstep(SUN_GLITTER_MIN_SUN_ELEV_RAD, 0.08, sunElevRad);
  return clamp(sunVisGain * elevGain, 0, 1);
}

const scratchWasmRev = new WeakMap<SunGlitterScratch, number>();
let activeWasmScratch: SunGlitterScratch | null = null;
let activeWasmRev = 0;

function syncScratchFromWasm(
  kernel: SunGlitterWasmKernel,
  scratch: SunGlitterScratch,
  tileCount: number,
): void {
  const { slotF64 } = kernel;
  const { tiles } = scratch;
  for (let i = 0; i < tileCount; i++) {
    const slot = tiles[i];
    if (!slot) break;
    const b = i * SUN_GLITTER_WASM_SLOT_F64_STRIDE;
    slot.worldS = slotF64[b] ?? 0;
    slot.worldU = slotF64[b + 1] ?? 0;
    slot.halfLenM = slotF64[b + 2] ?? 0;
    slot.halfWidM = slotF64[b + 3] ?? 0;
    slot.phaseS = slotF64[b + 4] ?? 0;
    slot.phaseU = slotF64[b + 5] ?? 0;
    slot.weight = slotF64[b + 6] ?? 0;
  }
}

function uploadScratchToWasm(kernel: SunGlitterWasmKernel, scratch: SunGlitterScratch): void {
  const { slotF64 } = kernel;
  const { tiles } = scratch;
  const count = Math.min(scratch.tileCount, tiles.length);
  for (let i = 0; i < count; i++) {
    const slot = tiles[i];
    if (!slot) break;
    const b = i * SUN_GLITTER_WASM_SLOT_F64_STRIDE;
    slotF64[b] = slot.worldS;
    slotF64[b + 1] = slot.worldU;
    slotF64[b + 2] = slot.halfLenM;
    slotF64[b + 3] = slot.halfWidM;
    slotF64[b + 4] = slot.phaseS;
    slotF64[b + 5] = slot.phaseU;
    slotF64[b + 6] = slot.weight;
  }
}

function rebuildGlitterRoadCacheWasm(
  kernel: SunGlitterWasmKernel,
  scratch: SunGlitterScratch,
  ring: RingSpec,
  cellS: number,
  cellU: number,
  azBucket: number,
  dirS: number,
  dirU: number,
  sampler: SunGlitterHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const bandPairs = windowBandPairCount(ring);
  const candCount = kernel.collectGlitterCandidates(
    circ,
    halfW,
    cellS,
    cellU,
    dirS,
    dirU,
    TILE_BASE_M,
    bandPairs,
  );
  const { candF64, bedHF64 } = kernel;
  for (let i = 0; i < candCount; i++) {
    const b = i * SUN_GLITTER_WASM_CAND_F64_STRIDE;
    const worldU = candF64[b + 1] ?? 0;
    const ts0 = candF64[b + 2] ?? 0;
    const sOffset = candF64[b + 3] ?? 0;
    const bedH = sampler(ring, ts0, sOffset, worldU);
    bedHF64[i] = Number.isFinite(bedH) ? bedH : Number.NaN;
  }
  const tileCount = kernel.buildGlitterCache(
    candCount,
    SUN_GLITTER_MAX_PATCHES,
    SUN_GLITTER_MAX_BED_M,
  );
  syncScratchFromWasm(kernel, scratch, tileCount);
  scratch.tileCount = tileCount;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = bandPairs;
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.cachedAzBucket = azBucket;
  scratch.hasCache = true;
  const rev = kernel.nextRevision();
  scratchWasmRev.set(scratch, rev);
  activeWasmScratch = scratch;
  activeWasmRev = rev;
  return candCount;
}

function rebuildGlitterRoadCacheTs(
  scratch: SunGlitterScratch,
  ring: RingSpec,
  cellS: number,
  cellU: number,
  azBucket: number,
  dirS: number,
  dirU: number,
  sampler: SunGlitterHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const anchorS = (cellS + 0.5) * SUN_GLITTER_CACHE_CELL_M;
  const anchorU = (cellU + 0.5) * SUN_GLITTER_CACHE_CELL_M;

  // Cross-axis perpendicular to the solar azimuth road in tangent (s, u) space.
  const perpS = -dirU;
  const perpU = dirS;

  let count = 0;
  let probes = 0;
  const tiles = scratch.tiles;
  const halfLane = Math.floor(SUN_GLITTER_CROSS_LANES / 2); // 3 -> lanes -3..+3
  const bands = windowBandPairCount(ring);

  // Logarithmic distance progression from ~75 m out to ~9,600 m along the solar road.
  let prevDist = 40;
  for (let step = 0; step < SUN_GLITTER_RING_STEPS; step++) {
    const t = step / (SUN_GLITTER_RING_STEPS - 1);
    const nextDist = 40 + 9600 * (t * t * 0.82 + t * 0.18 + 0.015);
    const centerDist = 0.5 * (prevDist + nextDist);
    const segLen = Math.max(45, nextDist - prevDist);
    // Glitter road widens cleanly with distance (~18 deg half-cone).
    const roadHalfWidth = Math.max(90, centerDist * 0.34);
    const laneSpacing = roadHalfWidth / Math.max(1, halfLane);
    const halfLenM = segLen * 0.72;
    const halfWidM = Math.max(55, laneSpacing * 0.72);
    const distFade = 1 - smoothstep(6800, 9800, centerDist);

    for (let lane = -halfLane; lane <= halfLane && count < SUN_GLITTER_MAX_PATCHES; lane++) {
      const crossOff = lane * laneSpacing;
      const rawS = anchorS + dirS * centerDist + perpS * crossOff;
      const rawU = anchorU + dirU * centerDist + perpU * crossOff;
      if (Math.abs(rawU) > halfW - halfWidM) continue;

      const worldS = circ > 0 ? detFloorMod(rawS, circ) : rawS;
      const footprintM = Math.max(halfLenM, halfWidM);
      if (detIsSunGlitterInWindow(bands, circ, worldS, footprintM)) continue;

      const bedH = sampleSignedHeight(sampler, ring, worldS, rawU);
      probes++;
      if (!Number.isFinite(bedH) || bedH > SUN_GLITTER_MAX_BED_M) continue;

      const laneNorm = Math.abs(lane) / Math.max(1, halfLane);
      const laneFade = 1 - 0.55 * laneNorm * laneNorm;
      const depthGain = smoothstep(0.5, 4.0, -bedH);

      const slot = tiles[count];
      if (slot) {
        slot.worldS = worldS;
        slot.worldU = rawU;
        slot.halfLenM = halfLenM;
        slot.halfWidM = halfWidM;
        slot.phaseS = detFloorMod(worldS, 512);
        slot.phaseU = detFloorMod(rawU, 512);
        slot.weight = clamp(distFade * laneFade * (0.65 + 0.35 * depthGain), 0, 1);
      }
      count++;
    }
    prevDist = nextDist;
  }

  scratch.tileCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = bands;
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.cachedAzBucket = azBucket;
  scratch.hasCache = true;
  scratchWasmRev.delete(scratch);
  if (activeWasmScratch === scratch) {
    activeWasmScratch = null;
  }
  return probes;
}

function packSunGlitterImpl(
  scratch: SunGlitterScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<SunGlitterViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  sampler: SunGlitterHeightSampler | undefined,
  override: SunGlitterDebugOverride | null,
  resultOut: SunGlitterPackResult,
  useWasm: boolean,
): SunGlitterPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.patchCount = 0;
  resultOut.strength = 0;
  resultOut.sunElevRad = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  if (!ring || !view) return resultOut;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }
  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (density <= SUN_GLITTER_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const oceanFrac = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (oceanFrac <= SUN_GLITTER_MIN_OCEAN_FRAC) {
    resultOut.reason = 'dry-world';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = absS(view);
  const camU = Number.isFinite(view.u) ? view.u : 0;

  let sx: number;
  let syDir: number;
  let sz: number;
  let sunVis: number;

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
      sx = 0.9;
      syDir = 0;
      sz = 0.43;
    }
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
  } else {
    lightAtInto(ring, camS, camU, safeTime, scratch.light);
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
  }

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  resultOut.sunElevRad = sunElevRad;

  if (sunVis <= SUN_GLITTER_MIN_SUN_VIS || sunElevRad <= SUN_GLITTER_MIN_SUN_ELEV_RAD) {
    resultOut.reason = 'night';
    return resultOut;
  }

  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const fovRad = clamp(Number.isFinite(view.fovRad) ? view.fovRad : 1.0472, 0.25, 2.4);
  const aspect = width / height;
  const halfFovX = Math.atan(Math.tan(fovRad * 0.5) * aspect);

  // Horizontal solar azimuth direction (falls back to camera yaw when sun is near zenith).
  const horizLen = Math.hypot(sx, syDir);
  const dirS = horizLen > 1e-4 ? sx / horizLen : Math.cos(yaw);
  const dirU = horizLen > 1e-4 ? syDir / horizLen : Math.sin(yaw);

  // Fast-skip when looking away from the solar azimuth hemisphere (except near zenith > 68 deg).
  if (sunElevRad < 1.18) {
    const camFwdS = Math.cos(yaw);
    const camFwdU = Math.sin(yaw);
    const dotAz = camFwdS * dirS + camFwdU * dirU;
    const maxVisibleAz = Math.min(Math.PI, 0.48 + halfFovX);
    if (dotAz < Math.cos(maxVisibleAz)) {
      resultOut.reason = 'away-from-sun';
      return resultOut;
    }
  }

  const strength =
    override?.strength !== undefined
      ? clamp(override.strength, 0, 1)
      : computeSunGlitterStrength(ring, sunVis, sunElevRad);
  if (strength <= 0.004) {
    resultOut.reason = 'night';
    return resultOut;
  }

  const circ = ring.circumferenceM;
  const wrappedCamS = circ > 0 ? detFloorMod(camS, circ) : camS;
  const cellS = Math.floor(wrappedCamS / SUN_GLITTER_CACHE_CELL_M);
  const cellU = Math.floor(camU / SUN_GLITTER_CACHE_CELL_M);
  // Quantize solar azimuth into 5-degree buckets (72 buckets) so cache stays warm for minutes.
  const azRad = Math.atan2(dirU, dirS);
  const azBucket = Math.round(detFloorMod(azRad, Math.PI * 2) / ((5 * Math.PI) / 180));
  const bands = windowBandPairCount(ring);
  const activeSampler = sampler ?? syntheticHeightRaw;

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === (ring.seed ?? 0n) &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingBands === bands &&
    scratch.cachedSampler === activeSampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU &&
    scratch.cachedAzBucket === azBucket;

  const kernel = useWasm ? getSunGlitterWasmKernel() : null;
  let probes = 0;
  let visible = 0;

  if (kernel) {
    if (!cacheHit) {
      probes = rebuildGlitterRoadCacheWasm(
        kernel,
        scratch,
        ring as RingSpec,
        cellS,
        cellU,
        azBucket,
        dirS,
        dirU,
        activeSampler,
      );
    } else if (activeWasmScratch !== scratch || scratchWasmRev.get(scratch) !== activeWasmRev) {
      uploadScratchToWasm(kernel, scratch);
      const rev = kernel.nextRevision();
      scratchWasmRev.set(scratch, rev);
      activeWasmScratch = scratch;
      activeWasmRev = rev;
    }

    resultOut.cacheHit = cacheHit;
    resultOut.probes = probes;

    const tileCount = scratch.tileCount;
    if (tileCount <= 0) {
      resultOut.reason = 'no-ocean';
      return resultOut;
    }

    visible = kernel.packGlitterFrame(tileCount, wrappedCamS, camU, circ);
    const inst = scratch.instances;
    const { outF32 } = kernel;
    const nFloats = visible * SUN_GLITTER_INSTANCE_FLOATS;
    for (let i = 0; i < nFloats; i++) {
      inst[i] = outF32[i] ?? 0;
    }
  } else {
    if (!cacheHit) {
      probes = rebuildGlitterRoadCacheTs(
        scratch,
        ring as RingSpec,
        cellS,
        cellU,
        azBucket,
        dirS,
        dirU,
        activeSampler,
      );
    }

    resultOut.cacheHit = cacheHit;
    resultOut.probes = probes;

    const tileCount = scratch.tileCount;
    if (tileCount <= 0) {
      resultOut.reason = 'no-ocean';
      return resultOut;
    }

    const inst = scratch.instances;
    const tiles = scratch.tiles;
    for (let i = 0; i < tileCount; i++) {
      const t = tiles[i];
      if (!t || t.weight <= 0.01) continue;
      const ds = wrapDeltaS(wrappedCamS, t.worldS, circ);
      const du = t.worldU - camU;

      const base = visible * SUN_GLITTER_INSTANCE_FLOATS;
      // vec4[0]: cam-rel ds, du, halfLenM, halfWidM
      inst[base + 0] = ds;
      inst[base + 1] = du;
      inst[base + 2] = t.halfLenM;
      inst[base + 3] = t.halfWidM;
      // vec4[1]: wrapped world phaseS, phaseU, weight, reserved
      inst[base + 4] = t.phaseS;
      inst[base + 5] = t.phaseU;
      inst[base + 6] = t.weight;
      inst[base + 7] = 0;
      visible++;
    }
  }

  if (visible <= 0) {
    resultOut.reason = 'no-ocean';
    return resultOut;
  }

  // Golden-hour warming near sunrise/sunset vs diamond silver-gold at high sun.
  const goldMix = 1 - smoothstep(0.05, 0.36, sunElevRad);
  const rawR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.25, 1.5);
  const rawG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.98, 0.25, 1.5);
  const rawB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.94, 0.25, 1.5);
  const tintR = rawR * (1 + 0.22 * goldMix);
  const tintG = rawG * (1 - 0.1 * goldMix);
  const tintB = rawB * (1 - 0.44 * goldMix);

  const u = scratch.uniforms;
  // vec4[0]: animTimeS (0 when reducedMotion), strength, maxHdrCap (0.45), motionScale
  u[0] = reducedMotion ? 0 : safeTime % 3600;
  u[1] = strength;
  u[2] = SUN_GLITTER_MAX_HDR_CAP;
  u[3] = reducedMotion ? 0 : 1;

  // vec4[1]: unit sunDirLocal.xyz, sunElevRad
  u[4] = sx;
  u[5] = syDir;
  u[6] = sz;
  u[7] = sunElevRad;

  // vec4[2]: roadAxis (dirS, dirU), perpAxis (-dirU, dirS)
  u[8] = dirS;
  u[9] = dirU;
  u[10] = -dirU;
  u[11] = dirS;

  // vec4[3]: sunTintRGB.xyz, goldMix
  u[12] = tintR;
  u[13] = tintG;
  u[14] = tintB;
  u[15] = goldMix;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.patchCount = visible;
  resultOut.strength = strength;
  return resultOut;
}

/**
 * Pure TypeScript reference and fallback implementation of `packSunGlitterInto` used when
 * WebAssembly is unavailable and for direct 0-ULP parity testing against the WAT kernel.
 */
export function packSunGlitterIntoTs(
  scratch: SunGlitterScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<SunGlitterViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  sampler: SunGlitterHeightSampler | undefined,
  override: SunGlitterDebugOverride | null,
  resultOut: SunGlitterPackResult,
): SunGlitterPackResult {
  return packSunGlitterImpl(
    scratch,
    ring,
    view,
    width,
    height,
    timeS,
    reducedMotion,
    sampler,
    override,
    resultOut,
    false,
  );
}

/**
 * Evaluates fast-skips (`vacuum`, `wrecked`, `dry-world`, `night`, `away-from-sun`, `no-ocean`),
 * updates the warm-frame solar-azimuth ocean grid cache (`0` probes on hit), and packs
 * `SunGlitterUniforms` (`64 B`) + instanced ocean glitter tiles (`32 B` each) into `scratch`
 * with zero per-frame heap allocations. Uses the zero-import static-memory WASM kernel when
 * available and falls back to the exact TS reference implementation otherwise.
 */
export function packSunGlitterInto(
  scratch: SunGlitterScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<SunGlitterViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  sampler: SunGlitterHeightSampler | undefined,
  override: SunGlitterDebugOverride | null,
  resultOut: SunGlitterPackResult,
): SunGlitterPackResult {
  return packSunGlitterImpl(
    scratch,
    ring,
    view,
    width,
    height,
    timeS,
    reducedMotion,
    sampler,
    override,
    resultOut,
    true,
  );
}
