// Deterministic ringworld thermal field engine: terminator penumbra surfing, builder spire
// uplifts, rim-cascade mist plumes, and waterfall rebound updrafts
// (docs/tasks/sim-ring-thermals.md, Refs #173). Zero per-tick heap allocations.
import {
  deltaPosS,
  type Feature,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
} from '@arcward/light';
import { featuresNear, type RingContext } from '@arcward/worldgen';
import {
  airDensityAt,
  craftAirThicknessM,
  ringOmegaRadS,
  rotatingFrameAccel,
  safeGravityG,
} from '../craft/physics.ts';
import { EARTH_SCALE_HEIGHT_M } from '../craft/tuning.ts';
import { isFiniteRingPos, STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import {
  beginThermalColumnPool,
  evaluateThermalColumnsFallback,
  filterPooledThermalColumns,
  pushPooledThermalColumn,
  smoothstep,
  THERMAL_ID_TAG_CASCADE_NEG,
  THERMAL_ID_TAG_CASCADE_POS,
  THERMAL_ID_TAG_SPIRE_PEAK,
  THERMAL_ID_TAG_SPIRE_RIDGE,
  THERMAL_ID_TAG_WATERFALL,
  THERMAL_KIND_CASCADE,
  THERMAL_KIND_SPIRE,
  THERMAL_KIND_WATERFALL,
} from './pool.ts';
import { DEFAULT_THERMAL_TUNING } from './tuning.ts';
import type {
  TerminatorPhase,
  ThermalColumn,
  ThermalSample,
  ThermalSourceKind,
  ThermalTuning,
} from './types.ts';
import {
  appendRimCascadesWasm,
  evalThermalColumnsWasm,
  markThermalColumnsUpdated,
} from './wasm/index.ts';

const lightNow = createLightSample();
const lightPrev = createLightSample();
const lightNext = createLightSample();
const scratchSoaColPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function isColumnOutsideOneillWindow(col: ThermalColumn, spec: RingSpec): boolean {
  return !isThermalPosInOneillWindow(spec, col.pos);
}
const rotScratch = { aS: 0, aU: 0, aH: 0 };
const cascadeSeenCells = new Set<number>();
const wasmColsScratch = { spireLift: 0, cascadeOnlyLift: 0, waterfallLift: 0 };
const wrappedThermalPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const cascadeTuningScratch = {
  ...DEFAULT_THERMAL_TUNING,
  rimCascadeRadiusM: DEFAULT_THERMAL_TUNING.rimCascadeRadiusM,
  rimCascadeMaxHeightM: DEFAULT_THERMAL_TUNING.rimCascadeMaxHeightM,
  rimCascadePeakLiftMps: DEFAULT_THERMAL_TUNING.rimCascadePeakLiftMps,
};

/** Exact `ds*ds + du*du <= limit*limit` check in normal float64 range with overflow-safe fallback (no `Math.hypot`). */
export function isWithinDist2D(ds: number, du: number, limit: number): boolean {
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(limit) || limit < 0) {
    return false;
  }
  const distSq = ds * ds + du * du;
  const limSq = limit * limit;
  if (Number.isFinite(distSq) && Number.isFinite(limSq) && (distSq > 0 || (ds === 0 && du === 0))) {
    return distSq <= limSq;
  }
  const ax = Math.abs(ds);
  const ay = Math.abs(du);
  const m = Math.max(ax, ay);
  if (m === 0) return true;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry) <= limit;
}

function hasValidLightConfig(light: RingSpec['light'] | undefined): boolean {
  if (!light) return false;
  if (light.kind === 'squares') return light.plates != null;
  if (light.kind === 'orbital') return light.orbit != null;
  if (light.kind === 'artificial') return light.artificial != null;
  return false;
}

function writeWrappedPos(pos: Readonly<RingPos>, circumferenceM: number, out: RingPos): RingPos {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const rawTs0 = pos.ts0;
  const rawS = pos.s;
  if (tilesPerRing > 0 && rawTs0 >= 0 && rawTs0 < tilesPerRing && rawS >= 0 && rawS < TILE_BASE_M) {
    out.ts0 = rawTs0 === 0 ? 0 : rawTs0;
    out.s = rawS === 0 ? 0 : rawS;
    out.u = Number.isFinite(pos.u) ? pos.u : 0;
    out.h = Number.isFinite(pos.h) ? pos.h : 0;
    return out;
  }
  let ts0 = Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(rawTs0, tilesPerRing) : 0;
  let s = Number.isFinite(rawS) ? rawS : 0;
  if (s < 0 || s >= TILE_BASE_M) {
    const carry = Math.floor(s / TILE_BASE_M);
    s = floorMod(s, TILE_BASE_M);
    if (Number.isFinite(carry) && Number.isFinite(tilesPerRing) && tilesPerRing > 0) {
      ts0 = floorMod(ts0 + carry, tilesPerRing);
    }
  }
  out.ts0 = Number.isFinite(ts0) ? ts0 : 0;
  out.s = Number.isFinite(s) ? s : 0;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
  return out;
}

const SOURCE_ACTIVE_THRESHOLD_MPS = 0.15;
const TERMINATOR_PENUMBRA_EPS = 1e-4;
const TERMINATOR_RATE_EPS = 1e-4;
const MAX_CASCADE_SCAN_SPAN_CELLS = 16_384;
const DEFAULT_OPTION_B_PAIR_COUNT = 3;
/** Maximum O'Neill Option B land/window band pairs allowed (caps pathological `bands` inputs). */
export const MAX_THERMAL_OPTION_B_PAIRS = 12;

