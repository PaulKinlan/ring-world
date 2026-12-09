// Deterministic wrap-safe mountain-peak finder & zero-allocation stacked tier packing for
// Layered Orographic Mountain-Peak Lenticular Cap Clouds (`?flags=lenticular-caps`, order 317).
// Works across any pluggable world generator via injectable `LenticularHeightSampler`, strictly
// excludes O'Neill Option B glass window strips (`bands >= 2`), clamps safely below `0.55 * R`
// on closed cylinders, and fast-skips airless, wrecked, or flat/ocean frames with 0 GPU work.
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
import {
  getLenticularCapsWasmRuntime,
  invalidateLenticularCapsWasmOwner,
  type LenticularCapsWasmRuntime,
} from './wasm/index.ts';

export const LENTICULAR_CAPS_FLAG = 'lenticular-caps';
export const LENTICULAR_CAPS_PASS_ORDER = PASS_ORDER.clouds + 7; // 317: cleanly after cloud-virga (316), before micro-life (320)

export const LENTICULAR_CAPS_CELL_M = 640;
export const LENTICULAR_CAPS_GRID_RADIUS = 10; // 21x21 cells => +-6,400 m visibility range
export const LENTICULAR_CAPS_MAX_RANGE_M = LENTICULAR_CAPS_CELL_M * LENTICULAR_CAPS_GRID_RADIUS; // 6,400 m
export const LENTICULAR_CAPS_MIN_AIR_DENSITY = 0.02;
export const LENTICULAR_CAPS_MAX_ALPHA = 0.42;
export const LENTICULAR_CAPS_MAX_PEAKS = 24;
export const LENTICULAR_CAPS_MAX_TIERS = LENTICULAR_CAPS_MAX_PEAKS * 3; // 72 stacked saucers
export const LENTICULAR_CAPS_CYLINDER_CEILING_FRAC = 0.55;

export const LENTICULAR_CAPS_UNIFORM_FLOATS = 16; // 64 bytes (4 x vec4f)
export const LENTICULAR_CAPS_UNIFORM_BYTES = LENTICULAR_CAPS_UNIFORM_FLOATS * 4;
export const LENTICULAR_CAPS_INSTANCE_FLOATS = 12; // 48 bytes (3 x vec4f)
export const LENTICULAR_CAPS_INSTANCE_BYTES = LENTICULAR_CAPS_INSTANCE_FLOATS * 4;
export const LENTICULAR_CAPS_STORAGE_FLOATS =
  LENTICULAR_CAPS_MAX_TIERS * LENTICULAR_CAPS_INSTANCE_FLOATS;
export const LENTICULAR_CAPS_STORAGE_BYTES = LENTICULAR_CAPS_STORAGE_FLOATS * 4;

export type LenticularHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type LenticularCapsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'no-peaks';

export interface LenticularCapsViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface LenticularCapsDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly skyLight?: number;
}

interface CachedLenticularPeak {
  worldS: number;
  worldU: number;
  summitH: number;
  prominenceM: number;
  baseRadiusM: number;
  tierCount: number;
  elongation: number;
  yawAngle: number;
  phaseSeed: number;
}

export interface LenticularCapsScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly peaks: CachedLenticularPeak[];
  readonly peakDist2: Float64Array;
  peakCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingBands: number;
  cachedSampler: LenticularHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

export interface LenticularCapsPackResult {
  skip: boolean;
  reason: LenticularCapsSkipReason;
  peakCount: number;
  tierCount: number;
  cacheHit: boolean;
  probes: number;
}

