// Lazy synchronous WebAssembly bridge and `atob`-free decoder for the rim-aurora
// cylindrical culling & GPU packing kernel (`aurora-kernel.wat`, #736).
//
// `aurora-kernel.wasm` is <= 4,096 B with zero external imports and a fixed 1-page
// (65,536 B) static memory arena (`0` `memory.grow`) so `new WebAssembly.Module(bytes)`
// compiles synchronously on main threads, Web Workers, and Node. Restricted runtimes or
// forced fallback tests degrade seamlessly to pure TypeScript.
import type { RingPos, RingSpec } from '@arcward/core';
import type { AuroraActivityInput, AuroraCurtainRenderInput, AuroraPackResult } from '../aurora.ts';
import { AURORA_KERNEL_WASM_B64 } from './bytes.ts';

interface AuroraKernelExports {
  readonly mem: WebAssembly.Memory;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, circM: number): number;
  cylinderCamRelPos(ds: number, du: number, h: number, camH: number, radiusM: number): void;
  packAuroraChunk(
    inPtr: number,
    count: number,
    baseItemIdx: number,
    outCount: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    camH: number,
    circM: number,
    radiusM: number,
    maxViewDistM: number,
  ): number;
  packAuroraUniforms(
    count: number,
    timeS: number,
    reducedMotion: number,
    activityLevel: number,
    eclipseBoost: number,
    airDensity: number,
    skyLight: number,
    starR: number,
    starG: number,
    starB: number,
  ): void;
}

export interface AuroraWasmRuntime {
  readonly exports: AuroraKernelExports;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

const WASM_PAGE_BYTES = 65_536;
const UNIFORM_OUT_F32 = 0; // byte 0..47 (12 f32)
const STORAGE_OUT_F32 = 16; // byte 64..575 (128 f32)
const SCALAR_OUT_F64 = 72; // byte 576..599 (3 f64)
const ARENA_BYTES = 1024;
const ARENA_F64 = ARENA_BYTES >> 3; // 128
const INPUT_STRIDE_F64 = 10; // 80 bytes per curtain
const CHUNK_CURTAINS = 512; // 512 * 80 = 40,960 B <= 64,512 B

const MAX_CURTAINS = 16;
const SEGMENTS_PER_CURTAIN = 12;
const FLOATS_PER_CURTAIN = 8;
const UNIFORM_FLOATS = 12;
const STORAGE_FLOATS = MAX_CURTAINS * FLOATS_PER_CURTAIN;
const BRIGHT_NOON_CUTOFF = 0.94;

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

let cachedRuntime: AuroraWasmRuntime | null | undefined;
let forceFallback = false;

/** Forces pure-TypeScript fallback (parity testing). */
export function setAuroraWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / `Module`-throw tests). */
export function resetAuroraWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Reports whether the synchronous WASM rim-aurora kernel compiled and initialized cleanly. */
export function isAuroraWasmActive(): boolean {
  return getAuroraWasmRuntime() !== null;
}

/** Returns the cached synchronous WASM runtime or `null` when unavailable/disabled. */
export function getAuroraWasmRuntime(): AuroraWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(AURORA_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as AuroraKernelExports;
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

function clampLocal(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

/** Scalar WASM `deltaPosS`; returns `null` if WASM is inactive. */
export function deltaPosSWasm(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  circM: number,
): number | null {
  const rt = getAuroraWasmRuntime();
  if (!rt) return null;
  return rt.exports.deltaPosS(aTs0, aS, bTs0, bS, circM);
}

/** Scalar WASM `cylinderCamRelPos`; returns `null` if WASM is inactive. */
export function cylinderCamRelPosWasm(
  ds: number,
  du: number,
  h: number,
  camH: number,
  radiusM: number,
  out: [number, number, number],
): [number, number, number] | null {
  const rt = getAuroraWasmRuntime();
  if (!rt) return null;
  rt.exports.cylinderCamRelPos(ds, du, h, camH, radiusM);
  out[0] = rt.f64[SCALAR_OUT_F64] as number;
  out[1] = rt.f64[SCALAR_OUT_F64 + 1] as number;
  out[2] = rt.f64[SCALAR_OUT_F64 + 2] as number;
  return out;
}

interface ValidatedPackCtx {
  readonly airDensity: number;
  readonly skyLight: number;
  readonly eclipseBoost: number;
  readonly activityLevel: number;
  readonly circM: number;
  readonly radiusM: number;
  readonly camH: number;
  readonly maxViewDistM: number;
}

function validatePackContext(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  hasCurtains: boolean,
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  activity: Readonly<AuroraActivityInput>,
): { ok: true; ctx: ValidatedPackCtx } | { ok: false; result: AuroraPackResult } {
  if (
    !uniformOut ||
    uniformOut.length < UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < STORAGE_FLOATS
  ) {
    return { ok: false, result: { instances: 0, reason: 'invalid' } };
  }
  const airDensity = Number.isFinite(ring?.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= 0.005) {
    return { ok: false, result: { instances: 0, reason: 'vacuum' } };
  }
  const skyLight = clampLocal(activity?.skyLight ?? 0.35, 0, 1);
  const eclipseBoost = clampLocal(activity?.eclipseBoost ?? 0, 0, 1);
  const activityLevel = clampLocal(activity?.activityLevel ?? 0.5, 0, 1.5);
  if (skyLight > BRIGHT_NOON_CUTOFF && eclipseBoost <= 0.15) {
    return { ok: false, result: { instances: 0, reason: 'bright-noon' } };
  }
  if (!hasCurtains) {
    return { ok: false, result: { instances: 0, reason: 'empty' } };
  }
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 0;
  if (
    circM <= 0 ||
    radiusM <= 0 ||
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return { ok: false, result: { instances: 0, reason: 'invalid' } };
  }
  return {
    ok: true,
    ctx: {
      airDensity,
      skyLight,
      eclipseBoost,
      activityLevel,
      circM,
      radiusM,
      camH: viewPos.h === 0 ? 0 : viewPos.h,
      maxViewDistM: Math.min(radiusM * 0.45, 220_000),
    },
  };
}

function finalizePackOutputs(
  rt: AuroraWasmRuntime,
  outCount: number,
  uniformOut: Float32Array,
  storageOut: Float32Array,
  ring: Readonly<RingSpec>,
  ctx: ValidatedPackCtx,
  timeS: number,
  reducedMotion: boolean,
): AuroraPackResult {
  if (outCount === 0) return { instances: 0, reason: 'empty' };
  const starRgb = ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] as number) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] as number) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] as number) : 1;

  rt.exports.packAuroraUniforms(
    outCount,
    timeS,
    reducedMotion ? 1 : 0,
    ctx.activityLevel,
    ctx.eclipseBoost,
    ctx.airDensity,
    ctx.skyLight,
    starR,
    starG,
    starB,
  );
  uniformOut.set(rt.f32.subarray(UNIFORM_OUT_F32, UNIFORM_OUT_F32 + UNIFORM_FLOATS));
  storageOut.set(rt.f32.subarray(STORAGE_OUT_F32, STORAGE_OUT_F32 + outCount * FLOATS_PER_CURTAIN));
  return { instances: outCount * SEGMENTS_PER_CURTAIN, reason: 'ok' };
}

