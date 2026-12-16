// Lazy synchronous WebAssembly runtime for Naive Surface Nets (`packages/render/src/digging`).
// `surface-nets.wasm` is strictly <= 4,096 bytes so `new WebAssembly.Module(bytes)` compiles
// synchronously on browser main threads, Web Workers, and Node, with graceful fallback to TS
// if WebAssembly instantiation is restricted (e.g. Cloudflare workerd / CSP without wasm-eval).

import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../../wasm-idle.ts';
import type { DensityChunkView, DigChunkBounds } from '../types.ts';
import { SURFACE_NETS_WASM_B64 } from './bytes.ts';

interface SurfaceNetsWasmExports {
  readonly memory: WebAssembly.Memory;
  pass1(
    sdfPtr: number,
    matPtr: number,
    cellPtr: number,
    posPtr: number,
    normPtr: number,
    outMatPtr: number,
    size: number,
    pad: number,
    span: number,
    step: number,
    isInt8: number,
    signI32: number,
    foundationId: number,
    voxelSizeM: number,
  ): number;
  pass2(
    sdfPtr: number,
    cellPtr: number,
    posPtr: number,
    idxPtr: number,
    maxIndices: number,
    size: number,
    pad: number,
    span: number,
    step: number,
    isInt8: number,
    signI32: number,
  ): number;
}

interface WasmScratchTarget {
  positions: Float32Array;
  normals: Int8Array;
  materials: Uint8Array;
  indices: Uint32Array;
  readonly bounds: DigChunkBounds;
  ensureVertices(count: number): void;
  ensureIndices(count: number): void;
}

export interface WasmMeshCounts {
  readonly vertexCount: number;
  readonly indexCount: number;
}

const DATA_BASE = 256;
const WASM_PAGE_BYTES = 65_536;
const MAX_WASM_MEMORY_BYTES = 128 * WASM_PAGE_BYTES; // 8 MiB ceiling matching `(memory 1 128)`
const BOUNDS_F64_OFFSET = 128 >>> 3; // byte offset 128

