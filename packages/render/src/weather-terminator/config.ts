// Pure TypeScript visual parameter solver and uniform packer for Ringworld Shadow-Square
// Terminator Microclimates (`?flags=terminator-weather`, docs/tasks/terminator-microclimate.md, #1106).
//
// Zero per-frame heap allocations; zero `ringClass` branching; zero `Date.now`/`Math.random`.
import { absS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import {
  ARTIFICIAL_SEGMENTS,
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
} from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating terminator weather rendering and audio/caption wiring. */
export const TERMINATOR_WEATHER_FLAG = 'terminator-weather';

/** Hue-preserving peak HDR cap applied in `twClampHdr`. */
export const TERMINATOR_WEATHER_HDR_CAP = 2.6;

/** 4 x vec4<f32> = 16 floats = 64 bytes uniform block (`TerminatorWeatherUniforms`). */
export const TERMINATOR_WEATHER_UNIFORM_FLOATS = 16;
export const TERMINATOR_WEATHER_UNIFORM_BYTES = TERMINATOR_WEATHER_UNIFORM_FLOATS * 4;

/** Active shadow-edge phase evaluated for visual mist/dew/gust shading. */
export type TerminatorVisualPhase = 'none' | 'dawn' | 'dusk';

/** Pre-allocated visual state written every frame by `evaluateTerminatorVisualInto`. */
export interface TerminatorVisualState {
  phase: TerminatorVisualPhase;
  /** `+1` dawn, `-1` dusk, `0` inactive. */
  phaseSign: number;
  penumbra: number;
  mistDensity: number;
  mistHeightM: number;
  dewGlint: number;
  gustLevel: number;
  gustDirS: number;
  sunDirS: number;
  sunDirU: number;
  sunDirH: number;
  mistColorR: number;
  mistColorG: number;
  mistColorB: number;
}

/** Optional debug/test overrides so deterministic WebGPU tests can lock dawn, dusk, or noon. */
export interface TerminatorWeatherVisualOverride {
  readonly phase?: TerminatorVisualPhase;
  readonly mistDensity?: number;
  readonly mistHeightM?: number;
  readonly dewGlint?: number;
  readonly gustLevel?: number;
  readonly penumbra?: number;
}

const lightNow = createLightSample();
const lightPrev = createLightSample();
const lightNext = createLightSample();

const PENUMBRA_EPS = 1e-4;
const RATE_EPS = 1e-4;
const EARTH_SCALE_HEIGHT_M = 8_500;
const AIR_THICKNESS_1G_M = 30_000;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0) || !Number.isFinite(x)) return 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lightPeriodS(spec: RingSpec): number {
  if (spec.light.kind === 'squares') {
    const p = spec.light.plates.periodS;
    if (Number.isFinite(p) && p > 0) return p;
  }
  const dayS = dayLengthS(spec);
  return Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
}

function airThicknessM(spec: RingSpec): number {
  const g = Math.max(0.1, Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1);
  const scaled = AIR_THICKNESS_1G_M / g;
  if (!Number.isFinite(spec.rimWallHeightM)) return scaled;
  return Math.min(scaled, Math.max(100, spec.rimWallHeightM * 0.95));
}

function airDensityApprox(spec: RingSpec, heightM: number): number {
  const d0 = spec.atmosphere?.density ?? 0;
  if (!Number.isFinite(d0) || d0 <= 0) return 0;
  const topM = airThicknessM(spec);
  if (!(topM > 0) || !Number.isFinite(heightM) || heightM >= topM) return 0;
  const g = Math.max(0.1, Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1);
  const scaleH = EARTH_SCALE_HEIGHT_M / g;
  const base = d0 * Math.exp(-Math.max(0, heightM) / scaleH);
  const fadeStart = topM * 0.85;
  if (heightM <= fadeStart) return base;
  const t = (heightM - fadeStart) / (topM - fadeStart);
  return base * (1 - t * t * (3 - 2 * t));
}

/** Deterministic 32-bit hash of a RingSpec seed for shader salt. */
export function seedToUnit(seed: RingSpec['seed']): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return (((lo ^ Math.imul(hi, 0x9e3779b9)) >>> 0) >>> 8) / 16_777_216;
  }
  return 0.375;
}

