// Lazy synchronous WebAssembly runtime for @arcward/worldgen outer-hull underside surface
// evaluation (Design 60, issue #5291).
//
// `hull-kernel.wasm` is strictly <= 4,096 bytes with zero external imports so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node. Environments that disallow dynamic Wasm compilation (e.g. Cloudflare Workers)
// fall back transparently to the pure-TypeScript path (`hullSurfaceIntoTs`) in `surface.ts`.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { optionBCaveWindowPairCount } from '../../caves/profiles.ts';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { heightAt } from '../../terrain/layers.ts';
import { evalHatchSuperCell } from '../hatches.ts';
import {
  HULL_FEATURE_KINDS,
  HULL_MATERIALS,
  type HullContext,
  type HullSurfaceSample,
} from '../types.ts';
import { HULL_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_SPILL_CACHE = 4_096;
const SPILL_CACHE_BASE = 512;
const SPILL_CACHE_SLOTS = 64;
const SPILL_CACHE_STRIDE = 24;
const MAX_SPILL_RETRIES = 4;

// Base64 decoding without `atob` or `Buffer` (safe across Node, browsers, workers, and workerd).
const B64_LUT = new Uint8Array(128).fill(255);
const B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < B64_ALPHA.length; i++) {
  B64_LUT[B64_ALPHA.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? 255;
    if (val === 255) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[p++] = (acc >>> bits) & 0xff;
    }
  }
  return out;
}

interface HullKernelExports {
  mem: WebAssembly.Memory;
  eval(nTs0: number, nS: number, sNorm: number, safeU: number, detail: number): number;
}

