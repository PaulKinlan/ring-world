// Lazy synchronous WebAssembly runtime for @arcward/render Starwell optical beam
// coordinate packing (`?flags=starwell-beams`, Refs #736).
//
// `beams-kernel.wasm` is strictly <= 4,096 bytes with zero external imports and fixed 1-page
// (65,536 B) static linear memory (0 memory.grow). Decoded via pure-JS B64_LUT (atob-free)
// with automatic pure-TS fallback when WebAssembly is unavailable.
import type { RingPos } from '@arcward/core';
import type { StarwellBeamKind, StarwellBeamRenderInput } from '../beams.ts';
import { STARWELL_BEAMS_WASM_B64 } from './bytes.ts';

const MAX_BEAMS = 12;
const UNIFORM_FLOATS = 12;
const FLOATS_PER_ITEM = 8;
const STORAGE_FLOATS = MAX_BEAMS * FLOATS_PER_ITEM;

const KIND_ID_MAP: Readonly<Record<StarwellBeamKind, number>> = {
  skylight: 0,
  biovent: 1,
  uplink: 2,
};

function kindToId(kind: unknown): number {
  if (typeof kind === 'string' && Object.hasOwn(KIND_ID_MAP, kind)) {
    return KIND_ID_MAP[kind as StarwellBeamKind];
  }
  return 0;
}

/** Maximum input/output beams processed per WASM call inside the 1-page static arena. */
export const STARWELL_WASM_CHUNK_MAX = 512;
/** Number of float64 elements per beam in the flat input buffer (`packStarwellBeamsFlatWasm`). */
export const STARWELL_BEAM_FLAT_STRIDE = 10;

const OFF_FRAME_IN = 0;
const OFF_UNIFORM_OUT = 128;
const OFF_BEAMS_IN = 256;
const OFF_STORAGE_OUT = 41216;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >> 2));
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

interface StarwellBeamsExports {
  readonly mem: WebAssembly.Memory;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, circM: number): number;
  packBeams(inputCount: number, maxOut: number, indexOffset: number, writeUniforms: number): number;
}

