// Lazy synchronous WebAssembly bridge and `atob`-free decoder for craft-slipstream packing
// (`packages/render/src/craft-slipstream/wasm/slipstream-kernel.wat`, Refs #736).
//
// `slipstream-kernel.wasm` is <= 4,096 bytes with zero external imports and a fixed 1-page
// (64 KiB) static linear memory (zero `memory.grow`), so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node. Restricted runtimes (`workerd`,
// missing `WebAssembly`, or forced test fallback) fall back cleanly to pure TypeScript.
import type { RingPos, RingSpec } from '@arcward/core';
import type { SlipstreamNodeRenderInput } from '../slipstream.ts';
import { CRAFT_SLIPSTREAM_KERNEL_WASM_B64 } from './bytes.ts';

interface CraftSlipstreamKernelExports {
  readonly mem: WebAssembly.Memory;
  deltaPosS(aTs0: number, aS: number, bTs0: number, bS: number, circM: number): number;
  cylinderCamRelDist(ds: number, du: number, h: number, camH: number, radiusM: number): number;
  packSlipstreamChunk(
    inCount: number,
    outCount: number,
    maxOut: number,
    circM: number,
    radiusM: number,
    viewTs0: number,
    viewS: number,
    viewU: number,
    camH: number,
    inNodesPtr: number,
    inValidPtr: number,
    outStoragePtr: number,
    outUniformsPtr: number,
  ): number;
  packSlipstreamUniforms(
    count: number,
    timeS: number,
    reducedMotion: number,
    tierId: number,
    speedMps: number,
    boostActive: number,
    starR: number,
    starG: number,
    starB: number,
    outUniformsPtr: number,
  ): void;
}

interface CraftSlipstreamWasmRuntime {
  readonly exports: CraftSlipstreamKernelExports;
  readonly u8: Uint8Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

// Static 64 KiB linear memory layout (must match slipstream-kernel.wat).
const OUT_UNIFORMS_PTR = 0; // 12 x f32 = 48 B (reserved 64 B)
const OUT_STORAGE_PTR = 64; // 16 x 8 x f32 = 512 B
const IN_VALID_PTR = 1024; // 512 x u8 = 512 B
const IN_NODES_PTR = 2048; // 512 x 12 x f64 = 49,152 B
const MIN_MEM_BYTES = 65_536;

const OUT_UNIFORMS_F32 = OUT_UNIFORMS_PTR >>> 2;
const OUT_STORAGE_F32 = OUT_STORAGE_PTR >>> 2;
const IN_NODES_F64 = IN_NODES_PTR >>> 3;

export const CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64 = 12;
export const CRAFT_SLIPSTREAM_WASM_MAX_CHUNK_NODES = 512;
const INITIAL_OBJECT_CHUNK_NODES = 64;
const MAX_PACKED_NODES = 16;
const UNIFORM_FLOATS = 12;
const NODE_STORAGE_FLOATS = 8;

// Pure-JS Base64 lookup table (`atob`-free, safe in Workers, Node, and restricted runtimes).
// Zero-initialized so '=' padding characters decode cleanly to 0.
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Uint8Array(128);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

/** Pure-JS `atob`-free Base64 decoder for embedded WASM kernel bytes. */
export function decodeCraftSlipstreamWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedRuntime: CraftSlipstreamWasmRuntime | null | undefined;
let forceFallback = false;

/** Forces pure-TypeScript fallback (differential parity testing). */
export function setCraftSlipstreamWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / restricted-runtime tests). */
export function resetCraftSlipstreamWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Reports whether the synchronous craft-slipstream WASM kernel compiled cleanly. */
export function isCraftSlipstreamWasmActive(): boolean {
  return getRuntime() !== null;
}

