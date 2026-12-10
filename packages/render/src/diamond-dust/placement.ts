// Deterministic wrap-safe near-camera alpine frigid-air volume & zero-allocation crystal
// packing for Sunlit Frigid-Air Alpine Diamond-Dust Ice Crystal Sparkle (`?flags=diamond-dust`,
// order 358). Works across any pluggable world generator via injectable `DiamondDustHeightSampler`,
// strictly excludes warm lowlands, oceans, high altitudes (> 180 m AGL), and O'Neill Option B
// glass window strips (`bands >= 2`), and fast-skips airless, wrecked, or night frames with 0 GPU work.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { DIAMOND_DUST_WASM_CRYSTAL_STRIDE, getDiamondDustWasmRuntime } from './wasm/runtime.ts';

export const DIAMOND_DUST_FLAG = 'diamond-dust';
export const DIAMOND_DUST_PASS_ORDER = PASS_ORDER.clouds + 48; // 358: strictly after fog-bow (357), before post

export const DIAMOND_DUST_CELL_M = 16;
export const DIAMOND_DUST_GRID_RADIUS = 3; // 7x7 cells => +-48 m near-camera alpine volume
export const DIAMOND_DUST_MAX_RANGE_M = DIAMOND_DUST_CELL_M * DIAMOND_DUST_GRID_RADIUS; // 48 m
export const DIAMOND_DUST_MAX_AGL_M = 180;
export const DIAMOND_DUST_MIN_AIR_DENSITY = 0.02;
export const DIAMOND_DUST_MIN_SUN_VIS = 0.12;
export const DIAMOND_DUST_MIN_SUN_ELEV_RAD = 0.02;
export const DIAMOND_DUST_MAX_HDR_CAP = 0.38;
export const DIAMOND_DUST_CRYSTALS_PER_CELL = 4;
export const DIAMOND_DUST_MAX_CRYSTALS = 192;

export const DIAMOND_DUST_UNIFORM_FLOATS = 16; // 64 bytes (4 x vec4f)
export const DIAMOND_DUST_UNIFORM_BYTES = DIAMOND_DUST_UNIFORM_FLOATS * 4;
export const DIAMOND_DUST_INSTANCE_FLOATS = 8; // 32 bytes (2 x vec4f)
export const DIAMOND_DUST_INSTANCE_BYTES = DIAMOND_DUST_INSTANCE_FLOATS * 4;
export const DIAMOND_DUST_STORAGE_FLOATS = DIAMOND_DUST_MAX_CRYSTALS * DIAMOND_DUST_INSTANCE_FLOATS;
export const DIAMOND_DUST_STORAGE_BYTES = DIAMOND_DUST_STORAGE_FLOATS * 4;

export type DiamondDustHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type DiamondDustSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'night'
  | 'high-altitude'
  | 'warm-air';

export interface DiamondDustViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface DiamondDustDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly strength?: number;
}

interface CachedCrystal {
  worldS: number;
  worldU: number;
  worldH: number;
  sizeM: number;
  phase: number;
  twinkleHz: number;
  hueBias: number;
  coldGain: number;
}

export interface DiamondDustScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly crystals: CachedCrystal[];
  readonly crystalF64?: Float64Array;
  crystalCount: number;
  cachedGroundH: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedSampler: DiamondDustHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

export interface DiamondDustPackResult {
  skip: boolean;
  reason: DiamondDustSkipReason;
  crystalCount: number;
  strength: number;
  snowlineM: number;
  cacheHit: boolean;
  probes: number;
}

