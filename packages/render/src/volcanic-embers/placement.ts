// Deterministic wrap-safe volcanic vent / caldera ridge grid & zero-allocation ember packing
// for Rising Volcanic Caldera Incandescent Embers & Ash Drift (`?flags=volcanic-embers`,
// order 361). Works across any pluggable world generator via injectable
// `VolcanicEmbersHeightSampler` (richer density on `volcanic-caldera-v1`, selective rocky
// high-relief vents on other rings), strictly excludes glacial/atoll worlds, oceans, flat
// lowlands, high altitudes (> 1,200 m AGL), and O'Neill Option B glass window strips
// (both even `6` and odd `3` bands), and fast-skips airless or wrecked worlds with 0 GPU work.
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
import { tryPackVolcanicEmbersInstancesWasm } from './wasm/index.ts';

export const VOLCANIC_EMBERS_FLAG = 'volcanic-embers';
export const VOLCANIC_EMBERS_PASS_ORDER = PASS_ORDER.clouds + 51; // 361: strictly after halo-sundogs (360), before post

export const VOLCANIC_EMBERS_CELL_M = 64;
export const VOLCANIC_EMBERS_GRID_RADIUS = 7; // 15x15 cells => +-448 m range
export const VOLCANIC_EMBERS_MAX_RANGE_M = VOLCANIC_EMBERS_CELL_M * VOLCANIC_EMBERS_GRID_RADIUS; // 448 m
export const VOLCANIC_EMBERS_MAX_AGL_M = 1200;
export const VOLCANIC_EMBERS_MIN_AIR_DENSITY = 0.02;
export const VOLCANIC_EMBERS_MAX_HDR_CAP = 0.55;
export const VOLCANIC_EMBERS_MAX_EMBERS = 224;

export const VOLCANIC_EMBERS_UNIFORM_FLOATS = 16; // 64 bytes (4 x vec4f)
export const VOLCANIC_EMBERS_UNIFORM_BYTES = VOLCANIC_EMBERS_UNIFORM_FLOATS * 4;
export const VOLCANIC_EMBERS_INSTANCE_FLOATS = 8; // 32 bytes (2 x vec4f)
export const VOLCANIC_EMBERS_INSTANCE_BYTES = VOLCANIC_EMBERS_INSTANCE_FLOATS * 4;
export const VOLCANIC_EMBERS_STORAGE_FLOATS =
  VOLCANIC_EMBERS_MAX_EMBERS * VOLCANIC_EMBERS_INSTANCE_FLOATS;
export const VOLCANIC_EMBERS_STORAGE_BYTES = VOLCANIC_EMBERS_STORAGE_FLOATS * 4;

export type VolcanicEmbersHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type VolcanicEmbersSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'non-volcanic'
  | 'high-altitude'
  | 'no-vents';

export interface VolcanicEmbersViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface VolcanicEmbersDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly glowGain?: number;
}

interface CachedEmber {
  worldS: number;
  worldU: number;
  ventH: number;
  riseHeightM: number;
  sizeM: number;
  phase: number;
  riseRate: number;
  flickerHz: number;
  heatBias: number;
}

export interface VolcanicEmbersScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly embers: CachedEmber[];
  readonly emberS: Float64Array;
  readonly emberU: Float64Array;
  readonly emberSizeM: Float64Array;
  readonly emberVentH: Float32Array;
  readonly emberRiseHeightM: Float32Array;
  readonly emberPhase: Float32Array;
  readonly emberRiseRate: Float32Array;
  readonly emberFlickerHz: Float32Array;
  wasmCacheGen: number;
  emberCount: number;
  cachedGroundH: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedGenerator: string;
  cachedSampler: VolcanicEmbersHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

let nextWasmCacheGen = 1;

export interface VolcanicEmbersPackResult {
  skip: boolean;
  reason: VolcanicEmbersSkipReason;
  emberCount: number;
  glowGain: number;
  cacheHit: boolean;
  probes: number;
}

