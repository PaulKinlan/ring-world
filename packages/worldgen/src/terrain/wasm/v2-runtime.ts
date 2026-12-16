// Lazy synchronous WebAssembly runtime for terrain v2 (`terrain-v2-kernel.wat`, #5876, #6678).
// Strictly <= 4,096 B with 4 bounded linear-memory pages (maxPages = 4) and 0 WASM imports.
import { TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { fillTileProvinceV2 } from '../tile-base-v2-province.ts';
import {
  applyTerraceBatchV2,
  prepareTileAxesV2Ts,
  type TileProvinceV2Info,
} from '../tile-base-v2-talus-ts.ts';
import { V2_GRID_SAMPLES, V2_TALUS_SLOPE, v2WarpStartH0 } from '../v2.ts';
import { TERRAIN_V2_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeWasmBase64,
  LOCAL_OCTAVE_NORM,
  MAX_PROVINCE_PERIOD_S,
  MAX_PROVINCE_STYLES,
  populateInterleavedGradTables,
  validateAndWriteRingTables,
} from './shared.ts';

const G = V2_GRID_SAMPLES; // 71
const G_STRIDE = 72; // 16B-aligned row stride for f64x2 SIMD (col 71 mirrors col 70)
const G_FULL = G * G_STRIDE; // 5112

interface TerrainV2KernelExports {
  mem: WebAssembly.Memory;
  fillTileBaseHeightsV2(
    builderPeriodS: number,
    builderSeaOffset: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
    thresh: number,
    uniformFlag: number,
    uniformAmp: number,
    uniformRidgeW: number,
    anyRidge: number,
    hasTerrace: number,
    phase: number,
  ): number;
}

interface TerrainV2Runtime {
  readonly exports: TerrainV2KernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly colXB: Float64Array;
  readonly colXL: Float64Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly rowYL: Float64Array;
  readonly outBaseHFull: Float64Array;
  readonly bufFbm: Float64Array;
  readonly bufAmpEnv: Float64Array;
  readonly bufRidgeW: Float64Array;
  readonly outBaseH: Float64Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly colSNorm: Float64Array;
  readonly rowYP: Float64Array;
  styleCount: number;
  lastCtxRef: WeakRef<RingContext> | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: TerrainV2Runtime | null = null;
let wasmUnavailable = false;

const idleController = createWasmIdleController(() => {
  runtime = null;
});

/** Releases the live terrain-v2 WASM instance + 256 KiB linear memory while keeping Module cached. */
export function disposeTerrainV2WasmInstance(): void {
  idleController.dispose();
}

export function hasTerrainV2WasmInstanceForTests(): boolean {
  return runtime !== null;
}

/** Returns compiled `terrain-v2-kernel.wasm` bytes (<= 4,096 B). */
export function getTerrainV2KernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeWasmBase64(TERRAIN_V2_KERNEL_WASM_B64);
  return cachedBytes;
}

function getRuntime(): TerrainV2Runtime | null {
  if (runtime !== null) {
    idleController.touch();
    return runtime;
  }
  if (wasmUnavailable) return null;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    if (cachedModule === null) {
      cachedModule = new WebAssembly.Module(getTerrainV2KernelWasmBytes());
    }
    const instance = new WebAssembly.Instance(cachedModule, {});
    const exports = instance.exports as unknown as TerrainV2KernelExports;
    const { buffer } = exports.mem;
    populateInterleavedGradTables(new Float64Array(buffer, 0, 512));

    runtime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      colXB: new Float64Array(buffer, 4240, G_STRIDE),
      colXL: new Float64Array(buffer, 4816, G_STRIDE),
      rowYB: new Float64Array(buffer, 5392, G_STRIDE),
      rowBands: new Float64Array(buffer, 5968, G_STRIDE),
      rowRimScale: new Float64Array(buffer, 6544, G_STRIDE),
      rowYL: new Float64Array(buffer, 7120, G_STRIDE),
      outBaseHFull: new Float64Array(buffer, 16384, G_FULL),
      bufFbm: new Float64Array(buffer, 57280, G_FULL),
      bufAmpEnv: new Float64Array(buffer, 139072, G_FULL),
      bufRidgeW: new Float64Array(buffer, 179968, G_FULL),
      outBaseH: new Float64Array(buffer, 16384, TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
      provCdf: new Float64Array(MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(MAX_PROVINCE_STYLES),
      colSNorm: new Float64Array(G),
      rowYP: new Float64Array(G),
      styleCount: 0,
      lastCtxRef: null,
    };
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when `terrain-v2-kernel.wasm` is compiled and ready in this runtime. */
export function isTerrainV2WasmAvailable(): boolean {
  return getRuntime() !== null;
}

function ensureRingTables(rt: TerrainV2Runtime, ctx: RingContext): boolean {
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
  const { hx, hy } = v2WarpStartH0(ctx);
  rt.octH0Fbm[14] = hx;
  rt.octH0Fbm[15] = hy;
  rt.styleCount = styleCount;
  rt.lastCtxRef = new WeakRef(ctx);
  return true;
}

/**
 * Evaluates padded 71x71 v2 base heights with Fixed-Width v128 f64x2/i32x4 SIMD noise and
 * runs 2 v128 f32x4 SIMD thermal talus + crest rounding passes (71x71 -> 69x69 -> 67x67),
 * returning the 67x67 `Float64Array` base heights bit-exact with `fillTileBaseHeightsV2Ts`,
 * or `null` if unavailable.
 */
export function fillTileBaseHeightsV2Wasm(
  ctx: RingContext,
  baseTs0: number,
  baseTuVert: number,
  step: number,
  octaveEnd: number,
): Float64Array | null {
  if (
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    !Number.isFinite(baseTs0) ||
    !Number.isFinite(baseTuVert) ||
    !Number.isFinite(step) ||
    step <= 0
  ) {
    return null;
  }
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return null;

  const tilesAround0 = ctx.tilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  if (
    !Number.isFinite(tilesAround0) ||
    tilesAround0 <= 0 ||
    !Number.isInteger(localPeriodS) ||
    localPeriodS <= 0 ||
    !Number.isInteger(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0 ||
    ctx.provincePeriodS > MAX_PROVINCE_PERIOD_S
  ) {
    return null;
  }

  if (
    !prepareTileAxesV2Ts(
      ctx,
      baseTs0,
      baseTuVert,
      step,
      rt.colSNorm,
      rt.colXB,
      rt.colXL,
      rt.rowYB,
      rt.rowBands,
      rt.rowRimScale,
      rt.rowYL,
      rt.rowYP,
    )
  ) {
    return null;
  }
  rt.colXB[G] = rt.colXB[G - 1] as number;
  rt.colXL[G] = rt.colXL[G - 1] as number;

  let prov: TileProvinceV2Info | null = null;
  let uniformFlag = 1;
  let uniformAmp = 0;
  let uniformRidgeW = 0;
  let anyRidge = 0;
  let hasTerrace = 0;

  if (octaveEnd > 0) {
    const pSeedH0 = ((ctx.provinceSeed | 0) + 374761401) | 0;
    prov = fillTileProvinceV2(
      rt.colSNorm,
      rt.rowYP,
      ctx.provincePeriodS,
      pSeedH0,
      rt.styleCount,
      rt.provCdf,
      rt.styleAmp,
      rt.styleRidge,
      rt.styleTerrace,
      rt.bufAmpEnv,
      rt.bufRidgeW,
      G_STRIDE,
    );
    uniformFlag = prov.uniform ? 1 : 0;
    uniformAmp = prov.uniformAmp;
    uniformRidgeW = prov.uniformRidgeW;
    anyRidge = prov.anyRidge ? 1 : 0;
    hasTerrace = prov.hasTerrace ? 1 : 0;
  }

  const thresh = Math.fround(V2_TALUS_SLOPE * step);
  try {
    const needsTerrace = rt.exports.fillTileBaseHeightsV2(
      builderPeriodS,
      ctx.builderSeaOffset,
      localPeriodS,
      octaveEnd,
      LOCAL_OCTAVE_NORM,
      thresh,
      uniformFlag,
      uniformAmp,
      uniformRidgeW,
      anyRidge,
      hasTerrace,
      0,
    );
    if (needsTerrace !== 0 && prov !== null) {
      applyTerraceBatchV2(prov, rt.outBaseHFull, octaveEnd > 1 ? rt.bufFbm : null, G_STRIDE);
      rt.exports.fillTileBaseHeightsV2(
        builderPeriodS,
        ctx.builderSeaOffset,
        localPeriodS,
        octaveEnd,
        LOCAL_OCTAVE_NORM,
        thresh,
        uniformFlag,
        uniformAmp,
        uniformRidgeW,
        anyRidge,
        hasTerrace,
        1,
      );
    }
  } catch {
    rt.lastCtxRef = null;
    return null;
  }

  return rt.outBaseH;
}
