// Deterministic deep-ocean surfacing whale flukes & sunlit blow-spout mist plumes
// (`?flags=ocean-spouts`, order 288 = PASS_ORDER.water + 8). Zero per-frame heap allocations on
// warm frames (cached per 384 m camera cell; wrap-safe across s = 0 / C via `floorMod`/`wrapDeltaS`),
// strictly excludes dry land, shallow reefs (`bedH > -14 m`), and O'Neill Option B window strips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  getOceanSpoutsWasmKernel,
  OCEAN_SPOUTS_WASM_CAND_F64_STRIDE,
  OCEAN_SPOUTS_WASM_SLOT_F32_STRIDE,
  OCEAN_SPOUTS_WASM_SLOT_F64_STRIDE,
  type OceanSpoutsWasmKernel,
} from './wasm/index.ts';

/** Feature flag gating deep-ocean surfacing whale flukes & sunlit blow-spout mist plumes. */
export const OCEAN_SPOUTS_FLAG = 'ocean-spouts';

/** Pass order (288): cleanly between iceberg-drift (287) and shore-glow (290). */
export const OCEAN_SPOUTS_PASS_ORDER = PASS_ORDER.water + 8;

/** Maximum concurrent instanced quads (2 per active pod: upright spout/fluke + splash ring). */
export const OCEAN_SPOUTS_MAX_INSTANCES = 48;

/** Maximum cached deep-ocean whale pod anchors around the camera. */
export const OCEAN_SPOUTS_MAX_PODS = 32;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const OCEAN_SPOUTS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const OCEAN_SPOUTS_INSTANCE_BYTES = OCEAN_SPOUTS_INSTANCE_FLOATS * 4;

/** Wrap-safe deep-ocean probe cell size (metres). */
export const OCEAN_SPOUTS_CELL_M = 384;

/** Half-width of local cell window around camera (`±5` cells = `~1,920 m` radius). */
export const OCEAN_SPOUTS_CELL_RADIUS = 5;

/** Maximum horizontal radius from camera for visible whale spouts (metres). */
export const OCEAN_SPOUTS_MAX_RADIUS_M = 1920;

/** Deep-ocean seabed ceiling (metres, signed raw bathymetry; requires `bedH <= -14.0 m`). */
export const OCEAN_SPOUTS_MAX_BED_M = -14.0;

/** Above-water camera altitude ceiling (metres) above which pass fast-skips with 0 draws. */
export const OCEAN_SPOUTS_MAX_AGL_M = 950;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const OCEAN_SPOUTS_MIN_AIR_DENSITY = 0.02;

/** Minimum ocean fraction below which pass fast-skips (`dry-world`). */
export const OCEAN_SPOUTS_MIN_OCEAN_FRACTION = 0.01;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const OCEAN_SPOUTS_FROZEN_TIME_S = 26.5;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

export type OceanSpoutsSkipReason =
  | 'none'
  | 'inactive'
  | 'airless'
  | 'wrecked'
  | 'dry-world'
  | 'high-altitude'
  | 'no-deep-water';

export interface OceanSpoutsPassStats {
  lastVisibleCount: number;
  lastActivePods: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastDaylight: number;
  lastSkippedReason: OceanSpoutsSkipReason;
  lastBindGroupRebuilds: number;
}

/** Injectable signed raw bathymetry sampler `(ring, absS, u) -> signedHeightM` (`< 0` underwater). */
export type OceanSpoutsHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default raw bathymetry sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultOceanSpoutsHeightSampler(ring: RingSpec, absS: number, u: number): number {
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

function detIsSpoutInWindow(pairs: number, C: number, absSM: number): boolean {
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const sNorm = detFloorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    detIsOneillWindowStrip(pairs, sNorm) ||
    detIsOneillWindowStrip(pairs, detFloorMod(sNorm - margin, 1)) ||
    detIsOneillWindowStrip(pairs, detFloorMod(sNorm + margin, 1))
  );
}

