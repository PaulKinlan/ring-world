// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/volcanic-geothermal/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page linear memory (65,536 bytes, zero memory.grow), and zero heap allocations
// in the hot `renderBlock` path. Falls back cleanly to pure TS when `WebAssembly.Module`
// compilation is disallowed (e.g. Cloudflare `workerd` or missing global `WebAssembly`).
import { VOLCANIC_GEOTHERMAL_KERNEL_WASM_B64 } from './bytes.ts';

export const VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES = 4096;
export const VOLCANIC_GEOTHERMAL_WASM_MAX_BYTES = 4096;
export const VOLCANIC_GEOTHERMAL_WASM_MAX_PAGES = 1;

interface VolcanicGeothermalWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number, flags: number): void;
}

export interface VolcanicGeothermalWasmKernel {
  readonly wasmByteLength: number;
  readonly memoryByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly bubF32: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(count: number, flags: number): void;
  copyOutputs(outL: Float32Array, outR: Float32Array, offset: number, chunk: number): void;
}

let forceTsFallback = false;
let cachedKernel: VolcanicGeothermalWasmKernel | null | undefined;

const B64_LOOKUP = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LOOKUP[alphabet.charCodeAt(i)] = i;
  }
}

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeVolcanicGeothermalWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

function initVolcanicGeothermalWasmKernel(): VolcanicGeothermalWasmKernel | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    const bytes = decodeVolcanicGeothermalWasmBase64(VOLCANIC_GEOTHERMAL_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > VOLCANIC_GEOTHERMAL_WASM_MAX_BYTES) {
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) return null;
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as VolcanicGeothermalWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    const stateF64 = new Float64Array(buf, 0, 32);
    const stateI32 = new Int32Array(buf, 512, 8);
    const bubF32 = new Float32Array(buf, 576, 42);
    const outL4096 = new Float32Array(buf, 1024, VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      memoryByteLength: buf.byteLength,
      stateF64,
      stateI32,
      bubF32,
      outL128,
      outR128,
      outL4096,
      outR4096,
      renderBlock: exports.renderBlock,
      copyOutputs(outL, outR, offset, chunk) {
        if (chunk === 128) {
          outL.set(outL128, offset);
          outR.set(outR128, offset);
          return;
        }
        if (chunk === VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES) {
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
  } catch {
    return null;
  }
}

export function getVolcanicGeothermalWasmKernel(): VolcanicGeothermalWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initVolcanicGeothermalWasmKernel();
  }
  return cachedKernel;
}

export function setForceVolcanicGeothermalTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetVolcanicGeothermalWasmForTests(): void {
  forceTsFallback = false;
  cachedKernel = undefined;
}
