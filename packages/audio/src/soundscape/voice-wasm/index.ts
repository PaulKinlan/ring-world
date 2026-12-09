// Lazy synchronous WebAssembly runtime and TS fallback control for `@arcward/audio`
// `SoundscapeVoice` (`packages/audio/src/soundscape/voice.ts`).
//
// `soundscape-voice-kernel.wasm` is <= 4,096 B with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously in AudioWorklet, Worker, and Node.
import { SOUNDSCAPE_VOICE_KERNEL_WASM_B64 } from './bytes.ts';

export const SOUNDSCAPE_VOICE_WASM_MAX_CHUNK = 1024;

interface SoundscapeVoiceKernelExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(count: number): number;
}

export interface SoundscapeVoiceWasmRuntime {
  readonly exports: SoundscapeVoiceKernelExports;
  /** Bytes 0..47: 12 xorshift32 RNG states (`rng`). */
  readonly rng: Uint32Array;
  /** Bytes 48..111: counters, active flags, mono, hasRight. */
  readonly i32: Int32Array;
  /** Bytes 128..455: scalars, 13 current gains, 13 target gains, lpL/lpR. */
  readonly f64: Float64Array;
  /** Bytes 512..1031: 13 TptSvf x 5 f64s (ic1, ic2, a1, a2, a3). */
  readonly svf: Float64Array;
  /** Bytes 1056..1311: 4 Drip slots x 64B. */
  readonly dripI32: Int32Array;
  readonly dripF64: Float64Array;
  readonly dripF32: Float32Array;
  /** Bytes 1312..1631: 4 Chorus slots x 80B. */
  readonly chorusI32: Int32Array;
  readonly chorusF32: Float32Array;
  readonly chorusF64: Float64Array;
  /** Preallocated per-chunk I/O views (zero per-block allocations). */
  readonly inOutL: Float32Array;
  readonly inOutR: Float32Array;
  readonly inOutL128: Float32Array;
  readonly inOutR128: Float32Array;
  readonly dryL: Float64Array;
  readonly dryR: Float64Array;
  readonly caveWOut: Float64Array;
}

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // Pure-JS fallback for AudioWorkletGlobalScope implementations without `atob`.
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(len));
  let o = 0;
  for (let i = 0; i < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
}

let cachedRuntime: SoundscapeVoiceWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceSoundscapeVoiceTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetSoundscapeVoiceWasmCacheForTest(): void {
  cachedRuntime = undefined;
}

export function getSoundscapeVoiceWasmRuntime(): SoundscapeVoiceWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(SOUNDSCAPE_VOICE_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as SoundscapeVoiceKernelExports;
    if (!exports.mem || typeof exports.renderBlock !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      rng: new Uint32Array(buf, 0, 12),
      i32: new Int32Array(buf, 48, 16),
      f64: new Float64Array(buf, 128, 41),
      svf: new Float64Array(buf, 512, 65),
      dripI32: new Int32Array(buf, 1056, 64),
      dripF64: new Float64Array(buf, 1056, 32),
      dripF32: new Float32Array(buf, 1056, 64),
      chorusI32: new Int32Array(buf, 1312, 80),
      chorusF32: new Float32Array(buf, 1312, 80),
      chorusF64: new Float64Array(buf, 1312, 40),
      inOutL: new Float32Array(buf, 2048, SOUNDSCAPE_VOICE_WASM_MAX_CHUNK),
      inOutR: new Float32Array(buf, 6144, SOUNDSCAPE_VOICE_WASM_MAX_CHUNK),
      inOutL128: new Float32Array(buf, 2048, 128),
      inOutR128: new Float32Array(buf, 6144, 128),
      dryL: new Float64Array(buf, 10240, SOUNDSCAPE_VOICE_WASM_MAX_CHUNK),
      dryR: new Float64Array(buf, 18432, SOUNDSCAPE_VOICE_WASM_MAX_CHUNK),
      caveWOut: new Float64Array(buf, 26624, SOUNDSCAPE_VOICE_WASM_MAX_CHUNK),
    };
  } catch {
    cachedRuntime = null;
  }
  return cachedRuntime;
}

export function isSoundscapeVoiceWasmActive(): boolean {
  return getSoundscapeVoiceWasmRuntime() !== null;
}
