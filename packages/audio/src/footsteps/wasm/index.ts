// Synchronous WAT/WASM DSP bridge for `packages/audio/src/footsteps/voice.ts`.
// Compiles the <= 4 KiB zero-import kernel synchronously inside AudioWorklet, workers, Node,
// and browser main threads, with an automatic pure-TS fallback when `WebAssembly.Module` is
// unavailable or restricted (such as Cloudflare `workerd`).
import { FOOTSTEPS_KERNEL_WASM_B64 } from './bytes.ts';

export const FOOTSTEPS_VOICE_SLOTS = 4;
export const FOOTSTEPS_STATE_BYTES = 832;
export const FOOTSTEPS_STATE_U32_LEN = FOOTSTEPS_STATE_BYTES >>> 2;
export const FOOTSTEPS_MAX_BLOCK_SAMPLES = 4096;
export const FOOTSTEPS_WORKLET_QUANTUM = 128;

// Header offsets (in bytes, plus typed element indices for direct zero-shift indexing).
export const HDR_CURRENT_GAIN_F64 = 0; // byte 0
export const HDR_TARGET_GAIN_F64 = 1; // byte 8
export const HDR_GAIN_ALPHA_F64 = 2; // byte 16
export const HDR_TWO_PI_OVER_SR_F64 = 3; // byte 24
export const HDR_NYQUIST_SAFE_F64 = 4; // byte 32
export const HDR_NOISE_RNG_U32 = 10; // byte 40
export const HDR_ACTIVE_VOICES_I32 = 11; // byte 44
export const HDR_COUNT_I32 = 12; // byte 48
export const HDR_MONO_I32 = 13; // byte 52
export const HDR_HAS_RIGHT_I32 = 14; // byte 56

// Slot geometry: 4 slots x 192 bytes starting at byte 64.
export const SLOT_BASE_BYTES = 64;
export const SLOT_STRIDE_BYTES = 192;
export const SLOT_STRIDE_I32 = SLOT_STRIDE_BYTES >>> 2; // 48
export const SLOT_STRIDE_F64 = SLOT_STRIDE_BYTES >>> 3; // 24

// Slot field indices relative to slot base in Int32Array:
export const SLOT_I32_ACTIVE = 0; // +0
export const SLOT_I32_AGE = 1; // +4
export const SLOT_I32_ATTACK_SAMPLES = 2; // +8
export const SLOT_I32_BUBBLE_CHIRP = 3; // +12

// Slot field indices relative to slot base in Float64Array:
export const SLOT_F64_THUMP_PHASE = 2; // +16
export const SLOT_F64_THUMP_HZ = 3; // +24
export const SLOT_F64_THUMP_ENV = 4; // +32
export const SLOT_F64_THUMP_DECAY = 5; // +40
export const SLOT_F64_NOISE_ENV = 6; // +48
export const SLOT_F64_NOISE_DECAY = 7; // +56
export const SLOT_F64_NOISE_PULSE_RATE = 8; // +64
export const SLOT_F64_MODE1_PHASE = 9; // +72
export const SLOT_F64_MODE2_PHASE = 10; // +80
export const SLOT_F64_MODE1_HZ = 11; // +88
export const SLOT_F64_MODE2_HZ = 12; // +96
export const SLOT_F64_MODE_ENV = 13; // +104
export const SLOT_F64_MODE_DECAY = 14; // +112
export const SLOT_F64_PAN_L = 15; // +120
export const SLOT_F64_PAN_R = 16; // +128
export const SLOT_F64_SVF_IC1 = 17; // +136
export const SLOT_F64_SVF_IC2 = 18; // +144
export const SLOT_F64_SVF_A1 = 19; // +152
export const SLOT_F64_SVF_A2 = 20; // +160
export const SLOT_F64_SVF_A3 = 21; // +168

const OUT_L_BYTE_OFFSET = 1024;
const OUT_R_BYTE_OFFSET = 17408;

export interface FootstepsWasmOwner {
  pullFromWasmState(wasmStateU32: Uint32Array): void;
}

