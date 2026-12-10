// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/light` (#1599).
//
// `light-kernel.wasm` is 4,052 bytes (<= 4,096 B) with zero external host imports so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers, and Node.
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers) fall back transparently.
import type { RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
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
import { LIGHT_KERNEL_WASM_B64 } from './bytes.ts';

export const LIGHT_WASM_MAX_BATCH = 2048;

const BATCH_BASE_BYTES = 1024;
const ARRAY_STRIDE_BYTES = LIGHT_WASM_MAX_BATCH * 8; // 16,384 B

export interface LightKernelExports {
  readonly mem: WebAssembly.Memory;
  evalSquaresBatch(
    n: number,
    alpha: number,
    radiusM: number,
    pOverR: number,
    halfLen: number,
    count: number,
    slotAngle: number,
    slotPhase0: number,
  ): void;
  evalOrbitalBatch(n: number, alpha: number, tiltRad: number, spinPhaseRad: number): void;
  evalArtificialState(s32: number, timeS: number, cond: number, rep: number): void;
  evalArtificialBatch(
    n: number,
    s32: number,
    cond: number,
    rep: number,
    isTrackSun: number,
    dayPhase: number,
    timeS: number,
    radiusM: number,
  ): void;
}

export interface LightWasmRuntime {
  readonly exports: LightKernelExports;
  readonly f64: Float64Array;
  readonly i32: Int32Array;
  readonly sNormIn: Float64Array;
  readonly uIn: Float64Array;
  readonly outDirX: Float64Array;
  readonly outDirY: Float64Array;
  readonly outDirZ: Float64Array;
  readonly outSunVis: Float64Array;
  readonly outSkyLight: Float64Array;
}

let cachedRuntime: LightWasmRuntime | null | undefined;
let forceTsFallback = false;

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64Pure(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return decodeBase64Pure(b64);
}

function bindRuntimeViews(exports: LightKernelExports): LightWasmRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    f64: new Float64Array(buffer),
    i32: new Int32Array(buffer),
    sNormIn: new Float64Array(
      buffer,
      BATCH_BASE_BYTES + 0 * ARRAY_STRIDE_BYTES,
      LIGHT_WASM_MAX_BATCH,
    ),
    uIn: new Float64Array(buffer, BATCH_BASE_BYTES + 1 * ARRAY_STRIDE_BYTES, LIGHT_WASM_MAX_BATCH),
    outDirX: new Float64Array(
      buffer,
      BATCH_BASE_BYTES + 2 * ARRAY_STRIDE_BYTES,
      LIGHT_WASM_MAX_BATCH,
    ),
    outDirY: new Float64Array(
      buffer,
      BATCH_BASE_BYTES + 3 * ARRAY_STRIDE_BYTES,
      LIGHT_WASM_MAX_BATCH,
    ),
    outDirZ: new Float64Array(
      buffer,
      BATCH_BASE_BYTES + 4 * ARRAY_STRIDE_BYTES,
      LIGHT_WASM_MAX_BATCH,
    ),
    outSunVis: new Float64Array(
      buffer,
      BATCH_BASE_BYTES + 5 * ARRAY_STRIDE_BYTES,
      LIGHT_WASM_MAX_BATCH,
    ),
    outSkyLight: new Float64Array(
      buffer,
      BATCH_BASE_BYTES + 6 * ARRAY_STRIDE_BYTES,
      LIGHT_WASM_MAX_BATCH,
    ),
  };
}

/** Returns the cached synchronous WASM runtime, or `null` when unavailable or disabled. */
export function getLightWasmRuntime(): LightWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null && cachedRuntime.f64.buffer !== cachedRuntime.exports.mem.buffer) {
      cachedRuntime = bindRuntimeViews(cachedRuntime.exports);
    }
    return cachedRuntime;
  }
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const mod = new WebAssembly.Module(decodeBase64(LIGHT_KERNEL_WASM_B64));
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as LightKernelExports;
    cachedRuntime = bindRuntimeViews(exports);
  } catch {
    // Hosts disallowing synchronous Wasm compilation (e.g. Cloudflare Workers) fall back to TS.
    cachedRuntime = null;
  }
  return cachedRuntime;
}

