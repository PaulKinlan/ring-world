// Lazy synchronous WebAssembly bridge and `atob`-free decoder for sky-trails packing
// (`packages/render/src/sky-trails/wasm/trails-kernel.wat`, Refs #736).
//
// `trails-kernel.wasm` is <= 4,096 bytes with zero external imports and a fixed 1-page (64 KiB)
// static linear memory (zero `memory.grow`), so `new WebAssembly.Module` compiles synchronously
// on browser main threads, Web Workers, and Node. Restricted runtimes (`workerd`, missing
// `WebAssembly`, or forced test fallback) fall back cleanly to pure TypeScript.
import type { ViewState } from '@arcward/core';
import type { SkyTrailNodeInput } from '../trails.ts';
import { SKY_TRAILS_KERNEL_WASM_B64 } from './bytes.ts';

interface SkyTrailsKernelExports {
  readonly mem: WebAssembly.Memory;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, circM: number): number;
  packTrailChunk(
    inCount: number,
    outCount: number,
    maxOut: number,
    circM: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    inNodesPtr: number,
    inKindsPtr: number,
    outStoragePtr: number,
  ): number;
  packTrailUniforms(
    count: number,
    timeS: number,
    reducedMotion: number,
    outUniformsPtr: number,
  ): void;
}

interface SkyTrailsWasmRuntime {
  readonly exports: SkyTrailsKernelExports;
  readonly u8: Uint8Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

// Static 64 KiB linear memory layout (must match trails-kernel.wat).
const OUT_UNIFORMS_PTR = 0; // 12 x f32 = 48 B (reserved 64 B)
const OUT_STORAGE_PTR = 64; // 16 x 12 x f32 = 768 B (reserved 1,024 B)
const IN_KINDS_PTR = 1088; // 512 x u8 = 512 B
const IN_NODES_PTR = 2048; // 512 x 12 x f64 = 49,152 B
const MIN_MEM_BYTES = 65_536;

const OUT_UNIFORMS_F32 = OUT_UNIFORMS_PTR >>> 2;
const OUT_STORAGE_F32 = OUT_STORAGE_PTR >>> 2;
const IN_NODES_F64 = IN_NODES_PTR >>> 3;

export const SKY_TRAIL_WASM_NODE_STRIDE_F64 = 12;
export const SKY_TRAIL_WASM_MAX_CHUNK_NODES = 512;
const INITIAL_OBJECT_CHUNK_NODES = 64;
const MAX_PACKED_NODES = 16;
const UNIFORM_FLOATS = 12;
const NODE_STORAGE_FLOATS = 12;
const KIND_INVALID = 255;

// Pure-JS Base64 lookup table (`atob`-free, safe in Workers, Node, and restricted runtimes).
// Initialized to 0 so '=' padding characters decode cleanly to 0 without masking bugs.
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Uint8Array(128);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free Base64 decoder for embedded WASM kernel bytes. */
export function decodeSkyTrailsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const c1 = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const c2 = B64_LUT[b64.charCodeAt(i + 2)] ?? 0;
    const c3 = B64_LUT[b64.charCodeAt(i + 3)] ?? 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (o < outLen) out[o++] = (triple >>> 16) & 0xff;
    if (o < outLen) out[o++] = (triple >>> 8) & 0xff;
    if (o < outLen) out[o++] = triple & 0xff;
  }
  return out;
}

let cachedRuntime: SkyTrailsWasmRuntime | null | undefined;
let forceFallback = false;

/** Forces pure-TypeScript fallback (differential parity testing). */
export function setSkyTrailsWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / restricted-runtime tests). */
export function resetSkyTrailsWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Reports whether the synchronous sky-trails WASM kernel compiled and initialized cleanly. */
export function isSkyTrailsWasmActive(): boolean {
  return getRuntime() !== null;
}

