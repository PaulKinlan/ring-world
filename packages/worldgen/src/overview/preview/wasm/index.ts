// Lazy synchronous WebAssembly runtime and TypeScript parity fallback for `@arcward/worldgen`
// overview inland water accumulation (`addPackedNetworkToOverview`) and band stamping
// (`applyInlandWater`), issue #1587.
//
// `inland-water-kernel.wasm` is < 4,096 B with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Workers, and Node.
// Environments that disallow runtime Wasm compilation (e.g. `workerd`) fall back cleanly to TS.
import type { OverviewData } from '@arcward/core';
import { packedNetworkLayout } from '../../../water/network/pack.ts';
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
let forceTsFallback = false;
let cachedRuntime: InlandWaterWasmRuntime | null | undefined;
let residentWater: OverviewInlandWater | null = null;
let residentEpoch = 1;
let residentDirtyFromJs = true;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getRuntime(): InlandWaterWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(OVERVIEW_INLAND_WATER_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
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

function ensureBytes(rt: InlandWaterWasmRuntime, totalBytes: number): void {
  refreshViews(rt);
  if (totalBytes <= rt.buf.byteLength) return;
  const pages = Math.ceil((totalBytes - rt.buf.byteLength) / 65_536);
  rt.exports.mem.grow(pages);
  refreshViews(rt);
}

function align8(n: number): number {
  return (n + 7) & ~7;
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
} {
  const nTexels = w.width * w.height;
  const coverPtr = align8(SCRATCH_BASE);
  const levelPtr = align8(coverPtr + nTexels * 4);
  const seenEpochPtr = align8(levelPtr + nTexels * 4);
  const touchedPtr = align8(seenEpochPtr + nTexels * 4);
  const statsPtr = align8(touchedPtr + MAX_TOUCHED * 4);
  const tailPtr = align8(statsPtr + 16);
  ensureBytes(rt, tailPtr + extraTailBytes);

  if (residentWater !== w || residentDirtyFromJs || residentEpoch >= 0x7fff_fff0) {
    rt.f32.set(w.coverM2, coverPtr >>> 2);
    rt.f32.set(w.levelM, levelPtr >>> 2);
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

  const n = nx * ny;
  const { coverPtr, levelPtr, seenEpochPtr, touchedPtr, statsPtr, tailPtr } = syncResidentOverview(
    rt,
    w,
    buf.byteLength + 16,
  );

  const bufPtr = tailPtr;
  rt.u8.set(new Uint8Array(buf), bufPtr);

  const L = packedNetworkLayout(n);
  const epoch = residentEpoch++;
  const halfM = specWidthM * 0.5;
  const invTexelS = 1 / w.texelS;
  const cellA = cellM * cellM;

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

  const width = w.width;
  const bandRows = yEnd - yStart;
  const bandSliceTex = bandRows * width;
  const startBandTex = (yStart - r0) * width;
  const totalTex = width * w.height;

  const extraBytes = totalTex + bandSliceTex * 4 + bandSliceTex * 4 + 64;
  const { coverPtr, levelPtr, tailPtr } = syncResidentOverview(rt, w, extraBytes);

  const stampedPtr = align8(tailPtr);
  const albedoPtr = align8(stampedPtr + totalTex);
  const heightsPtr = align8(albedoPtr + bandSliceTex * 4);

  const stampOffset = yStart * width;
  const stampLen = bandRows * width;
  rt.u8.set(w.stamped.subarray(stampOffset, stampOffset + stampLen), stampedPtr + stampOffset);

  const albByteOff = startBandTex * 4;
  rt.u8.set(band.albedo.subarray(albByteOff, albByteOff + bandSliceTex * 4), albedoPtr);
  rt.f32.set(band.heights.subarray(startBandTex, startBandTex + bandSliceTex), heightsPtr >>> 2);

  // Align base offsets so WASM reads relative to (yStart - r0) = 0 inside copied slice
  const rgb0 = w.rgb[0] & 0xff;
  const rgb1 = w.rgb[1] & 0xff;
  const rgb2 = w.rgb[2] & 0xff;
  const rgbaPack = rgb0 | (rgb1 << 8) | (rgb2 << 16) | (0xff << 24);

  const changed = rt.exports.applyInlandWaterBand(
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

  if (changed !== 0) {
    w.stamped.set(
      rt.u8.subarray(stampedPtr + stampOffset, stampedPtr + stampOffset + stampLen),
      stampOffset,
    );
    band.albedo.set(rt.u8.subarray(albedoPtr, albedoPtr + bandSliceTex * 4), albByteOff);
    band.heights.set(
      rt.f32.subarray(heightsPtr >>> 2, (heightsPtr >>> 2) + bandSliceTex),
      startBandTex,
    );
  }
  return changed !== 0;
}
