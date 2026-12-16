// Zero-import synchronous WASM bridge for `packages/render/src/rim-wall-plumes/model.ts`.
// Pure-JS LUT base64 decode (no runtime external decoders), static 1-page memory (0 memory.grow),
// zero heap allocations per frame, and seamless pure-TS fallback.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { RIM_WALL_PLUMES_KERNEL_WASM_B64 } from './bytes.ts';

export const RIM_WALL_PLUMES_WASM_MAX_BYTES = 4096;
export const RIM_WALL_PLUMES_WASM_MAX_PAGES = 1;
const MAX_WASM_INSTANCES = 96;
const INSTANCE_FLOATS = 12;

interface RimWallPlumesWasmExports {
  readonly mem: WebAssembly.Memory;
  pack_plumes(
    seedLo: number,
    maxInstances: number,
    isEndCap: number,
    pairs: number,
    baseCellS: number,
    camS: number,
    camU: number,
    camH: number,
    halfWidthM: number,
    circM: number,
    maxWallDistM: number,
    cellSpanS: number,
    maxAlongDistM: number,
    heightCeilingM: number,
    tanHalfX: number,
    tanHalfY: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    rz: number,
    ux: number,
    uy: number,
    uz: number,
  ): number;
}

export interface RimWallPlumesWasmRuntime {
  readonly wasmByteLength: number;
  readonly outI32: Int32Array;
  readonly outF64: Float64Array;
  readonly outF32: Float32Array;
  readonly exports: RimWallPlumesWasmExports;
}

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Decodes base64 bytes using pure JS so Browser/Worker/Node environments never rely on globals. */
export function decodeRimWallPlumesWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function getRimWallPlumesWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeRimWallPlumesWasmB64(RIM_WALL_PLUMES_KERNEL_WASM_B64);
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;
let cachedRuntime: RimWallPlumesWasmRuntime | null | undefined;

export function disposeRimWallPlumesWasmInstance(): void {
  idleCtrl.clear();
  if (cachedRuntime) {
    cachedRuntime = undefined;
  }
}

const idleCtrl = createWasmIdleController(
  disposeRimWallPlumesWasmInstance,
  RENDER_WASM_TIER1B_IDLE_MS,
);

export function setForceRimWallPlumesTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

export function resetRimWallPlumesWasmForTests(): void {
  idleCtrl.clear();
  forceTsFallback = false;
  cachedModule = null;
  cachedByteLength = 0;
  cachedRuntime = undefined;
}

function initRimWallPlumesWasmRuntime(): RimWallPlumesWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    if (!cachedModule) {
      const bytes = getRimWallPlumesWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > RIM_WALL_PLUMES_WASM_MAX_BYTES) {
        return null;
      }
      const mod = new WebAssembly.Module(bytes);
      if (WebAssembly.Module.imports(mod).length !== 0) {
        return null;
      }
      cachedModule = mod;
      cachedByteLength = bytes.byteLength;
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as RimWallPlumesWasmExports;
    if (!exports.mem || typeof exports.pack_plumes !== 'function') {
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength > RIM_WALL_PLUMES_WASM_MAX_PAGES * 65_536) {
      return null;
    }
    return {
      wasmByteLength: cachedByteLength,
      outI32: new Int32Array(buf, 0, 4),
      outF64: new Float64Array(buf, 16, 1),
      outF32: new Float32Array(buf, 64, MAX_WASM_INSTANCES * INSTANCE_FLOATS),
      exports,
    };
  } catch {
    return null;
  }
}

export function getRimWallPlumesWasmRuntime(): RimWallPlumesWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initRimWallPlumesWasmRuntime();
  }
  if (cachedRuntime) {
    idleCtrl.touch();
  }
  return cachedRuntime;
}

export function isRimWallPlumesWasmActive(): boolean {
  return getRimWallPlumesWasmRuntime() !== null;
}

export function packRimWallPlumesWasm(
  outInstances: Float32Array,
  seedLo: number,
  maxInstances: number,
  isEndCap: boolean,
  pairs: number,
  baseCellS: number,
  camS: number,
  camU: number,
  camH: number,
  halfWidthM: number,
  circM: number,
  maxWallDistM: number,
  cellSpanS: number,
  maxAlongDistM: number,
  heightCeilingM: number,
  tanHalfX: number,
  tanHalfY: number,
  fx: number,
  fy: number,
  fz: number,
  rx: number,
  ry: number,
  rz: number,
  ux: number,
  uy: number,
  uz: number,
  metaOut: {
    written: number;
    excludedOptionB: number;
    frustumCulled: number;
    totalCandidates: number;
    maxPlumeTopM: number;
  },
): boolean {
  const rt = getRimWallPlumesWasmRuntime();
  if (!rt) return false;
  if (maxInstances > MAX_WASM_INSTANCES || Math.abs(baseCellS) + 16 >= 2_000_000_000) {
    return false;
  }
  const written = rt.exports.pack_plumes(
    seedLo | 0,
    maxInstances,
    isEndCap ? 1 : 0,
    pairs,
    baseCellS,
    camS,
    camU,
    camH,
    halfWidthM,
    circM,
    maxWallDistM,
    cellSpanS,
    maxAlongDistM,
    heightCeilingM,
    tanHalfX,
    tanHalfY,
    fx,
    fy,
    fz,
    rx,
    ry,
    rz,
    ux,
    uy,
    uz,
  );
  const f32 = rt.outF32;
  const totalFloats = written * INSTANCE_FLOATS;
  for (let i = 0; i < totalFloats; i++) {
    outInstances[i] = f32[i] ?? 0;
  }
  metaOut.written = written;
  metaOut.excludedOptionB = rt.outI32[1] ?? 0;
  metaOut.frustumCulled = rt.outI32[2] ?? 0;
  metaOut.totalCandidates = rt.outI32[3] ?? 0;
  metaOut.maxPlumeTopM = rt.outF64[0] ?? 0;
  return true;
}
