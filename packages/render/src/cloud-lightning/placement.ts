// Deterministic wrap-safe mesoscale thunderhead cell placement & zero-allocation packing for
// Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination (`?flags=cloud-lightning`,
// order 426 = PASS_ORDER.clouds + 116).
//
// WCAG 2.3.1 safety guarantees:
// - Strictly slow, soft breathing/swelling modulation (`<= 0.35 Hz`, NEVER rapid strobe flashes).
// - WCAG-calm additive HDR cap (`<= 0.34`).
// - Exact `0`-byte buffer freeze when `reducedMotion === true` (serene static storm-cloud glow).
// - Adapts ceiling altitude cleanly on closed O'Neill cylinders (`<= 0.55 * R`) and strictly
//   excludes O'Neill Option B glass window strips (both even `6` and odd `3` bands).
// - Strict `0`-draw skips on `vacuum` (`<= 0.02`), `wrecked`, `inactive`, `zero-viewport`,
//   and `clear-arid` desert midday / zero-storm frames.
import { absS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  CL_F32_ANVIL_BIAS,
  CL_F32_CENTER_ALT,
  CL_F32_FREQ_HZ,
  CL_F32_HALF_H,
  CL_F32_HALF_W,
  CL_F32_INTENSITY,
  CL_F32_LOBE_SKEW,
  CL_F32_PHASE_RAD,
  CL_F32_WARM_MIX,
  CL_F64_CAM_S,
  CL_F64_CAM_U,
  CL_F64_CEILING_ALT_M,
  CL_F64_CELL_M,
  CL_F64_CIRC_M,
  CL_F64_HALF_WIDTH_LIMIT,
  CL_F64_MAX_DIST2,
  CL_F64_MIN_DIST2,
  CL_F64_RADIUS_M,
  CL_F64_SPAWN_THRESH,
  CL_I32_CAM_CELL_S,
  CL_I32_CAM_CELL_U,
  CL_I32_CAPPED,
  CL_I32_CELLS_AROUND,
  CL_I32_CELLS_SCANNED,
  CL_I32_MAX_CELLS,
  CL_I32_PAIRS,
  CL_I32_SEED_LO,
  type CloudLightningWasmViews,
  createCloudLightningWasmViews,
  isCloudLightningTsFallbackForced,
} from './wasm/runtime.ts';

/** Feature flag gating distant thunderhead intra-cloud sheet glow (`?flags=cloud-lightning`). */
export const CLOUD_LIGHTNING_FLAG = 'cloud-lightning';

/**
 * Unused pass order: `PASS_ORDER.clouds + 116` (`426`), after `clouds` / `flycycle-slalom-gates` (`422`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const CLOUD_LIGHTNING_PASS_ORDER = PASS_ORDER.clouds + 116; // 426

/** WCAG 2.3.1 strict upper bound on intra-cloud breathing/swell frequency (Hz, << 3 Hz flash limit). */
export const CLOUD_LIGHTNING_MAX_FREQ_HZ = 0.35;
/** Minimum gentle thunderhead swell frequency (Hz). */
export const CLOUD_LIGHTNING_MIN_FREQ_HZ = 0.1;
/** WCAG-calm additive HDR luminance ceiling per channel. */
export const CLOUD_LIGHTNING_HDR_CAP = 0.34;
/** Frozen animation phase timestamp (seconds) under `reducedMotion` for serene static glow. */
export const CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S = 18.0;

/** Minimum atmospheric density below which no convective thunderheads can form. */
export const CLOUD_LIGHTNING_MIN_AIR_DENSITY = 0.02;
/** Maximum cloud-anvil top altitude as a fraction of cylinder radius `R` on closed O'Neill habitats. */
export const CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC = 0.55;

/** Nominal mesoscale storm-cell spacing (metres) on open rings. */
export const CLOUD_LIGHTNING_CELL_M = 2800;
/** Concentric outward shell count around camera cell (`±5` cells = `±14,000 m` horizon span). */
export const CLOUD_LIGHTNING_GRID_RADIUS = 5;
/** Minimum horizontal clearance from camera (metres) on open rings so thunderheads stay distant. */
export const CLOUD_LIGHTNING_MIN_DIST_M = 1400;
/** Maximum horizontal visibility range (metres) on open rings. */
export const CLOUD_LIGHTNING_MAX_DIST_M = CLOUD_LIGHTNING_CELL_M * CLOUD_LIGHTNING_GRID_RADIUS; // 14,000 m

