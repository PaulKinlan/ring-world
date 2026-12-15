// Lazy synchronous WebAssembly runtime for `@arcward/worldgen` drainage-tree flood
// (`packages/worldgen/src/water/network/tree.ts`, #736).
//
// `flood-kernel.wasm` is strictly <= 4,096 bytes with zero imports and an `atob`-free
// `B64_LUT` base64 decoder so `new WebAssembly.Module(bytes)` compiles synchronously in
// Workers, AudioWorklet, browsers, and Node, while falling back cleanly to pure TS.
import { WATER_FLOOD_KERNEL_WASM_B64, WATER_GRID_KERNEL_WASM_B64 } from './bytes.ts';

export const WATER_FLOOD_WASM_MAX_BYTES = 4096;
const MAX_WASM_BYTES = 0x4000_0000;
const HEADER_SUMMARY_BYTES = 16;
const DIRS_OFFSET = 64;
const WORKSPACE_BASE = 128;

export interface FloodWasmExports {
  readonly mem: WebAssembly.Memory;
  solvePriorityFlood(
    nx: number,
    ny: number,
    n: number,
    tieSeed: number,
    provinceId: number,
    outCell: number,
    outHeightM: number,
    dirsPtr: number,
    flagsPtr: number,
    downPtr: number,
    groundPtr: number,
    levelPtr: number,
    lakeRawPtr: number,
    orderPtr: number,
    tiePtr: number,
    visitedPtr: number,
    keysPtr: number,
    idsPtr: number,
    lakeOutletPtr: number,
    basinsPtr: number,
  ): void;
  accumulateDischarge(
    orderLen: number,
    nx: number,
    n: number,
    maxQ: number,
    dirsPtr: number,
    orderPtr: number,
    downPtr: number,
    qPtr: number,
    qExtPtr: number,
    qPerPtr: number,
    areaPtr: number,
  ): void;
}