function detEvaluatePodCyclePhase(
  simTimeS: number,
  cycleLenS: number,
  activeFrac: number,
  phaseOffsetS: number,
): number {
  const len = Math.max(4, cycleLenS);
  const local = detFloorMod(simTimeS + phaseOffsetS, len) / len;
  if (local >= activeFrac) return -1;
  return local / Math.max(0.05, activeFrac);
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let d = detFloorMod(toS - fromS, circumferenceM);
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
 * a transparent O'Neill Option B glass window strip (`bands >= 2`).
 */
export function isSpoutInOneillWindow(ring: RingSpec, absSM: number): boolean {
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
 * Computes smooth `[0, 1]` solar illumination metric (`0` at deep night, `1` in full sun).
 */
export function computeSpoutDaylight(sunVisible: number, sunDirZ: number): number {
  const vis = Number.isFinite(sunVisible) ? clamp01(sunVisible) : 0;
  const elev = Number.isFinite(sunDirZ) ? sunDirZ : -0.2;
  return clamp01(vis * smoothstep(-0.04, 0.34, elev));
}

/**
 * Fast-skip gate evaluated before any deep-ocean bathymetry probes or GPU draws.
 */
export function oceanSpoutsSkipReason(
  ring: RingSpec,
  camHeightM: number,
  enabled = true,
): OceanSpoutsSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const air = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (air <= OCEAN_SPOUTS_MIN_AIR_DENSITY) return 'airless';
  const oceanFrac = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (oceanFrac <= OCEAN_SPOUTS_MIN_OCEAN_FRACTION) return 'dry-world';
  if (!Number.isFinite(camHeightM) || camHeightM > OCEAN_SPOUTS_MAX_AGL_M || camHeightM < -30) {
    return 'high-altitude';
  }
  return 'none';
}

/**
 * Pre-allocated deep-ocean pod anchor cache + GPU instance upload staging buffer (zero per-frame
 * heap allocations on warm frames).
 */
export interface OceanSpoutsScratch {
  readonly podAbsS: Float64Array;
  readonly podU: Float32Array;
  readonly podSpoutHeightM: Float32Array;
  readonly podRingRadiusM: Float32Array;
  readonly podCycleLenS: Float32Array;
  readonly podActiveFrac: Float32Array;
  readonly podPhaseOffsetS: Float32Array;
  readonly podHeadingRad: Float32Array;
  readonly podHueSeed: Float32Array;
  readonly podWindLean: Float32Array;
  readonly podFlukeScale: Float32Array;
  podCount: number;

  cachedRing: RingSpec | null;
  cachedSeed: bigint;
  cachedC: number;
  cachedBands: number;
  cachedEnds: string;
  cachedSampler: OceanSpoutsHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  lastCacheHit: boolean;
  lastProbeCount: number;
  lastActivePods: number;

  readonly instances: Float32Array;
  readonly capacity: number;
}

export function createOceanSpoutsScratch(
  capacity = OCEAN_SPOUTS_MAX_INSTANCES,
): OceanSpoutsScratch {
  const cap = Math.max(2, Math.floor(capacity));
  const maxPods = OCEAN_SPOUTS_MAX_PODS;
  return {
    podAbsS: new Float64Array(maxPods),
    podU: new Float32Array(maxPods),
    podSpoutHeightM: new Float32Array(maxPods),
    podRingRadiusM: new Float32Array(maxPods),
    podCycleLenS: new Float32Array(maxPods),
    podActiveFrac: new Float32Array(maxPods),
    podPhaseOffsetS: new Float32Array(maxPods),
    podHeadingRad: new Float32Array(maxPods),
    podHueSeed: new Float32Array(maxPods),
    podWindLean: new Float32Array(maxPods),
    podFlukeScale: new Float32Array(maxPods),
    podCount: 0,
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
    lastActivePods: 0,
    instances: new Float32Array(cap * OCEAN_SPOUTS_INSTANCE_FLOATS),
    capacity: cap,
  };
}

/**
 * Evaluates normalized surfacing phase `u ∈ [0, 1)` inside the active surfacing window of a
 * pod's `12–22 s` periodic cycle, or returns `-1` when submerged between breaths.
 */
export function evaluatePodCyclePhase(
  simTimeS: number,
  cycleLenS: number,
  activeFrac: number,
  phaseOffsetS: number,
): number {
  const len = Math.max(4, cycleLenS);
  const local = floorMod(simTimeS + phaseOffsetS, len) / len;
  if (local >= activeFrac) return -1;
  return local / Math.max(0.05, activeFrac);
}

const scratchWasmRev = new WeakMap<OceanSpoutsScratch, number>();
let activeWasmScratch: OceanSpoutsScratch | null = null;
let activeWasmRev = 0;

function syncScratchFromWasm(
  kernel: OceanSpoutsWasmKernel,
  scratch: OceanSpoutsScratch,
  podCount: number,
): void {
  const { slotF64, slotF32 } = kernel;
  for (let i = 0; i < podCount; i++) {
    const b64 = i * OCEAN_SPOUTS_WASM_SLOT_F64_STRIDE;
    const b32 = i * OCEAN_SPOUTS_WASM_SLOT_F32_STRIDE;
    scratch.podAbsS[i] = slotF64[b64] ?? 0;
    scratch.podU[i] = slotF32[b32 + 2] ?? 0;
    scratch.podSpoutHeightM[i] = slotF32[b32 + 3] ?? 0;
    scratch.podRingRadiusM[i] = slotF32[b32 + 4] ?? 0;
    scratch.podCycleLenS[i] = slotF32[b32 + 5] ?? 0;
    scratch.podActiveFrac[i] = slotF32[b32 + 6] ?? 0;
    scratch.podPhaseOffsetS[i] = slotF32[b32 + 7] ?? 0;
    scratch.podHeadingRad[i] = slotF32[b32 + 8] ?? 0;
    scratch.podHueSeed[i] = slotF32[b32 + 9] ?? 0;
    scratch.podWindLean[i] = slotF32[b32 + 10] ?? 0;
    scratch.podFlukeScale[i] = slotF32[b32 + 11] ?? 0;
  }
}

function uploadScratchToWasm(kernel: OceanSpoutsWasmKernel, scratch: OceanSpoutsScratch): void {
  const { slotF64, slotF32 } = kernel;
  const podCount = Math.min(scratch.podCount, OCEAN_SPOUTS_MAX_PODS);
  for (let i = 0; i < podCount; i++) {
    const b64 = i * OCEAN_SPOUTS_WASM_SLOT_F64_STRIDE;
    const b32 = i * OCEAN_SPOUTS_WASM_SLOT_F32_STRIDE;
    slotF64[b64] = scratch.podAbsS[i] ?? 0;
    slotF32[b32 + 2] = scratch.podU[i] ?? 0;
    slotF32[b32 + 3] = scratch.podSpoutHeightM[i] ?? 0;
    slotF32[b32 + 4] = scratch.podRingRadiusM[i] ?? 0;
    slotF32[b32 + 5] = scratch.podCycleLenS[i] ?? 0;
    slotF32[b32 + 6] = scratch.podActiveFrac[i] ?? 0;
    slotF32[b32 + 7] = scratch.podPhaseOffsetS[i] ?? 0;
    slotF32[b32 + 8] = scratch.podHeadingRad[i] ?? 0;
    slotF32[b32 + 9] = scratch.podHueSeed[i] ?? 0;
    slotF32[b32 + 10] = scratch.podWindLean[i] ?? 0;
    slotF32[b32 + 11] = scratch.podFlukeScale[i] ?? 0;
  }
}

function packOceanSpoutsImpl(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  simTimeS: number,
  sampler: OceanSpoutsHeightSampler,
  scratch: OceanSpoutsScratch,
  useWasm: boolean,
): number {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (C <= 0) {
    scratch.lastCacheHit = false;
    scratch.lastProbeCount = 0;
    scratch.lastActivePods = 0;
    return 0;
  }

  const totalCellsS = Math.max(1, Math.round(C / OCEAN_SPOUTS_CELL_M));
  const cellStepS = C / totalCellsS;
  const wrappedCamS = detFloorMod(camAbsS, C);
  const centerCellS = Math.floor(wrappedCamS / cellStepS) % totalCellsS;
  const centerCellU = Math.floor(camU / OCEAN_SPOUTS_CELL_M);
  const bands = typeof ring.bands === 'number' ? ring.bands : 0;
  const ends = ring.ends ?? 'rim';

  const cacheHit =
    scratch.cachedRing === ring &&
    scratch.cachedSeed === ring.seed &&
    scratch.cachedC === C &&
    scratch.cachedBands === bands &&
    scratch.cachedEnds === ends &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === centerCellS &&
    scratch.cachedCellU === centerCellU;

  scratch.lastCacheHit = cacheHit;

  const kernel = useWasm ? getOceanSpoutsWasmKernel() : null;

  if (!cacheHit) {
    scratch.cachedRing = ring;
    scratch.cachedSeed = ring.seed;
    scratch.cachedC = C;
    scratch.cachedBands = bands;
    scratch.cachedEnds = ends;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = centerCellS;
    scratch.cachedCellU = centerCellU;

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
    const bandPairs = windowBandPairCount(ring);
    const maxPods = OCEAN_SPOUTS_MAX_PODS;

    if (kernel) {
      const seed64 = typeof ring.seed === 'bigint' ? ring.seed : 0n;
      const seedLo = Number(seed64 & 0xffffffffn) >>> 0;
      const seedHi = Number((seed64 >> 32n) & 0xffffffffn) >>> 0;
      const candCount = kernel.collectSpoutCandidates(
        C,
        halfW,
        totalCellsS,
        cellStepS,
        centerCellS,
        centerCellU,
        seedLo,
        seedHi,
        bandPairs,
      );

      const { candF64, acceptF64 } = kernel;
      let probes = 0;
      let accepted = 0;
      let usedCands = candCount;
      for (let i = 0; i < candCount; i++) {
        const b = i * OCEAN_SPOUTS_WASM_CAND_F64_STRIDE;
        probes++;
        const bedH = sampler(ring, candF64[b] ?? 0, candF64[b + 1] ?? 0);
        if (!Number.isFinite(bedH) || bedH > OCEAN_SPOUTS_MAX_BED_M) {
          acceptF64[i] = 0;
          continue;
        }
        const valid = (candF64[b + 2] ?? 0) > 0.5;
        acceptF64[i] = valid ? 1 : 0;
        if (valid) {
          accepted++;
          if (accepted >= maxPods) {
            usedCands = i + 1;
            break;
          }
        }
      }

      const count = kernel.buildSpoutCache(usedCands, maxPods);
      syncScratchFromWasm(kernel, scratch, count);
      scratch.podCount = count;
      scratch.lastProbeCount = probes;
      const rev = kernel.nextRevision();
      scratchWasmRev.set(scratch, rev);
      activeWasmScratch = scratch;
      activeWasmRev = rev;
    } else {
      const seed = ring.seed;
      const R = OCEAN_SPOUTS_CELL_RADIUS;
      let count = 0;
      let probes = 0;

      for (let du = -R; du <= R && count < maxPods; du++) {
        const cu = centerCellU + du;
        const cellCenterU = (cu + 0.5) * OCEAN_SPOUTS_CELL_M;
        if (halfW > 0 && Math.abs(cellCenterU) > halfW - OCEAN_SPOUTS_CELL_M) continue;

        for (let ds = -R; ds <= R && count < maxPods; ds++) {
          if (ds * ds + du * du > R * R + 2) continue;

          const cs = (((centerCellS + ds) % totalCellsS) + totalCellsS) % totalCellsS;
          const cellCenterS = (cs + 0.5) * cellStepS;

          // Strict O'Neill Option B window-strip exclusion
          if (detIsSpoutInWindow(bandPairs, C, cellCenterS)) continue;

          probes++;
          const bedH = sampler(ring, cellCenterS, cellCenterU);
          if (!Number.isFinite(bedH) || bedH > OCEAN_SPOUTS_MAX_BED_M) {
            continue;
          }

          const cellKey =
            (seed ^
              (BigInt(cs) * 0x517cc1b727220a95n) ^
              (BigInt(cu + 0x40000000) * 0x2545f4914f6cdd1dn)) &
            MASK64;
          const hCell = mix64(cellKey);
          // Natural sparse ocean pod distribution (~55% of deep-water cells host a whale pod)
          if (u01(hCell) > 0.55) continue;

          const h1 = mix64(hCell ^ 0x94d049bb133111ebn);
          const h2 = mix64(h1 ^ 0xbf58476d1ce4e5b9n);
          const h3 = mix64(h2 ^ 0x9e3779b97f4a7c15n);

          const offS = (u01(h1) - 0.5) * cellStepS * 0.72;
          const offU = (u01(h2) - 0.5) * OCEAN_SPOUTS_CELL_M * 0.72;
          const anchorS = detFloorMod(cellCenterS + offS, C);
          if (detIsSpoutInWindow(bandPairs, C, anchorS)) continue;
          const anchorU = cellCenterU + offU;

          const cycleLenS = 12.0 + u01(h3) * 10.0; // 12..22 s periodic breath cycle
          const activeFrac = 0.42 + u01(mix64(h1 ^ 0x11n)) * 0.14; // 42..56% active surfacing window
          const phaseOffsetS = u01(mix64(h2 ^ 0x22n)) * cycleLenS;

          scratch.podAbsS[count] = anchorS;
          scratch.podU[count] = anchorU;
          scratch.podSpoutHeightM[count] = 8.0 + u01(mix64(h3 ^ 0x33n)) * 10.0; // 8..18 m blow spout
          scratch.podRingRadiusM[count] = 12.0 + u01(mix64(h1 ^ 0x44n)) * 12.0; // 12..24 m splash ring
          scratch.podCycleLenS[count] = cycleLenS;
          scratch.podActiveFrac[count] = activeFrac;
          scratch.podPhaseOffsetS[count] = phaseOffsetS;
          scratch.podHeadingRad[count] = u01(mix64(h2 ^ 0x55n)) * Math.PI * 2;
          scratch.podHueSeed[count] = u01(mix64(h3 ^ 0x66n));
          scratch.podWindLean[count] = 0.12 + u01(mix64(h1 ^ 0x77n)) * 0.18;
          scratch.podFlukeScale[count] = 0.85 + u01(mix64(h2 ^ 0x88n)) * 0.35;
          count++;
        }
      }

      scratch.podCount = count;
      scratch.lastProbeCount = probes;
      scratchWasmRev.delete(scratch);
      if (activeWasmScratch === scratch) {
        activeWasmScratch = null;
      }
    }
  } else {
    scratch.lastProbeCount = 0;
    if (
      kernel &&
      (activeWasmScratch !== scratch || scratchWasmRev.get(scratch) !== activeWasmRev)
    ) {
      uploadScratchToWasm(kernel, scratch);
      const rev = kernel.nextRevision();
      scratchWasmRev.set(scratch, rev);
      activeWasmScratch = scratch;
      activeWasmRev = rev;
    }
  }

  const out = scratch.instances;
  const cap = scratch.capacity;

  if (kernel) {
    const visible = kernel.packSpoutFrame(scratch.podCount, wrappedCamS, camU, simTimeS, C, cap);
    const { outF32 } = kernel;
    const nFloats = visible * OCEAN_SPOUTS_INSTANCE_FLOATS;
    for (let i = 0; i < nFloats; i++) {
      out[i] = outF32[i] ?? 0;
    }
    scratch.lastActivePods = visible >> 1;
    return visible;
  }

  const maxR2 = OCEAN_SPOUTS_MAX_RADIUS_M * OCEAN_SPOUTS_MAX_RADIUS_M;
  let visible = 0;
  let activePods = 0;

  for (let i = 0; i < scratch.podCount && visible + 2 <= cap; i++) {
    const cycleLenS = scratch.podCycleLenS[i] ?? 16;
    const activeFrac = scratch.podActiveFrac[i] ?? 0.48;
    const phaseOffS = scratch.podPhaseOffsetS[i] ?? 0;
    const lifeU = detEvaluatePodCyclePhase(simTimeS, cycleLenS, activeFrac, phaseOffS);
    if (lifeU < 0) continue;

    const aS = scratch.podAbsS[i] ?? 0;
    const aU = scratch.podU[i] ?? 0;
    const relS = wrapDeltaS(wrappedCamS, aS, C);
    const relU = aU - camU;
    if (relS * relS + relU * relU > maxR2) continue;

    const spoutH = scratch.podSpoutHeightM[i] ?? 12;
    const ringR = scratch.podRingRadiusM[i] ?? 16;
    const heading = scratch.podHeadingRad[i] ?? 0;
    const hueSeed = scratch.podHueSeed[i] ?? 0.5;
    const windLean = scratch.podWindLean[i] ?? 0.18;
    const flukeScale = scratch.podFlukeScale[i] ?? 1.0;

    // Instance 0: Horizontal expanding pale-turquoise splash & foam ring at water surface (kind = 1)
    let base = visible * OCEAN_SPOUTS_INSTANCE_FLOATS;
    out[base] = relS;
    out[base + 1] = relU;
    out[base + 2] = spoutH;
    out[base + 3] = ringR;
    out[base + 4] = lifeU;
    out[base + 5] = heading;
    out[base + 6] = phaseOffS;
    out[base + 7] = cycleLenS;
    out[base + 8] = 1; // kind: splash ring
    out[base + 9] = hueSeed;
    out[base + 10] = windLean;
    out[base + 11] = flukeScale;
    visible++;

    // Instance 1: Upright V-shaped sunlit blow spout + dark arching surfacing fluke (kind = 0)
    base = visible * OCEAN_SPOUTS_INSTANCE_FLOATS;
    out[base] = relS;
    out[base + 1] = relU;
    out[base + 2] = spoutH;
    out[base + 3] = ringR;
    out[base + 4] = lifeU;
    out[base + 5] = heading;
    out[base + 6] = phaseOffS;
    out[base + 7] = cycleLenS;
    out[base + 8] = 0; // kind: upright spout & fluke
    out[base + 9] = hueSeed;
    out[base + 10] = windLean;
    out[base + 11] = flukeScale;
    visible++;
    activePods++;
  }

  scratch.lastActivePods = activePods;
  return visible;
}

/**
 * Pure TypeScript reference and fallback implementation of `packOceanSpoutsInto` used when
 * WebAssembly is unavailable and for direct 0-ULP parity testing against the WAT kernel.
 */
export function packOceanSpoutsIntoTs(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  simTimeS: number,
  sampler: OceanSpoutsHeightSampler,
  scratch: OceanSpoutsScratch,
): number {
  return packOceanSpoutsImpl(ring, camAbsS, camU, simTimeS, sampler, scratch, false);
}

/**
 * Populates `scratch.instances` for all currently surfacing deep-ocean pods around the camera
 * with zero heap allocations. Warm frames staying within the same `384 m` cell perform `0`
 * bathymetry probes. Uses the zero-import static-memory WASM kernel when available and falls
 * back to the exact TS reference implementation otherwise.
 */
export function packOceanSpoutsInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  simTimeS: number,
  sampler: OceanSpoutsHeightSampler,
  scratch: OceanSpoutsScratch,
): number {
  return packOceanSpoutsImpl(ring, camAbsS, camU, simTimeS, sampler, scratch, true);
}