interface StarwellBeamsRuntime {
  readonly exports: StarwellBeamsExports;
  readonly f64: Float64Array;
  readonly f32: Float32Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: StarwellBeamsRuntime | null = null;
let wasmUnavailable = false;
let forceFallback = false;

/** Returns the raw compiled `beams-kernel.wasm` bytes (<= 4,096 B). */
export function getStarwellBeamsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(STARWELL_BEAMS_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getStarwellBeamsWasmModule(): WebAssembly.Module | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getStarwellBeamsWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled Starwell beams kernel module transferred across workers. */
export function seedStarwellBeamsWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

/** Forces pure-TS fallback in unit tests without mutating `globalThis.WebAssembly`. */
export function setStarwellBeamsWasmForceFallbackForTest(force: boolean): void {
  forceFallback = force;
}

/** Resets cached WASM state so unit tests can exercise fresh `WebAssembly === undefined` cold boot. */
export function resetStarwellBeamsWasmRuntimeForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  runtime = null;
  wasmUnavailable = false;
  forceFallback = false;
}

function getRuntime(): StarwellBeamsRuntime | null {
  if (forceFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getStarwellBeamsWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as StarwellBeamsExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      f64: new Float64Array(buffer),
      f32: new Float32Array(buffer),
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous Starwell beams WASM runtime is active. */
export function isStarwellBeamsWasmAvailable(): boolean {
  return getRuntime() !== null;
}

/** Direct wrapper around the bit-exact WASM `deltaPosS` kernel (for unit verification). */
export function deltaPosSWasm(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  circumferenceM: number,
): number | null {
  const rt = getRuntime();
  if (rt === null) return null;
  try {
    return rt.exports.deltaPosS(aTs0, aS, bTs0, bS, circumferenceM);
  } catch {
    return null;
  }
}

function writeFrameInputs(
  f64: Float64Array,
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  circumferenceM: number,
  timeS: number,
  reducedMotion: boolean,
  camRight: readonly [number, number, number],
  camUp: readonly [number, number, number],
  skyLight: number,
  airDensity: number,
): void {
  const base = OFF_FRAME_IN >>> 3;
  f64[base] = viewPos.ts0;
  f64[base + 1] = viewPos.s;
  f64[base + 2] = viewPos.u;
  f64[base + 3] = circumferenceM;
  f64[base + 4] = timeS;
  f64[base + 5] = reducedMotion ? 1 : 0;
  f64[base + 6] = camRight[0];
  f64[base + 7] = camRight[1];
  f64[base + 8] = camRight[2];
  f64[base + 9] = camUp[0];
  f64[base + 10] = camUp[1];
  f64[base + 11] = camUp[2];
  f64[base + 12] = skyLight;
  f64[base + 13] = airDensity;
}

/**
 * Zero-allocation WASM packer for `packStarwellBeamsInto`.
 * Returns packed instance count (`>= 0`), or `null` when WASM is unavailable (triggering TS fallback).
 */
export function packStarwellBeamsWasm(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  beams: readonly StarwellBeamRenderInput[],
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  circumferenceM: number,
  timeS: number,
  reducedMotion: boolean,
  camRight: readonly [number, number, number],
  camUp: readonly [number, number, number],
  skyLight: number,
  airDensity: number,
): number | null {
  if (uniformOut.length < UNIFORM_FLOATS || storageOut.length < STORAGE_FLOATS) {
    return 0;
  }
  const rt = getRuntime();
  if (rt === null) return null;

  if (!Array.isArray(beams) || beams.length === 0) {
    uniformOut[0] = 0;
    return 0;
  }

  const { exports, f64, f32 } = rt;
  writeFrameInputs(
    f64,
    viewPos,
    circumferenceM,
    timeS,
    reducedMotion,
    camRight,
    camUp,
    skyLight,
    airDensity,
  );

  const limit = Math.min(beams.length, MAX_BEAMS);
  const inBase = OFF_BEAMS_IN >>> 3;
  for (let i = 0; i < limit; i++) {
    const dst = inBase + i * STARWELL_BEAM_FLAT_STRIDE;
    const b = beams[i];
    if (!b?.pos) {
      f64[dst + 9] = 0;
      continue;
    }
    f64[dst] = b.pos.ts0;
    f64[dst + 1] = b.pos.s;
    f64[dst + 2] = b.pos.u;
    f64[dst + 3] = b.pos.h;
    f64[dst + 4] = b.radiusM;
    f64[dst + 5] = b.heightM;
    f64[dst + 6] = b.intensity;
    f64[dst + 7] = kindToId(b.kind);
    const hasPhase = b.phaseOffset != null;
    f64[dst + 8] = hasPhase ? (b.phaseOffset as number) : 0;
    f64[dst + 9] = hasPhase ? 3 : 1;
  }

  let count: number;
  try {
    count = exports.packBeams(limit, MAX_BEAMS, 0, 1);
  } catch {
    return null;
  }
  if (count < 0) {
    uniformOut[0] = 0;
    return 0;
  }

  const uBase = OFF_UNIFORM_OUT >>> 2;
  for (let i = 0; i < UNIFORM_FLOATS; i++) {
    uniformOut[i] = f32[uBase + i] as number;
  }
  const sBase = OFF_STORAGE_OUT >>> 2;
  const nFloats = count * FLOATS_PER_ITEM;
  for (let i = 0; i < nFloats; i++) {
    storageOut[i] = f32[sBase + i] as number;
  }
  return count;
}

/**
 * Chunked flat-buffer WASM packer supporting arbitrary candidate pools (`> 512` items across
 * `512`-item static arena chunks).
 *
 * `flatIn` packs `STARWELL_BEAM_FLAT_STRIDE` (`10`) float64 values per candidate:
 * `[ts0, s, u, h, radiusM, heightM, intensity, kindId, phaseOffset, flags]`
 * where `flags` bit `0` = valid position and bit `1` = explicit `phaseOffset`.
 *
 * Returns total packed beams (`>= 0`), or `null` when WASM is unavailable.
 */
export function packStarwellBeamsFlatWasm(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  flatIn: Float64Array,
  inputCount: number,
  maxOut: number,
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  circumferenceM: number,
  timeS: number,
  reducedMotion: boolean,
  camRight: readonly [number, number, number],
  camUp: readonly [number, number, number],
  skyLight: number,
  airDensity: number,
): number | null {
  if (!Number.isSafeInteger(inputCount) || !Number.isSafeInteger(maxOut) || maxOut <= 0) {
    return 0;
  }
  if (uniformOut.length < UNIFORM_FLOATS || storageOut.length < maxOut * FLOATS_PER_ITEM) {
    return 0;
  }
  if (inputCount <= 0) {
    uniformOut[0] = 0;
    return 0;
  }
  if (flatIn.length < inputCount * STARWELL_BEAM_FLAT_STRIDE) {
    return null;
  }

  const rt = getRuntime();
  if (rt === null) return null;

  const { exports, f64, f32 } = rt;
  writeFrameInputs(
    f64,
    viewPos,
    circumferenceM,
    timeS,
    reducedMotion,
    camRight,
    camUp,
    skyLight,
    airDensity,
  );

  const inBase = OFF_BEAMS_IN >>> 3;
  const uBase = OFF_UNIFORM_OUT >>> 2;
  const sBase = OFF_STORAGE_OUT >>> 2;
  let totalWritten = 0;

  try {
    for (
      let start = 0;
      start < inputCount && totalWritten < maxOut;
      start += STARWELL_WASM_CHUNK_MAX
    ) {
      const chunkIn = Math.min(STARWELL_WASM_CHUNK_MAX, inputCount - start);
      const chunkMaxOut = Math.min(STARWELL_WASM_CHUNK_MAX, maxOut - totalWritten);
      const isFirst = start === 0;

      f64.set(
        flatIn.subarray(
          start * STARWELL_BEAM_FLAT_STRIDE,
          (start + chunkIn) * STARWELL_BEAM_FLAT_STRIDE,
        ),
        inBase,
      );

      const written = exports.packBeams(chunkIn, chunkMaxOut, start, isFirst ? 1 : 0);
      if (written < 0) {
        uniformOut[0] = 0;
        return 0;
      }

      if (isFirst) {
        for (let i = 0; i < UNIFORM_FLOATS; i++) {
          uniformOut[i] = f32[uBase + i] as number;
        }
      }

      if (written > 0) {
        const nFloats = written * FLOATS_PER_ITEM;
        const dstOff = totalWritten * FLOATS_PER_ITEM;
        for (let i = 0; i < nFloats; i++) {
          storageOut[dstOff + i] = f32[sBase + i] as number;
        }
        totalWritten += written;
      }
    }
  } catch {
    return null;
  }

  uniformOut[0] = totalWritten;
  return totalWritten;
}
