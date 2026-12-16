// Zero-import WAT/WASM runtime and pure-TS helper hooks for sim/weather-terminator (#736).
import { floorMod, type RingSpec } from '@arcward/core';
import { safeGravityG } from '../../craft/physics.ts';
import {
  AIR_THICKNESS_1G_M,
  ATMOSPHERE_FADE_FRACTION,
  EARTH_SCALE_HEIGHT_M,
} from '../../craft/tuning.ts';
import {
  DEFAULT_TERMINATOR_WEATHER_TUNING,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
  type TerminatorWeatherTuning,
} from '../types.ts';
import { TERMINATOR_KERNEL_WASM_B64 } from './bytes.ts';

export const TERMINATOR_WASM_MAX_BATCH = 512;

const MIN_ALPHA_RAD = 1e-6;
const DEFAULT_WETNESS = 0.45;
const DEFAULT_TEMP_C = 14;
const PHASE_NAMES = ['none', 'dawn', 'dusk'] as const;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array((validLen * 3) >> 2);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

export interface TerminatorKernelExports {
  readonly mem: WebAssembly.Memory;
  evalSample(
    absS: number,
    u: number,
    heightM: number,
    aglM: number,
    timeS: number,
    wetness: number,
    tempC: number,
  ): number;
  evalBatch(n: number, timeS: number): void;
}

export interface TerminatorWasmRuntime {
  readonly byteLength: number;
  readonly exports: TerminatorKernelExports;
  readonly header: Float64Array;
  readonly scalarOut: Float64Array;
  readonly inAbsS: Float64Array;
  readonly inU: Float64Array;
  readonly inHeightM: Float64Array;
  readonly inAglM: Float64Array;
  readonly inWetness: Float64Array;
  readonly inTempC: Float64Array;
  readonly outAirDensity: Float64Array;
  readonly outPenumbra: Float64Array;
  readonly outMistDensity: Float64Array;
  readonly outMistHeightM: Float64Array;
  readonly outDewGlint: Float64Array;
  readonly outGustMps: Float64Array;
  readonly outGustS: Float64Array;
  readonly outGustU: Float64Array;
  readonly outMoisture: Float64Array;
  readonly outAudioGustLevel: Float64Array;
  readonly outPhase: Uint8Array;
}

const IDLE_DISPOSE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedModuleByteLength = 0;
let cachedRuntime: TerminatorWasmRuntime | null | undefined;
let forceTsFallback = false;
let defaultTuningLoaded = false;
let lastBigintSeed: bigint | undefined;
let lastBigintSeedPhase = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

export function disposeTerminatorWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
  defaultTuningLoaded = false;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeTerminatorWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

