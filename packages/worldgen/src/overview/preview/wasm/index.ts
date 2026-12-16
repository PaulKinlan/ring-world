// Lazy synchronous WebAssembly runtime and TypeScript parity fallback for `@arcward/worldgen`
// overview inland water accumulation (`addPackedNetworkToOverview`) and band stamping
// (`applyInlandWater`), issue #1587.
//
// `inland-water-kernel.wasm` is < 4,096 B with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Workers, and Node.
// Environments that disallow runtime Wasm compilation (e.g. `workerd`) fall back cleanly to TS.
import type { OverviewData } from '@arcward/core';
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { PACKED_LAKE_BYTES, packedNetworkLayout } from '../../../water/network/pack.ts';
import type { OverviewInlandWater } from '../../inland-water.ts';
import { OVERVIEW_INLAND_WATER_KERNEL_WASM_B64 } from './bytes.ts';

interface InlandWaterWasmExports {
  readonly mem: WebAssembly.Memory;
  accumulatePackedNetwork(
    nx: number,
    ny: number,
    nl: number,
    wWidth: number,
    wHeight: number,
    specWidthM: number,
    halfM: number,
    texelS: number,
    texelU: number,
    invTexelS: number,
    originS: number,
    originU: number,
    cellM: number,
    cellA: number,
    flagsPtr: number,
    levelPtr: number,
    widthPtr: number,
    lakeIdxPtr: number,
    lakeAtPtr: number,
    coverPtr: number,
    outLevelPtr: number,
    seenEpochPtr: number,
    touchedPtr: number,
    epoch: number,
    maxTouched: number,
    outStatsPtr: number,
  ): void;
  hasAnyWetInBand(
    yStart: number,
    yEnd: number,
    width: number,
    need: number,
    coverPtr: number,
  ): number;
  applyInlandWaterBand(
    yStart: number,
    yEnd: number,
    r0: number,
    width: number,
    need: number,
    rgbaPack: number,
    coverPtr: number,
    levelPtr: number,
    stampedPtr: number,
    bandAlbedoPtr: number,
    bandHeightsPtr: number,
  ): number;
}

interface InlandWaterWasmRuntime {
  readonly exports: InlandWaterWasmExports;
  buf: ArrayBuffer;
  u8: Uint8Array;
  i32: Int32Array;
  u32: Uint32Array;
  f32: Float32Array;
}

const SCRATCH_BASE = 64;
const MAX_TOUCHED = 65_536;
const MAX_WASM_BYTES = 512 * 65_536; // Matches `(memory (export "mem") 1 512)` = 32 MiB max.
let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: InlandWaterWasmRuntime | null | undefined;
let residentWater: OverviewInlandWater | null = null;
let residentEpoch = 1;
let residentDirtyFromJs = true;
let usedSinceIdleTick = false;
const idleController = createWasmIdleController(() => {
  if (usedSinceIdleTick) {
    usedSinceIdleTick = false;
    idleController.touch();
    return;
  }
  if (cachedRuntime) cachedRuntime = undefined;
  residentWater = null;
  residentDirtyFromJs = true;
});

/** Releases the growable inland-water WASM instance while keeping the compiled Module cached. */
export function disposeInlandWaterWasmInstance(): void {
  usedSinceIdleTick = false;
  idleController.dispose();
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getRuntime(): InlandWaterWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) usedSinceIdleTick = true;
    return cachedRuntime;
  }
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    if (cachedModule === null) {
      cachedModule = new WebAssembly.Module(decodeBase64(OVERVIEW_INLAND_WATER_KERNEL_WASM_B64));
    }
    const instance = new WebAssembly.Instance(cachedModule);
    const exports = instance.exports as unknown as InlandWaterWasmExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      buf,
      u8: new Uint8Array(buf),
      i32: new Int32Array(buf),
      u32: new Uint32Array(buf),
      f32: new Float32Array(buf),
    };
    usedSinceIdleTick = false;
    idleController.touch();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function refreshViews(rt: InlandWaterWasmRuntime): void {
  const curBuf = rt.exports.mem.buffer;
  if (curBuf !== rt.buf) {
    rt.buf = curBuf;
    rt.u8 = new Uint8Array(curBuf);
    rt.i32 = new Int32Array(curBuf);
    rt.u32 = new Uint32Array(curBuf);
    rt.f32 = new Float32Array(curBuf);
  }
}

