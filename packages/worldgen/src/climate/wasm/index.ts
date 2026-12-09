// Synchronous <= 4,096 B WAT/WASM climate grid & sample runtime for @arcward/worldgen
// (issue #1479; decision 2026-12-09-wat-wasm-for-hot-algorithms).
// Compiles synchronously on browser main threads, Web Workers, and Node; gracefully falls
// back to pure TypeScript when dynamic Wasm compilation is disallowed (e.g. `workerd`).
import { dcos, dexp, dsin } from '@arcward/detmath';
import { evalBuilderRowTerms, type RingContext } from '../../context/ring-context.ts';
import { evalRimScale } from '../../terrain/layers.ts';
import { CLIMATE_KERNEL_WASM_B64 } from './bytes.ts';

const GRADIENTS = 256;
const MAX_GRID_S = 1024;
const MAX_GRID_U = 25;
/** Largest |row y| handed to the kernel: far inside i32 range after 4x octave scaling. */
const MAX_KERNEL_ROW_Y = 0x0100_0000;

function isFiniteStep(k: ClimateStepConstants | null | undefined): boolean {
  return (
    k !== null &&
    typeof k === 'object' &&
    Number.isFinite(k.landKeep) &&
    Number.isFinite(k.seaKeep) &&
    Number.isFinite(k.landMeanK) &&
    Number.isFinite(k.seaMeanK) &&
    Number.isFinite(k.perLength)
  );
}

function isF32Grid(x: unknown): x is Float32Array {
  return x instanceof Float32Array;
}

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

export interface ClimateStepConstants {
  readonly landKeep: number;
  readonly seaKeep: number;
  readonly landMeanK: number;
  readonly seaMeanK: number;
  readonly perLength: number;
}

export interface ClimateGridRef {
  readonly ns: number;
  readonly nu: number;
  readonly rain: Float32Array;
  readonly heightM: Float32Array;
  readonly seaLevelTempC: number;
  readonly noiseSeed: number;
  readonly noiseOctaves: { readonly firstPeriodX: number };
}

interface ClimateKernelExports {
  readonly mem: WebAssembly.Memory;
  fillHeightGrid(ns: number, nu: number, builderPeriodS: number, builderSeaOffset: number): void;
  marchAndBlurGrid(
    ns: number,
    nu: number,
    windSign: number,
    waterM: number,
    landKeep: number,
    seaKeep: number,
    landMeanK: number,
    seaMeanK: number,
    perLength: number,
    uLandKeep: number,
    uSeaKeep: number,
    uLandMeanK: number,
    uSeaMeanK: number,
    uPerLength: number,
  ): void;
  evalClimateSample(
    ns: number,
    nu: number,
    waterM: number,
    seaTempC: number,
    firstPeriodX: number,
    sNorm: number,
    uNorm: number,
    groundM: number,
    hasGround: number,
  ): void;
}

