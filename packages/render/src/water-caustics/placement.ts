// Deterministic wrap-safe shallow-lagoon probe grid & zero-allocation instance packing for
// Shallow-Lagoon Sunlit Caustic Lattice Shimmer (`?flags=water-caustics`, order 283).
// Works across any pluggable world generator via injectable signed-bathymetry
// `WaterCausticsHeightSampler`, strictly excludes dry land, deep ocean (< -10 m), and
// O'Neill Option B glass window strips (`bands >= 2`), and fast-skips airless, wrecked,
// dry, night (`sunElev <= 0.04 rad`), high-altitude (`> 260 m`), or no-shallows frames
// with 0 GPU work.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

export const WATER_CAUSTICS_FLAG = 'water-caustics';
export const WATER_CAUSTICS_PASS_ORDER = PASS_ORDER.water + 3; // 283: after water (280), before coastal-surf (284) & reef-shoals (285)

export const WATER_CAUSTICS_CELL_M = 24;
export const WATER_CAUSTICS_GRID_RADIUS = 8; // 17x17 cells => +-192 m range
export const WATER_CAUSTICS_MAX_RANGE_M = WATER_CAUSTICS_CELL_M * WATER_CAUSTICS_GRID_RADIUS; // 192 m
export const WATER_CAUSTICS_PATCH_RADIUS_M = 16.5; // Overlaps 24 m cells smoothly for a continuous web
export const WATER_CAUSTICS_MAX_ALT_M = 260;
export const WATER_CAUSTICS_MIN_BED_M = -10.0;
export const WATER_CAUSTICS_MAX_BED_M = -0.3;
export const WATER_CAUSTICS_MIN_AIR_DENSITY = 0.02;
export const WATER_CAUSTICS_MIN_OCEAN_FRAC = 0.01;
export const WATER_CAUSTICS_MIN_SUN_VIS = 0.12;
export const WATER_CAUSTICS_MIN_SUN_ELEV_RAD = 0.04;
export const WATER_CAUSTICS_MAX_HDR_CAP = 0.24;
export const WATER_CAUSTICS_MAX_PATCHES = 128;

export const WATER_CAUSTICS_UNIFORM_FLOATS = 12; // 48 bytes (3 x vec4f)
export const WATER_CAUSTICS_UNIFORM_BYTES = WATER_CAUSTICS_UNIFORM_FLOATS * 4;
export const WATER_CAUSTICS_INSTANCE_FLOATS = 8; // 32 bytes (2 x vec4f)
export const WATER_CAUSTICS_INSTANCE_BYTES = WATER_CAUSTICS_INSTANCE_FLOATS * 4;
export const WATER_CAUSTICS_STORAGE_FLOATS =
  WATER_CAUSTICS_MAX_PATCHES * WATER_CAUSTICS_INSTANCE_FLOATS;
export const WATER_CAUSTICS_STORAGE_BYTES = WATER_CAUSTICS_STORAGE_FLOATS * 4;

/** Signed seabed elevation sampler (negative = underwater depth in metres, >= 0 = dry land). */
export type WaterCausticsHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type WaterCausticsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'dry-world'
  | 'high-altitude'
  | 'night'
  | 'no-shallows';

export interface WaterCausticsViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface WaterCausticsDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly strength?: number;
}

interface CachedLagoonPatch {
  worldS: number;
  worldU: number;
  bedH: number;
  patchH: number;
  radiusM: number;
  phaseS: number;
  phaseU: number;
  clarity: number;
}

export interface WaterCausticsScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly patches: CachedLagoonPatch[];
  readonly patchDist2: Float64Array;
  readonly cellMap: BoundedCellCache<CachedLagoonPatch>;
  patchCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedSampler: WaterCausticsHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

export interface WaterCausticsPackResult {
  skip: boolean;
  reason: WaterCausticsSkipReason;
  patchCount: number;
  strength: number;
  cacheHit: boolean;
  probes: number;
}