/** Maximum visible thunderhead anvil cells packed in 1 instanced draw (`draw(6, visible)`). */
export const CLOUD_LIGHTNING_MAX_CELLS = 32;
/** Reduced instance cap on `low` quality preset. */
export const CLOUD_LIGHTNING_LOW_MAX_CELLS = 16;

/** Uniform block: 4 x vec4<f32> = 64 bytes. */
export const CLOUD_LIGHTNING_UNIFORM_FLOATS = 16;
export const CLOUD_LIGHTNING_UNIFORM_BYTES = CLOUD_LIGHTNING_UNIFORM_FLOATS * 4;
/** Per-cell storage struct: 3 x vec4<f32> = 48 bytes. */
export const CLOUD_LIGHTNING_INSTANCE_FLOATS = 12;
export const CLOUD_LIGHTNING_INSTANCE_BYTES = CLOUD_LIGHTNING_INSTANCE_FLOATS * 4;
export const CLOUD_LIGHTNING_STORAGE_FLOATS =
  CLOUD_LIGHTNING_MAX_CELLS * CLOUD_LIGHTNING_INSTANCE_FLOATS;
export const CLOUD_LIGHTNING_STORAGE_BYTES = CLOUD_LIGHTNING_STORAGE_FLOATS * 4;

export type CloudLightningSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'clear-arid'
  | 'no-cells';

export interface CloudLightningViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CloudLightningDebugOverride {
  /** Override storm activity `[0, 1]` (0 forces clear sky, 1 forces lively thunderhead deck). */
  readonly stormActivity?: number | null;
  /** Override cloud deck coverage `[0, 1]`. */
  readonly cloudCover?: number | null;
  /** Override sky ambient brightness `[0, 1]` (0 = deep night, 1 = bright noon). */
  readonly skyLight?: number | null;
  /** Override direct sun visibility `[0, 1]` (0 = night/eclipse, 1 = unobstructed sun). */
  readonly sunVisible?: number | null;
  /** Override global glow scale `[0, 1.5]` (still clamped to `CLOUD_LIGHTNING_HDR_CAP`). */
  readonly glowGain?: number | null;
}

export interface CachedThunderheadCell {
  worldS: number;
  worldU: number;
  centerAltM: number;
  halfHeightM: number;
  halfWidthM: number;
  warmMix: number;
  freqHz: number;
  phaseRad: number;
  intensity: number;
  anvilBias: number;
  lobeSkew: number;
}

export interface CloudLightningScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly cells: CachedThunderheadCell[];
  readonly cellDist2: Float64Array;
  readonly wasmViews: CloudLightningWasmViews;
  cellCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedRingEnds: string;
  cachedCellS: number;
  cachedCellU: number;
  cachedMaxCells: number;
  cachedStormBucket: number;
  hasCache: boolean;
}

export interface CloudLightningPackResult {
  skip: boolean;
  reason: CloudLightningSkipReason;
  cellCount: number;
  cacheHit: boolean;
  cellsScanned: number;
  stormActivity: number;
  visibilityGain: number;
  ceilingAltM: number;
}

const TWO_PI = Math.PI * 2;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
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
  let x = Math.imul((h ^ salt) >>> 0, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function ringSeedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x517cc1b7;
}