function ensureBytes(rt: InlandWaterWasmRuntime, totalBytes: number): boolean {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0 || totalBytes > MAX_WASM_BYTES) {
    return false;
  }
  refreshViews(rt);
  if (totalBytes <= rt.buf.byteLength) return true;
  const pages = Math.ceil((totalBytes - rt.buf.byteLength) / 65_536);
  try {
    rt.exports.mem.grow(pages);
  } catch {
    return false;
  }
  refreshViews(rt);
  return true;
}

function align16(n: number): number {
  return Math.ceil(n / 16) * 16;
}

/** Forces pure-TypeScript fallback execution in tests to verify `workerd` compatibility parity. */
export function setInlandWaterWasmFallbackForTest(disabled: boolean): void {
  forceTsFallback = Boolean(disabled);
  residentWater = null;
  residentDirtyFromJs = true;
}

/** True when the synchronous Wasm inland-water kernel compiled and is active. */
export function isInlandWaterWasmActive(): boolean {
  return getRuntime() !== null;
}

/** Marks an `OverviewInlandWater` grid dirty after direct JS (`addNetworkToOverview`) mutation. */
export function markInlandWaterDirtyFromJs(w: OverviewInlandWater): void {
  if (residentWater === w) residentDirtyFromJs = true;
}

function syncResidentOverview(
  rt: InlandWaterWasmRuntime,
  w: OverviewInlandWater,
  extraTailBytes: number,
): {
  readonly coverPtr: number;
  readonly levelPtr: number;
  readonly seenEpochPtr: number;
  readonly touchedPtr: number;
  readonly statsPtr: number;
  readonly tailPtr: number;
} | null {
  if (
    !w ||
    !Number.isSafeInteger(w.width) ||
    w.width <= 0 ||
    !Number.isSafeInteger(w.height) ||
    w.height <= 0 ||
    !Number.isSafeInteger(extraTailBytes) ||
    extraTailBytes < 0
  ) {
    return null;
  }
  const nTexels = w.width * w.height;
  if (
    !Number.isSafeInteger(nTexels) ||
    !w.coverM2 ||
    w.coverM2.length < nTexels ||
    !w.levelM ||
    w.levelM.length < nTexels
  ) {
    return null;
  }
  const coverPtr = align16(SCRATCH_BASE);
  const levelPtr = align16(coverPtr + nTexels * 4);
  const seenEpochPtr = align16(levelPtr + nTexels * 4);
  const touchedPtr = align16(seenEpochPtr + nTexels * 4);
  const statsPtr = align16(touchedPtr + MAX_TOUCHED * 4);
  const tailPtr = align16(statsPtr + 16);
  if (!ensureBytes(rt, tailPtr + extraTailBytes)) return null;

  if (residentWater !== w || residentDirtyFromJs || residentEpoch >= 0x7fff_fff0) {
    residentWater = null;
    rt.f32.set(
      w.coverM2.length === nTexels ? w.coverM2 : w.coverM2.subarray(0, nTexels),
      coverPtr >>> 2,
    );
    rt.f32.set(
      w.levelM.length === nTexels ? w.levelM : w.levelM.subarray(0, nTexels),
      levelPtr >>> 2,
    );
    rt.u32.fill(0, seenEpochPtr >>> 2, (seenEpochPtr >>> 2) + nTexels);
    residentEpoch = 1;
    residentWater = w;
    residentDirtyFromJs = false;
  }
  return { coverPtr, levelPtr, seenEpochPtr, touchedPtr, statsPtr, tailPtr };
}

/**
 * Accumulates one packed `WaterNetwork` buffer via WASM using incremental resident caching
 * and epoch-deduplicated dirty texel sync back into `w.coverM2`/`w.levelM`.
 * Returns `undefined` when falling back cleanly to TypeScript (`workerd`).
 */