function initRuntime(): TerminatorWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  defaultTuningLoaded = false;
  try {
    if (cachedModule === null) {
      const bytes = decodeBase64(TERMINATOR_KERNEL_WASM_B64);
      if (bytes.byteLength === 0) return null;
      cachedModule = new WebAssembly.Module(bytes as BufferSource);
      cachedModuleByteLength = bytes.byteLength;
    }
    const inst = new WebAssembly.Instance(cachedModule, {});
    const exports = inst.exports as unknown as TerminatorKernelExports;
    const buf = exports.mem.buffer;
    const batchBase = 1024;
    const stride = TERMINATOR_WASM_MAX_BATCH * 8;
    return {
      byteLength: cachedModuleByteLength,
      exports,
      header: new Float64Array(buf, 0, 31),
      scalarOut: new Float64Array(buf, 256, 10),
      inAbsS: new Float64Array(buf, batchBase + 0 * stride, TERMINATOR_WASM_MAX_BATCH),
      inU: new Float64Array(buf, batchBase + 1 * stride, TERMINATOR_WASM_MAX_BATCH),
      inHeightM: new Float64Array(buf, batchBase + 2 * stride, TERMINATOR_WASM_MAX_BATCH),
      inAglM: new Float64Array(buf, batchBase + 3 * stride, TERMINATOR_WASM_MAX_BATCH),
      inWetness: new Float64Array(buf, batchBase + 4 * stride, TERMINATOR_WASM_MAX_BATCH),
      inTempC: new Float64Array(buf, batchBase + 5 * stride, TERMINATOR_WASM_MAX_BATCH),
      outAirDensity: new Float64Array(buf, batchBase + 6 * stride, TERMINATOR_WASM_MAX_BATCH),
      outPenumbra: new Float64Array(buf, batchBase + 7 * stride, TERMINATOR_WASM_MAX_BATCH),
      outMistDensity: new Float64Array(buf, batchBase + 8 * stride, TERMINATOR_WASM_MAX_BATCH),
      outMistHeightM: new Float64Array(buf, batchBase + 9 * stride, TERMINATOR_WASM_MAX_BATCH),
      outDewGlint: new Float64Array(buf, batchBase + 10 * stride, TERMINATOR_WASM_MAX_BATCH),
      outGustMps: new Float64Array(buf, batchBase + 11 * stride, TERMINATOR_WASM_MAX_BATCH),
      outGustS: new Float64Array(buf, batchBase + 12 * stride, TERMINATOR_WASM_MAX_BATCH),
      outGustU: new Float64Array(buf, batchBase + 13 * stride, TERMINATOR_WASM_MAX_BATCH),
      outMoisture: new Float64Array(buf, batchBase + 14 * stride, TERMINATOR_WASM_MAX_BATCH),
      outAudioGustLevel: new Float64Array(buf, batchBase + 15 * stride, TERMINATOR_WASM_MAX_BATCH),
      outPhase: new Uint8Array(buf, 66560, TERMINATOR_WASM_MAX_BATCH),
    };
  } catch {
    return null;
  }
}

export function setForceTerminatorTsFallback(disabled: boolean): void {
  forceTsFallback = disabled;
}

export function resetTerminatorWasmForTests(): void {
  clearIdleTimer();
  forceTsFallback = false;
  cachedRuntime = undefined;
  cachedModule = null;
  cachedModuleByteLength = 0;
  defaultTuningLoaded = false;
  lastBigintSeed = undefined;
  lastBigintSeedPhase = 0;
}

export function getTerminatorWasmMemoryBytesForTest(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

export function hasTerminatorWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

export function isTerminatorWasmActive(): boolean {
  return getTerminatorWasmRuntime() !== null;
}

export function getTerminatorWasmRuntime(): TerminatorWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initRuntime();
  }
  if (cachedRuntime) {
    touchIdleTimer();
  }
  return cachedRuntime;
}

function finiteNonNeg(v: number, fallback: number): number {
  return Number.isFinite(v) ? Math.max(0, v) : fallback;
}

function seedPhaseFromSpec(seed: RingSpec['seed']): number {
  if (typeof seed === 'bigint') {
    if (seed === lastBigintSeed) return lastBigintSeedPhase;
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    const phase = (((lo ^ Math.imul(hi, 0x9e3779b9)) >>> 0) >>> 8) / 16_777_216;
    lastBigintSeed = seed;
    lastBigintSeedPhase = phase;
    return phase;
  }
  return (0x811c9dc5 >>> 8) / 16_777_216;
}

