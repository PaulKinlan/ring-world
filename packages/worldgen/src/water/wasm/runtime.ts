// Lazy synchronous WebAssembly runtime for @arcward/worldgen water drainage grids
// (issue #1236; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// `water-ground-kernel.wasm` is strictly <= 4,096 bytes so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node without async public APIs.
// Environments that disallow dynamic Wasm compilation (such as Cloudflare Workers) fall
// back transparently to scalar `evalBaseHeightNormalised` in `tree.ts` / `sublattice.ts`.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { evalRimScale } from '../../terrain/layers.ts';
import { resolveTerrainVersion, v2WarpStartH0 } from '../../terrain/v2.ts';
import { WATER_GROUND_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_GRID_DIM = 256;
const BAND_MAX_CELLS = 4096;
const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0; // 2^-6, exact
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M; // 2^-12, exact

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let acc = hashLane(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

// Total octave amplitude norm matching packages/noise/src/fractal.ts bit-for-bit.
const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface WaterGroundKernelExports {
  mem: WebAssembly.Memory;
  fillWaterBaseGridBand(
    nx: number,
    ny: number,
    builderPeriodS: number,
    builderSeaOffset: number,
    provincePeriodS: number,
    provinceSeed: number,
    styleCount: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
    v2: number,
  ): void;
}

interface WaterGroundKernelRuntime {
  readonly exports: WaterGroundKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly warpH0: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colXB: Float64Array;
  readonly colXL: Float64Array;
  readonly rowUNorm: Float64Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly rowYL: Float64Array;
  readonly outBaseH: Float64Array;
  readonly bufMask: Uint8Array;
  lastRingKey: string;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: WaterGroundKernelRuntime | null = null;
let wasmUnavailable = false;
const rowBuilderScratch = { yB: 0, bands: 0 };

const idleController = createWasmIdleController(() => {
  runtime = null;
});

/** Releases the live water-ground WASM instance + 64 KiB linear memory while keeping Module cached. */
export function disposeWaterGroundWasmInstance(): void {
  idleController.dispose();
}

export function hasWaterGroundWasmInstanceForTests(): boolean {
  return runtime !== null;
}

/** Returns the raw compiled `water-ground-kernel.wasm` bytes (<= 4,096 bytes). */
export function getWaterGroundKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(WATER_GROUND_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getWaterGroundKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getWaterGroundKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled water ground kernel module transferred across workers. */
export function seedWaterGroundKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

function getRuntime(): WaterGroundKernelRuntime | null {
  if (runtime !== null) {
    idleController.touch();
    return runtime;
  }
  if (wasmUnavailable) return null;
  const mod = getWaterGroundKernelWasmModule();
  if (mod === null) return null;
  try {
    // Prime @arcward/detmath trig live bindings before instantiating so `env.dsin`
    // binds directly to the raw WebAssembly function export.
    dsin(0);
    const instance = new WebAssembly.Instance(mod, { env: { dsin } });
    const exports = instance.exports as unknown as WaterGroundKernelExports;
    const { buffer } = exports.mem;

    // Populate GX[256] / GY[256] once, matching packages/noise/src/lattice.ts bit-for-bit.
    const gx = new Float64Array(buffer, 0, 256);
    const gy = new Float64Array(buffer, 2048, 256);
    const gradLen = Math.SQRT2;
    for (let i = 0; i < 256; i++) {
      const a = (i * 2 * Math.PI) / 256;
      gx[i] = dcos(a) * gradLen;
      gy[i] = dsin(a) * gradLen;
    }

    runtime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, TERRAIN_OCTAVES),
      warpH0: new Int32Array(buffer, 4224, 2),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      colSNorm: new Float64Array(buffer, 6400, MAX_GRID_DIM),
      colXB: new Float64Array(buffer, 8448, MAX_GRID_DIM),
      colXL: new Float64Array(buffer, 10496, MAX_GRID_DIM),
      rowUNorm: new Float64Array(buffer, 12544, MAX_GRID_DIM),
      rowYB: new Float64Array(buffer, 14592, MAX_GRID_DIM),
      rowBands: new Float64Array(buffer, 16640, MAX_GRID_DIM),
      rowRimScale: new Float64Array(buffer, 18688, MAX_GRID_DIM),
      rowYL: new Float64Array(buffer, 20736, MAX_GRID_DIM),
      outBaseH: new Float64Array(buffer, 32768, BAND_MAX_CELLS),
      bufMask: new Uint8Array(buffer, 22784, BAND_MAX_CELLS),
      lastRingKey: '',
    };
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT water ground kernel is available in this runtime. */
export function isWaterWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function ensureRingTables(rt: WaterGroundKernelRuntime, ctx: RingContext): boolean {
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0
  ) {
    return false;
  }
  if (rt.lastRingKey === ctx.ringKey) return true;

  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    rt.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    rt.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    rt.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }
  const { hx, hy } = v2WarpStartH0(ctx);
  rt.warpH0[0] = hx;
  rt.warpH0[1] = hy;
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i];
    if (!s) return false;
    rt.provCdf[i] = cdf[i] as number;
    rt.styleAmp[i] = s.heightAmplitudeM;
    rt.styleRidge[i] = s.ridgeWeight;
    rt.styleTerrace[i] = s.terraceStepM;
  }
  rt.lastRingKey = ctx.ringKey;
  return true;
}

