// Lazy synchronous WebAssembly runtime for terrain v2 (`terrain-v2-kernel.wat`, #5876).
// Strictly <= 4,096 B with 14 bounded linear-memory pages (maxPages = 14) and 0 WASM imports.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { dsinBatch } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { evalRimScale } from '../layers.ts';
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
const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const MAX_COORD_U = 1e9;

const TWO_PI = Math.PI * 2;
const TERRACE_FACTOR = -(TERRACE_STRENGTH / TWO_PI);

interface TerrainV2KernelExports {
  mem: WebAssembly.Memory;
  fillTileBaseHeightsV2(
    builderPeriodS: number,
    builderSeaOffset: number,
    provincePeriodS: number,
    pSeedH0: number,
    styleCount: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
    thresh: number,
    phase: number,
  ): number;
}

interface TerrainV2Runtime {
  readonly exports: TerrainV2KernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colXB: Float64Array;
  readonly colXL: Float64Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly rowYL: Float64Array;
  readonly rowYP: Float64Array;
  readonly outBaseHFull: Float64Array;
  readonly bufFbm: Float64Array;
  readonly terrPacked: Int32Array;
  readonly terrW: Float64Array;
  readonly terrSinIn: Float64Array;
  readonly terrSinOut: Float64Array;
  readonly outBaseH: Float64Array;
  lastCtxRef: WeakRef<RingContext> | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: TerrainV2Runtime | null = null;
let wasmUnavailable = false;
const rowBuilderScratch = { yB: 0, bands: 0 };

/** Returns compiled `terrain-v2-kernel.wasm` bytes (<= 4,096 B). */
export function getTerrainV2KernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeWasmBase64(TERRAIN_V2_KERNEL_WASM_B64);
  return cachedBytes;
}

function getRuntime(): TerrainV2Runtime | null {
  if (runtime !== null) return runtime;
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
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      colSNorm: new Float64Array(buffer, 6400, G),
      colXB: new Float64Array(buffer, 6976, G),
      colXL: new Float64Array(buffer, 7552, G),
      rowYB: new Float64Array(buffer, 8128, G),
      rowBands: new Float64Array(buffer, 8704, G),
      rowRimScale: new Float64Array(buffer, 9280, G),
      rowYL: new Float64Array(buffer, 9856, G),
      rowYP: new Float64Array(buffer, 13104, G),
      outBaseHFull: new Float64Array(buffer, 24576, G * G),
      bufFbm: new Float64Array(buffer, 65536, G * G),
      terrPacked: new Int32Array(buffer, 327680, 45369),
      terrW: new Float64Array(buffer, 509160, 45369),
      terrSinIn: new Float64Array(45369),
      terrSinOut: new Float64Array(45369),
      outBaseH: new Float64Array(buffer, 24576, TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
      lastCtxRef: null,
    };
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
  rt.lastCtxRef = new WeakRef(ctx);
  return true;
}

/**
 * Evaluates padded 71x71 v2 base heights and runs 2 v128 f32x4 SIMD thermal talus + crest
 * rounding passes (71x71 -> 69x69 -> 67x67) in one JS->WASM call, returning the 67x67
 * `Float64Array` base heights bit-exact with `fillTileBaseHeightsV2Ts`, or `null` if unavailable.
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
  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const invHalfW = ctx.invHalfWidthM;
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

  const colSNorm = rt.colSNorm;
  const colXB = rt.colXB;
  const colXL = rt.colXL;
  const rowYB = rt.rowYB;
  const rowBands = rt.rowBands;
  const rowRimScale = rt.rowRimScale;
  const rowYL = rt.rowYL;
  const rowYP = rt.rowYP;

  for (let col = 0; col < G; col++) {
    const offsetM = (col - 3) * step;
    const carry = Math.floor(offsetM / TILE_BASE_M);
    const rawTs = baseTs0 + carry;
    const ts0c = rawTs >= 0 && rawTs < tilesAround0 ? rawTs : floorMod(rawTs, tilesAround0);
    const sc = offsetM - carry * TILE_BASE_M;
    const tilePosS = ts0c + sc * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (!Number.isFinite(sNorm)) return null;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[col] = sNorm;
    colXB[col] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[col] = xL;
  }

  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;
  for (let row = 0; row < G; row++) {
    const u = (baseTuVert + (row - 3)) * step;
    if (!Number.isFinite(u) || Math.abs(u) >= MAX_COORD_U) return null;
    const uNorm = u * invHalfW;
    rowYP[row] = uNorm * 2;
    evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm, rowBuilderScratch);
    rowYB[row] = rowBuilderScratch.yB;
    rowBands[row] = rowBuilderScratch.bands;
    rowRimScale[row] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
    rowYL[row] = u * INV_LOCAL_CELL0;
  }

  const pSeedH0 = ((ctx.provinceSeed | 0) + 374761401) | 0;
  const styleLim8 = ctx.provinceStyles.length > 0 ? (ctx.provinceStyles.length - 1) << 3 : 0;
  const thresh = Math.fround(V2_TALUS_SLOPE * step);
  try {
    const tCount = rt.exports.fillTileBaseHeightsV2(
      builderPeriodS,
      ctx.builderSeaOffset,
      ctx.provincePeriodS,
      pSeedH0,
      styleLim8,
      localPeriodS,
      octaveEnd,
      LOCAL_OCTAVE_NORM,
      thresh,
      0,
    );
    if (tCount > 0) {
      const { terrPacked, terrW, styleTerrace, outBaseHFull, bufFbm, terrSinIn, terrSinOut } = rt;
      for (let i = 0; i < tCount; i++) {
        const packed = terrPacked[i] ?? 0;
        const baseH = outBaseHFull[(packed & 0xffff) >> 3] ?? 0;
        const tStep = styleTerrace[(packed >>> 16) >> 3] ?? 0;
        terrSinIn[i] = (TWO_PI * baseH) / tStep;
      }
      dsinBatch(terrSinIn.subarray(0, tCount), terrSinOut.subarray(0, tCount));
      let i = 0;
      while (i < tCount) {
        const packed0 = terrPacked[i] ?? 0;
        const addrIdx = (packed0 & 0xffff) >> 3;
        const baseH = outBaseHFull[addrIdx] ?? 0;
        let td = 0;
        do {
          const packed = terrPacked[i] ?? 0;
          const tStep = styleTerrace[(packed >>> 16) >> 3] ?? 0;
          const w = terrW[i] ?? 0;
          td += w * (TERRACE_FACTOR * tStep * (terrSinOut[i] ?? 0));
          i++;
        } while (i < tCount && ((terrPacked[i] ?? 0) & 0xffff) >> 3 === addrIdx);
        outBaseHFull[addrIdx] = baseH + td + (bufFbm[addrIdx] ?? 0);
      }
      rt.exports.fillTileBaseHeightsV2(
        builderPeriodS,
        ctx.builderSeaOffset,
        ctx.provincePeriodS,
        pSeedH0,
        styleLim8,
        localPeriodS,
        octaveEnd,
        LOCAL_OCTAVE_NORM,
        thresh,
        1,
      );
    }
  } catch {
    rt.lastCtxRef = null;
    return null;
  }

  return rt.outBaseH;
}
