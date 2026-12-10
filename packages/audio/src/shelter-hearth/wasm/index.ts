// Zero-allocation, AudioWorkletGlobalScope-safe WASM DSP runtime wrapper
// for `ShelterHearthEngine` (`packages/audio/src/shelter-hearth/engine.ts`).
// Uses pure-JS Int16Array B64_LUT decoding and fixed 1-page static linear memory.
import { SHELTER_HEARTH_KERNEL_WASM_B64 } from './bytes.ts';

export const SHELTER_HEARTH_MAX_WASM_BLOCK = 4096;

const OFF_STATE_F64 = 0;
const OFF_RNG_U32 = 384;
const OFF_TARGET_F64 = 512;
const OFF_FLAGS_I32 = 768;
const OFF_EMBER_AMP = 1024;
const OFF_EMBER_DECAY = 1048;
const OFF_EMBER_PHASE = 1072;
const OFF_EMBER_FREQ = 1096;
const OFF_EMBER_PAN_L = 1120;
const OFF_EMBER_PAN_R = 1144;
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

export interface ShelterHearthWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number): void;
}

export interface ShelterHearthWasmRuntime {
  readonly exports: ShelterHearthWasmExports;
  readonly stateF64: Float64Array;
  readonly rngU32: Uint32Array;
  readonly targetF64: Float64Array;
  readonly flagsI32: Int32Array;
  readonly emberAmp: Float32Array;
  readonly emberDecay: Float32Array;
  readonly emberPhase: Float32Array;
  readonly emberFreq: Float32Array;
  readonly emberPanL: Float32Array;
  readonly emberPanR: Float32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;
let forceFallback = false;

/** Returns the decoded bytes of `shelter-hearth-kernel.wasm` (`<= 4,096 B`). */
export function getShelterHearthWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeBase64(SHELTER_HEARTH_KERNEL_WASM_B64);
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
      cachedModule = new WebAssembly.Module(getShelterHearthWasmBytes());
    } catch {
      cachedModule = null;
    }
  }
  return cachedModule;
}

/**
 * Instantiates an isolated zero-import WASM DSP kernel instance for one
 * `ShelterHearthEngine`, or returns `null` when unavailable or forced to fallback.
 */
export function createShelterHearthWasmRuntime(): ShelterHearthWasmRuntime | null {
  const mod = getCompiledModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<ShelterHearthWasmExports>;
    if (!exp.mem || typeof exp.renderBlock !== 'function') {
      return null;
    }
    const buf = exp.mem.buffer;
    const outL = new Float32Array(buf, OFF_OUT_L, SHELTER_HEARTH_MAX_WASM_BLOCK);
    const outR = new Float32Array(buf, OFF_OUT_R, SHELTER_HEARTH_MAX_WASM_BLOCK);
    return {
      exports: exp as ShelterHearthWasmExports,
      stateF64: new Float64Array(buf, OFF_STATE_F64, 34),
      rngU32: new Uint32Array(buf, OFF_RNG_U32, 1),
      targetF64: new Float64Array(buf, OFF_TARGET_F64, 9),
      flagsI32: new Int32Array(buf, OFF_FLAGS_I32, 3),
      emberAmp: new Float32Array(buf, OFF_EMBER_AMP, 6),
      emberDecay: new Float32Array(buf, OFF_EMBER_DECAY, 6),
      emberPhase: new Float32Array(buf, OFF_EMBER_PHASE, 6),
      emberFreq: new Float32Array(buf, OFF_EMBER_FREQ, 6),
      emberPanL: new Float32Array(buf, OFF_EMBER_PAN_L, 6),
      emberPanR: new Float32Array(buf, OFF_EMBER_PAN_R, 6),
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
export function setShelterHearthWasmFallbackForTest(disabled: boolean): void {
  forceFallback = disabled;
}

/** Checks whether the WASM kernel can currently be instantiated. */
export function isShelterHearthWasmAvailable(): boolean {
  return getCompiledModule() !== null;
}

/** Clears cached WASM module & bytes so runtime availability can be re-tested cleanly. */
export function resetShelterHearthWasmCacheForTests(): void {
  cachedModule = undefined;
  cachedBytes = null;
}