/** Allocates a reusable `TerminatorVisualState` scratch struct. */
export function createTerminatorVisualState(): TerminatorVisualState {
  return {
    phase: 'none',
    phaseSign: 0,
    penumbra: 0,
    mistDensity: 0,
    mistHeightM: 0,
    dewGlint: 0,
    gustLevel: 0,
    gustDirS: 0,
    sunDirS: 0,
    sunDirU: 0,
    sunDirH: 1,
    mistColorR: 0,
    mistColorG: 0,
    mistColorB: 0,
  };
}

function resetVisual(out: TerminatorVisualState): TerminatorVisualState {
  out.phase = 'none';
  out.phaseSign = 0;
  out.penumbra = 0;
  out.mistDensity = 0;
  out.mistHeightM = 0;
  out.dewGlint = 0;
  out.gustLevel = 0;
  out.gustDirS = 0;
  out.sunDirS = 0;
  out.sunDirU = 0;
  out.sunDirH = 1;
  out.mistColorR = 0;
  out.mistColorG = 0;
  out.mistColorB = 0;
  return out;
}

/**
 * Evaluates visual terminator mist, dew glint, and dusk gust haze parameters directly into `out`
 * without allocating. Returns exact zeros in vacuum, at noon/midnight, above the atmospheric
 * microclimate ceiling, or on non-finite inputs.
 */
