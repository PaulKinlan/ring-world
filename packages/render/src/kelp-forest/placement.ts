// Deterministic shallow-coast swaying giant kelp fronds & underwater canopy placement
// (`?flags=kelp-forest`, order 282 = PASS_ORDER.water + 2).
// Wrap-safe 32 m coastal-shelf grid with warm-frame 0-probe per-cell cache, injectable signed
// bathymetry sampler (`bedH in [-14.0 m, -2.0 m]`), strict O'Neill Option B window-strip
// exclusion, and zero per-frame heap allocations.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import { getKelpForestWasmKernel, type KelpForestWasmKernel } from './wasm/index.ts';

/** Feature flag gating shallow-coast swaying giant kelp forests (`?flags=kelp-forest`). */
export const KELP_FOREST_FLAG = 'kelp-forest';

/**
 * Pass order: unused slot `PASS_ORDER.water + 2 = 282` (cleanly between `water` `280` and
 * `water-caustics` `283` / `coastal-surf` `284` / `reef-shoals` `285`).
 */
export const KELP_FOREST_PASS_ORDER = PASS_ORDER.water + 2; // 282

/** Wrap-safe coastal-shelf probe cell spacing (metres). */
export const KELP_FOREST_CELL_M = 32;
/** Search radius in grid cells (`±7` cells ≈ `224 m` around camera). */
export const KELP_FOREST_GRID_RADIUS = 7;
/** Maximum kelp frond clusters rendered in 1 single instanced draw call. */
export const KELP_FOREST_MAX_CLUSTERS = 96;
/** 2 crossed 6-segment swaying kelp frond ribbons (72 verts) + 1 subsurface canopy mat quad (6 verts) = 78 verts. */
export const KELP_FOREST_SEGMENTS = 6;
export const KELP_FOREST_VERTS_PER_INSTANCE = 2 * KELP_FOREST_SEGMENTS * 6 + 6; // 78
/** 3 x vec4<f32> = 48 bytes per packed kelp cluster instance. */
export const KELP_FOREST_INSTANCE_FLOATS = 12;
export const KELP_FOREST_INSTANCE_BYTES = KELP_FOREST_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const KELP_FOREST_UNIFORM_FLOATS = 16;
export const KELP_FOREST_UNIFORM_BYTES = KELP_FOREST_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density below which no liquid-ocean kelp forest can survive. */
export const KELP_FOREST_MIN_DENSITY = 0.02;
/** Minimum ocean fraction below which the ring is treated as a dry world (`0` draws). */
export const KELP_FOREST_MIN_OCEAN_FRACTION = 0.01;
/** Camera altitude ceiling (metres AGL above sea level) beyond which kelp skips with 0 draws. */
export const KELP_FOREST_MAX_CAM_H_M = 280;
/** Coastal seabed depth band `[minBedH, maxBedH]` (metres) supporting giant kelp beds. */
export const KELP_FOREST_MIN_BED_H_M = -14.0;
export const KELP_FOREST_MAX_BED_H_M = -2.0;
/** Subsurface canopy crown elevation beneath the water surface (metres). */
export const KELP_FOREST_CANOPY_Z_M = -0.25;

export type KelpForestSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'dry-world'
  | 'high-altitude'
  | 'no-kelp'
  | 'zero-viewport';

export interface KelpForestPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: KelpForestSkipReason;
  usedF16: boolean;
  cacheHit: boolean;
  probesThisFrame: number;
}

/** Injectable signed bathymetry height sampler (`< 0` underwater, `>= 0` dry land). */
export type KelpHeightSampler = (ring: RingSpec, absSCoord: number, uM: number) => number;

