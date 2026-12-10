// Per-texel plant-cover sampling and non-destructive band overlay over `OverviewData`
// (task `worldgen-overview-plants`, design 03, 04 & 12). Pure Layer-4 exact arithmetic with
// zero per-texel heap allocations in the inner loop.
import { floorMod, type OverviewData, type RingSpec } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { ECOLOGY_Q_MAX, type EcologyGrid, sampleEcologyInto } from '../../ecology/index.ts';
import {
  OVERVIEW_PLANT_ALT_END_M,
  OVERVIEW_PLANT_ALT_START_M,
  OVERVIEW_PLANT_HALF_SAT,
  OVERVIEW_PLANT_MAX_BLEND,
  OVERVIEW_PLANT_SHORE_HEIGHT_M,
  OVERVIEW_PLANT_SHORE_MIN,
  type OverviewPlantPalette,
} from './palette.ts';
import { applyOverviewPlantsWasm } from './wasm/runtime.ts';

const INV_255 = 1 / 255;
const INV_Q_MAX = 1 / ECOLOGY_Q_MAX;

function clampUnit(v: number): number {
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

/** Exact file-local mirror of `@arcward/detmath`'s `clamp(lerp(b / 255, c, cov), 0, 1)` for hot-loop inlining. */
function blendChannelByte(baseByte: number, canopyUnit: number, cov: number): number {
  const a = baseByte * INV_255;
  const d = canopyUnit - a;
  const v = cov < 0.5 ? a + d * cov : canopyUnit - d * (1 - cov);
  const clamped = v < 0 ? 0 : Math.min(v, 1);
  return Math.round(clamped * 255);
}

export interface OverviewPlantSample {
  r: number;
  g: number;
  b: number;
  cover: number;
}

/** Allocates a reusable `OverviewPlantSample` scratch struct. */
export function createOverviewPlantSample(): OverviewPlantSample {
  return { r: 0, g: 0, b: 0, cover: 0 };
}

export interface OverviewPlantBlendOptions {
  /** Upper cap on linear canopy opacity in `[0, 1]`. Default `OVERVIEW_PLANT_MAX_BLEND`. */
  readonly maxBlend?: number;
  /** Positive half-saturation constant (`> 0`). Default `OVERVIEW_PLANT_HALF_SAT`. */
  readonly halfSat?: number;
  /**
   * Optional explicit O'Neill Option B land/window pair count (`> 0` keeps transparent window
   * strips & raised longitudinal steel mullions completely free of canopy tinting).
   */
  readonly optionBBandPairs?: number;
  /** Optional `RingSpec` slice used to infer Option B `3L+3W` window strips automatically. */
  readonly spec?: Pick<RingSpec, 'ends' | 'bands' | 'generator'>;
}

/**
 * Resolves the active Option B alternating land/window pair count for overview plant tinting:
 * - Explicit finite `optionBBandPairs > 0` -> clamped to `[1, 12]`.
 * - Otherwise from `spec` (`ends === 'caps'`): even `bands >= 2` -> `bands / 2`, odd `bands >= 3`
 *   -> `bands`, omitted or `<= 1` -> `3` on `'oneill-banded-v1'` and `0` (Option A) otherwise.
 * - Always `0` for open rings (`ends !== 'caps'`) or omitted options.
 */
export function resolveOverviewPlantOptionBBandPairs(
  opts?: Readonly<Pick<OverviewPlantBlendOptions, 'optionBBandPairs' | 'spec'>>,
): number {
  if (!opts) return 0;
  const direct = opts.optionBBandPairs;
  if (typeof direct === 'number' && Number.isFinite(direct)) {
    const n = Math.floor(direct);
    return n > 0 ? Math.min(12, n) : 0;
  }
  const spec = opts.spec;
  if (spec?.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' && spec.generator.trim() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? 3 : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(12, Math.max(1, pairs));
  }
  return isBandedGen ? 3 : 0;
}

export interface ApplyOverviewPlantsOptions extends OverviewPlantBlendOptions {
  /** Optional `[yStart, yEnd)` dirty row range intersected with `base.rows`. */
  readonly dirtyRows?: readonly [number, number];
  /** Optional reusable scratch buffer (`length >= grid.layout.speciesCount`). */
  readonly densityScratch?: Float32Array;
  /** Optional reusable per-texel sample scratch struct. */
  readonly sampleScratch?: OverviewPlantSample;
}

function resetSample(out: OverviewPlantSample): OverviewPlantSample {
  out.r = 0;
  out.g = 0;
  out.b = 0;
  out.cover = 0;
  return out;
}

function validateBlendAndPalette(
  grid: EcologyGrid,
  palette: Readonly<OverviewPlantPalette>,
  waterLevelM: number,
  maxBlend: number,
  halfSat: number,
  densityScratch: Float32Array | undefined,
  caller: string,
): void {
  if (!grid?.layout || !(grid.current instanceof Uint16Array)) {
    throw new RangeError(`${caller}: grid must be a valid EcologyGrid`);
  }
  if (
    !palette ||
    !(palette.mask instanceof Uint8Array) ||
    !(palette.r instanceof Float32Array) ||
    !(palette.g instanceof Float32Array) ||
    !(palette.b instanceof Float32Array) ||
    !(palette.canopyGain instanceof Float32Array)
  ) {
    throw new RangeError(`${caller}: palette must be a valid OverviewPlantPalette`);
  }
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isSafeInteger(cols) || cols < 1 || !Number.isSafeInteger(rows) || rows < 1) {
    throw new RangeError(`${caller}: grid layout (${cols}x${rows}) must be positive safe integers`);
  }
  if (!Number.isSafeInteger(speciesCount) || speciesCount < 0 || speciesCount > 0xffff) {
    throw new RangeError(
      `${caller}: grid speciesCount (${speciesCount}) must be a safe integer in [0, 65535]`,
    );
  }
  const requiredEntries = cols * rows * speciesCount;
  if (!Number.isSafeInteger(requiredEntries) || grid.current.length < requiredEntries) {
    throw new RangeError(
      `${caller}: grid.current length (${grid.current.length}) < required (${requiredEntries})`,
    );
  }
  if (palette.ringKey !== grid.ringKey) {
    throw new Error(
      `${caller}: ringKey mismatch (palette=${palette.ringKey}, grid=${grid.ringKey})`,
    );
  }
  if (
    palette.speciesCount !== speciesCount ||
    palette.mask.length < speciesCount ||
    palette.r.length < speciesCount ||
    palette.g.length < speciesCount ||
    palette.b.length < speciesCount ||
    palette.canopyGain.length < speciesCount
  ) {
    throw new Error(
      `${caller}: palette speciesCount (${palette.speciesCount}) does not match grid (${speciesCount})`,
    );
  }
  if (densityScratch !== undefined && densityScratch.length < speciesCount) {
    throw new RangeError(
      `${caller}: densityScratch length (${densityScratch.length}) < speciesCount (${speciesCount})`,
    );
  }
  if (!Number.isFinite(waterLevelM)) {
    throw new RangeError(`${caller}: waterLevelM (${waterLevelM}) must be finite`);
  }
  if (!Number.isFinite(maxBlend) || maxBlend < 0 || maxBlend > 1) {
    throw new RangeError(`${caller}: maxBlend (${maxBlend}) must be finite in [0, 1]`);
  }
  if (!Number.isFinite(halfSat) || halfSat <= 0) {
    throw new RangeError(`${caller}: halfSat (${halfSat}) must be finite and > 0`);
  }
}