/** Returns true when synchronous `light-kernel.wasm` is compiled and active. */
export function hasLightWasmRuntime(): boolean {
  return getLightWasmRuntime() !== null;
}

/** Test-only toggle forcing pure TypeScript fallback paths to verify bit-exact parity. */
export function setForceLightTsFallback(force: boolean): void {
  forceTsFallback = force;
}

function squaresParams(spec: RingSpec, timeS: number) {
  if (spec?.light?.kind !== 'squares' || !spec.light.plates) return null;
  const plates = spec.light.plates;
  const radiusM = safeRadiusM(spec.radiusM);
  const alpha = safeAlphaRad(spec.star?.angularRadiusRad ?? 0);
  const pOverR = safeRatio(safeNonNeg(plates.plateRadiusM), radiusM, 0);
  const halfLen = 0.5 * safeNonNeg(plates.angularLength);
  const count = safePositive(plates.count, 1);
  const slotAngle = TWO_PI / count;
  if (
    !Number.isFinite(slotAngle) ||
    Math.abs(slotAngle) > HALF_PI * 1e6 ||
    Math.abs(halfLen) > 1e6
  ) {
    return null;
  }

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
  if (dayS <= 0) return null;
  const safePhase = safeFinite(plates.phase, 0);
  const slotPhase0 = safeFract((count * safePhase) / TWO_PI + safeFinite(timeS, 0) / dayS);

  return { alpha, radiusM, pOverR, halfLen, count, slotAngle, slotPhase0 };
}

/** Evaluates Scheme A shadow-squares lighting via synchronous WASM (`false` if fallback required). */
export function evalSquaresLightWasmInto(
  spec: RingSpec,
  sNorm: number,
  u: number,
  timeS: number,
  outDir: [number, number, number],
  outSample: { sunVisible: number; skyLight: number },
): boolean {
  if (!outDir || !outSample) return false;
  const rt = getLightWasmRuntime();
  if (!rt) return false;
  const params = squaresParams(spec, timeS);
  if (!params) return false;

  const safeSNorm = safeFinite(sNorm, 0);
  const safeU = safeFinite(u, 0);
  if (Math.abs(safeSNorm) >= 1e6 || Math.abs(safeU / params.radiusM) > 1e100) return false;

  rt.sNormIn[0] = safeSNorm;
  rt.uIn[0] = safeU;
  try {
    rt.exports.evalSquaresBatch(
      1,
      params.alpha,
      params.radiusM,
      params.pOverR,
      params.halfLen,
      params.count,
      params.slotAngle,
      params.slotPhase0,
    );
  } catch {
    return false;
  }

  outDir[0] = rt.outDirX[0] as number;
  outDir[1] = rt.outDirY[0] as number;
  outDir[2] = rt.outDirZ[0] as number;
  outSample.sunVisible = rt.outSunVis[0] as number;
  outSample.skyLight = rt.outSkyLight[0] as number;
  return true;
}