export function evaluateTerminatorVisualInto(
  spec: RingSpec,
  absSM: number,
  uM: number,
  heightM: number,
  timeS: number,
  cylinderSources: boolean,
  repairedMask = 0,
  out: TerminatorVisualState = createTerminatorVisualState(),
  override: TerminatorWeatherVisualOverride | null = null,
): TerminatorVisualState {
  resetVisual(out);

  if (
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.radiusM) ||
    spec.radiusM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0 ||
    !Number.isFinite(absSM) ||
    !Number.isFinite(uM) ||
    !Number.isFinite(heightM) ||
    !Number.isFinite(timeS)
  ) {
    return out;
  }

  const rho = airDensityApprox(spec, heightM);
  const topM = airThicknessM(spec);
  if (!(rho > 0) || !(topM > 0) || heightM >= topM) {
    return out;
  }

  const periodS = lightPeriodS(spec);
  const tWrapped = periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const wrappedAbsS = floorMod(absSM, spec.circumferenceM);
  const mask = Number.isFinite(repairedMask) ? repairedMask >>> 0 : 0;

  // Compute star colour & sun direction even when visual override is supplied.
  frameLightAtInto(spec, wrappedAbsS, uM, tWrapped, lightNow, cylinderSources, mask);
  out.sunDirS = Number.isFinite(lightNow.sunDirLocal[0]) ? lightNow.sunDirLocal[0] : 0;
  out.sunDirU = Number.isFinite(lightNow.sunDirLocal[1]) ? lightNow.sunDirLocal[1] : 0;
  out.sunDirH = Number.isFinite(lightNow.sunDirLocal[2]) ? lightNow.sunDirLocal[2] : 1;

  const starR = Number.isFinite(spec.star.colorRGB[0]) ? clamp(spec.star.colorRGB[0], 0.2, 2.0) : 1;
  const starG = Number.isFinite(spec.star.colorRGB[1]) ? clamp(spec.star.colorRGB[1], 0.2, 2.0) : 1;
  const starB = Number.isFinite(spec.star.colorRGB[2]) ? clamp(spec.star.colorRGB[2], 0.2, 2.0) : 1;

  if (override?.phase !== undefined) {
    if (override.phase === 'none') return resetVisual(out);
    const isDawn = override.phase === 'dawn';
    out.phase = override.phase;
    out.phaseSign = isDawn ? 1 : -1;
    out.penumbra = clamp01(override.penumbra ?? 0.9);
    out.mistDensity = clamp01(override.mistDensity ?? (isDawn ? 0.55 : 0.24));
    out.mistHeightM = Math.max(8, override.mistHeightM ?? (isDawn ? 72 : 46));
    out.dewGlint = clamp01(override.dewGlint ?? (isDawn ? 0.65 : 0.12));
    out.gustLevel = clamp01(override.gustLevel ?? (isDawn ? 0.25 : 0.78));
    out.gustDirS = isDawn ? 1 : -1;
    assignMistColor(out, isDawn, starR, starG, starB);
    return out;
  }

  let schemeScale = 1.0;
  let isDegradedArtificial = false;
  if (spec.light.kind === 'artificial') {
    const cond = Number.isFinite(spec.light.artificial.condition)
      ? clamp01(spec.light.artificial.condition)
      : 0;
    const validMask = mask & ((1 << ARTIFICIAL_SEGMENTS) - 1);
    if (spec.light.artificial.kind === 'axis-line') {
      const segIndex = Math.min(
        ARTIFICIAL_SEGMENTS - 1,
        Math.max(0, Math.floor((wrappedAbsS / spec.circumferenceM) * ARTIFICIAL_SEGMENTS)),
      );
      const localRepaired = ((validMask >>> segIndex) & 1) !== 0;
      schemeScale = localRepaired ? 1.0 : cond;
      isDegradedArtificial = !localRepaired && cond < 0.999;
    } else {
      schemeScale = validMask !== 0 ? 1.0 : cond;
      isDegradedArtificial = cond < 0.999;
    }
    if (schemeScale <= 0) return resetVisual(out);
    const frac = dayFractionAt(spec, wrappedAbsS, tWrapped);
    const inDawnOrDusk = (frac > 0.15 && frac < 0.4) || (frac > 0.6 && frac < 0.85);
    if (!inDawnOrDusk) return resetVisual(out);
  }

  const rawDuskS = duskDurationS(spec);
  const validDusk = Number.isFinite(rawDuskS) && rawDuskS > 0;
  const dtProbe = validDusk ? clamp(rawDuskS * 0.05, 1, 60) : 5;
  const safeDuskS = validDusk ? rawDuskS : 100;

  frameLightAtInto(spec, wrappedAbsS, uM, tWrapped - dtProbe, lightPrev, cylinderSources, mask);
  frameLightAtInto(spec, wrappedAbsS, uM, tWrapped + dtProbe, lightNext, cylinderSources, mask);

  const sunNow = clamp01(lightNow.sunVisible);
  const sunPrev = clamp01(lightPrev.sunVisible);
  const sunNext = clamp01(lightNext.sunVisible);
  const penumbra = 4 * sunNow * (1 - sunNow);
  let rate = ((sunNext - sunPrev) / (2 * dtProbe)) * safeDuskS;

  if (isDegradedArtificial) {
    const dtMacro = periodS > 0 ? Math.min(safeDuskS * 0.45, periodS * 0.2) : safeDuskS * 0.45;
    frameLightAtInto(spec, wrappedAbsS, uM, tWrapped - dtMacro, lightPrev, cylinderSources, mask);
    frameLightAtInto(spec, wrappedAbsS, uM, tWrapped + dtMacro, lightNext, cylinderSources, mask);
    const macroDelta = clamp01(lightNext.sunVisible) - clamp01(lightPrev.sunVisible);
    if (Math.abs(macroDelta) <= 0.15) return resetVisual(out);
    rate = macroDelta;
  }

  if (penumbra <= PENUMBRA_EPS || Math.abs(rate) <= RATE_EPS) {
    return resetVisual(out);
  }

  const g = Math.max(0.1, Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1);
  const ceilingM = Math.min(topM, clamp((EARTH_SCALE_HEIGHT_M / g) * 0.45, 600, 4500));
  if (heightM >= ceilingM) return resetVisual(out);

  const topTaper = 1 - smoothstep(ceilingM * 0.7, ceilingM, heightM);
  const strength = penumbra * Math.min(1.5, rho) * topTaper * schemeScale;
  if (!(strength > 0)) return resetVisual(out);

  // Coarse ring moisture baseline derived from ocean fraction (keeps render decoupled from worldgen).
  const oceanFrac = Number.isFinite(spec.oceanFraction) ? clamp01(spec.oceanFraction) : 0.45;
  const moisture = clamp01(0.28 + 0.62 * oceanFrac);
  const isDawn = rate > 0;

  out.phase = isDawn ? 'dawn' : 'dusk';
  out.phaseSign = isDawn ? 1 : -1;
  out.penumbra = penumbra;
  out.mistHeightM = (28 + 72 * moisture) * (0.35 + 0.65 * penumbra) * schemeScale;
  out.mistDensity = clamp01((isDawn ? 0.68 : 0.28) * strength * moisture);
  out.dewGlint = clamp01((isDawn ? 0.78 : 0.18) * strength * moisture);
  out.gustLevel = clamp01((isDawn ? 0.3 : 0.76) * strength);
  out.gustDirS = isDawn ? 1 : -1;
  assignMistColor(out, isDawn, starR, starG, starB);
  return out;
}