function getRuntime(): SkyTrailsWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeSkyTrailsWasmBase64(SKY_TRAILS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as SkyTrailsKernelExports;
    if (
      !exports?.mem ||
      exports.mem.buffer.byteLength < MIN_MEM_BYTES ||
      typeof exports.packTrailChunk !== 'function' ||
      typeof exports.packTrailUniforms !== 'function' ||
      typeof exports.deltaPosS !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      u8: new Uint8Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

/** Scalar `deltaPosS` wrapper for differential testing against `@arcward/core`. */
export function deltaPosSWasm(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  circM: number,
): number | null {
  const rt = getRuntime();
  if (!rt) return null;
  return rt.exports.deltaPosS(aTs0, aS, bTs0, bS, circM);
}

function copyPackedResults(
  rt: SkyTrailsWasmRuntime,
  uniforms: Float32Array,
  storage: Float32Array,
  count: number,
  timeS: number,
  reducedMotion: boolean,
): number {
  const safeTime = typeof timeS === 'number' ? timeS : Number.NaN;
  const reducedInt = reducedMotion ? 1 : 0;
  rt.exports.packTrailUniforms(count, safeTime, reducedInt, OUT_UNIFORMS_PTR);

  if (count <= 0) {
    uniforms.fill(0);
    return 0;
  }

  const f32 = rt.f32;
  const uniCopy = Math.min(uniforms.length, UNIFORM_FLOATS);
  for (let i = 0; i < uniCopy; i++) {
    uniforms[i] = f32[OUT_UNIFORMS_F32 + i] ?? 0;
  }

  const totalStorage = count * NODE_STORAGE_FLOATS;
  const storeCopy = Math.min(storage.length, totalStorage);
  for (let i = 0; i < storeCopy; i++) {
    storage[i] = f32[OUT_STORAGE_F32 + i] ?? 0;
  }

  return count;
}

/**
 * Zero-allocation WASM path for `packSkyTrailsInto`.
 * Returns `-1` when WASM is unavailable or fallback is forced; otherwise returns packed instance
 * count (`0..16`), having populated `uniforms` and `storage` identically to pure TypeScript.
 */
export function packSkyTrailsIntoWasm(
  uniforms: Float32Array,
  storage: Float32Array,
  nodes: readonly SkyTrailNodeInput[],
  circM: number,
  view: ViewState,
  timeS: number,
  reducedMotion: boolean,
): number {
  const rt = getRuntime();
  if (!rt) return -1;

  const totalNodes = nodes.length;
  const viewTs0 = typeof view.ts0 === 'number' ? view.ts0 : Number.NaN;
  const viewS = typeof view.s === 'number' ? view.s : Number.NaN;
  const viewU = typeof view.u === 'number' ? view.u : Number.NaN;

  const f64 = rt.f64;
  const u8 = rt.u8;
  let count = 0;
  let offset = 0;
  let chunkCap = INITIAL_OBJECT_CHUNK_NODES;

  while (offset < totalNodes && count < MAX_PACKED_NODES) {
    const remaining = totalNodes - offset;
    const chunkLen = Math.min(remaining, chunkCap);
    let base = IN_NODES_F64;

    for (let i = 0; i < chunkLen; i++) {
      const node = nodes[offset + i];
      const pos = node?.pos;
      if (
        !pos ||
        typeof pos.ts0 !== 'number' ||
        typeof pos.s !== 'number' ||
        typeof pos.u !== 'number' ||
        typeof pos.h !== 'number'
      ) {
        u8[IN_KINDS_PTR + i] = KIND_INVALID;
        base += SKY_TRAIL_WASM_NODE_STRIDE_F64;
        continue;
      }

      u8[IN_KINDS_PTR + i] = node.kind === 'glider' ? 1 : 0;
      f64[base] = pos.ts0;
      f64[base + 1] = pos.s;
      f64[base + 2] = pos.u;
      f64[base + 3] = pos.h;
      f64[base + 4] = typeof node.tanS === 'number' ? node.tanS : Number.NaN;
      f64[base + 5] = typeof node.tanU === 'number' ? node.tanU : Number.NaN;
      f64[base + 6] = typeof node.tanH === 'number' ? node.tanH : Number.NaN;
      f64[base + 7] = typeof node.lengthM === 'number' ? node.lengthM : Number.NaN;
      f64[base + 8] = typeof node.widthM === 'number' ? node.widthM : Number.NaN;
      f64[base + 9] = typeof node.curveU === 'number' ? node.curveU : Number.NaN;
      f64[base + 10] = typeof node.intensity === 'number' ? node.intensity : Number.NaN;
      f64[base + 11] = typeof node.phaseSeed === 'number' ? node.phaseSeed : 0;
      base += SKY_TRAIL_WASM_NODE_STRIDE_F64;
    }

    count = rt.exports.packTrailChunk(
      chunkLen,
      count,
      MAX_PACKED_NODES,
      circM,
      viewTs0,
      viewS,
      viewU,
      IN_NODES_PTR,
      IN_KINDS_PTR,
      OUT_STORAGE_PTR,
    );
    offset += chunkLen;
    if (chunkCap < SKY_TRAIL_WASM_MAX_CHUNK_NODES) {
      chunkCap = Math.min(chunkCap * 4, SKY_TRAIL_WASM_MAX_CHUNK_NODES);
    }
  }

  return copyPackedResults(rt, uniforms, storage, count, timeS, reducedMotion);
}

/**
 * Direct flat typed-array batch entrypoint for zero-object-marshalling sky-trail packing.
 * `nodeData` holds `nodeCount * 12` float64 values (`ts0, s, u, h, tanS, tanU, tanH, lengthM,
 * widthM, curveU, intensity, phaseSeed`) and `nodeKinds` holds `nodeCount` bytes (`0=cargo`,
 * `1=glider`, `>=2=skip`). Processes arbitrarily many nodes in fixed 512-node chunks with zero
 * `memory.grow` and zero heap allocations. Returns `-1` when WASM is unavailable.
 */
export function packSkyTrailsFlatWasm(
  uniforms: Float32Array,
  storage: Float32Array,
  nodeData: Float64Array,
  nodeKinds: Uint8Array,
  nodeCount: number,
  circM: number,
  viewTs0: number,
  viewS: number,
  viewU: number,
  timeS: number,
  reducedMotion: boolean,
): number {
  const rt = getRuntime();
  if (!rt) return -1;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    nodeCount <= 0 ||
    nodeData.length < nodeCount * SKY_TRAIL_WASM_NODE_STRIDE_F64 ||
    nodeKinds.length < nodeCount
  ) {
    uniforms.fill(0);
    return 0;
  }

  const f64 = rt.f64;
  const u8 = rt.u8;
  let count = 0;
  let offset = 0;

  while (offset < nodeCount && count < MAX_PACKED_NODES) {
    const remaining = nodeCount - offset;
    const chunkLen = Math.min(remaining, SKY_TRAIL_WASM_MAX_CHUNK_NODES);
    const srcFloatBase = offset * SKY_TRAIL_WASM_NODE_STRIDE_F64;
    const floatCount = chunkLen * SKY_TRAIL_WASM_NODE_STRIDE_F64;

    if (offset === 0 && nodeData.length === floatCount && nodeKinds.length === chunkLen) {
      f64.set(nodeData, IN_NODES_F64);
      u8.set(nodeKinds, IN_KINDS_PTR);
    } else {
      for (let i = 0; i < floatCount; i++) {
        f64[IN_NODES_F64 + i] = nodeData[srcFloatBase + i] ?? Number.NaN;
      }
      for (let i = 0; i < chunkLen; i++) {
        u8[IN_KINDS_PTR + i] = nodeKinds[offset + i] ?? KIND_INVALID;
      }
    }

    count = rt.exports.packTrailChunk(
      chunkLen,
      count,
      MAX_PACKED_NODES,
      circM,
      viewTs0,
      viewS,
      viewU,
      IN_NODES_PTR,
      IN_KINDS_PTR,
      OUT_STORAGE_PTR,
    );
    offset += chunkLen;
  }

  return copyPackedResults(rt, uniforms, storage, count, timeS, reducedMotion);
}
