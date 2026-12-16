// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/light` (#1599).
//
// `light-kernel.wasm` is 4,089 bytes (<= 4,096 B, Fixed-Width f64x2 v128 SIMD) with zero external
// host imports so `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node. Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers) fall back cleanly.
import type { RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { TWO_PI } from '../constants.ts';
import { safeDayFrac, safeFinite } from '../sanitize.ts';
import { LIGHT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getArtRadiusM,
  getOrbitalInvariant,
  makeArtificialBatchParams,
  makeSquaresBatchParams,
  resolveArtificialParamsCached,
  squaresParams,
  squaresParamsFast,
} from './params.ts';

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
  evalArtificialBatch(
    n: number,
    dead: number,
    dim: number,
    gf: number,
    dg: number,
    isTrackSun: number,
    dayPhase: number,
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

export const LIGHT_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: LightWasmRuntime | null | undefined;
let forceTsFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function touchIdleTimer(): void {
  clearIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const next = setTimeout(() => {
    idleTimer = null;
    cachedRuntime = undefined;
  }, LIGHT_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

/** Releases the live WASM instance & typed-array views while retaining the compiled Module. */
export function disposeLightWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
}

/** Clears both cached Module and Instance and cancels any active idle timer (tests only). */
export function resetLightWasmForTest(): void {
  clearIdleTimer();
  cachedRuntime = undefined;
  cachedModule = undefined;
}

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
    if (cachedRuntime !== null) {
      if (cachedRuntime.f64.buffer !== cachedRuntime.exports.mem.buffer) {
        cachedRuntime = bindRuntimeViews(cachedRuntime.exports);
      }
      touchIdleTimer();
    }
    return cachedRuntime;
  }
  if (cachedModule === undefined) {
    if (
      typeof WebAssembly !== 'object' ||
      WebAssembly === null ||
      typeof WebAssembly.Module !== 'function' ||
      typeof WebAssembly.Instance !== 'function'
    ) {
      cachedModule = null;
      cachedRuntime = null;
      return null;
    }
    try {
      cachedModule = new WebAssembly.Module(decodeBase64(LIGHT_KERNEL_WASM_B64));
    } catch {
      // Hosts disallowing synchronous Wasm compilation (e.g. Cloudflare Workers) fall back to TS.
      cachedModule = null;
      cachedRuntime = null;
      return null;
    }
  }
  if (cachedModule === null) {
    cachedRuntime = null;
    return null;
  }
  try {
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as LightKernelExports;
    cachedRuntime = bindRuntimeViews(exports);
    touchIdleTimer();
  } catch {
    // Hosts disallowing synchronous Wasm instantiation fall back cleanly to TS.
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

/** Returns true when `setForceLightTsFallback(true)` is active (used to key `lightAtInto`'s cache). */
export function isLightTsFallbackForced(): boolean {
  return forceTsFallback;
}

/** Test-only helper reporting whether `light-kernel.wasm` currently has a live instance. */
export function isLightWasmInstantiatedForTest(): boolean {
  return cachedRuntime !== undefined && cachedRuntime !== null;
}

const _scratchSquaresParams = makeSquaresBatchParams();
const _scratchArtParams = makeArtificialBatchParams();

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
  const params = squaresParamsFast(spec, timeS, _scratchSquaresParams);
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
  if (!outDir || !outSample) return false;
  const rt = getLightWasmRuntime();
  if (!rt) return false;

  const safeSNorm = safeFinite(sNorm, 0);
  if (Math.abs(safeSNorm) >= 1e6) return false;
  const inv = getOrbitalInvariant(spec);
  if (!inv || spec.light.kind !== 'orbital' || !spec.light.orbit) return false;

  const orbit = spec.light.orbit;
  const spinPhaseRad = safeDayFrac(timeS, orbit.dayLengthS, orbit.phase) * TWO_PI;

  rt.sNormIn[0] = safeSNorm;
  try {
    rt.exports.evalOrbitalBatch(1, inv.alpha, inv.tiltRad, spinPhaseRad);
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
  const radiusM = getArtRadiusM(spec);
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
  resolveArtificialParamsCached(
    seed32,
    safeTimeS,
    cond,
    repairedMask,
    _scratchArtParams,
    _scratchArtParams,
  );

  rt.sNormIn[0] = safeSNorm;
  rt.uIn[0] = safeU;
  try {
    rt.exports.evalArtificialBatch(
      1,
      _scratchArtParams.deadMask | 0,
      _scratchArtParams.dimMask | 0,
      _scratchArtParams.globalFlicker,
      _scratchArtParams.dimGain,
      isTrackSun,
      dayPhase,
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