function sampleOverviewPlantColorUnchecked(
  grid: EcologyGrid,
  palette: Readonly<OverviewPlantPalette>,
  sNorm: number,
  uNorm: number,
  heightM: number,
  waterLevelM: number,
  maxBlend: number,
  halfSat: number,
  densityScratch: Float32Array,
  out: OverviewPlantSample,
): OverviewPlantSample {
  if (
    !Number.isFinite(heightM) ||
    !Number.isFinite(sNorm) ||
    !Number.isFinite(uNorm) ||
    heightM <= waterLevelM ||
    maxBlend === 0
  ) {
    return resetSample(out);
  }

  const heightAboveWaterM = heightM - waterLevelM;
  const altFactor =
    heightAboveWaterM <= OVERVIEW_PLANT_ALT_START_M
      ? 1
      : 1 - smoothstep(OVERVIEW_PLANT_ALT_START_M, OVERVIEW_PLANT_ALT_END_M, heightAboveWaterM);
  if (altFactor <= 0) {
    return resetSample(out);
  }

  const sWrap = floorMod(sNorm, 1);
  const uClamped = clamp(uNorm, -1, 1);
  sampleEcologyInto(grid, sWrap, uClamped, densityScratch);

  const speciesCount = grid.layout.speciesCount;
  const mask = palette.mask;
  const gain = palette.canopyGain;
  const pr = palette.r;
  const pg = palette.g;
  const pb = palette.b;

  let totalWeight = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < speciesCount; i++) {
    if (mask[i] === 0) continue;
    const d = densityScratch[i] ?? 0;
    if (!Number.isFinite(d) || d <= 0) continue;
    const g = gain[i] ?? 0;
    if (!Number.isFinite(g) || g <= 0) continue;
    const w = d * g;
    if (!Number.isFinite(w) || w <= 0) continue;
    totalWeight += w;
    sumR += w * clampUnit(pr[i] ?? 0);
    sumG += w * clampUnit(pg[i] ?? 0);
    sumB += w * clampUnit(pb[i] ?? 0);
  }

  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    return resetSample(out);
  }

  const shoreFactor =
    heightAboveWaterM >= OVERVIEW_PLANT_SHORE_HEIGHT_M
      ? 1
      : OVERVIEW_PLANT_SHORE_MIN +
        (1 - OVERVIEW_PLANT_SHORE_MIN) *
          smoothstep(0, OVERVIEW_PLANT_SHORE_HEIGHT_M, heightAboveWaterM);
  const effectiveBiomass = totalWeight * altFactor * shoreFactor;
  const cover = !Number.isFinite(effectiveBiomass)
    ? maxBlend
    : clamp(maxBlend * (effectiveBiomass / (effectiveBiomass + halfSat)), 0, maxBlend);
  if (!Number.isFinite(cover) || cover <= 0) {
    return resetSample(out);
  }

  const invWeight = 1 / totalWeight;
  out.r = clampUnit(sumR * invWeight);
  out.g = clampUnit(sumG * invWeight);
  out.b = clampUnit(sumB * invWeight);
  out.cover = cover;
  return out;
}

