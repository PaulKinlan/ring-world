// Synchronous WAT/WASM runtime bridge for packages/audio/src/music `AmbientMusicVoice` DSP kernel.
// Compiles the <= 4,096 B zero-import kernel synchronously inside AudioWorkletGlobalScope,
// Web Workers, browser main threads, and Node, while falling back cleanly to pure TS when
// WebAssembly is unavailable or disabled (e.g. Cloudflare `workerd`).
import { MUSIC_KERNEL_WASM_B64 } from './bytes.ts';

export const MUSIC_WASM_MAX_BYTES = 4096;
export const MUSIC_WASM_CHUNK_FRAMES = 4096;
export const MUSIC_PAD_VOICES = 6;
export const MUSIC_MOTIF_SLOTS = 8;

// Scalar indices inside `stateI32` (Int32Array at byte 0, length 2) and `stateF64` (Float64Array at byte 136, length 13).
export const STATE_I32_ENV_STAGE = 0;
export const STATE_I32_ENV_HOLD_SAMPLES = 1;

export const STATE_F64_ENV_LEVEL = 0;
export const STATE_F64_ENV_PEAK = 1;
export const STATE_F64_ENV_ATTACK_STEP = 2;
export const STATE_F64_ENV_DISSOLVE_MUL = 3;
export const STATE_F64_BREATH_PHASE = 4;
export const STATE_F64_DRIFT_PHASE = 5;
export const STATE_F64_GAIN_SLEW = 6;
export const STATE_F64_WIND_DUCK_SLEW = 7;
export const STATE_F64_DAYLIGHT_SLEW = 8;
export const STATE_F64_ECLIPSE_SLEW = 9;
export const STATE_F64_ENCLOSURE_SLEW = 10;
export const STATE_F64_LP_L = 11;
export const STATE_F64_LP_R = 12;

export interface MusicVoiceStateViews {
  readonly stateI32: Int32Array;
  readonly mActive: Int32Array;
  readonly mDelay: Int32Array;
  readonly mElapsed: Int32Array;
  readonly mAttack: Int32Array;
  readonly stateF64: Float64Array;
  readonly padPhase: Float64Array;
  readonly padPhaseInc: Float64Array;
  readonly padAmp: Float64Array;
  readonly padPanL: Float64Array;
  readonly padPanR: Float64Array;
  readonly mReleaseRate: Float64Array;
  readonly mPhase: Float64Array;
  readonly mPhaseInc: Float64Array;
  readonly mOvertonePhase: Float64Array;
  readonly mOvertoneInc: Float64Array;
  readonly mAmp: Float64Array;
  readonly mPanL: Float64Array;
  readonly mPanR: Float64Array;
}

export interface MusicWasmInstance extends MusicVoiceStateViews {
  readonly byteLength: number;
  readonly mem: WebAssembly.Memory;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  renderBlock(
    count: number,
    mono: number,
    maxCutoff: number,
    invSr: number,
    slewAlpha: number,
    targetGain: number,
    targetWindDuck: number,
    targetDaylight: number,
    targetEclipse: number,
    targetEnclosure: number,
    breathInc: number,
    driftInc: number,
    driftRatioDepth: number,
    baseBrightnessHz: number,
  ): number;
}

interface RawMusicExports {
  mem?: WebAssembly.Memory;
  renderBlock?: (
    count: number,
    mono: number,
    maxCutoff: number,
    invSr: number,
    slewAlpha: number,
    targetGain: number,
    targetWindDuck: number,
    targetDaylight: number,
    targetEclipse: number,
    targetEnclosure: number,
    breathInc: number,
    driftInc: number,
    driftRatioDepth: number,
    baseBrightnessHz: number,
  ) => number;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(b64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const clean = b64.replace(/=+$/u, '');
  const bytes = new Uint8Array((clean.length * 3) >> 2);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_ALPHABET.indexOf(clean[i] ?? 'A');
    const b = B64_ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c = B64_ALPHABET.indexOf(clean[i + 2] ?? 'A');
    const d = B64_ALPHABET.indexOf(clean[i + 3] ?? 'A');
    const v = (a << 18) | (b << 12) | (Math.max(0, c) << 6) | Math.max(0, d);
    bytes[p++] = (v >>> 16) & 0xff;
    if (i + 2 < clean.length) bytes[p++] = (v >>> 8) & 0xff;
    if (i + 3 < clean.length) bytes[p++] = v & 0xff;
  }
  return bytes;
}