export function createDiamondDustScratch(): DiamondDustScratch {
  const crystals: CachedCrystal[] = [];
  for (let i = 0; i < DIAMOND_DUST_MAX_CRYSTALS; i++) {
    crystals.push({
      worldS: 0,
      worldU: 0,
      worldH: 0,
      sizeM: 0.28,
      phase: 0,
      twinkleHz: 2.0,
      hueBias: 0,
      coldGain: 1,
    });
  }
  return {
    uniforms: new Float32Array(DIAMOND_DUST_UNIFORM_FLOATS),
    instances: new Float32Array(DIAMOND_DUST_STORAGE_FLOATS),
    light: createLightSample(),
    crystals,
    crystalF64: new Float64Array(DIAMOND_DUST_MAX_CRYSTALS * DIAMOND_DUST_WASM_CRYSTAL_STRIDE),
    crystalCount: 0,
    cachedGroundH: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingBands: 0,
    cachedSampler: null,
    cachedCellS: Number.NaN,
    cachedCellU: Number.NaN,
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

function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  let d = toS - fromS;
  if (circM > 0) {
    d = floorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d;
}

function cellHash(ix: number, iz: number, salt: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(salt, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Climate-adapted alpine snowline (m): cooler stars drop snowline (~175 m), yellow G-type suns
 * sit around ~260 m, hotter stars push higher (~380 m); scaled smoothly on closed O'Neill cylinders.
 */
export function computeDiamondDustSnowlineM(ring: Readonly<RingSpec>): number {
  const lum = Number.isFinite(ring.star?.luminositySun) ? ring.star.luminositySun : 1.0;
  const t = smoothstep(0.45, 1.85, lum);
  let snowline = 175 + 205 * t;
  if (isCappedCylinder(ring)) {
    const r = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3260;
    snowline = Math.min(snowline, Math.max(85, r * 0.055));
  }
  return snowline;
}

/**
 * Returns `true` when world position `worldS` falls inside an O'Neill Option B transparent glass
 * window strip (`ends === 'caps'` & `bands >= 2`, with `1.5%` strip margin).
 */
export function isDiamondDustInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  radiusM = 12,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const sNorm = floorMod(worldS / circ, 1);
  const marginNorm = radiusM / circ + 0.015 / (2 * pairs);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, sNorm - marginNorm) ||
    isOneillWindowStrip(ring, sNorm + marginNorm)
  );
}

function sampleTerrainH(
  sampler: DiamondDustHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circ = ring.circumferenceM;
  const wrappedS = circ > 0 ? floorMod(worldS, circ) : worldS;
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOffset = wrappedS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, sOffset, worldU);
}