/** Seam margin fraction around O'Neill Option B alternating glass strips (`1.5%`). */
export const THERMAL_OPTION_B_WINDOW_MARGIN_FRAC = 0.015;

function isOneillBandedGenerator(generator: unknown): boolean {
  return typeof generator === 'string' && generator.trim().toLowerCase() === 'oneill-banded-v1';
}

function isPlainPos(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return pos != null && typeof pos === 'object' && !Array.isArray(pos);
}

/**
 * Overflow-safe circumferential arc position `[0, circumferenceM)` handling both canonical
 * coordinates and extreme `ts0`/`s` (e.g. `1e308`) or non-tile-quantised cylinders.
 */
export function wrapThermalAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !isPlainPos(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return Number.NaN;
  }
  const direct = pos.ts0 * TILE_BASE_M + pos.s;
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const tileTerm = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
  return floorMod(tileTerm + sMod, circumferenceM);
}

/**
 * Overflow-safe shortest signed circumferential delta `[-C/2, C/2)` from `from` to `to`,
 * preserving exact `deltaPosS` on canonical coordinates while avoiding `ts0 = 1e308` overflow.
 */
export function wrapThermalDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !isPlainPos(from) ||
    !isPlainPos(to) ||
    !Number.isFinite(from.ts0) ||
    !Number.isFinite(from.s) ||
    !Number.isFinite(to.ts0) ||
    !Number.isFinite(to.s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return Number.NaN;
  }
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct;
  const a = wrapThermalAbsS(from, circumferenceM);
  const b = wrapThermalAbsS(to, circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const halfC = circumferenceM * 0.5;
  return floorMod(b - a + halfC, circumferenceM) - halfC;
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for `3L+3W` on explicit `bands: 6`,
 * odd `bands: 3`, or omitted/non-finite `bands` on `generator === 'oneill-banded-v1'`, capped
 * at `MAX_THERMAL_OPTION_B_PAIRS = 12`; `0` on solid Option A cylinders `bands < 2` and open rings).
 */