export function createVolcanicEmbersScratch(): VolcanicEmbersScratch {
  const embers: CachedEmber[] = [];
  for (let i = 0; i < VOLCANIC_EMBERS_MAX_EMBERS; i++) {
    embers.push({
      worldS: 0,
      worldU: 0,
      ventH: 0,
      riseHeightM: 60,
      sizeM: 0.4,
      phase: 0,
      riseRate: 0.08,
      flickerHz: 4.0,
      heatBias: 0.5,
    });
  }
  return {
    uniforms: new Float32Array(VOLCANIC_EMBERS_UNIFORM_FLOATS),
    instances: new Float32Array(VOLCANIC_EMBERS_STORAGE_FLOATS),
    light: createLightSample(),
    embers,
    emberS: new Float64Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberU: new Float64Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberSizeM: new Float64Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberVentH: new Float32Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberRiseHeightM: new Float32Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberPhase: new Float32Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberRiseRate: new Float32Array(VOLCANIC_EMBERS_MAX_EMBERS),
    emberFlickerHz: new Float32Array(VOLCANIC_EMBERS_MAX_EMBERS),
    wasmCacheGen: 0,
    emberCount: 0,
    cachedGroundH: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingBands: 0,
    cachedGenerator: '',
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

/** Returns `true` for explicitly non-volcanic biome generators (glacial icecaps / coral atolls). */
export function isNonVolcanicGenerator(ring: Readonly<RingSpec>): boolean {
  const gen = typeof ring.generator === 'string' ? ring.generator : '';
  return gen === 'glacial-icecap-v1' || gen === 'coral-atoll-v1';
}

/**
 * Returns `true` when world position `worldS` falls inside an O'Neill Option B transparent glass
 * window strip (`ends === 'caps'` & `bands >= 2`, handling both even `6` and odd `3` bands,
 * with `1.5%` strip margin).
 */
export function isEmberInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  radiusM = 24,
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
  sampler: VolcanicEmbersHeightSampler,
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

function rebuildVentCache(
  scratch: VolcanicEmbersScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  cellS: number,
  cellU: number,
  sampler: VolcanicEmbersHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const maxU = Math.max(0, halfW - 24);
  const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n));
  const totalCellsS = circ > 0 ? Math.max(1, Math.round(circ / VOLCANIC_EMBERS_CELL_M)) : 0;

  const isCaldera = ring.generator === 'volcanic-caldera-v1';
  const capped = isCappedCylinder(ring);
  const scale = capped ? clamp((ring.radiusM || 3260) / 16_000, 0.35, 1.0) : 1.0;
  const minVentH = (isCaldera ? 36 : 115) * scale;
  const minRelief = (isCaldera ? 6.0 : 16.0) * scale;
  const embersPerVent = isCaldera ? 8 : 5;
  const maxEmbers = isCaldera ? VOLCANIC_EMBERS_MAX_EMBERS : 160;
  const probeStep = 28;

  let probes = 0;
  const groundH = sampleTerrainH(sampler, ring, camS, clamp(camU, -maxU, maxU));
  probes++;
  scratch.cachedGroundH = Number.isFinite(groundH) ? groundH : 0;

  let count = 0;
  const embers = scratch.embers;
  const maxR2 = VOLCANIC_EMBERS_MAX_RANGE_M * VOLCANIC_EMBERS_MAX_RANGE_M;

  // Iterate concentric shells outward from the camera so closest volcanic vents always fill first.
  for (let shell = 0; shell <= VOLCANIC_EMBERS_GRID_RADIUS && count < maxEmbers; shell++) {
    for (let du = -shell; du <= shell && count < maxEmbers; du++) {
      const cu = cellU + du;
      const baseU = (cu + 0.5) * VOLCANIC_EMBERS_CELL_M;
      if (Math.abs(baseU) > maxU) continue;

      for (let ds = -shell; ds <= shell && count < maxEmbers; ds++) {
        if (Math.max(Math.abs(ds), Math.abs(du)) !== shell) continue;
        const rawCs = cellS + ds;
        const cs = totalCellsS > 0 ? floorMod(rawCs, totalCellsS) : rawCs;
        const baseS =
          circ > 0
            ? floorMod((cs + 0.5) * VOLCANIC_EMBERS_CELL_M, circ)
            : (cs + 0.5) * VOLCANIC_EMBERS_CELL_M;

        const cRelS = wrapDeltaS(camS, baseS, circ);
        const cRelU = baseU - camU;
        if (cRelS * cRelS + cRelU * cRelU > maxR2) continue;

        if (isEmberInOneillWindow(ring, baseS, 24)) continue;

        const hC = sampleTerrainH(sampler, ring, baseS, baseU);
        probes++;
        if (!Number.isFinite(hC) || hC < minVentH) continue;

        // Measure local rocky relief (caldera walls, ridges, fissure slopes) rejecting flat plains.
        const hE = sampleTerrainH(sampler, ring, baseS + probeStep, baseU);
        const hW = sampleTerrainH(sampler, ring, baseS - probeStep, baseU);
        const hN = sampleTerrainH(sampler, ring, baseS, clamp(baseU + probeStep, -maxU, maxU));
        const hS = sampleTerrainH(sampler, ring, baseS, clamp(baseU - probeStep, -maxU, maxU));
        probes += 4;

        const relief = Math.max(
          Math.abs(hC - hE),
          Math.abs(hC - hW),
          Math.abs(hC - hN),
          Math.abs(hC - hS),
        );
        if (!Number.isFinite(relief) || relief < minRelief) continue;

        for (let k = 0; k < embersPerVent && count < maxEmbers; k++) {
          const salt = seedLo ^ Math.imul(k + 1, 0x9e3779b1);
          const rS = cellHash(cs, cu, salt ^ 0x13572468) - 0.5;
          const rU = cellHash(cs, cu, salt ^ 0x24681357) - 0.5;
          const rP = cellHash(cs, cu, salt ^ 0x35792468);
          const rR = cellHash(cs, cu, salt ^ 0x468a3579);
          const rF = cellHash(cs, cu, salt ^ 0x579b468a);

          const worldS =
            circ > 0
              ? floorMod(baseS + rS * VOLCANIC_EMBERS_CELL_M * 0.85, circ)
              : baseS + rS * VOLCANIC_EMBERS_CELL_M * 0.85;
          const worldU = clamp(baseU + rU * VOLCANIC_EMBERS_CELL_M * 0.85, -maxU, maxU);

          if (isEmberInOneillWindow(ring, worldS, 16)) continue;

          const riseHeightM = 42 + 56 * rR;
          const sizeM = 0.32 + 0.36 * rF;
          const riseRate = 0.055 + 0.065 * rR;
          const flickerHz = 3.2 + 4.8 * rF;

          const slot = embers[count];
          if (slot) {
            slot.worldS = worldS;
            slot.worldU = worldU;
            slot.ventH = hC;
            slot.riseHeightM = riseHeightM;
            slot.sizeM = sizeM;
            slot.phase = rP;
            slot.riseRate = riseRate;
            slot.flickerHz = flickerHz;
            slot.heatBias = rF;
          }
          scratch.emberS[count] = worldS;
          scratch.emberU[count] = worldU;
          scratch.emberSizeM[count] = sizeM;
          scratch.emberVentH[count] = hC;
          scratch.emberRiseHeightM[count] = riseHeightM;
          scratch.emberPhase[count] = rP;
          scratch.emberRiseRate[count] = riseRate;
          scratch.emberFlickerHz[count] = flickerHz;
          count++;
        }
      }
    }
  }

  scratch.wasmCacheGen = nextWasmCacheGen++;
  scratch.emberCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = windowBandPairCount(ring);
  scratch.cachedGenerator = typeof ring.generator === 'string' ? ring.generator : '';
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.hasCache = true;
  return probes;
}