function packSpecAndTuning(
  rt: TerminatorWasmRuntime,
  spec: RingSpec,
  tuning: Readonly<TerminatorWeatherTuning>,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.radiusM) ||
    spec.radiusM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0 ||
    !spec.light
  ) {
    return false;
  }

  const light = spec.light;
  const h = rt.header;
  const g = Math.max(0.1, safeGravityG(spec));
  const scaledThick = AIR_THICKNESS_1G_M / g;
  const rimH = spec.rimWallHeightM;
  const topM =
    typeof rimH === 'number' && Number.isFinite(rimH)
      ? Math.min(scaledThick, Math.max(100, rimH * 0.95))
      : scaledThick;
  const rawD0 = spec.atmosphere?.density ?? 0;
  const d0 = Number.isFinite(rawD0) && rawD0 > 0 ? rawD0 : 0;
  const scaleH = EARTH_SCALE_HEIGHT_M / g;

  const rawAlpha = spec.star?.angularRadiusRad ?? 0;
  const alpha = Number.isFinite(rawAlpha) ? Math.max(rawAlpha, MIN_ALPHA_RAD) : MIN_ALPHA_RAD;
  if (alpha > 1e4) return false;

  h[0] = spec.circumferenceM;
  h[1] = spec.widthM;
  h[2] = spec.radiusM;
  h[3] = d0;
  h[4] = scaleH;
  h[5] = topM;
  h[6] = topM * (1 - ATMOSPHERE_FADE_FRACTION);
  h[7] = seedPhaseFromSpec(spec.seed);
  h[9] = alpha;

  if (light.kind === 'squares') {
    const plates = light.plates;
    if (!plates || typeof plates !== 'object') return false;
    const rawPeriod = Number.isFinite(plates.periodS) && plates.periodS > 0 ? plates.periodS : 0;
    const rawCount = plates.count;
    const count = Number.isFinite(rawCount) && rawCount > 0 ? rawCount : 1;
    const dayS =
      rawPeriod > 0 && Number.isFinite(rawCount) && rawCount > 0 ? rawPeriod / rawCount : 0;
    const plateR =
      Number.isFinite(plates.plateRadiusM) && plates.plateRadiusM > 0 ? plates.plateRadiusM : 0;
    const pOverR = plateR / spec.radiusM;
    const halfLen =
      0.5 *
      (Number.isFinite(plates.angularLength) && plates.angularLength > 0
        ? plates.angularLength
        : 0);
    const phase = Number.isFinite(plates.phase) ? plates.phase : 0;
    if (!Number.isFinite(pOverR) || !Number.isFinite(dayS) || halfLen > 1e4) {
      return false;
    }
    h[8] = 0;
    h[10] = rawPeriod;
    h[11] = count;
    h[12] = pOverR;
    h[13] = halfLen;
    h[14] = phase;
    h[15] = dayS;
  } else if (light.kind === 'orbital') {
    const orbit = light.orbit;
    if (!orbit || typeof orbit !== 'object') return false;
    const dayS = Number.isFinite(orbit.dayLengthS) && orbit.dayLengthS > 0 ? orbit.dayLengthS : 0;
    const tiltRad = Number.isFinite(orbit.tiltRad) ? orbit.tiltRad : 0;
    const phase = Number.isFinite(orbit.phase) ? orbit.phase : 0;
    if (Math.abs(tiltRad) > 1e4) return false;
    h[8] = 1;
    h[10] = dayS;
    h[11] = tiltRad;
    h[12] = phase;
    h[13] = 0;
    h[14] = 0;
    h[15] = dayS;
  } else {
    return false;
  }

  if (tuning === DEFAULT_TERMINATOR_WEATHER_TUNING) {
    if (!defaultTuningLoaded) {
      h[16] = tuning.minCeilingM;
      h[17] = tuning.maxCeilingM;
      h[18] = tuning.ceilingScaleH;
      h[19] = tuning.duskMistRatio;
      h[20] = tuning.duskDewRatio;
      h[21] = tuning.baseMistHeightM;
      h[22] = tuning.moistureMistHeightM;
      h[23] = tuning.dewMaxAglM;
      h[24] = tuning.maxDawnMistDensity;
      h[25] = tuning.maxDawnDewGlint;
      h[26] = tuning.dawnMaxGustMps;
      h[27] = tuning.duskMaxGustMps;
      h[28] = tuning.rimSlopeStartNorm;
      h[29] = tuning.rimDownslopeMaxMps;
      h[30] = tuning.audioGustReferenceMps;
      defaultTuningLoaded = true;
    }
  } else {
    defaultTuningLoaded = false;
    const minC = finiteNonNeg(tuning.minCeilingM, DEFAULT_TERMINATOR_WEATHER_TUNING.minCeilingM);
    const rawMaxC = finiteNonNeg(tuning.maxCeilingM, DEFAULT_TERMINATOR_WEATHER_TUNING.maxCeilingM);
    h[16] = minC;
    h[17] = Math.max(minC, rawMaxC);
    h[18] = finiteNonNeg(tuning.ceilingScaleH, DEFAULT_TERMINATOR_WEATHER_TUNING.ceilingScaleH);
    h[19] = finiteNonNeg(tuning.duskMistRatio, DEFAULT_TERMINATOR_WEATHER_TUNING.duskMistRatio);
    h[20] = finiteNonNeg(tuning.duskDewRatio, DEFAULT_TERMINATOR_WEATHER_TUNING.duskDewRatio);
    h[21] = finiteNonNeg(tuning.baseMistHeightM, DEFAULT_TERMINATOR_WEATHER_TUNING.baseMistHeightM);
    h[22] = finiteNonNeg(
      tuning.moistureMistHeightM,
      DEFAULT_TERMINATOR_WEATHER_TUNING.moistureMistHeightM,
    );
    h[23] = finiteNonNeg(tuning.dewMaxAglM, DEFAULT_TERMINATOR_WEATHER_TUNING.dewMaxAglM);
    h[24] = finiteNonNeg(
      tuning.maxDawnMistDensity,
      DEFAULT_TERMINATOR_WEATHER_TUNING.maxDawnMistDensity,
    );
    h[25] = finiteNonNeg(tuning.maxDawnDewGlint, DEFAULT_TERMINATOR_WEATHER_TUNING.maxDawnDewGlint);
    h[26] = finiteNonNeg(tuning.dawnMaxGustMps, DEFAULT_TERMINATOR_WEATHER_TUNING.dawnMaxGustMps);
    h[27] = finiteNonNeg(tuning.duskMaxGustMps, DEFAULT_TERMINATOR_WEATHER_TUNING.duskMaxGustMps);
    const rimStart = Number.isFinite(tuning.rimSlopeStartNorm)
      ? Math.min(Math.max(tuning.rimSlopeStartNorm, 0), 1)
      : DEFAULT_TERMINATOR_WEATHER_TUNING.rimSlopeStartNorm;
    h[28] = rimStart;
    h[29] = finiteNonNeg(
      tuning.rimDownslopeMaxMps,
      DEFAULT_TERMINATOR_WEATHER_TUNING.rimDownslopeMaxMps,
    );
    h[30] = finiteNonNeg(
      tuning.audioGustReferenceMps,
      DEFAULT_TERMINATOR_WEATHER_TUNING.audioGustReferenceMps,
    );
  }
  return true;
}

