// Lazy synchronous WebAssembly runtime for @arcward/worldgen overview generation
// (issue #1203; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// `overview-kernel.wasm` is strictly <= 4,096 bytes with zero external imports so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node. Environments that disallow dynamic Wasm compilation (e.g. Cloudflare Workers)
// fall back transparently to the pure-TypeScript path in `overview.ts`.
import { dcos, dsin, smoothstep } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  PROVINCE_U_CELLS,
  type RingContext,
} from '../../context/ring-context.ts';
import { evalRimScale, snowLineForUAbs } from '../../terrain/layers.ts';
import { OVERVIEW_KERNEL_WASM_B64 } from './bytes.ts';

const CHUNK_TEXELS = 4096;
const MAX_PROVINCE_STYLES = 64;
const MAX_MATERIAL_SLOTS = 16;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const RIM_START = 0.78;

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

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface OverviewKernelExports {
  mem: WebAssembly.Memory;
  fillOverviewRowChunk(
    xStart: number,
    chunkLen: number,
    widthF: number,
    builderPeriodS: number,
    builderSeaOffset: number,
    yB: number,
    bands: number,
    rimScale: number,
    rimSlope: number,
    snowLineM: number,
    yP: number,
    provincePeriodS: number,
    provinceSeed: number,
    styleCount: number,
    waterLevelM: number,
    foundationBandM: number,
    idWater: number,
    idSand: number,
    idGrass: number,
    idRock: number,
    idSnow: number,
    idFoundation: number,
  ): void;
}

interface OverviewKernelRuntime {
  readonly exports: OverviewKernelExports;
  readonly octH0Builder: Int32Array;
  readonly provCdf: Float64Array;
  readonly matBaseR: Float64Array;
  readonly matBaseG: Float64Array;
  readonly matBaseB: Float64Array;
  readonly styleOffR: Float64Array;
  readonly styleOffG: Float64Array;
  readonly styleOffB: Float64Array;
  readonly outHeights: Float32Array;
  readonly outAlbedo: Uint8Array;
  lastRingKey: string | null;
  lastCtxRef: RingContext | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: OverviewKernelRuntime | null = null;
let wasmUnavailable = false;
const rowBuilderScratch = { yB: 0, bands: 0 };

/** Returns the raw compiled `overview-kernel.wasm` bytes (<= 4,096 bytes). */
export function getOverviewKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(OVERVIEW_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getOverviewKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getOverviewKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled overview kernel module transferred across workers. */
export function seedOverviewKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

function getRuntime(): OverviewKernelRuntime | null {
  if (runtime !== null) return runtime;
  if (wasmUnavailable) return null;
  const mod = getOverviewKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as OverviewKernelExports;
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
      provCdf: new Float64Array(buffer, 4112, MAX_PROVINCE_STYLES),
      matBaseR: new Float64Array(buffer, 4624, MAX_MATERIAL_SLOTS),
      matBaseG: new Float64Array(buffer, 4752, MAX_MATERIAL_SLOTS),
      matBaseB: new Float64Array(buffer, 4880, MAX_MATERIAL_SLOTS),
      styleOffR: new Float64Array(buffer, 8192, MAX_PROVINCE_STYLES * MAX_MATERIAL_SLOTS),
      styleOffG: new Float64Array(buffer, 16384, MAX_PROVINCE_STYLES * MAX_MATERIAL_SLOTS),
      styleOffB: new Float64Array(buffer, 24576, MAX_PROVINCE_STYLES * MAX_MATERIAL_SLOTS),
      outHeights: new Float32Array(buffer, 98304, CHUNK_TEXELS),
      outAlbedo: new Uint8Array(buffer, 114688, CHUNK_TEXELS * 4),
      lastRingKey: null,
      lastCtxRef: null,
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT overview kernel is available in this runtime. */
export function isOverviewWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function ensureRingTables(rt: OverviewKernelRuntime, ctx: RingContext): boolean {
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.maxMaterialId < 0 ||
    ctx.maxMaterialId >= MAX_MATERIAL_SLOTS ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0
  ) {
    return false;
  }
  if (rt.lastCtxRef === ctx && rt.lastRingKey === ctx.ringKey) return true;
  // Clear before mutating shared linear-memory tables so a mid-loop abort never aliases the old key.
  rt.lastRingKey = null;
  rt.lastCtxRef = null;

  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    rt.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let m = 0; m < MAX_MATERIAL_SLOTS; m++) {
    const mat = ctx.materialsById[m];
    const base = mat ? mat.baseColorRGB : ([0.5, 0.5, 0.5] as const);
    rt.matBaseR[m] = base[0];
    rt.matBaseG[m] = base[1];
    rt.matBaseB[m] = base[2];
  }
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  const maxMat = ctx.maxMaterialId;
  for (let s = 0; s < styleCount; s++) {
    const entry = styles[s];
    if (!entry) return false;
    rt.provCdf[s] = cdf[s] as number;
    const baseOff = s * MAX_MATERIAL_SLOTS;
    for (let m = 0; m <= maxMat; m++) {
      rt.styleOffR[baseOff + m] = entry.offsetR[m] as number;
      rt.styleOffG[baseOff + m] = entry.offsetG[m] as number;
      rt.styleOffB[baseOff + m] = entry.offsetB[m] as number;
    }
  }
  rt.lastRingKey = ctx.ringKey;
  rt.lastCtxRef = ctx;
  return true;
}

/**
 * Generates rows `[r0, r1)` of an overview map in WebAssembly linear memory, matching
 * `sampleCoarse` + `generateOverview` bit-for-bit. Returns `false` if Wasm is unavailable.
 */
export function fillOverviewBandWasm(
  ctx: RingContext,
  width: number,
  height: number,
  r0: number,
  r1: number,
  outHeights: Float32Array,
  outAlbedo: Uint8Array,
): boolean {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    !Number.isSafeInteger(r0) ||
    !Number.isSafeInteger(r1) ||
    width <= 0 ||
    height <= 0 ||
    r0 < 0 ||
    r0 > r1 ||
    r1 > height
  ) {
    return false;
  }
  const bandTexels = (r1 - r0) * width;
  if (
    !Number.isSafeInteger(bandTexels) ||
    outHeights.length < bandTexels ||
    outAlbedo.length < bandTexels * 4
  ) {
    return false;
  }
  if (r0 === r1) return true;
  const rt = getRuntime();
  if (rt === null || !ensureRingTables(rt, ctx)) return false;

