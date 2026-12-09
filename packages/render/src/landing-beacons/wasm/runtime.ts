// Lazy synchronous WebAssembly bridge and `atob`-free decoder for the landing-beacons
// slope, cylindrical culling, back-to-front sort, and uniform packing kernel
// (`beacons-kernel.wat`, #736).
//
// `beacons-kernel.wasm` is <= 4,096 B with zero external imports and a fixed 1-page
// (65,536 B) static memory arena (`0` `memory.grow`) so `new WebAssembly.Module(bytes)`
// compiles synchronously on main threads, Web Workers, and Node. Restricted runtimes or
// forced fallback tests degrade seamlessly to pure TypeScript.
import type { RingPos, RingSpec } from '@arcward/core';
import type {
  LandingBeaconPackScratch,
  LandingBeaconRenderInput,
  LandingBeaconState,
  PackedLandingBeaconsResult,
} from '../beacons.ts';
import { BEACONS_KERNEL_WASM_B64 } from './bytes.ts';

interface BeaconsKernelExports {
  readonly mem: WebAssembly.Memory;
  slopeDegFromSamples(
    sPos: number,
    sNeg: number,
    uPos: number,
    uNeg: number,
    stepM: number,
  ): number;
  filterBeaconChunk(
    inPtr: number,
    count: number,
    outCount: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    circM: number,
    radiusM: number,
    maxDistSq: number,
  ): number;
  sortAndPackBeacons(
    count: number,
    yaw: number,
    pitch: number,
    timeS: number,
    reducedMotion: number,
  ): void;
}