function bindStateViews(buf: ArrayBuffer): MusicVoiceStateViews {
  return {
    stateI32: new Int32Array(buf, 0, 2),
    mActive: new Int32Array(buf, 8, MUSIC_MOTIF_SLOTS),
    mDelay: new Int32Array(buf, 40, MUSIC_MOTIF_SLOTS),
    mElapsed: new Int32Array(buf, 72, MUSIC_MOTIF_SLOTS),
    mAttack: new Int32Array(buf, 104, MUSIC_MOTIF_SLOTS),
    stateF64: new Float64Array(buf, 136, 13),
    padPhase: new Float64Array(buf, 256, MUSIC_PAD_VOICES),
    padPhaseInc: new Float64Array(buf, 304, MUSIC_PAD_VOICES),
    padAmp: new Float64Array(buf, 352, MUSIC_PAD_VOICES),
    padPanL: new Float64Array(buf, 400, MUSIC_PAD_VOICES),
    padPanR: new Float64Array(buf, 448, MUSIC_PAD_VOICES),
    mReleaseRate: new Float64Array(buf, 512, MUSIC_MOTIF_SLOTS),
    mPhase: new Float64Array(buf, 576, MUSIC_MOTIF_SLOTS),
    mPhaseInc: new Float64Array(buf, 640, MUSIC_MOTIF_SLOTS),
    mOvertonePhase: new Float64Array(buf, 704, MUSIC_MOTIF_SLOTS),
    mOvertoneInc: new Float64Array(buf, 768, MUSIC_MOTIF_SLOTS),
    mAmp: new Float64Array(buf, 832, MUSIC_MOTIF_SLOTS),
    mPanL: new Float64Array(buf, 896, MUSIC_MOTIF_SLOTS),
    mPanR: new Float64Array(buf, 960, MUSIC_MOTIF_SLOTS),
  };
}

/** Creates standalone state views backed by a single 1 KiB ArrayBuffer for pure-TS fallback. */
export function createMusicFallbackStateViews(): MusicVoiceStateViews {
  return bindStateViews(new ArrayBuffer(1024));
}

let disabledForTest = false;
let compileAttempted = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;

/** Lazily compiles and caches the shared synchronous WASM module once across instances. */
export function getMusicWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (compileAttempted) return cachedModule;
  compileAttempted = true;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64(MUSIC_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > MUSIC_WASM_MAX_BYTES) {
      return null;
    }
    cachedByteLength = bytes.byteLength;
    cachedModule = new WebAssembly.Module(bytes as BufferSource);
    return cachedModule;
  } catch {
    return null;
  }
}

/** Instantiates one zero-allocation WASM synthesis instance for an `AmbientMusicVoice`, or `null`. */
export function createMusicWasmInstance(): MusicWasmInstance | null {
  const mod = getMusicWasmModule();
  if (!mod) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const ex = instance.exports as RawMusicExports;
    if (!(ex.mem instanceof WebAssembly.Memory) || typeof ex.renderBlock !== 'function') {
      return null;
    }
    const buf = ex.mem.buffer;
    return {
      byteLength: cachedByteLength,
      mem: ex.mem,
      ...bindStateViews(buf),
      outL: new Float32Array(buf, 1024, MUSIC_WASM_CHUNK_FRAMES),
      outR: new Float32Array(buf, 17408, MUSIC_WASM_CHUNK_FRAMES),
      outL128: new Float32Array(buf, 1024, 128),
      outR128: new Float32Array(buf, 17408, 128),
      renderBlock: ex.renderBlock,
    };
  } catch {
    return null;
  }
}

/** Toggles WASM execution in tests so pure-TS fallback and parity suites remain covered. */
export function setMusicWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

/** Returns true when synchronous WAT/WASM AmbientMusicVoice acceleration is available and enabled. */
export function isMusicWasmActive(): boolean {
  return getMusicWasmModule() !== null;
}

/** Returns the compiled WASM kernel byte length when loaded, or `0`. */
export function getMusicWasmByteLength(): number {
  getMusicWasmModule();
  return cachedByteLength;
}