function rebuildAlpineVolumeCache(
  scratch: DiamondDustScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  cellS: number,
  cellU: number,
  snowlineM: number,
  sampler: DiamondDustHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const maxU = Math.max(0, halfW - 12);
  const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n));
  const totalCellsS = circ > 0 ? Math.max(1, Math.round(circ / DIAMOND_DUST_CELL_M)) : 0;

  let probes = 0;
  const groundH = sampleTerrainH(sampler, ring, camS, clamp(camU, -maxU, maxU));
  probes++;
  scratch.cachedGroundH = Number.isFinite(groundH) ? groundH : 0;

  let count = 0;
  const crystals = scratch.crystals;

  // Skip populating volume if camera cell itself sits inside an O'Neill Option B window strip.
  if (!isDiamondDustInOneillWindow(ring, camS, 12)) {
    for (let du = -DIAMOND_DUST_GRID_RADIUS; du <= DIAMOND_DUST_GRID_RADIUS; du++) {
      const cu = cellU + du;
      const cellCenterU = (cu + 0.5) * DIAMOND_DUST_CELL_M;
      if (Math.abs(cellCenterU) > maxU) continue;

      for (let ds = -DIAMOND_DUST_GRID_RADIUS; ds <= DIAMOND_DUST_GRID_RADIUS; ds++) {
        const rawCs = cellS + ds;
        const cs = totalCellsS > 0 ? floorMod(rawCs, totalCellsS) : rawCs;
        const cellCenterS =
          circ > 0
            ? floorMod((cs + 0.5) * DIAMOND_DUST_CELL_M, circ)
            : (cs + 0.5) * DIAMOND_DUST_CELL_M;

        if (isDiamondDustInOneillWindow(ring, cellCenterS, 12)) continue;

        const cellH = sampleTerrainH(sampler, ring, cellCenterS, cellCenterU);
        probes++;
        if (!Number.isFinite(cellH) || cellH < snowlineM) continue;

        const coldGain = 0.55 + 0.45 * smoothstep(snowlineM, snowlineM + 140, cellH);

        for (let k = 0; k < DIAMOND_DUST_CRYSTALS_PER_CELL; k++) {
          if (count >= DIAMOND_DUST_MAX_CRYSTALS) break;
          const salt = seedLo ^ Math.imul(k + 1, 0x9e3779b1);
          const rS = cellHash(cs, cu, salt ^ 0x11111111) - 0.5;
          const rU = cellHash(cs, cu, salt ^ 0x22222222) - 0.5;
          const rH = cellHash(cs, cu, salt ^ 0x33333333);
          const rP = cellHash(cs, cu, salt ^ 0x44444444);
          const rF = cellHash(cs, cu, salt ^ 0x55555555);

          const worldS =
            circ > 0
              ? floorMod(cellCenterS + rS * DIAMOND_DUST_CELL_M, circ)
              : cellCenterS + rS * DIAMOND_DUST_CELL_M;
          const worldU = clamp(cellCenterU + rU * DIAMOND_DUST_CELL_M, -maxU, maxU);
          // Float crisply from 0.8 m to 28 m above snowpack.
          const worldH = cellH + 0.8 + rH * 27.2;

          const slot = crystals[count];
          if (slot) {
            slot.worldS = worldS;
            slot.worldU = worldU;
            slot.worldH = worldH;
            slot.sizeM = 0.22 + 0.22 * rF;
            slot.phase = rP * 6.2831853;
            slot.twinkleHz = 1.4 + 2.2 * rF;
            slot.hueBias = rP * 2 - 1;
            slot.coldGain = coldGain;
          }
          count++;
        }
      }
    }
  }

  if (scratch.crystalF64) {
    for (let i = 0; i < count; i++) {
      const c = crystals[i];
      if (!c) continue;
      const base = i * DIAMOND_DUST_WASM_CRYSTAL_STRIDE;
      scratch.crystalF64[base] = c.worldS;
      scratch.crystalF64[base + 1] = c.worldU;
      scratch.crystalF64[base + 2] = c.worldH;
      scratch.crystalF64[base + 3] = c.sizeM;
      scratch.crystalF64[base + 4] = c.phase;
      scratch.crystalF64[base + 5] = c.twinkleHz;
      scratch.crystalF64[base + 6] = c.hueBias;
      scratch.crystalF64[base + 7] = c.coldGain;
    }
  }

  scratch.crystalCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = windowBandPairCount(ring);
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.hasCache = true;
  return probes;
}

function rebuildAlpineVolumeCacheWasm(
  scratch: DiamondDustScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  cellS: number,
  cellU: number,
  snowlineM: number,
  bands: number,
  sampler: DiamondDustHeightSampler,
  rt: NonNullable<ReturnType<typeof getDiamondDustWasmRuntime>>,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const maxU = Math.max(0, halfW - 12);
  const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n));
  const totalCellsS = circ > 0 ? Math.max(1, Math.round(circ / DIAMOND_DUST_CELL_M)) : 0;

  const pf = rt.paramsF64;
  pf[0] = camS;
  pf[1] = camU;
  pf[2] = circ;
  pf[3] = maxU;
  pf[4] = halfW;
  pf[5] = Math.min(ring.rimWallHeightM * 0.5, 2200);
  pf[6] = snowlineM;

  const pi = rt.paramsI32;
  pi[0] = cellS;
  pi[1] = cellU;
  pi[2] = totalCellsS;
  pi[3] = bands;
  pi[4] = seedLo | 0;

  const count = rt.exports.scanSyntheticVolume();
  const probes = pi[5] ?? 0;
  scratch.cachedGroundH = pf[7] ?? 0;
  if (count > 0) {
    if (scratch.crystalF64) {
      scratch.crystalF64.set(rt.crystalsF64.subarray(0, count * DIAMOND_DUST_WASM_CRYSTAL_STRIDE));
    }
    const cF64 = rt.crystalsF64;
    const crystals = scratch.crystals;
    for (let i = 0; i < count; i++) {
      const slot = crystals[i];
      if (!slot) continue;
      const base = i * DIAMOND_DUST_WASM_CRYSTAL_STRIDE;
      slot.worldS = cF64[base] ?? 0;
      slot.worldU = cF64[base + 1] ?? 0;
      slot.worldH = cF64[base + 2] ?? 0;
      slot.sizeM = cF64[base + 3] ?? 0.28;
      slot.phase = cF64[base + 4] ?? 0;
      slot.twinkleHz = cF64[base + 5] ?? 2.0;
      slot.hueBias = cF64[base + 6] ?? 0;
      slot.coldGain = cF64[base + 7] ?? 1;
    }
  }
  rt.ownerScratch = scratch;

  scratch.crystalCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = bands;
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.hasCache = true;
  return probes;
}