function ringSeedBigInt(ring: RingSpec): bigint {
  const s = ring.seed;
  if (typeof s === 'bigint') return s;
  if (typeof s === 'number' && Number.isFinite(s)) return BigInt(Math.trunc(s));
  return 0n;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

function syncCellsPool(
  cells: CachedThunderheadCell[],
  v: CloudLightningWasmViews,
  count: number,
): void {
  const worldS = v.cellWorldS;
  const worldU = v.cellWorldU;
  const props = v.cellProps;
  for (let i = 0; i < count; i++) {
    const cell = cells[i];
    if (!cell) break;
    const pOff = i * CLOUD_LIGHTNING_INSTANCE_FLOATS;
    cell.worldS = worldS[i] ?? 0;
    cell.worldU = worldU[i] ?? 0;
    cell.centerAltM = props[pOff + CL_F32_CENTER_ALT] ?? 0;
    cell.halfHeightM = props[pOff + CL_F32_HALF_H] ?? 0;
    cell.halfWidthM = props[pOff + CL_F32_HALF_W] ?? 0;
    cell.warmMix = props[pOff + CL_F32_WARM_MIX] ?? 0;
    cell.freqHz = props[pOff + CL_F32_FREQ_HZ] ?? 0;
    cell.phaseRad = props[pOff + CL_F32_PHASE_RAD] ?? 0;
    cell.intensity = props[pOff + CL_F32_INTENSITY] ?? 0;
    cell.anvilBias = props[pOff + CL_F32_ANVIL_BIAS] ?? 0;
    cell.lobeSkew = props[pOff + CL_F32_LOBE_SKEW] ?? 0;
  }
}

/** Allocates reusable zero-allocation scratch buffers for `CloudLightningPass`. */
export function createCloudLightningScratch(): CloudLightningScratch {
  const wasmViews = createCloudLightningWasmViews();
  const cells: CachedThunderheadCell[] = [];
  for (let i = 0; i < CLOUD_LIGHTNING_MAX_CELLS; i++) {
    cells.push({
      worldS: 0,
      worldU: 0,
      centerAltM: 0,
      halfHeightM: 0,
      halfWidthM: 0,
      warmMix: 0,
      freqHz: 0,
      phaseRad: 0,
      intensity: 0,
      anvilBias: 0,
      lobeSkew: 0,
    });
  }
  return {
    uniforms: wasmViews.uniforms,
    instances: wasmViews.instances,
    light: createLightSample(),
    cells,
    cellDist2: wasmViews.cellDist2,
    wasmViews,
    cellCount: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedRingEnds: '',
    cachedCellS: 0,
    cachedCellU: 0,
    cachedMaxCells: 0,
    cachedStormBucket: -1,
    hasCache: false,
  };
}

/**
 * Returns `true` when `worldS` (or its lateral half-width + 1.5% angular safety margin) lies inside
 * a glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`, `bands >= 2`,
 * supporting both even `6` and odd `3` strip counts). Always `false` on open rings and Option A
 * continuous habitats.
 */
export function isCloudLightningInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>,
  worldS: number,
  halfWidthM = 0,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const sNorm = floorMod(worldS / circM, 1);
  const lateralNorm = Math.max(0, halfWidthM) / circM;
  const marginNorm = lateralNorm + 0.015 / (2 * pairs);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, sNorm - marginNorm) ||
    isOneillWindowStrip(ring, sNorm + marginNorm)
  );
}

/**
 * Computes the safe thunderhead cloud-anvil ceiling altitude (metres).
 * On closed O'Neill cylinders, strictly caps at `<= 0.55 * radiusM` so storm anvils never collide
 * with the opposing floor or axial light tube.
 */
export function cloudLightningCeilingM(ring: Pick<RingSpec, 'ends' | 'radiusM'>): number {
  if (!isCappedCylinder(ring)) return 4200;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3200;
  return Math.min(3600, radiusM * CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC);
}

/**
 * Evaluates deterministic storm/cloud-deck propensity `[0, 1]` from `RingSpec` data (never
 * switching on `ringClass`, per `2026-12-08-open-ring-classes`).
 */
