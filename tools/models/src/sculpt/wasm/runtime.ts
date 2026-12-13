// Lazy-cached bounded WAT/WASM v128 SIMD kernel loaders for tools/models/src/sculpt/.
// Fail closed to `null` on unsupported SIMD (`CompileError`) or bounded memory exhaustion
// (`RangeError`, > 16 MiB on subd/taubin, > 32 MiB on sdf/surface-nets).
import { SCULPT_SDF_NETS_WASM_B64, SCULPT_SUBD_TAUBIN_WASM_B64 } from './bytes.ts';

export const SCULPT_WASM_PAGE_BYTES = 65_536;
export const SUBD_TAUBIN_MIN_PAGES = 4;
export const SUBD_TAUBIN_MAX_PAGES = 256;
export const SUBD_TAUBIN_MAX_BYTES = SUBD_TAUBIN_MAX_PAGES * SCULPT_WASM_PAGE_BYTES;
export const SDF_NETS_MIN_PAGES = 16;
export const SDF_NETS_MAX_PAGES = 512;
export const SDF_NETS_MAX_BYTES = SDF_NETS_MAX_PAGES * SCULPT_WASM_PAGE_BYTES;

export interface SubdTaubinRawExports {
  memory: WebAssembly.Memory;
  taubin_smooth_simd(
    vertCount: number,
    posAPtr: number,
    posBPtr: number,
    offsetsPtr: number,
    adjPtr: number,
    lockPtr: number,
    iterations: number,
    lambda: number,
    mu: number,
  ): void;
  cc_face_points_simd(
    faceCount: number,
    posPtr: number,
    faceOffsetsPtr: number,
    faceVertsPtr: number,
    outFacePtsPtr: number,
  ): void;
  cc_edge_points_simd(
    edgeCount: number,
    posPtr: number,
    facePtsPtr: number,
    edgeIdxPtr: number,
    edgeSharpPtr: number,
    outEdgePtsPtr: number,
  ): void;
  cc_vert_points_simd(
    vertCount: number,
    posPtr: number,
    facePtsPtr: number,
    vFaceOffPtr: number,
    vFaceAdjPtr: number,
    edgeIdxPtr: number,
    vEdgeOffPtr: number,
    vEdgeAdjPtr: number,
    vRulePtr: number,
    outVertPtsPtr: number,
  ): void;
  loop_edge_points_simd(
    edgeCount: number,
    posPtr: number,
    loopEdgePtr: number,
    edgeSharpPtr: number,
    outEdgePtsPtr: number,
  ): void;
  loop_vert_points_simd(
    vertCount: number,
    posPtr: number,
    nbrOffPtr: number,
    nbrAdjPtr: number,
    vRulePtr: number,
    betaLutPtr: number,
    betaLutLen: number,
    outVertPtsPtr: number,
  ): void;
}

export interface SdfNetsRawExports {
  memory: WebAssembly.Memory;
  eval_sdf_grid_simd(
    nx: number,
    ny: number,
    nz: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    opCount: number,
    opsPtr: number,
    paramsPtr: number,
    outGridPtr: number,
    coordStackPtr: number,
    valStackPtr: number,
  ): void;
  surface_nets_extract(
    nx: number,
    ny: number,
    nz: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    gridPtr: number,
    cellVertPtr: number,
    edgeLUTPtr: number,
    outPosPtr: number,
    outIdxPtr: number,
    countsOutPtr: number,
  ): void;
}

export function align16(offset: number): number {
  return (offset + 15) & ~15;
}

/** Decodes base64 WASM bytes safely across Node and browser runtimes. */
export function decodeSculptWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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
    throw new Error('Cannot decode sculpt WASM bytes: neither atob nor Buffer is available');
  }
  const buf = B.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

/** Ensures WASM linear memory holds at least `neededBytes` within `maxBytes`. */
export function ensureSculptWasmBytes(
  mem: WebAssembly.Memory,
  neededBytes: number,
  maxBytes: number,
): boolean {
  if (!Number.isFinite(neededBytes) || neededBytes <= 0 || neededBytes > maxBytes) {
    return false;
  }
  const current = mem.buffer.byteLength;
  if (neededBytes <= current) return true;
  const pages = Math.ceil((neededBytes - current) / SCULPT_WASM_PAGE_BYTES);
  try {
    mem.grow(pages);
    return mem.buffer.byteLength >= neededBytes;
  } catch {
    return false;
  }
}

function instantiateRaw<T>(bytes: Uint8Array<ArrayBuffer>): T | null {
  try {
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    return inst.exports as unknown as T;
  } catch {
    return null;
  }
}

let subdTaubinCached: SubdTaubinRawExports | null | undefined;
let sdfNetsCached: SdfNetsRawExports | null | undefined;
let wasmEnabledOverride: boolean | null = null;

/** Enables or disables sculpt WASM acceleration for TS fallback parity tests. */
export function setSculptWasmEnabledForTests(enabled: boolean | null): void {
  wasmEnabledOverride = enabled;
}

/** Returns cached `subd-taubin-kernel` exports, or `null` when disabled/unsupported. */
export function getSubdTaubinWasm(): SubdTaubinRawExports | null {
  if (wasmEnabledOverride === false) return null;
  if (subdTaubinCached !== undefined) return subdTaubinCached;
  try {
    subdTaubinCached = instantiateRaw<SubdTaubinRawExports>(
      decodeSculptWasmBase64(SCULPT_SUBD_TAUBIN_WASM_B64),
    );
  } catch {
    subdTaubinCached = null;
  }
  return subdTaubinCached;
}

/** Returns cached `sdf-nets-kernel` exports, or `null` when disabled/unsupported. */
export function getSdfNetsWasm(): SdfNetsRawExports | null {
  if (wasmEnabledOverride === false) return null;
  if (sdfNetsCached !== undefined) return sdfNetsCached;
  try {
    sdfNetsCached = instantiateRaw<SdfNetsRawExports>(
      decodeSculptWasmBase64(SCULPT_SDF_NETS_WASM_B64),
    );
  } catch {
    sdfNetsCached = null;
  }
  return sdfNetsCached;
}

/** Isolated uncached kernel instantiation for memory-bound & CompileError tests. */
export function createIsolatedSubdTaubinWasm(
  overrideBytes?: Uint8Array<ArrayBuffer>,
): SubdTaubinRawExports | null {
  try {
    return instantiateRaw<SubdTaubinRawExports>(
      overrideBytes ?? decodeSculptWasmBase64(SCULPT_SUBD_TAUBIN_WASM_B64),
    );
  } catch {
    return null;
  }
}

/** Isolated uncached SDF/Surface-Nets kernel instantiation for tests. */
export function createIsolatedSdfNetsWasm(
  overrideBytes?: Uint8Array<ArrayBuffer>,
): SdfNetsRawExports | null {
  try {
    return instantiateRaw<SdfNetsRawExports>(
      overrideBytes ?? decodeSculptWasmBase64(SCULPT_SDF_NETS_WASM_B64),
    );
  } catch {
    return null;
  }
}