interface ClimateWasmRuntime {
  readonly exports: ClimateKernelExports;
  readonly gx: Float64Array;
  readonly gy: Float64Array;
  readonly octStart: Int32Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly outSample: Float64Array;
  readonly memHeight: Float32Array;
  readonly memRain: Float32Array;
  activeGridRef: ClimateGridRef | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: ClimateWasmRuntime | null = null;
let wasmUnavailable = false;
let disabledForTest = false;
const rowScratch = { yB: 0, bands: 0 };

/** Returns the raw compiled `climate-kernel.wasm` bytes (`<= 4,096 B`). */
export function getClimateKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(CLIMATE_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns `null` if unavailable. */
export function getClimateKernelWasmModule(): WebAssembly.Module | null {
  if (disabledForTest || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getClimateKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

export function isClimateWasmAvailable(): boolean {
  return getRuntime() !== null;
}

export function setClimateWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

function getRuntime(): ClimateWasmRuntime | null {
  if (disabledForTest || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getClimateKernelWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod, { env: { dexp } });
    const exports = inst.exports as unknown as ClimateKernelExports;
    const { buffer } = exports.mem;
    const gx = new Float64Array(buffer, 0, GRADIENTS);
    const gy = new Float64Array(buffer, 2048, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const a = (i * 2 * Math.PI) / GRADIENTS;
      gx[i] = dcos(a) * Math.SQRT2;
      gy[i] = dsin(a) * Math.SQRT2;
    }
    runtime = {
      exports,
      gx,
      gy,
      octStart: new Int32Array(buffer, 4096, 8),
      rowYB: new Float64Array(buffer, 4128, MAX_GRID_U),
      rowBands: new Float64Array(buffer, 4328, MAX_GRID_U),
      rowRimScale: new Float64Array(buffer, 4528, MAX_GRID_U),
      outSample: new Float64Array(buffer, 45728, 4),
      memHeight: new Float32Array(buffer, 49152, MAX_GRID_S * MAX_GRID_U),
      memRain: new Float32Array(buffer, 151552, MAX_GRID_S * MAX_GRID_U),
      activeGridRef: null,
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/**
 * Builds `heightM` and `rain` climate grids via synchronous WAT/WASM when supported.
 * Returns `null` when dimensions exceed static capacity or Wasm is unavailable.
 */
export function tryBuildClimateGridWasm(
  ctx: RingContext,
  ns: number,
  nu: number,
  windSign: 1 | -1,
  kRow: ClimateStepConstants,
  kU: ClimateStepConstants,
  noiseSeed: number,
): { heightM: Float32Array; rain: Float32Array } | null {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    (windSign !== 1 && windSign !== -1) ||
    !isFiniteStep(kRow) ||
    !isFiniteStep(kU) ||
    !Number.isInteger(ns) ||
    !Number.isInteger(nu) ||
    ns <= 0 ||
    nu < 2 ||
    ns > MAX_GRID_S ||
    nu > MAX_GRID_U ||
    !Number.isInteger(ctx.builderPeriodS) ||
    ctx.builderPeriodS <= 0 ||
    ctx.builderPeriodS > 0x1fff_ffff ||
    !Number.isFinite(ctx.builderSeaOffset) ||
    !Number.isFinite(ctx.waterLevelM)
  ) {
    return null;
  }
  const rt = getRuntime();
  if (!rt) return null;

  // Invalidate any previously active grid before overwriting shared linear memory buffers.
  rt.activeGridRef = null;

  rt.octStart[0] = octaveStartH0(ctx.builderSeed, 0);
  rt.octStart[1] = octaveStartH0(ctx.builderSeed, 1);
  rt.octStart[2] = octaveStartH0(ctx.builderSeed, 2);
  rt.octStart[3] = octaveStartH0(noiseSeed, 0);
  rt.octStart[4] = octaveStartH0(noiseSeed, 1);

  for (let j = 0; j < nu; j++) {
    const uNorm = -1 + (2 * j) / (nu - 1);
    const uAbs = uNorm < 0 ? -uNorm : uNorm;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowScratch,
    );
    rt.rowYB[j] = rowScratch.yB;
    rt.rowBands[j] = rowScratch.bands;
    rt.rowRimScale[j] = evalRimScale(uAbs);
    // The kernel floors `yB` (times up to 4 for the third octave) into an i32 with a
    // non-saturating `i32.trunc_f64_s`; refuse rows that could trap and let the TypeScript
    // path (which clamps) build the grid. Valid rings have |yB| below about 3.
    if (!(rowScratch.yB <= MAX_KERNEL_ROW_Y && rowScratch.yB >= -MAX_KERNEL_ROW_Y)) return null;
  }

  try {
    rt.exports.fillHeightGrid(ns, nu, ctx.builderPeriodS, ctx.builderSeaOffset);
    rt.exports.marchAndBlurGrid(
      ns,
      nu,
      windSign,
      ctx.waterLevelM,
      kRow.landKeep,
      kRow.seaKeep,
      kRow.landMeanK,
      kRow.seaMeanK,
      kRow.perLength,
      kU.landKeep,
      kU.seaKeep,
      kU.landMeanK,
      kU.seaMeanK,
      kU.perLength,
    );
  } catch {
    rt.activeGridRef = null;
    return null;
  }

  const count = ns * nu;
  const heightM = new Float32Array(count);
  const rain = new Float32Array(count);
  heightM.set(rt.memHeight.subarray(0, count));
  rain.set(rt.memRain.subarray(0, count));
  return { heightM, rain };
}

/** Syncs `rt.activeGridRef` onto `g` if needed so consecutive samples stay zero-copy. */
export function markActiveClimateGridWasm(g: ClimateGridRef): void {
  const rt = getRuntime();
  if (rt) rt.activeGridRef = g;
}

/**
 * Evaluates `climateInto` in synchronous WAT/WASM when active, writing `{ rainMm, tempC, wetness }`.
 */
export function trySampleClimateWasm(
  g: ClimateGridRef,
  waterM: number,
  sNorm: number,
  uNorm: number,
  out: { rainMm: number; tempC: number; wetness: number },
  groundM?: number,
): boolean {
  const rt = getRuntime();
  if (!rt) return false;
  if (
    !g ||
    typeof g !== 'object' ||
    !out ||
    typeof out !== 'object' ||
    !isF32Grid(g.heightM) ||
    !isF32Grid(g.rain)
  ) {
    return false;
  }
  const ns = g.ns;
  const nu = g.nu;
  const firstPeriodX = g.noiseOctaves?.firstPeriodX;
  if (
    !Number.isInteger(ns) ||
    !Number.isInteger(nu) ||
    ns <= 0 ||
    nu < 2 ||
    ns > MAX_GRID_S ||
    nu > MAX_GRID_U ||
    !Number.isInteger(firstPeriodX) ||
    firstPeriodX <= 0 ||
    firstPeriodX > 0x3fff_ffff ||
    !Number.isFinite(waterM) ||
    !Number.isFinite(g.seaLevelTempC) ||
    !Number.isFinite(sNorm) ||
    !Number.isFinite(uNorm) ||
    (groundM !== undefined && !Number.isFinite(groundM))
  ) {
    return false;
  }

  const count = ns * nu;
  if (g.heightM.length < count || g.rain.length < count) {
    return false;
  }

  if (rt.activeGridRef !== g) {
    rt.activeGridRef = null;
    rt.memHeight.set(g.heightM.subarray(0, count));
    rt.memRain.set(g.rain.subarray(0, count));
    rt.octStart[3] = octaveStartH0(g.noiseSeed, 0);
    rt.octStart[4] = octaveStartH0(g.noiseSeed, 1);
    rt.activeGridRef = g;
  }

  const hasGround = groundM !== undefined ? 1 : 0;
  try {
    rt.exports.evalClimateSample(
      ns,
      nu,
      waterM,
      g.seaLevelTempC,
      firstPeriodX,
      sNorm,
      uNorm,
      hasGround ? (groundM as number) : 0,
      hasGround,
    );
  } catch {
    return false;
  }

  out.rainMm = rt.outSample[0] ?? 0;
  out.tempC = rt.outSample[1] ?? 0;
  out.wetness = rt.outSample[2] ?? 0;
  return true;
}
