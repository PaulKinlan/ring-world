// Zero-import synchronous WebAssembly DSP runtime & pure-TS backing fallback for
// `CylinderResonanceEngine` (`packages/audio/src/cylinder-resonance/engine.ts`).
//
// `cylinder-resonance-kernel.wasm` is <= 4,096 bytes with static 1-page memory and zero imports so
// `new WebAssembly.Module` compiles synchronously inside AudioWorkletGlobalScope, Web Workers,
// browsers, and Node without `atob`, `Buffer`, or network fetches. Environments that disallow
// runtime Wasm compilation (e.g. Cloudflare `workerd`) fall back cleanly to pure TypeScript.
import { CYLINDER_RESONANCE_KERNEL_WASM_B64 } from './bytes.ts';

export const CYLINDER_RESONANCE_WASM_MAX_FRAMES = 4096;
export const CYLINDER_RESONANCE_WASM_MAX_BYTES = 4096;
export const CYLINDER_RESONANCE_BACKING_BYTES = 512;

// `scalI32` (and `rngU32` at slot 0) indices at byte 0.
export const I32_RNG = 0;
export const I32_MONO = 1;
export const I32_CALM = 2;

// `scalF64` indices at byte 64.
export const F64_INV_SR = 0;
export const F64_SMOOTH_ALPHA = 1;
export const F64_COR_LP_COEFF = 2;
export const F64_LAND_F = 3;
export const F64_GLASS_F = 4;
export const F64_AXIAL_F = 5;

export const F64_TGT_COR = 6;
export const F64_TGT_COR_HZ = 7;
export const F64_TGT_LAND = 8;
export const F64_TGT_WIN = 9;
export const F64_TGT_AX = 10;
export const F64_TGT_GAIN = 11;

export const F64_COR_ENV = 12;
export const F64_COR_HZ = 13;
export const F64_LAND_ENV = 14;
export const F64_WIN_ENV = 15;
export const F64_AX_ENV = 16;
export const F64_MASTER_GAIN = 17;

export const F64_HULL_PH_L = 18;
export const F64_HULL_PH_R = 19;
export const F64_HULL_FIFTH_PH = 20;
export const F64_COR_LFO_PH = 21;
export const F64_GL_PH1 = 22;
export const F64_GL_PH2 = 23;
export const F64_GL_PH3 = 24;
export const F64_GL_LFO_PH = 25;
export const F64_AX_PH_L = 26;
export const F64_AX_PH_R = 27;
export const F64_AX_LFO_PH = 28;

export const F64_COR_LP1_L = 29;
export const F64_COR_LP2_L = 30;
export const F64_COR_LP1_R = 31;
export const F64_COR_LP2_R = 32;
export const F64_LAND_LOW_L = 33;
export const F64_LAND_BAND_L = 34;
export const F64_LAND_LOW_R = 35;
export const F64_LAND_BAND_R = 36;
export const F64_GL_LOW_L = 37;
export const F64_GL_BAND_L = 38;
export const F64_GL_LOW_R = 39;
export const F64_GL_BAND_R = 40;
export const F64_AX_LOW_L = 41;
export const F64_AX_BAND_L = 42;
export const F64_AX_LOW_R = 43;
export const F64_AX_BAND_R = 44;
export const F64_PEAK_ABS = 45;

interface CylinderResonanceWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): void;
}

export interface CylinderResonanceKernelViews {
  readonly mem: ArrayBuffer;
  readonly wasmByteLength: number;
  readonly renderBlock: ((count: number) => void) | null;
  readonly scalI32: Int32Array;
  readonly rngU32: Uint32Array;
  readonly scalF64: Float64Array;
  copyOutputs(outL: Float32Array, outR: Float32Array, offset: number, chunk: number): void;
}

interface CompiledCylinderResonanceKernel {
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
let cachedModule: CompiledCylinderResonanceKernel | null | undefined;

/**
 * Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
 */
export function decodeCylinderResonanceWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

function getCompiledCylinderResonanceModule(): CompiledCylinderResonanceKernel | null {
  if (
    typeof WebAssembly !== 'object' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    return null;
  }
  if (cachedModule !== undefined) return cachedModule;
  try {
    const bytes = decodeCylinderResonanceWasmBase64(CYLINDER_RESONANCE_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > CYLINDER_RESONANCE_WASM_MAX_BYTES) {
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

export function isCylinderResonanceWasmActive(): boolean {
  return !forceTsFallback && getCompiledCylinderResonanceModule() !== null;
}

export function isCylinderResonanceTsFallbackForced(): boolean {
  return forceTsFallback;
}

export function setForceCylinderResonanceTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetCylinderResonanceWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
}

function noopCopyOutputs(): void {}

function bindViews(
  mem: ArrayBuffer,
  wasmByteLength: number,
  renderBlock: ((count: number) => void) | null,
): CylinderResonanceKernelViews {
  const scalI32 = new Int32Array(mem, 0, 16);
  const rngU32 = new Uint32Array(mem, 0, 1);
  const scalF64 = new Float64Array(mem, 64, 48);

  if (!renderBlock) {
    return {
      mem,
      wasmByteLength,
      renderBlock: null,
      scalI32,
      rngU32,
      scalF64,
      copyOutputs: noopCopyOutputs,
    };
  }

  const outL4096 = new Float32Array(mem, 1024, CYLINDER_RESONANCE_WASM_MAX_FRAMES);
  const outR4096 = new Float32Array(mem, 17408, CYLINDER_RESONANCE_WASM_MAX_FRAMES);
  const outL128 = new Float32Array(mem, 1024, 128);
  const outR128 = new Float32Array(mem, 17408, 128);

  return {
    mem,
    wasmByteLength,
    renderBlock,
    scalI32,
    rngU32,
    scalF64,
    copyOutputs(outL, outR, offset, chunk) {
      if (chunk === 128 && offset === 0 && outL.length >= 128 && outR.length >= 128) {
        outL.set(outL128);
        outR.set(outR128);
        return;
      }
      if (
        chunk === CYLINDER_RESONANCE_WASM_MAX_FRAMES &&
        offset + CYLINDER_RESONANCE_WASM_MAX_FRAMES <= outL.length &&
        offset + CYLINDER_RESONANCE_WASM_MAX_FRAMES <= outR.length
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
 * Instantiates isolated per-engine Wasm linear memory + views, or allocates a 512 B pure-TS
 * fallback buffer when `WebAssembly` is missing or compilation throws.
 */
export function createCylinderResonanceWasmViews(): CylinderResonanceKernelViews {
  if (!forceTsFallback) {
    const compiled = getCompiledCylinderResonanceModule();
    if (compiled) {
      try {
        const inst = new WebAssembly.Instance(compiled.module);
        const exports = inst.exports as unknown as CylinderResonanceWasmExports;
        if (
          exports.mem &&
          exports.mem.buffer.byteLength >= 33_792 &&
          typeof exports.renderBlock === 'function'
        ) {
          return bindViews(exports.mem.buffer, compiled.byteLength, exports.renderBlock);
        }
      } catch {
        // Fall back transparently to pure TypeScript buffer.
      }
    }
  }
  return bindViews(new ArrayBuffer(CYLINDER_RESONANCE_BACKING_BYTES), 0, null);
}