interface HullKernelRuntime {
  readonly exports: HullKernelExports;
  readonly f64: Float64Array;
  readonly i32: Int32Array;
  lastCtxRef: WeakRef<RingContext> | null;
  lastHx: number;
  lastHu: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: HullKernelRuntime | null = null;
let wasmUnavailable = false;
let usedSinceIdleTick = false;
const idleController = createWasmIdleController(() => {
  if (usedSinceIdleTick) {
    usedSinceIdleTick = false;
    idleController.touch();
    return;
  }
  runtime = null;
});

/** Releases the hull WASM instance while keeping the compiled Module cached. */
export function disposeHullWasmInstance(): void {
  usedSinceIdleTick = false;
  idleController.dispose();
}

/** Returns the raw compiled `hull-kernel.wasm` bytes (<= 4,096 bytes). */
export function getHullKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(HULL_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getHullKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getHullKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled hull kernel module transferred across workers. */
export function seedHullKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

function getRuntime(): HullKernelRuntime | null {
  if (runtime !== null) {
    usedSinceIdleTick = true;
    return runtime;
  }
  if (wasmUnavailable) return null;
  const mod = getHullKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod, {});
    const exports = instance.exports as unknown as HullKernelExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      f64: new Float64Array(buffer),
      i32: new Int32Array(buffer),
      lastCtxRef: null,
      lastHx: Number.NaN,
      lastHu: Number.NaN,
    };
    usedSinceIdleTick = false;
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT hull kernel is available in this runtime. */
export function isHullWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function syncContext(rt: HullKernelRuntime, ctx: RingContext, hctx: HullContext): void {
  if (rt.lastCtxRef?.deref() === ctx) return;
  const { f64, i32 } = rt;
  f64[0] = ctx.tilesAround0;
  f64[1] = ctx.invTilesAround0;
  f64[2] = ctx.spec.circumferenceM;
  f64[3] = ctx.halfWidthM;
  f64[4] = hctx.datumM;
  f64[5] = hctx.primaryRibPeriodS;
  f64[6] = hctx.secondaryRibPeriodS;
  f64[7] = hctx.platePeriodS;
  f64[8] = hctx.patchPeriodS;
  f64[9] = hctx.scarPeriodS;
  f64[10] = hctx.radiatorPeriodS;
  f64[11] = hctx.spillPeriodS;
  i32[32] = optionBCaveWindowPairCount(ctx.spec);
  i32[33] = hctx.plateSeed | 0;
  i32[34] = hctx.patchSeed | 0;
  i32[35] = hctx.scarSeed | 0;
  i32[36] = hctx.radiatorSeed | 0;
  i32[37] = hctx.spillSeed | 0;
  i32[38] = 0;

  // Clear 64-entry direct-mapped spill-pipe sea cache.
  for (let i = 0; i < SPILL_CACHE_SLOTS; i++) {
    i32[(SPILL_CACHE_BASE + i * SPILL_CACHE_STRIDE + 16) >> 2] = 0;
  }
  rt.lastCtxRef = new WeakRef(ctx);
  rt.lastHx = Number.NaN;
  rt.lastHu = Number.NaN;
}

function resolveSpillCacheMiss(rt: HullKernelRuntime, ctx: RingContext, hctx: HullContext): void {
  const { f64, i32 } = rt;
  const wCx = f64[48] ?? 0;
  const cu = f64[49] ?? 0;
  const ts0 = f64[50] ?? 0;
  const s = f64[51] ?? 0;
  const centerU = f64[52] ?? 0;

  const key = `${wCx},${cu}`;
  let underSea = hctx.spillSeaCache.get(key);
  if (underSea === undefined) {
    const surfH = heightAt(ctx, ts0, s, centerU);
    underSea = Number.isFinite(surfH) && surfH < ctx.waterLevelM - 2;
    if (hctx.spillSeaCache.size >= MAX_SPILL_CACHE) {
      hctx.spillSeaCache.clear();
    }
    hctx.spillSeaCache.set(key, underSea);
  }

  const idx = (Math.imul(wCx | 0, 31) ^ (cu | 0)) & 63;
  const ptr = SPILL_CACHE_BASE + idx * SPILL_CACHE_STRIDE;
  f64[ptr >> 3] = wCx;
  f64[(ptr + 8) >> 3] = cu;
  i32[(ptr + 16) >> 2] = underSea ? 2 : 1;
}

/**
 * Evaluates a normalized hull surface query (center + `+stepS` + `+stepU` finite-difference normal
 * + optional hatch collar overlay) via the synchronous WAT kernel into `out`.
 *
 * Returns `true` when handled by WASM, or `false` when WASM is unavailable or when a fine-detail
 * finite-difference probe crosses a hatch super-cell boundary (caller falls back to pure TS).
 */
export function evalHullSurfaceWasmInto(
  ctx: RingContext,
  hctx: HullContext,
  nTs0: number,
  nS: number,
  sNorm: number,
  safeU: number,
  detail: 0 | 1 | 2,
  out: HullSurfaceSample,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;

  syncContext(rt, ctx, hctx);
  const { f64, i32, exports } = rt;

  if (detail >= 2) {
    const absS = nTs0 * TILE_BASE_M + nS;
    const cellSM = hctx.hatchCellSM;
    const cellUM = hctx.hatchCellUM;
    const hx = Math.floor(absS / cellSM);
    const hu = Math.floor(safeU / cellUM);

    // Ensure all 3 finite-difference probes (stepM = 0.5 m) stay inside the same hatch super-cell
    // and do not wrap across s = 0 into super-cell 0.
    const nextAbsS = absS + 0.5;
    if (nextAbsS >= (hx + 1) * cellSM || nextAbsS >= ctx.spec.circumferenceM) {
      return false;
    }
    const uProbe = safeU + 0.5 <= ctx.halfWidthM ? safeU + 0.5 : safeU - 0.5;
    if (Math.floor(uProbe / cellUM) !== hu) {
      return false;
    }

    if (hx !== rt.lastHx || hu !== rt.lastHu) {
      if (hx < 0 || hx >= hctx.hatchPeriodS) {
        i32[38] = 0;
      } else {
        const hatch = evalHatchSuperCell(ctx, hctx, hx, hu);
        if (hatch === null) {
          i32[38] = 0;
        } else {
          i32[38] = 1;
          f64[12] = floorMod((hatch.pos.ts0 + hatch.pos.s / TILE_BASE_M) * ctx.invTilesAround0, 1);
          f64[13] = hatch.pos.u;
        }
      }
      rt.lastHx = hx;
      rt.lastHu = hu;
    }
  }

  let status = exports.eval(nTs0, nS, sNorm, safeU, detail);
  let retries = 0;
  while (status === 1) {
    if (++retries > MAX_SPILL_RETRIES) return false;
    resolveSpillCacheMiss(rt, ctx, hctx);
    status = exports.eval(nTs0, nS, sNorm, safeU, detail);
  }
  if (status !== 0) return false;

  const matId = i32[80] ?? 0;
  const featId = i32[81] ?? -1;
  out.datumM = hctx.datumM;
  out.reliefM = f64[32] ?? 0;
  out.heightM = f64[33] ?? hctx.datumM;
  out.normalS = f64[34] ?? 0;
  out.normalU = f64[35] ?? 0;
  out.normalH = f64[36] ?? -1;
  out.material = HULL_MATERIALS[matId] ?? 'plate';
  out.materialId = matId;
  out.roughness = f64[37] ?? 0.62;
  out.grip = f64[38] ?? 1;
  out.emissive = f64[39] ?? 0;
  out.featureKind = featId < 0 ? null : (HULL_FEATURE_KINDS[featId] ?? null);
  return true;
}