function assignMistColor(
  out: TerminatorVisualState,
  isDawn: boolean,
  starR: number,
  starG: number,
  starB: number,
): void {
  if (isDawn) {
    // Warm golden-rose morning mist illuminated by grazing starlight.
    out.mistColorR = 0.88 * starR;
    out.mistColorG = 0.74 * starG;
    out.mistColorB = 0.64 * starB;
  } else {
    // Cool slate-violet dusk cooling haze with subtle amber edge tint.
    out.mistColorR = 0.46 * starR;
    out.mistColorG = 0.52 * starG;
    out.mistColorB = 0.66 * starB;
  }
}

/**
 * Returns the number of alternating `(land + window)` strip pairs for an O'Neill Option B cylinder
 * (`0` on open rings and Option A continuous-land cylinders). Normalizes even `bands: 6`, odd
 * `bands: 3`, and omitted `bands` on `oneill-banded-v1` -> `3` pairs (`3L+3W`).
 */
export function terminatorWeatherOneillBandPairCount(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  if ('generator' in ring && ring.generator === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` lies over an O'Neill Option B (`ends === 'caps'`, `3L+3W`) structural
 * Glass Window Strip where dawn valley mist and ground dewdrop micro-glint cannot pool.
 * Always `false` on open Ringworlds and Option A continuous-land cylinders.
 */
export function isTerminatorWeatherOnOneillWindow(
  ring:
    | Partial<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = terminatorWeatherOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const sNorm = floorMod(absS(pos) / circ, 1);
  const stripRing =
    windowBandPairCount(ring) > 0 ? ring : ({ ends: 'caps', bands: pairs * 2 } as const);
  return isOneillWindowStrip(stripRing, sNorm);
}

/**
 * Packs `TerminatorVisualState` into a 16-float (`64 B`) GPU uniform buffer without allocating.
 */
export function packTerminatorVisualUniforms(
  out: Float32Array,
  state: Readonly<TerminatorVisualState>,
  camHeightM: number,
  timeS: number,
  seedUnit: number,
  reducedMotion = false,
): void {
  const safeH = Number.isFinite(camHeightM) ? camHeightM : 0;
  const safeT = reducedMotion ? 0 : Number.isFinite(timeS) ? floorMod(timeS, 86_400) : 0;

  // vec4 metrics: mistDensity, mistHeightM, dewGlint, gustLevel
  out[0] = state.mistDensity;
  out[1] = state.mistHeightM;
  out[2] = state.dewGlint;
  out[3] = state.gustLevel;

  // vec4 env: camHeightM, wrappedTimeS, phaseSign, penumbra
  out[4] = safeH;
  out[5] = safeT;
  out[6] = state.phaseSign;
  out[7] = state.penumbra;

  // vec4 mistColor: rgb + seedUnit
  out[8] = state.mistColorR;
  out[9] = state.mistColorG;
  out[10] = state.mistColorB;
  out[11] = Number.isFinite(seedUnit) ? seedUnit : 0.375;

  // vec4 sunAndGust: sunDirLocal.xyz + gustDirS
  out[12] = state.sunDirS;
  out[13] = state.sunDirU;
  out[14] = state.sunDirH;
  out[15] = state.gustDirS;
}
