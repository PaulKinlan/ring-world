// RingContext: derived seeds, calibrated sea level, province table and noise layouts
// computed once per RingSpec so per-sample queries allocate nothing (plan section 7).
import {
  type MaterialData,
  materials,
  type ProvinceStyleData,
  provinceStyles,
} from '@arcward/content';
import {
  CIRC_QUANTUM_M,
  CYLINDER_CIRC_QUANTUM_M,
  floorMod,
  type MaterialId,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { dcos } from '@arcward/detmath';
import { fbm2, type Octaves } from '@arcward/noise';
import { ringKey } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { worldgenRootSeed } from './seed-lineage.ts';
import {
  calibrateSeaOffsetWasm,
  sampleProvinceBatchWasm,
  sampleProvinceWasm,
} from './wasm/runtime.ts';

/** Sea level in M1: h <= 0 is submerged seabed (water), h > 0 is dry land. */
export const SEA_LEVEL_M = 0;

/** Elevation range of the ring-wide builder ocean/continent layer, metres. */
export const BUILDER_HEIGHT_SCALE_M = 900;

/** First-octave cell size of local terrain noise, metres (2^12 m = 64 level-0 tiles). */
export const LOCAL_CELL0_M = 4096;

/** Level-0 tiles per first-octave local terrain cell (4096 / 64 = 64). */
export const LOCAL_TILES_PER_CELL0 = LOCAL_CELL0_M / TILE_BASE_M;

/** Number of local terrain octaves: octave 0 = 4,096 m down to octave 11 = 2 m. */
export const TERRAIN_OCTAVES = 12;

/** Amplitude ratio between consecutive local terrain octaves (slightly rugged for crisp slopes). */
export const LOCAL_GAIN = 0.54;

/** Province jittered-grid cells across the ring width (uNorm in [-1, 1] -> [-2, 2]). */
export const PROVINCE_U_CELLS = 4;

/**
 * Half-width of smooth border blending between neighbouring provinces, in province cells.
 * With site jitter in [0.25, 0.75], the nearest site is at most sqrt(0.75^2 + 0.75^2) = 1.06066
 * away while every site outside the 3x3 neighbourhood is at least 1.25 away, leaving a gap
 * of 0.18934 > 0.18. Therefore the 3x3 search is mathematically exact and C1 continuous.
 */
export const PROVINCE_BLEND_WIDTH = 0.18;

/** Terrace strength factor (< 1 so terraces stay monotone with clear benches). */
export const TERRACE_STRENGTH = 0.75;

const TWO_PI = 2 * Math.PI;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const BUILDER_U_SCALE = 2.0;

/** Numeric MaterialIds resolved once from @arcward/content. */
export interface MaterialIds {
  readonly water: MaterialId;
  readonly sand: MaterialId;
  readonly grass: MaterialId;
  readonly rock: MaterialId;
  readonly snow: MaterialId;
  readonly foundation: MaterialId;
}

/** Pre-packed province style entry for allocation-free per-sample evaluation. */
export interface ProvinceStyleEntry {
  readonly index: number;
  readonly data: ProvinceStyleData;
  readonly heightAmplitudeM: number;
  readonly ridgeWeight: number;
  readonly terraceStepM: number;
  /** Palette RGB offsets indexed directly by MaterialId. */
  readonly offsetR: Float64Array;
  readonly offsetG: Float64Array;
  readonly offsetB: Float64Array;
}

/**
 * Blended province properties at one point on the ring.
 * Used by terrain layers, sampleCoarse, and later tasks such as worldgen-plants.
 */
export interface ProvinceBlend {
  /** Index of the dominant (nearest) province style in `ctx.provinceStyles`. */
  dominantIndex: number;
  /** Cell coordinates of the dominant province (wrapped in s). */
  cellS: number;
  cellU: number;
  /** Blended local terrain amplitude, metres. */
  heightAmplitudeM: number;
  /** Blended ridged-noise weight in [0, 1]. */
  ridgeWeight: number;
  /** Number of active contributing cells in the blend (1..9). */
  count: number;
  /** Normalised weights for active contributing cells (length 9, valid entries 0..count-1). */
  readonly weights: Float64Array;
  /** Style indices for active contributing cells (length 9, valid entries 0..count-1). */
  readonly styleIndices: Int32Array;
}

/** Allocates a reusable ProvinceBlend scratch object. */
export function createProvinceBlend(): ProvinceBlend {
  return {
    dominantIndex: 0,
    cellS: 0,
    cellU: 0,
    heightAmplitudeM: 0,
    ridgeWeight: 0,
    count: 0,
    weights: new Float64Array(9),
    styleIndices: new Int32Array(9),
  };
}

/** Precomputed, immutable per-ring generation context. Built once per RingSpec. */
export interface RingContext {
  readonly spec: RingSpec;
  readonly ringKey: RingKey;
  readonly waterLevelM: number;
  readonly tilesAround0: number;
  readonly invTilesAround0: number;
  readonly halfWidthM: number;
  readonly invHalfWidthM: number;

  // Layer 1: Builder layout (ocean and land bands).
  readonly builderPeriodS: number;
  readonly builderSeed: number;
  readonly builderSkew: number;
  readonly builderBandPhase: number;
  readonly builderBandAmp: number;
  readonly builderSeaOffset: number;
  readonly builderOctaves: Octaves;

  // Layer 2: Provinces (ring-wide jittered grid partition).
  readonly provincePeriodS: number;
  readonly provinceSeed: number;
  readonly provinceStyles: readonly ProvinceStyleEntry[];
  readonly provinceCdf: Float64Array;
  readonly maxProvinceAmplitudeM: number;
  readonly maxTerraceDisplacementM: number;

  // Layer 4: Local terrain (fbm + ridged, octaves cut by tile level).
  readonly localPeriodS: number;
  readonly fbmSeed: number;
  readonly ridgedSeed: number;
  readonly localOctaves: Octaves;

  // Materials and global height bounds.
  readonly materialIds: MaterialIds;
  readonly materialsById: readonly (MaterialData | undefined)[];
  readonly maxMaterialId: number;
  readonly maxPossibleHeightM: number;
  readonly minPossibleHeightM: number;
  readonly foundationBandM: number;
}

function resolveMaterialIds(): {
  ids: MaterialIds;
  byId: (MaterialData | undefined)[];
  maxId: number;
} {
  let maxId = 0;
  for (const m of materials) {
    if (m.id > maxId) maxId = m.id;
  }
  const byId: (MaterialData | undefined)[] = new Array(maxId + 1);
  const byKey = new Map<string, MaterialId>();
  for (const m of materials) {
    byId[m.id] = m;
    byKey.set(m.key, m.id);
  }
  const need = (key: string): MaterialId => {
    const id = byKey.get(key);
    if (id === undefined)
      throw new Error(`@arcward/worldgen: missing material "${key}" in content`);
    return id;
  };
  return {
    ids: {
      water: need('water'),
      sand: need('sand'),
      grass: need('grass'),
      rock: need('rock'),
      snow: need('snow'),
      foundation: need('foundation'),
    },
    byId,
    maxId,
  };
}

function buildProvinceTable(maxMatId: number): {
  entries: ProvinceStyleEntry[];
  cdf: Float64Array;
  maxAmp: number;
  maxTerraceDisp: number;
} {
  if (provinceStyles.length === 0) {
    throw new Error('@arcward/worldgen: no province styles in content');
  }
  // Explicit sort by id (plan section 3, rule 4).
  const sorted = [...provinceStyles].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keyToId = new Map<string, MaterialId>();
  for (const m of materials) keyToId.set(m.key, m.id);

  let totalWeight = 0;
  for (const s of sorted) totalWeight += s.drawWeight;
  if (totalWeight <= 0) throw new Error('@arcward/worldgen: province style drawWeights sum to 0');

  const entries: ProvinceStyleEntry[] = [];
  const cdf = new Float64Array(sorted.length);
  let acc = 0;
  let maxAmp = 0;
  let maxTerraceDisp = 0;

  for (let i = 0; i < sorted.length; i++) {
    const data = sorted[i] as ProvinceStyleData;
    const offsetR = new Float64Array(maxMatId + 1);
    const offsetG = new Float64Array(maxMatId + 1);
    const offsetB = new Float64Array(maxMatId + 1);
    for (const [key, rgb] of Object.entries(data.paletteOffsets)) {
      const id = keyToId.get(key);
      if (id !== undefined) {
        offsetR[id] = rgb[0];
        offsetG[id] = rgb[1];
        offsetB[id] = rgb[2];
      }
    }
    entries.push({
      index: i,
      data,
      heightAmplitudeM: data.heightAmplitudeM,
      ridgeWeight: data.ridgeWeight,
      terraceStepM: data.terraceStepM,
      offsetR,
      offsetG,
      offsetB,
    });
    acc += data.drawWeight / totalWeight;
    cdf[i] = i === sorted.length - 1 ? 1 : acc;
    if (data.heightAmplitudeM > maxAmp) maxAmp = data.heightAmplitudeM;
    if (data.terraceStepM > 0) {
      const disp = (TERRACE_STRENGTH * data.terraceStepM) / TWO_PI;
      if (disp > maxTerraceDisp) maxTerraceDisp = disp;
    }
  }

  return { entries, cdf, maxAmp, maxTerraceDisp };
}

const MAX_SAFE_BUILDER_UNORM = 1e150;
const MAX_PROVINCE_YP = 1e9;
const MAX_PROVINCE_PERIOD_S = 0x7fffffff;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Row-invariant terms (`yB`, `bands`) of `evalBuilderRaw` for a constant `uNorm` row. */
export function evalBuilderRowTerms(
  builderSkew: number,
  builderBandPhase: number,
  builderBandAmp: number,
  uNorm: number,
  out: { yB: number; bands: number },
): void {
  if (!isPlainRecord(out)) return;
  if (
    !Number.isFinite(uNorm) ||
    !Number.isFinite(builderSkew) ||
    !Number.isFinite(builderBandPhase) ||
    !Number.isFinite(builderBandAmp)
  ) {
    out.yB = 0;
    out.bands = 0;
    return;
  }
  const absU = Math.abs(uNorm);
  const uAbs = absU <= MAX_SAFE_BUILDER_UNORM ? Math.sqrt(uNorm * uNorm + 0.0025) : absU;
  const yB = (uAbs + builderSkew * uNorm) * BUILDER_U_SCALE;
  out.yB = Number.isFinite(yB) ? yB : 0;
  const phase =
    absU <= MAX_SAFE_BUILDER_UNORM ? uAbs * TWO_PI + builderBandPhase : builderBandPhase;
  const bands = Number.isFinite(phase) ? dcos(phase) * builderBandAmp : 0;
  out.bands = Number.isFinite(bands) ? bands : 0;
}

/** Raw builder layout field before sea-level calibration, in approximately [-1.4, 1.4]. */
export function evalBuilderRaw(
  builderSeed: number,
  builderPeriodS: number,
  builderSkew: number,
  builderBandPhase: number,
  builderBandAmp: number,
  builderOctaves: Octaves,
  sNorm: number,
  uNorm: number,
): number {
  if (
    !Number.isFinite(sNorm) ||
    !Number.isFinite(uNorm) ||
    !Number.isFinite(builderPeriodS) ||
    !Number.isFinite(builderSkew) ||
    !Number.isFinite(builderBandPhase) ||
    !Number.isFinite(builderBandAmp)
  ) {
    return 0;
  }
  const safeS = Math.abs(sNorm) > 1e15 ? floorMod(sNorm, 1) : sNorm;
  const xB = safeS * builderPeriodS;
  if (!Number.isFinite(xB)) return 0;
  // Smooth symmetry about the centre line u = 0 with a seeded linear skew.
  const absU = Math.abs(uNorm);
  const uAbs = absU <= MAX_SAFE_BUILDER_UNORM ? Math.sqrt(uNorm * uNorm + 0.0025) : absU;
  let yB = (uAbs + builderSkew * uNorm) * BUILDER_U_SCALE;
  if (!Number.isFinite(yB) || Math.abs(yB) > MAX_SAFE_BUILDER_UNORM) {
    yB = yB < 0 ? -1e15 : 1e15;
  }
  const n = fbm2(builderSeed, xB, yB, builderOctaves);
  const phase =
    absU <= MAX_SAFE_BUILDER_UNORM ? uAbs * TWO_PI + builderBandPhase : builderBandPhase;
  const bands = Number.isFinite(phase) ? dcos(phase) * builderBandAmp : 0;
  const res = n + bands;
  return Number.isFinite(res) ? res : 0;
}

/**
 * Calibrate the builder sea-level threshold so the ring's main basin (excluding the outer
 * rim spill mountains) has ocean area matching `spec.oceanFraction`. Uses deterministic
 * stratified jitter so samples never align on integer noise lattice lines even at
 * `builderPeriodS === 4096`.
 */
function calibrateSeaOffset(
  oceanFraction: number,
  calSeed: number,
  builderSeed: number,
  builderPeriodS: number,
  builderSkew: number,
  builderBandPhase: number,
  builderBandAmp: number,
  builderOctaves: Octaves,
): number {
  const wasmOffset = calibrateSeaOffsetWasm(
    oceanFraction,
    calSeed,
    builderSeed,
    builderPeriodS,
    builderSkew,
    builderBandPhase,
    builderBandAmp,
  );
  if (wasmOffset !== null) return wasmOffset;

  const ns = 64;
  const nu = 17;
  const samples = new Float64Array(ns * nu);
  const inv16 = 1 / 65536;
  let k = 0;
  for (let j = 0; j < nu; j++) {
    for (let i = 0; i < ns; i++) {
      const h = hash2(calSeed, i, j);
      const js = (h & 0xffff) * inv16;
      const ju = (h >>> 16) * inv16;
      const sNorm = (i + js) / ns;
      const uNorm = -0.8 + ((j + ju) * 1.6) / nu;
      samples[k++] = evalBuilderRaw(
        builderSeed,
        builderPeriodS,
        builderSkew,
        builderBandPhase,
        builderBandAmp,
        builderOctaves,
        sNorm,
        uNorm,
      );
    }
  }
  samples.sort();
  const n = samples.length;
  if (oceanFraction <= 0) return (samples[0] as number) - 0.6;
  if (oceanFraction >= 1) return (samples[n - 1] as number) + 0.6;
  const pos = oceanFraction * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pos - lo;
  return (samples[lo] as number) * (1 - frac) + (samples[hi] as number) * frac;
}

/** Province jittered-grid column count around the full circumference for a ring geometry. */
export function provincePeriodSOf(spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>): number {
  if (
    !isPlainRecord(spec) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return 8;
  }
  const raw = (spec.circumferenceM / spec.widthM) * PROVINCE_U_CELLS;
  if (!Number.isFinite(raw)) return 8192;
  return Math.max(8, Math.min(8192, Math.round(raw)));
}

/** Build the reusable per-ring generation context from a RingSpec. */
export function ringContext(spec: RingSpec): RingContext {
  if (!isPlainRecord(spec)) {
    throw new RangeError('ringContext: spec must be an object');
  }
  if (!Object.hasOwn(spec, 'seed') || typeof spec.seed !== 'bigint') {
    throw new RangeError('ringContext: spec.seed must be a bigint');
  }
  if (
    !Object.hasOwn(spec, 'gen') ||
    typeof spec.gen !== 'string' ||
    spec.gen.trim().length === 0 ||
    spec.gen.includes(':')
  ) {
    throw new RangeError('ringContext: spec.gen must be a non-empty string without ":"');
  }
  const c = spec.circumferenceM;
  const isCylinder = spec.ends === 'caps';
  const quantumM = isCylinder ? CYLINDER_CIRC_QUANTUM_M : CIRC_QUANTUM_M;
  const quanta = c / quantumM;
  const tilesAround0 = c / TILE_BASE_M;
  if (
    !Number.isFinite(c) ||
    c <= 0 ||
    !Number.isSafeInteger(quanta) ||
    !Number.isSafeInteger(tilesAround0)
  ) {
    throw new RangeError(
      `ringContext: circumference ${c} m must be a positive safe-integer multiple of ${isCylinder ? 'CYLINDER_CIRC_QUANTUM_M' : 'CIRC_QUANTUM_M'} (${quantumM})`,
    );
  }
  if (!Number.isFinite(spec.widthM) || spec.widthM <= 0) {
    throw new RangeError(`ringContext: widthM (${spec.widthM}) must be finite and positive`);
  }
  const halfWidthM = spec.widthM * 0.5;
  const invHalfWidthM = 1 / halfWidthM;
  if (!(halfWidthM > 0) || !Number.isFinite(invHalfWidthM)) {
    throw new RangeError(`ringContext: widthM (${spec.widthM}) is too small to invert safely`);
  }
  if (!Number.isFinite(spec.oceanFraction)) {
    throw new RangeError(`ringContext: oceanFraction (${spec.oceanFraction}) must be finite`);
  }

  const key = ringKey(spec);

  const worldSeed = worldgenRootSeed(spec);
  const builderSeed64 = deriveSeed(worldSeed, 'builder');
  const builderSeed = seed32(builderSeed64);
  const builderParamSeed = seed32(deriveSeed(builderSeed64, 'params'));
  const builderSkew = (toUnit(hash2(builderParamSeed, 1, 0)) * 2 - 1) * 0.35;
  const builderBandPhase = toUnit(hash2(builderParamSeed, 2, 0)) * TWO_PI;
  const builderBandAmp = 0.16 + toUnit(hash2(builderParamSeed, 3, 0)) * 0.2;

  const builderCellM = isCylinder
    ? Math.max(4096, Math.min(32768, spec.widthM * 0.25))
    : Math.max(32768, spec.widthM * 0.5);
  const rawBuilderPeriod = Math.round(c / builderCellM);
  const builderPeriodS = Number.isFinite(rawBuilderPeriod)
    ? Math.max(4, Math.min(4096, rawBuilderPeriod))
    : 4096;
  const builderOctaves: Octaves = {
    octaves: BUILDER_OCTAVE_COUNT,
    lacunarity: 2,
    gain: BUILDER_GAIN,
    firstPeriodX: builderPeriodS,
    firstPeriodY: 0,
  };

  const calSeed = seed32(deriveSeed(builderSeed64, 'seaCal'));
  const builderSeaOffset = calibrateSeaOffset(
    spec.oceanFraction,
    calSeed,
    builderSeed,
    builderPeriodS,
    builderSkew,
    builderBandPhase,
    builderBandAmp,
    builderOctaves,
  );

  // Layer 2: ring-wide jittered grid provinces (single 32-bit cell hash supplies jx, jy and style).
  const provinceSeed = seed32(deriveSeed(worldSeed, 'province'));
  const provincePeriodS = provincePeriodSOf(spec);

  // Layer 4: local terrain (only 2 seeds here + 1 builder seed = 3 total <= noise's 4-slot cache).
  const terrainSeed64 = deriveSeed(worldSeed, 'terrain');
  const fbmSeed = seed32(deriveSeed(terrainSeed64, 'fbm'));
  const ridgedSeed = seed32(deriveSeed(terrainSeed64, 'ridged'));
  const localPeriodS = c / LOCAL_CELL0_M; // Exact integer since CIRC_QUANTUM_M / LOCAL_CELL0_M = 16.
  const localOctaves: Octaves = {
    octaves: TERRAIN_OCTAVES,
    lacunarity: 2,
    gain: LOCAL_GAIN,
    firstPeriodX: localPeriodS,
    firstPeriodY: 0,
  };

  const mat = resolveMaterialIds();
  const prov = buildProvinceTable(mat.maxId);

  // Analytical height bounds for raycastGround sky-skipping and range checks.
  const maxBuilderRaw = 1 + builderBandAmp;
  const minBuilderRaw = -1 - builderBandAmp;
  const maxMacroH = (maxBuilderRaw - builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
  const minMacroH = (minBuilderRaw - builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
  const maxRimH = 3200; // rimT = 1, clamped builderVal = 1 -> 2600 + 600
  const maxPossibleHeightM = maxMacroH + maxRimH + prov.maxAmp + prov.maxTerraceDisp + 1;
  const minPossibleHeightM = minMacroH - prov.maxAmp - prov.maxTerraceDisp - 1;

  const foundationBandM =
    spec.condition === 'wrecked'
      ? 14
      : spec.condition === 'failing'
        ? 5
        : spec.condition === 'weathered'
          ? 1.5
          : 0;

  return {
    spec,
    ringKey: key,
    waterLevelM: SEA_LEVEL_M,
    tilesAround0,
    invTilesAround0: 1 / tilesAround0,
    halfWidthM,
    invHalfWidthM,
    builderPeriodS,
    builderSeed,
    builderSkew,
    builderBandPhase,
    builderBandAmp,
    builderSeaOffset,
    builderOctaves,
    provincePeriodS,
    provinceSeed,
    provinceStyles: prov.entries,
    provinceCdf: prov.cdf,
    maxProvinceAmplitudeM: prov.maxAmp,
    maxTerraceDisplacementM: prov.maxTerraceDisp,
    localPeriodS,
    fbmSeed,
    ridgedSeed,
    localOctaves,
    materialIds: mat.ids,
    materialsById: mat.byId,
    maxMaterialId: mat.maxId,
    maxPossibleHeightM,
    minPossibleHeightM,
    foundationBandM,
  };
}

const JITTER_SCALE = 0.5 / 1024; // 2^-11, exact
const STYLE_SCALE = 1 / 4096; // 2^-12, exact

/** Pick a province style index in `ctx.provinceStyles` from a 12-bit uniform draw in [0, 1). */
function pickStyleIndex(cdf: Float64Array, u: number): number {
  const n = cdf.length;
  for (let i = 0; i < n - 1; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return n - 1;
}

// Module-level scratch for the 9 cells during province evaluation.
// Pure transient workspace overwritten completely on every call; never leaks state.
const cellDistSq = new Float64Array(9);
const cellHash = new Uint32Array(9);
const cellWrapS = new Int32Array(9);
const cellIdxU = new Int32Array(9);

function resetProvinceBlend(out: ProvinceBlend): void {
  out.dominantIndex = 0;
  out.cellS = 0;
  out.cellU = 0;
  out.heightAmplitudeM = 0;
  out.ridgeWeight = 0;
  out.count = 0;
  out.weights.fill(0);
  out.styleIndices.fill(0);
}

/**
 * Evaluate the ring-wide jittered-grid province partition at `(sNorm, uNorm)` into `out`
 * without allocating. `sNorm` wraps in `[0, 1)`; `uNorm` is in `[-1, 1]` (0 on centre line).
 */
export function sampleProvinceInto(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
  out: ProvinceBlend,
): void {
  if (
    !isPlainRecord(out) ||
    !(out.weights instanceof Float64Array) ||
    out.weights.length < 9 ||
    !(out.styleIndices instanceof Int32Array) ||
    out.styleIndices.length < 9
  ) {
    return;
  }
  if (!isPlainRecord(ctx)) {
    resetProvinceBlend(out);
    return;
  }
  const rawPeriodS = ctx.provincePeriodS;
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  if (
    !Number.isFinite(rawPeriodS) ||
    rawPeriodS < 1 ||
    !Array.isArray(styles) ||
    styles.length === 0 ||
    !(cdf instanceof Float64Array) ||
    cdf.length === 0
  ) {
    resetProvinceBlend(out);
    return;
  }

  if (sampleProvinceWasm(ctx.provinceSeed, rawPeriodS, cdf, styles, sNorm, uNorm, out)) {
    return;
  }

  const periodS = Math.min(MAX_PROVINCE_PERIOD_S, Math.floor(rawPeriodS));
  const safeSNorm = Number.isFinite(sNorm) ? sNorm : 0;
  const safeUNorm = Number.isFinite(uNorm) ? uNorm : 0;
  const sWrap = safeSNorm >= 0 && safeSNorm < 1 ? safeSNorm : floorMod(safeSNorm, 1);
  let xP = sWrap * periodS;
  if (!(xP >= 0 && xP < periodS)) xP = 0;
  const rawYP = safeUNorm * (PROVINCE_U_CELLS * 0.5);
  const yP =
    rawYP >= -MAX_PROVINCE_YP && rawYP <= MAX_PROVINCE_YP
      ? rawYP
      : rawYP > MAX_PROVINCE_YP
        ? MAX_PROVINCE_YP
        : rawYP < -MAX_PROVINCE_YP
          ? -MAX_PROVINCE_YP
          : 0;
  const ix = Math.floor(xP);
  const iy = Math.floor(yP);

  const pSeed = ctx.provinceSeed;

  let d2Min = Number.POSITIVE_INFINITY;
  let bestK = 0;
  let k = 0;

  for (let dy = -1; dy <= 1; dy++) {
    const cy = iy + dy;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      let wx = cx;
      if (wx < 0) wx += periodS;
      else if (wx >= periodS) wx -= periodS;

      const h = hash2(pSeed, wx, cy);
      const sx = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
      const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
      const ddx = xP - sx;
      const ddy = yP - sy;
      const d2 = ddx * ddx + ddy * ddy;

      cellDistSq[k] = d2;
      cellHash[k] = h;
      cellWrapS[k] = wx;
      cellIdxU[k] = cy;
      if (d2 < d2Min) {
        d2Min = d2;
        bestK = k;
      }
      k++;
    }
  }

  const dMin = Math.sqrt(d2Min);
  const dMax = dMin + PROVINCE_BLEND_WIDTH;
  const d2Max = dMax * dMax;

  const weights = out.weights;
  const styleIndices = out.styleIndices;
  const invBlend = 1 / PROVINCE_BLEND_WIDTH;
  const maxStyleIdx = styles.length - 1;
  let sumW = 0;
  let count = 0;
  let dominantIndex = 0;

  for (let i = 0; i < 9; i++) {
    const d2 = cellDistSq[i] as number;
    if (d2 >= d2Max) continue;
    const d = i === bestK ? dMin : Math.sqrt(d2);
    const diff = d - dMin;
    if (diff < PROVINCE_BLEND_WIDTH) {
      const t = 1 - diff * invBlend;
      const w = t * t * (3 - 2 * t);
      const stIdx = Math.min(
        maxStyleIdx,
        pickStyleIndex(cdf, ((cellHash[i] as number) >>> 20) * STYLE_SCALE),
      );
      if (i === bestK) dominantIndex = stIdx;
      weights[count] = w;
      styleIndices[count] = stIdx;
      sumW += w;
      count++;
    }
  }

  if (!(sumW > 0) || !Number.isFinite(sumW) || count === 0) {
    resetProvinceBlend(out);
    return;
  }

  const invSumW = 1 / sumW;
  let amp = 0;
  let ridge = 0;
  for (let i = 0; i < count; i++) {
    const nw = (weights[i] as number) * invSumW;
    weights[i] = nw;
    const entry = styles[styleIndices[i] as number] as ProvinceStyleEntry;
    amp += nw * entry.heightAmplitudeM;
    ridge += nw * entry.ridgeWeight;
  }

  out.dominantIndex = dominantIndex;
  out.cellS = cellWrapS[bestK] as number;
  out.cellU = cellIdxU[bestK] as number;
  out.heightAmplitudeM = amp;
  out.ridgeWeight = ridge;
  out.count = count;
}

const batchScratchBlend = createProvinceBlend();

/**
 * Evaluate a batch of `(sNorms[i], uNorms[i])` province partition queries into preallocated
 * output arrays, using the WASM kernel when available and falling back transparently to TS.
 */
export function sampleProvinceBatch(
  ctx: RingContext,
  sNorms: Float64Array,
  uNorms: Float64Array,
  count: number,
  outDominant: Int32Array,
  outCellS: Int32Array,
  outCellU: Int32Array,
  outAmp: Float64Array,
  outRidge: Float64Array,
): void {
  if (!Number.isFinite(count) || count <= 0) return;
  if (
    !(sNorms instanceof Float64Array) ||
    !(uNorms instanceof Float64Array) ||
    !(outDominant instanceof Int32Array) ||
    !(outCellS instanceof Int32Array) ||
    !(outCellU instanceof Int32Array) ||
    !(outAmp instanceof Float64Array) ||
    !(outRidge instanceof Float64Array)
  ) {
    return;
  }
  const n = Math.min(
    Math.floor(count),
    sNorms.length,
    uNorms.length,
    outDominant.length,
    outCellS.length,
    outCellU.length,
    outAmp.length,
    outRidge.length,
  );
  if (n <= 0) return;
  if (
    isPlainRecord(ctx) &&
    Number.isFinite(ctx.provincePeriodS) &&
    ctx.provincePeriodS >= 1 &&
    Array.isArray(ctx.provinceStyles) &&
    ctx.provinceStyles.length > 0 &&
    ctx.provinceCdf instanceof Float64Array &&
    ctx.provinceCdf.length > 0 &&
    sampleProvinceBatchWasm(
      ctx.provinceSeed,
      ctx.provincePeriodS,
      ctx.provinceCdf,
      ctx.provinceStyles,
      sNorms,
      uNorms,
      n,
      outDominant,
      outCellS,
      outCellU,
      outAmp,
      outRidge,
    )
  ) {
    return;
  }
  for (let i = 0; i < n; i++) {
    sampleProvinceInto(ctx, sNorms[i] as number, uNorms[i] as number, batchScratchBlend);
    outDominant[i] = batchScratchBlend.dominantIndex;
    outCellS[i] = batchScratchBlend.cellS;
    outCellU[i] = batchScratchBlend.cellU;
    outAmp[i] = batchScratchBlend.heightAmplitudeM;
    outRidge[i] = batchScratchBlend.ridgeWeight;
  }
}

/** Convenience wrapper returning a freshly allocated ProvinceBlend at `(ts0, s, u)`. */
export function provinceBlendAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
): ProvinceBlend {
  const out = createProvinceBlend();
  if (
    !isPlainRecord(ctx) ||
    !Number.isFinite(ctx.tilesAround0) ||
    !(ctx.tilesAround0 > 0) ||
    !Number.isFinite(ctx.invTilesAround0) ||
    !(ctx.invTilesAround0 > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return out;
  }
  let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
  let nS = Number.isFinite(s) ? s : 0;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0 || !Number.isFinite(nS)) {
      nS = 0;
    }
    if (nTs0 < 0 || nTs0 >= ctx.tilesAround0) {
      nTs0 = floorMod(nTs0, ctx.tilesAround0);
    }
    if (carry < 0 || carry >= ctx.tilesAround0) {
      carry = floorMod(carry, ctx.tilesAround0);
    }
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= ctx.tilesAround0) {
    nTs0 = floorMod(nTs0, ctx.tilesAround0);
  }
  let sNorm = (nTs0 + nS * (1 / TILE_BASE_M)) * ctx.invTilesAround0;
  if (!(sNorm >= 0 && sNorm < 1)) sNorm = 0;
  const uNorm = Number.isFinite(u) ? u * ctx.invHalfWidthM : 0;
  sampleProvinceInto(ctx, sNorm, uNorm, out);
  return out;
}