export function computeCloudLightningStormActivity(
  ring: RingSpec,
  override: CloudLightningDebugOverride | null = null,
): number {
  if (
    override?.stormActivity !== undefined &&
    override.stormActivity !== null &&
    Number.isFinite(override.stormActivity)
  ) {
    return clamp01(override.stormActivity);
  }

  const ocean = clamp01(ring.oceanFraction);
  const haze = clamp01(ring.atmosphere.haze);
  const density = clamp(ring.atmosphere.density, 0, 2.5);
  const densityFactor = smoothstep(CLOUD_LIGHTNING_MIN_AIR_DENSITY, 0.35, density);

  const moisture = clamp01(smoothstep(0.05, 0.48, ocean) * 0.78 + haze * 0.42);
  const defaultCloudCover = clamp01(0.14 + 0.58 * moisture + 0.24 * haze);
  const cloudCover =
    override?.cloudCover !== undefined &&
    override.cloudCover !== null &&
    Number.isFinite(override.cloudCover)
      ? clamp01(override.cloudCover)
      : defaultCloudCover;

  // Generator profile hint (open string): arid desert or glacial icecap presets suppress storm decks,
  // while volcanic/oceanic habitats boost convective anvil energy.
  const gen = typeof ring.generator === 'string' ? ring.generator.toLowerCase() : '';
  let genScale = 1.0;
  if (gen.includes('desert') || gen.includes('arid') || gen.includes('dune')) {
    genScale = 0.22;
  } else if (gen.includes('glacial') || gen.includes('icecap')) {
    genScale = 0.35;
  } else if (gen.includes('volcanic') || gen.includes('storm') || gen.includes('ocean')) {
    genScale = 1.18;
  }

  // Bone-dry clear rings (very low ocean + very low haze) stay storm-free unless cloudCover override.
  const aridFactor = ocean <= 0.05 && haze <= 0.08 && override?.cloudCover == null ? 0.0 : 1.0;

  return clamp01(cloudCover * (0.28 + 0.72 * moisture) * densityFactor * genScale * aridFactor);
}

/**
 * Evaluates thunderhead visibility gain `[0, 1]` from storm activity and dusk/night lighting.
 * Maximally luminous at night/dusk/eclipse; soft during stormy daylight; returns `0` under
 * clear-arid midday skies so the pass skips with 0 GPU work.
 */
export function computeCloudLightningVisibility(
  stormActivity: number,
  skyLight: number,
  sunVisible: number,
): number {
  const storm = clamp01(stormActivity);
  if (storm <= 0.04) return 0;

  const sky = clamp01(skyLight);
  const sun = clamp01(sunVisible);
  // Dusk & night boost: intra-cloud sheet lightning shines dramatically against dark cloud decks.
  const nightFactor = 1.0 - smoothstep(0.12, 0.85, sky * (0.45 + 0.55 * sun));
  const duskBoost = 0.26 + 0.74 * nightFactor;

  // Bright clear midday with weak storm deck suppresses lightning cleanly to zero.
  if (sun > 0.65 && sky > 0.65 && storm < 0.22) {
    return 0;
  }

  return clamp01(storm * duskBoost);
}

/** Pure static skip check independent of cell geometry. */
export function cloudLightningStaticSkipReason(
  ring: RingSpec | null,
  active: boolean,
  width: number,
  height: number,
): CloudLightningSkipReason {
  if (!ring) return 'uninitialized';
  if (!active) return 'inactive';
  if (!(width > 0 && height > 0)) return 'zero-viewport';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density;
  if (!Number.isFinite(density) || density <= CLOUD_LIGHTNING_MIN_AIR_DENSITY) {
    return 'vacuum';
  }
  return 'ok';
}