export function createLenticularCapsScratch(): LenticularCapsScratch {
  const peaks: CachedLenticularPeak[] = [];
  for (let i = 0; i < LENTICULAR_CAPS_MAX_PEAKS; i++) {
    peaks.push({
      worldS: 0,
      worldU: 0,
      summitH: 0,
      prominenceM: 0,
      baseRadiusM: 220,
      tierCount: 2,
      elongation: 1.3,
      yawAngle: 0,
      phaseSeed: 0,
    });
  }
  return {
    uniforms: new Float32Array(LENTICULAR_CAPS_UNIFORM_FLOATS),
    instances: new Float32Array(LENTICULAR_CAPS_STORAGE_FLOATS),
    light: createLightSample(),
    peaks,
    peakDist2: new Float64Array(LENTICULAR_CAPS_MAX_PEAKS),
    peakCount: 0,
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

function detFloorMod(a: number, n: number): number {
  const m = a - Math.trunc(a / n) * n;
  if (m === 0) return 0;
  if (m < 0) {
    const w = m + n;
    return w >= n ? 0 : w;
  }
  return m;
}

function detTrig(x: number, needCos: 0 | 1): number {
  const qf = Math.floor(x * 0.6366197723675814 + 0.5);
  let r = x - qf * 1.5707963267341256;
  r = r - qf * 6.077100506301006e-11;
  r = r - qf * 2.0222662487959506e-21;
  const r2 = r * r;
  const idx = ((qf | 0) + needCos) & 3;
  const sign = idx >= 2 ? -1.0 : 1.0;
  if ((idx & 1) !== 0) {
    let poly = 2.08767569878681e-9;
    poly = -2.755731922398589e-7 + r2 * poly;
    poly = 2.48015873015873e-5 + r2 * poly;
    poly = -0.001388888888888889 + r2 * poly;
    poly = 0.041666666666666664 + r2 * poly;
    poly = -0.5 + r2 * poly;
    return sign * (1.0 + r2 * poly);
  }
  let poly = 1.6059043836821613e-10;
  poly = -2.505210838544172e-8 + r2 * poly;
  poly = 2.7557319223985893e-6 + r2 * poly;
  poly = -1.984126984126984e-4 + r2 * poly;
  poly = 0.008333333333333333 + r2 * poly;
  poly = -0.16666666666666666 + r2 * poly;
  return sign * (r + r * (r2 * poly));
}

function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  let d = toS - fromS;
  if (circM > 0) {
    d = detFloorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d;
}

function isStripWinDet(sNorm: number, pairs: number): boolean {
  return detFloorMod(detFloorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

function isWindowDet(worldS: number, circ: number, pairs: number, marginNorm: number): boolean {
  const sNorm = detFloorMod(worldS / circ, 1);
  return (
    isStripWinDet(sNorm, pairs) ||
    isStripWinDet(sNorm - marginNorm, pairs) ||
    isStripWinDet(sNorm + marginNorm, pairs)
  );
}

function cellHash(ix: number, iz: number, seedLo: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seedLo, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Computes minimum summit height (m) for orographic lenticular cap formation. */
export function computeLenticularPeakFloorM(ring: Readonly<RingSpec>): number {
  if (isCappedCylinder(ring)) {
    const r = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3260;
    return clamp(r * 0.045, 70, 190);
  }
  return 190;
}

/**
 * Returns `true` when a peak or its lenticular saucer footprint overlaps an O'Neill Option B
 * transparent glass window strip (`ends === 'caps'` & `bands >= 2`, with `1.5%` strip margin).
 */
export function isLenticularInOneillWindow(
  ring: Readonly<RingSpec>,
  worldS: number,
  footprintM = 280,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const sNorm = floorMod(worldS / circ, 1);
  const marginNorm = footprintM / circ + 0.015 / (2 * pairs);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, sNorm - marginNorm) ||
    isOneillWindowStrip(ring, sNorm + marginNorm)
  );
}

function sampleTerrainH(
  sampler: LenticularHeightSampler,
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

function rebuildPeakCache(
  scratch: LenticularCapsScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  cellS: number,
  cellU: number,
  sampler: LenticularHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const capped = isCappedCylinder(ring);
  const maxCeilingH = capped
    ? Math.max(120, ring.radiusM * LENTICULAR_CAPS_CYLINDER_CEILING_FRAC)
    : Number.POSITIVE_INFINITY;
  const peakFloorM = computeLenticularPeakFloorM(ring);
  const marginU = 320;
  const maxU = Math.max(0, halfW - marginU);
  const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n));
  const totalCellsS = circ > 0 ? Math.max(1, Math.round(circ / LENTICULAR_CAPS_CELL_M)) : 0;
  const pairs = windowBandPairCount(ring);
  const marginNorm = pairs > 0 && circ > 0 ? 320 / circ + 0.015 / (2 * pairs) : 0;
  const probeStepM = 220;

  let count = 0;
  let probes = 0;
  const dist2 = scratch.peakDist2;
  const peaks = scratch.peaks;

  for (let du = -LENTICULAR_CAPS_GRID_RADIUS; du <= LENTICULAR_CAPS_GRID_RADIUS; du++) {
    const cu = cellU + du;
    const baseU = (cu + 0.5) * LENTICULAR_CAPS_CELL_M;
    if (Math.abs(baseU) > maxU) continue;

    for (let ds = -LENTICULAR_CAPS_GRID_RADIUS; ds <= LENTICULAR_CAPS_GRID_RADIUS; ds++) {
      const rawCs = cellS + ds;
      const cs = totalCellsS > 0 ? detFloorMod(rawCs, totalCellsS) : rawCs;

      const jS = (cellHash(cs, cu, seedLo ^ 0x51a7c3d1) - 0.5) * (LENTICULAR_CAPS_CELL_M * 0.45);
      const jU = (cellHash(cs, cu, seedLo ^ 0x72b9e4f3) - 0.5) * (LENTICULAR_CAPS_CELL_M * 0.45);
      const baseS =
        circ > 0
          ? detFloorMod((cs + 0.5) * LENTICULAR_CAPS_CELL_M + jS, circ)
          : (cs + 0.5) * LENTICULAR_CAPS_CELL_M + jS;
      const baseUClamped = clamp(baseU + jU, -maxU, maxU);

      if (pairs > 0 && circ > 0 && isWindowDet(baseS, circ, pairs, marginNorm)) {
        continue;
      }

      // Initial 5-point cross probe + 1-step summit snap so peaks anywhere inside the 640 m cell
      // lock accurately onto the actual crest rather than sitting off-center.
      const step0 = 160;
      const h0 = sampleTerrainH(sampler, ring, baseS, baseUClamped);
      const h0E = sampleTerrainH(sampler, ring, baseS + step0, baseUClamped);
      const h0W = sampleTerrainH(sampler, ring, baseS - step0, baseUClamped);
      const h0N = sampleTerrainH(sampler, ring, baseS, clamp(baseUClamped + step0, -maxU, maxU));
      const h0S = sampleTerrainH(sampler, ring, baseS, clamp(baseUClamped - step0, -maxU, maxU));
      probes += 5;

      let bestS = baseS;
      let bestU = baseUClamped;
      let hC = h0;
      let moved = false;
      if (h0E > hC) {
        hC = h0E;
        bestS = baseS + step0;
        bestU = baseUClamped;
        moved = true;
      }
      if (h0W > hC) {
        hC = h0W;
        bestS = baseS - step0;
        bestU = baseUClamped;
        moved = true;
      }
      if (h0N > hC) {
        hC = h0N;
        bestS = baseS;
        bestU = clamp(baseUClamped + step0, -maxU, maxU);
        moved = true;
      }
      if (h0S > hC) {
        hC = h0S;
        bestS = baseS;
        bestU = clamp(baseUClamped - step0, -maxU, maxU);
        moved = true;
      }

      const worldS = circ > 0 ? detFloorMod(bestS, circ) : bestS;
      const worldU = bestU;
      if (!Number.isFinite(hC) || hC < peakFloorM || hC + 80 > maxCeilingH) {
        continue;
      }
      if (moved && pairs > 0 && circ > 0 && isWindowDet(worldS, circ, pairs, marginNorm)) {
        continue;
      }

      let hE = h0E;
      let hW = h0W;
      let hN = h0N;
      let hS = h0S;
      if (moved) {
        hE = sampleTerrainH(sampler, ring, worldS + probeStepM, worldU);
        hW = sampleTerrainH(sampler, ring, worldS - probeStepM, worldU);
        hN = sampleTerrainH(sampler, ring, worldS, clamp(worldU + probeStepM, -maxU, maxU));
        hS = sampleTerrainH(sampler, ring, worldS, clamp(worldU - probeStepM, -maxU, maxU));
        probes += 4;
      }

      const avgNbr = (hE + hW + hN + hS) * 0.25;
      const maxNbr = Math.max(hE, hW, hN, hS);
      const prominence = hC - avgNbr;
      // Require genuine isolated summit or prominent caldera rim (reject flat plateaus).
      if (!Number.isFinite(prominence) || prominence <= 12.0 || hC < maxNbr - 24.0) {
        continue;
      }

      const relS = wrapDeltaS(camS, worldS, circ);
      const relU = worldU - camU;
      const d2 = relS * relS + relU * relU;
      if (d2 > LENTICULAR_CAPS_MAX_RANGE_M * LENTICULAR_CAPS_MAX_RANGE_M) continue;

      let insertIdx = count;
      if (count >= LENTICULAR_CAPS_MAX_PEAKS) {
        if (d2 >= (dist2[LENTICULAR_CAPS_MAX_PEAKS - 1] ?? Number.POSITIVE_INFINITY)) {
          continue;
        }
        insertIdx = LENTICULAR_CAPS_MAX_PEAKS - 1;
      } else {
        count++;
      }

      while (insertIdx > 0 && d2 < (dist2[insertIdx - 1] ?? Number.POSITIVE_INFINITY)) {
        dist2[insertIdx] = dist2[insertIdx - 1] ?? 0;
        const dst = peaks[insertIdx];
        const src = peaks[insertIdx - 1];
        if (dst && src) {
          dst.worldS = src.worldS;
          dst.worldU = src.worldU;
          dst.summitH = src.summitH;
          dst.prominenceM = src.prominenceM;
          dst.baseRadiusM = src.baseRadiusM;
          dst.tierCount = src.tierCount;
          dst.elongation = src.elongation;
          dst.yawAngle = src.yawAngle;
          dst.phaseSeed = src.phaseSeed;
        }
        insertIdx--;
      }

      dist2[insertIdx] = d2;
      const slot = peaks[insertIdx];
      if (slot) {
        const h1 = cellHash(cs, cu, seedLo ^ 0x9e3779b1);
        const h2 = cellHash(cs, cu, seedLo ^ 0x85ebca77);
        const promScale = smoothstep(12, 120, prominence);
        slot.worldS = worldS;
        slot.worldU = worldU;
        slot.summitH = hC;
        slot.prominenceM = prominence;
        slot.baseRadiusM = (185 + 115 * promScale) * (0.88 + 0.24 * h1);
        slot.tierCount = prominence > 42 || h2 > 0.55 ? 3 : 2;
        slot.elongation = 1.2 + 0.25 * h1;
        // Gently aligned with Coriolis spinward airflow (+s) with slight natural variation.
        slot.yawAngle = (h2 - 0.5) * 0.42;
        slot.phaseSeed = h1 * 6.2831853;
      }
    }
  }

  invalidateLenticularCapsWasmOwner(scratch);
  scratch.peakCount = count;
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

function copyWasmPeaksToScratch(
  rt: LenticularCapsWasmRuntime,
  scratch: LenticularCapsScratch,
  count: number,
): void {
  const dist2 = scratch.peakDist2;
  const peaks = scratch.peaks;
  for (let i = 0; i < count; i++) {
    dist2[i] = rt.peakDist2[i] as number;
    const slot = peaks[i];
    if (slot) {
      slot.worldS = rt.peakWorldS[i] as number;
      slot.worldU = rt.peakWorldU[i] as number;
      slot.summitH = rt.peakSummitH[i] as number;
      slot.prominenceM = rt.peakProminence[i] as number;
      slot.baseRadiusM = rt.peakBaseRadius[i] as number;
      slot.tierCount = rt.peakTierCount[i] as number;
      slot.elongation = rt.peakElongation[i] as number;
      slot.yawAngle = rt.peakYawAngle[i] as number;
      slot.phaseSeed = rt.peakPhaseSeed[i] as number;
    }
  }
}

function copyScratchPeaksToWasm(
  scratch: LenticularCapsScratch,
  rt: LenticularCapsWasmRuntime,
  count: number,
): void {
  const dist2 = scratch.peakDist2;
  const peaks = scratch.peaks;
  for (let i = 0; i < count; i++) {
    rt.peakDist2[i] = dist2[i] ?? 0;
    const slot = peaks[i];
    if (slot) {
      rt.peakWorldS[i] = slot.worldS;
      rt.peakWorldU[i] = slot.worldU;
      rt.peakSummitH[i] = slot.summitH;
      rt.peakProminence[i] = slot.prominenceM;
      rt.peakBaseRadius[i] = slot.baseRadiusM;
      rt.peakTierCount[i] = slot.tierCount;
      rt.peakElongation[i] = slot.elongation;
      rt.peakYawAngle[i] = slot.yawAngle;
      rt.peakPhaseSeed[i] = slot.phaseSeed;
    }
  }
}

function rebuildPeakCacheWasm(
  rt: LenticularCapsWasmRuntime,
  scratch: LenticularCapsScratch,
  ring: RingSpec,
  camS: number,
  camU: number,
  cellS: number,
  cellU: number,
  sampler: LenticularHeightSampler,
): number {
  const circ = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const capped = isCappedCylinder(ring);
  const maxCeilingH = capped
    ? Math.max(120, ring.radiusM * LENTICULAR_CAPS_CYLINDER_CEILING_FRAC)
    : Number.POSITIVE_INFINITY;
  const peakFloorM = computeLenticularPeakFloorM(ring);
  const marginU = 320;
  const maxU = Math.max(0, halfW - marginU);
  const seedLo = Number(BigInt.asUintN(32, ring.seed ?? 0n));
  const totalCellsS = Math.max(1, Math.round(circ / LENTICULAR_CAPS_CELL_M));
  const pairs = windowBandPairCount(ring);
  const marginNorm = pairs > 0 ? 320 / circ + 0.015 / (2 * pairs) : 0;
  const probeStepM = 220;
  const maxRangeSq = LENTICULAR_CAPS_MAX_RANGE_M * LENTICULAR_CAPS_MAX_RANGE_M;

  const pF = rt.paramsF64;
  pF[0] = circ;
  pF[5] = maxU;
  pF[6] = totalCellsS;
  pF[7] = marginNorm;
  const pI = rt.paramsI32;
  pI[0] = seedLo | 0;
  pI[1] = pairs;

  let count = 0;
  let probes = 0;

  for (let du = -LENTICULAR_CAPS_GRID_RADIUS; du <= LENTICULAR_CAPS_GRID_RADIUS; du++) {
    const cu = cellU + du;
    const baseU = (cu + 0.5) * LENTICULAR_CAPS_CELL_M;
    if (Math.abs(baseU) > maxU) continue;

    for (let ds = -LENTICULAR_CAPS_GRID_RADIUS; ds <= LENTICULAR_CAPS_GRID_RADIUS; ds++) {
      if (rt.exports.prepareCell(cellS + ds, cu | 0) === 0) continue;

      const baseS = pF[10] as number;
      const baseUClamped = pF[11] as number;
      const cs = pF[12] as number;

      const step0 = 160;
      const h0 = sampleTerrainH(sampler, ring, baseS, baseUClamped);
      const h0E = sampleTerrainH(sampler, ring, baseS + step0, baseUClamped);
      const h0W = sampleTerrainH(sampler, ring, baseS - step0, baseUClamped);
      const h0N = sampleTerrainH(sampler, ring, baseS, clamp(baseUClamped + step0, -maxU, maxU));
      const h0S = sampleTerrainH(sampler, ring, baseS, clamp(baseUClamped - step0, -maxU, maxU));
      probes += 5;

      let bestS = baseS;
      let bestU = baseUClamped;
      let hC = h0;
      let moved = false;
      if (h0E > hC) {
        hC = h0E;
        bestS = baseS + step0;
        bestU = baseUClamped;
        moved = true;
      }
      if (h0W > hC) {
        hC = h0W;
        bestS = baseS - step0;
        bestU = baseUClamped;
        moved = true;
      }
      if (h0N > hC) {
        hC = h0N;
        bestS = baseS;
        bestU = clamp(baseUClamped + step0, -maxU, maxU);
        moved = true;
      }
      if (h0S > hC) {
        hC = h0S;
        bestS = baseS;
        bestU = clamp(baseUClamped - step0, -maxU, maxU);
        moved = true;
      }

      const worldS = detFloorMod(bestS, circ);
      const worldU = bestU;
      if (!Number.isFinite(hC) || hC < peakFloorM || hC + 80 > maxCeilingH) {
        continue;
      }
      if (moved && pairs > 0 && rt.exports.isWindowStrip(worldS) !== 0) {
        continue;
      }

      let hE = h0E;
      let hW = h0W;
      let hN = h0N;
      let hS = h0S;
      if (moved) {
        hE = sampleTerrainH(sampler, ring, worldS + probeStepM, worldU);
        hW = sampleTerrainH(sampler, ring, worldS - probeStepM, worldU);
        hN = sampleTerrainH(sampler, ring, worldS, clamp(worldU + probeStepM, -maxU, maxU));
        hS = sampleTerrainH(sampler, ring, worldS, clamp(worldU - probeStepM, -maxU, maxU));
        probes += 4;
      }

      const avgNbr = (hE + hW + hN + hS) * 0.25;
      const maxNbr = Math.max(hE, hW, hN, hS);
      const prominence = hC - avgNbr;
      if (!Number.isFinite(prominence) || prominence <= 12.0 || hC < maxNbr - 24.0) {
        continue;
      }

      const relS = wrapDeltaS(camS, worldS, circ);
      const relU = worldU - camU;
      const d2 = relS * relS + relU * relU;
      if (d2 > maxRangeSq) continue;

      count = rt.exports.insertPeak(count, cs | 0, cu | 0, worldS, worldU, hC, prominence, d2);
    }
  }

  if (count > 0) {
    copyWasmPeaksToScratch(rt, scratch, count);
  }
  scratch.peakCount = count;
  scratch.cachedRing = ring;
  scratch.cachedRingSeed = ring.seed ?? 0n;
  scratch.cachedRingCirc = circ;
  scratch.cachedRingBands = pairs;
  scratch.cachedSampler = sampler;
  scratch.cachedCellS = cellS;
  scratch.cachedCellU = cellU;
  scratch.hasCache = true;
  rt.owner = scratch;
  return probes;
}

function packLenticularCapsCore(
  scratch: LenticularCapsScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<LenticularCapsViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: LenticularHeightSampler | undefined,
  override: LenticularCapsDebugOverride | null,
  resultOut: LenticularCapsPackResult,
  allowWasm: boolean,
): LenticularCapsPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.peakCount = 0;
  resultOut.tierCount = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  if (!ring || !view) return resultOut;

  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (density <= LENTICULAR_CAPS_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = absS(view);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const circ = ring.circumferenceM;
  const wrappedCamS = circ > 0 ? floorMod(camS, circ) : camS;
  const cellS = Math.floor(wrappedCamS / LENTICULAR_CAPS_CELL_M);
  const cellU = Math.floor(camU / LENTICULAR_CAPS_CELL_M);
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

  const totalCellsS = circ > 0 ? Math.max(1, Math.round(circ / LENTICULAR_CAPS_CELL_M)) : 0;
  const rt = allowWasm ? getLenticularCapsWasmRuntime() : null;
  const canUseWasm =
    rt !== null &&
    Number.isFinite(circ) &&
    circ > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0 &&
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isSafeInteger(totalCellsS) &&
    totalCellsS <= 0x7fffffff &&
    Number.isFinite(wrappedCamS) &&
    Number.isFinite(camU) &&
    Math.abs(cellU) + LENTICULAR_CAPS_GRID_RADIUS < 0x1000000;

  let probes = 0;
  if (!cacheHit) {
    probes = canUseWasm
      ? rebuildPeakCacheWasm(
          rt,
          scratch,
          ring as RingSpec,
          wrappedCamS,
          camU,
          cellS,
          cellU,
          activeSampler,
        )
      : rebuildPeakCache(scratch, ring as RingSpec, wrappedCamS, camU, cellS, cellU, activeSampler);
  } else if (canUseWasm && rt.owner !== scratch) {
    if (scratch.peakCount > 0) {
      copyScratchPeaksToWasm(scratch, rt, Math.min(scratch.peakCount, LENTICULAR_CAPS_MAX_PEAKS));
    }
    rt.owner = scratch;
  }

  resultOut.cacheHit = cacheHit;
  resultOut.probes = probes;

  const peakCount = scratch.peakCount;
  if (peakCount <= 0) {
    resultOut.reason = 'no-peaks';
    return resultOut;
  }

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
      sx = 0.7;
      syDir = 0;
      sz = 0.7;
    }
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
    skyLight = clamp(override.skyLight ?? Math.max(0.2, sunVis), 0.08, 1);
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
    skyLight = clamp(override?.skyLight ?? scratch.light.skyLight, 0.08, 1);
  }

  const capped = isCappedCylinder(ring);
  const maxCeilingH = capped
    ? Math.max(120, ring.radiusM * LENTICULAR_CAPS_CYLINDER_CEILING_FRAC)
    : Number.POSITIVE_INFINITY;
  const densityGain = smoothstep(LENTICULAR_CAPS_MIN_AIR_DENSITY, 0.45, density);

  const inst = scratch.instances;
  let tiers = 0;

  if (canUseWasm && peakCount <= LENTICULAR_CAPS_MAX_PEAKS) {
    tiers = rt.exports.packTiers(peakCount, wrappedCamS, camU, circ, maxCeilingH, densityGain);
    const src = rt.outInstances;
    for (let i = 0; i < tiers; i++) {
      const b = i * LENTICULAR_CAPS_INSTANCE_FLOATS;
      inst[b] = src[b] as number;
      inst[b + 1] = src[b + 1] as number;
      inst[b + 2] = src[b + 2] as number;
      inst[b + 3] = src[b + 3] as number;
      inst[b + 4] = src[b + 4] as number;
      inst[b + 5] = src[b + 5] as number;
      inst[b + 6] = src[b + 6] as number;
      inst[b + 7] = src[b + 7] as number;
      inst[b + 8] = src[b + 8] as number;
      inst[b + 9] = src[b + 9] as number;
      inst[b + 10] = src[b + 10] as number;
      inst[b + 11] = src[b + 11] as number;
    }
  } else {
    const peaks = scratch.peaks;
    for (let i = 0; i < peakCount; i++) {
      const p = peaks[i];
      if (!p) continue;
      const baseDs = wrapDeltaS(wrappedCamS, p.worldS, circ);
      const baseDu = p.worldU - camU;
      const dist = Math.sqrt(baseDs * baseDs + baseDu * baseDu);
      const distFade =
        1 - smoothstep(LENTICULAR_CAPS_MAX_RANGE_M * 0.7, LENTICULAR_CAPS_MAX_RANGE_M, dist);
      if (distFade <= 0.01) continue;

      const cosA = detTrig(p.yawAngle, 1);
      const sinA = detTrig(p.yawAngle, 0);

      for (let t = 0; t < p.tierCount && tiers < LENTICULAR_CAPS_MAX_TIERS; t++) {
        // Hover 65..220 m above summit crest, stepping upward & slightly leeward per tier.
        const hoverM = 72 + t * 64 + (p.phaseSeed / 6.2831853) * 16;
        const tierH = p.summitH + hoverM;
        if (tierH > maxCeilingH) continue;

        const scale = t === 0 ? 1.0 : t === 1 ? 0.77 : 0.56;
        const radiusS = p.baseRadiusM * scale * p.elongation;
        const radiusU = p.baseRadiusM * scale;
        const thicknessM = (26 + 14 * smoothstep(12, 110, p.prominenceM)) * (1 - t * 0.16);
        const leeShift = t * 24;
        const ds = baseDs + cosA * leeShift;
        const du = baseDu + sinA * leeShift;

        // Tier alpha stays within WCAG-calm <= 0.42 cap, slightly lighter on crown tier.
        const tierAlpha =
          LENTICULAR_CAPS_MAX_ALPHA *
          densityGain *
          distFade *
          (t === 0 ? 0.92 : t === 1 ? 0.82 : 0.68);

        const base = tiers * LENTICULAR_CAPS_INSTANCE_FLOATS;
        // vec4[0]: cam-rel ds, du, worldTierH, thicknessM
        inst[base + 0] = ds;
        inst[base + 1] = du;
        inst[base + 2] = tierH;
        inst[base + 3] = thicknessM;
        // vec4[1]: radiusS, radiusU, cosYaw, sinYaw
        inst[base + 4] = radiusS;
        inst[base + 5] = radiusU;
        inst[base + 6] = cosA;
        inst[base + 7] = sinA;
        // vec4[2]: tierAlpha, phaseSeed, tierNorm (0..1), reserved
        inst[base + 8] = tierAlpha;
        inst[base + 9] = p.phaseSeed + t * 1.7;
        inst[base + 10] = t / Math.max(1, p.tierCount - 1);
        inst[base + 11] = 0;
        tiers++;
      }
    }
  }

  if (tiers <= 0) {
    resultOut.reason = 'no-peaks';
    return resultOut;
  }

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  // Alpenglow warmth peaks near dawn/dusk horizon (-0.06..+0.24 rad).
  const alpenglow =
    smoothstep(-0.08, 0.04, sunElevRad) * (1 - smoothstep(0.14, 0.36, sunElevRad)) * sunVis;

  const sunR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.25, 1.5);
  const sunG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.97, 0.25, 1.5);
  const sunB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.94, 0.25, 1.5);

  const u = scratch.uniforms;
  // vec4[0]: animTimeS (0 when reducedMotion), motionScale (0 or 1), maxAlpha (0.42), alpenglow
  u[0] = reducedMotion ? 0 : safeTime % 3600;
  u[1] = reducedMotion ? 0 : 1;
  u[2] = LENTICULAR_CAPS_MAX_ALPHA;
  u[3] = alpenglow;

  // vec4[1]: sunDirLocal.xyz, sunVisible
  u[4] = sx;
  u[5] = syDir;
  u[6] = sz;
  u[7] = sunVis;

  // vec4[2]: sunTintRGB.xyz, skyLight
  u[8] = sunR;
  u[9] = sunG;
  u[10] = sunB;
  u[11] = skyLight;

  // vec4[3]: camera worldH, reserved x3
  u[12] = Number.isFinite(view.h) ? view.h : 0;
  u[13] = 0;
  u[14] = 0;
  u[15] = 0;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.peakCount = peakCount;
  resultOut.tierCount = tiers;
  return resultOut;
}

/**
 * Pure TypeScript reference implementation of `packLenticularCapsInto`, used as automatic
 * fallback when WebAssembly is unavailable or parameters exceed WASM bounds.
 */
export function packLenticularCapsIntoTs(
  scratch: LenticularCapsScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<LenticularCapsViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: LenticularHeightSampler | undefined,
  override: LenticularCapsDebugOverride | null,
  resultOut: LenticularCapsPackResult,
): LenticularCapsPackResult {
  return packLenticularCapsCore(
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
 * Evaluates fast-skips, updates the warm-frame mountain peak cache (`0` probes on hit),
 * and packs `LenticularCapsUniforms` (`64 B`) + stacked 2-3 tier saucer instances (`48 B` each)
 * into `scratch` with zero per-frame heap allocations.
 */
export function packLenticularCapsInto(
  scratch: LenticularCapsScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<LenticularCapsViewInput> | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  sampler: LenticularHeightSampler | undefined,
  override: LenticularCapsDebugOverride | null,
  resultOut: LenticularCapsPackResult,
): LenticularCapsPackResult {
  return packLenticularCapsCore(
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
