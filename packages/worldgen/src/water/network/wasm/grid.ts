// Lazy synchronous WebAssembly runtime for province Voronoi mask & routing noise prep
// (`packages/worldgen/src/water/network/tree.ts`, #6401).
//
// `grid-kernel.wasm` is strictly <= 4,096 bytes with zero imports and shared base64 decode
// + linear memory helpers reused by `flood.ts`.
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { WATER_GRID_KERNEL_WASM_B64 } from './bytes.ts';

export const WATER_FLOOD_WASM_MAX_BYTES = 4096;
export const WORKSPACE_BASE = 128;
const HEADER_SUMMARY_BYTES = 16;
const MAX_WASM_BYTES = 0x4000_0000;

interface GridWasmExports {
  readonly mem: WebAssembly.Memory;
  fillProvinceMask(
    nx: number,
    ny: number,
    originS: number,
    originU: number,
    cellM: number,
    half: number,
    Ls: number,
    Lu: number,
    selfIdx: number,
    sxPtr: number,
    syPtr: number,
    flagsPtr: number,
    colXPtr: number,
  ): void;
  applyRouteNoise(
    nx: number,
    ny: number,
    originU: number,
    cellM: number,
    half: number,
    netSeed: number,
    routeSeed: number,
    period: number,
    step: number,
    amp: number,
    colSwPtr: number,
    colGiPtr: number,
    flagsPtr: number,
    groundPtr: number,
    colIx0Ptr: number,
    colIx1Ptr: number,
    colSxPtr: number,
  ): void;
}

interface GridWasmState {
  readonly exports: GridWasmExports;
  lastBuffer: ArrayBuffer | null;
  i32: Int32Array;
  u8: Uint8Array;
  f64: Float64Array;
}

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

/** Pure-JS `atob`-free base64 decoder safe in Workers and minimal JS hosts. */
export function decodeWaterFloodWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let pad = 0;
  if (b64.endsWith('==')) pad = 2;
  else if (b64.endsWith('=')) pad = 1;
  const len = (b64.length >> 2) * 3 - pad;
  const out = new Uint8Array(new ArrayBuffer(Math.max(0, len)));
  let o = 0;
  for (let i = 0; i + 3 < b64.length; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < len) out[o++] = (n >>> 16) & 0xff;
    if (o < len) out[o++] = (n >>> 8) & 0xff;
    if (o < len) out[o++] = n & 0xff;
  }
  return out;
}

export function align8(x: number): number {
  return (x + 7) & ~7;
}

export function align16(x: number): number {
  return (x + 15) & ~15;
}

let cachedGridModule: WebAssembly.Module | null = null;
let cachedGridState: GridWasmState | null | undefined;
let forceDisabledForTest = false;

const gridIdleController = createWasmIdleController(() => {
  cachedGridState = undefined;
});

/** Drops the live water grid WASM instance and linear memory while keeping the compiled module. */
export function disposeWaterGridWasmInstance(): void {
  gridIdleController.dispose();
}

/** Test helper returning true when the water grid WASM instance is currently live. */
export function hasWaterGridWasmInstanceForTests(): boolean {
  return cachedGridState !== undefined && cachedGridState !== null;
}

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setWaterFloodWasmDisabledForTest(disabled: boolean): void {
  forceDisabledForTest = disabled;
}

export function isWaterFloodWasmDisabled(): boolean {
  return forceDisabledForTest;
}

export function resetGridWasmForTest(): void {
  gridIdleController.clear();
  cachedGridModule = null;
  cachedGridState = undefined;
  forceDisabledForTest = false;
}

export function growWasmMemory(mem: WebAssembly.Memory, neededBytes: number): boolean {
  if (
    !Number.isFinite(neededBytes) ||
    neededBytes < HEADER_SUMMARY_BYTES ||
    neededBytes > MAX_WASM_BYTES
  ) {
    return false;
  }
  const curBytes = mem.buffer.byteLength;
  if (neededBytes > curBytes) {
    const pages = Math.ceil((neededBytes - curBytes) / 65_536);
    try {
      mem.grow(pages);
    } catch {
      return false;
    }
  }
  return mem.buffer.byteLength >= neededBytes;
}

function ensureGridBytes(s: GridWasmState, neededBytes: number): boolean {
  if (!growWasmMemory(s.exports.mem, neededBytes)) return false;
  const buf = s.exports.mem.buffer;
  if (s.lastBuffer !== buf) {
    s.lastBuffer = buf;
    s.i32 = new Int32Array(buf);
    s.u8 = new Uint8Array(buf);
    s.f64 = new Float64Array(buf);
  }
  return true;
}