function rebuildStormGridTs(ring: RingSpec, v: CloudLightningWasmViews): number {
  const iv = v.cfgI32;
  const fv = v.cfgF64;
  const cellsAround = iv[CL_I32_CELLS_AROUND] ?? 1;
  const camCellS = iv[CL_I32_CAM_CELL_S] ?? 0;
  const camCellU = iv[CL_I32_CAM_CELL_U] ?? 0;
  const seedLo = (iv[CL_I32_SEED_LO] ?? 0) >>> 0;
  const maxCells = iv[CL_I32_MAX_CELLS] ?? 0;
  const capped = (iv[CL_I32_CAPPED] ?? 0) !== 0;

  const cellM = fv[CL_F64_CELL_M] ?? 2800;
  const circM = fv[CL_F64_CIRC_M] ?? 1;
  const halfWidthLimit = fv[CL_F64_HALF_WIDTH_LIMIT] ?? 0;
  const spawnThreshold = fv[CL_F64_SPAWN_THRESH] ?? 0.5;
  const camS = fv[CL_F64_CAM_S] ?? 0;
  const camU = fv[CL_F64_CAM_U] ?? 0;
  const minDist2 = fv[CL_F64_MIN_DIST2] ?? 0;
  const maxDist2 = fv[CL_F64_MAX_DIST2] ?? 0;
  const radiusM = fv[CL_F64_RADIUS_M] ?? 3200;
  const ceilingAltM = fv[CL_F64_CEILING_ALT_M] ?? 4200;

  let cellsScanned = 0;
  let count = 0;

  for (let shell = 1; shell <= CLOUD_LIGHTNING_GRID_RADIUS; shell++) {
    for (let duIdx = -shell; duIdx <= shell; duIdx++) {
      for (let dsIdx = -shell; dsIdx <= shell; dsIdx++) {
        if (Math.abs(dsIdx) !== shell && Math.abs(duIdx) !== shell) continue;
        cellsScanned++;

        const gS = floorMod(camCellS + dsIdx, cellsAround);
        const gU = camCellU + duIdx;

        const h0 = hashU32(gS, gU, seedLo ^ 0x4c494748);
        if (hashUnit(h0) < spawnThreshold) continue;

        const h1 = hashU32(gS ^ 0x13579bdf, gU + 17, seedLo ^ 0x2468ace0);
        const h2 = hashU32(gS + 31, gU ^ 0x55aa55aa, seedLo ^ 0x9e3779b1);

        const jitterS = (hashUnit(mixHashU32(h1, 101)) - 0.5) * 0.72 * cellM;
        const jitterU = (hashUnit(mixHashU32(h1, 211)) - 0.5) * 0.72 * cellM;

        const worldS = floorMod((gS + 0.5) * cellM + jitterS, circM);
        const worldU = (gU + 0.5) * cellM + jitterU;

        if (Math.abs(worldU) > halfWidthLimit) continue;

        const ds = wrapDeltaS(worldS, camS, circM);
        const du = worldU - camU;
        const dist2 = ds * ds + du * du;
        if (dist2 < minDist2 || dist2 > maxDist2) continue;

        const widthScale = 0.75 + hashUnit(mixHashU32(h2, 307)) * 0.65;
        const halfWidthM = capped
          ? clamp(cellM * 0.42 * widthScale, 280, radiusM * 0.34)
          : clamp(1350 * widthScale, 950, 2350);

        if (isCloudLightningInOneillWindow(ring, worldS, halfWidthM)) {
          continue;
        }

        let centerAltM: number;
        let halfHeightM: number;
        if (capped) {
          const topAlt = Math.min(
            ceilingAltM,
            radiusM * (0.42 + hashUnit(mixHashU32(h2, 409)) * 0.11),
          );
          const baseAlt = Math.max(320, topAlt * (0.46 + hashUnit(mixHashU32(h2, 503)) * 0.14));
          halfHeightM = Math.max(140, (topAlt - baseAlt) * 0.5);
          centerAltM = Math.min(ceilingAltM - halfHeightM, baseAlt + halfHeightM);
        } else {
          const baseAlt = 1550 + hashUnit(mixHashU32(h2, 607)) * 620;
          const anvilHeight = 1250 + hashUnit(mixHashU32(h2, 709)) * 780;
          halfHeightM = anvilHeight * 0.5;
          centerAltM = Math.min(ceilingAltM - halfHeightM, baseAlt + halfHeightM);
        }

        const freqHz =
          CLOUD_LIGHTNING_MIN_FREQ_HZ +
          hashUnit(mixHashU32(h0, 809)) * (0.28 - CLOUD_LIGHTNING_MIN_FREQ_HZ);
        const phaseRad = hashUnit(mixHashU32(h0, 907)) * TWO_PI;
        const warmMix = clamp01(0.18 + hashUnit(mixHashU32(h1, 1009)) * 0.68);
        const intensity = 0.55 + hashUnit(mixHashU32(h2, 1103)) * 0.45;
        const anvilBias = 0.35 + hashUnit(mixHashU32(h1, 1201)) * 0.55;
        const lobeSkew = (hashUnit(mixHashU32(h0, 1307)) - 0.5) * 2.0;

        let slot = count;
        if (count < maxCells) {
          count++;
        } else {
          let worstIdx = -1;
          let worstD2 = dist2;
          for (let i = 0; i < maxCells; i++) {
            const d2i = v.cellDist2[i] ?? 0;
            if (d2i > worstD2) {
              worstD2 = d2i;
              worstIdx = i;
            }
          }
          if (worstIdx < 0) continue;
          slot = worstIdx;
        }

        v.cellWorldS[slot] = worldS;
        v.cellWorldU[slot] = worldU;
        v.cellDist2[slot] = dist2;
        const pOff = slot * CLOUD_LIGHTNING_INSTANCE_FLOATS;
        v.cellProps[pOff + CL_F32_CENTER_ALT] = centerAltM;
        v.cellProps[pOff + CL_F32_HALF_H] = halfHeightM;
        v.cellProps[pOff + CL_F32_HALF_W] = halfWidthM;
        v.cellProps[pOff + CL_F32_WARM_MIX] = warmMix;
        v.cellProps[pOff + CL_F32_FREQ_HZ] = Math.min(freqHz, CLOUD_LIGHTNING_MAX_FREQ_HZ);
        v.cellProps[pOff + CL_F32_PHASE_RAD] = phaseRad;
        v.cellProps[pOff + CL_F32_INTENSITY] = intensity;
        v.cellProps[pOff + CL_F32_ANVIL_BIAS] = anvilBias;
        v.cellProps[pOff + CL_F32_LOBE_SKEW] = lobeSkew;
      }
    }
  }

  iv[CL_I32_CELLS_SCANNED] = cellsScanned;
  return count;
}

