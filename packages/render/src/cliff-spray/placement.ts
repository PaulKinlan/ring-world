// Deterministic wind-whipped coastal sea-cliff spray & surf spindrift plume placement
// (`?flags=cliff-spray`, order 365 = PASS_ORDER.clouds + 55).
// Wrap-safe 64 m coastal-cliff grid (`~640 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, steep coastal cliff detection (`-3 m <= h <= +14 m`, `slope >= 0.38`
// adjacent to ocean surf), strict O'Neill Option B glass window-strip exclusion (`bands >= 2`,
// even & odd band counts), and strict `0`-draw fast-skips on inactive, airless (`<= 0.02`),
// wrecked, high-altitude (`> 1400 m`), or non-cliff terrain.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { type CliffSprayWasmKernel, getCliffSprayWasmKernel } from './wasm/index.ts';

/** Feature flag gating wind-whipped coastal sea-cliff spray & surf spindrift plumes. */
export const CLIFF_SPRAY_FLAG = 'cliff-spray';

/** Pass order (365): strictly after circumzenithal-arc (364), well before post (400). */
export const CLIFF_SPRAY_PASS_ORDER = PASS_ORDER.clouds + 55;

/** Maximum concurrent instanced sea-cliff spray plumes drawn in 1 single instanced draw call. */
export const CLIFF_SPRAY_MAX_INSTANCES = 128;

/** Quality-tier instance caps (`low` / `high`). */
export const CLIFF_SPRAY_CAPS = {
  low: 56,
  high: CLIFF_SPRAY_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const CLIFF_SPRAY_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const CLIFF_SPRAY_INSTANCE_BYTES = CLIFF_SPRAY_INSTANCE_FLOATS * 4;

/** Wrap-safe coastal-cliff probe cell size (metres). */
export const CLIFF_SPRAY_CELL_M = 64;

/** Half-width of local cell window around camera (`±10` cells = `~640 m` radius). */
export const CLIFF_SPRAY_CELL_RADIUS = 10;

/** Maximum horizontal radius from camera for visible cliff spray plumes (metres). */
export const CLIFF_SPRAY_MAX_RADIUS_M = 640;

/** Coastal sea-cliff surf-impact elevation band (metres relative to sea level). */
export const CLIFF_SPRAY_MIN_H_M = -3.0;
export const CLIFF_SPRAY_MAX_H_M = 14.0;

/** Minimum coastal cliff slope magnitude (rise/run) required to whip sea-spray plumes. */
export const CLIFF_SPRAY_MIN_SLOPE = 0.38;

/** Camera altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const CLIFF_SPRAY_MAX_ALT_M = 1400;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const CLIFF_SPRAY_MIN_AIR_DENSITY = 0.02;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const CLIFF_SPRAY_FROZEN_TIME_S = 17.4;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type CliffSpraySkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-sea-cliffs';

export interface CliffSprayPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: CliffSpraySkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type CliffSprayHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default signed terrain/bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultCliffSprayHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
export function isCliffSprayInOneillWindow(ring: RingSpec, absSM: number): boolean {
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
 * Fast-skip gate evaluated before any GPU buffer writes or render-pass setup.
 */
export function cliffSpraySkipReason(
  ring: RingSpec,
  camH: number,
  enabled: boolean,
): CliffSpraySkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (ring.atmosphere.density <= CLIFF_SPRAY_MIN_AIR_DENSITY) return 'airless';
  if (!Number.isFinite(camH) || camH > CLIFF_SPRAY_MAX_ALT_M) return 'high-altitude';
  if (ring.oceanFraction <= 0.005) return 'no-sea-cliffs';
  return 'none';
}

interface CachedCliffSprayAnchor {
  absS: number;
  u: number;
  /** Plume base elevation right at surf-cliff contact (metres). */
  baseH: number;
  /** Plume vertical height (8..42 m). */
  heightM: number;
  /** Plume horizontal width (12..30 m). */
  widthM: number;
  /** Normalized uphill/inland direction `(upS, upU)` along which wind whips spindrift over the cliff. */
  upS: number;
  upU: number;
  /** Deterministic animation phase `[0, 1)`. */
  phase: number;
  /** Surf-impact strength `[0.35, 1.0]` scaled by local cliff steepness. */
  strength: number;
  /** Deterministic plume silhouette variant `[0, 1]` (curtain veil vs tall spindrift burst). */
  variant: number;
}

export interface PackCliffSprayResult {
  readonly visibleCount: number;
  readonly cacheHit: boolean;
}

