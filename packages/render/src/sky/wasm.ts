// Lazy synchronous WebAssembly runtime for @arcward/render sky stand-in overview generation,
// band horizontal downsample + f32 -> f16, and RGBA8 albedo mipmap pyramid building
// (`packages/render/src/sky/overview.ts`, issue #1900).
//
// `overview-kernel.wasm` is strictly <= 4,096 bytes with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously on browser main threads, Web Workers,
// and Node, falling back transparently to the pure-TS reference if Wasm compilation fails or
// linear memory cannot grow.
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../wasm-idle.ts';
import { SKY_OVERVIEW_WASM_B64 } from './wasm/bytes.ts';

interface SkyOverviewWasmExports {
  readonly mem: WebAssembly.Memory;
  genOverviewRows(
    scratchPtr: number,
    albedoPtr: number,
    heightsPtr: number,
    width: number,
    height: number,
    rowStart: number,
    rowCount: number,
    seedLo: number,
    seedHi: number,
    seedRidge: number,
    aspectU: number,
    seaLevel: number,
  ): void;
  downsampleBand(
    srcAlbedoPtr: number,
    srcHeightsPtr: number,
    dstAlbedoPtr: number,
    dstHeightsPtr: number,
    inW: number,
    outW: number,
    rowCount: number,
    factor: number,
  ): void;
  buildMipLevel(
    srcPtr: number,
    dstPtr: number,
    pw: number,
    ph: number,
    nw: number,
    nh: number,
  ): void;
}

interface CachedViews {
  readonly buffer: ArrayBuffer;
  readonly u8: Uint8Array;
  readonly u16: Uint16Array;
  readonly f32: Float32Array;
}

const WASM_PAGE_BYTES = 65_536;
const MAX_CHUNK_TEXELS = 262_144;
const MAX_SINGLE_BAND_BYTES = 32 * 1024 * 1024;

let cachedModule: WebAssembly.Module | null = null;
let cachedExports: SkyOverviewWasmExports | null = null;
let wasmUnavailable = false;
let forceFallback = false;
let views: CachedViews | null = null;