export interface BeaconsWasmRuntime {
  readonly exports: BeaconsKernelExports;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

const WASM_PAGE_BYTES = 65_536;
const ARENA_BYTES = 1056;
const ARENA_F64 = ARENA_BYTES >> 3; // 132
const INPUT_STRIDE_F64 = 7; // 56 bytes per beacon
const CHUNK_BEACONS = 512; // 512 * 56 = 28,672 B

const MAX_BEACONS = 16;
const HEADER_FLOATS = 16;
const FLOATS_PER_BEACON = 8;
const MAX_DISTANCE_M = 25_000;
const MAX_DIST_SQ = MAX_DISTANCE_M * MAX_DISTANCE_M;

// Pure-JS Base64 LUT (atob-free, safe across Web Workers, Node, and restricted runtimes).
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const cleanLen = b64.endsWith('==')
    ? b64.length - 2
    : b64.endsWith('=')
      ? b64.length - 1
      : b64.length;
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const c1 = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const has2 = i + 2 < cleanLen;
    const has3 = i + 3 < cleanLen;
    const c2 = has2 ? (B64_LUT[b64.charCodeAt(i + 2)] ?? 0) : 0;
    const c3 = has3 ? (B64_LUT[b64.charCodeAt(i + 3)] ?? 0) : 0;
    out[o++] = (c0 << 2) | (c1 >> 4);
    if (has2 && o < outLen) out[o++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (has3 && o < outLen) out[o++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

let cachedRuntime: BeaconsWasmRuntime | null | undefined;
let forceFallback = false;

/** Forces pure-TypeScript fallback (parity testing). */
export function setBeaconsWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / `Module`-throw tests). */
export function resetBeaconsWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Reports whether the synchronous WASM landing-beacons kernel compiled and initialized cleanly. */
export function isBeaconsWasmActive(): boolean {
  return getBeaconsWasmRuntime() !== null;
}

/** Returns the cached synchronous WASM runtime or `null` when unavailable/disabled. */
export function getBeaconsWasmRuntime(): BeaconsWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(BEACONS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as BeaconsKernelExports;
    if (!exports.mem || exports.mem.buffer.byteLength < WASM_PAGE_BYTES) {
      cachedRuntime = null;
      return null;
    }
    cachedRuntime = {
      exports,
      f32: new Float32Array(exports.mem.buffer),
      f64: new Float64Array(exports.mem.buffer),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function stateToCodeLocal(state: LandingBeaconState | undefined): number {
  if (state === 'steep') return 1;
  if (state === 'locked') return 2;
  return 0;
}

/** WASM `slopeDegFromSamples`; returns `null` when WASM is inactive. */
export function slopeDegFromSamplesWasm(
  sPos: number,
  sNeg: number,
  uPos: number,
  uNeg: number,
  stepM: number,
): number | null {
  const rt = getBeaconsWasmRuntime();
  if (!rt) return null;
  return rt.exports.slopeDegFromSamples(sPos, sNeg, uPos, uNeg, stepM);
}

interface PackParams {
  readonly circM: number;
  readonly radiusM: number;
  readonly camH: number;
  readonly camU: number;
}

function resolvePackParams(ring: Readonly<RingSpec>, camPos: Readonly<RingPos>): PackParams {
  return {
    circM:
      Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6,
    radiusM: Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5,
    camH: Number.isFinite(camPos.h) ? camPos.h : 0,
    camU: Number.isFinite(camPos.u) ? camPos.u : 0,
  };
}

function finishBeaconsPack(
  rt: BeaconsWasmRuntime,
  count: number,
  outUniforms: Float32Array,
  yaw: number,
  pitch: number,
  timeS: number,
  reducedMotion: boolean,
  outResult: PackedLandingBeaconsResult,
): PackedLandingBeaconsResult {
  if (count === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }
  rt.exports.sortAndPackBeacons(count, yaw, pitch, timeS, reducedMotion ? 1 : 0);
  const totalFloats = HEADER_FLOATS + count * FLOATS_PER_BEACON;
  outUniforms.set(rt.f32.subarray(0, totalFloats));
  outResult.instanceCount = count;
  return outResult;
}

/**
 * WASM-backed `packLandingBeaconsInto` over object inputs; returns `null` when WASM is inactive.
 * Preserves exact side-effects, back-to-front `f32` sort order, and zero-alloc hot paths.
 */
export function packLandingBeaconsWasm(
  outUniforms: Float32Array,
  scratch: LandingBeaconPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  yaw: number,
  pitch: number,
  timeS: number,
  reducedMotion: boolean,
  beacons: readonly LandingBeaconRenderInput[],
  outResult: PackedLandingBeaconsResult,
): PackedLandingBeaconsResult | null {
  const rt = getBeaconsWasmRuntime();
  if (!rt) return null;

  if (!outUniforms || !scratch || !ring || !camPos || !Array.isArray(beacons)) {
    outResult.instanceCount = 0;
    return outResult;
  }

  const params = resolvePackParams(ring, camPos);
  const f64 = rt.f64;
  let outCount = 0;

  for (let offset = 0; offset < beacons.length && outCount < MAX_BEACONS; offset += CHUNK_BEACONS) {
    const chunk = Math.min(CHUNK_BEACONS, beacons.length - offset);
    for (let i = 0; i < chunk; i++) {
      const b = beacons[offset + i];
      const dst = ARENA_F64 + i * INPUT_STRIDE_F64;
      if (!b?.pos) {
        f64[dst] = Number.NaN;
        continue;
      }
      f64[dst] = b.pos.ts0;
      f64[dst + 1] = b.pos.s;
      f64[dst + 2] = b.pos.u;
      f64[dst + 3] = b.pos.h;
      f64[dst + 4] = typeof b.radiusM === 'number' ? b.radiusM : Number.NaN;
      f64[dst + 5] = typeof b.slopeDeg === 'number' ? b.slopeDeg : Number.NaN;
      f64[dst + 6] = stateToCodeLocal(b.state);
    }
    outCount = rt.exports.filterBeaconChunk(
      ARENA_BYTES,
      chunk,
      outCount,
      camPos.ts0,
      camPos.s,
      params.camU,
      params.camH,
      params.circM,
      params.radiusM,
      MAX_DIST_SQ,
    );
  }

  return finishBeaconsPack(rt, outCount, outUniforms, yaw, pitch, timeS, reducedMotion, outResult);
}

/**
 * Direct flat typed-array WASM packer (`flatBeacons`: `beaconCount * 7` f64 stride matching
 * `filterBeaconChunk`). Streams chunks directly via `Float64Array.set` with zero per-item JS loops.
 */
export function packLandingBeaconsFlatWasm(
  outUniforms: Float32Array,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  yaw: number,
  pitch: number,
  timeS: number,
  reducedMotion: boolean,
  flatBeacons: Float64Array,
  beaconCount: number,
  outResult: PackedLandingBeaconsResult,
): PackedLandingBeaconsResult | null {
  const rt = getBeaconsWasmRuntime();
  if (!rt) return null;

  if (
    !outUniforms ||
    !ring ||
    !camPos ||
    beaconCount <= 0 ||
    flatBeacons.length < beaconCount * INPUT_STRIDE_F64
  ) {
    outResult.instanceCount = 0;
    return outResult;
  }

  const params = resolvePackParams(ring, camPos);
  let outCount = 0;

  for (let offset = 0; offset < beaconCount && outCount < MAX_BEACONS; offset += CHUNK_BEACONS) {
    const chunk = Math.min(CHUNK_BEACONS, beaconCount - offset);
    const start = offset * INPUT_STRIDE_F64;
    rt.f64.set(flatBeacons.subarray(start, start + chunk * INPUT_STRIDE_F64), ARENA_F64);
    outCount = rt.exports.filterBeaconChunk(
      ARENA_BYTES,
      chunk,
      outCount,
      camPos.ts0,
      camPos.s,
      params.camU,
      params.camH,
      params.circM,
      params.radiusM,
      MAX_DIST_SQ,
    );
  }

  return finishBeaconsPack(rt, outCount, outUniforms, yaw, pitch, timeS, reducedMotion, outResult);
}