export function createWaterCausticsScratch(): WaterCausticsScratch {
  const patches: CachedLagoonPatch[] = [];
  for (let i = 0; i < WATER_CAUSTICS_MAX_PATCHES; i++) {
    patches.push({
      worldS: 0,
      worldU: 0,
      bedH: -2,
      patchH: -1.9,
      radiusM: WATER_CAUSTICS_PATCH_RADIUS_M,
      phaseS: 0,
      phaseU: 0,
      clarity: 1,
    });
  }
  return {
    uniforms: new Float32Array(WATER_CAUSTICS_UNIFORM_FLOATS),
    instances: new Float32Array(WATER_CAUSTICS_STORAGE_FLOATS),
    light: createLightSample(),
    patches,
    patchDist2: new Float64Array(WATER_CAUSTICS_MAX_PATCHES),
    cellMap: new BoundedCellCache<CachedLagoonPatch>(),
    patchCount: 0,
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

function cellHash(ix: number, iz: number, seedLo: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seedLo, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Overflow-safe wrapped along-ring arc coordinate `s in [0, circ)` for extreme `ts0`.
 */
export function wrapWaterCausticsAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return Number.NaN;
  }
  if (!(circ > 0) || !Number.isFinite(circ)) {
    const direct = absS(pos as RingPos);
    return Number.isFinite(direct) ? (direct === 0 ? 0 : direct) : Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
}

/**
 * Normalized O'Neill Option B land+window band-pair count for caustic exclusion.
 * Defaults `generator: 'oneill-banded-v1'` (trimmed, case-insensitive) with omitted `bands` to 3
 * while preserving explicit finite `bands` (including `0`).
 */
export function waterCausticsOneillBandPairCount(
  ring: Readonly<RingSpec> | null | undefined,
): number {
  if (!ring || typeof ring !== 'object' || !isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (base > 0) return base;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1' && ring.bands === undefined) {
    return 3;
  }
  return 0;
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  return typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked';
}

/**
 * Returns `true` when world position `(worldS, worldU)` or its caustic patch footprint falls
 * inside an O'Neill Option B transparent glass window strip (`ends === 'caps'` & `bands >= 2`,
 * or defaulted `generator: 'oneill-banded-v1'` with omitted `bands`).
 */
export function isCausticInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  radiusM = WATER_CAUSTICS_PATCH_RADIUS_M,
): boolean {
  const pairs = waterCausticsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0 || !Number.isFinite(worldS)) return false;
  const sNorm = floorMod(worldS / circ, 1);
  // 1.5% of a strip width + patch radius in normalized circumference coordinates.
  const safeR = Number.isFinite(radiusM) ? Math.max(0, radiusM) : 0;
  const marginNorm = safeR / circ + 0.015 / (2 * pairs);
  return (
    floorMod(sNorm * pairs, 1) >= 0.5 ||
    floorMod(floorMod(sNorm - marginNorm, 1) * pairs, 1) >= 0.5 ||
    floorMod(floorMod(sNorm + marginNorm, 1) * pairs, 1) >= 0.5
  );
}

/**
 * Computes physical sunlit caustic strength from atmospheric density, solar visibility,
 * solar elevation (> 0.04 rad), and altitude AGL (<= 260 m).
 */
export function computeWaterCausticsStrength(
  ring: Readonly<RingSpec>,
  camH: number,
  sunVisible: number,
  sunElevRad: number,
): number {
  if (isWreckedRing(ring)) return 0;
  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  const ocean = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (
    density <= WATER_CAUSTICS_MIN_AIR_DENSITY ||
    ocean <= WATER_CAUSTICS_MIN_OCEAN_FRAC ||
    !Number.isFinite(camH) ||
    camH > WATER_CAUSTICS_MAX_ALT_M ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= WATER_CAUSTICS_MIN_SUN_VIS ||
    !Number.isFinite(sunElevRad) ||
    sunElevRad <= WATER_CAUSTICS_MIN_SUN_ELEV_RAD
  ) {
    return 0;
  }

  const sunVisGain = smoothstep(WATER_CAUSTICS_MIN_SUN_VIS, 0.45, sunVisible);
  const elevGain = smoothstep(WATER_CAUSTICS_MIN_SUN_ELEV_RAD, 0.32, sunElevRad);
  const altFade = 1 - smoothstep(140, WATER_CAUSTICS_MAX_ALT_M, Math.max(0, camH));
  return clamp(sunVisGain * elevGain * altFade, 0, 1);
}