  const {
    builderPeriodS,
    builderSeaOffset,
    builderSkew,
    builderBandPhase,
    builderBandAmp,
    provincePeriodS,
    waterLevelM,
    foundationBandM,
    materialIds: ids,
  } = ctx;
  const provinceSeed = ctx.provinceSeed | 0;
  const styleCount = ctx.provinceStyles.length;
  const provHalfU = PROVINCE_U_CELLS * 0.5;
  const fn = rt.exports.fillOverviewRowChunk;
  const outH = rt.outHeights;
  const outA = rt.outAlbedo;

  for (let y = r0; y < r1; y++) {
    const uNorm = ((y + 0.5) / height) * 2 - 1;
    const uAbs = uNorm < 0 ? -uNorm : uNorm;
    evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm, rowBuilderScratch);
    const rimScale = evalRimScale(uAbs);
    const rimSlope = uAbs > RIM_START ? smoothstep(RIM_START, 1.0, uAbs) * 0.45 : 0;
    const snowLineM = snowLineForUAbs(uAbs);
    const yP = uNorm * provHalfU;
    const rowBase = (y - r0) * width;

    for (let xStart = 0; xStart < width; xStart += CHUNK_TEXELS) {
      const chunkLen = Math.min(CHUNK_TEXELS, width - xStart);
      try {
        fn(
          xStart,
          chunkLen,
          width,
          builderPeriodS,
          builderSeaOffset,
          rowBuilderScratch.yB,
          rowBuilderScratch.bands,
          rimScale,
          rimSlope,
          snowLineM,
          yP,
          provincePeriodS,
          provinceSeed,
          styleCount,
          waterLevelM,
          foundationBandM,
          ids.water,
          ids.sand,
          ids.grass,
          ids.rock,
          ids.snow,
          ids.foundation,
        );
      } catch {
        return false;
      }
      const dst = rowBase + xStart;
      outHeights.set(outH.subarray(0, chunkLen), dst);
      outAlbedo.set(outA.subarray(0, chunkLen * 4), dst * 4);
    }
  }
  return true;
}
