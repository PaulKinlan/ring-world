// Synchronous zero-import WebAssembly runtime for `CraftAudioVoice` DSP rendering
// (`packages/audio/src/craft/voice.ts`, `Refs #736`).
// Uses a pure-JS base64 decoder (`AudioWorkletGlobalScope` safe, no `atob` dependency)
// and degrades cleanly to the TypeScript path on runtimes without `WebAssembly.Module`.
import { CRAFT_AUDIO_WASM_B64 } from './bytes.ts';

/** Maximum frames rendered per WASM `renderBlock` invocation (matches linear memory buffers). */
export const MAX_CRAFT_WASM_CHUNK = 4096;

const OFF_MEM_F64 = 0;
const OFF_RNG_I32_IDX = 328 >>> 2;
const OFF_OUT_L = 0x1000;
const OFF_OUT_R = 0x5000;
const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export interface CraftAudioWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number, flags: number): number;
}

export interface CraftAudioWasmKernel {
  readonly exports: CraftAudioWasmExports;
  readonly memF64: Float64Array;
  readonly memI32: Int32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let cachedKernel: CraftAudioWasmKernel | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Decodes a base64 string into bytes without calling `atob` (safe inside `AudioWorkletGlobalScope`). */
export function decodeCraftWasmBase64(b64: string = CRAFT_AUDIO_WASM_B64): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  const byteLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(byteLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const a = B64_ALPHA.indexOf(b64[i] ?? 'A');
    const b = B64_ALPHA.indexOf(b64[i + 1] ?? 'A');
    const c = i + 2 < cleanLen ? B64_ALPHA.indexOf(b64[i + 2] ?? 'A') : 0;
    const d = i + 3 < cleanLen ? B64_ALPHA.indexOf(b64[i + 3] ?? 'A') : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new Error('Invalid base64 character in craft-kernel payload');
    }
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

/** Returns the raw compiled `craft-kernel.wasm` module bytes (`<= 4,096 B`). */
export function getCraftAudioWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeCraftWasmBase64(CRAFT_AUDIO_WASM_B64);
}

/** Returns the compiled zero-import WASM kernel, or `null` when unavailable/forced off. */
export function getCraftAudioWasmKernel(): CraftAudioWasmKernel | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedKernel !== null) return cachedKernel;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    const mod = new WebAssembly.Module(getCraftAudioWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as Partial<CraftAudioWasmExports>;
    if (!exp.mem || typeof exp.renderBlock !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedKernel = {
      exports: exp as CraftAudioWasmExports,
      memF64: new Float64Array(buf, OFF_MEM_F64, 41),
      memI32: new Int32Array(buf, 0, OFF_RNG_I32_IDX + 1),
      outL: new Float32Array(buf, OFF_OUT_L, MAX_CRAFT_WASM_CHUNK),
      outR: new Float32Array(buf, OFF_OUT_R, MAX_CRAFT_WASM_CHUNK),
      outL128: new Float32Array(buf, OFF_OUT_L, 128),
      outR128: new Float32Array(buf, OFF_OUT_R, 128),
    };
    return cachedKernel;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** True when the synchronous `craft-kernel.wasm` DSP kernel compiled and is active. */
export function isCraftAudioWasmAvailable(): boolean {
  return getCraftAudioWasmKernel() !== null;
}

/** Test-only helper to toggle pure TypeScript rendering (simulating workerd / CSP or mid-stream fallback). */
export function setForceCraftTsFallback(force: boolean): void {
  forceTsFallback = force;
}

/** Test-only helper to clear cached WASM instantiation state. */
export function resetCraftAudioWasmForTests(): void {
  cachedKernel = null;
  wasmUnavailable = false;
  forceTsFallback = false;
}