function packCloudCellsTs(
  v: CloudLightningWasmViews,
  cellCount: number,
  camS: number,
  camU: number,
  circM: number,
  minDistM: number,
  maxDistM: number,
): number {
  const inst = v.instances;
  for (let i = 0; i < cellCount; i++) {
    const worldS = v.cellWorldS[i] ?? 0;
    const worldU = v.cellWorldU[i] ?? 0;
    const ds = wrapDeltaS(worldS, camS, circM);
    const du = worldU - camU;
    const distM = Math.hypot(ds, du);
    const nearFade = smoothstep(minDistM * 0.72, minDistM * 1.45, distM);
    const farFade = 1.0 - smoothstep(maxDistM * 0.72, maxDistM * 1.02, distM);
    const distFade = clamp01(nearFade * Math.max(farFade, 0.14));

    const off = i * CLOUD_LIGHTNING_INSTANCE_FLOATS;
    inst[off] = ds;
    inst[off + 1] = du;
    inst[off + 2] = v.cellProps[off + CL_F32_CENTER_ALT] ?? 0;
    inst[off + 3] = v.cellProps[off + CL_F32_HALF_H] ?? 0;
    inst[off + 4] = v.cellProps[off + CL_F32_HALF_W] ?? 0;
    inst[off + 5] = v.cellProps[off + CL_F32_WARM_MIX] ?? 0;
    inst[off + 6] = v.cellProps[off + CL_F32_FREQ_HZ] ?? 0;
    inst[off + 7] = v.cellProps[off + CL_F32_PHASE_RAD] ?? 0;
    inst[off + 8] = v.cellProps[off + CL_F32_INTENSITY] ?? 0;
    inst[off + 9] = v.cellProps[off + CL_F32_ANVIL_BIAS] ?? 0;
    inst[off + 10] = v.cellProps[off + CL_F32_LOBE_SKEW] ?? 0;
    inst[off + 11] = distFade;
  }
  return cellCount;
}

/**
 * Packs uniform + instanced thunderhead anvil data into `scratch` with zero heap allocations.
 * Reuses the mesoscale cell list whenever the camera stays inside the cached grid cell (`0` scans).
 */
