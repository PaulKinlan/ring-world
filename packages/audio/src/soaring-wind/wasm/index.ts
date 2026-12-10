// Zero-allocation, AudioWorkletGlobalScope-safe WASM DSP runtime wrapper
// for `SoaringWindEngine` (`packages/audio/src/soaring-wind/engine.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 1-page static linear memory.
import { SOARING_WIND_KERNEL_WASM_B64 } from './bytes.ts';

export const SOARING_WIND_MAX_WASM_BLOCK = 4096;
const MAX_GUSTS = 4;

const OFF_STATE_F64 = 0;
const OFF_CTRL_I32 = 256;
const OFF_BLOCK_F64 = 512;
const OFF_GUST_ACTIVE = 1024;
const OFF_GUST_ENV = 1056;
const OFF_GUST_DECAY = 1088;
const OFF_GUST_PAN_L = 1120;
const OFF_GUST_PAN_R = 1152;
const OFF_GUST_IC1 = 1184;
const OFF_GUST_IC2 = 1216;
const OFF_GUST_A1 = 1248;
const OFF_GUST_A2 = 1280;
const OFF_GUST_A3 = 1312;
const OFF_OUT_L = 4096;
const OFF_OUT_R = 20480;

const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < validLen; ) {
    const c0 = b64.charCodeAt(i++);
    const c1 = b64.charCodeAt(i++);
    const c2 = i < validLen ? b64.charCodeAt(i++) : -1;
    const c3 = i < validLen ? b64.charCodeAt(i++) : -1;
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c = c2 >= 0 && c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const d = c3 >= 0 && c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return p === out.length ? out : (out.subarray(0, p) as Uint8Array<ArrayBuffer>);
}

export interface SoaringWindWasmExports {
  readonly mem: WebAssembly.Memory;
  render(frames: number): void;
}

export interface SoaringWindWasmRuntime {
  readonly exports: SoaringWindWasmExports;
  readonly stateF64: Float64Array;
  readonly ctrlI32: Int32Array;
  readonly ctrlU32: Uint32Array;
  readonly blockF64: Float64Array;
  readonly gustActive: Uint8Array;
  readonly gustEnv: Float64Array;
  readonly gustDecay: Float64Array;
  readonly gustPanL: Float64Array;
  readonly gustPanR: Float64Array;
  readonly gustIc1: Float64Array;
  readonly gustIc2: Float64Array;
  readonly gustA1: Float64Array;
  readonly gustA2: Float64Array;
  readonly gustA3: Float64Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;
let forceFallback = false;

/** Returns the decoded bytes of `soaring-wind-kernel.wasm` (`<= 4,096 B`). */
export function getSoaringWindWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(SOARING_WIND_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

function getCompiledModule(): WebAssembly.Module | null {
  if (forceFallback) return null;
  if (cachedModule === undefined) {
    try {
      if (
        typeof WebAssembly !== 'object' ||
        WebAssembly === null ||
        typeof WebAssembly.Module !== 'function' ||
        typeof WebAssembly.Instance !== 'function'
      ) {
        cachedModule = null;
        return null;
      }
      cachedModule = new WebAssembly.Module(getSoaringWindWasmBytes());
    } catch {
      cachedModule = null;
    }
  }
  return cachedModule;
}

/**
 * Instantiates an isolated zero-import WASM DSP kernel instance for one
 * `SoaringWindEngine`, or returns `null` when unavailable or forced to fallback.
 */
export function createSoaringWindWasmRuntime(): SoaringWindWasmRuntime | null {
  const mod = getCompiledModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<SoaringWindWasmExports>;
    if (!exp.mem || typeof exp.render !== 'function') {
      return null;
    }
    const buf = exp.mem.buffer;
    const outL = new Float32Array(buf, OFF_OUT_L, SOARING_WIND_MAX_WASM_BLOCK);
    const outR = new Float32Array(buf, OFF_OUT_R, SOARING_WIND_MAX_WASM_BLOCK);
    return {
      exports: exp as SoaringWindWasmExports,
      stateF64: new Float64Array(buf, OFF_STATE_F64, 20),
      ctrlI32: new Int32Array(buf, OFF_CTRL_I32, 5),
      ctrlU32: new Uint32Array(buf, OFF_CTRL_I32, 5),
      blockF64: new Float64Array(buf, OFF_BLOCK_F64, 17),
      gustActive: new Uint8Array(buf, OFF_GUST_ACTIVE, MAX_GUSTS),
      gustEnv: new Float64Array(buf, OFF_GUST_ENV, MAX_GUSTS),
      gustDecay: new Float64Array(buf, OFF_GUST_DECAY, MAX_GUSTS),
      gustPanL: new Float64Array(buf, OFF_GUST_PAN_L, MAX_GUSTS),
      gustPanR: new Float64Array(buf, OFF_GUST_PAN_R, MAX_GUSTS),
      gustIc1: new Float64Array(buf, OFF_GUST_IC1, MAX_GUSTS),
      gustIc2: new Float64Array(buf, OFF_GUST_IC2, MAX_GUSTS),
      gustA1: new Float64Array(buf, OFF_GUST_A1, MAX_GUSTS),
      gustA2: new Float64Array(buf, OFF_GUST_A2, MAX_GUSTS),
      gustA3: new Float64Array(buf, OFF_GUST_A3, MAX_GUSTS),
      outL,
      outR,
      outL128: outL.subarray(0, 128),
      outR128: outR.subarray(0, 128),
    };
  } catch {
    return null;
  }
}

/** Forces pure TypeScript fallback in tests without mutating globals. */
export function setSoaringWindWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Checks whether the WASM kernel can currently be instantiated. */
export function isSoaringWindWasmAvailable(): boolean {
  return getCompiledModule() !== null;
}

/** Clears cached WASM module & bytes so runtime availability can be re-tested cleanly. */
export function resetSoaringWindWasmCacheForTests(): void {
  cachedModule = undefined;
  cachedBytes = null;
}