function packVolcanicEmbersInstancesTs(
  scratch: VolcanicEmbersScratch,
  wrappedCamS: number,
  camU: number,
  circ: number,
  emberCount: number,
): number {
  const inst = scratch.instances;
  const emberS = scratch.emberS;
  const emberU = scratch.emberU;
  const emberSizeM = scratch.emberSizeM;
  const emberVentH = scratch.emberVentH;
  const emberRiseHeightM = scratch.emberRiseHeightM;
  const emberPhase = scratch.emberPhase;
  const emberRiseRate = scratch.emberRiseRate;
  const emberFlickerHz = scratch.emberFlickerHz;
  const fadeStart = VOLCANIC_EMBERS_MAX_RANGE_M * 0.68;

  let visible = 0;
  for (let i = 0; i < emberCount; i++) {
    const ds = wrapDeltaS(wrappedCamS, emberS[i] ?? 0, circ);
    if (!(Math.abs(ds) <= VOLCANIC_EMBERS_MAX_RANGE_M)) continue;
    const du = (emberU[i] ?? 0) - camU;
    if (!(Math.abs(du) <= VOLCANIC_EMBERS_MAX_RANGE_M)) continue;
    const dist = Math.sqrt(ds * ds + du * du);
    if (!(dist <= VOLCANIC_EMBERS_MAX_RANGE_M)) continue;
    const distFade =
      smoothstep(2.0, 10.0, dist) * (1 - smoothstep(fadeStart, VOLCANIC_EMBERS_MAX_RANGE_M, dist));
    if (distFade <= 0.01) continue;

    const base = visible * VOLCANIC_EMBERS_INSTANCE_FLOATS;
    // vec4[0]: cam-rel ds, du, ventH (m), riseHeightM
    inst[base + 0] = ds;
    inst[base + 1] = du;
    inst[base + 2] = emberVentH[i] ?? 0;
    inst[base + 3] = emberRiseHeightM[i] ?? 0;
    // vec4[1]: phase [0, 1], riseRate, flickerHz, packed size/weight
    inst[base + 4] = emberPhase[i] ?? 0;
    inst[base + 5] = emberRiseRate[i] ?? 0;
    inst[base + 6] = emberFlickerHz[i] ?? 0;
    inst[base + 7] = (emberSizeM[i] ?? 0) * (0.65 + 0.35 * distFade);
    visible++;
  }
  return visible;
}

