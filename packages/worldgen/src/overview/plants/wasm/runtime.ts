// Lazy synchronous Fixed-Width SIMD WebAssembly runtime for @arcward/worldgen overview
// plant-cover blending (issues #1415, #6707).
//
// `plants-kernel.wasm` is strictly <= 4,096 bytes with zero external imports and zero Relaxed SIMD
// so `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers, and Node.
// Environments that disallow dynamic Wasm compilation fall back transparently to pure TS.
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { OVERVIEW_PLANTS_KERNEL_WASM_B64 } from './bytes.ts';

const MEM_BASE_DYNAMIC = 1280;
const ACTIVE_VECS_OFFSET_F64 = 128 >>> 3; // 16
const MAX_WASM_ACTIVE = 32;
const MAX_WASM_BYTES = 256 * 65_536; // Matches `(memory (export "mem") 2 256)` = 16 MiB max.
const OVERVIEW_PLANTS_IDLE_RELEASE_MS = 250;
const TARGET_CHUNK_TEXELS = 65_536; // ~256 KiB per row buffer -> stays L2-resident and bounds RAM.

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface PlantsKernelExports {
  mem: WebAssembly.Memory;
  fillStripRow(
    curPtr: number,
    cols: number,
    rows: number,
    spCount: number,
    r: number,
    activeCount: number,
    dstPtr: number,
  ): void;
  blendRowStrip(bufAPtr: number, bufBPtr: number, outPtr: number, len4: number, ty: number): void;
  buildColLut(
    width: number,
    cols: number,
    colP0Ptr: number,
    colP1Ptr: number,
    colTxPtr: number,
  ): void;
  applyPlantsRow(
    stripPtr: number,
    colP0Ptr: number,
    colP1Ptr: number,
    colTxPtr: number,
    baseHeightsPtr: number,
    baseAlbedoPtr: number,
    targetAlbedoPtr: number,
    width: number,
    waterLevelM: number,
    maxBlend: number,
    halfSat: number,
  ): number;
}

interface PlantsKernelRuntime {
  readonly exports: PlantsKernelExports;
  buffer: ArrayBuffer;
  u8: Uint8Array;
  u16: Uint16Array;
  u32: Uint32Array;
  f32: Float32Array;
  f64: Float64Array;
  lutWidth: number;
  lutCols: number;
  lutP0Ptr: number;
  lutP1Ptr: number;
  lutTxPtr: number;
}

function bindViews(exports: PlantsKernelExports): PlantsKernelRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    buffer,
    u8: new Uint8Array(buffer),
    u16: new Uint16Array(buffer),
    u32: new Uint32Array(buffer),
    f32: new Float32Array(buffer),
    f64: new Float64Array(buffer),
    lutWidth: -1,
    lutCols: -1,
    lutP0Ptr: -1,
    lutP1Ptr: -1,
    lutTxPtr: -1,
  };
}

