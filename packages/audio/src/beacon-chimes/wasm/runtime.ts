// Zero-import synchronous WebAssembly DSP runtime & pure-TS backing fallback for
// `BeaconChimesEngine` (`packages/audio/src/beacon-chimes/engine.ts`).
//
// `beacon-chimes-kernel.wasm` is <= 4,096 bytes with static 1-page memory and zero imports so
// `new WebAssembly.Module` compiles synchronously inside AudioWorkletGlobalScope, Web Workers,
// browsers, and Node without `atob`, `Buffer`, or network fetches. Environments that disallow
// runtime Wasm compilation (e.g. Cloudflare `workerd`) fall back cleanly to pure TypeScript.
import { BEACON_CHIMES_MAX_SOURCES } from '../types.ts';
import { BEACON_CHIMES_KERNEL_WASM_B64 } from './bytes.ts';

export const BEACON_CHIMES_WASM_MAX_FRAMES = 4096;
export const BEACON_CHIMES_WASM_MAX_BYTES = 4096;
export const BEACON_CHIMES_BACKING_BYTES = 1280;

// `scalI32` (and `rngU32` at slot 0) indices at byte 0.
export const I32_RNG = 0;
export const I32_SILENT_TARGET = 1;
export const I32_MONO = 2;
export const I32_REDUCED = 3;

// `scalF64` indices at byte 64.
export const F64_SAMPLE_RATE = 0;
export const F64_INV_SR = 1;
export const F64_TWO_PI_INV_SR = 2;
export const F64_RAMP_ALPHA = 3;
export const F64_TARGET_MASTER = 4;
export const F64_MASTER_ENV = 5;
export const F64_PEAK_ABS = 6;

// 4 x 256-byte VoiceSlot structs starting at byte 256.
export const VO_I32_SHIFT = 6; // 64 i32s per slot (256 B)
export const VO_F64_SHIFT = 5; // 32 f64s per slot (256 B)

export const VO_I32_ACTIVE_TARGET = 0;
export const VO_I32_CHIME_COUNTDOWN = 1;

export const VO_F64_GAIN_L = 1;
export const VO_F64_GAIN_R = 2;
export const VO_F64_TARGET_GAIN_L = 3;
export const VO_F64_TARGET_GAIN_R = 4;
export const VO_F64_FREQ_HZ = 5;
export const VO_F64_TARGET_FREQ_HZ = 6;
export const VO_F64_PARTIAL2_RATIO = 7;
export const VO_F64_PARTIAL3_RATIO = 8;
export const VO_F64_PARTIAL2_AMP = 9;
export const VO_F64_PARTIAL3_AMP = 10;
export const VO_F64_BED_AMP = 11;
export const VO_F64_CHIME_DECAY = 12;
export const VO_F64_SHIMMER_INC = 13;
export const VO_F64_PHASE1 = 14;
export const VO_F64_PHASE2 = 15;
export const VO_F64_PHASE3 = 16;
export const VO_F64_SHIMMER_PHASE = 17;
export const VO_F64_CHIME_ENV = 18;

interface BeaconChimesWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): void;
}

export interface BeaconChimesKernelViews {
  readonly mem: ArrayBuffer;
  readonly wasmByteLength: number;
  readonly renderBlock: ((count: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  readonly slotI32: Int32Array;
  readonly slotF64: Float64Array;
  copyOutputs(outL: Float32Array, outR: Float32Array, offset: number, chunk: number): void;
}

interface CompiledBeaconChimesKernel {
  readonly module: WebAssembly.Module;
  readonly byteLength: number;
}

const B64_LOOKUP = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LOOKUP[alphabet.charCodeAt(i)] = i;
  }
}

let forceTsFallback = false;
let cachedModule: CompiledBeaconChimesKernel | null | undefined;

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeBeaconChimesWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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
    const a = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

function getCompiledBeaconChimesModule(): CompiledBeaconChimesKernel | null {
  if (
    typeof WebAssembly !== 'object' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = decodeBeaconChimesWasmBase64(BEACON_CHIMES_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > BEACON_CHIMES_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const module = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(module).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = { module, byteLength: bytes.byteLength };
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

export function isBeaconChimesWasmActive(): boolean {
  return !forceTsFallback && getCompiledBeaconChimesModule() !== null;
}

export function isBeaconChimesTsFallbackForced(): boolean {
  return forceTsFallback;
}

export function setForceBeaconChimesTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetBeaconChimesWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
}

function noopCopyOutputs(): void {}

function bindViews(
  mem: ArrayBuffer,
  wasmByteLength: number,
  renderBlock: ((count: number) => void) | null,
): BeaconChimesKernelViews {
  const scalI32 = new Int32Array(mem, 0, 16);
  const rngU32 = new Uint32Array(mem, 0, 1);
  const scalF64 = new Float64Array(mem, 64, 16);
  const slotI32 = new Int32Array(mem, 256, BEACON_CHIMES_MAX_SOURCES * 64);
  const slotF64 = new Float64Array(mem, 256, BEACON_CHIMES_MAX_SOURCES * 32);

  if (!renderBlock) {
    return {
      mem,
      wasmByteLength,
      renderBlock: null,
      scalI32,
      rngU32,
      scalF64,
      slotI32,
      slotF64,
      copyOutputs: noopCopyOutputs,
    };
  }

  const outL4096 = new Float32Array(mem, 2048, BEACON_CHIMES_WASM_MAX_FRAMES);
  const outR4096 = new Float32Array(mem, 18432, BEACON_CHIMES_WASM_MAX_FRAMES);
  const outL128 = new Float32Array(mem, 2048, 128);
  const outR128 = new Float32Array(mem, 18432, 128);

  return {
    mem,
    wasmByteLength,
    renderBlock,
    scalI32,
    rngU32,
    scalF64,
    slotI32,
    slotF64,
    copyOutputs(outL, outR, offset, chunk) {
      if (chunk === 128 && offset === 0 && outL.length >= 128 && outR.length >= 128) {
        outL.set(outL128);
        outR.set(outR128);
        return;
      }
      if (
        chunk === BEACON_CHIMES_WASM_MAX_FRAMES &&
        offset + BEACON_CHIMES_WASM_MAX_FRAMES <= outL.length &&
        offset + BEACON_CHIMES_WASM_MAX_FRAMES <= outR.length
      ) {
        outL.set(outL4096, offset);
        outR.set(outR4096, offset);
        return;
      }
      for (let k = 0; k < chunk; k++) {
        outL[offset + k] = outL4096[k] ?? 0;
        outR[offset + k] = outR4096[k] ?? 0;
      }
    },
  };
}

/**
 * Instantiates isolated per-engine Wasm linear memory + views, or allocates a 1,280 B pure-TS
 * fallback buffer when `WebAssembly` is missing or compilation throws.
 */
export function createBeaconChimesWasmViews(): BeaconChimesKernelViews {
  if (!forceTsFallback) {
    const compiled = getCompiledBeaconChimesModule();
    if (compiled) {
      try {
        const inst = new WebAssembly.Instance(compiled.module);
        const exports = inst.exports as unknown as BeaconChimesWasmExports;
        if (
          exports.mem &&
          exports.mem.buffer.byteLength >= 34_816 &&
          typeof exports.renderBlock === 'function'
        ) {
          return bindViews(exports.mem.buffer, compiled.byteLength, exports.renderBlock);
        }
      } catch {
        // Fall back transparently to pure TypeScript buffer.
      }
    }
  }
  return bindViews(new ArrayBuffer(BEACON_CHIMES_BACKING_BYTES), 0, null);
}
