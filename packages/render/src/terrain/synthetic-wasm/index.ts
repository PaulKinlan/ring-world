// Zero-import synchronous WebAssembly runtime bridge for terrain/synthetic height & tile baking (#736).
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers / CSP) or disabling WebAssembly
// fall back cleanly to the pure TypeScript reference implementations.
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { SYNTHETIC_KERNEL_WASM_B64 } from './bytes.ts';

const HEIGHTS_BYTE_OFFSET = 1024;
const MATERIAL_BYTE_OFFSET = 19008;
const HEIGHTS_COUNT = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES; // 4489
const MATERIAL_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 4225

interface SyntheticKernelExports {
  readonly mem: WebAssembly.Memory;
  evalHeightRaw(
    ts0: number,
    sOffM: number,
    uM: number,
    sampleStepM: number,
    halfW: number,
    rimPeak: number,
  ): number;
  generateTile(tileTs0: number, baseU: number, stepM: number, halfW: number, rimPeak: number): void;
}

export interface SyntheticWasmRuntime {
  readonly exports: SyntheticKernelExports;
  readonly metaF64: Float64Array;
  readonly heightsView: Float32Array;
  readonly materialView: Uint8Array;
}

const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: SyntheticWasmRuntime | null | undefined;
let forceTsFallback = false;

/** Drops the cached 64 KiB synthetic terrain WASM instance while keeping the compiled Module cached. */
export function disposeSyntheticWasmInstance(): void {
  idleCtrl.clear();
  if (cachedRuntime) {
    cachedRuntime = undefined;
  }
}

const idleCtrl = createWasmIdleController(disposeSyntheticWasmInstance, RENDER_WASM_TIER1B_IDLE_MS);

export function setForceSyntheticWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetSyntheticWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedRuntime = undefined;
}

export function hasSyntheticWasmInstanceForTests(): boolean {
  return cachedRuntime != null;
}

export function hasSyntheticWasmRuntime(): boolean {
  return getSyntheticWasmRuntime() !== null;
}

export function getSyntheticWasmRuntime(): SyntheticWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === null) return null;
  if (cachedRuntime !== undefined) {
    idleCtrl.touch();
    return cachedRuntime;
  }
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    if (cachedModule === null) {
      const bytes = decodeBase64(SYNTHETIC_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as SyntheticKernelExports;
    if (
      !exp.mem ||
      typeof exp.evalHeightRaw !== 'function' ||
      typeof exp.generateTile !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      metaF64: new Float64Array(buf, 0, 2),
      heightsView: new Float32Array(buf, HEIGHTS_BYTE_OFFSET, HEIGHTS_COUNT),
      materialView: new Uint8Array(buf, MATERIAL_BYTE_OFFSET, MATERIAL_COUNT),
    };
    idleCtrl.touch();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}