export interface CliffSprayScratch {
  readonly packed: Float32Array;
  readonly anchors: CachedCliffSprayAnchor[];
  readonly result: { visibleCount: number; cacheHit: boolean };
  readonly wasmTag: number;
  wasmGen: number;
  anchorCount: number;
  cacheValid: boolean;
  cacheRingSeed: bigint;
  cacheCircumferenceM: number;
  cacheHalfWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheCellS: number;
  cacheCellU: number;
  cacheSampler: CliffSprayHeightSampler | null;
  cacheMaxInstances: number;
}

let nextCliffSprayWasmTag = 1;

export function createCliffSprayScratch(): CliffSprayScratch {
  const anchors: CachedCliffSprayAnchor[] = [];
  for (let i = 0; i < CLIFF_SPRAY_MAX_INSTANCES; i++) {
    anchors.push({
      absS: 0,
      u: 0,
      baseH: 0.4,
      heightM: 22,
      widthM: 18,
      upS: 1,
      upU: 0,
      phase: 0,
      strength: 0.8,
      variant: 0.5,
    });
  }
  return {
    packed: new Float32Array(CLIFF_SPRAY_MAX_INSTANCES * CLIFF_SPRAY_INSTANCE_FLOATS),
    anchors,
    result: { visibleCount: 0, cacheHit: false },
    wasmTag: nextCliffSprayWasmTag++,
    wasmGen: 0,
    anchorCount: 0,
    cacheValid: false,
    cacheRingSeed: 0n,
    cacheCircumferenceM: 0,
    cacheHalfWidthM: 0,
    cacheEnds: '',
    cacheBands: 0,
    cacheCellS: 0,
    cacheCellU: 0,
    cacheSampler: null,
    cacheMaxInstances: 0,
  };
}

function syncAnchorsFromWasm(
  kernel: CliffSprayWasmKernel,
  scratch: CliffSprayScratch,
  count: number,
): void {
  const {
    anchAbsS,
    anchU,
    anchBaseH,
    anchHeightM,
    anchWidthM,
    anchUpS,
    anchUpU,
    anchPhase,
    anchStrength,
    anchVariant,
  } = kernel;
  for (let i = 0; i < count; i++) {
    const dst = scratch.anchors[i];
    if (!dst) break;
    dst.absS = anchAbsS[i] ?? 0;
    dst.u = anchU[i] ?? 0;
    dst.baseH = anchBaseH[i] ?? 0.4;
    dst.heightM = anchHeightM[i] ?? 22;
    dst.widthM = anchWidthM[i] ?? 18;
    dst.upS = anchUpS[i] ?? 1;
    dst.upU = anchUpU[i] ?? 0;
    dst.phase = anchPhase[i] ?? 0;
    dst.strength = anchStrength[i] ?? 0.8;
    dst.variant = anchVariant[i] ?? 0.5;
  }
}

function syncAnchorsToWasm(kernel: CliffSprayWasmKernel, scratch: CliffSprayScratch): void {
  const {
    anchAbsS,
    anchU,
    anchBaseH,
    anchHeightM,
    anchWidthM,
    anchUpS,
    anchUpU,
    anchPhase,
    anchStrength,
    anchVariant,
  } = kernel;
  const count = Math.min(scratch.anchorCount, CLIFF_SPRAY_MAX_INSTANCES);
  for (let i = 0; i < count; i++) {
    const a = scratch.anchors[i];
    if (!a) break;
    anchAbsS[i] = a.absS;
    anchU[i] = a.u;
    anchBaseH[i] = a.baseH;
    anchHeightM[i] = a.heightM;
    anchWidthM[i] = a.widthM;
    anchUpS[i] = a.upS;
    anchUpU[i] = a.upU;
    anchPhase[i] = a.phase;
    anchStrength[i] = a.strength;
    anchVariant[i] = a.variant;
  }
  kernel.activeTag = scratch.wasmTag;
  kernel.activeGen = scratch.wasmGen;
}