export function accumulatePackedNetworkWasm(
  w: OverviewInlandWater,
  specWidthM: number,
  buf: ArrayBuffer,
  nx: number,
  ny: number,
  nl: number,
  lakeAt: number,
  originS: number,
  originU: number,
  cellM: number,
): [number, number] | null | undefined {
  const rt = getRuntime();
  if (!rt) return undefined;
  if (
    !(buf instanceof ArrayBuffer) ||
    !Number.isSafeInteger(nx) ||
    nx <= 0 ||
    !Number.isSafeInteger(ny) ||
    ny <= 0 ||
    !Number.isSafeInteger(nl) ||
    nl < 0 ||
    !Number.isSafeInteger(lakeAt) ||
    lakeAt < 0 ||
    !Number.isFinite(specWidthM) ||
    specWidthM <= 0 ||
    !w ||
    !Number.isFinite(w.texelS) ||
    w.texelS <= 0 ||
    !Number.isFinite(w.texelU) ||
    w.texelU <= 0 ||
    !Number.isFinite(originS) ||
    !Number.isFinite(originU) ||
    !Number.isFinite(cellM) ||
    cellM <= 0
  ) {
    return undefined;
  }

  const n = nx * ny;
  if (!Number.isSafeInteger(n)) return undefined;
  const L = packedNetworkLayout(n);
  if (L.lakeIndex + n * 2 > buf.byteLength || lakeAt + nl * PACKED_LAKE_BYTES > buf.byteLength) {
    return undefined;
  }

  const synced = syncResidentOverview(rt, w, buf.byteLength + 16);
  if (!synced) return undefined;
  const { coverPtr, levelPtr, seenEpochPtr, touchedPtr, statsPtr, tailPtr } = synced;

  const bufPtr = tailPtr;
  rt.u8.set(new Uint8Array(buf), bufPtr);

  const epoch = residentEpoch++;
  const halfM = specWidthM * 0.5;
  const invTexelS = 1 / w.texelS;
  const cellA = cellM * cellM;

  try {
    rt.exports.accumulatePackedNetwork(
      nx,
      ny,
      nl,
      w.width,
      w.height,
      specWidthM,
      halfM,
      w.texelS,
      w.texelU,
      invTexelS,
      originS,
      originU,
      cellM,
      cellA,
      bufPtr + L.flags,
      bufPtr + L.level,
      bufPtr + L.width,
      bufPtr + L.lakeIndex,
      bufPtr + lakeAt,
      coverPtr,
      levelPtr,
      seenEpochPtr,
      touchedPtr,
      epoch,
      MAX_TOUCHED,
      statsPtr,
    );
  } catch {
    residentWater = null;
    residentDirtyFromJs = true;
    return undefined;
  }

  const statsBase = statsPtr >>> 2;
  const touchedCount = rt.i32[statsBase] ?? 0;
  const r0 = rt.i32[statsBase + 1] ?? w.height;
  const r1 = rt.i32[statsBase + 2] ?? -1;

  if (touchedCount > 0) {
    const covBase = coverPtr >>> 2;
    const lvlBase = levelPtr >>> 2;
    if (touchedCount <= MAX_TOUCHED) {
      const tBase = touchedPtr >>> 2;
      for (let k = 0; k < touchedCount; k++) {
        const t = rt.u32[tBase + k] ?? 0;
        w.coverM2[t] = rt.f32[covBase + t] ?? 0;
        w.levelM[t] = rt.f32[lvlBase + t] ?? Number.POSITIVE_INFINITY;
      }
    } else if (r1 > r0) {
      const startTex = r0 * w.width;
      const endTex = r1 * w.width;
      w.coverM2.set(rt.f32.subarray(covBase + startTex, covBase + endTex), startTex);
      w.levelM.set(rt.f32.subarray(lvlBase + startTex, lvlBase + endTex), startTex);
    }
  }

  return r1 > r0 ? [r0, r1] : null;
}

