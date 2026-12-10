// Lazy synchronous WebAssembly DSP runtime for `packages/audio/src/builders-gate/engine.ts`.
// Zero external imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory, and zero heap allocations in the hot `renderBlock` path.
import { AUDIO_BUILDERS_GATE_KERNEL_WASM_B64 } from './bytes.ts';

export const BUILDERS_GATE_WASM_MAX_FRAMES = 4096;
export const BUILDERS_GATE_WASM_MAX_BYTES = 4096;
export const BUILDERS_GATE_WASM_MAX_PAGES = 1;
export const BUILDERS_GATE_STATE_F64_LEN = 65;
export const BUILDERS_GATE_STATE_I32_LEN = 3;

interface BuildersGateWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(frames: number, flushEnd: number): void;
}

export interface BuildersGateWasmKernel {
  readonly wasmByteLength: number;
  readonly stateF64: Float64Array;
  readonly stateI32: Int32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL4096: Float32Array;
  readonly outR4096: Float32Array;
  renderBlock(frames: number, flushEnd: number): void;
  copyOutputs(
    outL: Float32Array,
    outR: Float32Array | null | undefined,
    offset: number,
    chunk: number,
  ): void;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: BuildersGateWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/**
 * Pure-JS lookup-table base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeBuildersGateWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getBuildersGateWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBuildersGateWasmBase64(AUDIO_BUILDERS_GATE_KERNEL_WASM_B64);
}

export function getBuildersGateWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getBuildersGateWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > BUILDERS_GATE_WASM_MAX_BYTES) {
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

function initBuildersGateWasmKernel(): BuildersGateWasmKernel | null {
  const mod = getBuildersGateWasmModule();
  if (!mod) return null;
  try {
    const bytes = getBuildersGateWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as BuildersGateWasmExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') return null;

    const buf = exports.mem.buffer;
    if (buf.byteLength > BUILDERS_GATE_WASM_MAX_PAGES * 65_536) return null;

    const stateF64 = new Float64Array(buf, 0, BUILDERS_GATE_STATE_F64_LEN);
    const stateI32 = new Int32Array(buf, 576, BUILDERS_GATE_STATE_I32_LEN);
    const outL4096 = new Float32Array(buf, 1024, BUILDERS_GATE_WASM_MAX_FRAMES);
    const outR4096 = new Float32Array(buf, 17408, BUILDERS_GATE_WASM_MAX_FRAMES);
    const outL128 = new Float32Array(buf, 1024, 128);
    const outR128 = new Float32Array(buf, 17408, 128);

    return {
      wasmByteLength: bytes.byteLength,
      stateF64,
      stateI32,
      outL128,
      outR128,
      outL4096,
      outR4096,
      renderBlock: exports.renderBlock,
      copyOutputs(outL, outR, offset, chunk) {
        if (offset === 0 && chunk === 128 && outL.length === 128) {
          outL.set(outL128);
          if (outR) {
            if (outR.length === 128) {
              outR.set(outR128);
            } else {
              for (let i = 0; i < 128; i++) {
                outR[i] = outR128[i] ?? 0;
              }
            }
          }
          return;
        }
        for (let i = 0; i < chunk; i++) {
          outL[offset + i] = outL4096[i] ?? 0;
          if (outR) {
            outR[offset + i] = outR4096[i] ?? 0;
          }
        }
      },
    };
  } catch {
    return null;
  }
}

export function getBuildersGateWasmKernel(): BuildersGateWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initBuildersGateWasmKernel();
  }
  return cachedKernel;
}

export function isBuildersGateWasmActive(): boolean {
  return getBuildersGateWasmKernel() !== null;
}

export function setForceBuildersGateTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

export function resetBuildersGateWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
  cachedKernel = undefined;
}
