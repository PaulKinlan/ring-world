// Synchronous zero-import WAT/WASM accelerator for `?flags=water` (`packWaterTileData` &
// `createWaterRippleTexture`), backed by `tiles-kernel.wasm` (<= 4,096 B, 0 imports).
// Falls back cleanly to scalar TS in `workerd` or runtimes disallowing synchronous WASM.

import {
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  tileEdgeM,
  tileKeyString,
} from '@arcward/core';
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../wasm-idle.ts';
import type { PackedWaterTile, PackWaterTileOptions } from './tiles.ts';
import { WATER_TILES_KERNEL_WASM_B64 } from './wasm/bytes.ts';

export const WATER_RIPPLE_TEX_SIZE = 256;
export const WATER_RIPPLE_TEX_MIPS = 9;

const SAMPLE_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225
const HEIGHT_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
const FLOW_LEN = SAMPLE_COUNT * 2; // 8450
const OUT_BUF_FLOATS = SAMPLE_COUNT * 4; // 16900

const STATS_I32 = 128 >> 2;
const STATS_F32 = 128 >> 2;
const IN_SURF_F32 = 1024 >> 2;
const IN_HEIGHTS_F32 = 18432 >> 2;
const IN_FLOW_I8 = 36864;
const IN_KIND_U8 = 46080;
const OUT_SURFACE_BED_F32 = 56320 >> 2;
const OUT_META_U8 = 124928;
const OUT_RIPPLES_U8 = 147456;

interface WaterTilesKernelExports {
  readonly mem: WebAssembly.Memory;
  pack_water_tile(stepM: number, hasFlow: number): number;
  bake_water_ripples(): void;
}

interface WaterTilesWasmRuntime {
  readonly exports: WaterTilesKernelExports;
  readonly i32: Int32Array;
  readonly i8: Int8Array;
  readonly u8: Uint8Array;
  readonly f32: Float32Array;
}

let wasmDisabledForTesting = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: WaterTilesWasmRuntime | null | undefined;
let cachedBytes: Uint8Array | null = null;

