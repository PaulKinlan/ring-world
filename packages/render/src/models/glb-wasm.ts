import { MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { GLB_WASM_BASE64 } from './glb-wasm/bytes.ts';

export const GLB_WASM_MAX_DEINTERLEAVE_VERTS = 16384;
export const GLB_WASM_MAX_TIGHT_POS_VERTS = 87376;
export const GLB_WASM_MAX_U16_INDICES = 524256;
export const GLB_WASM_MAX_U32_INDICES = 262128;

const IN_OFFSET = 64;
const OUT_BASE = 393280;
const OUT_BASE_F32 = OUT_BASE >>> 2;

export interface GlbVertexBounds {
  min: [number, number, number];
  max: [number, number, number];
  radius: number;
}

interface RawGlbKernelExports {
  memory: WebAssembly.Memory;
  deinterleave_and_bounds(count: number, reset: number): number;
  scan_tight_bounds(count: number, reset: number): number;
  verify_u16_indices(count: number, vertexCount: number): number;
  verify_u32_indices(count: number, vertexCount: number): number;
}

interface GlbWasmKernel {
  readonly memU8: Uint8Array;
  readonly memF32: Float32Array;
  readonly memI16: Int16Array;
  readonly memU16: Uint16Array;
  readonly memF64: Float64Array;
  readonly exports: RawGlbKernelExports;
}

/** Decodes embedded base64 `.wasm` bytes without depending on `@types/node` `Buffer`. */
export function decodeGlbWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const B = (
    globalThis as {
      Buffer?: { from(input: string, encoding: string): Uint8Array };
    }
  ).Buffer;
  if (!B) {
    throw new Error('Cannot decode GLB WASM bytes: neither atob nor Buffer is available');
  }
  const buf = B.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

const GLB_WASM_IDLE_RELEASE_MS = 250;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: GlbWasmKernel | null | undefined;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let forcedFallbackForTesting = false;

function clearGlbIdleTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 16-page linear WASM instance while keeping the compiled Module cached. */
export function disposeGlbWasmInstance(): void {
  clearGlbIdleTimer();
  cachedKernel = undefined;
}

function scheduleGlbIdleRelease(): void {
  clearGlbIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedKernel = undefined;
  }, GLB_WASM_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

function getGlbWasmModule(): WebAssembly.Module | null {
  if (forcedFallbackForTesting) return null;
  if (cachedModule !== undefined) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    cachedModule = new WebAssembly.Module(decodeGlbWasmBase64(GLB_WASM_BASE64));
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function tryGetGlbWasmKernel(): GlbWasmKernel | null {
  if (forcedFallbackForTesting) return null;
  if (cachedKernel !== undefined) {
    if (cachedKernel !== null) scheduleGlbIdleRelease();
    return cachedKernel;
  }
  const mod = getGlbWasmModule();
  if (!mod) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as RawGlbKernelExports;
    const buf = exports.memory.buffer;
    cachedKernel = {
      memU8: new Uint8Array(buf),
      memF32: new Float32Array(buf),
      memI16: new Int16Array(buf),
      memU16: new Uint16Array(buf),
      memF64: new Float64Array(buf),
      exports,
    };
    scheduleGlbIdleRelease();
    return cachedKernel;
  } catch {
    cachedKernel = null;
    return null;
  }
}

/** Returns true when synchronous GLB WAT/WASM acceleration is compiled and supported. */
export function isGlbWasmSupported(): boolean {
  return getGlbWasmModule() !== null;
}

/** Forces TS fallback execution in tests to verify parity and `workerd`-style fallback. */
export function setGlbWasmDisabled(disabled: boolean): void {
  forcedFallbackForTesting = disabled;
}

function readBounds(memF64: Float64Array): GlbVertexBounds {
  return {
    min: [memF64[0] as number, memF64[1] as number, memF64[2] as number],
    max: [memF64[3] as number, memF64[4] as number, memF64[5] as number],
    radius: Math.sqrt(memF64[6] as number),
  };
}

/** Pure TypeScript fallback for tight planar `vec3<f32>` finiteness & bounds scan. */
export function scanTightGlbPositionBoundsTs(positions: Float32Array): GlbVertexBounds {
  const vertexCount = Math.trunc(positions.length / 3);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let maxR2 = 0;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3] as number;
    const y = positions[i * 3 + 1] as number;
    const z = positions[i * 3 + 2] as number;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`model glb: non-finite vertex position at vertex ${i}`);
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    const r2 = x * x + y * y + z * z;
    if (r2 > maxR2) maxR2 = r2;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    radius: Math.sqrt(maxR2),
  };
}

