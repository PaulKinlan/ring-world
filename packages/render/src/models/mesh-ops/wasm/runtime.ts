// Bounded zero-import WASM v128 SIMD loader and scratch workspace runner
// for packages/render/src/models/mesh-ops/.
// Linear memory is bounded `(memory 4 256)` = 256 KiB..16 MiB, failing closed to null
// on unsupported SIMD (`CompileError`) or memory cap (`RangeError`) so callers
// seamlessly fall back to the pure TS implementation.
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../../../wasm-idle.ts';
import { MESH_OPS_KERNEL_WASM_B64 } from './bytes.ts';

export const MESH_OPS_WASM_PAGE_BYTES = 65_536;
export const MESH_OPS_WASM_MIN_PAGES = 4;
export const MESH_OPS_WASM_MAX_PAGES = 256;
export const MESH_OPS_WASM_MAX_BYTES = MESH_OPS_WASM_MAX_PAGES * MESH_OPS_WASM_PAGE_BYTES;

interface MeshOpsRawExports {
  memory: WebAssembly.Memory;
  compute_tri_faces_simd(
    triCount: number,
    posPtr: number,
    idxPtr: number,
    triDataPtr: number,
    orientMode: number,
    hintPtr: number,
    cx: number,
    cy: number,
    cz: number,
  ): number;
  build_csr(
    vertCount: number,
    triCount: number,
    idxPtr: number,
    countsPtr: number,
    offsetsPtr: number,
    cursorPtr: number,
    adjPtr: number,
  ): number;
  accumulate_crease_normals_simd(
    triCount: number,
    idxPtr: number,
    offsetsPtr: number,
    adjPtr: number,
    triDataPtr: number,
    creaseCos: number,
    outCornerNormPtr: number,
  ): void;
}

export interface MeshOpsWasmKernel {
  readonly memory: WebAssembly.Memory;
  readonly exports: MeshOpsRawExports;
  runCornerNormals(
    positions: Float32Array,
    vertCount: number,
    indices: Uint32Array,
    triCount: number,
    creaseCos: number,
    orientMode: 0 | 1 | 2,
    hints: Float32Array | null,
    center: readonly [number, number, number],
  ): Float32Array | null;
}

function align16(offset: number): number {
  return (offset + 15) & ~15;
}

/** Decodes embedded base64 `.wasm` bytes without relying on Node `Buffer`. */
export function decodeMeshOpsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const B = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (!B) {
    throw new Error('Cannot decode mesh-ops WASM bytes: neither atob nor Buffer is available');
  }
  const buf = B.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function ensureWasmBytes(mem: WebAssembly.Memory, neededBytes: number): boolean {
  if (!Number.isFinite(neededBytes) || neededBytes <= 0 || neededBytes > MESH_OPS_WASM_MAX_BYTES) {
    return false;
  }
  const currentBytes = mem.buffer.byteLength;
  if (neededBytes <= currentBytes) return true;
  const pagesNeeded = Math.ceil((neededBytes - currentBytes) / MESH_OPS_WASM_PAGE_BYTES);
  try {
    mem.grow(pagesNeeded);
    return mem.buffer.byteLength >= neededBytes;
  } catch {
    return false;
  }
}