export function resolveThermalOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  if (spec.bands === undefined || spec.bands === null) {
    return isOneillBandedGenerator(spec.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  if (typeof spec.bands !== 'number' || !Number.isFinite(spec.bands)) {
    return isOneillBandedGenerator(spec.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  const raw = Math.floor(spec.bands);
  if (raw < 2) return 0;
  return Math.min(MAX_THERMAL_OPTION_B_PAIRS, raw % 2 === 0 ? Math.floor(raw / 2) : raw);
}

/**
 * Zero-alloc multi-tile wrap-safe check returning `true` when `pos` sits over (or within
 * `THERMAL_OPTION_B_WINDOW_MARGIN_FRAC` of) an O'Neill Option B transparent glass skylight bay.
 */
export function isThermalPosInOneillWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  const pairs = resolveThermalOptionBBandPairs(spec);
  if (pairs <= 0 || !spec || !isPlainPos(pos) || !isFiniteRingPos(pos)) return false;
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const wrapped = wrapThermalAbsS(pos, C);
  if (!Number.isFinite(wrapped)) return false;
  const stripCount = pairs * 2;
  const phase = (wrapped / C) * stripCount;
  const idx = Math.floor(phase) % stripCount;
  if (idx % 2 === 1) return true;
  const localFrac = phase - Math.floor(phase);
  return (
    localFrac < THERMAL_OPTION_B_WINDOW_MARGIN_FRAC ||
    localFrac > 1 - THERMAL_OPTION_B_WINDOW_MARGIN_FRAC
  );
}

/**
 * Returns circumferential guidance direction (`+1` spinward, `-1` anti-spinward) toward the
 * nearest solid O'Neill Option B Land Strip when `pos` is over a glass skylight bay, or `0`
 * when already safely over solid land or on a non-Option-B ring.
 */
export function resolveThermalOptionBLandNudgeDir(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): -1 | 0 | 1 {
  const pairs = resolveThermalOptionBBandPairs(spec);
  if (pairs <= 0 || !spec || !isPlainPos(pos) || !isFiniteRingPos(pos)) return 0;
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  const wrapped = wrapThermalAbsS(pos, C);
  if (!Number.isFinite(wrapped)) return 0;
  const stripCount = pairs * 2;
  const phase = (wrapped / C) * stripCount;
  const idx = Math.floor(phase) % stripCount;
  const localFrac = phase - Math.floor(phase);
  if (idx % 2 === 1) {
    // Inside glass strip: nudge toward the closer adjacent land strip.
    return localFrac >= 0.5 ? 1 : -1;
  }
  if (localFrac < THERMAL_OPTION_B_WINDOW_MARGIN_FRAC) return 1;
  if (localFrac > 1 - THERMAL_OPTION_B_WINDOW_MARGIN_FRAC) return -1;
  return 0;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function isValidRingGeom(spec: RingSpec | null | undefined): boolean {
  return (
    spec != null &&
    typeof spec === 'object' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

function wrapTileAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  const wrapped = wrapThermalAbsS(pos, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}
function fnv1a32(seed: number, value: number): number {
  let h = (seed ^ (value & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 8) & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 16) & 0xff)) >>> 0;
  h = Math.imul(h, 0x01000193) >>> 0;
  h = (h ^ ((value >>> 24) & 0xff)) >>> 0;
  return Math.imul(h, 0x01000193) >>> 0;
}

function splitMix32Step(state: number): number {
  return (state + 0x9e3779b9) >>> 0;
}

function splitMix32Unit(state: number): number {
  let z = state >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
}

function seedToU32(seed: RingSpec['seed']): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return (lo ^ Math.imul(hi, 0x9e3779b9)) >>> 0;
  }
  return 0x811c9dc5;
}

function lightPeriodS(spec: RingSpec): number {
  if (spec.light?.kind === 'squares' && spec.light.plates) {
    const p = spec.light.plates.periodS;
    if (Number.isFinite(p) && p > 0) return p;
  }
  try {
    const dayS = dayLengthS(spec);
    return Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
  } catch {
    return 0;
  }
}

/** Allocates a fresh mutable `ThermalSample` scratch struct for allocation-free sampling. */
export function createThermalSample(): ThermalSample {
  return {
    liftMps: 0,
    surgeS: 0,
    surgeU: 0,
    terminatorLiftMps: 0,
    spireLiftMps: 0,
    cascadeLiftMps: 0,
    dominantSource: 'none',
    intensity: 0,
    terminatorPhase: 'none',
    airDensity: 0,
    effectiveG: 1,
  };
}

/** Ring-condition attenuation multiplier for builder spires and rim cascades (`02-star-and-day-night.md`). */
export function conditionStrengthFactor(condition: RingSpec['condition']): number {
  switch (condition) {
    case 'pristine':
      return 1.0;
    case 'weathered':
      return 0.85;
    case 'failing':
      return 0.55;
    case 'wrecked':
      return 0.25;
    default:
      return 1.0;
  }
}

interface ThermalSpecFieldCache {
  spec: RingSpec | null;
  circumferenceM: number;
  radiusM: number;
  widthM: number;
  gravityG: number;
  atmosphereRef: RingSpec['atmosphere'];
  lightRef: RingSpec['light'];
  ends: RingSpec['ends'];
  bands: RingSpec['bands'];
  generator: RingSpec['generator'];
  validGeom: boolean;
  validLight: boolean;
  gravG: number;
  omega: number;
  topM: number;
  scaleH: number;
  optBPairs: number;
  duskS: number;
  validDusk: boolean;
  periodS: number;
}

const cachedSpecField: ThermalSpecFieldCache = {
  spec: null,
  circumferenceM: Number.NaN,
  radiusM: Number.NaN,
  widthM: Number.NaN,
  gravityG: Number.NaN,
  atmosphereRef: undefined as unknown as RingSpec['atmosphere'],
  lightRef: undefined as unknown as RingSpec['light'],
  ends: undefined as unknown as RingSpec['ends'],
  bands: undefined as unknown as RingSpec['bands'],
  generator: undefined as unknown as RingSpec['generator'],
  validGeom: false,
  validLight: false,
  gravG: 1,
  omega: 0,
  topM: 0,
  scaleH: EARTH_SCALE_HEIGHT_M,
  optBPairs: 0,
  duskS: Number.NaN,
  validDusk: false,
  periodS: 0,
};

function syncSpecFieldCache(spec: RingSpec | null | undefined): ThermalSpecFieldCache | null {
  if (!spec || typeof spec !== 'object') return null;
  if (
    cachedSpecField.spec === spec &&
    cachedSpecField.circumferenceM === spec.circumferenceM &&
    cachedSpecField.radiusM === spec.radiusM &&
    cachedSpecField.widthM === spec.widthM &&
    cachedSpecField.gravityG === spec.gravityG &&
    cachedSpecField.atmosphereRef === spec.atmosphere &&
    cachedSpecField.lightRef === spec.light &&
    cachedSpecField.ends === spec.ends &&
    cachedSpecField.bands === spec.bands &&
    cachedSpecField.generator === spec.generator
  ) {
    return cachedSpecField;
  }
  const validGeom = isValidRingGeom(spec);
  cachedSpecField.spec = spec;
  cachedSpecField.circumferenceM = spec.circumferenceM;
  cachedSpecField.radiusM = spec.radiusM;
  cachedSpecField.widthM = spec.widthM;
  cachedSpecField.gravityG = spec.gravityG;
  cachedSpecField.atmosphereRef = spec.atmosphere;
  cachedSpecField.lightRef = spec.light;
  cachedSpecField.ends = spec.ends;
  cachedSpecField.bands = spec.bands;
  cachedSpecField.generator = spec.generator;
  cachedSpecField.validGeom = validGeom;
  if (validGeom) {
    const g = safeGravityG(spec);
    cachedSpecField.gravG = g;
    cachedSpecField.omega = ringOmegaRadS(spec);
    cachedSpecField.topM = craftAirThicknessM(spec);
    cachedSpecField.scaleH = EARTH_SCALE_HEIGHT_M / Math.max(0.1, g);
    cachedSpecField.optBPairs = resolveThermalOptionBBandPairs(spec);
    const validLight = Boolean(
      spec.light && typeof spec.light === 'object' && hasValidLightConfig(spec.light),
    );
    cachedSpecField.validLight = validLight;
    if (validLight) {
      try {
        const d = duskDurationS(spec);
        cachedSpecField.duskS = d;
        cachedSpecField.validDusk = Number.isFinite(d) && d > 0;
      } catch {
        cachedSpecField.duskS = Number.NaN;
        cachedSpecField.validDusk = false;
      }
      cachedSpecField.periodS = lightPeriodS(spec);
    } else {
      cachedSpecField.duskS = Number.NaN;
      cachedSpecField.validDusk = false;
      cachedSpecField.periodS = 0;
    }
  } else {
    cachedSpecField.gravG = 1;
    cachedSpecField.omega = 0;
    cachedSpecField.topM = 0;
    cachedSpecField.scaleH = EARTH_SCALE_HEIGHT_M;
    cachedSpecField.optBPairs = 0;
    cachedSpecField.validLight = false;
    cachedSpecField.duskS = Number.NaN;
    cachedSpecField.validDusk = false;
    cachedSpecField.periodS = 0;
  }
  return cachedSpecField;
}

function evaluateTerminatorThermalCore(
  spec: RingSpec,
  sc: ThermalSpecFieldCache,
  absS: number,
  u: number,
  safeH: number,
  aglM: number,
  timeS: number,
  rho: number,
  repairedMask: number,
  target: ThermalSample,
  cfg: Readonly<ThermalTuning>,
): ThermalSample {
  const topM = sc.topM;
  if (
    !(rho > 0) ||
    !(topM > 0) ||
    safeH >= topM ||
    !sc.validLight ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(timeS)
  ) {
    return target;
  }

  const mask = Number.isFinite(repairedMask) ? repairedMask >>> 0 : 0;
  let schemeScale = 1.0;
  let isDegradedArtificial = false;
  if (spec.light.kind === 'artificial' && spec.light.artificial) {
    const rawCond = spec.light.artificial.condition;
    const cond = typeof rawCond === 'number' && Number.isFinite(rawCond) ? clamp01(rawCond) : 0;
    schemeScale = mask !== 0 ? Math.max(cond, 1.0) : cond;
    if (schemeScale <= 0) return target;
    isDegradedArtificial = cond < 0.999;
  }

  let rawDuskS = sc.duskS;
  let validDusk = sc.validDusk;
  if (!validDusk && sc.validLight && spec.light.kind === 'artificial') {
    try {
      rawDuskS = duskDurationS(spec);
      validDusk = Number.isFinite(rawDuskS) && rawDuskS > 0;
    } catch {
      return target;
    }
  }
  const dtProbe = validDusk ? clamp(rawDuskS * 0.05, 1, 60) : 5;
  const safeDuskS = validDusk ? rawDuskS : 100;

  const periodS = sc.periodS;
  const tWrapped = periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const wrappedAbsS =
    absS >= 0 && absS < spec.circumferenceM ? absS : floorMod(absS, spec.circumferenceM);

  const ceilingScale = finiteOr(
    cfg.terminatorCeilingScaleH,
    DEFAULT_THERMAL_TUNING.terminatorCeilingScaleH,
  );
  const minCeiling = finiteOr(
    cfg.terminatorMinCeilingM,
    DEFAULT_THERMAL_TUNING.terminatorMinCeilingM,
  );
  const maxCeiling = Math.max(
    minCeiling,
    finiteOr(cfg.terminatorMaxCeilingM, DEFAULT_THERMAL_TUNING.terminatorMaxCeilingM),
  );
  const ceilingM = Math.min(topM, clamp(sc.scaleH * ceilingScale, minCeiling, maxCeiling));
  if (safeH >= ceilingM) return target;

  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const lowRamp = 0.35 + 0.65 * smoothstep(0, 60, safeAgl);
  const topTaper = 1 - smoothstep(ceilingM * 0.75, ceilingM, safeH);
  const altFactor = lowRamp * topTaper;
  if (!(altFactor > 0)) return target;

  if (spec.light.kind === 'artificial' && spec.light.artificial) {
    let frac = Number.NaN;
    try {
      frac = dayFractionAt(spec, wrappedAbsS, tWrapped);
    } catch {
      return target;
    }
    const inDawnOrDusk = (frac > 0.15 && frac < 0.4) || (frac > 0.6 && frac < 0.85);
    if (!inDawnOrDusk) return target;
  }

  try {
    lightAtInto(spec, wrappedAbsS, u, tWrapped, lightNow, mask);
  } catch {
    return target;
  }

  const sunNow = clamp01(lightNow.sunVisible);
  const penumbra = 4 * sunNow * (1 - sunNow);
  if (penumbra <= TERMINATOR_PENUMBRA_EPS) {
    return target;
  }

  try {
    lightAtInto(spec, wrappedAbsS, u, tWrapped - dtProbe, lightPrev, mask);
    lightAtInto(spec, wrappedAbsS, u, tWrapped + dtProbe, lightNext, mask);
  } catch {
    return target;
  }

  const sunPrev = clamp01(lightPrev.sunVisible);
  const sunNext = clamp01(lightNext.sunVisible);
  const dsunDt = (sunNext - sunPrev) / (2 * dtProbe);
  let rate = dsunDt * safeDuskS;

  if (isDegradedArtificial) {
    const dtMacro = periodS > 0 ? Math.min(safeDuskS * 0.45, periodS * 0.2) : safeDuskS * 0.45;
    try {
      lightAtInto(spec, wrappedAbsS, u, tWrapped - dtMacro, lightPrev, mask);
      lightAtInto(spec, wrappedAbsS, u, tWrapped + dtMacro, lightNext, mask);
    } catch {
      return target;
    }
    const macroDelta = clamp01(lightNext.sunVisible) - clamp01(lightPrev.sunVisible);
    if (Math.abs(macroDelta) <= 0.15) return target;
    rate = macroDelta;
  }

  if (Math.abs(rate) <= TERMINATOR_RATE_EPS) {
    return target;
  }

  const rhoFactor = Math.min(1.5, rho);
  const strength = penumbra * rhoFactor * altFactor * schemeScale;
  if (!(strength > 0)) return target;

  if (rate > 0) {
    target.terminatorPhase = 'dawn';
    const dawnMax = finiteOr(
      cfg.terminatorMaxDawnLiftMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxDawnLiftMps,
    );
    const maxSurge = finiteOr(
      cfg.terminatorMaxSurgeMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxSurgeMps,
    );
    const lift = dawnMax * strength;
    const surge = Math.min(maxSurge, maxSurge * strength);
    target.terminatorLiftMps = Number.isFinite(lift) ? lift : 0;
    target.surgeS = Number.isFinite(surge) ? surge : 0;
    target.surgeU = 0;
  } else {
    target.terminatorPhase = 'dusk';
    const duskMax = finiteOr(
      cfg.terminatorMaxDuskSinkMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxDuskSinkMps,
    );
    const sink = duskMax * strength;
    target.terminatorLiftMps = Number.isFinite(sink) ? sink : 0;
    target.surgeS = 0;
    target.surgeU = 0;
  }
  return target;
}

/**
 * Evaluates the dawn/dusk terminator thermal updraft/sink and spinward surge at `(absS, u, heightM, timeS)`
 * directly into `out` without heap allocation.
 */
export function evaluateTerminatorThermal(
  spec: RingSpec,
  absS: number,
  u: number,
  heightM: number,
  aglM: number,
  timeS: number,
  repairedMask = 0,
  out: ThermalSample = createThermalSample(),
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
): ThermalSample {
  const target = out ?? createThermalSample();
  const cfg = tuning ?? DEFAULT_THERMAL_TUNING;
  target.terminatorLiftMps = 0;
  target.surgeS = 0;
  target.surgeU = 0;
  target.terminatorPhase = 'none';

  const sc = syncSpecFieldCache(spec);
  if (!sc?.validGeom || !spec.light || typeof spec.light !== 'object') {
    target.airDensity = 0;
    return target;
  }

  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rho = airDensityAt(spec, safeH);
  target.airDensity = rho;
  return evaluateTerminatorThermalCore(
    spec,
    sc,
    absS,
    u,
    safeH,
    aglM,
    timeS,
    rho,
    repairedMask,
    target,
    cfg,
  );
}

/**
 * Collects deterministic Builder Spire, Waterfall Mist, and Rim-Cascade Mist thermal columns
 * within `queryRadiusM` of `pos` into `out` (reusing `out` to avoid wrapper array churn).
 */
export function collectThermalColumns(
  spec: RingSpec,
  ctx: RingContext | null,
  pos: RingPos,
  queryRadiusM: number,
  out: ThermalColumn[] = [],
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
  featuresOverride?: readonly Feature[] | null,
): ThermalColumn[] {
  const target = Array.isArray(out) ? out : [];
  const cfg = tuning ?? DEFAULT_THERMAL_TUNING;
  const pool = beginThermalColumnPool(target);
  if (
    !isValidRingGeom(spec) ||
    !isFiniteRingPos(pos) ||
    !Number.isFinite(queryRadiusM) ||
    queryRadiusM <= 0
  ) {
    markThermalColumnsUpdated(target);
    return target;
  }

  const C = spec.circumferenceM;
  const W = spec.widthM;
  const halfW = W * 0.5;
  const topM = craftAirThicknessM(spec);
  const condScale = conditionStrengthFactor(spec.condition);

  // 1. Notable-feature columns: Builder Spires ('peak'/'ridge') and Waterfall Mist ('waterfall').
  let features: readonly Feature[] | null = null;
  if (Array.isArray(featuresOverride)) {
    features = featuresOverride;
  } else if (ctx) {
    try {
      const queried = featuresNear(ctx, pos, queryRadiusM);
      features = Array.isArray(queried) ? queried : null;
    } catch {
      features = null;
    }
  }
  if (features && features.length > 0) {
    const spireMinScore = finiteOr(cfg.spireMinScore, DEFAULT_THERMAL_TUNING.spireMinScore);
    const spireMinRadiusM = Math.max(
      0,
      finiteOr(cfg.spireMinRadiusM, DEFAULT_THERMAL_TUNING.spireMinRadiusM),
    );
    const spireMaxRadiusM = Math.max(
      spireMinRadiusM,
      finiteOr(cfg.spireMaxRadiusM, DEFAULT_THERMAL_TUNING.spireMaxRadiusM),
    );
    const spireMinHeightM = Math.max(
      0,
      finiteOr(cfg.spireMinHeightM, DEFAULT_THERMAL_TUNING.spireMinHeightM),
    );
    const spireMaxHeightM = Math.max(
      spireMinHeightM,
      finiteOr(cfg.spireMaxHeightM, DEFAULT_THERMAL_TUNING.spireMaxHeightM),
    );
    const spireMinLiftMps = finiteOr(cfg.spireMinLiftMps, DEFAULT_THERMAL_TUNING.spireMinLiftMps);
    const spireMaxLiftMps = finiteOr(cfg.spireMaxLiftMps, DEFAULT_THERMAL_TUNING.spireMaxLiftMps);
    const wfRadiusScale = Math.max(
      0,
      finiteOr(cfg.waterfallRadiusScale, DEFAULT_THERMAL_TUNING.waterfallRadiusScale),
    );
    const wfMinRadiusM = Math.max(
      0,
      finiteOr(cfg.waterfallMinRadiusM, DEFAULT_THERMAL_TUNING.waterfallMinRadiusM),
    );
    const wfMaxRadiusM = Math.max(
      wfMinRadiusM,
      finiteOr(cfg.waterfallMaxRadiusM, DEFAULT_THERMAL_TUNING.waterfallMaxRadiusM),
    );
    const wfHeightM = Math.max(
      0,
      finiteOr(cfg.waterfallHeightM, DEFAULT_THERMAL_TUNING.waterfallHeightM),
    );
    const wfPeakLiftMps = finiteOr(
      cfg.waterfallPeakLiftMps,
      DEFAULT_THERMAL_TUNING.waterfallPeakLiftMps,
    );
    const scoreSpan = Math.max(1e-6, 1 - spireMinScore);
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      if (!f || !isFiniteRingPos(f.pos) || !Number.isFinite(f.score) || !Number.isFinite(f.sizeM)) {
        continue;
      }
      if ((f.kind === 'peak' || f.kind === 'ridge') && f.score >= spireMinScore) {
        const t = clamp01((f.score - spireMinScore) / scoreSpan);
        const radiusM = clamp(
          spireMinRadiusM + t * (spireMaxRadiusM - spireMinRadiusM),
          spireMinRadiusM,
          spireMaxRadiusM,
        );
        const rawHeight = spireMinHeightM + t * (spireMaxHeightM - spireMinHeightM);
        const heightM = topM > 0 ? Math.min(topM, rawHeight) : rawHeight;
        const peakLiftMps = spireMinLiftMps + t * (spireMaxLiftMps - spireMinLiftMps);
        pushPooledThermalColumn(
          pool,
          target,
          THERMAL_KIND_SPIRE,
          f.kind === 'peak' ? THERMAL_ID_TAG_SPIRE_PEAK : THERMAL_ID_TAG_SPIRE_RIDGE,
          f.id,
          f.pos.ts0,
          f.pos.s,
          f.pos.u,
          f.pos.h,
          radiusM,
          heightM,
          peakLiftMps,
          condScale,
        );
      } else if (f.kind === 'waterfall') {
        const radiusM = clamp(Math.max(0, f.sizeM) * wfRadiusScale, wfMinRadiusM, wfMaxRadiusM);
        const heightM = topM > 0 ? Math.min(topM, wfHeightM) : wfHeightM;
        const peakLiftMps = wfPeakLiftMps * (0.7 + 0.3 * clamp01(f.score));
        pushPooledThermalColumn(
          pool,
          target,
          THERMAL_KIND_WATERFALL,
          THERMAL_ID_TAG_WATERFALL,
          f.id,
          f.pos.ts0,
          f.pos.s,
          f.pos.u,
          f.pos.h,
          radiusM,
          heightM,
          peakLiftMps,
          1.0,
        );
      }
    }
  }

  // 2. Periodic deterministic Rim-Cascade Mist plumes along the +/-widthM/2 rim walls.
  // Closed O'Neill cylinders (`ends === 'caps'`) have sealed end-caps rather than open spill-over rims.
  const oceanFrac = Number.isFinite(spec.oceanFraction) ? spec.oceanFraction : 0;
  const cascBandM = finiteOr(cfg.rimCascadeBandM, DEFAULT_THERMAL_TUNING.rimCascadeBandM);
  const cascMaxBandFrac = finiteOr(
    cfg.rimCascadeMaxBandWidthFraction,
    DEFAULT_THERMAL_TUNING.rimCascadeMaxBandWidthFraction,
  );
  const cascMinOcean = finiteOr(
    cfg.rimCascadeMinOceanFraction,
    DEFAULT_THERMAL_TUNING.rimCascadeMinOceanFraction,
  );
  const cascSpacingM = finiteOr(cfg.rimCascadeSpacingM, DEFAULT_THERMAL_TUNING.rimCascadeSpacingM);
  const cascRadiusM = finiteOr(cfg.rimCascadeRadiusM, DEFAULT_THERMAL_TUNING.rimCascadeRadiusM);
  const rimBandM = Math.min(cascBandM, W * cascMaxBandFrac);
  const maxCascadeReachM = queryRadiusM + cascRadiusM * 1.2;
  const beltInnerU = halfW - rimBandM;
  if (
    spec.ends !== 'caps' &&
    oceanFrac >= cascMinOcean &&
    Number.isFinite(rimBandM) &&
    rimBandM > 0 &&
    Number.isFinite(cascSpacingM) &&
    cascSpacingM > 0 &&
    Number.isFinite(cascRadiusM) &&
    cascRadiusM > 0 &&
    beltInnerU - Math.abs(pos.u) <= maxCascadeReachM
  ) {
    const cascMaxHeightM = finiteOr(
      cfg.rimCascadeMaxHeightM,
      DEFAULT_THERMAL_TUNING.rimCascadeMaxHeightM,
    );
    const cascPeakLiftMps = finiteOr(
      cfg.rimCascadePeakLiftMps,
      DEFAULT_THERMAL_TUNING.rimCascadePeakLiftMps,
    );
    cascadeTuningScratch.rimCascadeRadiusM = cascRadiusM;
    cascadeTuningScratch.rimCascadeMaxHeightM = cascMaxHeightM;
    cascadeTuningScratch.rimCascadePeakLiftMps = cascPeakLiftMps;
    const oceanScale = 0.35 + 0.65 * clamp01((oceanFrac - cascMinOcean) / 0.28);
    const rawCells = C / cascSpacingM;
    const cellCount = Number.isFinite(rawCells) ? Math.max(1, Math.round(rawCells)) : 1;
    const cellM = C / cellCount;
    const posAbsS = wrapTileAbsS(pos, C);
    const safePos = writeWrappedPos(pos, C, wrappedThermalPos);
    const centerCell =
      Number.isFinite(cellM) && cellM > 0 ? Math.floor(posAbsS / cellM) % cellCount : 0;
    const searchReachM = maxCascadeReachM;
    const rawSpan =
      Number.isFinite(cellM) && cellM > 0 && Number.isFinite(searchReachM)
        ? Math.ceil(searchReachM / cellM) + 1
        : 0;
    const spanCells = Math.min(
      MAX_CASCADE_SCAN_SPAN_CELLS,
      Math.floor(cellCount / 2),
      Number.isFinite(rawSpan) ? Math.max(0, rawSpan) : 0,
    );
    const baseSeed = seedToU32(spec.seed);

    if (
      Number.isFinite(cellM) &&
      cellM > 0 &&
      !appendRimCascadesWasm(
        target,
        baseSeed,
        centerCell,
        spanCells,
        cellCount,
        cellM,
        C,
        halfW,
        rimBandM,
        safePos,
        queryRadiusM,
        topM,
        oceanScale,
        condScale,
        cascadeTuningScratch,
      )
    ) {
      for (const side of [-1, 1] as const) {
        const distToBelt = side > 0 ? beltInnerU - safePos.u : safePos.u + beltInnerU;
        if (distToBelt > searchReachM) continue;

        cascadeSeenCells.clear();
        const sideTag = side > 0 ? 0x504c5553 : 0x4d494e53;
        for (let dc = -spanCells; dc <= spanCells; dc++) {
          const cellIdx = floorMod(centerCell + dc, cellCount);
          if (cascadeSeenCells.has(cellIdx)) continue;
          cascadeSeenCells.add(cellIdx);

          let rng = fnv1a32(fnv1a32(baseSeed, sideTag), cellIdx);
          rng = splitMix32Step(rng);
          const r0 = splitMix32Unit(rng);
          rng = splitMix32Step(rng);
          const r1 = splitMix32Unit(rng);
          rng = splitMix32Step(rng);
          const r2 = splitMix32Unit(rng);
          rng = splitMix32Step(rng);
          const r3 = splitMix32Unit(rng);

          const sAbs = floorMod((cellIdx + 0.15 + 0.7 * r0) * cellM, C);
          const ts0 = Math.floor(sAbs / TILE_BASE_M);
          const s = sAbs - ts0 * TILE_BASE_M;
          const inset = Math.min(halfW * 0.9, (0.2 + 0.55 * r1) * rimBandM);
          const colU = side * (halfW - inset);
          scratchSoaColPos.ts0 = ts0;
          scratchSoaColPos.s = s;
          scratchSoaColPos.u = colU;
          scratchSoaColPos.h = 0;
          const radiusM = cascRadiusM * (0.8 + 0.4 * r2);
          const ds = deltaPosS(safePos, scratchSoaColPos, C);
          const du = colU - safePos.u;
          const limit = queryRadiusM + radiusM * 2;
          if (!isWithinDist2D(ds, du, limit)) continue;

          const rawH = cascMaxHeightM * (0.7 + 0.3 * r3);
          const heightM = topM > 0 ? Math.min(topM, rawH) : rawH;
          pushPooledThermalColumn(
            pool,
            target,
            THERMAL_KIND_CASCADE,
            side > 0 ? THERMAL_ID_TAG_CASCADE_POS : THERMAL_ID_TAG_CASCADE_NEG,
            cellIdx,
            ts0,
            s,
            colU,
            0,
            radiusM,
            heightM,
            cascPeakLiftMps * oceanScale,
            condScale,
          );
        }
      }
    }
  }

  // Exclude columns over O'Neill Option B transparent glass skylight bays in place (zero alloc).
  if (target.length > 0 && resolveThermalOptionBBandPairs(spec) > 0) {
    filterPooledThermalColumns(pool, target, spec, isColumnOutsideOneillWindow);
  }

  markThermalColumnsUpdated(target);
  return target;
}

