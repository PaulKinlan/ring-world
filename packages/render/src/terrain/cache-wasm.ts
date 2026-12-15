// Synchronous <= 4,096 B zero-import WAT/WASM runtime for `bakeTerrainLayer` with workerd-safe
// pure-TS fallback (issue #1910). No `node:*` imports so WebWorker & edge workers load directly.
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES, type TileData } from '@arcward/core';
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../wasm-idle.ts';
import { CACHE_KERNEL_WASM_B64 } from './cache-wasm/bytes.ts';
import { linearToSrgbByte, MAX_TERRAIN_MATERIALS } from './materials.ts';

const H_LEN = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4,489
const M_LEN = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4,225
const S_LEN = M_LEN * 2; // 8,450 u16 slopes
const RGBA_LEN = M_LEN * 4; // 16,900 u8 material bytes
const LIN_PAL_LEN = MAX_TERRAIN_MATERIALS * 4; // 1,024 f32
const SRGB_LUT_MAX = 8192;

// Byte offsets matching cache-kernel.wat linear memory layout.
const OFF_IN_HEIGHTS = 0;
const OFF_IN_MAT = 17960;
const OFF_IN_LIN_PAL = 22192;
const OFF_IN_PAL_U32 = 26288;
const OFF_SRGB_LUT = 27312;
const OFF_OUT_HEIGHTS = 35512;
const OFF_OUT_SLOPES = 53472;
const OFF_OUT_MAT = 70376;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

interface CacheKernelExports extends WebAssembly.Exports {
  readonly mem: WebAssembly.Memory;
  readonly bakeTerrainLayer: (
    waterId: number,
    invTwoStep: number,
    waterLevelM: number,
    sentinelM: number,
    coastalFallbackId: number,
    minH: number,
    preserveSeabed: number,
  ) => number;
}