const idleCtrl = createWasmIdleController(() => {
  cachedExports = null;
  views = null;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the grown overview WASM linear memory while keeping the compiled Module cached. */
export function disposeSkyOverviewWasmInstance(): void {
  idleCtrl.dispose();
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getExports(): SkyOverviewWasmExports | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedExports !== null) {
    idleCtrl.touch();
    return cachedExports;
  }
  try {
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(decodeBase64(SKY_OVERVIEW_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as SkyOverviewWasmExports;
    if (
      !exp.mem ||
      typeof exp.genOverviewRows !== 'function' ||
      typeof exp.downsampleBand !== 'function' ||
      typeof exp.buildMipLevel !== 'function'
    ) {
      wasmUnavailable = true;
      return null;
    }
    cachedExports = exp;
    idleCtrl.touch();
    return exp;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function ensureMemory(memory: WebAssembly.Memory, neededBytes: number): CachedViews | null {
  if (
    !Number.isSafeInteger(neededBytes) ||
    neededBytes < 0 ||
    neededBytes > MAX_SINGLE_BAND_BYTES
  ) {
    return null;
  }
  const curBytes = memory.buffer.byteLength;
  if (neededBytes > curBytes) {
    const pages = Math.ceil((neededBytes - curBytes) / WASM_PAGE_BYTES);
    try {
      memory.grow(pages);
    } catch {
      return null;
    }
  }
  const buf = memory.buffer;
  if (views === null || views.buffer !== buf) {
    views = {
      buffer: buf,
      u8: new Uint8Array(buf),
      u16: new Uint16Array(buf),
      f32: new Float32Array(buf),
    };
  }
  return views;
}

/** Decodes the bundled synchronous WASM module bytes (`<= 4,096 B`). */
export function getSkyOverviewWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(SKY_OVERVIEW_WASM_B64);
}

/** Returns true when the synchronous sky overview WASM kernel compiled cleanly and is enabled. */
export function isSkyOverviewWasmAvailable(): boolean {
  return getExports() !== null;
}

/** Test-only helper to force or unforce the TS fallback path (simulating workerd / CSP). */
export function setSkyOverviewWasmFallbackForTests(disabled: boolean): void {
  forceFallback = disabled;
}

/** Test-only helper to reset the compiled module cache. */
export function resetSkyOverviewWasmForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedExports = null;
  wasmUnavailable = false;
  forceFallback = false;
  views = null;
}

/**
 * Generates seamless stand-in overview RGBA8 albedo and Float32 heights in WASM linear memory.
 * Returns null if WASM is disabled/unavailable or linear memory allocation fails.
 */
export function runStandInOverviewWasm(
  width: number,
  height: number,
  seedLo: number,
  seedHi: number,
  seedRidge: number,
  aspectU: number,
  seaLevel: number,
): { albedo: Uint8Array; heights: Float32Array } | null {
  const exp = getExports();
  if (exp === null) return null;

  const totalTexels = width * height;
  if (!Number.isSafeInteger(totalTexels) || totalTexels <= 0 || width <= 0 || height <= 0) {
    return null;
  }

  const chunkRows =
    totalTexels <= MAX_CHUNK_TEXELS
      ? height
      : Math.max(1, Math.min(height, Math.floor(MAX_CHUNK_TEXELS / width)));
  const chunkTexels = width * chunkRows;
  const scratchBytes = align8(width * 24);
  if (!Number.isSafeInteger(chunkTexels) || !Number.isSafeInteger(scratchBytes)) {
    return null;
  }

  const scratchPtr = 0;
  const albedoPtr = scratchBytes;
  const albedoSliceBytes = chunkTexels * 4;
  const heightsPtr = align8(albedoPtr + albedoSliceBytes);
  const totalWasmBytes = heightsPtr + chunkTexels * 4;
  if (totalWasmBytes > MAX_SINGLE_BAND_BYTES) return null;

  const mem = ensureMemory(exp.mem, totalWasmBytes);
  if (mem === null) return null;

  const albedo = new Uint8Array(totalTexels * 4);
  const heights = new Float32Array(totalTexels);

  for (let rowStart = 0; rowStart < height; rowStart += chunkRows) {
    const rc = Math.min(chunkRows, height - rowStart);
    const tex = width * rc;
    exp.genOverviewRows(
      scratchPtr,
      albedoPtr,
      heightsPtr,
      width | 0,
      height | 0,
      rowStart | 0,
      rc | 0,
      seedLo | 0,
      seedHi | 0,
      seedRidge | 0,
      aspectU,
      seaLevel,
    );
    const aDst = rowStart * width * 4;
    albedo.set(mem.u8.subarray(albedoPtr, albedoPtr + tex * 4), aDst);
    const hDst = rowStart * width;
    const hSrcStart = heightsPtr >>> 2;
    heights.set(mem.f32.subarray(hSrcStart, hSrcStart + tex), hDst);
  }

  return { albedo, heights };
}

/**
 * Performs joint horizontal box downsampling + f32 -> f16 height conversion (`factor >= 2`) via
 * WASM, writing directly into caller-allocated output arrays. Returns false to use TS when
 * `factor <= 1` (zero extra height-buffer copy) or when WASM is unavailable.
 */
export function runDownsampleOverviewBandWasm(
  srcAlbedo: Uint8Array,
  srcHeights: Float32Array,
  inW: number,
  outW: number,
  rowCount: number,
  factor: number,
  outAlbedo: Uint8Array,
  outHeightsF16: Uint16Array,
): boolean {
  if (factor <= 1) return false;
  const exp = getExports();
  if (exp === null) return false;
  const outPx = outW * rowCount;
  if (outPx <= 0) return true;

  const inPx = inW * rowCount;
  if (!Number.isSafeInteger(inPx) || inPx <= 0) return false;

  const srcAlbedoPtr = 0;
  const srcAlbedoBytes = inPx * 4;
  const srcHeightsPtr = align8(srcAlbedoPtr + srcAlbedoBytes);
  const dstAlbedoPtr = align8(srcHeightsPtr + inPx * 4);
  const dstHeightsPtr = align8(dstAlbedoPtr + outPx * 4);
  const needed = dstHeightsPtr + outPx * 2;
  if (needed > MAX_SINGLE_BAND_BYTES) return false;

  const mem = ensureMemory(exp.mem, needed);
  if (mem === null) return false;

  const copyAlbedoLen = Math.min(srcAlbedo.length, srcAlbedoBytes);
  mem.u8.set(
    copyAlbedoLen === srcAlbedo.length ? srcAlbedo : srcAlbedo.subarray(0, copyAlbedoLen),
    srcAlbedoPtr,
  );
  if (copyAlbedoLen < srcAlbedoBytes) {
    mem.u8.fill(0, srcAlbedoPtr + copyAlbedoLen, srcAlbedoPtr + srcAlbedoBytes);
  }

  const copyHeightsLen = Math.min(srcHeights.length, inPx);
  const f32Start = srcHeightsPtr >>> 2;
  mem.f32.set(
    copyHeightsLen === srcHeights.length ? srcHeights : srcHeights.subarray(0, copyHeightsLen),
    f32Start,
  );
  if (copyHeightsLen < inPx) {
    // Missing height entries behave like `undefined` (not counted into finite mean `hCount`).
    mem.f32.fill(Number.NaN, f32Start + copyHeightsLen, f32Start + inPx);
  }

  exp.downsampleBand(
    srcAlbedoPtr,
    srcHeightsPtr,
    dstAlbedoPtr,
    dstHeightsPtr,
    inW | 0,
    outW | 0,
    rowCount | 0,
    factor | 0,
  );

  outAlbedo.set(mem.u8.subarray(dstAlbedoPtr, dstAlbedoPtr + outPx * 4));
  const hOutStart = dstHeightsPtr >>> 1;
  outHeightsF16.set(mem.u16.subarray(hOutStart, hOutStart + outPx));
  return true;
}

/**
 * Generates the RGBA8 mip pyramid (level 1 .. maxMip) in a single linear-memory pass.
 * Returns null if WASM is disabled/unavailable or the pyramid exceeds buffer limits.
 */
export function runBuildAlbedoMipLevelsWasm(
  base: Uint8Array,
  pw0: number,
  ph0: number,
): readonly { width: number; height: number; data: Uint8Array }[] | null {
  const exp = getExports();
  if (exp === null) return null;
  if (pw0 <= 0 || ph0 <= 0) return null;

  const baseBytes = pw0 * ph0 * 4;
  if (!Number.isSafeInteger(baseBytes) || baseBytes <= 0 || baseBytes > MAX_SINGLE_BAND_BYTES) {
    return null;
  }

  const dims: { pw: number; ph: number; nw: number; nh: number; srcPtr: number; dstPtr: number }[] =
    [];
  let curW = pw0;
  let curH = ph0;
  let srcPtr = 0;
  let totalBytes = baseBytes;

  while (curW > 1 || curH > 1) {
    const nw = Math.max(1, Math.floor(curW / 2));
    const nh = Math.max(1, Math.floor(curH / 2));
    const dstPtr = totalBytes;
    const dstBytes = nw * nh * 4;
    dims.push({ pw: curW, ph: curH, nw, nh, srcPtr, dstPtr });
    srcPtr = dstPtr;
    totalBytes += dstBytes;
    if (totalBytes > MAX_SINGLE_BAND_BYTES) return null;
    curW = nw;
    curH = nh;
  }

  if (dims.length === 0) return [];

  const mem = ensureMemory(exp.mem, totalBytes);
  if (mem === null) return null;

  const copyLen = Math.min(base.length, baseBytes);
  mem.u8.set(copyLen === base.length ? base : base.subarray(0, copyLen), 0);
  if (copyLen < baseBytes) {
    mem.u8.fill(0, copyLen, baseBytes);
  }

  const levels: { width: number; height: number; data: Uint8Array }[] = [];
  for (let i = 0; i < dims.length; i++) {
    const d = dims[i];
    if (!d) continue;
    exp.buildMipLevel(d.srcPtr, d.dstPtr, d.pw, d.ph, d.nw, d.nh);
    const levelBytes = d.nw * d.nh * 4;
    const data = new Uint8Array(levelBytes);
    data.set(mem.u8.subarray(d.dstPtr, d.dstPtr + levelBytes));
    levels.push({ width: d.nw, height: d.nh, data });
  }
  return levels;
}