function sampleSignedHeight(
  sampler: WaterCausticsHeightSampler,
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

function rebuildShallowCache(
  scratch: WaterCausticsScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  cellS: number,
  cellU: number,
  sampler: WaterCausticsHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const maxU = Math.max(0, halfW - WATER_CAUSTICS_PATCH_RADIUS_M);
  const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n));
  const totalCellsS = circ > 0 ? Math.max(1, Math.round(circ / WATER_CAUSTICS_CELL_M)) : 0;
  const bands = waterCausticsOneillBandPairCount(ring);
  const maxRange2 = WATER_CAUSTICS_MAX_RANGE_M * WATER_CAUSTICS_MAX_RANGE_M;

  scratch.cellMap.ensureScope(
    ring,
    ring.seed ?? 0n,
    circ,
    ring.widthM,
    ring.ends ?? '',
    bands,
    '',
    sampler,
    WATER_CAUSTICS_CELL_M,
    0,
    0,
    cellS,
    cellU,
    totalCellsS,
  );

  const evaluateCell = (cs: number, cu: number, baseU: number): CachedLagoonPatch | null => {
    // Subtle deterministic jitter within +/-20% of cell size for organic lagoon coverage.
    const jS = (cellHash(cs, cu, seedLo ^ 0x13579bdf) - 0.5) * (WATER_CAUSTICS_CELL_M * 0.4);
    const jU = (cellHash(cs, cu, seedLo ^ 0x2468ace0) - 0.5) * (WATER_CAUSTICS_CELL_M * 0.4);
    const worldS =
      circ > 0
        ? floorMod((cs + 0.5) * WATER_CAUSTICS_CELL_M + jS, circ)
        : (cs + 0.5) * WATER_CAUSTICS_CELL_M + jS;
    const worldU = clamp(baseU + jU, -maxU, maxU);

    if (isCausticInOneillWindow(ring, worldS, WATER_CAUSTICS_PATCH_RADIUS_M)) {
      return null;
    }

    const bedH = sampleSignedHeight(sampler, ring, worldS, worldU);
    probes++;
    if (
      !Number.isFinite(bedH) ||
      bedH > WATER_CAUSTICS_MAX_BED_M ||
      bedH < WATER_CAUSTICS_MIN_BED_M
    ) {
      return null;
    }

    const depthM = -bedH;
    return {
      worldS,
      worldU,
      bedH,
      // Sit 8 cm above seabed (always <= -0.05 m underwater) to pass reversed-Z cleanly.
      patchH: Math.min(-0.05, bedH + 0.08),
      radiusM: WATER_CAUSTICS_PATCH_RADIUS_M,
      // Wrap continuous world-space lattice phase mod 256 m so f32 trig never loses precision.
      phaseS: floorMod(worldS, 256),
      phaseU: floorMod(worldU, 256),
      // Slightly stronger clarity in bright 1.0..4.5 m turquoise shallows.
      clarity: smoothstep(0.25, 1.05, depthM) * (1 - smoothstep(5.5, 10.1, depthM)),
    };
  };

  let count = 0;
  let probes = 0;
  const dist2 = scratch.patchDist2;
  const patches = scratch.patches;

  for (let du = -WATER_CAUSTICS_GRID_RADIUS; du <= WATER_CAUSTICS_GRID_RADIUS; du++) {
    const cu = cellU + du;
    const baseU = (cu + 0.5) * WATER_CAUSTICS_CELL_M;
    if (Math.abs(baseU) > maxU) continue;

    for (let ds = -WATER_CAUSTICS_GRID_RADIUS; ds <= WATER_CAUSTICS_GRID_RADIUS; ds++) {
      const rawCs = cellS + ds;
      const cs = totalCellsS > 0 ? floorMod(rawCs, totalCellsS) : rawCs;
      const key = scratch.cellMap.keyFor(cs, cu, totalCellsS);
      let evaluated = key !== null ? scratch.cellMap.get(key) : undefined;
      if (evaluated === undefined) {
        evaluated = evaluateCell(cs, cu, baseU);
        if (key !== null) scratch.cellMap.set(key, evaluated);
      }
      if (evaluated === null) continue;

      const relS = wrapDeltaS(camS, evaluated.worldS, circ);
      const relU = evaluated.worldU - camU;
      const d2 = relS * relS + relU * relU;
      if (d2 > maxRange2) continue;

      // Keep the nearest WATER_CAUSTICS_MAX_PATCHES cells via zero-alloc insertion sort.
      let insertIdx = count;
      if (count >= WATER_CAUSTICS_MAX_PATCHES) {
        if (d2 >= (dist2[WATER_CAUSTICS_MAX_PATCHES - 1] ?? Number.POSITIVE_INFINITY)) {
          continue;
        }
        insertIdx = WATER_CAUSTICS_MAX_PATCHES - 1;
      } else {
        count++;
      }

      while (insertIdx > 0 && d2 < (dist2[insertIdx - 1] ?? Number.POSITIVE_INFINITY)) {
        dist2[insertIdx] = dist2[insertIdx - 1] ?? 0;
        const dst = patches[insertIdx];
        const src = patches[insertIdx - 1];
        if (dst && src) {
          dst.worldS = src.worldS;
          dst.worldU = src.worldU;
          dst.bedH = src.bedH;
          dst.patchH = src.patchH;
          dst.radiusM = src.radiusM;
          dst.phaseS = src.phaseS;
          dst.phaseU = src.phaseU;
          dst.clarity = src.clarity;
        }
        insertIdx--;
      }

      dist2[insertIdx] = d2;
      const slot = patches[insertIdx];
      if (slot) {
        slot.worldS = evaluated.worldS;
        slot.worldU = evaluated.worldU;
        slot.bedH = evaluated.bedH;
        slot.patchH = evaluated.patchH;
        slot.radiusM = evaluated.radiusM;
        slot.phaseS = evaluated.phaseS;
        slot.phaseU = evaluated.phaseU;
        slot.clarity = evaluated.clarity;
      }
    }
  }

  scratch.patchCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = waterCausticsOneillBandPairCount(ring);
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.hasCache = true;
  return probes;
}