/**
 * Samples the weighted linear canopy RGB and cover opacity `[0, maxBlend]` at normalised ring
 * coordinates `(sNorm, uNorm)` and terrain elevation `heightM` into `out` without allocating.
 */
export function sampleOverviewPlantColorInto(
  grid: EcologyGrid,
  palette: Readonly<OverviewPlantPalette>,
  sNorm: number,
  uNorm: number,
  heightM: number,
  waterLevelM: number,
  densityScratch: Float32Array,
  out: OverviewPlantSample,
  opts?: Readonly<OverviewPlantBlendOptions>,
): OverviewPlantSample {
  if (!out || typeof out !== 'object') {
    throw new RangeError('sampleOverviewPlantColorInto: out must be an OverviewPlantSample');
  }
  if (!(densityScratch instanceof Float32Array)) {
    throw new RangeError('sampleOverviewPlantColorInto: densityScratch must be a Float32Array');
  }
  const maxBlend = opts?.maxBlend ?? OVERVIEW_PLANT_MAX_BLEND;
  const halfSat = opts?.halfSat ?? OVERVIEW_PLANT_HALF_SAT;
  validateBlendAndPalette(
    grid,
    palette,
    waterLevelM,
    maxBlend,
    halfSat,
    densityScratch,
    'sampleOverviewPlantColorInto',
  );
  const optionBBandPairs = resolveOverviewPlantOptionBBandPairs(opts);
  if (
    optionBBandPairs > 0 &&
    Number.isFinite(sNorm) &&
    floorMod(floorMod(sNorm, 1) * optionBBandPairs, 1) >= 0.5
  ) {
    return resetSample(out);
  }
  return sampleOverviewPlantColorUnchecked(
    grid,
    palette,
    sNorm,
    uNorm,
    heightM,
    waterLevelM,
    maxBlend,
    halfSat,
    densityScratch,
    out,
  );
}

