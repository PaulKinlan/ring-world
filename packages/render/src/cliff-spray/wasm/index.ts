// Lazy synchronous WebAssembly placement runtime for `packages/render/src/cliff-spray/placement.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency, static 1-page memory (0 memory.grow),
// and zero per-frame heap allocations. Falls back cleanly to pure TS when `WebAssembly` is
// unavailable or runtime compilation is disallowed (e.g. `workerd` CSP).
import { RENDER_CLIFF_SPRAY_KERNEL_WASM_B64 } from './bytes.ts';

export const CLIFF_SPRAY_WASM_MAX_BYTES = 4096;
export const CLIFF_SPRAY_WASM_MAX_PAGES = 1;
export const CLIFF_SPRAY_WASM_MAX_CELLS = 444;
export const CLIFF_SPRAY_WASM_MAX_ANCHORS = 128;

interface CliffSprayWasmExports {
  readonly mem: WebAssembly.Memory;
  prepCliffSprayCells(): number;
  evalCliffSprayCell(
    cellIdx: number,
    curCount: number,
    maxInstances: number,
    hCenter: number,
    hSp: number,
    hSm: number,
    hUp: number,
    hUm: number,
  ): number;
  packCliffSprayAnchors(): number;
}

export interface CliffSprayWasmKernel {
  readonly wasmByteLength: number;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly cellCenterS: Float64Array;
  readonly cellCenterU: Float64Array;
  readonly anchAbsS: Float64Array;
  readonly anchU: Float64Array;
  readonly anchBaseH: Float64Array;
  readonly anchHeightM: Float64Array;
  readonly anchWidthM: Float64Array;
  readonly anchUpS: Float64Array;
  readonly anchUpU: Float64Array;
  readonly anchPhase: Float64Array;
  readonly anchStrength: Float64Array;
  readonly anchVariant: Float64Array;
  readonly outPacked: Float32Array;
  activeTag: number;
  activeGen: number;
  prepCliffSprayCells(): number;
  evalCliffSprayCell(
    cellIdx: number,
    curCount: number,
    maxInstances: number,
    hCenter: number,
    hSp: number,
    hSm: number,
    hUp: number,
    hUm: number,
  ): number;
  packCliffSprayAnchors(): number;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: CliffSprayWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS `atob`-free base64 decoder safe in Workers, browsers, and Node. */
export function decodeCliffSprayWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getCliffSprayWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeCliffSprayWasmBase64(RENDER_CLIFF_SPRAY_KERNEL_WASM_B64);
}

export function getCliffSprayWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getCliffSprayWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > CLIFF_SPRAY_WASM_MAX_BYTES) {
      cachedModule = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      cachedModule = null;
      return null;
    }
    cachedModule = mod;
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function initCliffSprayWasmKernel(): CliffSprayWasmKernel | null {
  const mod = getCliffSprayWasmModule();
  if (!mod) return null;
  try {
    const bytes = getCliffSprayWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as CliffSprayWasmExports;
    if (
      !exports.mem ||
      typeof exports.prepCliffSprayCells !== 'function' ||
      typeof exports.evalCliffSprayCell !== 'function' ||
      typeof exports.packCliffSprayAnchors !== 'function'
    ) {
      return null;
    }

    const buf = exports.mem.buffer;
    if (buf.byteLength > CLIFF_SPRAY_WASM_MAX_PAGES * 65_536) return null;

    return {
      wasmByteLength: bytes.byteLength,
      cfgF64: new Float64Array(buf, 0, 16),
      cfgI32: new Int32Array(buf, 128, 16),
      cellCenterS: new Float64Array(buf, 512, CLIFF_SPRAY_WASM_MAX_CELLS),
      cellCenterU: new Float64Array(buf, 4064, CLIFF_SPRAY_WASM_MAX_CELLS),
      anchAbsS: new Float64Array(buf, 12288, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchU: new Float64Array(buf, 13312, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchBaseH: new Float64Array(buf, 14336, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchHeightM: new Float64Array(buf, 15360, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchWidthM: new Float64Array(buf, 16384, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchUpS: new Float64Array(buf, 17408, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchUpU: new Float64Array(buf, 18432, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchPhase: new Float64Array(buf, 19456, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchStrength: new Float64Array(buf, 20480, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      anchVariant: new Float64Array(buf, 21504, CLIFF_SPRAY_WASM_MAX_ANCHORS),
      outPacked: new Float32Array(buf, 24576, CLIFF_SPRAY_WASM_MAX_ANCHORS * 12),
      activeTag: -1,
      activeGen: -1,
      prepCliffSprayCells: exports.prepCliffSprayCells,
      evalCliffSprayCell: exports.evalCliffSprayCell,
      packCliffSprayAnchors: exports.packCliffSprayAnchors,
    };
  } catch {
    return null;
  }
}

export function getCliffSprayWasmKernel(): CliffSprayWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initCliffSprayWasmKernel();
  }
  return cachedKernel;
}

export function isCliffSprayWasmActive(): boolean {
  return getCliffSprayWasmKernel() !== null;
}

export function setForceCliffSprayTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetCliffSprayWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
  cachedKernel = undefined;
}