/**
 * Evaluates fast-skips, updates the warm-frame shallow-lagoon cell cache (`0` probes on hit),
 * and packs `WaterCausticsUniforms` (`48 B`) + instanced patch descriptors (`32 B` each) into
 * `scratch` with zero per-frame heap allocations.
 */
export function packWaterCausticsInto(
  scratch: WaterCausticsScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<WaterCausticsViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: WaterCausticsHeightSampler | undefined,
  override: WaterCausticsDebugOverride | null,
  resultOut: WaterCausticsPackResult,
  cylinderSources: boolean,
): WaterCausticsPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.patchCount = 0;
  resultOut.strength = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  if (!ring || !view) return resultOut;

  if (isWreckedRing(ring)) {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (density <= WATER_CAUSTICS_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const oceanFrac = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (oceanFrac <= WATER_CAUSTICS_MIN_OCEAN_FRAC) {
    resultOut.reason = 'dry-world';
    return resultOut;
  }

  if (!Number.isFinite(view.h) || view.h > WATER_CAUSTICS_MAX_ALT_M) {
    resultOut.reason = 'high-altitude';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const circ = ring.circumferenceM;
  const wrappedCamS = wrapWaterCausticsAbsS(view, circ);
  if (!Number.isFinite(wrappedCamS)) {
    resultOut.reason = 'uninitialized';
    return resultOut;
  }
  const camS = wrappedCamS;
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
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
  } else {
    frameLightAtInto(ring, camS, camU, safeTime, scratch.light, cylinderSources);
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
  if (sunVis <= WATER_CAUSTICS_MIN_SUN_VIS || sunElevRad <= WATER_CAUSTICS_MIN_SUN_ELEV_RAD) {
    resultOut.reason = 'night';
    return resultOut;
  }

  const strength =
    override?.strength !== undefined
      ? clamp(override.strength, 0, 1)
      : computeWaterCausticsStrength(ring, view.h, sunVis, sunElevRad);
  if (strength <= 0.004) {
    resultOut.reason = view.h > 200 ? 'high-altitude' : 'night';
    return resultOut;
  }

  const activeSampler = sampler ?? syntheticHeightRaw;
  const cellS = Math.floor(wrappedCamS / WATER_CAUSTICS_CELL_M);
  const cellU = Math.floor(camU / WATER_CAUSTICS_CELL_M);
  const bands = waterCausticsOneillBandPairCount(ring);

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === (ring.seed ?? 0n) &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingBands === bands &&
    scratch.cachedSampler === activeSampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU;

  let probes = 0;
  if (!cacheHit) {
    probes = rebuildShallowCache(
      scratch,
      ring as RingSpec,
      wrappedCamS,
      camU,
      cellS,
      cellU,
      activeSampler,
    );
  }

  resultOut.cacheHit = cacheHit;
  resultOut.probes = probes;

  const patchCount = scratch.patchCount;
  if (patchCount <= 0) {
    resultOut.reason = 'no-shallows';
    return resultOut;
  }

  // Pack camera-relative patch instances into scratch.instances.
  const inst = scratch.instances;
  const patches = scratch.patches;
  let visible = 0;
  for (let i = 0; i < patchCount; i++) {
    const p = patches[i];
    if (!p || p.clarity <= 0.01) continue;
    const ds = wrapDeltaS(wrappedCamS, p.worldS, circ);
    const du = p.worldU - camU;
    const dist = Math.hypot(ds, du);
    const distFade =
      1 - smoothstep(WATER_CAUSTICS_MAX_RANGE_M * 0.68, WATER_CAUSTICS_MAX_RANGE_M, dist);
    if (distFade <= 0.01) continue;

    const base = visible * WATER_CAUSTICS_INSTANCE_FLOATS;
    // vec4[0]: cam-rel ds, du, worldPatchH, patchRadiusM
    inst[base + 0] = ds;
    inst[base + 1] = du;
    inst[base + 2] = p.patchH;
    inst[base + 3] = p.radiusM;
    // vec4[1]: wrapped world phaseS, phaseU, waterDepthM (positive), combined opacityWeight
    inst[base + 4] = p.phaseS;
    inst[base + 5] = p.phaseU;
    inst[base + 6] = Math.max(0.3, -p.bedH);
    inst[base + 7] = p.clarity * distFade;
    visible++;
  }

  if (visible <= 0) {
    resultOut.reason = 'no-shallows';
    return resultOut;
  }

  const sunR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.25, 1.5);
  const sunG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.98, 0.25, 1.5);
  const sunB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.92, 0.25, 1.5);

  const u = scratch.uniforms;
  // vec4[0]: animTimeS (strictly 0 under reducedMotion), strength, maxHdrCap (0.24), motionScale
  const wrappedAnimTime = floorMod(safeTime, 3600);
  u[0] = reducedMotion ? 0 : wrappedAnimTime === 0 ? 0 : wrappedAnimTime;
  u[1] = strength;
  u[2] = WATER_CAUSTICS_MAX_HDR_CAP;
  u[3] = reducedMotion ? 0 : 1;

  // vec4[1]: sunDirLocal.xyz, sunElevRad
  u[4] = sx;
  u[5] = syDir;
  u[6] = sz;
  u[7] = sunElevRad;

  // vec4[2]: sunTintRGB.xyz, reserved
  u[8] = sunR;
  u[9] = sunG;
  u[10] = sunB;
  u[11] = 0;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.patchCount = visible;
  resultOut.strength = strength;
  return resultOut;
}
