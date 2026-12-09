// Lazy synchronous WebAssembly placement runtime for `packages/render/src/kelp-forest/placement.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency, static 1-page memory (0 memory.grow),
// and zero per-frame heap allocations. Falls back cleanly to pure TS when `WebAssembly` is
// unavailable or runtime compilation is disallowed (e.g. `workerd` CSP).
import { RENDER_KELP_FOREST_KERNEL_WASM_B64 } from './bytes.ts';

export const KELP_FOREST_WASM_MAX_BYTES = 4096;
export const KELP_FOREST_WASM_MAX_PAGES = 1;
export const KELP_FOREST_WASM_MAX_CANDS = 228;
export const KELP_FOREST_WASM_MAX_SLOTS = 96;

interface KelpForestWasmExports {
  readonly mem: WebAssembly.Memory;
  prepKelpCandidates(): number;
  buildKelpSlots(slotCount: number): number;
  packKelpInstances(): number;
}

export interface KelpForestWasmKernel {
  readonly wasmByteLength: number;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly candS: Float64Array;
  readonly candU: Float64Array;
  readonly pickIdx: Int32Array;
  readonly pickBedH: Float64Array;
  readonly slotAbsS: Float64Array;
  readonly slotU: Float64Array;
  readonly slotBedH: Float64Array;
  readonly slotTopZ: Float64Array;
  readonly slotCanopyR: Float64Array;
  readonly slotFrondHW: Float64Array;
  readonly slotYaw: Float64Array;
  readonly slotPhase: Float64Array;
  readonly slotSwayAmp: Float64Array;
  readonly slotAmber: Float64Array;
  readonly outPacked: Float32Array;
  activeTag: number;
  activeGen: number;
  prepKelpCandidates(): number;
  buildKelpSlots(slotCount: number): number;
  packKelpInstances(): number;
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: KelpForestWasmKernel | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS `atob`-free base64 decoder safe in Workers, browsers, and Node. */
export function decodeKelpForestWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getKelpForestWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeKelpForestWasmBase64(RENDER_KELP_FOREST_KERNEL_WASM_B64);
}

export function getKelpForestWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getKelpForestWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > KELP_FOREST_WASM_MAX_BYTES) {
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

function initKelpForestWasmKernel(): KelpForestWasmKernel | null {
  const mod = getKelpForestWasmModule();
  if (!mod) return null;
  try {
    const bytes = getKelpForestWasmBytes();
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as KelpForestWasmExports;
    if (
      !exports.mem ||
      typeof exports.prepKelpCandidates !== 'function' ||
      typeof exports.buildKelpSlots !== 'function' ||
      typeof exports.packKelpInstances !== 'function'
    ) {
      return null;
    }

    const buf = exports.mem.buffer;
    if (buf.byteLength > KELP_FOREST_WASM_MAX_PAGES * 65_536) return null;

    return {
      wasmByteLength: bytes.byteLength,
      cfgF64: new Float64Array(buf, 0, 16),
      cfgI32: new Int32Array(buf, 128, 16),
      candS: new Float64Array(buf, 512, KELP_FOREST_WASM_MAX_CANDS),
      candU: new Float64Array(buf, 2336, KELP_FOREST_WASM_MAX_CANDS),
      pickIdx: new Int32Array(buf, 8720, KELP_FOREST_WASM_MAX_SLOTS),
      pickBedH: new Float64Array(buf, 9216, KELP_FOREST_WASM_MAX_SLOTS),
      slotAbsS: new Float64Array(buf, 10240, KELP_FOREST_WASM_MAX_SLOTS),
      slotU: new Float64Array(buf, 11008, KELP_FOREST_WASM_MAX_SLOTS),
      slotBedH: new Float64Array(buf, 11776, KELP_FOREST_WASM_MAX_SLOTS),
      slotTopZ: new Float64Array(buf, 12544, KELP_FOREST_WASM_MAX_SLOTS),
      slotCanopyR: new Float64Array(buf, 13312, KELP_FOREST_WASM_MAX_SLOTS),
      slotFrondHW: new Float64Array(buf, 14080, KELP_FOREST_WASM_MAX_SLOTS),
      slotYaw: new Float64Array(buf, 14848, KELP_FOREST_WASM_MAX_SLOTS),
      slotPhase: new Float64Array(buf, 15616, KELP_FOREST_WASM_MAX_SLOTS),
      slotSwayAmp: new Float64Array(buf, 16384, KELP_FOREST_WASM_MAX_SLOTS),
      slotAmber: new Float64Array(buf, 17152, KELP_FOREST_WASM_MAX_SLOTS),
      outPacked: new Float32Array(buf, 20480, KELP_FOREST_WASM_MAX_SLOTS * 12),
      activeTag: -1,
      activeGen: -1,
      prepKelpCandidates: exports.prepKelpCandidates,
      buildKelpSlots: exports.buildKelpSlots,
      packKelpInstances: exports.packKelpInstances,
    };
  } catch {
    return null;
  }
}

export function getKelpForestWasmKernel(): KelpForestWasmKernel | null {
  if (forceTsFallback) return null;
  if (cachedKernel === undefined) {
    cachedKernel = initKelpForestWasmKernel();
  }
  return cachedKernel;
}

export function isKelpForestWasmActive(): boolean {
  return getKelpForestWasmKernel() !== null;
}

export function setForceKelpForestTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function resetKelpForestWasmForTests(): void {
  forceTsFallback = false;
  cachedModule = undefined;
  cachedKernel = undefined;
}