/**
 * Evaluates a single Ringworld terminator microclimate sample via the synchronous WASM kernel.
 * Returns `false` when WebAssembly is unavailable/disabled or for unsupported schemes
 * (`artificial`, extreme tilt > 1e4 rad), allowing seamless pure-TS fallback.
 */
export function evaluateTerminatorMicroclimateWasmInto(
  spec: RingSpec,
  absS: number,
  u: number,
  heightM: number,
  aglM: number,
  timeS: number,
  opts: Readonly<TerminatorMicroclimateOptions> | undefined,
  out: TerminatorMicroclimateSample,
): boolean {
  const rt = getTerminatorWasmRuntime();
  if (!rt) return false;
  const tuning =
    opts?.tuning && typeof opts.tuning === 'object'
      ? opts.tuning
      : DEFAULT_TERMINATOR_WEATHER_TUNING;
  if (!packSpecAndTuning(rt, spec, tuning)) return false;

  const periodS = rt.header[10] ?? 0;
  const wrappedTimeS = Number.isFinite(timeS) && periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const wrappedAbsS = Number.isFinite(absS) ? floorMod(absS, spec.circumferenceM) : absS;
  const wet = opts?.wetness !== undefined ? opts.wetness : DEFAULT_WETNESS;
  const temp = opts?.tempC !== undefined ? opts.tempC : DEFAULT_TEMP_C;
  const phaseId = rt.exports.evalSample(wrappedAbsS, u, heightM, aglM, wrappedTimeS, wet, temp);
  const so = rt.scalarOut;
  out.phase = PHASE_NAMES[phaseId] ?? 'none';
  out.airDensity = so[0] ?? 0;
  out.penumbra = so[1] ?? 0;
  out.mistDensity = so[2] ?? 0;
  out.mistHeightM = so[3] ?? 0;
  out.dewGlint = so[4] ?? 0;
  out.gustMps = so[5] ?? 0;
  out.gustS = so[6] ?? 0;
  out.gustU = so[7] ?? 0;
  out.moisture = so[8] ?? 0;
  out.audioGustLevel = so[9] ?? 0;
  return true;
}