/**
 * Evaluates fast-skips (`vacuum`, `wrecked`, `night`, `warm-air`, `high-altitude`), updates the
 * warm-frame alpine volume cache (`0` probes on hit), and packs `DiamondDustUniforms` (`64 B`)
 * + floating ice crystal descriptors (`32 B` each) into `scratch` with zero per-frame allocations.
 */
export function packDiamondDustInto(
  scratch: DiamondDustScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<DiamondDustViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: DiamondDustHeightSampler | undefined,
  override: DiamondDustDebugOverride | null,
  resultOut: DiamondDustPackResult,
): DiamondDustPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.crystalCount = 0;
  resultOut.strength = 0;
  resultOut.snowlineM = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  if (!ring || !view) return resultOut;

  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (density <= DIAMOND_DUST_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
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
      sx = 0.7;
      syDir = 0;
      sz = 0.7;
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
  if (sunVis <= DIAMOND_DUST_MIN_SUN_VIS || sunElevRad <= DIAMOND_DUST_MIN_SUN_ELEV_RAD) {
    resultOut.reason = 'night';
    return resultOut;
  }

  const snowlineM = computeDiamondDustSnowlineM(ring);
  resultOut.snowlineM = snowlineM;

  const circ = ring.circumferenceM;
  const wrappedCamS = circ > 0 ? floorMod(camS, circ) : camS;
  const cellS = Math.floor(wrappedCamS / DIAMOND_DUST_CELL_M);
  const cellU = Math.floor(camU / DIAMOND_DUST_CELL_M);
  const bands = windowBandPairCount(ring);
  const activeSampler = sampler ?? syntheticHeightAt;

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === (ring.seed ?? 0n) &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingBands === bands &&
    scratch.cachedSampler === activeSampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU;

  const rt = getDiamondDustWasmRuntime();
  let probes = 0;
  if (!cacheHit) {
    if (rt !== null && activeSampler === syntheticHeightAt) {
      probes = rebuildAlpineVolumeCacheWasm(
        scratch,
        ring as RingSpec,
        wrappedCamS,
        camU,
        cellS,
        cellU,
        snowlineM,
        bands,
        activeSampler,
        rt,
      );
    } else {
      probes = rebuildAlpineVolumeCache(
        scratch,
        ring as RingSpec,
        wrappedCamS,
        camU,
        cellS,
        cellU,
        snowlineM,
        activeSampler,
      );
      if (rt !== null) {
        rt.ownerScratch = null;
      }
    }
  }

  resultOut.cacheHit = cacheHit;
  resultOut.probes = probes;

  const camH = Number.isFinite(view.h) ? view.h : 0;
  const agl = camH - scratch.cachedGroundH;
  if (agl > DIAMOND_DUST_MAX_AGL_M) {
    resultOut.reason = 'high-altitude';
    return resultOut;
  }

  const crystalCount = scratch.crystalCount;
  if (crystalCount <= 0) {
    resultOut.reason = 'warm-air';
    return resultOut;
  }

  const sunVisGain = smoothstep(DIAMOND_DUST_MIN_SUN_VIS, 0.4, sunVis);
  const elevGain = smoothstep(DIAMOND_DUST_MIN_SUN_ELEV_RAD, 0.14, sunElevRad);
  const aglFade = 1 - smoothstep(105, DIAMOND_DUST_MAX_AGL_M, Math.max(0, agl));
  const densityGain = smoothstep(DIAMOND_DUST_MIN_AIR_DENSITY, 0.4, density);
  const strength =
    override?.strength !== undefined
      ? clamp(override.strength, 0, 1)
      : clamp(sunVisGain * elevGain * aglFade * densityGain, 0, 1);

  if (strength <= 0.004) {
    resultOut.reason = agl > 140 ? 'high-altitude' : 'night';
    return resultOut;
  }

  // Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts`.
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = Number.isFinite(view.pitch) ? view.pitch : 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const inst = scratch.instances;
  const crystals = scratch.crystals;
  let visible = 0;
  if (rt !== null && scratch.crystalF64) {
    if (rt.ownerScratch !== scratch) {
      rt.crystalsF64.set(
        scratch.crystalF64.subarray(0, crystalCount * DIAMOND_DUST_WASM_CRYSTAL_STRIDE),
      );
      rt.ownerScratch = scratch;
    }
    const pf = rt.paramsF64;
    pf[0] = wrappedCamS;
    pf[1] = camU;
    pf[2] = circ;
    visible = rt.exports.packInstances(crystalCount);
    if (visible > 0) {
      inst.set(rt.outInstancesF32.subarray(0, visible * DIAMOND_DUST_INSTANCE_FLOATS));
    }
  } else {
    for (let i = 0; i < crystalCount; i++) {
      const c = crystals[i];
      if (!c) continue;
      const ds = wrapDeltaS(wrappedCamS, c.worldS, circ);
      const du = c.worldU - camU;
      const dist = Math.hypot(ds, du);
      if (dist > DIAMOND_DUST_MAX_RANGE_M) continue;
      const distFade =
        smoothstep(1.2, 4.5, dist) *
        (1 - smoothstep(DIAMOND_DUST_MAX_RANGE_M * 0.65, DIAMOND_DUST_MAX_RANGE_M, dist));
      if (distFade <= 0.01) continue;

      const base = visible * DIAMOND_DUST_INSTANCE_FLOATS;
      // vec4[0]: cam-rel ds, du, worldH, sizeM
      inst[base + 0] = ds;
      inst[base + 1] = du;
      inst[base + 2] = c.worldH;
      inst[base + 3] = c.sizeM;
      // vec4[1]: phase, twinkleHz, hueBias (-1..+1), weight
      inst[base + 4] = c.phase;
      inst[base + 5] = c.twinkleHz;
      inst[base + 6] = c.hueBias;
      inst[base + 7] = c.coldGain * distFade;
      visible++;
    }
  }

  if (visible <= 0) {
    resultOut.reason = 'warm-air';
    return resultOut;
  }

  const sunR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.25, 1.5);
  const sunG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.98, 0.25, 1.5);
  const sunB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.96, 0.25, 1.5);

  const u = scratch.uniforms;
  // vec4[0]: animTimeS (strictly 0 under reducedMotion), strength, maxHdrCap (0.38), motionScale
  u[0] = reducedMotion ? 0 : safeTime % 3600;
  u[1] = strength;
  u[2] = DIAMOND_DUST_MAX_HDR_CAP;
  u[3] = reducedMotion ? 0 : 1;

  // vec4[1]: camRight.xyz, sunElevRad
  u[4] = rx;
  u[5] = ry;
  u[6] = rz;
  u[7] = sunElevRad;

  // vec4[2]: camUp.xyz, reserved
  u[8] = ux;
  u[9] = uy;
  u[10] = uz;
  u[11] = 0;

  // vec4[3]: sunTintRGB.xyz, reserved
  u[12] = sunR;
  u[13] = sunG;
  u[14] = sunB;
  u[15] = 0;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.crystalCount = visible;
  resultOut.strength = strength;
  return resultOut;
}
