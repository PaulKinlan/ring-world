// RingContext builder layout evaluation, sea-level calibration, material/province tables, and constructor.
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
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { dcos } from '@arcward/detmath';
import { fbm2, type Octaves } from '@arcward/noise';
import { ringKey } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import {
  BUILDER_HEIGHT_SCALE_M,
  isPlainRecord,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  type MaterialIds,
  PROVINCE_U_CELLS,
  type ProvinceStyleEntry,
  type RingContext,
  SEA_LEVEL_M,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from './ring-context-types.ts';
import { worldgenRootSeed } from './seed-lineage.ts';
import { calibrateSeaOffsetWasm } from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const BUILDER_U_SCALE = 2.0;
const MAX_SAFE_BUILDER_UNORM = 1e150;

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
