// Lazy synchronous WebAssembly runtime for scalar @arcward/worldgen terrain base-height
// queries (issue #1628; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// `scalar-kernel.wasm` is strictly <= 4,096 bytes so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node without async public APIs.
// Environments that disallow dynamic Wasm compilation (such as Cloudflare Workers) fall
// back transparently to `evalBaseHeightNormalisedTs` in `layers.ts`.
import { dcos, dsin } from '@arcward/detmath';
import { type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { SCALAR_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeWasmBase64,
  hashSeed32,
  LOCAL_OCTAVE_NORM,
  MAX_PROVINCE_STYLES,
  populateInterleavedGradTables,
  validateAndWriteRingTables,
} from './shared.ts';

const MAX_COORD_S = 1e14;
const MAX_COORD_U = 1e9;
/** Max points processed per synchronous WASM batch invocation (fits within 1 bounded 64 KiB page). */
export const SCALAR_BATCH_CHUNK_SIZE = 1024;

interface ScalarKernelExports {
  mem: WebAssembly.Memory;
  resetCache(): void;
  evalBaseHeight(ts0: number, s: number, u: number, octaveEnd: number): number;
  evalBaseHeightBatch(count: number, octaveEnd: number): void;
}

interface ScalarKernelRuntime {
  readonly exports: ScalarKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly params: Float64Array;
  readonly iparams: Int32Array;
  readonly batchTs0: Float64Array;
  readonly batchS: Float64Array;
  readonly batchU: Float64Array;
  readonly batchOut: Float64Array;
  lastCtxRef: WeakRef<RingContext> | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: ScalarKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

const idleController = createWasmIdleController(() => {
  runtime = null;
});

/** Drops the live terrain scalar kernel WASM instance and its linear memory while keeping the compiled module. */
export function disposeTerrainScalarWasmInstance(): void {
  idleController.dispose();
}

/** Test helper returning true when the terrain scalar kernel WASM instance is currently live. */
export function hasTerrainScalarWasmInstanceForTests(): boolean {
  return runtime !== null;
}

/** Returns the raw compiled `scalar-kernel.wasm` bytes (<= 4,096 bytes). */
export function getTerrainScalarWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeWasmBase64(SCALAR_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getTerrainScalarWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getTerrainScalarWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/**
 * Installs a pre-compiled scalar terrain kernel module (e.g. transferred across workers via
 * `postMessage`) if not yet compiled in this realm.
 */
export function seedTerrainScalarWasmModule(mod: WebAssembly.Module): void {
  if (
    cachedModule === null &&
    typeof WebAssembly === 'object' &&
    typeof WebAssembly.Module === 'function' &&
    mod instanceof WebAssembly.Module
  ) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

/** Test-only toggle simulating runtimes without dynamic WASM compilation (e.g. Cloudflare Workers). */
export function setForceTerrainScalarTsFallback(force: boolean): void {
  forceTsFallback = force;
}

function getRuntime(): ScalarKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) {
    idleController.touch();
    return runtime;
  }
  const mod = getTerrainScalarWasmModule();
  if (mod === null) return null;
  try {
    // Prime @arcward/detmath trig live bindings before instantiating so `env.dsin` and
    // `env.dcos` bind directly to raw WebAssembly exports (zero JS trampoline).
    dsin(0);
    dcos(0);
    const instance = new WebAssembly.Instance(mod, { env: { dsin, dcos } });
    const exports = instance.exports as unknown as ScalarKernelExports;
    const { buffer } = exports.mem;

    // Populate interleaved GXY[256] once, matching packages/noise/src/lattice.ts bit-for-bit.
    populateInterleavedGradTables(new Float64Array(buffer, 0, 512));

    runtime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      params: new Float64Array(buffer, 6784, 9),
      iparams: new Int32Array(buffer, 6912, 3),
      batchTs0: new Float64Array(buffer, 10240, SCALAR_BATCH_CHUNK_SIZE),
      batchS: new Float64Array(buffer, 18432, SCALAR_BATCH_CHUNK_SIZE),
      batchU: new Float64Array(buffer, 26624, SCALAR_BATCH_CHUNK_SIZE),
      batchOut: new Float64Array(buffer, 34816, SCALAR_BATCH_CHUNK_SIZE),
      lastCtxRef: null,
    };
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT scalar terrain kernel is active in this runtime. */
export function isTerrainScalarWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function ensureRingTables(rt: ScalarKernelRuntime, ctx: RingContext): boolean {
  if (rt.lastCtxRef?.deref() === ctx) return true;
  rt.lastCtxRef = null;
  const styleCount = validateAndWriteRingTables(
    ctx,
    rt.octH0Builder,
    rt.octH0Fbm,
    rt.octH0Ridged,
    rt.provCdf,
    rt.styleAmp,
    rt.styleRidge,
    rt.styleTerrace,
  );
  if (styleCount === 0) return false;

  rt.params[0] = ctx.builderPeriodS;
  rt.params[1] = ctx.builderSkew;
  rt.params[2] = ctx.builderBandPhase;
  rt.params[3] = ctx.builderBandAmp;
  rt.params[4] = ctx.builderSeaOffset;
  rt.params[5] = ctx.invTilesAround0;
  rt.params[6] = ctx.invHalfWidthM;
  rt.params[7] = ctx.localPeriodS;
  rt.params[8] = LOCAL_OCTAVE_NORM;

  rt.iparams[0] = ctx.provincePeriodS | 0;
  rt.iparams[1] = hashSeed32(ctx.provinceSeed | 0);
  rt.iparams[2] = styleCount | 0;

  rt.exports.resetCache();
  rt.lastCtxRef = new WeakRef(ctx);
  return true;
}

/**
 * Evaluates uncarved ground base height at normalised `(ts0, s, u, octaveEnd)` via synchronous
 * WebAssembly, matching `evalBaseHeightNormalisedTs` bit-for-bit (0-ULP). Returns `null` when
 * WASM is disabled or inputs fall outside i32 lattice range so callers fall back to TS cleanly.
 */
export function evalBaseHeightScalarWasm(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
): number | null {
  if (
    forceTsFallback ||
    (octaveEnd | 0) !== octaveEnd ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !(Math.abs(ts0) < MAX_COORD_S && Math.abs(s) < MAX_COORD_S && Math.abs(u) < MAX_COORD_U)
  ) {
    return null;
  }
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return null;
  try {
    return rt.exports.evalBaseHeight(ts0, s, u, octaveEnd);
  } catch {
    rt.lastCtxRef = null;
    return null;
  }
}

/**
 * Evaluates `count` normalised `(ts0, s, u)` terrain base heights at `octaveEnd` in chunks of
 * up to 1,024 points per synchronous WASM call, writing results into `out[0..count-1]`.
 * Returns `false` when WASM is unavailable, ring tables are invalid, or any coordinate is
 * non-finite / outside i32 lattice bounds so callers fall back cleanly to TS.
 */
export function evalBaseHeightBatchWasm(
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  count: number,
  octaveEnd: number,
  out: Float64Array | number[],
): boolean {
  if (
    forceTsFallback ||
    wasmUnavailable ||
    (octaveEnd | 0) !== octaveEnd ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    (count | 0) !== count ||
    count < 0 ||
    count > ts0s.length ||
    count > ss.length ||
    count > us.length ||
    (out instanceof Float64Array && out.length < count)
  ) {
    return false;
  }
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return false;
  if (count === 0) return true;
  const { batchTs0, batchS, batchU, batchOut, exports } = rt;
  const outTyped = out instanceof Float64Array;
  try {
    for (let base = 0; base < count; ) {
      const chunkLen = Math.min(SCALAR_BATCH_CHUNK_SIZE, count - base);
      for (let j = 0; j < chunkLen; j++) {
        const idx = base + j;
        const t = ts0s[idx] as number;
        const s = ss[idx] as number;
        const u = us[idx] as number;
        if (
          !(Math.abs(t) < MAX_COORD_S && Math.abs(s) < MAX_COORD_S && Math.abs(u) < MAX_COORD_U)
        ) {
          return false;
        }
        batchTs0[j] = t;
        batchS[j] = s;
        batchU[j] = u;
      }
      exports.evalBaseHeightBatch(chunkLen, octaveEnd);
      if (outTyped) {
        out.set(batchOut.subarray(0, chunkLen), base);
      } else {
        for (let j = 0; j < chunkLen; j++) {
          out[base + j] = batchOut[j] as number;
        }
      }
      base += chunkLen;
    }
    return true;
  } catch {
    rt.lastCtxRef = null;
    return false;
  }
}