export interface FootstepsWasmKernel {
  readonly byteLength: number;
  readonly stateU32: Uint32Array;
  readonly memF64: Float64Array;
  readonly memI32: Int32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  /** Pre-allocated 128-sample AudioWorklet output slice views (zero per-quantum allocations). */
  readonly q128L: Float32Array;
  readonly q128R: Float32Array;
  renderBlock(): void;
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

let disabledForTest = false;
let initAttempted = false;
let cachedKernel: FootstepsWasmKernel | null = null;
let activeOwner: FootstepsWasmOwner | null = null;

function initKernel(): FootstepsWasmKernel | null {
  if (initAttempted) return cachedKernel;
  initAttempted = true;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64(FOOTSTEPS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as {
      mem?: WebAssembly.Memory;
      renderBlock?: () => void;
    };
    if (!exports.mem || typeof exports.renderBlock !== 'function') {
      return null;
    }
    const buf = exports.mem.buffer;
    const outL = new Float32Array(buf, OUT_L_BYTE_OFFSET, FOOTSTEPS_MAX_BLOCK_SAMPLES);
    const outR = new Float32Array(buf, OUT_R_BYTE_OFFSET, FOOTSTEPS_MAX_BLOCK_SAMPLES);
    cachedKernel = {
      byteLength: bytes.byteLength,
      stateU32: new Uint32Array(buf, 0, FOOTSTEPS_STATE_U32_LEN),
      memF64: new Float64Array(buf, 0, FOOTSTEPS_STATE_BYTES >>> 3),
      memI32: new Int32Array(buf, 0, FOOTSTEPS_STATE_U32_LEN),
      outL,
      outR,
      q128L: outL.subarray(0, FOOTSTEPS_WORKLET_QUANTUM),
      q128R: outR.subarray(0, FOOTSTEPS_WORKLET_QUANTUM),
      renderBlock: exports.renderBlock,
    };
    return cachedKernel;
  } catch {
    // Cloudflare `workerd` forbids dynamic WebAssembly.Module; fall back cleanly to pure TS.
    return null;
  }
}

/** Returns the active synchronous WASM footsteps kernel, or `null` when unavailable/disabled. */
export function getFootstepsWasmKernel(): FootstepsWasmKernel | null {
  if (disabledForTest) return null;
  return initKernel();
}

/** Claims the shared linear-memory kernel for `owner`, flushing any previous owner first. */
export function claimFootstepsWasmKernel(
  owner: FootstepsWasmOwner,
  ownerStateU32: Uint32Array,
): FootstepsWasmKernel | null {
  const kernel = getFootstepsWasmKernel();
  if (!kernel) return null;
  if (activeOwner !== owner) {
    if (activeOwner !== null) {
      activeOwner.pullFromWasmState(kernel.stateU32);
    }
    kernel.stateU32.set(ownerStateU32);
    activeOwner = owner;
  }
  return kernel;
}

/** Syncs live WASM linear memory back into `owner` and releases ownership cleanly. */
export function releaseFootstepsWasmOwner(owner: FootstepsWasmOwner): void {
  if (activeOwner === owner && cachedKernel !== null) {
    owner.pullFromWasmState(cachedKernel.stateU32);
    activeOwner = null;
  }
}

/** Reads live `activeVoices` without pulling the full state block when `owner` owns WASM. */
export function isFootstepsWasmOwner(owner: FootstepsWasmOwner): FootstepsWasmKernel | null {
  if (disabledForTest || activeOwner !== owner) return null;
  return cachedKernel;
}

/** Toggles WASM execution in tests so pure-TS fallbacks and parity benchmarks stay covered. */
export function setFootstepsWasmDisabledForTest(disabled: boolean): void {
  if (disabled && activeOwner !== null && cachedKernel !== null) {
    activeOwner.pullFromWasmState(cachedKernel.stateU32);
    activeOwner = null;
  }
  disabledForTest = disabled;
}

/** Returns true when synchronous WAT/WASM footsteps acceleration is active. */
export function isFootstepsWasmActive(): boolean {
  return getFootstepsWasmKernel() !== null;
}