export function getGridState(): GridWasmState | null {
  if (forceDisabledForTest) return null;
  if (cachedGridState !== undefined) {
    if (cachedGridState !== null) gridIdleController.touch();
    return cachedGridState;
  }
  if (typeof WebAssembly !== 'object' || WebAssembly === null) {
    cachedGridState = null;
    return null;
  }
  try {
    let mod = cachedGridModule;
    if (mod === null) {
      const bytes = decodeWaterFloodWasmBase64(WATER_GRID_KERNEL_WASM_B64);
      if (bytes.byteLength === 0 || bytes.byteLength > WATER_FLOOD_WASM_MAX_BYTES) {
        cachedGridState = null;
        return null;
      }
      mod = new WebAssembly.Module(bytes);
      cachedGridModule = mod;
    }
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as GridWasmExports;
    if (
      !exports.mem ||
      typeof exports.fillProvinceMask !== 'function' ||
      typeof exports.applyRouteNoise !== 'function'
    ) {
      cachedGridState = null;
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength < WORKSPACE_BASE) {
      cachedGridState = null;
      return null;
    }
    cachedGridState = {
      exports,
      lastBuffer: buf,
      i32: new Int32Array(buf),
      u8: new Uint8Array(buf),
      f64: new Float64Array(buf),
    };
    gridIdleController.touch();
  } catch {
    cachedGridState = null;
  }
  return cachedGridState;
}

/**
 * Wasm-accelerated 5x5 Voronoi province membership mask matching `tree.ts` bit-for-bit.
 */
export function fillProvinceMaskWasm(
  nx: number,
  ny: number,
  originS: number,
  originU: number,
  cellM: number,
  half: number,
  Ls: number,
  Lu: number,
  selfIdx: number,
  sx: Float64Array,
  sy: Float64Array,
  flags: Uint8Array,
): boolean {
  const s = getGridState();
  if (
    !s ||
    nx <= 0 ||
    ny <= 0 ||
    selfIdx < 0 ||
    selfIdx >= 25 ||
    flags.length < nx * ny ||
    sx.length < 25 ||
    sy.length < 25
  ) {
    return false;
  }
  const n = nx * ny;
  const sxPtr = WORKSPACE_BASE;
  const syPtr = sxPtr + 25 * 8;
  // grid-kernel.wat reserves 960 bytes at syPtr + 200 for sorted Voronoi sites & row ddy^2 scratch.
  const colXPtr = align16(syPtr + 25 * 8 + 960);
  const flagsPtr = align8(colXPtr + nx * 8);
  const totalBytes = align8(flagsPtr + n);
  if (!ensureGridBytes(s, totalBytes)) return false;

  s.f64.set(sx.subarray(0, 25), sxPtr >> 3);
  s.f64.set(sy.subarray(0, 25), syPtr >> 3);

  s.exports.fillProvinceMask(
    nx | 0,
    ny | 0,
    originS,
    originU,
    cellM,
    half,
    Ls,
    Lu,
    selfIdx | 0,
    sxPtr,
    syPtr,
    flagsPtr,
    colXPtr,
  );
  flags.set(s.u8.subarray(flagsPtr, flagsPtr + n));
  return true;
}

/**
 * Wasm-accelerated sub-metre jitter, smooth routing noise, and `CELL_SEA` marking matching
 * `tree.ts` bit-for-bit.
 */
export function applyRouteNoiseWasm(
  nx: number,
  ny: number,
  originU: number,
  cellM: number,
  half: number,
  netSeed: number,
  routeSeed: number,
  period: number,
  step: number,
  amp: number,
  colSw: Float64Array,
  colGi: Int32Array,
  flags: Uint8Array,
  ground: Float64Array,
): boolean {
  const s = getGridState();
  if (
    !s ||
    nx <= 0 ||
    ny <= 0 ||
    period < 1 ||
    period > 0x7fff_ffff ||
    !(step > 0) ||
    !Number.isFinite(step) ||
    !Number.isFinite(amp) ||
    !Number.isFinite(half) ||
    Math.abs(half / step) >= 2e9 ||
    Math.abs(half / 512) >= 2e9 ||
    colSw.length < nx ||
    colGi.length < nx ||
    flags.length < nx * ny ||
    ground.length < nx * ny
  ) {
    return false;
  }
  const n = nx * ny;
  const colSwPtr = WORKSPACE_BASE;
  const colGiPtr = align8(colSwPtr + nx * 8);
  const colIx0Ptr = align8(colGiPtr + nx * 4);
  const colIx1Ptr = align8(colIx0Ptr + nx * 4);
  const colSxPtr = align8(colIx1Ptr + nx * 4);
  const flagsPtr = align8(colSxPtr + nx * 8);
  const groundPtr = align8(flagsPtr + n);
  const totalBytes = align8(groundPtr + n * 8);
  if (!ensureGridBytes(s, totalBytes)) return false;

  s.f64.set(colSw.subarray(0, nx), colSwPtr >> 3);
  s.i32.set(colGi.subarray(0, nx), colGiPtr >> 2);
  s.u8.set(flags.subarray(0, n), flagsPtr);
  s.f64.set(ground.subarray(0, n), groundPtr >> 3);

  s.exports.applyRouteNoise(
    nx | 0,
    ny | 0,
    originU,
    cellM,
    half,
    netSeed | 0,
    routeSeed | 0,
    period | 0,
    step,
    amp,
    colSwPtr,
    colGiPtr,
    flagsPtr,
    groundPtr,
    colIx0Ptr,
    colIx1Ptr,
    colSxPtr,
  );

  flags.set(s.u8.subarray(flagsPtr, flagsPtr + n));
  ground.set(s.f64.subarray(groundPtr >> 3, (groundPtr >> 3) + n));
  return true;
}