/**
 * WASM-backed `packAuroraCurtainsInto` over object inputs; returns `null` if WASM is inactive.
 * Preserves exact side-effects and zero-alloc hot paths.
 */
export function packAuroraCurtainsWasm(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  curtains: readonly AuroraCurtainRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  activity: Readonly<AuroraActivityInput>,
  timeS: number,
  reducedMotion: boolean,
  paletteToId: (palette: unknown) => number,
): AuroraPackResult | null {
  const rt = getAuroraWasmRuntime();
  if (!rt) return null;

  const validated = validatePackContext(
    uniformOut,
    storageOut,
    Array.isArray(curtains) && curtains.length > 0,
    ring,
    viewPos,
    activity,
  );
  if (!validated.ok) return validated.result;
  const { ctx } = validated;
  const f64 = rt.f64;

  let outCount = 0;
  for (
    let offset = 0;
    offset < curtains.length && outCount < MAX_CURTAINS;
    offset += CHUNK_CURTAINS
  ) {
    const chunk = Math.min(CHUNK_CURTAINS, curtains.length - offset);
    for (let i = 0; i < chunk; i++) {
      const item = curtains[offset + i];
      const dst = ARENA_F64 + i * INPUT_STRIDE_F64;
      if (!item?.pos) {
        f64[dst] = Number.NaN;
        continue;
      }
      const p = item.pos;
      f64[dst] = p.ts0;
      f64[dst + 1] = p.s;
      f64[dst + 2] = p.u;
      f64[dst + 3] = p.h;
      f64[dst + 4] = item.spanS;
      f64[dst + 5] = item.ribbonHeightM;
      f64[dst + 6] = item.baseAltitudeM;
      f64[dst + 7] = item.intensity;
      const hasPhase = item.phaseOffset !== undefined && item.phaseOffset !== null;
      f64[dst + 8] = paletteToId(item.palette) | (hasPhase ? 0 : 4);
      f64[dst + 9] = hasPhase ? (item.phaseOffset as number) : 0;
    }
    outCount = rt.exports.packAuroraChunk(
      ARENA_BYTES,
      chunk,
      offset,
      outCount,
      viewPos.ts0,
      viewPos.s,
      viewPos.u,
      ctx.camH,
      ctx.circM,
      ctx.radiusM,
      ctx.maxViewDistM,
    );
  }

  return finalizePackOutputs(rt, outCount, uniformOut, storageOut, ring, ctx, timeS, reducedMotion);
}

/**
 * Direct flat typed-array WASM packer (`flatCurtains`: `count * 10` f64 stride matching
 * `packAuroraChunk`); streams chunks directly via `Float64Array.set` with zero per-item JS loops.
 * Returns `null` when WASM is inactive.
 */
export function packAuroraFlatWasm(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  flatCurtains: Float64Array,
  curtainCount: number,
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  activity: Readonly<AuroraActivityInput>,
  timeS: number,
  reducedMotion: boolean,
): AuroraPackResult | null {
  const rt = getAuroraWasmRuntime();
  if (!rt) return null;

  const validated = validatePackContext(
    uniformOut,
    storageOut,
    curtainCount > 0 && flatCurtains.length >= curtainCount * INPUT_STRIDE_F64,
    ring,
    viewPos,
    activity,
  );
  if (!validated.ok) return validated.result;
  const { ctx } = validated;

  let outCount = 0;
  for (let offset = 0; offset < curtainCount && outCount < MAX_CURTAINS; offset += CHUNK_CURTAINS) {
    const chunk = Math.min(CHUNK_CURTAINS, curtainCount - offset);
    const start = offset * INPUT_STRIDE_F64;
    rt.f64.set(flatCurtains.subarray(start, start + chunk * INPUT_STRIDE_F64), ARENA_F64);
    outCount = rt.exports.packAuroraChunk(
      ARENA_BYTES,
      chunk,
      offset,
      outCount,
      viewPos.ts0,
      viewPos.s,
      viewPos.u,
      ctx.camH,
      ctx.circM,
      ctx.radiusM,
      ctx.maxViewDistM,
    );
  }

  return finalizePackOutputs(rt, outCount, uniformOut, storageOut, ring, ctx, timeS, reducedMotion);
}
