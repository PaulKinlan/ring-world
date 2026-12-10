// Lazy synchronous AudioWorklet-safe WebAssembly runtime for `packages/audio/src/shelter-hearth/engine.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory (0 memory.grow), and zero per-quantum heap allocations.
import { AUDIO_SHELTER_HEARTH_KERNEL_WASM_B64 } from './bytes.ts';

export const SHELTER_HEARTH_WASM_MAX_BYTES = 4096;
export const SHELTER_HEARTH_WASM_MAX_PAGES = 1;
export const SHELTER_HEARTH_CHUNK_FRAMES = 256;

export const OFF_S_F64 = 0;
export const OFF_I_I32 = 512;
export const OFF_EMBER_AMP = 640;
export const OFF_EMBER_DECAY = 664;
export const OFF_EMBER_PHASE = 688;
export const OFF_EMBER_FREQ = 712;
export const OFF_EMBER_PAN_L = 736;
export const OFF_EMBER_PAN_R = 760;
export const OFF_OUT_L = 1024;
export const OFF_OUT_R = 2048;

interface ShelterHearthWasmExports {
  readonly mem: WebAssembly.Memory;
  renderChunk(count: number): void;
}

export interface ShelterHearthWasmInstance {
  readonly generation: number;
  readonly wasmByteLength: number;
  readonly S: Float64Array;
  readonly I: Int32Array;
  readonly emberAmp: Float32Array;
  readonly emberDecay: Float32Array;
  readonly emberPhase: Float32Array;
  readonly emberFreq: Float32Array;
  readonly emberPanL: Float32Array;
  readonly emberPanR: Float32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly renderChunk: (count: number) => void;
}

let disabledForTest = false;
let wasmGeneration = 1;
let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodeShelterHearthWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function getShelterHearthWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeShelterHearthWasmBase64(AUDIO_SHELTER_HEARTH_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getShelterHearthWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getShelterHearthWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > SHELTER_HEARTH_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = mod;
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

export function isShelterHearthWasmDisabled(): boolean {
  return disabledForTest;
}

export function getShelterHearthWasmGeneration(): number {
  return wasmGeneration;
}

export function setShelterHearthWasmDisabledForTest(disabled: boolean): void {
  if (disabledForTest === disabled) return;
  disabledForTest = disabled;
  wasmGeneration++;
}

export function createShelterHearthWasmInstance(): ShelterHearthWasmInstance | null {
  const mod = getShelterHearthWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as ShelterHearthWasmExports;
    if (
      !exports ||
      !(exports.mem instanceof WebAssembly.Memory) ||
      typeof exports.renderChunk !== 'function'
    ) {
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength < 65_536) return null;
    return {
      generation: wasmGeneration,
      wasmByteLength: getShelterHearthWasmBytes().byteLength,
      S: new Float64Array(buf, OFF_S_F64, 64),
      I: new Int32Array(buf, OFF_I_I32, 32),
      emberAmp: new Float32Array(buf, OFF_EMBER_AMP, 6),
      emberDecay: new Float32Array(buf, OFF_EMBER_DECAY, 6),
      emberPhase: new Float32Array(buf, OFF_EMBER_PHASE, 6),
      emberFreq: new Float32Array(buf, OFF_EMBER_FREQ, 6),
      emberPanL: new Float32Array(buf, OFF_EMBER_PAN_L, 6),
      emberPanR: new Float32Array(buf, OFF_EMBER_PAN_R, 6),
      outL: new Float32Array(buf, OFF_OUT_L, SHELTER_HEARTH_CHUNK_FRAMES),
      outR: new Float32Array(buf, OFF_OUT_R, SHELTER_HEARTH_CHUNK_FRAMES),
      renderChunk: exports.renderChunk,
    };
  } catch {
    return null;
  }
}