function rebuildCliffSprayCacheWasm(
  kernel: CliffSprayWasmKernel,
  ring: RingSpec,
  camCellS: number,
  camCellU: number,
  totalCellsS: number,
  halfWidthM: number,
  maxInstances: number,
  heightSampler: CliffSprayHeightSampler,
  scratch: CliffSprayScratch,
): void {
  const C = ring.circumferenceM;
  const rawSeed = BigInt.asUintN(64, ring.seed);
  const maxU = Math.max(0, halfWidthM - CLIFF_SPRAY_CELL_M * 0.75);
  const probeStepM = 14.0;
  const cylinderScale =
    ring.ends === 'caps' ? Math.min(1.0, Math.max(0.55, ring.radiusM / 4000)) : 1.0;
  const winPairs = windowBandPairCount(ring);
  const { cfgF64, cfgI32, cellCenterS, cellCenterU } = kernel;
  cfgF64[0] = C;
  cfgF64[1] = maxU;
  cfgF64[2] = cylinderScale;
  cfgF64[3] = winPairs > 0 ? ONEILL_WINDOW_MARGIN_FRAC / winPairs : 0;
  cfgF64[7] = probeStepM;
  cfgI32[0] = camCellS;
  cfgI32[1] = camCellU;
  cfgI32[2] = totalCellsS;
  cfgI32[3] = CLIFF_SPRAY_CELL_RADIUS;
  cfgI32[4] = Number(rawSeed & 0xffff_ffffn) | 0;
  cfgI32[5] = Number((rawSeed >> 32n) & 0xffff_ffffn) | 0;
  cfgI32[6] = winPairs;

  const cellCount = kernel.prepCliffSprayCells();
  let count = 0;
  for (let k = 0; k < cellCount && count < maxInstances; k++) {
    const centerS = cellCenterS[k] ?? 0;
    const centerU = cellCenterU[k] ?? 0;
    const hCenter = heightSampler(ring, centerS, centerU);
    if (
      !Number.isFinite(hCenter) ||
      hCenter < CLIFF_SPRAY_MIN_H_M ||
      hCenter > CLIFF_SPRAY_MAX_H_M
    ) {
      continue;
    }
    const hSp = heightSampler(ring, floorMod(centerS + probeStepM, C), centerU);
    const hSm = heightSampler(ring, floorMod(centerS - probeStepM, C), centerU);
    const hUp = heightSampler(ring, centerS, centerU + probeStepM);
    const hUm = heightSampler(ring, centerS, centerU - probeStepM);
    if (
      !Number.isFinite(hSp) ||
      !Number.isFinite(hSm) ||
      !Number.isFinite(hUp) ||
      !Number.isFinite(hUm)
    ) {
      continue;
    }
    count = kernel.evalCliffSprayCell(k, count, maxInstances, hCenter, hSp, hSm, hUp, hUm);
  }

  syncAnchorsFromWasm(kernel, scratch, count);
  scratch.anchorCount = count;
  scratch.cacheValid = true;
  scratch.cacheRingSeed = ring.seed;
  scratch.cacheCircumferenceM = C;
  scratch.cacheHalfWidthM = halfWidthM;
  scratch.cacheEnds = ring.ends ?? '';
  scratch.cacheBands = ring.bands ?? 0;
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
  scratch.wasmGen++;
  kernel.activeTag = scratch.wasmTag;
  kernel.activeGen = scratch.wasmGen;
}

