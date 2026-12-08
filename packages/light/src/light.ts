// Scheme dispatch and public CPU functions for @arcward/light (plan section 9).

import { LIGHT_BLOCK_FLOATS, type LightSample, type RingSpec } from '@arcward/core';
import { floorMod, fract } from '@arcward/detmath';
import { LIGHT_KIND_ARTIFICIAL, MIN_ALPHA_RAD, NIGHT_SKY_FLOOR, TWO_PI } from './constants.ts';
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
  return floorMod(absS, circumferenceM) / circumferenceM;
}

/** Length of one local day in seconds for any light scheme. */
export function dayLengthS(spec: RingSpec): number {
  switch (spec.light.kind) {
    case 'squares':
      return squaresDayLengthS(spec.light.plates);
    case 'orbital':
      return orbitalDayLengthS(spec.light.orbit);
    case 'artificial':
      return spec.light.artificial.dayLengthS;
  }
}

/** Local day fraction in [0, 1) at (absS, timeS): 0 = midnight, 0.5 = noon. */
export function dayFractionAt(spec: RingSpec, absS: number, timeS: number): number {
  const sNorm = normS(absS, spec.circumferenceM);
  switch (spec.light.kind) {
    case 'squares':
      return squaresDayFractionAt(spec.light.plates, sNorm, timeS);
    case 'orbital':
      return orbitalDayFractionAt(spec.light.orbit, sNorm, timeS);
    case 'artificial': {
      const a = spec.light.artificial;
      return fract(timeS / a.dayLengthS + a.phase / TWO_PI);
    }
  }
}

/** Time in [0, dayLengthS) that puts the local clock at `absS` to `fraction` (for `?t=`). */
export function timeForDayFraction(spec: RingSpec, absS: number, fraction: number): number {
  const sNorm = normS(absS, spec.circumferenceM);
  switch (spec.light.kind) {
    case 'squares':
      return squaresTimeForDayFraction(spec.light.plates, sNorm, fraction);
    case 'orbital':
      return orbitalTimeForDayFraction(spec.light.orbit, sNorm, fraction);
    case 'artificial': {
      const a = spec.light.artificial;
      return fract(fraction - a.phase / TWO_PI) * a.dayLengthS;
    }
  }
}

/**
 * Duration of dusk (partial eclipse for shadow squares, sunset disc crossing for orbital)
 * in seconds. Returns 0 for the constant artificial fallback until task `light-artificial`.
 */
export function duskDurationS(spec: RingSpec): number {
  switch (spec.light.kind) {
    case 'squares':
      return squaresDuskDurationS(spec, spec.light.plates);
    case 'orbital':
      return orbitalDuskDurationS(spec, spec.light.orbit);
    case 'artificial':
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
): LightSample {
  const sNorm = normS(absS, spec.circumferenceM);
  switch (spec.light.kind) {
    case 'squares':
      return squaresLightInto(spec, spec.light.plates, sNorm, u, timeS, out);
    case 'orbital':
      return orbitalLightInto(spec, spec.light.orbit, sNorm, timeS, out);
    case 'artificial':
      // Constant fallback until task `light-artificial` (#35).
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
): LightSample {
  return lightAtInto(spec, absS, u, timeS, out ?? createLightSample());
}

/**
 * Packs the scheme-specific 16-float (`LIGHT_BLOCK_FLOATS`) light block of `FrameUniforms`
 * into `out`. Allocates nothing.
 */
export function lightUniforms(spec: RingSpec, timeS: number, out: Float32Array): void {
  if (out.length < LIGHT_BLOCK_FLOATS) {
    throw new RangeError(`out must have length >= ${LIGHT_BLOCK_FLOATS}, got ${out.length}`);
  }
  switch (spec.light.kind) {
    case 'squares':
      squaresPackUniforms(spec, spec.light.plates, timeS, out);
      return;
    case 'orbital':
      orbitalPackUniforms(spec, spec.light.orbit, timeS, out);
      return;
    case 'artificial': {
      const a = spec.light.artificial;
      out[0] = LIGHT_KIND_ARTIFICIAL;
      out[1] = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
      out[2] = (0.5 * spec.widthM) / spec.radiusM;
      out[3] = NIGHT_SKY_FLOOR;
      out[4] = a.kind === 'track-sun' ? 1 : 0;
      out[5] = fract(timeS / a.dayLengthS + a.phase / TWO_PI);
      out[6] = a.condition;
      out[7] = 0;
      out[8] = 0;
      out[9] = 0;
      out[10] = 0;
      out[11] = 0;
      out[12] = 0;
      out[13] = 0;
      out[14] = 0;
      out[15] = 0;
      return;
    }
  }
}
