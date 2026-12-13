// Scheme dispatch and public CPU functions for @arcward/light (plan section 9).

import {
  LIGHT_BLOCK_FLOATS,
  type LightFaultOptions,
  type LightSample,
  type RingSpec,
} from '@arcward/core';
import {
  artificialDuskDurationS,
  artificialLightInto,
  artificialPackUniforms,
} from './artificial/index.ts';
import { dayFractionAt, dayLengthS, getLightScheme, normS, timeForDayFraction } from './clock.ts';
import {
  type CompiledRingFaults,
  lightAtWithFaultsInto,
  lightUniformsWithFaults,
} from './faults/index.ts';
import { orbitalDuskDurationS, orbitalLightInto, orbitalPackUniforms } from './orbital.ts';
import { isPlainRecord } from './sanitize.ts';
import { squaresDuskDurationS, squaresLightInto, squaresPackUniforms } from './squares.ts';

export { dayFractionAt, dayLengthS, timeForDayFraction };

/** Allocates a reusable LightSample for per-frame `lightAtInto` / `lightAt(..., out)` calls. */
export function createLightSample(): LightSample {
  return { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
}

function writeDefaultSample(out: LightSample): LightSample {
  out.sunDirLocal[0] = 0;
  out.sunDirLocal[1] = 0;
  out.sunDirLocal[2] = 1;
  out.sunVisible = 1;
  out.skyLight = 1;
  return out;
}

/**
 * Duration of dusk (partial eclipse for shadow squares, sunset disc crossing for orbital,
 * dimming/beam fade for artificial) in seconds.
 */
export function duskDurationS(spec: RingSpec): number {
  const light = getLightScheme(spec);
  if (!light) return 0;
  switch (light.kind) {
    case 'squares':
      return isPlainRecord(light.plates) ? squaresDuskDurationS(spec, light.plates) : 0;
    case 'orbital':
      return isPlainRecord(light.orbit) ? orbitalDuskDurationS(spec, light.orbit) : 0;
    case 'artificial':
      return isPlainRecord(light.artificial) ? artificialDuskDurationS(light.artificial) : 0;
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
  faults?: CompiledRingFaults | LightFaultOptions,
): LightSample {
  if (faults !== undefined) {
    return lightAtWithFaultsInto(spec, absS, u, timeS, out, faults, repairedMask);
  }
  if (!isPlainRecord(out) || !Array.isArray(out.sunDirLocal) || out.sunDirLocal.length < 3) {
    throw new RangeError('lightAtInto: out must be a valid LightSample');
  }
  const light = getLightScheme(spec);
  if (!light) return writeDefaultSample(out);
  const sNorm = normS(absS, spec.circumferenceM);
  switch (light.kind) {
    case 'squares':
      return isPlainRecord(light.plates)
        ? squaresLightInto(spec, light.plates, sNorm, u, timeS, out)
        : writeDefaultSample(out);
    case 'orbital':
      return isPlainRecord(light.orbit)
        ? orbitalLightInto(spec, light.orbit, sNorm, timeS, out)
        : writeDefaultSample(out);
    case 'artificial':
      return isPlainRecord(light.artificial)
        ? artificialLightInto(spec, light.artificial, sNorm, u, timeS, out, repairedMask)
        : writeDefaultSample(out);
    default:
      return writeDefaultSample(out);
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
  faults?: CompiledRingFaults | LightFaultOptions,
): LightSample {
  return lightAtInto(spec, absS, u, timeS, out ?? createLightSample(), repairedMask, faults);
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
  faults?: CompiledRingFaults | LightFaultOptions,
): void {
  if (faults !== undefined) {
    lightUniformsWithFaults(spec, timeS, out, faults, repairedMask);
    return;
  }
  if (
    !out ||
    typeof out.length !== 'number' ||
    out.length < LIGHT_BLOCK_FLOATS ||
    typeof out.fill !== 'function'
  ) {
    throw new RangeError(
      `out must have length >= ${LIGHT_BLOCK_FLOATS}, got ${out ? out.length : String(out)}`,
    );
  }
  const light = getLightScheme(spec);
  if (!light) {
    out.fill(0, 0, LIGHT_BLOCK_FLOATS);
    return;
  }
  switch (light.kind) {
    case 'squares':
      if (!isPlainRecord(light.plates)) {
        out.fill(0, 0, LIGHT_BLOCK_FLOATS);
        return;
      }
      squaresPackUniforms(spec, light.plates, timeS, out);
      return;
    case 'orbital':
      if (!isPlainRecord(light.orbit)) {
        out.fill(0, 0, LIGHT_BLOCK_FLOATS);
        return;
      }
      orbitalPackUniforms(spec, light.orbit, timeS, out);
      return;
    case 'artificial':
      if (!isPlainRecord(light.artificial)) {
        out.fill(0, 0, LIGHT_BLOCK_FLOATS);
        return;
      }
      artificialPackUniforms(spec, light.artificial, timeS, out, repairedMask);
      return;
    default:
      out.fill(0, 0, LIGHT_BLOCK_FLOATS);
      return;
  }
}