/** Default signed bathymetry sampler backed by `@arcward/render`'s synthetic heightfield. */
export function defaultKelpHeightSampler(ring: RingSpec, absSCoord: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(absSCoord, circM) : absSCoord;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = (h ^ (salt >>> 0)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0xbb67ae85;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` (including canopy radius plus a `1.5%` angular safety margin)
 * overlaps a transparent glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * `bands >= 2`). Always `false` on open rings and Option A continuous cylinders.
 */
export function isKelpInOneillWindow(
  ring: RingSpec,
  absSCoord: number,
  canopyRadiusM = 6,
): boolean {
  if (!isCappedCylinder(ring)) return false;
  const bands = ring.bands;
  if (typeof bands !== 'number' || !Number.isFinite(bands) || bands < 2) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const marginNorm = 0.015 + Math.max(0, canopyRadiusM * 1.5) / circM;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - marginNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm + marginNorm)) return true;
  return false;
}

/**
 * Fast-skip gate guaranteeing `0` GPU work on airless worlds (`density <= 0.02`), wrecked
 * habitats, dry worlds (`oceanFraction <= 0.01`), high-altitude flight (`h > 280 m`), or inactive state.
 */
export function kelpForestSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  active = true,
): KelpForestSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= KELP_FOREST_MIN_DENSITY) return 'vacuum';
  const oceanFrac = ring.oceanFraction ?? 0;
  if (!Number.isFinite(oceanFrac) || oceanFrac <= KELP_FOREST_MIN_OCEAN_FRACTION) {
    return 'dry-world';
  }
  if (Number.isFinite(camH) && camH > KELP_FOREST_MAX_CAM_H_M) {
    return 'high-altitude';
  }
  return 'ok';
}

interface CachedKelpSlot {
  worldAbsS: number;
  worldU: number;
  bedH: number;
  topZ: number;
  canopyRadiusM: number;
  frondHalfWidthM: number;
  yawRad: number;
  phase01: number;
  swayAmpM: number;
  amberTint: number;
}

let nextKelpForestWasmTag = 1;

/** Reusable zero-allocation per-cell cache eliminating bathymetry probes on warm frames. */
export class KelpForestCellCache {
  ring: RingSpec | null = null;
  sampler: KelpHeightSampler | null = null;
  camCellS = Number.NaN;
  camCellU = Number.NaN;
  spawnChance = -1;
  count = 0;
  readonly wasmTag = nextKelpForestWasmTag++;
  wasmGen = 0;
  readonly slots: CachedKelpSlot[];

  constructor() {
    this.slots = Array.from({ length: KELP_FOREST_MAX_CLUSTERS }, () => ({
      worldAbsS: 0,
      worldU: 0,
      bedH: -6,
      topZ: KELP_FOREST_CANOPY_Z_M,
      canopyRadiusM: 4,
      frondHalfWidthM: 1.4,
      yawRad: 0,
      phase01: 0,
      swayAmpM: 1,
      amberTint: 0.5,
    }));
  }

  invalidate(): void {
    this.ring = null;
    this.sampler = null;
    this.camCellS = Number.NaN;
    this.camCellU = Number.NaN;
    this.spawnChance = -1;
    this.count = 0;
    this.wasmGen++;
  }
}

function syncKelpSlotsFromWasm(
  kernel: KelpForestWasmKernel,
  cache: KelpForestCellCache,
  count: number,
): void {
  const {
    slotAbsS,
    slotU,
    slotBedH,
    slotTopZ,
    slotCanopyR,
    slotFrondHW,
    slotYaw,
    slotPhase,
    slotSwayAmp,
    slotAmber,
  } = kernel;
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    slot.worldAbsS = slotAbsS[i] ?? 0;
    slot.worldU = slotU[i] ?? 0;
    slot.bedH = slotBedH[i] ?? -6;
    slot.topZ = slotTopZ[i] ?? KELP_FOREST_CANOPY_Z_M;
    slot.canopyRadiusM = slotCanopyR[i] ?? 4;
    slot.frondHalfWidthM = slotFrondHW[i] ?? 1.4;
    slot.yawRad = slotYaw[i] ?? 0;
    slot.phase01 = slotPhase[i] ?? 0;
    slot.swayAmpM = slotSwayAmp[i] ?? 1;
    slot.amberTint = slotAmber[i] ?? 0.5;
  }
}

function syncKelpSlotsToWasm(kernel: KelpForestWasmKernel, cache: KelpForestCellCache): void {
  const {
    slotAbsS,
    slotU,
    slotBedH,
    slotTopZ,
    slotCanopyR,
    slotFrondHW,
    slotYaw,
    slotPhase,
    slotSwayAmp,
    slotAmber,
  } = kernel;
  const count = Math.min(cache.count, KELP_FOREST_MAX_CLUSTERS);
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    slotAbsS[i] = slot.worldAbsS;
    slotU[i] = slot.worldU;
    slotBedH[i] = slot.bedH;
    slotTopZ[i] = slot.topZ;
    slotCanopyR[i] = slot.canopyRadiusM;
    slotFrondHW[i] = slot.frondHalfWidthM;
    slotYaw[i] = slot.yawRad;
    slotPhase[i] = slot.phase01;
    slotSwayAmp[i] = slot.swayAmpM;
    slotAmber[i] = slot.amberTint;
  }
  kernel.activeTag = cache.wasmTag;
  kernel.activeGen = cache.wasmGen;
}

export interface PackKelpForestOptions {
  /** Override per-cell kelp cluster spawn probability in `[0.05, 0.98]`. */
  readonly spawnChance?: number;
}

export interface PackKelpForestResult {
  count: number;
  cacheHit: boolean;
  probes: number;
}

/**
 * Deterministically packs up to `KELP_FOREST_MAX_CLUSTERS` swaying giant kelp frond clusters &
 * subsurface canopy mats around `view` into `out` (zero per-frame heap allocations; exact `0`
 * bathymetry probes on warm cache hits).
 */
export function packKelpForestInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: KelpHeightSampler,
  cache: KelpForestCellCache,
  out: Float32Array,
  resultOut: PackKelpForestResult,
  opts: PackKelpForestOptions = {},
): number {
  resultOut.count = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  const maxOut = Math.min(
    KELP_FOREST_MAX_CLUSTERS,
    Math.floor(out.length / KELP_FOREST_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || kelpForestSkipReason(ring, view.h, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  if (!Number.isFinite(circM) || circM <= 0 || !Number.isFinite(widthM) || widthM <= 0) {
    return 0;
  }

  const cellsAround = Math.max(16, Math.round(circM / KELP_FOREST_CELL_M));
  const cellS = circM / cellsAround;
  const cellU = KELP_FOREST_CELL_M;

  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const spawnChance = clamp(opts.spawnChance ?? 0.68, 0.05, 0.98);

  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  const wasmKernel = getKelpForestWasmKernel();
  let probes = 0;
  if (!hit) {
    const seed = seedLow32(ring);
    const halfW = widthM * 0.5;
    const uLimit = isCappedCylinder(ring) ? halfW * 0.84 : halfW * 0.94;
    const radiusCells = Math.min(KELP_FOREST_GRID_RADIUS, Math.floor(cellsAround * 0.5));
    let count = 0;

    if (wasmKernel !== null) {
      const bands = ring.bands;
      const winPairs =
        isCappedCylinder(ring) && typeof bands === 'number' && Number.isFinite(bands) && bands >= 2
          ? windowBandPairCount(ring)
          : 0;
      const { cfgF64, cfgI32, candS, candU, pickIdx, pickBedH } = wasmKernel;
      cfgF64[0] = circM;
      cfgF64[1] = cellS;
      cfgF64[2] = cellU;
      cfgF64[3] = uLimit;
      cfgF64[4] = spawnChance;
      cfgI32[0] = camCellS;
      cfgI32[1] = camCellU;
      cfgI32[2] = cellsAround;
      cfgI32[3] = radiusCells;
      cfgI32[4] = seed | 0;
      cfgI32[5] = winPairs;

      const candCount = wasmKernel.prepKelpCandidates();
      for (let k = 0; k < candCount && count < maxOut; k++) {
        const bedH = sampler(ring, candS[k] ?? 0, candU[k] ?? 0);
        probes++;
        if (
          !Number.isFinite(bedH) ||
          bedH < KELP_FOREST_MIN_BED_H_M ||
          bedH > KELP_FOREST_MAX_BED_H_M
        ) {
          continue;
        }
        pickIdx[count] = k;
        pickBedH[count] = bedH;
        count++;
      }

      wasmKernel.buildKelpSlots(count);
      syncKelpSlotsFromWasm(wasmKernel, cache, count);
      cache.ring = ring;
      cache.sampler = sampler;
      cache.camCellS = camCellS;
      cache.camCellU = camCellU;
      cache.spawnChance = spawnChance;
      cache.count = count;
      cache.wasmGen++;
      wasmKernel.activeTag = cache.wasmTag;
      wasmKernel.activeGen = cache.wasmGen;
    } else {
      for (let ringIdx = 0; ringIdx <= radiusCells && count < maxOut; ringIdx++) {
        for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
          for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
            if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
              continue;
            }

            const cS = floorMod(camCellS + dsCell, cellsAround);
            const cU = camCellU + duCell;
            const h0 = hashU32(seed ^ 0x5be0cd19, cS, cU);
            if (hashUnit(h0) > spawnChance) continue;

            const h1 = hashU32(seed ^ 0x1f83d9ab, cS * 19 + 7, cU * 37 + 11);
            const h2 = hashU32(seed ^ 0x9b05688c, cS * 29 + 5, cU * 17 + 13);

            const jitterS = (0.12 + 0.76 * hashUnit(mixHashU32(h0, 0x9e3779b1))) * cellS;
            const jitterU = (0.12 + 0.76 * hashUnit(mixHashU32(h0, 0x85ebca77))) * cellU;
            const worldAbsS = floorMod(cS * cellS + jitterS, circM);
            const worldU = cU * cellU + jitterU;

            if (Math.abs(worldU) > uLimit) continue;

            const canopyRadiusM = 3.2 + hashUnit(h1) * 4.4; // 3.2..7.6 m subsurface canopy mat
            if (isKelpInOneillWindow(ring, worldAbsS, canopyRadiusM)) continue;

            const bedH = sampler(ring, worldAbsS, worldU);
            probes++;
            if (
              !Number.isFinite(bedH) ||
              bedH < KELP_FOREST_MIN_BED_H_M ||
              bedH > KELP_FOREST_MAX_BED_H_M
            ) {
              continue;
            }

            const slot = cache.slots[count];
            if (!slot) break;
            slot.worldAbsS = worldAbsS;
            slot.worldU = worldU;
            slot.bedH = bedH;
            // Fronds rise toward -0.25 m beneath water surface (deeper beds peak slightly lower).
            slot.topZ = Math.min(
              KELP_FOREST_CANOPY_Z_M,
              KELP_FOREST_CANOPY_Z_M - hashUnit(mixHashU32(h1, 0xc2b2ae3d)) * 0.45,
            );
            slot.canopyRadiusM = canopyRadiusM;
            slot.frondHalfWidthM = 1.1 + hashUnit(mixHashU32(h1, 0x27d4eb2f)) * 1.3;
            slot.yawRad = hashUnit(h2) * Math.PI * 2;
            slot.phase01 = hashUnit(mixHashU32(h2, 0x165667b1));
            slot.swayAmpM = 0.8 + hashUnit(mixHashU32(h2, 0x94d049bb)) * 1.4;
            slot.amberTint = hashUnit(mixHashU32(h0, 0xbf58476d));
            count++;
          }
        }
      }

      cache.ring = ring;
      cache.sampler = sampler;
      cache.camCellS = camCellS;
      cache.camCellU = camCellU;
      cache.spawnChance = spawnChance;
      cache.count = count;
      cache.wasmGen++;
    }
  }

  let count = 0;
  if (wasmKernel !== null && cache.count > 0) {
    if (wasmKernel.activeTag !== cache.wasmTag || wasmKernel.activeGen !== cache.wasmGen) {
      syncKelpSlotsToWasm(wasmKernel, cache);
    }
    const { cfgF64, cfgI32, outPacked } = wasmKernel;
    cfgF64[0] = circM;
    cfgF64[5] = camAbsS;
    cfgF64[6] = camU;
    cfgI32[7] = cache.count;
    cfgI32[8] = maxOut;

    count = wasmKernel.packKelpInstances();
    const totalFloats = count * KELP_FOREST_INSTANCE_FLOATS;
    if (totalFloats === outPacked.length) {
      out.set(outPacked);
    } else {
      for (let i = 0; i < totalFloats; i++) {
        out[i] = outPacked[i] ?? 0;
      }
    }
  } else {
    count = Math.min(cache.count, maxOut);
    for (let i = 0; i < count; i++) {
      const slot = cache.slots[i];
      if (!slot) break;
      const o = i * KELP_FOREST_INSTANCE_FLOATS;
      // posAndDepth: (ds, du, bedH, topZ)
      out[o] = wrapDeltaS(slot.worldAbsS, camAbsS, circM);
      out[o + 1] = slot.worldU - camU;
      out[o + 2] = slot.bedH;
      out[o + 3] = slot.topZ;
      // sizeAndYaw: (canopyRadiusM, frondHalfWidthM, yawRad, phase01)
      out[o + 4] = slot.canopyRadiusM;
      out[o + 5] = slot.frondHalfWidthM;
      out[o + 6] = slot.yawRad;
      out[o + 7] = slot.phase01;
      // swayAndTint: (swayAmpM, amberTint, 0, 0)
      out[o + 8] = slot.swayAmpM;
      out[o + 9] = slot.amberTint;
      out[o + 10] = 0;
      out[o + 11] = 0;
    }
  }

  resultOut.count = count;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return count;
}