/** Pure TypeScript fallback for interleaved 24 B stride de-interleave + finiteness/bounds. */
export function unpackInterleavedGlbVerticesTs(
  bytes: ArrayBuffer,
  absOffset: number,
  vertexCount: number,
  positions: Float32Array,
  normalsOct: Int16Array,
  uvs: Uint16Array,
  masks: Uint8Array,
): GlbVertexBounds {
  const dv = new DataView(bytes);
  const srcU8 = new Uint8Array(bytes);
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  for (let i = 0; i < vertexCount; i++) {
    const base = absOffset + i * stride;
    positions[i * 3] = dv.getFloat32(base, true);
    positions[i * 3 + 1] = dv.getFloat32(base + 4, true);
    positions[i * 3 + 2] = dv.getFloat32(base + 8, true);
    normalsOct[i * 2] = dv.getInt16(base + 12, true);
    normalsOct[i * 2 + 1] = dv.getInt16(base + 14, true);
    uvs[i * 2] = dv.getUint16(base + 16, true);
    uvs[i * 2 + 1] = dv.getUint16(base + 18, true);
    masks[i * 4] = srcU8[base + 20] as number;
    masks[i * 4 + 1] = srcU8[base + 21] as number;
    masks[i * 4 + 2] = srcU8[base + 22] as number;
    masks[i * 4 + 3] = srcU8[base + 23] as number;
  }
  return scanTightGlbPositionBoundsTs(positions);
}

/** Pure TypeScript fallback for verifying vertex index bounds. */
export function verifyGlbIndicesRangeTs(
  indices: Uint16Array | Uint32Array,
  vertexCount: number,
): void {
  for (let i = 0; i < indices.length; i++) {
    if ((indices[i] as number) >= vertexCount) {
      throw new Error(
        `model glb: vertex index ${indices[i]} out of range (vertexCount=${vertexCount})`,
      );
    }
  }
}

/**
 * Validates finiteness + computes tight AABB and origin-centred bounding radius for tightly
 * packed `vec3<f32>` positions (WASM-accelerated when available, TS fallback otherwise).
 */
export function scanTightGlbPositionBounds(positions: Float32Array): GlbVertexBounds {
  const vertexCount = Math.trunc(positions.length / 3);
  if (vertexCount <= 0) return scanTightGlbPositionBoundsTs(positions);
  const kernel = tryGetGlbWasmKernel();
  if (!kernel) {
    return scanTightGlbPositionBoundsTs(positions);
  }
  for (let offset = 0; offset < vertexCount; offset += GLB_WASM_MAX_TIGHT_POS_VERTS) {
    const chunk = Math.min(GLB_WASM_MAX_TIGHT_POS_VERTS, vertexCount - offset);
    kernel.memU8.set(
      new Uint8Array(positions.buffer, positions.byteOffset + offset * 12, chunk * 12),
      IN_OFFSET,
    );
    const bad = kernel.exports.scan_tight_bounds(chunk, offset === 0 ? 1 : 0);
    if (bad >= 0) {
      throw new Error(`model glb: non-finite vertex position at vertex ${offset + bad}`);
    }
  }
  return readBounds(kernel.memF64);
}

/**
 * Unpacks interleaved 24 B `MODEL_VERTEX_LAYOUT` vertices into planar TypedArrays and computes
 * tight AABB + origin-centred bounding radius (WASM-accelerated when available).
 */