function rebuildCliffSprayCache(
  ring: RingSpec,
  camCellS: number,
  camCellU: number,
  totalCellsS: number,
  halfWidthM: number,
  maxInstances: number,
  heightSampler: CliffSprayHeightSampler,
  scratch: CliffSprayScratch,
): void {
  const C = ring.circumferenceM;
  const seedKey = BigInt.asUintN(64, ring.seed) ^ 0xc11f_5a7a_b403_9011n;
  const maxU = Math.max(0, halfWidthM - CLIFF_SPRAY_CELL_M * 0.75);
  const probeStepM = 14.0;
  // On compact closed O'Neill cylinders, cap vertical spray plume height comfortably below canopy/ceiling.
  const cylinderScale =
    ring.ends === 'caps' ? Math.min(1.0, Math.max(0.55, ring.radiusM / 4000)) : 1.0;

  let count = 0;

  for (let ringDist = 0; ringDist <= CLIFF_SPRAY_CELL_RADIUS && count < maxInstances; ringDist++) {
    for (let duCell = -ringDist; duCell <= ringDist && count < maxInstances; duCell++) {
      for (let dsCell = -ringDist; dsCell <= ringDist && count < maxInstances; dsCell++) {
        if (Math.max(Math.abs(dsCell), Math.abs(duCell)) !== ringDist) continue;

        const cellS = floorMod(camCellS + dsCell, totalCellsS);
        const cellU = camCellU + duCell;

        const centerS = floorMod((cellS + 0.5) * CLIFF_SPRAY_CELL_M, C);
        const centerU = (cellU + 0.5) * CLIFF_SPRAY_CELL_M;
        if (Math.abs(centerU) > maxU) continue;
        if (isCliffSprayInOneillWindow(ring, centerS)) continue;

        const hCenter = heightSampler(ring, centerS, centerU);
        if (
          !Number.isFinite(hCenter) ||
          hCenter < CLIFF_SPRAY_MIN_H_M ||
          hCenter > CLIFF_SPRAY_MAX_H_M
        ) {
          continue;
        }

        // Measure local coastal cliff gradient and verify ocean surf lies on the downhill side.
        const hSp = heightSampler(ring, floorMod(centerS + probeStepM, C), centerU);
        const hSm = heightSampler(ring, floorMod(centerS - probeStepM, C), centerU);
        const hUp = heightSampler(ring, centerS, centerU + probeStepM);
        const hUm = heightSampler(ring, centerS, centerU - probeStepM);
        if (
          !Number.isFinite(hSp) ||
          !Number.isFinite(hSm) ||
          !Number.isFinite(hUp) ||
          !Number.isFinite(hUm)
        ) {
          continue;
        }

        const gradS = (hSp - hSm) / (2 * probeStepM);
        const gradU = (hUp - hUm) / (2 * probeStepM);
        const slope = Math.hypot(gradS, gradU);
        if (slope < CLIFF_SPRAY_MIN_SLOPE) continue;

        // Confirm true coastal sea-cliff (water or wet surf shelf within local probe reach).
        const minNeighborH = Math.min(hCenter, hSp, hSm, hUp, hUm);
        if (minNeighborH > 2.0) continue;

        const upS = gradS / slope;
        const upU = gradU / slope;
        // Tangent runs along the cliff face perpendicular to uphill gradient.
        const tangS = -upU;
        const tangU = upS;

        const baseHash = mix64(
          seedKey ^
            (BigInt(cellS) * 0x9e3779b185ebca87n) ^
            (BigInt.asUintN(64, BigInt(cellU)) * 0xc2b2ae3d27d4eb4fn),
        );

        // Steeper sea-cliffs spawn 2 overlapping curtains/bursts; moderate headlands spawn 1.
        const slotCount = slope >= 0.72 ? 2 : 1;
        const steepBoost = smoothstep(CLIFF_SPRAY_MIN_SLOPE, 1.35, slope);

        for (let slot = 0; slot < slotCount && count < maxInstances; slot++) {
          const sh = mix64(baseHash ^ (BigInt(slot + 1) * 0x2545f4914f6cdd1dn));
          const sh2 = mix64(sh ^ 0x94d049bb133111ebn);
          const sh3 = mix64(sh2 ^ 0xbf58476d1ce4e5b9n);

          // Offset mainly along cliff tangent so plumes hug the breaking surf line.
          const alongOff = (u01(sh) - 0.5) * CLIFF_SPRAY_CELL_M * 0.65;
          const acrossOff = (u01(sh2) - 0.5) * 10.0;
          const absS = floorMod(centerS + tangS * alongOff + upS * acrossOff, C);
          const u = centerU + tangU * alongOff + upU * acrossOff;
          if (Math.abs(u) > maxU) continue;
          if (isCliffSprayInOneillWindow(ring, absS)) continue;

          const rHeight = u01(sh3);
          const rWidth = u01(mix64(sh3 ^ 0x4444n));
          // Rising sea-spray curtains & spindrift plumes: 8..42 m tall scaled by cliff steepness.
          const heightM =
            (8.0 + (14.0 + steepBoost * 20.0) * (0.45 + 0.55 * rHeight)) * cylinderScale;
          const widthM = 12.0 + rWidth * 18.0;
          const baseH = Math.max(0.25, Math.min(4.5, hCenter * 0.35 + 0.35));
          const strength = 0.42 + 0.58 * steepBoost * (0.7 + 0.3 * u01(mix64(sh ^ 0x9999n)));

          const dst = scratch.anchors[count];
          if (!dst) break;
          dst.absS = absS;
          dst.u = u;
          dst.baseH = baseH;
          dst.heightM = heightM;
          dst.widthM = widthM;
          dst.upS = upS;
          dst.upU = upU;
          dst.phase = u01(mix64(sh2 ^ 0x3333n));
          dst.strength = clamp01(strength);
          dst.variant = u01(mix64(sh ^ 0x7777n));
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
  scratch.cacheCellS = camCellS;
  scratch.cacheCellU = camCellU;
  scratch.cacheSampler = heightSampler;
  scratch.cacheMaxInstances = maxInstances;
  scratch.wasmGen++;
}

/**
 * Packs visible coastal sea-cliff spray & surf spindrift plume instances into `scratch.packed`
 * with zero per-frame heap allocations (`0` height probes on warm frames).
 *
 * Instance layout (3 × vec4<f32> = 48 B):
 * - `v0 = [dsM, duM, baseHM, heightM]`
 * - `v1 = [upS, upU, widthM, phase]`
 * - `v2 = [strength, variant, distFade, unused]`
 */
export function packCliffSprayInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  maxInstances: number,
  heightSampler: CliffSprayHeightSampler,
  scratch: CliffSprayScratch,
): PackCliffSprayResult {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) {
    scratch.result.visibleCount = 0;
    scratch.result.cacheHit = false;
    return scratch.result;
  }

  const totalCellsS = Math.max(1, Math.floor(C / CLIFF_SPRAY_CELL_M));
  const wrappedCamS = floorMod(camAbsS, C);
  const camCellS = floorMod(Math.floor(wrappedCamS / CLIFF_SPRAY_CELL_M), totalCellsS);
  const camCellU = Math.floor(camU / CLIFF_SPRAY_CELL_M);
  const cappedMax = Math.max(0, Math.min(CLIFF_SPRAY_MAX_INSTANCES, Math.floor(maxInstances)));
  const halfWidthM = ring.widthM * 0.5;
  const ends = ring.ends ?? '';
  const bands = ring.bands ?? 0;

  const cacheHit =
    scratch.cacheValid &&
    scratch.cacheRingSeed === ring.seed &&
    scratch.cacheCircumferenceM === C &&
    scratch.cacheHalfWidthM === halfWidthM &&
    scratch.cacheEnds === ends &&
    scratch.cacheBands === bands &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU &&
    scratch.cacheSampler === heightSampler &&
    scratch.cacheMaxInstances === cappedMax;

  const wasmKernel = getCliffSprayWasmKernel();

  if (!cacheHit) {
    if (wasmKernel !== null) {
      rebuildCliffSprayCacheWasm(
        wasmKernel,
        ring,
        camCellS,
        camCellU,
        totalCellsS,
        halfWidthM,
        cappedMax,
        heightSampler,
        scratch,
      );
    } else {
      rebuildCliffSprayCache(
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
  }

  const out = scratch.packed;
  const maxR2 = CLIFF_SPRAY_MAX_RADIUS_M * CLIFF_SPRAY_MAX_RADIUS_M;

  if (wasmKernel !== null) {
    if (wasmKernel.activeTag !== scratch.wasmTag || wasmKernel.activeGen !== scratch.wasmGen) {
      syncAnchorsToWasm(wasmKernel, scratch);
    }
    const { cfgF64, cfgI32, outPacked } = wasmKernel;
    cfgF64[0] = C;
    cfgF64[4] = wrappedCamS;
    cfgF64[5] = camU;
    cfgF64[6] = CLIFF_SPRAY_MAX_RADIUS_M;
    cfgI32[8] = scratch.anchorCount;
    cfgI32[9] = cappedMax;

    const visible = wasmKernel.packCliffSprayAnchors();
    const totalFloats = visible * CLIFF_SPRAY_INSTANCE_FLOATS;
    if (totalFloats === outPacked.length) {
      out.set(outPacked);
    } else {
      for (let i = 0; i < totalFloats; i++) {
        out[i] = outPacked[i] ?? 0;
      }
    }
    scratch.result.visibleCount = visible;
    scratch.result.cacheHit = cacheHit;
    return scratch.result;
  }

  let visible = 0;
  for (let i = 0; i < scratch.anchorCount && visible < cappedMax; i++) {
    const a = scratch.anchors[i];
    if (!a) break;

    const ds = wrapDeltaS(wrappedCamS, a.absS, C);
    const du = a.u - camU;
    const d2 = ds * ds + du * du;
    if (d2 > maxR2) continue;

    const dist = Math.sqrt(d2);
    const nearFade = smoothstep(3.0, 14.0, dist);
    const farFade =
      1.0 - smoothstep(CLIFF_SPRAY_MAX_RADIUS_M * 0.65, CLIFF_SPRAY_MAX_RADIUS_M, dist);
    const distFade = nearFade * farFade;
    if (distFade <= 0.005) continue;

    const base = visible * CLIFF_SPRAY_INSTANCE_FLOATS;
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = a.baseH;
    out[base + 3] = a.heightM;

    out[base + 4] = a.upS;
    out[base + 5] = a.upU;
    out[base + 6] = a.widthM;
    out[base + 7] = a.phase;

    out[base + 8] = a.strength;
    out[base + 9] = a.variant;
    out[base + 10] = distFade;
    out[base + 11] = 0;

    visible++;
  }

  scratch.result.visibleCount = visible;
  scratch.result.cacheHit = cacheHit;
  return scratch.result;
}