export function packCloudLightningInto(
  scratch: CloudLightningScratch,
  ring: RingSpec | null,
  view: CloudLightningViewInput,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  quality: 'low' | 'high',
  override: CloudLightningDebugOverride | null,
  out: CloudLightningPackResult,
): CloudLightningPackResult {
  const staticReason = cloudLightningStaticSkipReason(ring, active, width, height);
  if (staticReason !== 'ok' || !ring) {
    out.skip = true;
    out.reason = staticReason;
    out.cellCount = 0;
    out.cacheHit = false;
    out.cellsScanned = 0;
    out.stormActivity = 0;
    out.visibilityGain = 0;
    out.ceilingAltM = 0;
    return out;
  }

  const ceilingAltM = cloudLightningCeilingM(ring);
  const stormActivity = computeCloudLightningStormActivity(ring, override);

  const camS = absS(view);
  const camU = view.u;
  const circM = ring.circumferenceM;

  // Sample ring light for dusk/night vs bright midday visibility scaling (zero allocations).
  let skyLight: number;
  let sunVisible: number;
  if (
    override?.skyLight !== undefined &&
    override.skyLight !== null &&
    override?.sunVisible !== undefined &&
    override.sunVisible !== null
  ) {
    skyLight = clamp01(override.skyLight);
    sunVisible = clamp01(override.sunVisible);
  } else {
    lightAtInto(ring, camS, camU, Number.isFinite(timeS) ? timeS : 0, scratch.light);
    skyLight =
      override?.skyLight !== undefined && override.skyLight !== null
        ? clamp01(override.skyLight)
        : clamp01(scratch.light.skyLight);
    sunVisible =
      override?.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : clamp01(scratch.light.sunVisible);
  }

  const visGain = computeCloudLightningVisibility(stormActivity, skyLight, sunVisible);
  if (visGain <= 0.02) {
    out.skip = true;
    out.reason = 'clear-arid';
    out.cellCount = 0;
    out.cacheHit = false;
    out.cellsScanned = 0;
    out.stormActivity = stormActivity;
    out.visibilityGain = 0;
    out.ceilingAltM = ceilingAltM;
    return out;
  }

  const capped = isCappedCylinder(ring);
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3200;
  const cellM = capped ? clamp(radiusM * 0.45, 720, 2000) : CLOUD_LIGHTNING_CELL_M;
  const minDistM = capped
    ? Math.max(550, Math.min(1100, radiusM * 0.25))
    : CLOUD_LIGHTNING_MIN_DIST_M;
  const maxDistM = cellM * CLOUD_LIGHTNING_GRID_RADIUS;
  const minDist2 = minDistM * minDistM;
  const maxDist2 = maxDistM * maxDistM;

  const maxCells = quality === 'low' ? CLOUD_LIGHTNING_LOW_MAX_CELLS : CLOUD_LIGHTNING_MAX_CELLS;
  const camCellS = Math.floor(floorMod(camS, circM) / cellM);
  const camCellU = Math.floor(camU / cellM);
  const stormBucket = Math.round(stormActivity * 8);
  const ringSeed = ringSeedBigInt(ring);
  const ringBands = typeof ring.bands === 'number' && Number.isFinite(ring.bands) ? ring.bands : 1;
  const ringEnds = ring.ends ?? 'rim';

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circM &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === ringBands &&
    scratch.cachedRingEnds === ringEnds &&
    scratch.cachedCellS === camCellS &&
    scratch.cachedCellU === camCellU &&
    scratch.cachedMaxCells === maxCells &&
    scratch.cachedStormBucket === stormBucket;

  const v = scratch.wasmViews;
  const useWasm = !isCloudLightningTsFallbackForced();
  let cellsScanned = 0;

  if (!cacheHit) {
    const seedLo = ringSeedLow32(ring);
    const cellsAround = Math.max(1, Math.round(circM / cellM));
    const halfWidthLimit = Math.max(cellM, ring.widthM * 0.5 - (capped ? cellM * 0.35 : 600));
    const spawnThreshold = clamp(0.68 - stormActivity * 0.44, 0.18, 0.72);
    const pairs = windowBandPairCount(ring);

    const iv = v.cfgI32;
    const fv = v.cfgF64;
    iv[CL_I32_CELLS_AROUND] = cellsAround;
    iv[CL_I32_CAM_CELL_S] = camCellS;
    iv[CL_I32_CAM_CELL_U] = camCellU;
    iv[CL_I32_SEED_LO] = seedLo | 0;
    iv[CL_I32_MAX_CELLS] = maxCells;
    iv[CL_I32_CAPPED] = capped ? 1 : 0;
    iv[CL_I32_PAIRS] = pairs;
    iv[CL_I32_CELLS_SCANNED] = 0;

    fv[CL_F64_CELL_M] = cellM;
    fv[CL_F64_CIRC_M] = circM;
    fv[CL_F64_HALF_WIDTH_LIMIT] = halfWidthLimit;
    fv[CL_F64_SPAWN_THRESH] = spawnThreshold;
    fv[CL_F64_CAM_S] = camS;
    fv[CL_F64_CAM_U] = camU;
    fv[CL_F64_MIN_DIST2] = minDist2;
    fv[CL_F64_MAX_DIST2] = maxDist2;
    fv[CL_F64_RADIUS_M] = radiusM;
    fv[CL_F64_CEILING_ALT_M] = ceilingAltM;

    const rebuildWasm = useWasm ? v.rebuildStormGrid : null;
    const count = rebuildWasm !== null ? rebuildWasm() : rebuildStormGridTs(ring, v);
    cellsScanned = iv[CL_I32_CELLS_SCANNED] ?? 0;
    syncCellsPool(scratch.cells, v, count);

    scratch.cellCount = count;
    scratch.cachedRing = ring;
    scratch.cachedRingSeed = ringSeed;
    scratch.cachedRingCirc = circM;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = ringBands;
    scratch.cachedRingEnds = ringEnds;
    scratch.cachedCellS = camCellS;
    scratch.cachedCellU = camCellU;
    scratch.cachedMaxCells = maxCells;
    scratch.cachedStormBucket = stormBucket;
    scratch.hasCache = true;
  }

  const cellCount = scratch.cellCount;
  if (cellCount <= 0) {
    out.skip = true;
    out.reason = 'no-cells';
    out.cellCount = 0;
    out.cacheHit = cacheHit;
    out.cellsScanned = cellsScanned;
    out.stormActivity = stormActivity;
    out.visibilityGain = visGain;
    out.ceilingAltM = ceilingAltM;
    return out;
  }

  // Pack uniforms (4 x vec4f = 64 bytes).
  const animTimeS = reducedMotion
    ? CLOUD_LIGHTNING_REDUCED_MOTION_TIME_S
    : Number.isFinite(timeS)
      ? timeS
      : 0;
  const glowGain =
    override?.glowGain !== undefined &&
    override.glowGain !== null &&
    Number.isFinite(override.glowGain)
      ? clamp(override.glowGain, 0, 1.5)
      : 1.0;

  const u = scratch.uniforms;
  // params: (animTimeS, hdrCap, visibilityGain * glowGain, ceilingAltM)
  u[0] = animTimeS;
  u[1] = CLOUD_LIGHTNING_HDR_CAP;
  u[2] = clamp(visGain * glowGain, 0, 1.5);
  u[3] = ceilingAltM;
  // rangeParams: (minDistM, maxDistM, reducedMotionFlag, maxFreqHz)
  u[4] = minDistM;
  u[5] = maxDistM;
  u[6] = reducedMotion ? 1.0 : 0.0;
  u[7] = CLOUD_LIGHTNING_MAX_FREQ_HZ;
  // violetColor: cool electric violet-blue intra-cloud discharge core
  u[8] = 0.56;
  u[9] = 0.62;
  u[10] = 1.0;
  u[11] = 0.0;
  // amberColor: warm atmospheric scattered heat-lightning & anvil rim glow
  u[12] = 1.0;
  u[13] = 0.68;
  u[14] = 0.36;
  u[15] = 0.0;

  // Pack instances relative to live camera position (zero heap allocations).
  const packWasm = useWasm ? v.packCloudCells : null;
  if (packWasm !== null) {
    packWasm(cellCount, camS, camU, circM, minDistM, maxDistM);
  } else {
    packCloudCellsTs(v, cellCount, camS, camU, circM, minDistM, maxDistM);
  }

  out.skip = false;
  out.reason = 'ok';
  out.cellCount = cellCount;
  out.cacheHit = cacheHit;
  out.cellsScanned = cellsScanned;
  out.stormActivity = stormActivity;
  out.visibilityGain = visGain;
  out.ceilingAltM = ceilingAltM;
  return out;
}