export function unpackInterleavedGlbVertices(
  bytes: ArrayBuffer,
  absOffset: number,
  vertexCount: number,
  positions: Float32Array,
  normalsOct: Int16Array,
  uvs: Uint16Array,
  masks: Uint8Array,
): GlbVertexBounds {
  if (vertexCount <= 0) {
    return unpackInterleavedGlbVerticesTs(
      bytes,
      absOffset,
      vertexCount,
      positions,
      normalsOct,
      uvs,
      masks,
    );
  }
  const kernel = tryGetGlbWasmKernel();
  if (!kernel) {
    return unpackInterleavedGlbVerticesTs(
      bytes,
      absOffset,
      vertexCount,
      positions,
      normalsOct,
      uvs,
      masks,
    );
  }
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const contiguousSingleChunk =
    vertexCount <= GLB_WASM_MAX_DEINTERLEAVE_VERTS &&
    positions.buffer === normalsOct.buffer &&
    positions.buffer === uvs.buffer &&
    positions.buffer === masks.buffer &&
    positions.byteOffset === 0 &&
    normalsOct.byteOffset === vertexCount * 12 &&
    uvs.byteOffset === vertexCount * 16 &&
    masks.byteOffset === vertexCount * 20;

  for (let offset = 0; offset < vertexCount; offset += GLB_WASM_MAX_DEINTERLEAVE_VERTS) {
    const chunk = Math.min(GLB_WASM_MAX_DEINTERLEAVE_VERTS, vertexCount - offset);
    kernel.memU8.set(new Uint8Array(bytes, absOffset + offset * stride, chunk * stride), IN_OFFSET);
    const bad = kernel.exports.deinterleave_and_bounds(chunk, offset === 0 ? 1 : 0);
    if (bad >= 0) {
      throw new Error(`model glb: non-finite vertex position at vertex ${offset + bad}`);
    }
    if (contiguousSingleChunk) {
      new Uint8Array(positions.buffer).set(
        kernel.memU8.subarray(OUT_BASE, OUT_BASE + chunk * stride),
      );
    } else {
      const nrmI16Off = (OUT_BASE + chunk * 12) >>> 1;
      const uvU16Off = (OUT_BASE + chunk * 16) >>> 1;
      const mskByteOff = OUT_BASE + chunk * 20;
      positions.set(kernel.memF32.subarray(OUT_BASE_F32, OUT_BASE_F32 + chunk * 3), offset * 3);
      normalsOct.set(kernel.memI16.subarray(nrmI16Off, nrmI16Off + chunk * 2), offset * 2);
      uvs.set(kernel.memU16.subarray(uvU16Off, uvU16Off + chunk * 2), offset * 2);
      masks.set(kernel.memU8.subarray(mskByteOff, mskByteOff + chunk * 4), offset * 4);
    }
  }
  return readBounds(kernel.memF64);
}

/** Verifies every index in `indices` is strictly less than `vertexCount`. */
export function verifyGlbIndicesRange(
  indices: Uint16Array | Uint32Array,
  vertexCount: number,
): void {
  if (indices.length === 0) return;
  const kernel = tryGetGlbWasmKernel();
  if (!kernel) {
    verifyGlbIndicesRangeTs(indices, vertexCount);
    return;
  }
  const isU32 = indices instanceof Uint32Array;
  const elemBytes = isU32 ? 4 : 2;
  const maxChunk = isU32 ? GLB_WASM_MAX_U32_INDICES : GLB_WASM_MAX_U16_INDICES;
  for (let offset = 0; offset < indices.length; offset += maxChunk) {
    const chunk = Math.min(maxChunk, indices.length - offset);
    kernel.memU8.set(
      new Uint8Array(indices.buffer, indices.byteOffset + offset * elemBytes, chunk * elemBytes),
      IN_OFFSET,
    );
    const bad = isU32
      ? kernel.exports.verify_u32_indices(chunk, vertexCount)
      : kernel.exports.verify_u16_indices(chunk, vertexCount);
    if (bad >= 0) {
      const globalIdx = offset + bad;
      throw new Error(
        `model glb: vertex index ${indices[globalIdx]} out of range (vertexCount=${vertexCount})`,
      );
    }
  }
}
