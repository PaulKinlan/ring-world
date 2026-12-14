// WeakMap-cached per-ring invariants & zero-allocation batch params for @arcward/light WASM paths (#6099).

import type { ArtificialLight, RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import {
  computeArtificialFlicker,
  computeArtificialMasks,
  specSeedHash32,
} from '../artificial/state.ts';
import { HALF_PI, TWO_PI } from '../constants.ts';
import {
  safeAlphaRad,
  safeDayFrac,
  safeFinite,
  safeFract,
  safeNonNeg,
  safePositive,
  safeRadiusM,
  safeRatio,
} from '../sanitize.ts';

export interface SquaresBatchParams {
  alpha: number;
  radiusM: number;
  pOverR: number;
  halfLen: number;
  count: number;
  slotAngle: number;
  slotPhase0: number;
}

export function makeSquaresBatchParams(): SquaresBatchParams {
  return {
    alpha: 0,
    radiusM: 1,
    pOverR: 0,
    halfLen: 0,
    count: 1,
    slotAngle: TWO_PI,
    slotPhase0: 0,
  };
}

interface SquaresInvariantCache {
  lightRef: RingSpec['light'];
  platesRef: unknown;
  starRef: RingSpec['star'];
  rawRadiusM: number;
  rawAlpha: number | undefined;
  rawPlateRadiusM: number;
  rawAngularLength: number;
  rawCount: number;
  rawPeriodS: number;
  rawPhase: number;
  valid: boolean;
  alpha: number;
  radiusM: number;
  pOverR: number;
  halfLen: number;
  count: number;
  slotAngle: number;
  dayS: number;
  basePhaseTurns: number;
}

const _squaresInvariantCache = new WeakMap<RingSpec, SquaresInvariantCache>();
const _scratchSquaresParams = makeSquaresBatchParams();

function getSquaresInvariant(spec: RingSpec): SquaresInvariantCache | null {
  if (spec?.light?.kind !== 'squares' || !spec.light.plates) return null;
  const light = spec.light;
  const plates = light.plates;
  const star = spec.star;
  const rawAlpha = star?.angularRadiusRad;

  const cached = _squaresInvariantCache.get(spec);
  if (
    cached &&
    cached.lightRef === light &&
    cached.platesRef === plates &&
    cached.starRef === star &&
    Object.is(cached.rawRadiusM, spec.radiusM) &&
    Object.is(cached.rawAlpha, rawAlpha) &&
    Object.is(cached.rawPlateRadiusM, plates.plateRadiusM) &&
    Object.is(cached.rawAngularLength, plates.angularLength) &&
    Object.is(cached.rawCount, plates.count) &&
    Object.is(cached.rawPeriodS, plates.periodS) &&
    Object.is(cached.rawPhase, plates.phase)
  ) {
    return cached.valid ? cached : null;
  }

  const radiusM = safeRadiusM(spec.radiusM);
  const alpha = safeAlphaRad(rawAlpha ?? 0);
  const pOverR = safeRatio(safeNonNeg(plates.plateRadiusM), radiusM, 0);
  const halfLen = 0.5 * safeNonNeg(plates.angularLength);
  const count = safePositive(plates.count, 1);
  const slotAngle = TWO_PI / count;
  const dayS =
    !Number.isFinite(plates.periodS) ||
    plates.periodS <= 0 ||
    !Number.isFinite(plates.count) ||
    plates.count <= 0
      ? 0
      : safeRatio(plates.periodS, plates.count, 0);
  // Frozen / degenerate shadow-plate rings bypass slot-azimuth subtraction in TS
  // (`squaresDayFractionAt` returns `safeFract(safePhase / TWO_PI)` directly), whereas
  // `light-kernel.wat` always subtracts `count * sNorm`; fall back to TS for 0-ULP parity.
  const valid =
    Number.isFinite(slotAngle) &&
    Math.abs(slotAngle) <= HALF_PI * 1e6 &&
    Math.abs(halfLen) <= 1e6 &&
    dayS > 0;
  const safePhase = safeFinite(plates.phase, 0);
  const basePhaseTurns = (count * safePhase) / TWO_PI;

  const entry: SquaresInvariantCache = {
    lightRef: light,
    platesRef: plates,
    starRef: star,
    rawRadiusM: spec.radiusM,
    rawAlpha,
    rawPlateRadiusM: plates.plateRadiusM,
    rawAngularLength: plates.angularLength,
    rawCount: plates.count,
    rawPeriodS: plates.periodS,
    rawPhase: plates.phase,
    valid,
    alpha,
    radiusM,
    pOverR,
    halfLen,
    count,
    slotAngle,
    dayS,
    basePhaseTurns,
  };
  _squaresInvariantCache.set(spec, entry);
  return valid ? entry : null;
}

/** Zero-allocation `squaresParams` lookup writing into `out` (internal WASM hot paths). */
export function squaresParamsFast(
  spec: RingSpec,
  timeS: number,
  out: SquaresBatchParams,
): SquaresBatchParams | null {
  const inv = getSquaresInvariant(spec);
  if (!inv) return null;
  out.alpha = inv.alpha;
  out.radiusM = inv.radiusM;
  out.pOverR = inv.pOverR;
  out.halfLen = inv.halfLen;
  out.count = inv.count;
  out.slotAngle = inv.slotAngle;
  out.slotPhase0 = safeFract(inv.basePhaseTurns + safeFinite(timeS, 0) / inv.dayS);
  return out;
}

export function squaresParams(spec: RingSpec, timeS: number): SquaresBatchParams | null {
  const res = squaresParamsFast(spec, timeS, _scratchSquaresParams);
  if (!res) return null;
  return {
    alpha: res.alpha,
    radiusM: res.radiusM,
    pOverR: res.pOverR,
    halfLen: res.halfLen,
    count: res.count,
    slotAngle: res.slotAngle,
    slotPhase0: res.slotPhase0,
  };
}

interface OrbitalInvariantCache {
  lightRef: RingSpec['light'];
  orbitRef: unknown;
  starRef: RingSpec['star'];
  rawTiltRad: number;
  rawAlpha: number | undefined;
  valid: boolean;
  tiltRad: number;
  alpha: number;
}

const _orbitalInvariantCache = new WeakMap<RingSpec, OrbitalInvariantCache>();

export function getOrbitalInvariant(spec: RingSpec): OrbitalInvariantCache | null {
  if (spec?.light?.kind !== 'orbital' || !spec.light.orbit) return null;
  const light = spec.light;
  const orbit = light.orbit;
  const star = spec.star;
  const rawAlpha = star?.angularRadiusRad;
  let inv = _orbitalInvariantCache.get(spec);
  if (
    !inv ||
    inv.lightRef !== light ||
    inv.orbitRef !== orbit ||
    inv.starRef !== star ||
    !Object.is(inv.rawTiltRad, orbit.tiltRad) ||
    !Object.is(inv.rawAlpha, rawAlpha)
  ) {
    const tiltRad = safeFinite(orbit.tiltRad, 0);
    inv = {
      lightRef: light,
      orbitRef: orbit,
      starRef: star,
      rawTiltRad: orbit.tiltRad,
      rawAlpha,
      valid: Math.abs(tiltRad) < 1e6,
      tiltRad,
      alpha: safeAlphaRad(rawAlpha ?? 0),
    };
    _orbitalInvariantCache.set(spec, inv);
  }
  return inv.valid ? inv : null;
}

export interface ArtificialBatchParams {
  deadMask: number;
  dimMask: number;
  globalFlicker: number;
  dimGain: number;
  isTrackSun: number;
  dayPhase: number;
}

export function makeArtificialBatchParams(): ArtificialBatchParams {
  return { deadMask: 0, dimMask: 0, globalFlicker: 1, dimGain: 1, isTrackSun: 0, dayPhase: 0 };
}

const _maskCache = { valid: false, s32: 0, cond: 0, rep: 0, deadMask: 0, dimMask: 0 };
const _flickerCache = {
  valid: false,
  s32: 0,
  timeS: 0,
  cond: 0,
  rep: 0,
  globalFlicker: 1,
  dimGain: 1,
};

interface ArtificialInvariantCache {
  lightRef: RingSpec['light'];
  artRef: unknown;
  rawRadiusM: number;
  radiusM: number;
}

const _artInvariantCache = new WeakMap<RingSpec, ArtificialInvariantCache>();

export function getArtRadiusM(spec: RingSpec): number {
  const light = spec.light;
  const art = light.kind === 'artificial' ? light.artificial : null;
  const cached = _artInvariantCache.get(spec);
  if (
    cached &&
    cached.lightRef === light &&
    cached.artRef === art &&
    Object.is(cached.rawRadiusM, spec.radiusM)
  ) {
    return cached.radiusM;
  }
  const radiusM = safeRadiusM(spec.radiusM);
  _artInvariantCache.set(spec, {
    lightRef: light,
    artRef: art,
    rawRadiusM: spec.radiusM,
    radiusM,
  });
  return radiusM;
}

/** Resolves cached segment masks and flicker envelope for WASM batch/scalar evaluation. */
export function resolveArtificialParamsCached(
  seed32: number,
  timeS: number,
  cond: number,
  repairedMask: number,
  masksOut: { deadMask: number; dimMask: number } | null,
  flickerOut: { globalFlicker: number; dimGain: number } | null,
): void {
  const s32 = seed32 >>> 0;
  const rep = repairedMask >>> 0;

  if (masksOut) {
    if (
      !_maskCache.valid ||
      _maskCache.s32 !== s32 ||
      _maskCache.rep !== rep ||
      !Object.is(_maskCache.cond, cond)
    ) {
      computeArtificialMasks(s32, cond, rep, _maskCache);
      _maskCache.valid = true;
      _maskCache.s32 = s32;
      _maskCache.cond = cond;
      _maskCache.rep = rep;
    }
    masksOut.deadMask = _maskCache.deadMask;
    masksOut.dimMask = _maskCache.dimMask;
  }

  if (flickerOut) {
    if (
      !_flickerCache.valid ||
      _flickerCache.s32 !== s32 ||
      _flickerCache.rep !== rep ||
      !Object.is(_flickerCache.cond, cond) ||
      !Object.is(_flickerCache.timeS, timeS)
    ) {
      computeArtificialFlicker(s32, timeS, cond, rep, _flickerCache);
      _flickerCache.valid = true;
      _flickerCache.s32 = s32;
      _flickerCache.timeS = timeS;
      _flickerCache.cond = cond;
      _flickerCache.rep = rep;
    }
    flickerOut.globalFlicker = _flickerCache.globalFlicker;
    flickerOut.dimGain = _flickerCache.dimGain;
  }
}

/** Resolves all artificial invariants and cached state into `out` for batch WASM dispatch. */
export function prepareArtificialBatchParams(
  spec: RingSpec,
  art: ArtificialLight,
  safeTimeS: number,
  repairedMask: number,
  out: ArtificialBatchParams,
): ArtificialBatchParams {
  const cond = Number.isFinite(art.condition) ? clamp(art.condition, 0, 1) : 0;
  out.dayPhase = safeDayFrac(safeTimeS, art.dayLengthS, art.phase);
  out.isTrackSun = art.kind === 'track-sun' ? 1 : 0;
  resolveArtificialParamsCached(specSeedHash32(spec), safeTimeS, cond, repairedMask, out, out);
  return out;
}

/** Dispatches `evalArtificialBatch` for a single chunk using prepared `ArtificialBatchParams`. */
export function dispatchArtificialBatch(
  evalBatch: (
    n: number,
    dead: number,
    dim: number,
    gf: number,
    dg: number,
    isTrackSun: number,
    dayPhase: number,
    radiusM: number,
  ) => void,
  chunk: number,
  p: ArtificialBatchParams,
  radiusM: number,
): void {
  evalBatch(
    chunk,
    p.deadMask | 0,
    p.dimMask | 0,
    p.globalFlicker,
    p.dimGain,
    p.isTrackSun,
    p.dayPhase,
    radiusM,
  );
}
