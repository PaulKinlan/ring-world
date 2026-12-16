// Lazy synchronous WebAssembly runtime for `@arcward/worldgen` water network
// (`packages/worldgen/src/water/network/{province,lakes}.ts`, #1502).
//
// `network-kernel.wasm` is strictly <= 4,096 bytes with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously on browser main threads,
// Web Workers, and Node, while falling back cleanly to pure TypeScript when
// runtime Wasm compilation is disabled (such as Cloudflare Workers).
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { WATER_NETWORK_KERNEL_WASM_B64 } from './bytes.ts';

export interface NetworkWasmExports {
  readonly mem: WebAssembly.Memory;
  nearestCell(seed: number, period: number, x: number, y: number): void;
  onlyPairNearest(
    seed: number,
    period: number,
    x: number,
    y: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): number;
  neighboursOf(seed: number, period: number, cellS: number, cellU: number, outPtr: number): number;
  solveTerminalBasin(
    size: number,
    target: number,
    minInflowM: number,
    orderPtr: number,
    posPtr: number,
    downPtr: number,
    levelPtr: number,
    prefMaxPtr: number,
    badPtr: number,
  ): number;
  filterFourConnected(
    nx: number,
    ny: number,
    wetCount: number,
    deepest: number,
    wetPtr: number,
    tagPtr: number,
    queuePtr: number,
  ): number;
  scanLakeEdges(
    nx: number,
    ny: number,
    lakeIdxPtr: number,
    targetIndex: number,
    edgesPtr: number,
  ): number;
}

interface NetworkWasmState {
  readonly exports: NetworkWasmExports;
  lastBuffer: ArrayBuffer | null;
  i32: Int32Array;
  u16: Uint16Array;
  u8: Uint8Array;
  f64: Float64Array;
}

const NEIGHBOURS_SCRATCH_BYTES = 16;
const WORKSPACE_BASE = 128;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedState: NetworkWasmState | null | undefined;

const idleController = createWasmIdleController(() => {
  cachedState = undefined;
});

/** Drops the live water network WASM instance and linear memory while keeping the compiled module. */
export function disposeWaterNetworkWasmInstance(): void {
  idleController.dispose();
}

/** Test helper returning true when the water network WASM instance is currently live. */
export function hasWaterNetworkWasmInstanceForTests(): boolean {
  return cachedState !== undefined && cachedState !== null;
}

function refreshViews(s: NetworkWasmState): void {
  const buf = s.exports.mem.buffer;
  if (s.lastBuffer !== buf) {
    s.lastBuffer = buf;
    s.i32 = new Int32Array(buf);
    s.u16 = new Uint16Array(buf);
    s.u8 = new Uint8Array(buf);
    s.f64 = new Float64Array(buf);
  }
}

const MAX_WASM_BYTES = 0x4000_0000;

