// Lazy synchronous WebAssembly runtime for @arcward/worldgen overview plant-cover blending
// (issue #1415).
//
// `plants-kernel.wasm` is strictly <= 4,096 bytes with zero external imports so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node. Environments that disallow dynamic Wasm compilation (e.g. Cloudflare Workers)
// fall back transparently to pure TypeScript in `apply.ts`.
import { OVERVIEW_PLANTS_KERNEL_WASM_B64 } from './bytes.ts';

const MEM_BASE_DYNAMIC = 2048;
const MAX_WASM_ACTIVE = 32;
const MAX_WASM_BYTES = 256 * 1024 * 1024;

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
  applyPlantsRow(
    stripPtr: number,
    cols: number,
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
  f32: Float32Array;
  f64: Float64Array;
  activeSlots: Uint16Array;
  activeGain: Float64Array;
  activeWR: Float64Array;
  activeWG: Float64Array;
  activeWB: Float64Array;
}

function bindViews(exports: PlantsKernelExports): PlantsKernelRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    buffer,
    u8: new Uint8Array(buffer),
    u16: new Uint16Array(buffer),
    f32: new Float32Array(buffer),
    f64: new Float64Array(buffer),
    activeSlots: new Uint16Array(buffer, 0, MAX_WASM_ACTIVE),
    activeGain: new Float64Array(buffer, 64, MAX_WASM_ACTIVE),
    activeWR: new Float64Array(buffer, 320, MAX_WASM_ACTIVE),
    activeWG: new Float64Array(buffer, 576, MAX_WASM_ACTIVE),
    activeWB: new Float64Array(buffer, 832, MAX_WASM_ACTIVE),
  };
}

function refreshViewsIfGrown(rt: PlantsKernelRuntime): void {
  const { buffer } = rt.exports.mem;
  if (rt.buffer === buffer) return;
  const fresh = bindViews(rt.exports);
  rt.buffer = fresh.buffer;
  rt.u8 = fresh.u8;
  rt.u16 = fresh.u16;
  rt.f32 = fresh.f32;
  rt.f64 = fresh.f64;
  rt.activeSlots = fresh.activeSlots;
  rt.activeGain = fresh.activeGain;
  rt.activeWR = fresh.activeWR;
  rt.activeWG = fresh.activeWG;
  rt.activeWB = fresh.activeWB;
}

const OVERVIEW_PLANTS_IDLE_RELEASE_MS = 250;

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: PlantsKernelRuntime | null = null;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let wasmUnavailable = false;

function clearIdleReleaseTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 12+ page overview-plants WASM instance while keeping the compiled Module cached. */
export function disposeOverviewPlantsWasmInstance(): void {
  clearIdleReleaseTimer();
  runtime = null;
}

function scheduleIdleRelease(): void {
  clearIdleReleaseTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    runtime = null;
  }, OVERVIEW_PLANTS_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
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
    scheduleIdleRelease();
    return runtime;
  }
  if (wasmUnavailable) return null;
  const mod = getOverviewPlantsKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as PlantsKernelExports;
    runtime = bindViews(exports);
    scheduleIdleRelease();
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

function align8(n: number): number {
  return Math.ceil(n / 8) * 8;
}

/**
 * Executes `applyOverviewPlants` vertical strip blending and horizontal texel albedo
 * blending inside Wasm linear memory, matching pure TS bit-for-bit.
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
  const bandU8Bytes = bandTexels * 4;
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

  const useWasmStrip = activeCount <= MAX_WASM_ACTIVE && bandRows >= 4;

  const bufAPtr0 = MEM_BASE_DYNAMIC;
  const bufBPtr0 = bufAPtr0 + stripBytes;
  const blendPtr = bufBPtr0 + stripBytes;
  const heightsPtr = align8(blendPtr + stripBytes);
  const basePtr = align8(heightsPtr + bandU8Bytes);
  const targetPtr = sameTarget ? basePtr : align8(basePtr + bandU8Bytes);
  const curPtr = align8(targetPtr + bandU8Bytes);
  const totalBytes = curPtr + (useWasmStrip ? curElems * 2 : 0);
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

  if (useWasmStrip) {
    rt.activeSlots.set(activeSlots.subarray(0, activeCount));
    rt.activeGain.set(activeGain.subarray(0, activeCount));
    rt.activeWR.set(activeWR.subarray(0, activeCount));
    rt.activeWG.set(activeWG.subarray(0, activeCount));
    rt.activeWB.set(activeWB.subarray(0, activeCount));
    rt.u16.set(cur.subarray(0, curElems), curPtr >>> 1);
  }

  const bandByteStart = bandStartIdx * 4;
  const u8 = rt.u8;
  rt.f32.set(baseHeights.subarray(bandStartIdx, bandStartIdx + bandTexels), heightsPtr >>> 2);
  u8.set(baseAlbedo.subarray(bandByteStart, bandByteStart + bandU8Bytes), basePtr);
  if (!sameTarget) {
    u8.set(targetAlbedo.subarray(bandByteStart, bandByteStart + bandU8Bytes), targetPtr);
  }

  let ptrA = bufAPtr0;
  let ptrB = bufBPtr0;
  let viewA = rt.f64.subarray(ptrA >> 3, (ptrA >> 3) + len4);
  let viewB = rt.f64.subarray(ptrB >> 3, (ptrB >> 3) + len4);
  let cachedRowA = -1;
  let cachedRowB = -1;

  const { fillStripRow, blendRowStrip, applyPlantsRow } = rt.exports;
  let changed: 0 | 1 = 0;

  try {
    for (let y = yStart; y < yEnd; y++) {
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

      const rowRelOff = (y - yStart) * rowU8Bytes;
      if (
        applyPlantsRow(
          stripPtr,
          cols,
          heightsPtr + rowRelOff,
          basePtr + rowRelOff,
          targetPtr + rowRelOff,
          width,
          waterLevelM,
          maxBlend,
          halfSat,
        ) !== 0
      ) {
        changed = 1;
      }
    }
  } catch {
    return -1;
  }

  if (changed !== 0) {
    targetAlbedo.set(u8.subarray(targetPtr, targetPtr + bandU8Bytes), bandByteStart);
  }

  return changed;
}
