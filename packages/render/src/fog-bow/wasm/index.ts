// Lazy synchronous WebAssembly uniform-pack runtime for `packages/render/src/fog-bow/model.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency, static 1-page memory (0 memory.grow),
// and zero per-frame heap allocations. Falls back cleanly to pure TS when `WebAssembly` is
// unavailable or runtime compilation is disallowed (e.g. `workerd` CSP).
import { RENDER_FOG_BOW_KERNEL_WASM_B64 } from './bytes.ts';

export const FOG_BOW_WASM_MAX_BYTES = 4096;
export const FOG_BOW_WASM_MAX_PAGES = 1;

interface FogBowWasmExports {
  readonly mem: WebAssembly.Memory;
  packFogBowUniforms(): number;
}

export interface FogBowWasmKernel {
  readonly wasmByteLength: number;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly outPacked: Float32Array;
  packFogBowUniforms(): number;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: FogBowWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS `atob`-free base64 decoder safe in Workers, browsers, and Node. */
export function decodeFogBowWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getFogBowWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeFogBowWasmBase64(RENDER_FOG_BOW_KERNEL_WASM_B64);
}

export function getFogBowWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getFogBowWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > FOG_BOW_WASM_MAX_BYTES) {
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

function initFogBowWasmKernel(): FogBowWasmKernel | null {
  const mod = getFogBowWasmModule();
  if (!mod) return null;
  try {
    const bytes = getFogBowWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as FogBowWasmExports;
    if (!exports.mem || typeof exports.packFogBowUniforms !== 'function') {
      return null;
    }

    const buf = exports.mem.buffer;
    if (buf.byteLength > FOG_BOW_WASM_MAX_PAGES * 65_536) return null;

    return {
      wasmByteLength: bytes.byteLength,
      cfgF64: new Float64Array(buf, 0, 24),
      cfgI32: new Int32Array(buf, 256, 16),
      outPacked: new Float32Array(buf, 512, 24),
      packFogBowUniforms: exports.packFogBowUniforms,
    };
  } catch {
    return null;
  }
}

export function getFogBowWasmKernel(): FogBowWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initFogBowWasmKernel();
  }
  return cachedKernel;
}

export function isFogBowWasmActive(): boolean {
  return getFogBowWasmKernel() !== null;
}

export function setForceFogBowTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetFogBowWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
  cachedKernel = undefined;
}