function packVolcanicEmbersIntoImpl(
  scratch: VolcanicEmbersScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<VolcanicEmbersViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: VolcanicEmbersHeightSampler | undefined,
  override: VolcanicEmbersDebugOverride | null,
  resultOut: VolcanicEmbersPackResult,
  allowWasm: boolean,
): VolcanicEmbersPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.emberCount = 0;
  resultOut.glowGain = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  if (!ring || !view) return resultOut;

  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (density <= VOLCANIC_EMBERS_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  if (isNonVolcanicGenerator(ring)) {
    resultOut.reason = 'non-volcanic';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = absS(view);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const circ = ring.circumferenceM;
  const wrappedCamS = circ > 0 ? floorMod(camS, circ) : camS;
  const cellS = Math.floor(wrappedCamS / VOLCANIC_EMBERS_CELL_M);
  const cellU = Math.floor(camU / VOLCANIC_EMBERS_CELL_M);
  const bands = windowBandPairCount(ring);
  const gen = typeof ring.generator === 'string' ? ring.generator : '';
  const activeSampler = sampler ?? syntheticHeightAt;

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === (ring.seed ?? 0n) &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingBands === bands &&
    scratch.cachedGenerator === gen &&
    scratch.cachedSampler === activeSampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU;

  let probes = 0;
  if (!cacheHit) {
    probes = rebuildVentCache(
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

  const camH = Number.isFinite(view.h) ? view.h : 0;
  const agl = camH - scratch.cachedGroundH;
  if (agl > VOLCANIC_EMBERS_MAX_AGL_M) {
    resultOut.reason = 'high-altitude';
    return resultOut;
  }

  const emberCount = scratch.emberCount;
  if (emberCount <= 0) {
    resultOut.reason = 'no-vents';
    return resultOut;
  }

  // Compute twilight/night dramatic glow boost vs subtle daylight sparks.
  let sz: number;
  let sunVis: number;
  if (override?.sunDir) {
    const len = Math.hypot(override.sunDir[0], override.sunDir[1], override.sunDir[2]);
    sz = len > 1e-6 ? override.sunDir[2] / len : 0;
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
  } else {
    lightAtInto(ring, camS, camU, safeTime, scratch.light);
    const len = Math.hypot(
      scratch.light.sunDirLocal[0],
      scratch.light.sunDirLocal[1],
      scratch.light.sunDirLocal[2],
    );
    sz = len > 1e-6 ? scratch.light.sunDirLocal[2] / len : 0;
    sunVis = clamp(override?.sunVisible ?? scratch.light.sunVisible, 0, 1);
  }

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  const daylight = clamp(sunVis * smoothstep(-0.08, 0.25, sunElevRad), 0, 1);
  const aglFade = 1 - smoothstep(820, VOLCANIC_EMBERS_MAX_AGL_M, Math.max(0, agl));
  const densityGain = smoothstep(VOLCANIC_EMBERS_MIN_AIR_DENSITY, 0.35, density);
  const baseGlow = 0.55 + 0.45 * (1 - daylight);
  const glowGain =
    override?.glowGain !== undefined
      ? clamp(override.glowGain, 0, 1.2)
      : clamp(baseGlow * aglFade * densityGain, 0, 1);

  if (glowGain <= 0.004) {
    resultOut.reason = 'high-altitude';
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

  const wasmVisible = allowWasm
    ? tryPackVolcanicEmbersInstancesWasm(
        scratch,
        wrappedCamS,
        camU,
        circ,
        VOLCANIC_EMBERS_MAX_RANGE_M,
        emberCount,
      )
    : -1;
  const visible =
    wasmVisible >= 0
      ? wasmVisible
      : packVolcanicEmbersInstancesTs(scratch, wrappedCamS, camU, circ, emberCount);

  if (visible <= 0) {
    resultOut.reason = 'no-vents';
    return resultOut;
  }

  const u = scratch.uniforms;
  // vec4[0]: animTimeS (strictly 0 under reducedMotion), glowGain, maxHdrCap (0.55), motionScale
  u[0] = reducedMotion ? 0 : safeTime % 3600;
  u[1] = glowGain;
  u[2] = VOLCANIC_EMBERS_MAX_HDR_CAP;
  u[3] = reducedMotion ? 0 : 1;

  // vec4[1]: camRight.xyz, daylight [0, 1]
  u[4] = rx;
  u[5] = ry;
  u[6] = rz;
  u[7] = daylight;

  // vec4[2]: camUp.xyz, reserved
  u[8] = ux;
  u[9] = uy;
  u[10] = uz;
  u[11] = 0;

  // vec4[3]: reserved
  u[12] = 0;
  u[13] = 0;
  u[14] = 0;
  u[15] = 0;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.emberCount = visible;
  resultOut.glowGain = glowGain;
  return resultOut;
}

/**
 * Pure TypeScript reference implementation of `packVolcanicEmbersInto` for fallback & 0-ULP parity.
 */
export function packVolcanicEmbersIntoTs(
  scratch: VolcanicEmbersScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<VolcanicEmbersViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: VolcanicEmbersHeightSampler | undefined,
  override: VolcanicEmbersDebugOverride | null,
  resultOut: VolcanicEmbersPackResult,
): VolcanicEmbersPackResult {
  return packVolcanicEmbersIntoImpl(
    scratch,
    ring,
    view,
    timeS,
    reducedMotion,
    sampler,
    override,
    resultOut,
    false,
  );
}

/**
 * Evaluates fast-skips (`vacuum`, `wrecked`, `non-volcanic`, `high-altitude`, `no-vents`),
 * updates the warm-frame volcanic vent cache (`0` probes on hit), and packs
 * `VolcanicEmbersUniforms` (`64 B`) + rising ember descriptors (`32 B` each) into `scratch`
 * via the synchronous WASM kernel with transparent pure-TS fallback and zero per-frame allocs.
 */
export function packVolcanicEmbersInto(
  scratch: VolcanicEmbersScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<VolcanicEmbersViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: VolcanicEmbersHeightSampler | undefined,
  override: VolcanicEmbersDebugOverride | null,
  resultOut: VolcanicEmbersPackResult,
): VolcanicEmbersPackResult {
  return packVolcanicEmbersIntoImpl(
    scratch,
    ring,
    view,
    timeS,
    reducedMotion,
    sampler,
    override,
    resultOut,
    true,
  );
}