export interface TerrainCacheWasmRuntime {
  readonly module: WebAssembly.Module;
  readonly exports: CacheKernelExports;
  readonly inHeights: Float32Array;
  readonly inMat: Uint8Array;
  readonly inLinPal: Float32Array;
  readonly inPalU32: Uint32Array;
  readonly outHeights: Float32Array;
  readonly outSlopes: Uint16Array;
  readonly outMatBytes: Uint8Array;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function buildSrgbSqrtLut(): Uint8Array {
  const lut = new Uint8Array(SRGB_LUT_MAX + 1);
  for (let i = 0; i <= SRGB_LUT_MAX; i++) {
    const u = i / SRGB_LUT_MAX;
    lut[i] = linearToSrgbByte(u * u);
  }
  return lut;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: TerrainCacheWasmRuntime | null = null;
let moduleLoadFailed = false;
let runtimeInitFailed = false;
let forceTsFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedRuntime = null;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 5-page terrain-cache WASM instance while keeping the compiled Module cached. */
export function disposeTerrainCacheWasmInstance(): void {
  idleCtrl.dispose();
}

export function getTerrainCacheWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeBase64(CACHE_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getTerrainCacheWasmModule(): WebAssembly.Module | null {
  if (moduleLoadFailed) return null;
  if (cachedModule) return cachedModule;
  try {
    if (typeof WebAssembly?.Module !== 'function') {
      moduleLoadFailed = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getTerrainCacheWasmBytes());
    return cachedModule;
  } catch {
    moduleLoadFailed = true;
    return null;
  }
}

export function setForceTerrainCacheTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

export function getTerrainCacheWasmRuntime(): TerrainCacheWasmRuntime | null {
  if (forceTsFallback || runtimeInitFailed || !IS_LITTLE_ENDIAN) return null;
  if (cachedRuntime) {
    idleCtrl.touch();
    return cachedRuntime;
  }
  const mod = getTerrainCacheWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const ex = inst.exports as Partial<CacheKernelExports>;
    if (!(ex.mem instanceof WebAssembly.Memory) || typeof ex.bakeTerrainLayer !== 'function') {
      runtimeInitFailed = true;
      return null;
    }
    const buf = ex.mem.buffer;
    const srgbView = new Uint8Array(buf, OFF_SRGB_LUT, SRGB_LUT_MAX + 1);
    srgbView.set(buildSrgbSqrtLut());
    cachedRuntime = {
      module: mod,
      exports: ex as CacheKernelExports,
      inHeights: new Float32Array(buf, OFF_IN_HEIGHTS, H_LEN),
      inMat: new Uint8Array(buf, OFF_IN_MAT, M_LEN),
      inLinPal: new Float32Array(buf, OFF_IN_LIN_PAL, LIN_PAL_LEN),
      inPalU32: new Uint32Array(buf, OFF_IN_PAL_U32, MAX_TERRAIN_MATERIALS),
      outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, H_LEN),
      outSlopes: new Uint16Array(buf, OFF_OUT_SLOPES, S_LEN),
      outMatBytes: new Uint8Array(buf, OFF_OUT_MAT, RGBA_LEN),
    };
    idleCtrl.touch();
    return cachedRuntime;
  } catch {
    runtimeInitFailed = true;
    return null;
  }
}

export function isTerrainCacheWasmActive(): boolean {
  return getTerrainCacheWasmRuntime() !== null;
}

/**
 * Attempts WASM-accelerated `bakeTerrainLayer`. Returns `null` when forced/unable to use WASM
 * or when input buffers fall outside the static tile layout so caller uses the pure-TS path.
 */
export function bakeTerrainLayerWasm(
  data: TileData,
  waterId: number,
  invTwoStep: number,
  linearPalette: Float32Array,
  paletteU32: Uint32Array,
  heightScratch: Float32Array,
  slopeScratch: Uint16Array,
  materialScratch: Uint8Array,
  materialScratchU32: Uint32Array,
  waterLevelM: number,
  coastalFallbackId: number,
  preserveSeabed: boolean,
): Float32Array | null {
  const rt = getTerrainCacheWasmRuntime();
  if (!rt) return null;

  const heights = data.heights;
  const matIds = data.material;
  if (
    heights.length !== H_LEN ||
    matIds.length !== M_LEN ||
    linearPalette.length < LIN_PAL_LEN ||
    paletteU32.length < MAX_TERRAIN_MATERIALS ||
    heightScratch.length < H_LEN ||
    slopeScratch.length < S_LEN ||
    materialScratch.length < RGBA_LEN ||
    materialScratchU32.length < M_LEN ||
    !Number.isFinite(invTwoStep) ||
    !Number.isFinite(waterLevelM) ||
    !Number.isInteger(coastalFallbackId) ||
    coastalFallbackId < 0 ||
    coastalFallbackId >= MAX_TERRAIN_MATERIALS
  ) {
    return null;
  }

  const sentinelM = waterLevelM - 1e-3;
  if (!Number.isFinite(sentinelM)) return null;

  const safeWaterId =
    Number.isInteger(waterId) && waterId >= 0 && waterId < MAX_TERRAIN_MATERIALS ? waterId : -1;

  rt.inHeights.set(heights);
  rt.inMat.set(matIds);
  rt.inLinPal.set(
    linearPalette.length === LIN_PAL_LEN ? linearPalette : linearPalette.subarray(0, LIN_PAL_LEN),
  );
  rt.inPalU32.set(
    paletteU32.length === MAX_TERRAIN_MATERIALS
      ? paletteU32
      : paletteU32.subarray(0, MAX_TERRAIN_MATERIALS),
  );

  let flags: number;
  try {
    flags = rt.exports.bakeTerrainLayer(
      safeWaterId,
      invTwoStep,
      waterLevelM,
      sentinelM,
      coastalFallbackId,
      data.minH,
      preserveSeabed ? 1 : 0,
    );
  } catch {
    return null;
  }

  if ((flags & 2) !== 0) {
    heightScratch.fill(sentinelM);
    slopeScratch.fill(0);
    materialScratchU32.fill(paletteU32[safeWaterId] ?? 0);
    return heightScratch;
  }

  slopeScratch.set(rt.outSlopes);
  if ((flags & 4) !== 0) {
    const uId = (flags >>> 8) & 0xff;
    materialScratchU32.fill(paletteU32[uId] ?? 0);
  } else {
    materialScratch.set(rt.outMatBytes);
  }
  if ((flags & 1) !== 0) {
    return heights;
  }
  heightScratch.set(rt.outHeights);
  return heightScratch;
}