function getRuntime(): CraftSlipstreamWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeCraftSlipstreamWasmBase64(CRAFT_SLIPSTREAM_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as CraftSlipstreamKernelExports;
    if (
      !exports?.mem ||
      exports.mem.buffer.byteLength < MIN_MEM_BYTES ||
      typeof exports.packSlipstreamChunk !== 'function' ||
      typeof exports.packSlipstreamUniforms !== 'function' ||
      typeof exports.deltaPosS !== 'function' ||
      typeof exports.cylinderCamRelDist !== 'function'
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
export function deltaPosSSlipstreamWasm(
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

/** Scalar `Math.hypot(...cylinderCamRelPos(...))` wrapper for differential parity tests. */
export function cylinderCamRelDistWasm(
  ds: number,
  du: number,
  h: number,
  camH: number,
  radiusM: number,
): number | null {
  const rt = getRuntime();
  if (!rt) return null;
  return rt.exports.cylinderCamRelDist(ds, du, h, camH, radiusM);
}

function finalizeSlipstreamBuffers(
  rt: CraftSlipstreamWasmRuntime,
  uniformOut: Float32Array,
  storageOut: Float32Array,
  count: number,
  ring: Readonly<RingSpec>,
  tierId: number,
  speedMps: number,
  boostActive: boolean,
  timeS: number,
  reducedMotion: boolean,
): number {
  if (count <= 0) {
    return 0;
  }

  const starRgb = ring.star?.colorRGB;
  const starR = typeof starRgb?.[0] === 'number' ? starRgb[0] : Number.NaN;
  const starG = typeof starRgb?.[1] === 'number' ? starRgb[1] : Number.NaN;
  const starB = typeof starRgb?.[2] === 'number' ? starRgb[2] : Number.NaN;
  const safeTime = typeof timeS === 'number' ? timeS : Number.NaN;

  rt.exports.packSlipstreamUniforms(
    count,
    safeTime,
    reducedMotion ? 1 : 0,
    tierId,
    speedMps,
    boostActive ? 1 : 0,
    starR,
    starG,
    starB,
    OUT_UNIFORMS_PTR,
  );

  const f32 = rt.f32;
  const uniCopy = Math.min(uniformOut.length, UNIFORM_FLOATS);
  for (let i = 0; i < uniCopy; i++) {
    uniformOut[i] = f32[OUT_UNIFORMS_F32 + i] ?? 0;
  }

  const totalStorage = count * NODE_STORAGE_FLOATS;
  const storeCopy = Math.min(storageOut.length, totalStorage);
  for (let i = 0; i < storeCopy; i++) {
    storageOut[i] = f32[OUT_STORAGE_F32 + i] ?? 0;
  }

  return count;
}

/**
 * Zero-allocation WASM path for `packCraftSlipstreamInto`.
 * Returns `-1` when WASM is unavailable or fallback is forced; otherwise returns packed node
 * count (`0..16`), populating `uniformOut` and `storageOut` identically to pure TypeScript.
 */
export function packCraftSlipstreamIntoWasm(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  nodes: readonly SlipstreamNodeRenderInput[],
  ring: Readonly<RingSpec>,
  circM: number,
  radiusM: number,
  viewPos: Readonly<RingPos>,
  tierId: number,
  speedMps: number,
  boostActive: boolean,
  timeS: number,
  reducedMotion: boolean,
): number {
  const rt = getRuntime();
  if (!rt) return -1;

  const totalNodes = nodes.length;
  const viewTs0 = viewPos.ts0;
  const viewS = viewPos.s;
  const viewU = viewPos.u;
  const camH = viewPos.h === 0 ? 0 : viewPos.h;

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
      const item = nodes[offset + i];
      const pos = item?.pos;
      if (
        !pos ||
        typeof pos.ts0 !== 'number' ||
        typeof pos.s !== 'number' ||
        typeof pos.u !== 'number' ||
        typeof pos.h !== 'number'
      ) {
        u8[IN_VALID_PTR + i] = 0;
        base += CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64;
        continue;
      }

      u8[IN_VALID_PTR + i] = 1;
      f64[base] = pos.ts0;
      f64[base + 1] = pos.s;
      f64[base + 2] = pos.u;
      f64[base + 3] = pos.h;
      f64[base + 4] = typeof item.velS === 'number' ? item.velS : Number.NaN;
      f64[base + 5] = typeof item.velU === 'number' ? item.velU : Number.NaN;
      f64[base + 6] = typeof item.velH === 'number' ? item.velH : Number.NaN;
      f64[base + 7] = typeof item.rollRad === 'number' ? item.rollRad : Number.NaN;
      f64[base + 8] = typeof item.widthM === 'number' ? item.widthM : Number.NaN;
      f64[base + 9] = typeof item.lengthM === 'number' ? item.lengthM : Number.NaN;
      f64[base + 10] = typeof item.intensity === 'number' ? item.intensity : Number.NaN;
      f64[base + 11] = typeof item.boostFactor === 'number' ? item.boostFactor : Number.NaN;
      base += CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64;
    }

    count = rt.exports.packSlipstreamChunk(
      chunkLen,
      count,
      MAX_PACKED_NODES,
      circM,
      radiusM,
      viewTs0,
      viewS,
      viewU,
      camH,
      IN_NODES_PTR,
      IN_VALID_PTR,
      OUT_STORAGE_PTR,
      OUT_UNIFORMS_PTR,
    );
    offset += chunkLen;
    if (chunkCap < CRAFT_SLIPSTREAM_WASM_MAX_CHUNK_NODES) {
      chunkCap = Math.min(chunkCap * 4, CRAFT_SLIPSTREAM_WASM_MAX_CHUNK_NODES);
    }
  }

  return finalizeSlipstreamBuffers(
    rt,
    uniformOut,
    storageOut,
    count,
    ring,
    tierId,
    speedMps,
    boostActive,
    timeS,
    reducedMotion,
  );
}

/**
 * Direct flat typed-array batch entrypoint for zero-object-marshalling craft slipstream packing.
 * `nodeData` holds `nodeCount * 12` float64 values (`ts0, s, u, h, velS, velU, velH, rollRad,
 * widthM, lengthM, intensity, boostFactor`) and `nodeValid` holds `nodeCount` bytes (`1=valid`,
 * `0=skip`). Processes arbitrarily many nodes in fixed 512-node chunks with zero `memory.grow`
 * and zero heap allocations. Returns `-1` when WASM is unavailable.
 */
export function packCraftSlipstreamFlatWasm(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  nodeData: Float64Array,
  nodeValid: Uint8Array,
  nodeCount: number,
  ring: Readonly<RingSpec>,
  circM: number,
  radiusM: number,
  viewPos: Readonly<RingPos>,
  tierId: number,
  speedMps: number,
  boostActive: boolean,
  timeS: number,
  reducedMotion: boolean,
): number {
  const rt = getRuntime();
  if (!rt) return -1;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(radiusM) ||
    radiusM <= 1000 ||
    nodeCount <= 0 ||
    nodeData.length < nodeCount * CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64 ||
    nodeValid.length < nodeCount
  ) {
    return 0;
  }

  const f64 = rt.f64;
  const u8 = rt.u8;
  const viewTs0 = viewPos.ts0;
  const viewS = viewPos.s;
  const viewU = viewPos.u;
  const camH = viewPos.h === 0 ? 0 : viewPos.h;
  let count = 0;
  let offset = 0;

  while (offset < nodeCount && count < MAX_PACKED_NODES) {
    const remaining = nodeCount - offset;
    const chunkLen = Math.min(remaining, CRAFT_SLIPSTREAM_WASM_MAX_CHUNK_NODES);
    const srcFloatBase = offset * CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64;
    const floatCount = chunkLen * CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64;

    if (offset === 0 && nodeData.length === floatCount && nodeValid.length === chunkLen) {
      f64.set(nodeData, IN_NODES_F64);
      u8.set(nodeValid, IN_VALID_PTR);
    } else {
      for (let i = 0; i < floatCount; i++) {
        f64[IN_NODES_F64 + i] = nodeData[srcFloatBase + i] ?? Number.NaN;
      }
      for (let i = 0; i < chunkLen; i++) {
        u8[IN_VALID_PTR + i] = nodeValid[offset + i] ?? 0;
      }
    }

    count = rt.exports.packSlipstreamChunk(
      chunkLen,
      count,
      MAX_PACKED_NODES,
      circM,
      radiusM,
      viewTs0,
      viewS,
      viewU,
      camH,
      IN_NODES_PTR,
      IN_VALID_PTR,
      OUT_STORAGE_PTR,
      OUT_UNIFORMS_PTR,
    );
    offset += chunkLen;
  }

  return finalizeSlipstreamBuffers(
    rt,
    uniformOut,
    storageOut,
    count,
    ring,
    tierId,
    speedMps,
    boostActive,
    timeS,
    reducedMotion,
  );
}
