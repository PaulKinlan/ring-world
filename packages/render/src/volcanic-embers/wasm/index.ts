// Synchronous zero-import WAT/WASM runner for warm-frame `packVolcanicEmbersInto`
// (`packages/render/src/volcanic-embers/wasm/volcanic-embers-kernel.wat`, #736).
// Uses a pure-JS Base64 lookup table (`atob`-free) and fixed 1-page linear memory (`<= 4,096 B`
// module) with automatic pure-TS fallback when WASM is unavailable or disabled.
import { VOLCANIC_EMBERS_KERNEL_WASM_B64, VOLCANIC_EMBERS_KERNEL_WASM_BYTES } from './bytes.ts';

export interface VolcanicEmbersWasmScratchView {
  readonly instances: Float32Array;
  readonly emberS: Float64Array;
  readonly emberU: Float64Array;
  readonly emberSizeM: Float64Array;
  readonly emberVentH: Float32Array;
  readonly emberRiseHeightM: Float32Array;
  readonly emberPhase: Float32Array;
  readonly emberRiseRate: Float32Array;
  readonly emberFlickerHz: Float32Array;
  readonly wasmCacheGen: number;
}

const MAX_EMBERS = 224;
const INSTANCE_FLOATS = 8;

const OFF_WORLD_S = 0x0100;
const OFF_WORLD_U = 0x0800;
const OFF_SIZE_M = 0x0f00;
const OFF_VENT_H = 0x1600;
const OFF_RISE_H = 0x1980;
const OFF_PHASE = 0x1d00;
const OFF_RISE_RATE = 0x2080;
const OFF_FLICKER_HZ = 0x2400;
const OFF_OUT_INST = 0x2800;

interface VolcanicEmbersWasmExports {
  readonly mem: WebAssembly.Memory;
  packEmbers(): number;
}

interface VolcanicEmbersWasmRuntime {
  readonly exports: VolcanicEmbersWasmExports;
  readonly hdrF64: Float64Array;
  readonly hdrI32: Int32Array;
  readonly worldS: Float64Array;
  readonly worldU: Float64Array;
  readonly sizeM: Float64Array;
  readonly ventH: Float32Array;
  readonly riseH: Float32Array;
  readonly phase: Float32Array;
  readonly riseRate: Float32Array;
  readonly flickerHz: Float32Array;
  readonly outInst: Float32Array;
  syncedCacheGen: number;
}

// Pure-JS Base64 LUT (atob-free for Workers, restricted sandboxes, and Node).
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >> 2));
  let p = 0;
  for (let i = 0; i < validLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = i + 1 < validLen ? b64.charCodeAt(i + 1) : 65;
    const c2 = i + 2 < validLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < validLen ? b64.charCodeAt(i + 3) : 65;
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c = c2 < 128 ? (B64_LUT[c2] ?? -1) : -1;
    const d = c3 < 128 ? (B64_LUT[c3] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < validLen && c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < validLen && d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return p === out.length ? out : out.slice(0, p);
}

/** Returns decoded bytes of the synchronous zero-import `volcanic-embers-kernel.wasm`. */
export function getVolcanicEmbersWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(VOLCANIC_EMBERS_KERNEL_WASM_B64);
}

let cachedRuntime: VolcanicEmbersWasmRuntime | null | undefined;
let wasmEnabled = true;

/** Test hook toggling WASM execution to verify seamless pure-TS fallback. */
export function setVolcanicEmbersWasmEnabledForTests(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets cached WASM module/instance (used in `atob`/`WebAssembly` fallback tests). */
export function resetVolcanicEmbersWasmForTests(): void {
  cachedRuntime = undefined;
}

function getRuntime(): VolcanicEmbersWasmRuntime | null {
  if (!wasmEnabled) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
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
    const bytes = getVolcanicEmbersWasmBytes();
    if (bytes.byteLength !== VOLCANIC_EMBERS_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as Partial<VolcanicEmbersWasmExports>;
    if (!exports.mem || typeof exports.packEmbers !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports: exports as VolcanicEmbersWasmExports,
      hdrF64: new Float64Array(buf, 0, 4),
      hdrI32: new Int32Array(buf, 0, 12),
      worldS: new Float64Array(buf, OFF_WORLD_S, MAX_EMBERS),
      worldU: new Float64Array(buf, OFF_WORLD_U, MAX_EMBERS),
      sizeM: new Float64Array(buf, OFF_SIZE_M, MAX_EMBERS),
      ventH: new Float32Array(buf, OFF_VENT_H, MAX_EMBERS),
      riseH: new Float32Array(buf, OFF_RISE_H, MAX_EMBERS),
      phase: new Float32Array(buf, OFF_PHASE, MAX_EMBERS),
      riseRate: new Float32Array(buf, OFF_RISE_RATE, MAX_EMBERS),
      flickerHz: new Float32Array(buf, OFF_FLICKER_HZ, MAX_EMBERS),
      outInst: new Float32Array(buf, OFF_OUT_INST, MAX_EMBERS * INSTANCE_FLOATS),
      syncedCacheGen: -1,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

/** Reports whether the synchronous zero-import WASM kernel compiled and is ready. */
export function isVolcanicEmbersWasmSupported(): boolean {
  return getRuntime() !== null;
}

/**
 * Packs visible ember instances into `scratch.instances` using synchronous fixed-memory WASM.
 * Returns `-1` when WASM is disabled/unavailable or `emberCount > MAX_EMBERS`, signaling TS fallback.
 */
export function tryPackVolcanicEmbersInstancesWasm(
  scratch: VolcanicEmbersWasmScratchView,
  camS: number,
  camU: number,
  circ: number,
  maxRange: number,
  emberCount: number,
): number {
  const rt = getRuntime();
  if (!rt || emberCount < 0 || emberCount > MAX_EMBERS) {
    return -1;
  }
  if (emberCount === 0) return 0;

  if (rt.syncedCacheGen !== scratch.wasmCacheGen) {
    rt.worldS.set(scratch.emberS.subarray(0, emberCount));
    rt.worldU.set(scratch.emberU.subarray(0, emberCount));
    rt.sizeM.set(scratch.emberSizeM.subarray(0, emberCount));
    rt.ventH.set(scratch.emberVentH.subarray(0, emberCount));
    rt.riseH.set(scratch.emberRiseHeightM.subarray(0, emberCount));
    rt.phase.set(scratch.emberPhase.subarray(0, emberCount));
    rt.riseRate.set(scratch.emberRiseRate.subarray(0, emberCount));
    rt.flickerHz.set(scratch.emberFlickerHz.subarray(0, emberCount));
    rt.syncedCacheGen = scratch.wasmCacheGen;
  }

  rt.hdrF64[0] = camS;
  rt.hdrF64[1] = camU;
  rt.hdrF64[2] = circ;
  rt.hdrF64[3] = maxRange;
  rt.hdrI32[8] = emberCount;

  const visible = rt.exports.packEmbers();
  if (visible > 0) {
    scratch.instances.set(rt.outInst.subarray(0, visible * INSTANCE_FLOATS));
  }
  return visible;
}