function createKernelFromModule(mod: WebAssembly.Module): MeshOpsWasmKernel | null {
  let exports: MeshOpsRawExports;
  try {
    const inst = new WebAssembly.Instance(mod);
    exports = inst.exports as unknown as MeshOpsRawExports;
  } catch {
    return null;
  }
  const mem = exports.memory;

  return {
    memory: mem,
    exports,
    runCornerNormals(
      positions,
      vertCount,
      indices,
      triCount,
      creaseCos,
      orientMode,
      hints,
      center,
    ): Float32Array | null {
      if (vertCount <= 0 || triCount <= 0) return new Float32Array(0);
      const nCorners = triCount * 3;
      // +4 B padding on positions and hints guarantees in-bounds unaligned v128.load at tail.
      let cursor = 0;
      const posPtr = cursor;
      cursor = align16(posPtr + vertCount * 12 + 4);
      const idxPtr = cursor;
      cursor = align16(idxPtr + nCorners * 4);
      const hintPtr = cursor;
      cursor = align16(hintPtr + (orientMode === 2 && hints ? nCorners * 4 + 4 : 4));
      const triDataPtr = cursor;
      cursor = align16(triDataPtr + triCount * 32);
      const countsPtr = cursor;
      cursor = align16(countsPtr + vertCount * 4);
      const offsetsPtr = cursor;
      cursor = align16(offsetsPtr + (vertCount + 1) * 4);
      const cursorPtr = cursor;
      cursor = align16(cursorPtr + vertCount * 4);
      const adjPtr = cursor;
      cursor = align16(adjPtr + nCorners * 4);
      const outCornerNormPtr = cursor;
      const totalBytes = align16(outCornerNormPtr + nCorners * 12);

      if (!ensureWasmBytes(mem, totalBytes)) {
        return null;
      }

      const buf = mem.buffer;
      const f32 = new Float32Array(buf);
      const u32 = new Uint32Array(buf);

      f32.set(positions.subarray(0, vertCount * 3), posPtr >>> 2);
      f32[(posPtr + vertCount * 12) >>> 2] = 0;
      u32.set(indices.subarray(0, nCorners), idxPtr >>> 2);

      if (orientMode === 2 && hints) {
        f32.set(hints.subarray(0, nCorners), hintPtr >>> 2);
        f32[(hintPtr + nCorners * 4) >>> 2] = 0;
      }

      exports.compute_tri_faces_simd(
        triCount,
        posPtr,
        idxPtr,
        triDataPtr,
        orientMode,
        hintPtr,
        center[0],
        center[1],
        center[2],
      );

      if (orientMode !== 0) {
        const idxBase = idxPtr >>> 2;
        indices.set(u32.subarray(idxBase, idxBase + nCorners));
      }

      exports.build_csr(vertCount, triCount, idxPtr, countsPtr, offsetsPtr, cursorPtr, adjPtr);
      exports.accumulate_crease_normals_simd(
        triCount,
        idxPtr,
        offsetsPtr,
        adjPtr,
        triDataPtr,
        creaseCos,
        outCornerNormPtr,
      );

      const outBase = outCornerNormPtr >>> 2;
      return f32.slice(outBase, outBase + nCorners * 3);
    },
  };
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: MeshOpsWasmKernel | null | undefined;
let compiledBytesCache: Uint8Array<ArrayBuffer> | null = null;
let wasmEnabledOverride: boolean | null = null;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the mesh-ops WASM instance while keeping the compiled Module cached. */
export function disposeMeshOpsWasmInstance(): void {
  idleCtrl.dispose();
}

/** Enables or disables the WASM kernel for fallback parity testing. */
export function setMeshOpsWasmEnabledForTests(enabled: boolean | null): void {
  wasmEnabledOverride = enabled;
}

/** Returns the cached `mesh-ops` v128 WASM kernel, or `null` when unavailable. */
export function getMeshOpsWasmKernel(): MeshOpsWasmKernel | null {
  if (wasmEnabledOverride === false) return null;
  if (cachedKernel !== undefined) {
    if (cachedKernel !== null) idleCtrl.touch();
    return cachedKernel;
  }
  try {
    if (!cachedModule) {
      if (!compiledBytesCache) {
        compiledBytesCache = decodeMeshOpsWasmBase64(MESH_OPS_KERNEL_WASM_B64);
      }
      cachedModule = new WebAssembly.Module(compiledBytesCache);
    }
    cachedKernel = createKernelFromModule(cachedModule);
  } catch {
    cachedKernel = null;
  }
  if (cachedKernel !== null) idleCtrl.touch();
  return cachedKernel;
}

/** Instantiates a fresh non-cached kernel (for fault-injection and memory-bound tests). */
export function createIsolatedMeshOpsWasmKernel(
  overrideBytes?: Uint8Array<ArrayBuffer>,
): MeshOpsWasmKernel | null {
  try {
    const bytes = overrideBytes ?? decodeMeshOpsWasmBase64(MESH_OPS_KERNEL_WASM_B64);
    return createKernelFromModule(new WebAssembly.Module(bytes));
  } catch {
    return null;
  }
}