function refreshViewsIfGrown(rt: PlantsKernelRuntime): void {
  const { buffer } = rt.exports.mem;
  if (rt.buffer === buffer) return;
  rt.buffer = buffer;
  rt.u8 = new Uint8Array(buffer);
  rt.u16 = new Uint16Array(buffer);
  rt.u32 = new Uint32Array(buffer);
  rt.f32 = new Float32Array(buffer);
  rt.f64 = new Float64Array(buffer);
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: PlantsKernelRuntime | null = null;
let wasmUnavailable = false;
let usedSinceIdleTick = false;

const idleController = createWasmIdleController(() => {
  if (usedSinceIdleTick) {
    usedSinceIdleTick = false;
    idleController.touch();
    return;
  }
  runtime = null;
}, OVERVIEW_PLANTS_IDLE_RELEASE_MS);

/** Releases the overview-plants WASM instance while keeping the compiled Module cached. */
export function disposeOverviewPlantsWasmInstance(): void {
  usedSinceIdleTick = false;
  idleController.dispose();
}

/** Returns the raw compiled `plants-kernel.wasm` bytes (<= 4,096 bytes). */
export function getOverviewPlantsKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(OVERVIEW_PLANTS_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getOverviewPlantsKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getOverviewPlantsKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled overview plants kernel module transferred across workers. */
export function seedOverviewPlantsKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

function getRuntime(): PlantsKernelRuntime | null {
  if (runtime !== null) {
    usedSinceIdleTick = true;
    return runtime;
  }
  if (wasmUnavailable) return null;
  const mod = getOverviewPlantsKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as PlantsKernelExports;
    runtime = bindViews(exports);
    usedSinceIdleTick = false;
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT overview plants kernel is available in this runtime. */
export function isOverviewPlantsWasmAvailable(): boolean {
  return getOverviewPlantsKernelWasmModule() !== null;
}

function align16(n: number): number {
  return Math.ceil(n / 16) * 16;
}

/**
 * Executes `applyOverviewPlants` vertical strip blending and horizontal texel albedo
 * blending inside bounded Fixed-Width SIMD Wasm linear memory, matching pure TS bit-for-bit.
 * Returns `-1` when Wasm is unavailable, `0` when handled with no changed bytes,
 * or `1` when handled and at least one byte in `targetAlbedo` changed.
 */
export function applyOverviewPlantsWasm(
  cur: Uint16Array,
  cols: number,
  rows: number,
  speciesCount: number,
  activeSlots: Uint16Array,
  activeGain: Float64Array,
  activeWR: Float64Array,
  activeWG: Float64Array,
  activeWB: Float64Array,
  activeCount: number,
  baseHeights: Float32Array,
  baseAlbedo: Uint8Array,
  targetAlbedo: Uint8Array,
  width: number,
  height: number,
  r0: number,
  yStart: number,
  yEnd: number,
  waterLevelM: number,
  maxBlend: number,
  halfSat: number,
  fillStrip: (
    cur: Uint16Array,
    cols: number,
    rows: number,
    speciesCount: number,
    r: number,
    activeSlots: Uint16Array,
    activeGain: Float64Array,
    activeWR: Float64Array,
    activeWG: Float64Array,
    activeWB: Float64Array,
    activeCount: number,
    dst: Float64Array,
  ) => void,
): -1 | 0 | 1 {
  const rt = getRuntime();
  if (rt === null) return -1;
  if (
    !Number.isSafeInteger(cols) ||
    cols <= 0 ||
    !Number.isSafeInteger(rows) ||
    rows <= 0 ||
    !Number.isSafeInteger(speciesCount) ||
    speciesCount <= 0 ||
    !Number.isSafeInteger(activeCount) ||
    activeCount < 0 ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    !Number.isSafeInteger(height) ||
    height <= 0 ||
    !Number.isSafeInteger(r0) ||
    !Number.isSafeInteger(yStart) ||
    !Number.isSafeInteger(yEnd) ||
    r0 < 0 ||
    yStart < r0 ||
    yEnd < yStart ||
    yEnd > height ||
    !Number.isFinite(waterLevelM) ||
    !Number.isFinite(maxBlend) ||
    !Number.isFinite(halfSat) ||
    halfSat <= 0
  ) {
    return -1;
  }
  const bandRows = yEnd - yStart;
  if (bandRows === 0) return 0;

  const len4 = cols * 4;
  const stripBytes = len4 * 8;
  const sameTarget = baseAlbedo === targetAlbedo;
  const bandTexels = bandRows * width;
  const bandStartIdx = (yStart - r0) * width;
  const rowU8Bytes = width * 4;
  const curElems = cols * rows * speciesCount;
  if (
    !Number.isSafeInteger(curElems) ||
    !Number.isSafeInteger(bandStartIdx + bandTexels) ||
    !cur ||
    cur.length < curElems ||
    !activeSlots ||
    activeSlots.length < activeCount ||
    !activeGain ||
    activeGain.length < activeCount ||
    !activeWR ||
    activeWR.length < activeCount ||
    !activeWG ||
    activeWG.length < activeCount ||
    !activeWB ||
    activeWB.length < activeCount ||
    !baseHeights ||
    baseHeights.length < bandStartIdx + bandTexels ||
    !baseAlbedo ||
    baseAlbedo.length < (bandStartIdx + bandTexels) * 4 ||
    !targetAlbedo ||
    targetAlbedo.length < (bandStartIdx + bandTexels) * 4
  ) {
    return -1;
  }

  refreshViewsIfGrown(rt);

  const chunkRows = Math.min(bandRows, Math.max(1, Math.floor(TARGET_CHUNK_TEXELS / width)));
  const chunkU8Bytes = chunkRows * rowU8Bytes;

  const colP0Ptr = MEM_BASE_DYNAMIC;
  const colP1Ptr = align16(colP0Ptr + width * 4);
  const colTxPtr = align16(colP1Ptr + width * 4);
  const bufAPtr0 = align16(colTxPtr + width * 8);
  const bufBPtr0 = bufAPtr0 + stripBytes;
  const blendPtr = bufBPtr0 + stripBytes;
  const heightsPtr = align16(blendPtr + stripBytes);
  const basePtr = align16(heightsPtr + chunkU8Bytes + 16);
  const targetPtr = sameTarget ? basePtr : align16(basePtr + chunkU8Bytes + 16);
  const curPtr = align16(targetPtr + chunkU8Bytes + 16);

  if (!Number.isSafeInteger(curPtr) || curPtr > MAX_WASM_BYTES) {
    return -1;
  }
  const curBytes = curElems * 2;
  const useWasmStrip =
    activeCount <= MAX_WASM_ACTIVE &&
    bandRows >= 4 &&
    Number.isSafeInteger(curPtr + curBytes) &&
    curPtr + curBytes <= MAX_WASM_BYTES;
  const totalBytes = useWasmStrip ? curPtr + curBytes : curPtr;
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_WASM_BYTES) {
    return -1;
  }

  if (totalBytes > rt.buffer.byteLength) {
    const pagesNeeded = Math.ceil((totalBytes - rt.buffer.byteLength) / 65_536);
    try {
      rt.exports.mem.grow(pagesNeeded);
    } catch {
      return -1;
    }
    refreshViewsIfGrown(rt);
  }

  const { fillStripRow, blendRowStrip, buildColLut, applyPlantsRow } = rt.exports;

  if (
    rt.lutWidth !== width ||
    rt.lutCols !== cols ||
    rt.lutP0Ptr !== colP0Ptr ||
    rt.lutP1Ptr !== colP1Ptr ||
    rt.lutTxPtr !== colTxPtr
  ) {
    buildColLut(width, cols, colP0Ptr, colP1Ptr, colTxPtr);
    rt.lutWidth = width;
    rt.lutCols = cols;
    rt.lutP0Ptr = colP0Ptr;
    rt.lutP1Ptr = colP1Ptr;
    rt.lutTxPtr = colTxPtr;
  }

  if (useWasmStrip) {
    const u32 = rt.u32;
    const f64 = rt.f64;
    for (let a = 0; a < activeCount; a++) {
      u32[a] = (activeSlots[a] as number) << 1;
      const vOff = ACTIVE_VECS_OFFSET_F64 + (a << 2);
      f64[vOff] = activeGain[a] as number;
      f64[vOff + 1] = activeWR[a] as number;
      f64[vOff + 2] = activeWG[a] as number;
      f64[vOff + 3] = activeWB[a] as number;
    }
    rt.u16.set(cur.subarray(0, curElems), curPtr >>> 1);
  }

  const u8 = rt.u8;
  const f32 = rt.f32;
  let ptrA = bufAPtr0;
  let ptrB = bufBPtr0;
  let viewA = rt.f64.subarray(ptrA >>> 3, (ptrA >>> 3) + len4);
  let viewB = rt.f64.subarray(ptrB >>> 3, (ptrB >>> 3) + len4);
  let cachedRowA = -1;
  let cachedRowB = -1;
  let changed: 0 | 1 = 0;

  try {
    for (let cy = yStart; cy < yEnd; cy += chunkRows) {
      const cyEnd = Math.min(yEnd, cy + chunkRows);
      const cRows = cyEnd - cy;
      const cTexels = cRows * width;
      const cStartIdx = (cy - r0) * width;
      const cByteStart = cStartIdx * 4;
      const cU8Bytes = cTexels * 4;

      f32.set(baseHeights.subarray(cStartIdx, cStartIdx + cTexels), heightsPtr >>> 2);
      u8.set(baseAlbedo.subarray(cByteStart, cByteStart + cU8Bytes), basePtr);
      if (!sameTarget) {
        u8.set(targetAlbedo.subarray(cByteStart, cByteStart + cU8Bytes), targetPtr);
      }

      let chunkChanged: 0 | 1 = 0;
      for (let y = cy; y < cyEnd; y++) {
        const uNorm = ((y + 0.5) / height) * 2 - 1;
        const uClamp = uNorm < -1 ? -1 : Math.min(uNorm, 1);
        const fy = (uClamp + 1) * 0.5 * rows - 0.5;
        let er0: number;
        let er1: number;
        let ty: number;
        if (fy <= 0) {
          er0 = 0;
          er1 = 0;
          ty = 0;
        } else if (fy >= rows - 1) {
          er0 = rows - 1;
          er1 = rows - 1;
          ty = 0;
        } else {
          er0 = Math.floor(fy);
          er1 = er0 + 1;
          ty = fy - er0;
        }

        if (er0 !== cachedRowA) {
          if (er0 === cachedRowB) {
            const tmpPtr = ptrA;
            ptrA = ptrB;
            ptrB = tmpPtr;
            const tmpView = viewA;
            viewA = viewB;
            viewB = tmpView;
            cachedRowB = cachedRowA;
            cachedRowA = er0;
          } else {
            if (useWasmStrip) {
              fillStripRow(curPtr, cols, rows, speciesCount, er0, activeCount, ptrA);
            } else {
              fillStrip(
                cur,
                cols,
                rows,
                speciesCount,
                er0,
                activeSlots,
                activeGain,
                activeWR,
                activeWG,
                activeWB,
                activeCount,
                viewA,
              );
            }
            cachedRowA = er0;
          }
        }
        if (er1 !== er0 && er1 !== cachedRowB) {
          if (useWasmStrip) {
            fillStripRow(curPtr, cols, rows, speciesCount, er1, activeCount, ptrB);
          } else {
            fillStrip(
              cur,
              cols,
              rows,
              speciesCount,
              er1,
              activeSlots,
              activeGain,
              activeWR,
              activeWG,
              activeWB,
              activeCount,
              viewB,
            );
          }
          cachedRowB = er1;
        }

        let stripPtr: number;
        if (er1 === er0 || ty === 0) {
          stripPtr = ptrA;
        } else {
          blendRowStrip(ptrA, ptrB, blendPtr, len4, ty);
          stripPtr = blendPtr;
        }

        const rowRelOff = (y - cy) * rowU8Bytes;
        if (
          applyPlantsRow(
            stripPtr,
            colP0Ptr,
            colP1Ptr,
            colTxPtr,
            heightsPtr + rowRelOff,
            basePtr + rowRelOff,
            targetPtr + rowRelOff,
            width,
            waterLevelM,
            maxBlend,
            halfSat,
          ) !== 0
        ) {
          chunkChanged = 1;
        }
      }

      if (chunkChanged !== 0) {
        targetAlbedo.set(u8.subarray(targetPtr, targetPtr + cU8Bytes), cByteStart);
        changed = 1;
      }
    }
  } catch {
    return -1;
  }

  return changed;
}