/**
 * Pre-accumulates `[totalWeight, sumR, sumG, sumB]` for every column in one ecology row `r`
 * across active terrestrial/wall producer slots so bilinear interpolation across a wide
 * overview row needs only 4 scalar FMAs per texel instead of looping over all species.
 */
function fillEcologyRowStrip(
  cur: Uint16Array,
  cols: number,
  rows: number,
  speciesCount: number,
  r: number,
  activeSlots: Uint16Array,
  activeGain: Float64Array,
  activeWR: Float64Array,
  activeWG: Float64Array,
  activeWB: Float64Array,
  activeCount: number,
  dst: Float64Array,
): void {
  for (let c = 0; c < cols; c++) {
    const cellBase = (c * rows + r) * speciesCount;
    let wSum = 0;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let a = 0; a < activeCount; a++) {
      const q = cur[cellBase + (activeSlots[a] as number)] as number;
      if (q === 0) continue;
      const d = q * INV_Q_MAX;
      wSum += d * (activeGain[a] as number);
      rSum += d * (activeWR[a] as number);
      gSum += d * (activeWG[a] as number);
      bSum += d * (activeWB[a] as number);
    }
    const o = c * 4;
    dst[o] = wSum;
    dst[o + 1] = rSum;
    dst[o + 2] = gSum;
    dst[o + 3] = bSum;
  }
}

/**
 * Non-destructively blends plant-cover canopy colours from `grid` and `palette` over `base.albedo`
 * and writes the tinted RGBA8 linear albedo bytes into `target.albedo`.
 *
 * - Never mutates `base` (when `target !== base`), `target.heights`, or rows outside `dirtyRows`.
 * - Preserves water texels (`base.albedo[o + 3] === 255` or `base.heights[idx] <= waterLevelM`)
 *   and every texel's alpha byte verbatim.
 * - Returns `true` iff at least one byte in `target.albedo` changed.
 */
export function applyOverviewPlants(
  base: Readonly<OverviewData>,
  target: OverviewData,
  grid: EcologyGrid,
  palette: Readonly<OverviewPlantPalette>,
  waterLevelM: number,
  opts?: Readonly<ApplyOverviewPlantsOptions>,
): boolean {
  return applyOverviewPlantsCore(base, target, grid, palette, waterLevelM, opts, true);
}

/** Pure TypeScript reference path for `applyOverviewPlants` (used as Wasm fallback & parity oracle). */
export function applyOverviewPlantsTs(
  base: Readonly<OverviewData>,
  target: OverviewData,
  grid: EcologyGrid,
  palette: Readonly<OverviewPlantPalette>,
  waterLevelM: number,
  opts?: Readonly<ApplyOverviewPlantsOptions>,
): boolean {
  return applyOverviewPlantsCore(base, target, grid, palette, waterLevelM, opts, false);
}