/**
 * Stamps overview band RGBA albedo and water-surface heights across `[yStart, yEnd)` via WASM.
 * Returns `undefined` when falling back cleanly to pure TypeScript (`workerd`).
 */
export function applyInlandWaterBandWasm(
  w: OverviewInlandWater,
  band: OverviewData,
  r0: number,
  yStart: number,
  yEnd: number,
  need: number,
): boolean | undefined {
  const rt = getRuntime();
  if (!rt) return undefined;
  if (
    !w ||
    !band ||
    !Number.isSafeInteger(w.width) ||
    w.width <= 0 ||
    !Number.isSafeInteger(w.height) ||
    w.height <= 0 ||
    !Number.isSafeInteger(r0) ||
    !Number.isSafeInteger(yStart) ||
    !Number.isSafeInteger(yEnd) ||
    r0 < 0 ||
    yStart < r0 ||
    yEnd < yStart ||
    yEnd > w.height ||
    !Number.isFinite(need)
  ) {
    return undefined;
  }

  const width = w.width;
  const bandRows = yEnd - yStart;
  if (bandRows === 0) return false;
  const bandSliceTex = bandRows * width;
  const startBandTex = (yStart - r0) * width;
  const totalTex = width * w.height;
  if (
    !Number.isSafeInteger(totalTex) ||
    !Number.isSafeInteger(startBandTex + bandSliceTex) ||
    !w.stamped ||
    w.stamped.length < totalTex ||
    !band.albedo ||
    band.albedo.length < (startBandTex + bandSliceTex) * 4 ||
    !band.heights ||
    band.heights.length < startBandTex + bandSliceTex
  ) {
    return undefined;
  }

  const stampOffset = yStart * width;
  const stampLen = bandSliceTex;
  const extraBytes = stampLen + bandSliceTex * 4 + bandSliceTex * 4 + 96;
  const synced = syncResidentOverview(rt, w, extraBytes);
  if (!synced) return undefined;
  const { coverPtr, levelPtr, tailPtr } = synced;

  // Fast SIMD dry-band pre-check on resident coverM2 avoids copying albedo/heights/stamped when dry.
  if (rt.exports.hasAnyWetInBand(yStart, yEnd, width, need, coverPtr) === 0) {
    return false;
  }

  const stampedPtr = align16(tailPtr);
  const albedoPtr = align16(stampedPtr + stampLen);
  const heightsPtr = align16(albedoPtr + bandSliceTex * 4);

  rt.u8.set(w.stamped.subarray(stampOffset, stampOffset + stampLen), stampedPtr);

  const albByteOff = startBandTex * 4;
  rt.u8.set(band.albedo.subarray(albByteOff, albByteOff + bandSliceTex * 4), albedoPtr);
  rt.f32.set(band.heights.subarray(startBandTex, startBandTex + bandSliceTex), heightsPtr >>> 2);

  // Align base offsets so WASM reads relative to (yStart - r0) = 0 inside copied slice.
  const rgb0 = w.rgb[0] & 0xff;
  const rgb1 = w.rgb[1] & 0xff;
  const rgb2 = w.rgb[2] & 0xff;
  const rgbaPack = rgb0 | (rgb1 << 8) | (rgb2 << 16) | (0xff << 24);

  let changed: number;
  try {
    changed = rt.exports.applyInlandWaterBand(
      yStart,
      yEnd,
      yStart,
      width,
      need,
      rgbaPack,
      coverPtr,
      levelPtr,
      stampedPtr,
      albedoPtr,
      heightsPtr,
    );
  } catch {
    residentWater = null;
    residentDirtyFromJs = true;
    return undefined;
  }

  if (changed !== 0) {
    w.stamped.set(rt.u8.subarray(stampedPtr, stampedPtr + stampLen), stampOffset);
    band.albedo.set(rt.u8.subarray(albedoPtr, albedoPtr + bandSliceTex * 4), albByteOff);
    band.heights.set(
      rt.f32.subarray(heightsPtr >>> 2, (heightsPtr >>> 2) + bandSliceTex),
      startBandTex,
    );
  }
  return changed !== 0;
}
