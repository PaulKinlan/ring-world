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
import { isLightTsFallbackForced } from './wasm/runtime.ts';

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

// Zero-allocation 1-slot last-call cache for unfaulted `lightAtInto` (#6586).
// Avoids recomputing identical `(spec, absS, u, timeS, repairedMask)` samples across ~111 render
// passes per frame. Scalars live in a single unboxed `Float64Array` (zero HeapNumber boxing on
// misses) and are compared with exact `Object.is` semantics (`sameNum`) so `-0`, `NaN`, or
// in-place `RingSpec` / sub-block mutations invalidate cleanly; outputs are copied into `out`.
// Layout: [0..6] absS, u, timeS, repairedMask, circM, radiusM, alpha;
//         [7..11] scheme params p0..p4; [12..16] dx, dy, dz, sunVis, sky.
const _c = new Float64Array(17);
let cKind: 0 | 1 | 2 | 3 = 0;
let cHasAlpha = false;
let cForceTs = false;
let cSpec: RingSpec | null = null;
let cLight: unknown = null;
let cSub: unknown = null;
let cStar: unknown = null;
let cSeed: unknown = null;
let cArtKind: unknown = null;

function sameNum(a: number, b: number): boolean {
  return a === b ? a !== 0 || 1 / a === 1 / b : Number.isNaN(a) && Number.isNaN(b);
}

function writeCachedSample(out: LightSample): LightSample {
  const dir = out.sunDirLocal;
  dir[0] = _c[12] as number;
  dir[1] = _c[13] as number;
  dir[2] = _c[14] as number;
  out.sunVisible = _c[15] as number;
  out.skyLight = _c[16] as number;
  return out;
}

function storeOut(out: LightSample): void {
  const dir = out.sunDirLocal;
  _c[12] = dir[0];
  _c[13] = dir[1];
  _c[14] = dir[2];
  _c[15] = out.sunVisible;
  _c[16] = out.skyLight;
}

function tryCachedLightInto(spec: RingSpec, repairedMask: number, out: LightSample): boolean {
  if (cSpec !== spec || !sameNum(_c[3] as number, repairedMask)) return false;
  const light = getLightScheme(spec);
  if (
    light === null ||
    cLight !== light ||
    cForceTs !== isLightTsFallbackForced() ||
    cStar !== spec.star ||
    !sameNum(_c[4] as number, spec.circumferenceM) ||
    !sameNum(_c[5] as number, spec.radiusM)
  ) {
    return false;
  }
  const alpha = spec.star?.angularRadiusRad;
  const hasAlpha = alpha !== undefined;
  if (cHasAlpha !== hasAlpha || (hasAlpha && !sameNum(_c[6] as number, alpha))) return false;
  if (cKind === 1 && light.kind === 'squares') {
    const p = light.plates;
    if (
      cSub === p &&
      sameNum(_c[7] as number, p.plateRadiusM) &&
      sameNum(_c[8] as number, p.angularLength) &&
      sameNum(_c[9] as number, p.count) &&
      sameNum(_c[10] as number, p.periodS) &&
      sameNum(_c[11] as number, p.phase)
    ) {
      writeCachedSample(out);
      return true;
    }
    return false;
  }
  if (cKind === 2 && light.kind === 'orbital') {
    const o = light.orbit;
    if (
      cSub === o &&
      sameNum(_c[7] as number, o.tiltRad) &&
      sameNum(_c[8] as number, o.dayLengthS) &&
      sameNum(_c[9] as number, o.phase)
    ) {
      writeCachedSample(out);
      return true;
    }
    return false;
  }
  if (cKind === 3 && light.kind === 'artificial') {
    const a = light.artificial;
    if (
      cSub === a &&
      Object.is(cSeed, spec.seed) &&
      Object.is(cArtKind, a.kind) &&
      sameNum(_c[7] as number, a.condition) &&
      sameNum(_c[8] as number, a.dayLengthS) &&
      sameNum(_c[9] as number, a.phase)
    ) {
      writeCachedSample(out);
      return true;
    }
  }
  return false;
}

function storeCommon(
  spec: RingSpec,
  light: unknown,
  forceTs: boolean,
  absS: number,
  u: number,
  timeS: number,
  repairedMask: number,
  circM: number,
  out: LightSample,
): void {
  const star = spec.star;
  const alpha = star?.angularRadiusRad;
  const hasAlpha = alpha !== undefined;
  cSpec = spec;
  cLight = light;
  cStar = star;
  cForceTs = forceTs;
  cHasAlpha = hasAlpha;
  _c[0] = absS;
  _c[1] = u;
  _c[2] = timeS;
  _c[3] = repairedMask;
  _c[4] = circM;
  _c[5] = spec.radiusM;
  _c[6] = hasAlpha ? alpha : 0;
  storeOut(out);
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
  // Check the fastest-changing coordinate first so varying-position misses reject in one compare.
  if (
    cKind !== 0 &&
    sameNum(_c[0] as number, absS) &&
    sameNum(_c[2] as number, timeS) &&
    sameNum(_c[1] as number, u) &&
    tryCachedLightInto(spec, repairedMask, out)
  ) {
    return out;
  }
  const light = getLightScheme(spec);
  if (!light) return writeDefaultSample(out);
  const circM = spec.circumferenceM;
  const sNorm = normS(absS, circM);
  const forceTs = isLightTsFallbackForced();
  switch (light.kind) {
    case 'squares': {
      const plates = light.plates;
      if (!isPlainRecord(plates)) return writeDefaultSample(out);
      squaresLightInto(spec, plates, sNorm, u, timeS, out);
      cKind = 1;
      cSub = plates;
      _c[7] = plates.plateRadiusM;
      _c[8] = plates.angularLength;
      _c[9] = plates.count;
      _c[10] = plates.periodS;
      _c[11] = plates.phase;
      storeCommon(spec, light, forceTs, absS, u, timeS, repairedMask, circM, out);
      return out;
    }
    case 'orbital': {
      const orbit = light.orbit;
      if (!isPlainRecord(orbit)) return writeDefaultSample(out);
      orbitalLightInto(spec, orbit, sNorm, timeS, out);
      cKind = 2;
      cSub = orbit;
      _c[7] = orbit.tiltRad;
      _c[8] = orbit.dayLengthS;
      _c[9] = orbit.phase;
      storeCommon(spec, light, forceTs, absS, u, timeS, repairedMask, circM, out);
      return out;
    }
    case 'artificial': {
      const art = light.artificial;
      if (!isPlainRecord(art)) return writeDefaultSample(out);
      artificialLightInto(spec, art, sNorm, u, timeS, out, repairedMask);
      cKind = 3;
      cSub = art;
      cSeed = spec.seed;
      cArtKind = art.kind;
      _c[7] = art.condition;
      _c[8] = art.dayLengthS;
      _c[9] = art.phase;
      storeCommon(spec, light, forceTs, absS, u, timeS, repairedMask, circM, out);
      return out;
    }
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
