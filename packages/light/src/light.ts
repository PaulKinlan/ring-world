// Scheme dispatch and public CPU functions for @arcward/light (plan section 9).

import { LIGHT_BLOCK_FLOATS, type LightSample, type RingSpec } from '@arcward/core';
import { floorMod } from '@arcward/detmath';
import {
  artificialDayFractionAt,
  artificialDayLengthS,
  artificialDuskDurationS,
  artificialLightInto,
  artificialPackUniforms,
  artificialTimeForDayFraction,
} from './artificial/index.ts';
import {
  orbitalDayFractionAt,
  orbitalDayLengthS,
  orbitalDuskDurationS,
  orbitalLightInto,
  orbitalPackUniforms,
  orbitalTimeForDayFraction,
} from './orbital.ts';
import {
  squaresDayFractionAt,
  squaresDayLengthS,
  squaresDuskDurationS,
  squaresLightInto,
  squaresPackUniforms,
  squaresTimeForDayFraction,
} from './squares.ts';

/** Allocates a reusable LightSample for per-frame `lightAtInto` / `lightAt(..., out)` calls. */
export function createLightSample(): LightSample {
  return { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
}

function normS(absS: number, circumferenceM: number): number {
  if (!Number.isFinite(absS) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return 0;
  }
  const f = floorMod(absS, circumferenceM) / circumferenceM;
  return f >= 1 || f < 0 ? 0 : f;
}

/** Length of one local day in seconds for any light scheme. */
export function dayLengthS(spec: RingSpec): number {
  const light = spec?.light;
  if (!light) return 0;
  switch (light.kind) {
    case 'squares':
      return squaresDayLengthS(light.plates);
    case 'orbital':
      return orbitalDayLengthS(light.orbit);
    case 'artificial':
      return artificialDayLengthS(light.artificial);
    default:
      return 0;
  }
}

/** Local day fraction in [0, 1) at (absS, timeS): 0 = midnight, 0.5 = noon. */
export function dayFractionAt(spec: RingSpec, absS: number, timeS: number): number {
  const light = spec?.light;
  if (!light) return 0;
  const sNorm = normS(absS, spec.circumferenceM);
  switch (light.kind) {
    case 'squares':
      return squaresDayFractionAt(light.plates, sNorm, timeS);
    case 'orbital':
      return orbitalDayFractionAt(light.orbit, sNorm, timeS);
    case 'artificial':
      return artificialDayFractionAt(light.artificial, sNorm, timeS);
    default:
      return 0;
  }
}

/** Time in [0, dayLengthS) that puts the local clock at `absS` to `fraction` (for `?t=`). */
export function timeForDayFraction(spec: RingSpec, absS: number, fraction: number): number {
  const light = spec?.light;
  if (!light) return 0;
  const sNorm = normS(absS, spec.circumferenceM);
  switch (light.kind) {
    case 'squares':
      return squaresTimeForDayFraction(light.plates, sNorm, fraction);
    case 'orbital':
      return orbitalTimeForDayFraction(light.orbit, sNorm, fraction);
    case 'artificial':
      return artificialTimeForDayFraction(light.artificial, sNorm, fraction);
    default:
      return 0;
  }
}

/**
 * Duration of dusk (partial eclipse for shadow squares, sunset disc crossing for orbital,
 * dimming/beam fade for artificial) in seconds.
 */
export function duskDurationS(spec: RingSpec): number {
  const light = spec?.light;
  if (!light) return 0;
  switch (light.kind) {
    case 'squares':
      return squaresDuskDurationS(spec, light.plates);
    case 'orbital':
      return orbitalDuskDurationS(spec, light.orbit);
    case 'artificial':
      return artificialDuskDurationS(light.artificial);
    default:
      return 0;
  }
}

/**
 * Evaluates lighting at `(absS, u, timeS)` directly into `out` without allocating.
 * Mutates `out.sunDirLocal` in place and returns `out`.
 */
export function lightAtInto(
  spec: RingSpec,
  absS: number,
  u: number,
  timeS: number,
  out: LightSample,
  repairedMask = 0,
): LightSample {
  if (!out?.sunDirLocal) {
    throw new RangeError('lightAtInto: out must be a valid LightSample');
  }
  const light = spec?.light;
  if (!light) {
    out.sunDirLocal[0] = 0;
    out.sunDirLocal[1] = 0;
    out.sunDirLocal[2] = 1;
    out.sunVisible = 1;
    out.skyLight = 1;
    return out;
  }
  const sNorm = normS(absS, spec.circumferenceM);
  switch (light.kind) {
    case 'squares':
      return squaresLightInto(spec, light.plates, sNorm, u, timeS, out);
    case 'orbital':
      return orbitalLightInto(spec, light.orbit, sNorm, timeS, out);
    case 'artificial':
      return artificialLightInto(spec, light.artificial, sNorm, u, timeS, out, repairedMask);
    default:
      out.sunDirLocal[0] = 0;
      out.sunDirLocal[1] = 0;
      out.sunDirLocal[2] = 1;
      out.sunVisible = 1;
      out.skyLight = 1;
      return out;
  }
}

/**
 * Evaluates lighting at `(absS, u, timeS)`. Pass a reusable `out` sample for allocation-free
 * per-frame evaluation (or call `lightAtInto` directly).
 */
export function lightAt(
  spec: RingSpec,
  absS: number,
  u: number,
  timeS: number,
  out?: LightSample,
  repairedMask = 0,
): LightSample {
  return lightAtInto(spec, absS, u, timeS, out ?? createLightSample(), repairedMask);
}

/**
 * Packs the scheme-specific 16-float (`LIGHT_BLOCK_FLOATS`) light block of `FrameUniforms`
 * into `out`. Allocates nothing.
 */
export function lightUniforms(
  spec: RingSpec,
  timeS: number,
  out: Float32Array,
  repairedMask = 0,
): void {
  if (!out || out.length < LIGHT_BLOCK_FLOATS) {
    throw new RangeError(
      `out must have length >= ${LIGHT_BLOCK_FLOATS}, got ${out ? out.length : String(out)}`,
    );
  }
  const light = spec?.light;
  if (!light) {
    out.fill(0, 0, LIGHT_BLOCK_FLOATS);
    return;
  }
  switch (light.kind) {
    case 'squares':
      squaresPackUniforms(spec, light.plates, timeS, out);
      return;
    case 'orbital':
      orbitalPackUniforms(spec, light.orbit, timeS, out);
      return;
    case 'artificial':
      artificialPackUniforms(spec, light.artificial, timeS, out, repairedMask);
      return;
    default:
      out.fill(0, 0, LIGHT_BLOCK_FLOATS);
      return;
  }
}
