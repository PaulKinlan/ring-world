// Zero-import synchronous WASM loader for `ModelPass` frustum cull, LOD bucketing & packing.
// Memory layout matches `packages/render/src/models/wasm/cull-pack-kernel.wat` (27 fixed pages).
import { MODELS_CULL_PACK_WASM_B64 } from './wasm/bytes.ts';

export const MODELS_WASM_MEMORY_PAGES = 27;
export const MODELS_WASM_MAX_MODELS = 256;
export const MODELS_WASM_MAX_INSTANCES = 16_384;
export const MODELS_WASM_BUCKETS_PER_MODEL = 15; // 3 LODs * 5 classes
export const MODELS_WASM_MAX_BUCKETS = MODELS_WASM_MAX_MODELS * MODELS_WASM_BUCKETS_PER_MODEL; // 3,840
export const MODELS_WASM_INSTANCE_STRIDE = 8;

const OFF_RES = 0x0000;
const OFF_MISSING_FLAGS = 0x0100;
const OFF_RADII = 0x0200;
const OFF_BUCKET_START = 0x4200;
const OFF_INSTANCES = 0x27c00;
const OFF_STAGING = 0xa7c00;

export interface ModelsCullPackWasmKernel {
  readonly memory: WebAssembly.Memory;
  /** [totalEntries, maxModel, anyMissing, visibleEntries]. */
  readonly res: Int32Array;
  /** Per-model unknown-radius flags written by `pass1CullCount` (256 u8s). */
  readonly missingFlags: Uint8Array;
  /** Per-model radius cache (`-1` = unknown, `0` = unloaded, `> 0` = radius in metres). */
  readonly radii: Float32Array;
  /** Prefix-sum start offsets (`3,841` u32s). */
  readonly bucketStart: Uint32Array;
  /** Input instances (`MAX_INSTANCES * 8` f32s). */
  readonly instances: Float32Array;
  /** Packed GPU output entries (`MAX_INSTANCES * 2 * 8` f32s). */
  readonly staging: Float32Array;
  pass1CullCount(
    n: number,
    heightPx: number,
    focal: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    ux: number,
    uy: number,
    uz: number,
    tanX: number,
    tanY: number,
    invX: number,
    invY: number,
    bandOctaves: number,
    levels: number,
    t0: number,
    t1: number,
    edgeRatio: number,
  ): number;
  pass2Pack(n: number): number;
}

interface RawKernelExports {
  memory: WebAssembly.Memory;
  pass1_cull_count(
    n: number,
    heightPx: number,
    focal: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    ux: number,
    uy: number,
    uz: number,
    tanX: number,
    tanY: number,
    invX: number,
    invY: number,
    bandOctaves: number,
    levels: number,
    t0: number,
    t1: number,
    edgeRatio: number,
  ): number;
  pass2_pack(n: number): number;
}

/** Decodes embedded base64 `.wasm` bytes without relying on Node `Buffer`. */
export function decodeModelsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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
    throw new Error('Cannot decode models WASM bytes: neither atob nor Buffer is available');
  }
  const buf = B.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

let cachedKernel: ModelsCullPackWasmKernel | null | undefined;
let forcedFallbackForTesting = false;

/** Forces the JS fallback path in `ModelPass` (testing `workerd` CSP behavior). */
export function setModelsCullPackWasmFallbackForTesting(disabled: boolean): void {
  forcedFallbackForTesting = disabled;
}

function buildKernel(): ModelsCullPackWasmKernel | null {
  try {
    const bytes = decodeModelsWasmBase64(MODELS_CULL_PACK_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as RawKernelExports;
    const buf = exp.memory.buffer;
    return {
      memory: exp.memory,
      res: new Int32Array(buf, OFF_RES, 4),
      missingFlags: new Uint8Array(buf, OFF_MISSING_FLAGS, MODELS_WASM_MAX_MODELS),
      radii: new Float32Array(buf, OFF_RADII, MODELS_WASM_MAX_MODELS),
      bucketStart: new Uint32Array(buf, OFF_BUCKET_START, MODELS_WASM_MAX_BUCKETS + 1),
      instances: new Float32Array(
        buf,
        OFF_INSTANCES,
        MODELS_WASM_MAX_INSTANCES * MODELS_WASM_INSTANCE_STRIDE,
      ),
      staging: new Float32Array(
        buf,
        OFF_STAGING,
        MODELS_WASM_MAX_INSTANCES * 2 * MODELS_WASM_INSTANCE_STRIDE,
      ),
      pass1CullCount: exp.pass1_cull_count,
      pass2Pack: exp.pass2_pack,
    };
  } catch {
    return null;
  }
}

/**
 * Returns the cached synchronous zero-import WASM kernel, or `null` when runtime CSP
 * blocks `new WebAssembly.Module` (e.g., Cloudflare `workerd`).
 */
export function getModelsCullPackWasmKernel(): ModelsCullPackWasmKernel | null {
  if (forcedFallbackForTesting) return null;
  if (cachedKernel === undefined) {
    cachedKernel = buildKernel();
  }
  return cachedKernel;
}