/**
 * Evaluates the complete ring thermal field (terminator + cached spire/cascade/waterfall columns)
 * directly into `out` with zero heap allocations.
 */
export function evaluateThermalField(
  spec: RingSpec,
  pos: RingPos,
  aglM: number,
  timeS: number,
  columns: readonly ThermalColumn[],
  repairedMask = 0,
  out: ThermalSample = createThermalSample(),
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
): ThermalSample {
  const target = out ?? createThermalSample();
  const cfg = tuning ?? DEFAULT_THERMAL_TUNING;
  target.liftMps = 0;
  target.surgeS = 0;
  target.surgeU = 0;
  target.terminatorLiftMps = 0;
  target.spireLiftMps = 0;
  target.cascadeLiftMps = 0;
  target.dominantSource = 'none';
  target.intensity = 0;
  target.terminatorPhase = 'none';
  target.airDensity = 0;

  const sc = syncSpecFieldCache(spec);
  target.effectiveG = sc?.validGeom ? sc.gravG : 1;

  if (!sc?.validGeom || !isFiniteRingPos(pos)) {
    return target;
  }

  const C = spec.circumferenceM;
  rotatingFrameAccel(spec.radiusM, sc.omega, pos.h, 0, 0, rotScratch);
  const safeAH = Number.isFinite(rotScratch.aH) ? rotScratch.aH : -sc.gravG * STANDARD_GRAVITY_MPS2;
  target.effectiveG = -safeAH / STANDARD_GRAVITY_MPS2;

  const rho = airDensityAt(spec, pos.h);
  const topM = sc.topM;
  target.airDensity = rho;
  if (!(rho > 0) || !(topM > 0) || pos.h >= topM) {
    return target;
  }

  // O'Neill Option B transparent glass skylight bays have no sunlit soil/rock boundary layer,
  // so surface thermal plumes & terminator heating stay calm (preserving exact airDensity & effectiveG).
  if (sc.optBPairs > 0 && isThermalPosInOneillWindow(spec, pos)) {
    return target;
  }

  // 1. Terminator thermal contribution (wrap tile index modulo ring tiles ahead of float64 product).
  const absSM = wrapTileAbsS(pos, C);
  evaluateTerminatorThermalCore(
    spec,
    sc,
    absSM,
    pos.u,
    pos.h,
    aglM,
    timeS,
    rho,
    repairedMask,
    target,
    cfg,
  );

  // 2. Columnar thermal contributions (exact float64 deltaPosS across s = 0).
  const cols = Array.isArray(columns) ? columns : [];
  let spireLift = 0;
  let cascadeOnlyLift = 0;
  let waterfallLift = 0;
  if (cols.length > 0) {
    const rhoFactor = Math.min(1.5, rho);
    const safePos = writeWrappedPos(pos, C, wrappedThermalPos);
    const spireAssist = finiteOr(cfg.spireEmAssistFloor, DEFAULT_THERMAL_TUNING.spireEmAssistFloor);
    if (!evalThermalColumnsWasm(cols, safePos, C, rhoFactor, spireAssist, wasmColsScratch)) {
      evaluateThermalColumnsFallback(
        cols,
        safePos,
        C,
        rhoFactor,
        spireAssist,
        wrapThermalDeltaS,
        wasmColsScratch,
      );
    }
    spireLift = wasmColsScratch.spireLift;
    cascadeOnlyLift = wasmColsScratch.cascadeOnlyLift;
    waterfallLift = wasmColsScratch.waterfallLift;
  }

  target.spireLiftMps = Number.isFinite(spireLift) ? spireLift : 0;
  target.cascadeLiftMps = Number.isFinite(cascadeOnlyLift + waterfallLift)
    ? cascadeOnlyLift + waterfallLift
    : 0;

  const minTotalLift = finiteOr(cfg.minTotalLiftMps, DEFAULT_THERMAL_TUNING.minTotalLiftMps);
  const maxTotalLift = Math.max(
    minTotalLift,
    finiteOr(cfg.maxTotalLiftMps, DEFAULT_THERMAL_TUNING.maxTotalLiftMps),
  );
  const rawTotal = target.terminatorLiftMps + spireLift + cascadeOnlyLift + waterfallLift;
  target.liftMps = Number.isFinite(rawTotal) ? clamp(rawTotal, minTotalLift, maxTotalLift) : 0;

  // Choose dominant source by largest magnitude above calm-air threshold.
  let dominant: ThermalSourceKind = 'none';
  let bestMag = SOURCE_ACTIVE_THRESHOLD_MPS;
  const absTerm = Math.abs(target.terminatorLiftMps);
  if (absTerm >= bestMag) {
    bestMag = absTerm;
    dominant = 'terminator';
  }
  if (spireLift >= bestMag) {
    bestMag = spireLift;
    dominant = 'spire';
  }
  if (cascadeOnlyLift >= bestMag) {
    bestMag = cascadeOnlyLift;
    dominant = 'cascade';
  }
  if (waterfallLift >= bestMag) {
    bestMag = waterfallLift;
    dominant = 'waterfall';
  }
  target.dominantSource = dominant;

  const liftNorm = Math.abs(target.liftMps) / 12.0;
  const maxSurgeDenom = finiteOr(
    cfg.terminatorMaxSurgeMps,
    DEFAULT_THERMAL_TUNING.terminatorMaxSurgeMps,
  );
  const surgeNorm = maxSurgeDenom > 0 ? Math.abs(target.surgeS) / maxSurgeDenom : 0;
  target.intensity = clamp01(Math.max(liftNorm, surgeNorm));

  return target;
}

export type { TerminatorPhase };