function align8(n: number): number {
  return Math.ceil(n / 8) * 8;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface CachedViews {
  buffer: ArrayBuffer;
  i8: Int8Array;
  u8: Uint8Array;
  u32: Uint32Array;
  f32: Float32Array;
  f64: Float64Array;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedExports: SurfaceNetsWasmExports | null = null;
let wasmUnavailable = false;
let views: CachedViews | null = null;
const countsResult: { vertexCount: number; indexCount: number } = { vertexCount: 0, indexCount: 0 };

const idleCtrl = createWasmIdleController(() => {
  cachedExports = null;
  views = null;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the surface-nets WASM instance while keeping the compiled Module cached. */
export function disposeSurfaceNetsWasmInstance(): void {
  idleCtrl.dispose();
}

function getExports(): SurfaceNetsWasmExports | null {
  if (cachedExports !== null) {
    idleCtrl.touch();
    return cachedExports;
  }
  if (wasmUnavailable) return null;
  try {
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(decodeBase64(SURFACE_NETS_WASM_B64));
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as SurfaceNetsWasmExports;
    if (!exp.memory || typeof exp.pass1 !== 'function' || typeof exp.pass2 !== 'function') {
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
  if (!Number.isFinite(neededBytes) || neededBytes <= 0 || neededBytes > MAX_WASM_MEMORY_BYTES) {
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
      i8: new Int8Array(buf),
      u8: new Uint8Array(buf),
      u32: new Uint32Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
    };
  }
  return views;
}

/** Returns true when the synchronous Surface Nets WASM kernel compiled cleanly. */
export function isSurfaceNetsWasmAvailable(): boolean {
  return getExports() !== null;
}

/**
 * Runs both Surface Nets passes in WebAssembly linear memory and copies emitted geometry into
 * `scratch`, returning `{ vertexCount, indexCount }`, or `null` if WASM is unavailable/OOM so
 * the caller falls back cleanly to the TypeScript reference.
 */
export function runSurfaceNetsWasm(
  chunk: DensityChunkView,
  size: number,
  pad: number,
  span: number,
  step: number,
  sign: number,
  foundationId: number,
  voxelSizeM: number,
  scratch: WasmScratchTarget,
): WasmMeshCounts | null {
  const exp = getExports();
  if (exp === null) return null;

  if (
    !Number.isInteger(size) ||
    size < 3 ||
    !Number.isInteger(pad) ||
    pad < 1 ||
    !Number.isInteger(span) ||
    span < 1 ||
    !Number.isInteger(step) ||
    step < 1 ||
    span % step !== 0 ||
    pad < step ||
    pad * 2 + span > size ||
    !Number.isInteger(sign) ||
    (sign !== 1 && sign !== -1) ||
    !Number.isInteger(foundationId) ||
    !Number.isFinite(voxelSizeM) ||
    voxelSizeM <= 0
  ) {
    return null;
  }

  const { sdf, material } = chunk;
  const isInt8 = sdf instanceof Int8Array ? 1 : sdf instanceof Float32Array ? 0 : -1;
  if (isInt8 < 0 || !(material instanceof Uint8Array)) return null;

  const totalSamples = size * size * size;
  if (
    !Number.isSafeInteger(totalSamples) ||
    sdf.length < totalSamples ||
    material.length < totalSamples
  ) {
    return null;
  }

  const spanCells = span / step;
  const cellDim = spanCells + 1;
  const cellCount = cellDim * cellDim * cellDim;
  if (!Number.isSafeInteger(cellCount)) return null;

  const sdfPtr = DATA_BASE;
  const sdfBytes = isInt8 ? totalSamples : totalSamples * 4;
  const matPtr = align8(sdfPtr + sdfBytes);
  const cellPtr = align8(matPtr + totalSamples);
  const posPtr = align8(cellPtr + cellCount * 4);
  const normPtr = align8(posPtr + cellCount * 12);
  const outMatPtr = align8(normPtr + cellCount * 4);
  const idxPtr = align8(outMatPtr + cellCount);

  const maxPossibleIndices = 18 * spanCells * spanCells * spanCells;
  if (!Number.isSafeInteger(maxPossibleIndices)) return null;
  let idxCap = Math.max(4096, Math.min(maxPossibleIndices, cellCount * 6));
  const initialBytes = idxPtr + idxCap * 4;
  if (!Number.isSafeInteger(initialBytes) || initialBytes > MAX_WASM_MEMORY_BYTES) {
    return null;
  }
  let mem = ensureMemory(exp.memory, initialBytes);
  if (mem === null) return null;

  if (isInt8) {
    const s8 = sdf as Int8Array;
    mem.i8.set(s8.length === totalSamples ? s8 : s8.subarray(0, totalSamples), sdfPtr);
  } else {
    const sf = sdf as Float32Array;
    mem.f32.set(sf.length === totalSamples ? sf : sf.subarray(0, totalSamples), sdfPtr >>> 2);
  }
  mem.u8.set(
    material.length === totalSamples ? material : material.subarray(0, totalSamples),
    matPtr,
  );

  let vertexCount: number;
  try {
    vertexCount = exp.pass1(
      sdfPtr,
      matPtr,
      cellPtr,
      posPtr,
      normPtr,
      outMatPtr,
      size,
      pad,
      span,
      step,
      isInt8,
      sign,
      foundationId,
      voxelSizeM,
    );
  } catch {
    return null;
  }
  if (vertexCount <= 0) {
    countsResult.vertexCount = 0;
    countsResult.indexCount = 0;
    return countsResult;
  }
  if (vertexCount > cellCount) return null;

  let indexCount: number;
  try {
    indexCount = exp.pass2(
      sdfPtr,
      cellPtr,
      posPtr,
      idxPtr,
      idxCap,
      size,
      pad,
      span,
      step,
      isInt8,
      sign,
    );
  } catch {
    return null;
  }
  if (indexCount < 0) {
    // Extreme dense checkerboard exceeded initial index budget; grow once to worst-case bound.
    idxCap = maxPossibleIndices;
    const grownBytes = idxPtr + idxCap * 4;
    if (!Number.isSafeInteger(grownBytes) || grownBytes > MAX_WASM_MEMORY_BYTES) {
      return null;
    }
    mem = ensureMemory(exp.memory, grownBytes);
    if (mem === null) return null;
    try {
      indexCount = exp.pass2(
        sdfPtr,
        cellPtr,
        posPtr,
        idxPtr,
        idxCap,
        size,
        pad,
        span,
        step,
        isInt8,
        sign,
      );
    } catch {
      return null;
    }
    if (indexCount < 0) return null;
  }
  if (indexCount === 0) {
    countsResult.vertexCount = 0;
    countsResult.indexCount = 0;
    return countsResult;
  }
  if (indexCount > idxCap) return null;

  scratch.ensureVertices(vertexCount);
  scratch.ensureIndices(indexCount);

  const posF32Start = posPtr >>> 2;
  const idxU32Start = idxPtr >>> 2;
  scratch.positions.set(mem.f32.subarray(posF32Start, posF32Start + vertexCount * 3));
  scratch.normals.set(mem.i8.subarray(normPtr, normPtr + vertexCount * 4));
  scratch.materials.set(mem.u8.subarray(outMatPtr, outMatPtr + vertexCount));
  scratch.indices.set(mem.u32.subarray(idxU32Start, idxU32Start + indexCount));

  const f64 = mem.f64;
  scratch.bounds.minS = f64[BOUNDS_F64_OFFSET] ?? 0;
  scratch.bounds.minU = f64[BOUNDS_F64_OFFSET + 1] ?? 0;
  scratch.bounds.minH = f64[BOUNDS_F64_OFFSET + 2] ?? 0;
  scratch.bounds.maxS = f64[BOUNDS_F64_OFFSET + 3] ?? 0;
  scratch.bounds.maxU = f64[BOUNDS_F64_OFFSET + 4] ?? 0;
  scratch.bounds.maxH = f64[BOUNDS_F64_OFFSET + 5] ?? 0;

  countsResult.vertexCount = vertexCount;
  countsResult.indexCount = indexCount;
  return countsResult;
}