/**
 * Evaluates uncarved ground heights (`evalBaseHeightNormalised`) across a rectangular `(nx x ny)`
 * lattice for all cells where `mask[idx] !== 0`, writing exact `Float64` results into
 * `outBaseH[idx]`. Returns `false` if Wasm is unavailable or dimensions exceed the sync kernel cap.
 */
export function fillWaterBaseGridWasm(
  ctx: RingContext,
  originS: number,
  originU: number,
  cellM: number,
  nx: number,
  ny: number,
  octaves: number,
  mask: Uint8Array,
  outBaseH: Float64Array,
): boolean {
  if (
    !Number.isInteger(nx) ||
    !Number.isInteger(ny) ||
    nx < 1 ||
    ny < 1 ||
    nx > MAX_GRID_DIM ||
    ny > MAX_GRID_DIM ||
    !Number.isFinite(originS) ||
    !Number.isFinite(originU) ||
    !Number.isFinite(cellM) ||
    !(cellM > 0) ||
    !Number.isInteger(octaves) ||
    octaves < 0 ||
    octaves > TERRAIN_OCTAVES
  ) {
    return false;
  }
  const totalCells = nx * ny;
  if (mask.length < totalCells || outBaseH.length < totalCells) return false;
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return false;

  const circumference = ctx.spec.circumferenceM;
  const tilesAround0 = ctx.tilesAround0;
  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const halfW = ctx.halfWidthM;
  const invHalfW = ctx.invHalfWidthM;
  if (
    !Number.isFinite(circumference) ||
    !(circumference > 0) ||
    !Number.isFinite(tilesAround0) ||
    !(tilesAround0 > 0) ||
    !Number.isFinite(halfW) ||
    !(halfW > 0)
  ) {
    return false;
  }
  const v2 = resolveTerrainVersion(ctx) === 2;
  // Outside the direct-warp domain the reference uses unwarped smooth ridges.
  if (v2 && (halfW >= 1e9 || !Number.isInteger(localPeriodS) || localPeriodS <= 0)) return false;
  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;

  const colSNorm = rt.colSNorm;
  const colXB = rt.colXB;
  const colXL = rt.colXL;
  const safeOriginS = Number.isFinite(originS + nx * cellM)
    ? originS
    : floorMod(originS, circumference);
  for (let i = 0; i < nx; i++) {
    const sC = safeOriginS + (i + 0.5) * cellM;
    const sw = floorMod(sC, circumference);
    let ts0 = Math.floor(sw / TILE_BASE_M);
    let s = sw - ts0 * TILE_BASE_M;
    if (ts0 >= tilesAround0) {
      ts0 = 0;
      s = 0;
    }
    const tilePosS = ts0 + s * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[i] = sNorm;
    colXB[i] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[i] = xL;
  }

  const maxBandRows = Math.min(ny, Math.floor(BAND_MAX_CELLS / nx));
  const rowUNorm = rt.rowUNorm;
  const rowYB = rt.rowYB;
  const rowBands = rt.rowBands;
  const rowRimScale = rt.rowRimScale;
  const rowYL = rt.rowYL;
  const bufMask = rt.bufMask;
  const rtOut = rt.outBaseH;
  const fn = rt.exports.fillWaterBaseGridBand;
  const provincePeriodS = ctx.provincePeriodS;
  const provinceSeed = ctx.provinceSeed | 0;
  const styleCount = ctx.provinceStyles.length;
  const seaOff = ctx.builderSeaOffset;

  for (let r0 = 0; r0 < ny; r0 += maxBandRows) {
    const rows = Math.min(maxBandRows, ny - r0);
    const bandOff = r0 * nx;
    const bandCells = rows * nx;

    bufMask.set(mask.subarray(bandOff, bandOff + bandCells));
    let any = false;
    for (let k = 0; k < bandCells; k++) {
      if ((bufMask[k] as number) !== 0) {
        any = true;
        break;
      }
    }
    if (!any) continue;

    for (let br = 0; br < rows; br++) {
      const u0 = originU + (r0 + br) * cellM;
      const uC = u0 + 0.5 * cellM;
      const uSample = uC < -halfW ? -halfW : Math.min(uC, halfW);
      const uNorm = uSample * invHalfW;
      rowUNorm[br] = uNorm;
      evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm, rowBuilderScratch);
      rowYB[br] = rowBuilderScratch.yB;
      rowBands[br] = rowBuilderScratch.bands;
      rowRimScale[br] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
      rowYL[br] = uSample * INV_LOCAL_CELL0;
    }

    fn(
      nx,
      rows,
      builderPeriodS,
      seaOff,
      provincePeriodS,
      provinceSeed,
      styleCount,
      localPeriodS,
      octaves,
      LOCAL_OCTAVE_NORM,
      v2 ? 1 : 0,
    );

    for (let k = 0; k < bandCells; k++) {
      if (bufMask[k] !== 0) {
        outBaseH[bandOff + k] = rtOut[k] as number;
      }
    }
  }
  return true;
}