export interface GridWasmExports {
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

interface FloodWasmState {
  readonly exports: FloodWasmExports;
  lastBuffer: ArrayBuffer | null;
  i32: Int32Array;
  u8: Uint8Array;
  f64: Float64Array;
}

interface GridWasmState {
  readonly exports: GridWasmExports;
  lastBuffer: ArrayBuffer | null;
  i32: Int32Array;
  u8: Uint8Array;
  f32: Float32Array;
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

let cachedState: FloodWasmState | null | undefined;
let cachedGridState: GridWasmState | null | undefined;
let cachedByteLength = 0;
let forceDisabledForTest = false;

/** Forces pure-TypeScript fallback (`true`) or restores default WASM dispatch (`false`). */
export function setWaterFloodWasmDisabledForTest(disabled: boolean): void {
  forceDisabledForTest = disabled;
}

/** Clears cached WASM module/instance state for fallback/init tests. */
export function resetWaterFloodWasmForTest(): void {
  cachedState = undefined;
  cachedGridState = undefined;
  cachedByteLength = 0;
  forceDisabledForTest = false;
}

/** Returns byte length of the embedded `flood-kernel.wasm` binary. */
export function getWaterFloodWasmByteLength(): number {
  if (cachedByteLength === 0) {
    cachedByteLength = decodeWaterFloodWasmBase64(WATER_FLOOD_KERNEL_WASM_B64).byteLength;
  }
  return cachedByteLength;
}

function writeDirs(i32: Int32Array): void {
  // DOWN_DI = [1, 1, 0, -1, -1, -1, 0, 1]
  // DOWN_DJ = [0, 1, 1, 1, 0, -1, -1, -1]
  const base = DIRS_OFFSET >> 2;
  i32[base + 0] = 1;
  i32[base + 1] = 1;
  i32[base + 2] = 0;
  i32[base + 3] = -1;
  i32[base + 4] = -1;
  i32[base + 5] = -1;
  i32[base + 6] = 0;
  i32[base + 7] = 1;
  i32[base + 8] = 0;
  i32[base + 9] = 1;
  i32[base + 10] = 1;
  i32[base + 11] = 1;
  i32[base + 12] = 0;
  i32[base + 13] = -1;
  i32[base + 14] = -1;
  i32[base + 15] = -1;
}

function refreshViews(s: FloodWasmState): void {
  const buf = s.exports.mem.buffer;
  if (s.lastBuffer !== buf) {
    s.lastBuffer = buf;
    s.i32 = new Int32Array(buf);
    s.u8 = new Uint8Array(buf);
    s.f64 = new Float64Array(buf);
    writeDirs(s.i32);
  }
}

function refreshGridViews(s: GridWasmState): void {
  const buf = s.exports.mem.buffer;
  if (s.lastBuffer !== buf) {
    s.lastBuffer = buf;
    s.i32 = new Int32Array(buf);
    s.u8 = new Uint8Array(buf);
    s.f32 = new Float32Array(buf);
    s.f64 = new Float64Array(buf);
    writeDirs(s.i32);
  }
}

function ensureBytes(
  s: { exports: { mem: WebAssembly.Memory } },
  neededBytes: number,
  isGrid = false,
): boolean {
  if (
    !Number.isFinite(neededBytes) ||
    neededBytes < HEADER_SUMMARY_BYTES ||
    neededBytes > MAX_WASM_BYTES
  ) {
    return false;
  }
  const curBytes = s.exports.mem.buffer.byteLength;
  if (neededBytes > curBytes) {
    const pages = Math.ceil((neededBytes - curBytes) / 65_536);
    try {
      s.exports.mem.grow(pages);
    } catch {
      return false;
    }
  }
  if (isGrid) refreshGridViews(s as GridWasmState);
  else refreshViews(s as FloodWasmState);
  return s.exports.mem.buffer.byteLength >= neededBytes;
}

function getState(): FloodWasmState | null {
  if (forceDisabledForTest) return null;
  if (cachedState !== undefined) return cachedState;
  if (typeof WebAssembly !== 'object' || WebAssembly === null) {
    cachedState = null;
    return null;
  }
  try {
    const bytes = decodeWaterFloodWasmBase64(WATER_FLOOD_KERNEL_WASM_B64);
    cachedByteLength = bytes.byteLength;
    if (bytes.byteLength === 0 || bytes.byteLength > WATER_FLOOD_WASM_MAX_BYTES) {
      cachedState = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as FloodWasmExports;
    if (
      !exports.mem ||
      typeof exports.solvePriorityFlood !== 'function' ||
      typeof exports.accumulateDischarge !== 'function'
    ) {
      cachedState = null;
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength < WORKSPACE_BASE) {
      cachedState = null;
      return null;
    }
    const i32 = new Int32Array(buf);
    writeDirs(i32);
    cachedState = {
      exports,
      lastBuffer: buf,
      i32,
      u8: new Uint8Array(buf),
      f64: new Float64Array(buf),
    };
  } catch {
    cachedState = null;
  }
  return cachedState;
}

function getGridState(): GridWasmState | null {
  if (forceDisabledForTest) return null;
  if (cachedGridState !== undefined) return cachedGridState;
  if (typeof WebAssembly !== 'object' || WebAssembly === null) {
    cachedGridState = null;
    return null;
  }
  try {
    const bytes = decodeWaterFloodWasmBase64(WATER_GRID_KERNEL_WASM_B64);
    if (bytes.byteLength === 0 || bytes.byteLength > WATER_FLOOD_WASM_MAX_BYTES) {
      cachedGridState = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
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
    const i32 = new Int32Array(buf);
    cachedGridState = {
      exports,
      lastBuffer: buf,
      i32,
      u8: new Uint8Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
    };
  } catch {
    cachedGridState = null;
  }
  return cachedGridState;
}

/** True when synchronous `flood-kernel.wasm` & `grid-kernel.wasm` compiled successfully. */
export function isWaterFloodWasmReady(): boolean {
  return getState() !== null && getGridState() !== null;
}

function align8(x: number): number {
  return (x + 7) & ~7;
}

function align16(x: number): number {
  return (x + 15) & ~15;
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
  if (!ensureBytes(s, totalBytes, true)) return false;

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
  if (!ensureBytes(s, totalBytes, true)) return false;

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

export interface PriorityFloodWasmSummary {
  readonly orderLength: number;
  readonly terminal: boolean;
}

/**
 * Wasm-accelerated priority flood + closed-basin seeding matching `tree.ts` lines 522-595 bit-for-bit.
 */
export function solvePriorityFloodWasm(
  nx: number,
  ny: number,
  netSeed: number,
  provinceId: number,
  outCell: number,
  outHeightM: number,
  flags: Uint8Array,
  down: Uint8Array,
  ground: Float64Array,
  level: Float64Array,
  lakeRaw: Int32Array,
  order: Int32Array,
  lakeOutlet: number[],
  basins: { start: number; end: number; seed: number }[],
): PriorityFloodWasmSummary | null {
  const s = getState();
  const n = nx * ny;
  if (
    !s ||
    nx <= 0 ||
    ny <= 0 ||
    n <= 0 ||
    flags.length < n ||
    down.length < n ||
    ground.length < n ||
    level.length < n ||
    lakeRaw.length < n ||
    order.length < n
  ) {
    return null;
  }

  const groundPtr = WORKSPACE_BASE;
  const levelPtr = groundPtr + n * 8;
  const keysPtr = levelPtr + n * 8;
  const lakeRawPtr = keysPtr + n * 8;
  const orderPtr = lakeRawPtr + n * 4;
  const tiePtr = orderPtr + n * 4;
  const idsPtr = tiePtr + n * 4;
  const lakeOutletPtr = idsPtr + n * 4;
  const basinsPtr = lakeOutletPtr + n * 4;
  const flagsPtr = basinsPtr + n * 12;
  const downPtr = flagsPtr + n;
  const visitedPtr = downPtr + n;
  const totalBytes = align8(visitedPtr + n);
  if (!ensureBytes(s, totalBytes)) return null;

  s.f64.set(ground.subarray(0, n), groundPtr >> 3);
  s.u8.set(flags.subarray(0, n), flagsPtr);

  s.exports.solvePriorityFlood(
    nx | 0,
    ny | 0,
    n | 0,
    (netSeed ^ 0x7469_6521) | 0,
    provinceId | 0,
    outCell | 0,
    outHeightM,
    DIRS_OFFSET,
    flagsPtr,
    downPtr,
    groundPtr,
    levelPtr,
    lakeRawPtr,
    orderPtr,
    tiePtr,
    visitedPtr,
    keysPtr,
    idsPtr,
    lakeOutletPtr,
    basinsPtr,
  );

  const orderLength = s.i32[0] ?? 0;
  const lakeCount = s.i32[1] ?? 0;
  const basinCount = s.i32[2] ?? 0;
  const hasSea = (s.i32[3] ?? 0) !== 0;

  flags.set(s.u8.subarray(flagsPtr, flagsPtr + n));
  down.set(s.u8.subarray(downPtr, downPtr + n));
  level.set(s.f64.subarray(levelPtr >> 3, (levelPtr >> 3) + n));
  lakeRaw.set(s.i32.subarray(lakeRawPtr >> 2, (lakeRawPtr >> 2) + n));
  if (orderLength > 0) {
    order.set(s.i32.subarray(orderPtr >> 2, (orderPtr >> 2) + orderLength));
  }

  lakeOutlet.length = 0;
  const loBase = lakeOutletPtr >> 2;
  for (let i = 0; i < lakeCount; i++) {
    lakeOutlet.push(s.i32[loBase + i] ?? -1);
  }

  basins.length = 0;
  const bBase = basinsPtr >> 2;
  for (let i = 0; i < basinCount; i++) {
    const off = bBase + i * 3;
    basins.push({
      start: s.i32[off] ?? 0,
      end: s.i32[off + 1] ?? 0,
      seed: s.i32[off + 2] ?? -1,
    });
  }

  return { orderLength, terminal: !hasSea && outCell < 0 };
}

/**
 * Wasm-accelerated downstream discharge & area accumulation (`tree.ts` lines 646-654).
 */
export function accumulateDischargeWasm(
  orderLength: number,
  nx: number,
  n: number,
  order: Int32Array,
  down: Uint8Array,
  q: Float64Array,
  qExt: Float64Array,
  qPer: Float64Array,
  area: Int32Array,
  maxQ = 0,
): boolean {
  const s = getState();
  if (
    !s ||
    nx <= 0 ||
    n <= 0 ||
    orderLength < 0 ||
    orderLength > n ||
    order.length < orderLength ||
    down.length < n ||
    q.length < n ||
    qExt.length < n ||
    qPer.length < n ||
    area.length < n
  ) {
    return false;
  }
  const qPtr = WORKSPACE_BASE;
  const qExtPtr = qPtr + n * 8;
  const qPerPtr = qExtPtr + n * 8;
  const orderPtr = qPerPtr + n * 8;
  const areaPtr = orderPtr + n * 4;
  const downPtr = areaPtr + n * 4;
  const totalBytes = align8(downPtr + n);
  if (!ensureBytes(s, totalBytes)) return false;

  s.f64.set(q.subarray(0, n), qPtr >> 3);
  s.f64.set(qExt.subarray(0, n), qExtPtr >> 3);
  s.f64.set(qPer.subarray(0, n), qPerPtr >> 3);
  s.i32.set(order.subarray(0, orderLength), orderPtr >> 2);
  s.i32.set(area.subarray(0, n), areaPtr >> 2);
  s.u8.set(down.subarray(0, n), downPtr);

  s.exports.accumulateDischarge(
    orderLength | 0,
    nx | 0,
    n | 0,
    maxQ,
    DIRS_OFFSET,
    orderPtr,
    downPtr,
    qPtr,
    qExtPtr,
    qPerPtr,
    areaPtr,
  );

  q.set(s.f64.subarray(qPtr >> 3, (qPtr >> 3) + n));
  qExt.set(s.f64.subarray(qExtPtr >> 3, (qExtPtr >> 3) + n));
  qPer.set(s.f64.subarray(qPerPtr >> 3, (qPerPtr >> 3) + n));
  area.set(s.i32.subarray(areaPtr >> 2, (areaPtr >> 2) + n));
  return true;
}
