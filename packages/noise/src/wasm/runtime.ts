// Lazy synchronous WebAssembly runtime for @arcward/noise (#1093).
// Both compiled modules (`noise-fractal.wasm` and `noise-tile.wasm`) are strictly <= 4,096 bytes
// so `new WebAssembly.Module(bytes)` compiles synchronously on browser main threads, Web Workers,
// and Node without making the public API async.
//
// In environments that forbid dynamic `new WebAssembly.Module(bytes)` (such as Cloudflare
// `workerd` in `apps/collector` or strict CSP), initialisation catches the error once and every
// entry point falls back seamlessly to the bit-identical TypeScript reference (`fbm2` / `ridged2`).

import { fbm2, type Octaves, ridged2, validateOctaves } from '../fractal.ts';
import { GX, GY } from '../lattice.ts';
import { FRACTAL_WASM_B64, TILE_WASM_B64 } from './bytes.ts';

/** Compiled WebAssembly modules for structured-clone sharing across workers via `postMessage`. */
export interface NoiseWasmModules {
  readonly fractal: WebAssembly.Module;
  readonly tile: WebAssembly.Module;
}

interface NoiseFractalExports {
  mem: WebAssembly.Memory;
  hash_lane: WebAssembly.ExportValue;
  to_i32_slow: WebAssembly.ExportValue;
  wrap: WebAssembly.ExportValue;
  setup_octaves: WebAssembly.ExportValue;
  eval_fractal(
    seed32: number,
    x: number,
    y: number,
    octaves: number,
    gain: number,
    firstPx: number,
    firstPy: number,
    start: number,
    end: number,
    ridged: number,
  ): number;
  eval_batch(
    seed32: number,
    xPtr: number,
    yPtr: number,
    outPtr: number,
    n: number,
    octaves: number,
    gain: number,
    firstPx: number,
    firstPy: number,
    start: number,
    end: number,
    ridged: number,
  ): void;
}

interface NoiseTileExports {
  fill_tile(
    seed32: number,
    x0: number,
    y0: number,
    dx: number,
    dy: number,
    ixOff: number,
    iyOff: number,
    width: number,
    height: number,
    octaves: number,
    gain: number,
    firstPx: number,
    firstPy: number,
    start: number,
    end: number,
    outPtr: number,
    ridged: number,
  ): void;
}

// Shared linear memory scratch layout matching packages/noise/wasm/noise-{fractal,tile}.wat:
//   [0      ..   4096): GXY[256] interleaved (f64 gx, f64 gy)
//   [40960  ..  73728): bufX   (4096 f64s) / tile col tables
//   [73728  .. 106496): bufY   (4096 f64s)
//   [106496 .. 172032): bufOut (8192 f64s)
const BATCH_CHUNK = 4096;
const TILE_OUT_CAP = 8192;
const TILE_STRIP_MAX = 256;
const PTR_X = 40960;
const PTR_Y = 73728;
const PTR_OUT = 106496;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let fractalBytes: Uint8Array<ArrayBuffer> | null = null;
let tileBytes: Uint8Array<ArrayBuffer> | null = null;
let fractalModule: WebAssembly.Module | null = null;
let tileModule: WebAssembly.Module | null = null;
let fractalExports: NoiseFractalExports | null = null;
let tileExports: NoiseTileExports | null = null;
let wasmUnavailable = false;
let forceFallback = false;

interface ScratchViews {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly out: Float64Array;
}
let cachedViews: ScratchViews | null = null;

/** Decoded bytes of `noise-fractal.wasm` (strictly <= 4,096 bytes). */
export function getNoiseFractalWasmBytes(): Uint8Array<ArrayBuffer> {
  if (fractalBytes === null) fractalBytes = decodeBase64(FRACTAL_WASM_B64);
  return fractalBytes;
}

/** Decoded bytes of `noise-tile.wasm` (strictly <= 4,096 bytes). */
export function getNoiseTileWasmBytes(): Uint8Array<ArrayBuffer> {
  if (tileBytes === null) tileBytes = decodeBase64(TILE_WASM_B64);
  return tileBytes;
}

