// Lazy synchronous WebAssembly runtime for `@arcward/worldgen` drainage-tree flood
// (`packages/worldgen/src/water/network/tree.ts`, #736).
//
// `flood-kernel.wasm` is strictly <= 4,096 bytes with zero imports and an `atob`-free
// `B64_LUT` base64 decoder shared with `grid.ts` so `new WebAssembly.Module(bytes)` compiles
// synchronously in Workers, AudioWorklet, browsers, and Node, while falling back cleanly to pure TS.
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { WATER_FLOOD_KERNEL_WASM_B64 } from './bytes.ts';
import {
  align8,
  decodeWaterFloodWasmBase64,
  getGridState,
  growWasmMemory,
  isWaterFloodWasmDisabled,
  resetGridWasmForTest,
  WATER_FLOOD_WASM_MAX_BYTES,
  WORKSPACE_BASE,
} from './grid.ts';

export {
  applyRouteNoiseWasm,
  decodeWaterFloodWasmBase64,
  disposeWaterGridWasmInstance,
  fillProvinceMaskWasm,
  hasWaterGridWasmInstanceForTests,
  setWaterFloodWasmDisabledForTest,
  WATER_FLOOD_WASM_MAX_BYTES,
} from './grid.ts';

const DIRS_OFFSET = 64;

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

interface FloodWasmState {
  readonly exports: FloodWasmExports;
  lastBuffer: ArrayBuffer | null;
  i32: Int32Array;
  u8: Uint8Array;
  f64: Float64Array;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedState: FloodWasmState | null | undefined;
let cachedByteLength = 0;

const idleController = createWasmIdleController(() => {
  cachedState = undefined;
});

/** Drops the live water flood WASM instance and linear memory while keeping the compiled module. */
export function disposeWaterFloodWasmInstance(): void {
  idleController.dispose();
}

/** Test helper returning true when the water flood WASM instance is currently live. */
export function hasWaterFloodWasmInstanceForTests(): boolean {
  return cachedState !== undefined && cachedState !== null;
}

/** Clears cached WASM module/instance state for fallback/init tests. */
export function resetWaterFloodWasmForTest(): void {
  idleController.clear();
  cachedModule = null;
  cachedState = undefined;
  cachedByteLength = 0;
  resetGridWasmForTest();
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

function ensureBytes(s: FloodWasmState, neededBytes: number): boolean {
  if (!growWasmMemory(s.exports.mem, neededBytes)) return false;
  refreshViews(s);
  return true;
}

function getState(): FloodWasmState | null {
  if (isWaterFloodWasmDisabled()) return null;
  if (cachedState !== undefined) {
    if (cachedState !== null) idleController.touch();
    return cachedState;
  }
  if (typeof WebAssembly !== 'object' || WebAssembly === null) {
    cachedState = null;
    return null;
  }
  try {
    let mod = cachedModule;
    if (mod === null) {
      const bytes = decodeWaterFloodWasmBase64(WATER_FLOOD_KERNEL_WASM_B64);
      cachedByteLength = bytes.byteLength;
      if (bytes.byteLength === 0 || bytes.byteLength > WATER_FLOOD_WASM_MAX_BYTES) {
        cachedState = null;
        return null;
      }
      mod = new WebAssembly.Module(bytes);
      cachedModule = mod;
    }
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
    idleController.touch();
  } catch {
    cachedState = null;
  }
  return cachedState;
}

/** True when synchronous `flood-kernel.wasm` & `grid-kernel.wasm` compiled successfully. */
export function isWaterFloodWasmReady(): boolean {
  return getState() !== null && getGridState() !== null;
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
