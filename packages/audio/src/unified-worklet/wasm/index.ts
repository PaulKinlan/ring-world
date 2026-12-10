// Zero-allocation, AudioWorkletGlobalScope-safe WASM DSP runtime wrapper
// for `UnifiedMixerDSP` (`packages/audio/src/unified-worklet/voice.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 1-page static linear memory.
import { UNIFIED_WORKLET_KERNEL_WASM_B64 } from './bytes.ts';

export const UNIFIED_WORKLET_MAX_WASM_BLOCK = 4096;
const MAX_POOL_CAPACITY = 64;

const OFF_STATE_F64 = 0;
const OFF_CTRL_I32 = 256;
const OFF_TARGET_F64 = 512;
const OFF_V_ACTIVE = 1024;
const OFF_V_KIND = 1088;
const OFF_V_RELEASING = 1152;
const OFF_V_PHASE = 1280;
const OFF_V_PHASE2 = 1792;
const OFF_V_FREQ = 2304;
const OFF_V_ENV = 2560;
const OFF_V_DECAY_MUL = 2816;
const OFF_V_GAIN_L = 3072;
const OFF_V_GAIN_R = 3328;
const OFF_V_PRIORITY = 3584;
const OFF_V_AGE = 3840;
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

export interface UnifiedWorkletWasmExports {
  readonly mem: WebAssembly.Memory;
  processBlock(frames: number): number;
}

export interface UnifiedWorkletWasmRuntime {
  readonly exports: UnifiedWorkletWasmExports;
  readonly stateF64: Float64Array;
  readonly ctrlI32: Int32Array;
  readonly ctrlU32: Uint32Array;
  readonly targetF64: Float64Array;
  readonly vActive: Uint8Array;
  readonly vKind: Uint8Array;
  readonly vReleasing: Uint8Array;
  readonly vPhase: Float64Array;
  readonly vPhase2: Float64Array;
  readonly vFreq: Float32Array;
  readonly vEnv: Float32Array;
  readonly vDecayMul: Float32Array;
  readonly vGainL: Float32Array;
  readonly vGainR: Float32Array;
  readonly vPriority: Float32Array;
  readonly vAge: Uint32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;
let forceFallback = false;

/** Returns the decoded bytes of `unified-worklet-kernel.wasm` (`<= 4,096 B`). */
export function getUnifiedWorkletWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(UNIFIED_WORKLET_KERNEL_WASM_B64);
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
      cachedModule = new WebAssembly.Module(getUnifiedWorkletWasmBytes());
    } catch {
      cachedModule = null;
    }
  }
  return cachedModule;
}

/**
 * Instantiates an isolated zero-import WASM DSP kernel instance for one
 * `UnifiedMixerDSP`, or returns `null` when unavailable or forced to fallback.
 */
export function createUnifiedWorkletWasmRuntime(): UnifiedWorkletWasmRuntime | null {
  const mod = getCompiledModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<UnifiedWorkletWasmExports>;
    if (!exp.mem || typeof exp.processBlock !== 'function') {
      return null;
    }
    const buf = exp.mem.buffer;
    const outL = new Float32Array(buf, OFF_OUT_L, UNIFIED_WORKLET_MAX_WASM_BLOCK);
    const outR = new Float32Array(buf, OFF_OUT_R, UNIFIED_WORKLET_MAX_WASM_BLOCK);
    return {
      exports: exp as UnifiedWorkletWasmExports,
      stateF64: new Float64Array(buf, OFF_STATE_F64, 31),
      ctrlI32: new Int32Array(buf, OFF_CTRL_I32, 3),
      ctrlU32: new Uint32Array(buf, OFF_CTRL_I32, 3),
      targetF64: new Float64Array(buf, OFF_TARGET_F64, 12),
      vActive: new Uint8Array(buf, OFF_V_ACTIVE, MAX_POOL_CAPACITY),
      vKind: new Uint8Array(buf, OFF_V_KIND, MAX_POOL_CAPACITY),
      vReleasing: new Uint8Array(buf, OFF_V_RELEASING, MAX_POOL_CAPACITY),
      vPhase: new Float64Array(buf, OFF_V_PHASE, MAX_POOL_CAPACITY),
      vPhase2: new Float64Array(buf, OFF_V_PHASE2, MAX_POOL_CAPACITY),
      vFreq: new Float32Array(buf, OFF_V_FREQ, MAX_POOL_CAPACITY),
      vEnv: new Float32Array(buf, OFF_V_ENV, MAX_POOL_CAPACITY),
      vDecayMul: new Float32Array(buf, OFF_V_DECAY_MUL, MAX_POOL_CAPACITY),
      vGainL: new Float32Array(buf, OFF_V_GAIN_L, MAX_POOL_CAPACITY),
      vGainR: new Float32Array(buf, OFF_V_GAIN_R, MAX_POOL_CAPACITY),
      vPriority: new Float32Array(buf, OFF_V_PRIORITY, MAX_POOL_CAPACITY),
      vAge: new Uint32Array(buf, OFF_V_AGE, MAX_POOL_CAPACITY),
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
export function setUnifiedWorkletWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Checks whether the WASM kernel can currently be instantiated. */
export function isUnifiedWorkletWasmAvailable(): boolean {
  return getCompiledModule() !== null;
}

/** Clears cached WASM module & bytes so runtime availability can be re-tested cleanly. */
export function resetUnifiedWorkletWasmCacheForTests(): void {
  cachedModule = undefined;
  cachedBytes = null;
}