function compileModule(bytes: Uint8Array<ArrayBuffer>): WebAssembly.Module | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    wasmUnavailable = true;
    return null;
  }
  try {
    return new WebAssembly.Module(bytes);
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/**
 * Compiles and returns both `@arcward/noise` WebAssembly modules (or `null` if the host
 * runtime disallows synchronous dynamic WebAssembly compilation, e.g. `workerd`).
 * Pass across workers via `postMessage` and install via `seedNoiseWasmModules`.
 */
export function getNoiseWasmModules(): NoiseWasmModules | null {
  if (forceFallback || wasmUnavailable) return null;
  if (fractalModule === null) {
    fractalModule = compileModule(getNoiseFractalWasmBytes());
    if (fractalModule === null) return null;
  }
  if (tileModule === null) {
    tileModule = compileModule(getNoiseTileWasmBytes());
    if (tileModule === null) return null;
  }
  return { fractal: fractalModule, tile: tileModule };
}

type ExportSpec = readonly [name: string, kind: WebAssembly.ImportExportKind];
type ImportSpec = readonly [module: string, name: string, kind: WebAssembly.ImportExportKind];

const FRACTAL_EXPORTS: readonly ExportSpec[] = [
  ['mem', 'memory'],
  ['hash_lane', 'function'],
  ['to_i32_slow', 'function'],
  ['wrap', 'function'],
  ['setup_octaves', 'function'],
  ['eval_fractal', 'function'],
  ['eval_batch', 'function'],
];

const TILE_IMPORTS: readonly ImportSpec[] = [
  ['base', 'mem', 'memory'],
  ['base', 'hash_lane', 'function'],
  ['base', 'to_i32_slow', 'function'],
  ['base', 'wrap', 'function'],
  ['base', 'setup_octaves', 'function'],
];

const TILE_EXPORTS: readonly ExportSpec[] = [['fill_tile', 'function']];

function matchesModuleSignature(
  mod: unknown,
  requiredExports: readonly ExportSpec[],
  allowedImports: readonly ImportSpec[] = [],
): mod is WebAssembly.Module {
  if (!(mod instanceof WebAssembly.Module)) return false;
  try {
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== allowedImports.length) return false;
    for (const imp of imports) {
      if (
        !allowedImports.some(([m, n, k]) => imp.module === m && imp.name === n && imp.kind === k)
      ) {
        return false;
      }
    }
    const exports = WebAssembly.Module.exports(mod);
    for (const [name, kind] of requiredExports) {
      if (!exports.some((e) => e.name === name && e.kind === kind)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Installs pre-compiled WebAssembly modules (typically received via structured clone from
 * another thread) for any module slot not yet compiled in this realm. Foreign modules that
 * do not match the expected import/export signature are ignored so they cannot poison lazy
 * compilation.
 */
export function seedNoiseWasmModules(modules: Partial<NoiseWasmModules>): void {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return;
  if (fractalModule === null && matchesModuleSignature(modules.fractal, FRACTAL_EXPORTS)) {
    fractalModule = modules.fractal;
    wasmUnavailable = false;
  }
  if (tileModule === null && matchesModuleSignature(modules.tile, TILE_EXPORTS, TILE_IMPORTS)) {
    tileModule = modules.tile;
    wasmUnavailable = false;
  }
}

function getFractalExports(): NoiseFractalExports | null {
  if (forceFallback || wasmUnavailable) return null;
  if (fractalExports !== null) return fractalExports;
  if (fractalModule === null) {
    fractalModule = compileModule(getNoiseFractalWasmBytes());
    if (fractalModule === null) return null;
  }
  try {
    const exports = new WebAssembly.Instance(fractalModule)
      .exports as unknown as NoiseFractalExports;
    const gxy = new Float64Array(exports.mem.buffer, 0, 512);
    for (let i = 0; i < 256; i++) {
      gxy[i * 2] = GX[i] as number;
      gxy[i * 2 + 1] = GY[i] as number;
    }
    fractalExports = exports;
    return exports;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getTileExports(): { fractal: NoiseFractalExports; tile: NoiseTileExports } | null {
  const fractal = getFractalExports();
  if (fractal === null) return null;
  if (tileExports !== null) return { fractal, tile: tileExports };
  if (tileModule === null) {
    tileModule = compileModule(getNoiseTileWasmBytes());
    if (tileModule === null) return null;
  }
  try {
    tileExports = new WebAssembly.Instance(tileModule, {
      base: {
        mem: fractal.mem,
        hash_lane: fractal.hash_lane,
        to_i32_slow: fractal.to_i32_slow,
        wrap: fractal.wrap,
        setup_octaves: fractal.setup_octaves,
      },
    }).exports as unknown as NoiseTileExports;
    return { fractal, tile: tileExports };
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getViews(exports: NoiseFractalExports): ScratchViews {
  const { buffer } = exports.mem;
  if (cachedViews === null || cachedViews.x.buffer !== buffer) {
    cachedViews = {
      x: new Float64Array(buffer, PTR_X, BATCH_CHUNK),
      y: new Float64Array(buffer, PTR_Y, BATCH_CHUNK),
      out: new Float64Array(buffer, PTR_OUT, TILE_OUT_CAP),
    };
  }
  return cachedViews;
}

const TWO_64 = 0x1_0000_0000 * 0x1_0000_0000;

function canRunPeriodsInWasm(o: Octaves, octaveEnd: number): boolean {
  const maxScale = octaveEnd > 0 ? (1 << (octaveEnd - 1)) >>> 0 : 1;
  return o.firstPeriodX * maxScale < TWO_64 && o.firstPeriodY * maxScale < TWO_64;
}

/** Returns `true` when the hand-written WAT/WASM fractal & tile kernels are active. */
export function isNoiseWasmAvailable(): boolean {
  return getTileExports() !== null;
}

/**
 * Internal test hook to simulate runtimes where dynamic `WebAssembly.Module` is unavailable
 * (such as Cloudflare `workerd`). Not exported from `@arcward/noise` public entry.
 */
export function setNoiseWasmFallbackForTest(enabled: boolean): void {
  forceFallback = enabled;
}

/**
 * Scalar WebAssembly `fbm2`, bit-identical to `fbm2` in `fractal.ts`, falling back to
 * TypeScript automatically if dynamic WebAssembly is unavailable.
 */
export function fbm2Wasm(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  octaveStart = 0,
  octaveEnd?: number,
): number {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  validateOctaves(o, octaveStart, end);
  const exports = canRunPeriodsInWasm(o, end) ? getFractalExports() : null;
  if (exports === null) {
    return fbm2(seed32, x, y, o, octaveStart, end);
  }
  try {
    return exports.eval_fractal(
      seed32 | 0,
      x,
      y,
      o.octaves,
      o.gain,
      o.firstPeriodX,
      o.firstPeriodY,
      octaveStart,
      end,
      0,
    );
  } catch {
    return fbm2(seed32, x, y, o, octaveStart, end);
  }
}

/**
 * Scalar WebAssembly `ridged2`, bit-identical to `ridged2` in `fractal.ts`, falling back to
 * TypeScript automatically if dynamic WebAssembly is unavailable.
 */
export function ridged2Wasm(
  seed32: number,
  x: number,
  y: number,
  o: Octaves,
  octaveStart = 0,
  octaveEnd?: number,
): number {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  validateOctaves(o, octaveStart, end);
  const exports = canRunPeriodsInWasm(o, end) ? getFractalExports() : null;
  if (exports === null) {
    return ridged2(seed32, x, y, o, octaveStart, end);
  }
  try {
    return exports.eval_fractal(
      seed32 | 0,
      x,
      y,
      o.octaves,
      o.gain,
      o.firstPeriodX,
      o.firstPeriodY,
      octaveStart,
      end,
      1,
    );
  } catch {
    return ridged2(seed32, x, y, o, octaveStart, end);
  }
}

function validateTileArgs(width: number, height: number, out?: Float64Array): number {
  if (!Number.isSafeInteger(width) || width < 0) {
    throw new RangeError(`invalid tile width ${width} (must be integer >= 0)`);
  }
  if (!Number.isSafeInteger(height) || height < 0) {
    throw new RangeError(`invalid tile height ${height} (must be integer >= 0)`);
  }
  const total = width * height;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError(`tile size ${width}x${height} exceeds safe integer limit`);
  }
  if (out !== undefined) {
    if (!(out instanceof Float64Array)) {
      throw new RangeError('output buffer must be a Float64Array');
    }
    if (out.length < total) {
      throw new RangeError(`output buffer length ${out.length} < tile size ${total}`);
    }
  }
  return total;
}

function fillTileTs(
  ridged: boolean,
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  out: Float64Array,
  octaveStart: number,
  octaveEnd: number,
): Float64Array {
  const fn = ridged ? ridged2 : fbm2;
  let idx = 0;
  for (let iy = 0; iy < height; iy++) {
    const y = y0 + iy * dy;
    for (let ix = 0; ix < width; ix++) {
      out[idx++] = fn(seed32, x0 + ix * dx, y, o, octaveStart, octaveEnd);
    }
  }
  return out;
}

function fillTileCore(
  ridged: boolean,
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  outArg: Float64Array | undefined,
  octaveStart: number,
  octaveEnd: number,
): Float64Array {
  validateOctaves(o, octaveStart, octaveEnd);
  const total = validateTileArgs(width, height, outArg);
  const out = outArg ?? new Float64Array(total);
  if (total === 0) return out;

  const rt = canRunPeriodsInWasm(o, octaveEnd) ? getTileExports() : null;
  if (rt === null) {
    return fillTileTs(
      ridged,
      seed32,
      x0,
      y0,
      dx,
      dy,
      width,
      height,
      o,
      out,
      octaveStart,
      octaveEnd,
    );
  }

  const views = getViews(rt.fractal);
  const ridgedFlag = ridged ? 1 : 0;
  const seed = seed32 | 0;

  try {
    // Single WASM call fast path: covers all standard tiles up to 256x256 within 8,192 samples (incl. 65x65).
    if (width <= TILE_STRIP_MAX && height <= TILE_STRIP_MAX && total <= TILE_OUT_CAP) {
      rt.tile.fill_tile(
        seed,
        x0,
        y0,
        dx,
        dy,
        0,
        0,
        width,
        height,
        o.octaves,
        o.gain,
        o.firstPeriodX,
        o.firstPeriodY,
        octaveStart,
        octaveEnd,
        PTR_OUT,
        ridgedFlag,
      );
      out.set(views.out.subarray(0, total), 0);
      return out;
    }

    if (width <= TILE_STRIP_MAX) {
      const rowsPerChunk = Math.min(TILE_STRIP_MAX, Math.floor(TILE_OUT_CAP / width));
      for (let row = 0; row < height; row += rowsPerChunk) {
        const h = Math.min(rowsPerChunk, height - row);
        rt.tile.fill_tile(
          seed,
          x0,
          y0,
          dx,
          dy,
          0,
          row,
          width,
          h,
          o.octaves,
          o.gain,
          o.firstPeriodX,
          o.firstPeriodY,
          octaveStart,
          octaveEnd,
          PTR_OUT,
          ridgedFlag,
        );
        out.set(views.out.subarray(0, h * width), row * width);
      }
      return out;
    }

    // Wide tiles (width > 256): sweep 256-column blocks preserving exact coordinates and row coherence.
    const rowsPerChunk = Math.min(TILE_STRIP_MAX, Math.floor(TILE_OUT_CAP / TILE_STRIP_MAX));
    for (let row = 0; row < height; row += rowsPerChunk) {
      const h = Math.min(rowsPerChunk, height - row);
      for (let col = 0; col < width; col += TILE_STRIP_MAX) {
        const w = Math.min(TILE_STRIP_MAX, width - col);
        rt.tile.fill_tile(
          seed,
          x0,
          y0,
          dx,
          dy,
          col,
          row,
          w,
          h,
          o.octaves,
          o.gain,
          o.firstPeriodX,
          o.firstPeriodY,
          octaveStart,
          octaveEnd,
          PTR_OUT,
          ridgedFlag,
        );
        for (let iy = 0; iy < h; iy++) {
          out.set(views.out.subarray(iy * w, (iy + 1) * w), (row + iy) * width + col);
        }
      }
    }
    return out;
  } catch {
    return fillTileTs(
      ridged,
      seed32,
      x0,
      y0,
      dx,
      dy,
      width,
      height,
      o,
      out,
      octaveStart,
      octaveEnd,
    );
  }
}

/**
 * Fills a row-major `width × height` regular grid with `fbm2(seed32, x0 + ix * dx, y0 + iy * dy, o, octaveStart, octaveEnd)`.
 * Uses the SIMD octave-outer, row-coherent WAT/WASM kernel (single call for tiles up to 8,192
 * samples, including 65×65 terrain tiles), bit-identical to `fbm2`, with automatic TS fallback.
 */
export function fbm2Tile(
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return fillTileCore(false, seed32, x0, y0, dx, dy, width, height, o, out, octaveStart, end);
}

/**
 * Fills a row-major `width × height` regular grid with `ridged2(seed32, x0 + ix * dx, y0 + iy * dy, o, octaveStart, octaveEnd)`.
 * Uses the SIMD octave-outer, row-coherent WAT/WASM kernel, bit-identical to `ridged2`, with TS fallback.
 */
export function ridged2Tile(
  seed32: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  width: number,
  height: number,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return fillTileCore(true, seed32, x0, y0, dx, dy, width, height, o, out, octaveStart, end);
}

function overlapsForward(src: Float64Array, dst: Float64Array, chunkSize: number): boolean {
  if (src.buffer !== dst.buffer || src.length <= chunkSize) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function evalBatchTs(
  ridged: boolean,
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  out: Float64Array,
  octaveStart: number,
  octaveEnd: number,
): Float64Array {
  const fn = ridged ? ridged2 : fbm2;
  const safeX = overlapsForward(xs, out, 1) ? new Float64Array(xs) : xs;
  const safeY = overlapsForward(ys, out, 1) ? new Float64Array(ys) : ys;
  const nTotal = xs.length;
  for (let i = 0; i < nTotal; i++) {
    out[i] = fn(seed32, safeX[i] as number, safeY[i] as number, o, octaveStart, octaveEnd);
  }
  return out;
}

function evalBatchCore(
  ridged: boolean,
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  outArg: Float64Array | undefined,
  octaveStart: number,
  octaveEnd: number,
): Float64Array {
  validateOctaves(o, octaveStart, octaveEnd);
  if (!(xs instanceof Float64Array) || !(ys instanceof Float64Array)) {
    throw new RangeError('noise batch inputs must be Float64Arrays');
  }
  if (xs.length !== ys.length) {
    throw new RangeError(`input buffer lengths differ (${xs.length} !== ${ys.length})`);
  }
  const nTotal = xs.length;
  if (outArg !== undefined) {
    if (!(outArg instanceof Float64Array)) {
      throw new RangeError('output buffer must be a Float64Array');
    }
    if (outArg.length < nTotal) {
      throw new RangeError(`output buffer length ${outArg.length} < input length ${nTotal}`);
    }
  }
  const out = outArg ?? new Float64Array(nTotal);
  if (nTotal === 0) return out;

  const exports = canRunPeriodsInWasm(o, octaveEnd) ? getFractalExports() : null;
  if (exports === null) {
    return evalBatchTs(ridged, seed32, xs, ys, o, out, octaveStart, octaveEnd);
  }

  const views = getViews(exports);
  const ridgedFlag = ridged ? 1 : 0;
  const seed = seed32 | 0;
  const safeX = overlapsForward(xs, out, BATCH_CHUNK) ? new Float64Array(xs) : xs;
  const safeY = overlapsForward(ys, out, BATCH_CHUNK) ? new Float64Array(ys) : ys;

  try {
    for (let offset = 0; offset < nTotal; offset += BATCH_CHUNK) {
      const n = Math.min(BATCH_CHUNK, nTotal - offset);
      views.x.set(safeX.subarray(offset, offset + n));
      views.y.set(safeY.subarray(offset, offset + n));
      exports.eval_batch(
        seed,
        PTR_X,
        PTR_Y,
        PTR_OUT,
        n,
        o.octaves,
        o.gain,
        o.firstPeriodX,
        o.firstPeriodY,
        octaveStart,
        octaveEnd,
        ridgedFlag,
      );
      out.set(views.out.subarray(0, n), offset);
    }
    return out;
  } catch {
    return evalBatchTs(ridged, seed32, safeX, safeY, o, out, octaveStart, octaveEnd);
  }
}

/**
 * Evaluates `fbm2(seed32, xs[i], ys[i], o, octaveStart, octaveEnd)` across arbitrary coordinates
 * inside WebAssembly linear memory, bit-identical to `fbm2`, with automatic TypeScript fallback.
 */
export function fbm2Batch(
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return evalBatchCore(false, seed32, xs, ys, o, out, octaveStart, end);
}

/**
 * Evaluates `ridged2(seed32, xs[i], ys[i], o, octaveStart, octaveEnd)` across arbitrary coordinates
 * inside WebAssembly linear memory, bit-identical to `ridged2`, with automatic TypeScript fallback.
 */
export function ridged2Batch(
  seed32: number,
  xs: Float64Array,
  ys: Float64Array,
  o: Octaves,
  out?: Float64Array,
  octaveStart = 0,
  octaveEnd?: number,
): Float64Array {
  const end = octaveEnd ?? (o && typeof o === 'object' ? o.octaves : Number.NaN);
  return evalBatchCore(true, seed32, xs, ys, o, out, octaveStart, end);
}