function applyOverviewPlantsCore(
  base: Readonly<OverviewData>,
  target: OverviewData,
  grid: EcologyGrid,
  palette: Readonly<OverviewPlantPalette>,
  waterLevelM: number,
  opts: Readonly<ApplyOverviewPlantsOptions> | undefined,
  allowWasm: boolean,
): boolean {
  if (
    !base ||
    !Array.isArray(base.rows) ||
    base.rows.length < 2 ||
    !(base.albedo instanceof Uint8Array) ||
    !(base.heights instanceof Float32Array)
  ) {
    throw new RangeError('applyOverviewPlants: base must be a valid OverviewData');
  }
  if (
    !target ||
    !Array.isArray(target.rows) ||
    target.rows.length < 2 ||
    !(target.albedo instanceof Uint8Array)
  ) {
    throw new RangeError('applyOverviewPlants: target must be a valid OverviewData');
  }
  const width = base.width;
  const height = base.height;
  if (!Number.isSafeInteger(width) || width < 1) {
    throw new RangeError(`applyOverviewPlants: width (${width}) must be a positive safe integer`);
  }
  if (!Number.isSafeInteger(height) || height < 1) {
    throw new RangeError(`applyOverviewPlants: height (${height}) must be a positive safe integer`);
  }

  const r0 = base.rows[0];
  const r1 = base.rows[1];
  if (!Number.isSafeInteger(r0) || !Number.isSafeInteger(r1) || r0 < 0 || r1 < r0 || r1 > height) {
    throw new RangeError(
      `applyOverviewPlants: base.rows [${r0}, ${r1}) out of range for height ${height}`,
    );
  }

  const bandTexels = width * (r1 - r0);
  if (!Number.isSafeInteger(bandTexels * 4)) {
    throw new RangeError(
      `applyOverviewPlants: band texel buffer size (${width}x${r1 - r0}) exceeds safe integer range`,
    );
  }
  if (base.albedo.length < bandTexels * 4) {
    throw new RangeError(
      `applyOverviewPlants: base.albedo length (${base.albedo.length}) < required (${bandTexels * 4})`,
    );
  }
  if (target.albedo.length < bandTexels * 4) {
    throw new RangeError(
      `applyOverviewPlants: target.albedo length (${target.albedo.length}) < required (${bandTexels * 4})`,
    );
  }
  if (base.heights.length < bandTexels) {
    throw new RangeError(
      `applyOverviewPlants: base.heights length (${base.heights.length}) < required (${bandTexels})`,
    );
  }

  if (
    target.ringKey !== base.ringKey ||
    grid.ringKey !== base.ringKey ||
    palette.ringKey !== base.ringKey
  ) {
    throw new Error(
      `applyOverviewPlants: ringKey mismatch (base=${base.ringKey}, target=${target.ringKey}, grid=${grid.ringKey}, palette=${palette.ringKey})`,
    );
  }
  if (
    target.width !== width ||
    target.height !== height ||
    target.rows[0] !== r0 ||
    target.rows[1] !== r1
  ) {
    throw new Error(
      `applyOverviewPlants: target geometry (${target.width}x${target.height} [${target.rows[0]}, ${target.rows[1]})) does not match base (${width}x${height} [${r0}, ${r1}))`,
    );
  }

  const maxBlend = opts?.maxBlend ?? OVERVIEW_PLANT_MAX_BLEND;
  const halfSat = opts?.halfSat ?? OVERVIEW_PLANT_HALF_SAT;
  validateBlendAndPalette(
    grid,
    palette,
    waterLevelM,
    maxBlend,
    halfSat,
    opts?.densityScratch,
    'applyOverviewPlants',
  );

  let yStart = r0;
  let yEnd = r1;
  if (opts?.dirtyRows !== undefined) {
    const d0 = opts.dirtyRows[0];
    const d1 = opts.dirtyRows[1];
    if (!Number.isSafeInteger(d0) || !Number.isSafeInteger(d1) || d0 > d1) {
      throw new RangeError(
        `applyOverviewPlants: dirtyRows [${d0}, ${d1}) must be safe integers with start <= end`,
      );
    }
    yStart = Math.max(r0, d0);
    yEnd = Math.min(r1, d1);
  }

  if (yEnd <= yStart) {
    return false;
  }

  const baseAlbedo = base.albedo;
  const targetAlbedo = target.albedo;
  const baseHeights = base.heights;
  const speciesCount = grid.layout.speciesCount;

  // Compact active terrestrial/wall producer slots once per call.
  const activeSlots = new Uint16Array(speciesCount);
  const activeGain = new Float64Array(speciesCount);
  const activeWR = new Float64Array(speciesCount);
  const activeWG = new Float64Array(speciesCount);
  const activeWB = new Float64Array(speciesCount);
  let activeCount = 0;
  if (maxBlend > 0) {
    for (let i = 0; i < speciesCount; i++) {
      if (palette.mask[i] === 0) continue;
      const g = palette.canopyGain[i] as number;
      if (!Number.isFinite(g) || g <= 0) continue;
      activeSlots[activeCount] = i;
      activeGain[activeCount] = g;
      activeWR[activeCount] = g * clampUnit(palette.r[i] as number);
      activeWG[activeCount] = g * clampUnit(palette.g[i] as number);
      activeWB[activeCount] = g * clampUnit(palette.b[i] as number);
      activeCount++;
    }
  }

  let changed = false;

  // Fast verbatim copy when no active producers or maxBlend === 0.
  if (activeCount === 0) {
    if (baseAlbedo === targetAlbedo) return false;
    for (let y = yStart; y < yEnd; y++) {
      const start = (y - r0) * width * 4;
      const end = start + width * 4;
      for (let o = start; o < end; o++) {
        const b = baseAlbedo[o] as number;
        if (targetAlbedo[o] !== b) {
          targetAlbedo[o] = b;
          changed = true;
        }
      }
    }
    return changed;
  }

  const cols = grid.layout.cols;
  const rows = grid.layout.rows;
  const cur = grid.current;
  const optionBBandPairs = resolveOverviewPlantOptionBBandPairs(opts);

  if (allowWasm && optionBBandPairs === 0) {
    const wasmStatus = applyOverviewPlantsWasm(
      cur,
      cols,
      rows,
      speciesCount,
      activeSlots,
      activeGain,
      activeWR,
      activeWG,
      activeWB,
      activeCount,
      baseHeights,
      baseAlbedo,
      targetAlbedo,
      width,
      height,
      r0,
      yStart,
      yEnd,
      waterLevelM,
      maxBlend,
      halfSat,
      fillEcologyRowStrip,
    );
    if (wasmStatus >= 0) {
      return wasmStatus === 1;
    }
  }

  // Monotonic sliding 2-row strip cache: exploits linearity of bilinear interpolation to reduce
  // per-texel ecology work from O(speciesCount) to O(1) with zero per-texel allocations and
  // one unified path across every band size and `dirtyRows` range.
  let bufA = new Float64Array(cols * 4);
  let bufB = new Float64Array(cols * 4);
  const rowBlend = new Float64Array(cols * 4);
  let cachedRowA = -1;
  let cachedRowB = -1;

  for (let y = yStart; y < yEnd; y++) {
    const uNorm = ((y + 0.5) / height) * 2 - 1;
    const uClamp = uNorm < -1 ? -1 : Math.min(uNorm, 1);
    const fy = (uClamp + 1) * 0.5 * rows - 0.5;
    let er0: number;
    let er1: number;
    let ty: number;
    if (fy <= 0) {
      er0 = 0;
      er1 = 0;
      ty = 0;
    } else if (fy >= rows - 1) {
      er0 = rows - 1;
      er1 = rows - 1;
      ty = 0;
    } else {
      er0 = Math.floor(fy);
      er1 = er0 + 1;
      ty = fy - er0;
    }

    if (er0 !== cachedRowA) {
      if (er0 === cachedRowB) {
        const tmp = bufA;
        bufA = bufB;
        bufB = tmp;
        cachedRowB = cachedRowA;
        cachedRowA = er0;
      } else {
        fillEcologyRowStrip(
          cur,
          cols,
          rows,
          speciesCount,
          er0,
          activeSlots,
          activeGain,
          activeWR,
          activeWG,
          activeWB,
          activeCount,
          bufA,
        );
        cachedRowA = er0;
      }
    }
    if (er1 !== er0 && er1 !== cachedRowB) {
      fillEcologyRowStrip(
        cur,
        cols,
        rows,
        speciesCount,
        er1,
        activeSlots,
        activeGain,
        activeWR,
        activeWG,
        activeWB,
        activeCount,
        bufB,
      );
      cachedRowB = er1;
    }

    // Vertically blend the two ecology rows once per column for this overview row `y`.
    let strip: Float64Array;
    if (er1 === er0 || ty === 0) {
      strip = bufA;
    } else {
      const oneMinusTy = 1 - ty;
      const len4 = cols * 4;
      for (let k = 0; k < len4; k++) {
        rowBlend[k] = (bufA[k] as number) * oneMinusTy + (bufB[k] as number) * ty;
      }
      strip = rowBlend;
    }

    const rowBaseIdx = (y - r0) * width;
    const invWidth = 1 / width;

    for (let x = 0; x < width; x++) {
      const idx = rowBaseIdx + x;
      const o = idx * 4;
      const bR = baseAlbedo[o] as number;
      const bG = baseAlbedo[o + 1] as number;
      const bB = baseAlbedo[o + 2] as number;
      const bA = baseAlbedo[o + 3] as number;

      let nR = bR;
      let nG = bG;
      let nB = bB;

      const inOptionBWindow =
        optionBBandPairs > 0 && floorMod((x + 0.5) * invWidth * optionBBandPairs, 1) >= 0.5;
      if (bA !== 255 && !inOptionBWindow) {
        const h = baseHeights[idx] as number;
        if (h > waterLevelM) {
          const heightAboveWaterM = h - waterLevelM;
          let altFactor = 1;
          if (heightAboveWaterM > OVERVIEW_PLANT_ALT_START_M) {
            if (heightAboveWaterM >= OVERVIEW_PLANT_ALT_END_M) {
              altFactor = 0;
            } else {
              altFactor =
                1 -
                smoothstep(OVERVIEW_PLANT_ALT_START_M, OVERVIEW_PLANT_ALT_END_M, heightAboveWaterM);
            }
          }
          if (altFactor > 0) {
            const fx = ((x + 0.5) / width) * cols - 0.5;
            const c0Raw = fx < 0 ? -1 : fx | 0;
            const tx = fx - c0Raw;
            const oneMinusTx = 1 - tx;
            const c0 = c0Raw < 0 ? cols - 1 : c0Raw;
            const c1 = c0 + 1 === cols ? 0 : c0 + 1;
            const o0 = c0 * 4;
            const o1 = c1 * 4;

            const totalWeight = (strip[o0] as number) * oneMinusTx + (strip[o1] as number) * tx;

            if (Number.isFinite(totalWeight) && totalWeight > 0) {
              const shoreFactor =
                heightAboveWaterM >= OVERVIEW_PLANT_SHORE_HEIGHT_M
                  ? 1
                  : OVERVIEW_PLANT_SHORE_MIN +
                    (1 - OVERVIEW_PLANT_SHORE_MIN) *
                      smoothstep(0, OVERVIEW_PLANT_SHORE_HEIGHT_M, heightAboveWaterM);
              const effectiveBiomass = totalWeight * altFactor * shoreFactor;
              const rawCov = !Number.isFinite(effectiveBiomass)
                ? maxBlend
                : maxBlend * (effectiveBiomass / (effectiveBiomass + halfSat));
              const cov = rawCov < 0 ? 0 : Math.min(rawCov, maxBlend);
              if (Number.isFinite(cov) && cov > 0) {
                const invWeight = 1 / totalWeight;
                const srRaw =
                  ((strip[o0 + 1] as number) * oneMinusTx + (strip[o1 + 1] as number) * tx) *
                  invWeight;
                const sgRaw =
                  ((strip[o0 + 2] as number) * oneMinusTx + (strip[o1 + 2] as number) * tx) *
                  invWeight;
                const sbRaw =
                  ((strip[o0 + 3] as number) * oneMinusTx + (strip[o1 + 3] as number) * tx) *
                  invWeight;
                const sr = !Number.isFinite(srRaw) || srRaw < 0 ? 0 : Math.min(srRaw, 1);
                const sg = !Number.isFinite(sgRaw) || sgRaw < 0 ? 0 : Math.min(sgRaw, 1);
                const sb = !Number.isFinite(sbRaw) || sbRaw < 0 ? 0 : Math.min(sbRaw, 1);
                nR = blendChannelByte(bR, sr, cov);
                nG = blendChannelByte(bG, sg, cov);
                nB = blendChannelByte(bB, sb, cov);
              }
            }
          }
        }
      }

      if (
        targetAlbedo[o] !== nR ||
        targetAlbedo[o + 1] !== nG ||
        targetAlbedo[o + 2] !== nB ||
        targetAlbedo[o + 3] !== bA
      ) {
        targetAlbedo[o] = nR;
        targetAlbedo[o + 1] = nG;
        targetAlbedo[o + 2] = nB;
        targetAlbedo[o + 3] = bA;
        changed = true;
      }
    }
  }

  return changed;
}