/**
 * Batch-evaluates `count` spatial points in chunks of up to 512 using one WASM call per chunk.
 * Returns `false` if WASM is disabled/unavailable or scheme requires the pure-TS path.
 */
export function evaluateTerminatorMicroclimateBatchWasmInto(
  spec: RingSpec,
  timeS: number,
  count: number,
  absS: Float64Array,
  u: Float64Array,
  heightM: Float64Array,
  aglM: Float64Array,
  outSamples: readonly TerminatorMicroclimateSample[],
  opts?: Readonly<TerminatorMicroclimateOptions>,
): boolean {
  const rt = getTerminatorWasmRuntime();
  if (!rt) return false;
  const tuning =
    opts?.tuning && typeof opts.tuning === 'object'
      ? opts.tuning
      : DEFAULT_TERMINATOR_WEATHER_TUNING;
  if (!packSpecAndTuning(rt, spec, tuning)) return false;

  const periodS = rt.header[10] ?? 0;
  const wrappedTimeS = Number.isFinite(timeS) && periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const n = Math.min(count, absS.length, u.length, heightM.length, aglM.length, outSamples.length);
  const wet = opts?.wetness !== undefined ? opts.wetness : DEFAULT_WETNESS;
  const temp = opts?.tempC !== undefined ? opts.tempC : DEFAULT_TEMP_C;

  for (let offset = 0; offset < n; offset += TERMINATOR_WASM_MAX_BATCH) {
    const chunk = Math.min(TERMINATOR_WASM_MAX_BATCH, n - offset);
    rt.inAbsS.set(absS.subarray(offset, offset + chunk));
    rt.inU.set(u.subarray(offset, offset + chunk));
    rt.inHeightM.set(heightM.subarray(offset, offset + chunk));
    rt.inAglM.set(aglM.subarray(offset, offset + chunk));
    rt.inWetness.fill(wet, 0, chunk);
    rt.inTempC.fill(temp, 0, chunk);
    rt.exports.evalBatch(chunk, wrappedTimeS);

    for (let i = 0; i < chunk; i++) {
      const dst = outSamples[offset + i];
      if (!dst) continue;
      dst.phase = PHASE_NAMES[rt.outPhase[i] ?? 0] ?? 'none';
      dst.airDensity = rt.outAirDensity[i] ?? 0;
      dst.penumbra = rt.outPenumbra[i] ?? 0;
      dst.mistDensity = rt.outMistDensity[i] ?? 0;
      dst.mistHeightM = rt.outMistHeightM[i] ?? 0;
      dst.dewGlint = rt.outDewGlint[i] ?? 0;
      dst.gustMps = rt.outGustMps[i] ?? 0;
      dst.gustS = rt.outGustS[i] ?? 0;
      dst.gustU = rt.outGustU[i] ?? 0;
      dst.moisture = rt.outMoisture[i] ?? 0;
      dst.audioGustLevel = rt.outAudioGustLevel[i] ?? 0;
    }
  }
  return true;
}