function ensureBytes(s: NetworkWasmState, neededBytes: number): boolean {
  if (!Number.isFinite(neededBytes) || neededBytes < 0 || neededBytes > MAX_WASM_BYTES) {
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
  refreshViews(s);
  return s.exports.mem.buffer.byteLength >= neededBytes;
}

function getState(): NetworkWasmState | null {
  if (cachedState !== undefined) {
    if (cachedState !== null) idleController.touch();
    return cachedState;
  }
  try {
    if (cachedModule === null) {
      cachedModule = new WebAssembly.Module(decodeBase64(WATER_NETWORK_KERNEL_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as NetworkWasmExports;
    const buf = exports.mem.buffer;
    cachedState = {
      exports,
      lastBuffer: buf,
      i32: new Int32Array(buf),
      u16: new Uint16Array(buf),
      u8: new Uint8Array(buf),
      f64: new Float64Array(buf),
    };
    idleController.touch();
  } catch {
    cachedState = null;
  }
  return cachedState;
}

/** True when synchronous `network-kernel.wasm` compiled successfully in this runtime. */
export function isWaterNetworkWasmReady(): boolean {
  return getState() !== null;
}

function align8(n: number): number {
  return Math.ceil(n / 8) * 8;
}

/** Wasm-accelerated 3x3 Voronoi cell search matching `province.ts` `nearestCell` bit-for-bit. */
export function nearestCellWasm(
  seed: number,
  period: number,
  x: number,
  y: number,
  out: { cx: number; cy: number; d2: number },
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e8 || Math.abs(y) > 1e8) {
    return false;
  }
  const s = getState();
  if (!s) return false;
  refreshViews(s);
  s.exports.nearestCell(seed | 0, period | 0, x, y);
  out.cx = s.i32[0] as number;
  out.cy = s.i32[1] as number;
  out.d2 = s.f64[1] as number;
  return true;
}

/** Wasm-accelerated 3x3 pair dominance probe matching `province.ts` `onlyPairNearest`. */
export function onlyPairNearestWasm(
  seed: number,
  period: number,
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e8 || Math.abs(y) > 1e8) {
    return null;
  }
  const s = getState();
  if (!s) return null;
  return (
    s.exports.onlyPairNearest(seed | 0, period | 0, x, y, ax | 0, ay | 0, bx | 0, by | 0) !== 0
  );
}

/** Wasm-accelerated Gabriel border neighbour query matching `province.ts` `neighboursOf`. */
export function neighboursOfWasm(
  seed: number,
  period: number,
  cellS: number,
  cellU: number,
): number[] | null {
  const s = getState();
  if (!s) return null;
  refreshViews(s);
  const count = s.exports.neighboursOf(
    seed | 0,
    period | 0,
    cellS | 0,
    cellU | 0,
    NEIGHBOURS_SCRATCH_BYTES,
  );
  const baseIdx = NEIGHBOURS_SCRATCH_BYTES >> 2;
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    out[i] = s.i32[baseIdx + i] as number;
  }
  return out;
}

export interface TerminalBasinInput {
  readonly start: number;
  readonly end: number;
  readonly seed: number;
}

/** Wasm-accelerated closed-basin terminal lake loop matching `lakes.ts` `terminalLakes`. */
export function terminalLakesWasm(
  n: number,
  cellArea: number,
  evap: number,
  minInflowM: number,
  secondsPerYear: number,
  basins: readonly TerminalBasinInput[],
  order: Int32Array,
  level: Float64Array,
  q: Float64Array,
  downFn: (idx: number) => number,
  lakeRaw: Int32Array,
  lakeOutlet: number[],
  closedLakes: Set<number>,
): boolean {
  const s = getState();
  if (
    !s ||
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    level.length < n ||
    lakeRaw.length < n ||
    !Number.isFinite(evap) ||
    !(evap > 0) ||
    !Number.isFinite(cellArea) ||
    !(cellArea > 0)
  ) {
    return false;
  }
  let maxBasin = 0;
  for (let i = 0; i < basins.length; i++) {
    const b = basins[i];
    if (b) {
      if (
        !Number.isSafeInteger(b.start) ||
        !Number.isSafeInteger(b.end) ||
        b.start < 0 ||
        b.end > order.length ||
        b.seed < 0 ||
        b.seed >= q.length
      ) {
        return false;
      }
      const sz = b.end - b.start;
      if (sz > maxBasin) maxBasin = sz;
    }
  }
  if (maxBasin <= 0) return true;

  const posPtr = WORKSPACE_BASE;
  const downPtr = align8(posPtr + n * 4);
  const levelPtr = align8(downPtr + n * 4);
  const orderPtr = align8(levelPtr + n * 8);
  const prefMaxPtr = align8(orderPtr + maxBasin * 4);
  const badPtr = align8(prefMaxPtr + maxBasin * 8);
  const endBytes = align8(badPtr + (maxBasin + 2) * 4);
  if (!ensureBytes(s, endBytes)) return false;

  const posIdx = posPtr >> 2;
  const downIdx = downPtr >> 2;
  const levelIdx = levelPtr >> 3;
  const orderIdx = orderPtr >> 2;
  const prefMaxIdx = prefMaxPtr >> 3;

  s.i32.fill(-1, posIdx, posIdx + n);
  for (let i = 0; i < n; i++) {
    s.i32[downIdx + i] = downFn(i);
  }
  s.f64.set(level.subarray(0, n), levelIdx);

  for (let bi = 0; bi < basins.length; bi++) {
    const basin = basins[bi];
    if (!basin) continue;
    const size = basin.end - basin.start;
    if (size <= 0) continue;
    const qIn = q[basin.seed] as number;
    let target = Math.round((qIn * secondsPerYear) / evap / cellArea);
    target = Math.min(Math.max(target, 1), size);

    for (let t = 0; t < size; t++) {
      s.i32[orderIdx + t] = order[basin.start + t] as number;
    }

    const k = s.exports.solveTerminalBasin(
      size,
      target,
      minInflowM,
      orderPtr,
      posPtr,
      downPtr,
      levelPtr,
      prefMaxPtr,
      badPtr,
    );
    const lakeLevel = s.f64[prefMaxIdx + k - 1] as number;
    const id = lakeOutlet.length;
    lakeOutlet.push(-1);
    closedLakes.add(id);
    for (let t = 0; t < k; t++) {
      const c = order[basin.start + t] as number;
      level[c] = lakeLevel;
      s.f64[levelIdx + c] = lakeLevel;
      lakeRaw[c] = id;
    }
  }
  return true;
}

/** Wasm-accelerated zero-alloc 4-connected filter matching `lakes.ts` `keepFourConnected`. */
export function keepFourConnectedWasm(
  nx: number,
  ny: number,
  wet: number[],
  deepest: number,
): boolean {
  const s = getState();
  if (!s || !Number.isSafeInteger(nx) || !Number.isSafeInteger(ny) || nx <= 0 || ny <= 0) {
    return false;
  }
  const n = nx * ny;
  if (!Number.isSafeInteger(n)) return false;
  const wetCount = wet.length;
  if (wetCount <= 1) return true;

  const tagPtr = WORKSPACE_BASE;
  const wetPtr = align8(tagPtr + n);
  const queuePtr = align8(wetPtr + wetCount * 4);
  const endBytes = align8(queuePtr + wetCount * 4);
  if (!ensureBytes(s, endBytes)) return false;

  // `filterFourConnected` clears every touched tag cell before returning.
  // Clear `tagPtr` slice defensively in case prior unrelated calls wrote over WORKSPACE_BASE.
  s.u8.fill(0, tagPtr, tagPtr + n);
  const wetIdx = wetPtr >> 2;
  for (let i = 0; i < wetCount; i++) {
    const wi = wet[i] as number;
    if (!Number.isInteger(wi) || wi < 0 || wi >= n) return false;
    s.i32[wetIdx + i] = wi;
  }
  const kept = s.exports.filterFourConnected(nx, ny, wetCount, deepest, wetPtr, tagPtr, queuePtr);
  for (let i = 0; i < kept; i++) {
    wet[i] = s.i32[wetIdx + i] as number;
  }
  wet.length = kept;
  return true;
}

/** Reusable Wasm workspace for scanning lake boundaries without allocating Maps or closures. */
export interface LakeOutlineScratch {
  markLake(wet: readonly number[], index: number): void;
  extractOutline(
    nx: number,
    ny: number,
    index: number,
    cellM: number,
    cellCount: number,
  ): Float32Array;
}

let cachedOut0 = new Int32Array(0);
let cachedOut1 = new Int32Array(0);
let cachedTouched = new Int32Array(0);
const sharedLoopBuf: number[] = [];
const sharedPtsBuf: number[] = [];

/** Creates a reusable boundary-extraction workspace for `finishLakes`. Returns null if Wasm unavailable. */
export function createLakeOutlineScratch(
  nx: number,
  ny: number,
  lakeIndex: Uint16Array,
): LakeOutlineScratch | null {
  const s = getState();
  if (!s || !Number.isSafeInteger(nx) || !Number.isSafeInteger(ny) || nx <= 0 || ny <= 0) {
    return null;
  }
  const n = nx * ny;
  const vertCount = (nx + 1) * (ny + 1);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(vertCount) || lakeIndex.length < n) {
    return null;
  }
  const vw = nx + 1;

  const lakeIdxPtr = WORKSPACE_BASE;
  const edgesPtr = align8(lakeIdxPtr + n * 2);
  const neededInit = align8(edgesPtr + (4 * n + 8) * 8);
  if (!ensureBytes(s, neededInit)) return null;

  if (cachedOut0.length < vertCount) {
    cachedOut0 = new Int32Array(vertCount).fill(-1);
    cachedOut1 = new Int32Array(vertCount).fill(-1);
  }
  if (cachedTouched.length < n * 4) {
    cachedTouched = new Int32Array(n * 4);
  }

  const out0 = cachedOut0;
  const out1 = cachedOut1;
  const touchedVerts = cachedTouched;
  const loopBuf = sharedLoopBuf;
  const ptsBuf = sharedPtsBuf;

  s.u16.set(lakeIndex.subarray(0, n), lakeIdxPtr >> 1);

  return {
    markLake(wet: readonly number[], index: number): void {
      idleController.touch();
      refreshViews(s);
      const base = lakeIdxPtr >> 1;
      for (let i = 0; i < wet.length; i++) {
        const wi = wet[i] as number;
        if (wi >= 0 && wi < n) s.u16[base + wi] = index;
      }
    },
    extractOutline(
      lxNx: number,
      lxNy: number,
      targetIndex: number,
      cellM: number,
      cellCount: number,
    ): Float32Array {
      idleController.touch();
      const safeCells = Number.isSafeInteger(cellCount) && cellCount >= 0 ? cellCount : n;
      const maxEdgesBytes = align8(edgesPtr + (4 * safeCells + 8) * 8);
      if (!ensureBytes(s, maxEdgesBytes)) return new Float32Array(0);

      const edgeCount = s.exports.scanLakeEdges(lxNx, lxNy, lakeIdxPtr, targetIndex, edgesPtr);
      const edgeBase = edgesPtr >> 2;

      let touchedLen = 0;
      for (let e = 0; e < edgeCount; e++) {
        const a = s.i32[edgeBase + e * 2] as number;
        const b = s.i32[edgeBase + e * 2 + 1] as number;
        if ((out0[a] as number) < 0) {
          out0[a] = b;
          touchedVerts[touchedLen++] = a;
        } else {
          out1[a] = b;
        }
      }

      const starts = touchedVerts.subarray(0, touchedLen).sort();
      let best: number[] = [];
      let bestArea = -1;

      for (let si = 0; si < starts.length; si++) {
        const s0 = starts[si] as number;
        let v = out0[s0] as number;
        if (v < 0) continue;
        out0[s0] = out1[s0] as number;
        out1[s0] = -1;

        loopBuf.length = 0;
        loopBuf.push(s0);
        let guard = 4 * n + 8;
        while (v !== s0 && guard-- > 0) {
          loopBuf.push(v);
          const nextV = out0[v] as number;
          if (nextV < 0) break;
          out0[v] = out1[v] as number;
          out1[v] = -1;
          v = nextV;
        }

        let area = 0;
        const lLen = loopBuf.length;
        for (let t = 0; t < lLen; t++) {
          const a = loopBuf[t] as number;
          const c = loopBuf[(t + 1) % lLen] as number;
          area += (a % vw) * Math.floor(c / vw) - (c % vw) * Math.floor(a / vw);
        }
        if (area > bestArea) {
          bestArea = area;
          best = loopBuf.slice();
        }
      }

      // Reset touched vertices (already popped to -1 unless loop aborted early).
      for (let si = 0; si < touchedLen; si++) {
        const tv = touchedVerts[si] as number;
        out0[tv] = -1;
        out1[tv] = -1;
      }

      ptsBuf.length = 0;
      const m = best.length;
      for (let t = 0; t < m; t++) {
        const p = best[(t + m - 1) % m] as number;
        const c = best[t] as number;
        const q = best[(t + 1) % m] as number;
        const ax = (c % vw) - (p % vw);
        const ay = Math.floor(c / vw) - Math.floor(p / vw);
        const bx = (q % vw) - (c % vw);
        const by = Math.floor(q / vw) - Math.floor(c / vw);
        if (ax * by - ay * bx === 0) continue;
        ptsBuf.push((c % vw) * cellM, Math.floor(c / vw) * cellM);
      }
      return new Float32Array(ptsBuf);
    },
  };
}
