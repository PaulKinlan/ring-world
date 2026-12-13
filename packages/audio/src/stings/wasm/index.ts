import { STING_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_STING_PARTIALS = 6;
export const STING_WASM_CHUNK_FRAMES = 4096;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(b64: string): Uint8Array {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const out = new Uint8Array((len * 3) >>> 2);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_ALPHABET.indexOf(b64.charAt(i));
    const b = B64_ALPHABET.indexOf(b64.charAt(i + 1));
    const c = i + 2 < len ? B64_ALPHABET.indexOf(b64.charAt(i + 2)) : 0;
    const d = i + 3 < len ? B64_ALPHABET.indexOf(b64.charAt(i + 3)) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new Error('Invalid base64 character in embedded WASM module');
    }
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (triple >>> 16) & 0xff;
    if (i + 2 < len) out[p++] = (triple >>> 8) & 0xff;
    if (i + 3 < len) out[p++] = triple & 0xff;
  }
  return out;
}

let decodedWasmBytes: Uint8Array | null = null;
let cachedModule: WebAssembly.Module | null | undefined;
let wasmDisabledForTest = false;

function getDecodedWasmBytes(): Uint8Array {
  if (!decodedWasmBytes) {
    decodedWasmBytes = decodeBase64(STING_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

export function getStingWasmByteLength(): number {
  let end = STING_KERNEL_WASM_B64.length;
  while (end > 0 && STING_KERNEL_WASM_B64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
}

export function setStingWasmDisabledForTest(disabled: boolean): void {
  wasmDisabledForTest = disabled;
}

export function isStingWasmDisabledForTest(): boolean {
  return wasmDisabledForTest;
}

function getStingKernelModule(): WebAssembly.Module | null {
  if (wasmDisabledForTest) return null;
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    // Single synchronous compile for <= 4,096 B audio kernel (AudioWorklet + worker safe).
    cachedModule = new WebAssembly.Module(getDecodedWasmBytes() as Uint8Array<ArrayBuffer>);
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

export function isStingWasmAvailable(): boolean {
  return getStingKernelModule() !== null;
}

export interface StingWasmInstance {
  readonly active: Int32Array;
  readonly delaySamples: Int32Array;
  readonly elapsedSamples: Int32Array;
  readonly attackSamples: Int32Array;
  readonly releaseRate: Float64Array;
  readonly phase: Float64Array;
  readonly phaseInc: Float64Array;
  readonly amp: Float64Array;
  readonly panL: Float64Array;
  readonly panR: Float64Array;
  readonly shimmerPhase: Float64Array;
  readonly shimmerInc: Float64Array;
  readonly shimmerDepth: Float64Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly outL256: Float32Array;
  readonly outR256: Float32Array;
  renderBlock(count: number, catGain: number, mono: number): void;
}

export function createStingWasmInstance(): StingWasmInstance | null {
  const mod = getStingKernelModule();
  if (!mod) return null;
  try {
    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem;
    const renderBlock = instance.exports.renderBlock;
    if (!(mem instanceof WebAssembly.Memory) || typeof renderBlock !== 'function') {
      return null;
    }
    const buf = mem.buffer;
    const outL = new Float32Array(buf, 1024, STING_WASM_CHUNK_FRAMES);
    const outR = new Float32Array(buf, 17408, STING_WASM_CHUNK_FRAMES);
    return {
      active: new Int32Array(buf, 0, MAX_STING_PARTIALS),
      delaySamples: new Int32Array(buf, 32, MAX_STING_PARTIALS),
      elapsedSamples: new Int32Array(buf, 64, MAX_STING_PARTIALS),
      attackSamples: new Int32Array(buf, 96, MAX_STING_PARTIALS),
      releaseRate: new Float64Array(buf, 128, MAX_STING_PARTIALS),
      phase: new Float64Array(buf, 176, MAX_STING_PARTIALS),
      phaseInc: new Float64Array(buf, 224, MAX_STING_PARTIALS),
      amp: new Float64Array(buf, 272, MAX_STING_PARTIALS),
      panL: new Float64Array(buf, 320, MAX_STING_PARTIALS),
      panR: new Float64Array(buf, 368, MAX_STING_PARTIALS),
      shimmerPhase: new Float64Array(buf, 416, MAX_STING_PARTIALS),
      shimmerInc: new Float64Array(buf, 464, MAX_STING_PARTIALS),
      shimmerDepth: new Float64Array(buf, 512, MAX_STING_PARTIALS),
      outL,
      outR,
      outL128: outL.subarray(0, 128),
      outR128: outR.subarray(0, 128),
      outL256: outL.subarray(0, 256),
      outR256: outR.subarray(0, 256),
      renderBlock: renderBlock as (count: number, catGain: number, mono: number) => void,
    };
  } catch {
    return null;
  }
}
