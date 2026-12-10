// Lazy synchronous AudioWorklet-safe WebAssembly runtime for `packages/audio/src/habitat-acoustics/engine.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency (`AudioWorkletGlobalScope` safe),
// static 1-page memory (0 memory.grow), and zero per-quantum heap allocations.
import { AUDIO_HABITAT_ACOUSTICS_KERNEL_WASM_B64 } from './bytes.ts';

export const HABITAT_ACOUSTICS_WASM_MAX_BYTES = 4096;
export const HABITAT_ACOUSTICS_WASM_MAX_PAGES = 1;
export const HABITAT_ACOUSTICS_BACKING_BYTES = 65_536;
export const HABITAT_ACOUSTICS_CHUNK_FRAMES = 256;
export const HABITAT_ACOUSTICS_WORKLET_FRAMES = 128;

export const OFF_S_F64 = 0;
export const OFF_I_I32 = 512;
export const OFF_CHIRPS_F64 = 640;
export const OFF_IN_L = 1024;
export const OFF_IN_R = 2048;
export const OFF_OUT_L = 3072;
export const OFF_OUT_R = 4096;
export const OFF_FDN_POOL = 5120;

interface HabitatAcousticsWasmExports {
  readonly mem: WebAssembly.Memory;
  processCylinderTail(count: number): void;
  processBlock(count: number): void;
}

export interface HabitatAcousticsWasmViews {
  readonly isWasm: boolean;
  readonly generation: number;
  readonly wasmByteLength: number;
  readonly S: Float64Array;
  readonly I: Int32Array;
  readonly chirps: Float64Array;
  readonly inL256: Float32Array;
  readonly inR256: Float32Array;
  readonly inL128: Float32Array;
  readonly inR128: Float32Array;
  readonly outL256: Float32Array;
  readonly outR256: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly fdnLines: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  readonly processCylinderTail: ((count: number) => void) | null;
  readonly processBlock: ((count: number) => void) | null;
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

export function decodeHabitatAcousticsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getHabitatAcousticsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeHabitatAcousticsWasmBase64(AUDIO_HABITAT_ACOUSTICS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getHabitatAcousticsWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getHabitatAcousticsWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > HABITAT_ACOUSTICS_WASM_MAX_BYTES) {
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

function bindViews(
  buf: ArrayBuffer,
  fdnLens: readonly [number, number, number, number],
  isWasm: boolean,
  generation: number,
  wasmByteLength: number,
  exports: HabitatAcousticsWasmExports | null,
): HabitatAcousticsWasmViews {
  const S = new Float64Array(buf, OFF_S_F64, 64);
  const I = new Int32Array(buf, OFF_I_I32, 32);
  const chirps = new Float64Array(buf, OFF_CHIRPS_F64, 16);

  const l0 = fdnLens[0];
  const l1 = fdnLens[1];
  const l2 = fdnLens[2];
  const l3 = fdnLens[3];
  const b0 = OFF_FDN_POOL;
  const b1 = b0 + l0 * 4;
  const b2 = b1 + l1 * 4;
  const b3 = b2 + l2 * 4;

  I[8] = l0;
  I[9] = l1;
  I[10] = l2;
  I[11] = l3;
  I[12] = b0;
  I[13] = b1;
  I[14] = b2;
  I[15] = b3;

  return {
    isWasm,
    generation,
    wasmByteLength,
    S,
    I,
    chirps,
    inL256: new Float32Array(buf, OFF_IN_L, HABITAT_ACOUSTICS_CHUNK_FRAMES),
    inR256: new Float32Array(buf, OFF_IN_R, HABITAT_ACOUSTICS_CHUNK_FRAMES),
    inL128: new Float32Array(buf, OFF_IN_L, HABITAT_ACOUSTICS_WORKLET_FRAMES),
    inR128: new Float32Array(buf, OFF_IN_R, HABITAT_ACOUSTICS_WORKLET_FRAMES),
    outL256: new Float32Array(buf, OFF_OUT_L, HABITAT_ACOUSTICS_CHUNK_FRAMES),
    outR256: new Float32Array(buf, OFF_OUT_R, HABITAT_ACOUSTICS_CHUNK_FRAMES),
    outL128: new Float32Array(buf, OFF_OUT_L, HABITAT_ACOUSTICS_WORKLET_FRAMES),
    outR128: new Float32Array(buf, OFF_OUT_R, HABITAT_ACOUSTICS_WORKLET_FRAMES),
    fdnLines: [
      new Float32Array(buf, b0, l0),
      new Float32Array(buf, b1, l1),
      new Float32Array(buf, b2, l2),
      new Float32Array(buf, b3, l3),
    ],
    processCylinderTail: exports ? exports.processCylinderTail : null,
    processBlock: exports ? exports.processBlock : null,
  };
}

export function createHabitatAcousticsWasmViews(
  fdnLens: readonly [number, number, number, number],
): HabitatAcousticsWasmViews {
  const totalFdnBytes = (fdnLens[0] + fdnLens[1] + fdnLens[2] + fdnLens[3]) * 4;
  if (OFF_FDN_POOL + totalFdnBytes <= HABITAT_ACOUSTICS_BACKING_BYTES) {
    const mod = getHabitatAcousticsWasmModule();
    if (mod !== null) {
      try {
        const instance = new WebAssembly.Instance(mod);
        const exports = instance.exports as unknown as HabitatAcousticsWasmExports;
        if (
          exports.mem &&
          typeof exports.processCylinderTail === 'function' &&
          typeof exports.processBlock === 'function' &&
          exports.mem.buffer.byteLength ===
            HABITAT_ACOUSTICS_WASM_MAX_PAGES * HABITAT_ACOUSTICS_BACKING_BYTES
        ) {
          return bindViews(
            exports.mem.buffer,
            fdnLens,
            true,
            wasmGeneration,
            getHabitatAcousticsWasmBytes().byteLength,
            exports,
          );
        }
      } catch {
        // Fall back to pure-JS ArrayBuffer backing below.
      }
    }
  }
  return bindViews(
    new ArrayBuffer(HABITAT_ACOUSTICS_BACKING_BYTES),
    fdnLens,
    false,
    wasmGeneration,
    0,
    null,
  );
}

export function getHabitatAcousticsWasmGeneration(): number {
  return wasmGeneration;
}

export function isHabitatAcousticsWasmDisabledForTest(): boolean {
  return disabledForTest;
}

export function setHabitatAcousticsWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetHabitatAcousticsWasmForTest(): void {
  disabledForTest = false;
  cachedBytes = null;
  cachedModule = undefined;
  wasmGeneration++;
}