const idleCtrl = createWasmIdleController(() => {
  cachedRuntime = undefined;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 8-page water-tiles WASM instance while keeping the compiled Module cached. */
export function disposeWaterTilesWasmInstance(): void {
  idleCtrl.dispose();
}

function decodeBase64(b64: string): Uint8Array {
  const globalBuf = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } })
    .Buffer;
  if (globalBuf) {
    return new Uint8Array(globalBuf.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Returns the raw compiled `tiles-kernel.wasm` binary (<= 4,096 bytes).
 */
export function getWaterTilesWasmBytes(): Uint8Array {
  if (!cachedBytes) {
    cachedBytes = decodeBase64(WATER_TILES_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

function getRuntime(): WaterTilesWasmRuntime | null {
  if (wasmDisabledForTesting) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) idleCtrl.touch();
    return cachedRuntime;
  }
  if (typeof WebAssembly === 'undefined') {
    cachedRuntime = null;
    return null;
  }
  try {
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(getWaterTilesWasmBytes() as BufferSource);
    }
    const inst = new WebAssembly.Instance(cachedModule, {});
    const exports = inst.exports as unknown as WaterTilesKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      i32: new Int32Array(buf),
      i8: new Int8Array(buf),
      u8: new Uint8Array(buf),
      f32: new Float32Array(buf),
    };
    idleCtrl.touch();
  } catch {
    cachedRuntime = null;
  }
  return cachedRuntime;
}

/**
 * Test-only toggle allowing side-by-side comparison against the scalar TS fallback.
 */
export function setWaterTilesWasmDisabled(disabled: boolean): void {
  wasmDisabledForTesting = disabled;
}

/**
 * Returns true when the synchronous water tiles WASM kernel is compiled and active.
 */
export function isWaterTilesWasmActive(): boolean {
  return getRuntime() !== null;
}

/**
 * Attempts to pack a wet tile via the synchronous WASM kernel. Returns `undefined` when WASM is
 * disabled/unavailable or when input buffer shapes fall outside the static linear memory kernel.
 */
export function packWaterTileDataWithWasm(
  tile: TileData,
  opts?: PackWaterTileOptions,
): PackedWaterTile | null | undefined {
  const rt = getRuntime();
  if (!rt) return undefined;

  const wSurf = tile.waterSurface;
  const wKind = tile.waterKind;
  if (!wSurf || !wKind || wSurf.length < SAMPLE_COUNT || wKind.length < SAMPLE_COUNT) {
    return null;
  }
  const heights = tile.heights;
  if (!heights || heights.length < HEIGHT_COUNT) {
    return undefined;
  }
  const wFlow = tile.waterFlow;
  if (wFlow && wFlow.length < FLOW_LEN) {
    return undefined;
  }

  rt.f32.set(wSurf.subarray(0, SAMPLE_COUNT), IN_SURF_F32);
  rt.u8.set(wKind.subarray(0, SAMPLE_COUNT), IN_KIND_U8);
  rt.f32.set(heights.subarray(0, HEIGHT_COUNT), IN_HEIGHTS_F32);
  let hasFlow = 0;
  if (wFlow) {
    rt.i8.set(wFlow.subarray(0, FLOW_LEN), IN_FLOW_I8);
    hasFlow = 1;
  }

  const n = TILE_MATERIAL_SAMPLES;
  const edgeM = tileEdgeM(tile.key.level);
  const stepM = edgeM / (n - 1);
  const wetCount = rt.exports.pack_water_tile(stepM, hasFlow);
  if (wetCount <= 0) {
    return null;
  }

  const minWetX = rt.i32[STATS_I32 + 1] ?? 0;
  const maxWetX = rt.i32[STATS_I32 + 2] ?? 0;
  const minWetY = rt.i32[STATS_I32 + 3] ?? 0;
  const maxWetY = rt.i32[STATS_I32 + 4] ?? 0;
  const dominantKind = rt.i32[STATS_I32 + 5] ?? 1;
  const minSurfaceM = rt.f32[STATS_F32 + 6] ?? 0;
  const maxSurfaceM = rt.f32[STATS_F32 + 7] ?? 0;

  const wetS0Frac = Math.max(0, minWetX - 1) / (n - 1);
  const wetS1Frac = Math.min(n - 1, maxWetX + 1) / (n - 1);
  const wetU0Frac = Math.max(0, minWetY - 1) / (n - 1);
  const wetU1Frac = Math.min(n - 1, maxWetY + 1) / (n - 1);
  const flatSurface = maxSurfaceM - minSurfaceM <= 0.05;

  const surfaceBed = new Float32Array(OUT_BUF_FLOATS);
  surfaceBed.set(rt.f32.subarray(OUT_SURFACE_BED_F32, OUT_SURFACE_BED_F32 + OUT_BUF_FLOATS));

  const meta = new Uint8Array(OUT_BUF_FLOATS);
  meta.set(rt.u8.subarray(OUT_META_U8, OUT_META_U8 + OUT_BUF_FLOATS));

  const rapidsAt = opts?.rapidsBoostAt;
  if (rapidsAt) {
    const baseS = tile.key.ts * edgeM;
    const baseU = tile.key.tu * edgeM;
    for (let y = minWetY; y <= maxWetY; y++) {
      const row = y * n;
      const u = baseU + y * stepM;
      for (let x = minWetX; x <= maxWetX; x++) {
        const metaOff = (row + x) * 4;
        if (meta[metaOff] !== 255) continue;
        const raw = rapidsAt(baseS + x * stepM, u);
        if (Number.isFinite(raw) && raw > 0) {
          meta[metaOff + 3] = Math.min(255, Math.round(Math.min(1, raw) * 255));
        }
      }
    }
  }

  return {
    key: { level: tile.key.level, ts: tile.key.ts, tu: tile.key.tu },
    keyStr: tileKeyString(tile.key),
    surfaceBed,
    meta,
    wetCount,
    minSurfaceM,
    maxSurfaceM,
    wetS0Frac,
    wetS1Frac,
    wetU0Frac,
    wetU1Frac,
    flatSurface,
    dominantKind,
    edgeM,
  };
}

/**
 * Generates the seamless 256x256 capillary-ripple RGBA8 mip0..mip8 pyramid via WASM, returning
 * `null` when WASM is disabled or unavailable so the caller runs the TS mip builder cleanly.
 */
export function bakeWaterRippleMipsWithWasm(): Uint8Array[] | null {
  const rt = getRuntime();
  if (!rt) return null;

  rt.exports.bake_water_ripples();
  const mips: Uint8Array[] = new Array(WATER_RIPPLE_TEX_MIPS);
  let ptr = OUT_RIPPLES_U8;
  let size = WATER_RIPPLE_TEX_SIZE;
  for (let mip = 0; mip < WATER_RIPPLE_TEX_MIPS; mip++) {
    const byteLen = size * size * 4;
    mips[mip] = rt.u8.slice(ptr, ptr + byteLen);
    ptr += byteLen;
    size >>= 1;
  }
  return mips;
}