/** Evaluates Scheme B orbital lighting via synchronous WASM (`false` if fallback required). */
export function evalOrbitalLightWasmInto(
  spec: RingSpec,
  sNorm: number,
  timeS: number,
  outDir: [number, number, number],
  outSample: { sunVisible: number; skyLight: number },
): boolean {
  if (spec?.light?.kind !== 'orbital' || !spec.light.orbit || !outDir || !outSample) {
    return false;
  }
  const rt = getLightWasmRuntime();
  if (!rt) return false;

  const orbit = spec.light.orbit;
  const tiltRad = safeFinite(orbit.tiltRad, 0);
  const safeSNorm = safeFinite(sNorm, 0);
  if (Math.abs(tiltRad) >= 1e6 || Math.abs(safeSNorm) >= 1e6) return false;

  const alpha = safeAlphaRad(spec.star?.angularRadiusRad ?? 0);
  const spinPhaseRad = safeDayFrac(timeS, orbit.dayLengthS, orbit.phase) * TWO_PI;

  rt.sNormIn[0] = safeSNorm;
  try {
    rt.exports.evalOrbitalBatch(1, alpha, tiltRad, spinPhaseRad);
  } catch {
    return false;
  }

  outDir[0] = rt.outDirX[0] as number;
  outDir[1] = rt.outDirY[0] as number;
  outDir[2] = rt.outDirZ[0] as number;
  outSample.sunVisible = rt.outSunVis[0] as number;
  outSample.skyLight = rt.outSkyLight[0] as number;
  return true;
}

/** Evaluates artificial masks & flicker together via synchronous WASM (`false` on huge `|timeS|`). */
export function evalArtificialStateWasm(
  seed32: number,
  timeS: number,
  condition: number,
  repairedMask: number,
  masksOut: { deadMask: number; dimMask: number } | null,
  flickerOut: { globalFlicker: number; dimGain: number } | null,
): boolean {
  const rt = getLightWasmRuntime();
  if (!rt) return false;
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  if (Math.abs(safeTimeS) > 1e9) return false;

  const cond = Number.isFinite(condition) ? clamp(condition, 0, 1) : 0;
  try {
    rt.exports.evalArtificialState(seed32 | 0, safeTimeS, cond, repairedMask | 0);
  } catch {
    return false;
  }

  if (masksOut) {
    masksOut.deadMask = (rt.i32[12] as number) >>> 0;
    masksOut.dimMask = (rt.i32[13] as number) >>> 0;
  }
  if (flickerOut) {
    flickerOut.globalFlicker = rt.f64[7] as number;
    flickerOut.dimGain = rt.f64[8] as number;
  }
  return true;
}

/** Evaluates Scheme C artificial lighting via synchronous WASM (`false` if fallback required). */
export function evalArtificialLightWasmInto(
  seed32: number,
  spec: RingSpec,
  sNorm: number,
  u: number,
  timeS: number,
  repairedMask: number,
  outDir: [number, number, number],
  outSample: { sunVisible: number; skyLight: number },
): boolean {
  if (spec?.light?.kind !== 'artificial' || !spec.light.artificial || !outDir || !outSample) {
    return false;
  }
  const rt = getLightWasmRuntime();
  if (!rt) return false;

  const art = spec.light.artificial;
  const radiusM = safeRadiusM(spec.radiusM);
  const safeSNorm = safeFinite(sNorm, 0);
  const safeU = safeFinite(u, 0);
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  if (
    Math.abs(safeSNorm) >= 1e6 ||
    Math.abs(safeU / radiusM) > 1e100 ||
    Math.abs(safeTimeS) > 1e9
  ) {
    return false;
  }

  const cond = Number.isFinite(art.condition) ? clamp(art.condition, 0, 1) : 0;
  const dayPhase = safeDayFrac(safeTimeS, art.dayLengthS, art.phase);
  const isTrackSun = art.kind === 'track-sun' ? 1 : 0;

  rt.sNormIn[0] = safeSNorm;
  rt.uIn[0] = safeU;
  try {
    rt.exports.evalArtificialBatch(
      1,
      seed32 | 0,
      cond,
      repairedMask | 0,
      isTrackSun,
      dayPhase,
      safeTimeS,
      radiusM,
    );
  } catch {
    return false;
  }

  outDir[0] = rt.outDirX[0] as number;
  outDir[1] = rt.outDirY[0] as number;
  outDir[2] = rt.outDirZ[0] as number;
  outSample.sunVisible = rt.outSunVis[0] as number;
  outSample.skyLight = rt.outSkyLight[0] as number;
  return true;
}

export { squaresParams };
