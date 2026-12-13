// Lazy synchronous zero-import WAT/WASM runtime for `createEcologyGrid` (#5298).
//
// `ecology-init-kernel.wasm` is 3,054 B (<= 4,096 B) with 0 external WASM imports so
// `new WebAssembly.Module(bytes)` and `new WebAssembly.Instance(mod)` execute synchronously
// on browser main threads, Web Workers, and Node, while yielding 0-ULP bit-exact parity
// with `createEcologyGridTs`. Environments disallowing dynamic Wasm compilation or inputs
// exceeding kernel bounds fall back transparently to pure TypeScript.
import { clamp, dcos, dexp, dsin, smoothstep } from '@arcward/detmath';
import type { ClimateGridRef } from '../../climate/wasm/index.ts';
import { evalBuilderRowTerms, type RingContext } from '../../context/ring-context.ts';
import { evalRimScale, sampleCoarse } from '../../terrain/layers.ts';
import { type EcologyFoodWeb, HABITAT_ID } from '../food-web.ts';
import { ECOLOGY_MAX_SPECIES } from '../layout.ts';
import { isOneillOptionBWindowAtS } from '../profiles.ts';
import { ECOLOGY_INIT_KERNEL_WASM_B64 } from './bytes.ts';

const GRADIENTS = 256;
const MAX_ROWS = 256;
const MAX_RAIN_CELLS = 1024 * 25;
const CHUNK_CELLS = 2048;

// Keep aligned with context/ring-context.ts `MAX_SAFE_BUILDER_UNORM`.
const MAX_SAFE_BUILDER_UNORM = 1e15;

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

// `atob`-free strict base64 decoder into a standalone ArrayBuffer-backed Uint8Array.
const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) lut[alpha.charCodeAt(i)] = i;
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const buf = new ArrayBuffer(outLen);
  const out = new Uint8Array(buf);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2)] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3)] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) out[p++] = (n >>> 16) & 0xff;
    if (p < outLen) out[p++] = (n >>> 8) & 0xff;
    if (p < outLen) out[p++] = n & 0xff;
  }
  return out;
}

interface EcologyInitKernelExports {
  mem: WebAssembly.Memory;
  prepareRows(rows: number, ns: number, nu: number): void;
  prepInitChunk(
    startCol: number,
    colCount: number,
    totalCols: number,
    rows: number,
    ns: number,
    builderPeriodS: number,
    builderSeaOffset: number,
    firstPeriodX: number,
    seaLevelTempC: number,
    waterLevelM: number,
    useRingV1: number,
  ): void;
  finishInitChunk(
    colCount: number,
    rows: number,
    spCount: number,
    waterLevelM: number,
    prodScale: number,
  ): void;
}

interface EcologyInitWasmRuntime {
  readonly exports: EcologyInitKernelExports;
  readonly octStart: Int32Array;
  readonly spOptTemp: Float64Array;
  readonly spTempDenom: Float64Array;
  readonly spOptWetQ16: Float64Array;
  readonly spHabId: Uint8Array;
  readonly rowUNorm: Float64Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly rowSnowCool: Float64Array;
  readonly memRain: Float32Array;
  readonly chunkGlass: Uint8Array;
  readonly chunkHeight: Float64Array;
  readonly chunkExpArg: Float64Array;
  readonly outBaseTemp: Int16Array;
  readonly outBaseWet: Uint16Array;
  readonly outLandMask: Uint16Array;
  readonly outSuitability: Uint16Array;
  lastClimate: ClimateGridRef | null;
  lastRainArray: Float32Array | null;
}

const ECOLOGY_INIT_IDLE_RELEASE_MS = 250;

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: EcologyInitWasmRuntime | null = null;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let wasmUnavailable = false;
let forceFallback = false;
const rowScratch = { yB: 0, bands: 0 };

function clearIdleReleaseTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the ecology-init WASM instance while keeping the compiled Module cached. */
export function disposeEcologyInitWasmInstance(): void {
  clearIdleReleaseTimer();
  runtime = null;
}

function scheduleIdleRelease(): void {
  clearIdleReleaseTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    runtime = null;
  }, ECOLOGY_INIT_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

/** Returns compiled `ecology-init-kernel.wasm` bytes (`3,054 B <= 4,096 B`). */
export function getEcologyInitWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(ECOLOGY_INIT_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns `null` if unavailable. */
export function getEcologyInitWasmModule(): WebAssembly.Module | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getEcologyInitWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

export function isEcologyInitWasmAvailable(): boolean {
  return getEcologyInitWasmModule() !== null;
}

export function setForceEcologyInitWasmFallback(disabled: boolean): void {
  forceFallback = disabled;
}

function getRuntime(): EcologyInitWasmRuntime | null {
  if (forceFallback || wasmUnavailable) return null;
  if (runtime !== null) {
    scheduleIdleRelease();
    return runtime;
  }
  const mod = getEcologyInitWasmModule();
  if (!mod) return null;
  try {
    // Prime @arcward/detmath's live bindings before filling tables / dexp pass.
    dcos(0);
    dsin(0);
    dexp(0);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as EcologyInitKernelExports;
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
      octStart: new Int32Array(buffer, 4096, 8),
      spOptTemp: new Float64Array(buffer, 4128, ECOLOGY_MAX_SPECIES),
      spTempDenom: new Float64Array(buffer, 4384, ECOLOGY_MAX_SPECIES),
      spOptWetQ16: new Float64Array(buffer, 4640, ECOLOGY_MAX_SPECIES),
      spHabId: new Uint8Array(buffer, 4896, ECOLOGY_MAX_SPECIES),
      rowUNorm: new Float64Array(buffer, 5120, MAX_ROWS),
      rowYB: new Float64Array(buffer, 7168, MAX_ROWS),
      rowBands: new Float64Array(buffer, 9216, MAX_ROWS),
      rowRimScale: new Float64Array(buffer, 11264, MAX_ROWS),
      rowSnowCool: new Float64Array(buffer, 13312, MAX_ROWS),
      memRain: new Float32Array(buffer, 49152, MAX_RAIN_CELLS),
      chunkGlass: new Uint8Array(buffer, 151552, CHUNK_CELLS),
      chunkHeight: new Float64Array(buffer, 153600, CHUNK_CELLS),
      chunkExpArg: new Float64Array(buffer, 202752, CHUNK_CELLS),
      outBaseTemp: new Int16Array(buffer, 219136, CHUNK_CELLS),
      outBaseWet: new Uint16Array(buffer, 223232, CHUNK_CELLS),
      outLandMask: new Uint16Array(buffer, 227328, CHUNK_CELLS),
      outSuitability: new Uint16Array(buffer, 231424, CHUNK_CELLS * ECOLOGY_MAX_SPECIES),
      lastClimate: null,
      lastRainArray: null,
    };
    scheduleIdleRelease();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

export interface EcologyInitClimateView extends ClimateGridRef {
  readonly ns: number;
  readonly nu: number;
  readonly rain: Float32Array;
  readonly seaLevelTempC: number;
  readonly noiseSeed: number;
  readonly noiseOctaves: {
    readonly octaves: number;
    readonly lacunarity: 2;
    readonly gain: number;
    readonly firstPeriodX: number;
    readonly firstPeriodY: number;
  };
}

/**
 * Populates `baseTempC`, `baseWetnessQ16`, `landMaskQ16`, and `suitabilityQ16` across
 * `cols × rows` using `ecology-init-kernel.wasm`, preserving 0-ULP bit-exact parity
 * with the TypeScript initialization loop in `createEcologyGrid`.
 * Returns `true` on success or `false` to fall back transparently to pure TypeScript.
 */
export function fillEcologyGridCellsWasm(
  ctx: RingContext,
  climate: EcologyInitClimateView,
  foodWeb: EcologyFoodWeb,
  cols: number,
  rows: number,
  speciesCount: number,
  optBPairs: number,
  prodScale: number,
  useRingV1: boolean,
  outBaseTemp: Int16Array,
  outBaseWet: Uint16Array,
  outLandMask: Uint16Array,
  outSuitability: Uint16Array,
): boolean {
  const rt = getRuntime();
  if (!rt) return false;

  const { ns, nu, noiseOctaves } = climate;
  if (
    !Number.isSafeInteger(cols) ||
    cols <= 0 ||
    !Number.isInteger(rows) ||
    rows <= 0 ||
    rows > MAX_ROWS ||
    !Number.isInteger(speciesCount) ||
    speciesCount < 0 ||
    speciesCount > ECOLOGY_MAX_SPECIES ||
    !Number.isInteger(ns) ||
    !Number.isInteger(nu) ||
    ns <= 0 ||
    nu < 2 ||
    ns * nu > MAX_RAIN_CELLS ||
    climate.rain.length < ns * nu ||
    noiseOctaves.octaves !== 2 ||
    noiseOctaves.lacunarity !== 2 ||
    noiseOctaves.gain !== 0.5 ||
    noiseOctaves.firstPeriodY !== 0 ||
    !Number.isInteger(noiseOctaves.firstPeriodX) ||
    noiseOctaves.firstPeriodX <= 0 ||
    noiseOctaves.firstPeriodX > 0x3fff_ffff ||
    !Number.isFinite(climate.seaLevelTempC) ||
    !Number.isFinite(ctx.waterLevelM) ||
    !Number.isFinite(prodScale) ||
    outBaseTemp.length < cols * rows ||
    outBaseWet.length < cols * rows ||
    outLandMask.length < cols * rows ||
    outSuitability.length < cols * rows * speciesCount
  ) {
    return false;
  }

  let builderPeriodS = 4;
  let builderSeaOffset = 0;
  if (useRingV1) {
    const bo = ctx.builderOctaves;
    if (
      bo?.octaves !== 3 ||
      bo.lacunarity !== 2 ||
      bo.gain !== 0.5 ||
      bo.firstPeriodY !== 0 ||
      !Number.isInteger(ctx.builderPeriodS) ||
      ctx.builderPeriodS <= 0 ||
      ctx.builderPeriodS > 0x1fff_ffff ||
      !Number.isFinite(ctx.builderSkew) ||
      !Number.isFinite(ctx.builderBandPhase) ||
      !Number.isFinite(ctx.builderBandAmp) ||
      !Number.isFinite(ctx.builderSeaOffset)
    ) {
      return false;
    }
    builderPeriodS = ctx.builderPeriodS;
    builderSeaOffset = ctx.builderSeaOffset;
  }

  // Validate and populate row-invariant tables once per grid (`rows <= 256`).
  for (let row = 0; row < rows; row++) {
    const uNorm = ((row + 0.5) / rows) * 2 - 1;
    const uClamped = clamp(uNorm, -1, 1);
    const uAbs = uClamped < 0 ? -uClamped : uClamped;
    rt.rowUNorm[row] = uClamped;
    rt.rowSnowCool[row] = 4 * smoothstep(0.8, 1, uAbs);
    if (useRingV1) {
      evalBuilderRowTerms(
        ctx.builderSkew,
        ctx.builderBandPhase,
        ctx.builderBandAmp,
        uNorm,
        rowScratch,
      );
      if (Math.abs(rowScratch.yB) > MAX_SAFE_BUILDER_UNORM) return false;
      rt.rowYB[row] = rowScratch.yB;
      rt.rowBands[row] = rowScratch.bands;
      rt.rowRimScale[row] = evalRimScale(uAbs);
    } else {
      rt.rowYB[row] = 0;
    }
  }

  // Copy species parameters once per grid (`speciesCount <= 32`).
  for (let sp = 0; sp < speciesCount; sp++) {
    const entry = foodWeb.species[sp];
    if (!entry) return false;
    rt.spOptTemp[sp] = entry.optimalTempC;
    rt.spTempDenom[sp] = Math.max(4, entry.tempToleranceC * 1.5);
    rt.spOptWetQ16[sp] = entry.optimalWetnessQ16;
    rt.spHabId[sp] = HABITAT_ID[entry.habitat] ?? 0;
  }

  // Upload noise hash starts and climate rain grid (reusing when grid ref is unchanged).
  if (useRingV1) {
    rt.octStart[0] = octaveStartH0(ctx.builderSeed, 0);
    rt.octStart[1] = octaveStartH0(ctx.builderSeed, 1);
    rt.octStart[2] = octaveStartH0(ctx.builderSeed, 2);
  }
  rt.octStart[3] = octaveStartH0(climate.noiseSeed, 0);
  rt.octStart[4] = octaveStartH0(climate.noiseSeed, 1);

  if (rt.lastClimate !== climate || rt.lastRainArray !== climate.rain) {
    rt.memRain.set(climate.rain.subarray(0, ns * nu));
    rt.lastClimate = climate;
    rt.lastRainArray = climate.rain;
  }

  try {
    rt.exports.prepareRows(rows, ns, nu);
  } catch {
    return false;
  }

  const maxColsPerChunk = Math.max(1, Math.floor(CHUNK_CELLS / rows));
  const useRingV1Flag = useRingV1 ? 1 : 0;
  const circM = ctx.spec.circumferenceM;

  for (let startCol = 0; startCol < cols; startCol += maxColsPerChunk) {
    const colCount = Math.min(maxColsPerChunk, cols - startCol);
    const cellCountChunk = colCount * rows;
    const cellOffset = startCol * rows;

    for (let lc = 0; lc < colCount; lc++) {
      const col = startCol + lc;
      const sNorm = (col + 0.5) / cols;
      rt.chunkGlass[lc] =
        optBPairs > 0 && isOneillOptionBWindowAtS(ctx.spec, sNorm * circM, 0) ? 1 : 0;
      if (!useRingV1) {
        const base = lc * rows;
        for (let row = 0; row < rows; row++) {
          const uNorm = ((row + 0.5) / rows) * 2 - 1;
          const h = sampleCoarse(ctx, sNorm, uNorm).heightM;
          if (!Number.isFinite(h)) return false;
          rt.chunkHeight[base + row] = h;
        }
      }
    }

    try {
      rt.exports.prepInitChunk(
        startCol,
        colCount,
        cols,
        rows,
        ns,
        builderPeriodS,
        builderSeaOffset,
        noiseOctaves.firstPeriodX,
        climate.seaLevelTempC,
        ctx.waterLevelM,
        useRingV1Flag,
      );

      // Zero-import deterministic `dexp` pass using primed `@arcward/detmath` live binding.
      const expBuf = rt.chunkExpArg;
      for (let i = 0; i < cellCountChunk; i++) {
        expBuf[i] = dexp(expBuf[i] as number);
      }

      rt.exports.finishInitChunk(colCount, rows, speciesCount, ctx.waterLevelM, prodScale);
    } catch {
      return false;
    }

    outBaseTemp.set(rt.outBaseTemp.subarray(0, cellCountChunk), cellOffset);
    outBaseWet.set(rt.outBaseWet.subarray(0, cellCountChunk), cellOffset);
    outLandMask.set(rt.outLandMask.subarray(0, cellCountChunk), cellOffset);
    if (speciesCount > 0) {
      outSuitability.set(
        rt.outSuitability.subarray(0, cellCountChunk * speciesCount),
        cellOffset * speciesCount,
      );
    }
  }

  return true;
}
