// Synchronous zero-import WAT/WASM runner for warm-frame `packSandDevilsInto`
// (`packages/render/src/sand-devils/wasm/sand-devils-kernel.wat`, #736).
// Uses a pure-JS Base64 lookup table (`atob`-free) and fixed 1-page linear memory (`<= 4,096 B`
// module) with automatic pure-TS fallback when WASM is unavailable or disabled.
import { SAND_DEVILS_KERNEL_WASM_B64, SAND_DEVILS_KERNEL_WASM_BYTES } from './bytes.ts';

export interface SandDevilsWasmScratchView {
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorGroundH: Float32Array;
  readonly anchorHeightM: Float32Array;
  readonly anchorBaseWidthM: Float32Array;
  readonly anchorTopWidthM: Float32Array;
  readonly anchorDriftSpeed: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorKind: Uint8Array;
  readonly anchorHueSeed: Float32Array;
  readonly anchorSpinSign: Float32Array;
  readonly anchorTiltFrac: Float32Array;
  readonly instances: Float32Array;
  readonly wasmCacheGen: number;
}

const MAX_ANCHORS = 256;
const INSTANCE_FLOATS = 12;

const OFF_ABS_S = 0x0100;
const OFF_U = 0x0900;
const OFF_GROUND_H = 0x0d00;
const OFF_HEIGHT_M = 0x1100;
const OFF_BASE_W = 0x1500;
const OFF_TOP_W = 0x1900;
const OFF_DRIFT_SPEED = 0x1d00;
const OFF_PHASE_RAD = 0x2100;
const OFF_HUE_SEED = 0x2500;
const OFF_SPIN_SIGN = 0x2900;
const OFF_TILT_FRAC = 0x2d00;
const OFF_KIND = 0x3100;
const OFF_OUT_INST = 0x3200;

interface SandDevilsWasmExports {
  readonly mem: WebAssembly.Memory;
  packSandDevils(): number;
}

interface SandDevilsWasmRuntime {
  readonly exports: SandDevilsWasmExports;
  readonly hdrF64: Float64Array;
  readonly hdrI32: Int32Array;
  readonly absS: Float64Array;
  readonly u: Float32Array;
  readonly groundH: Float32Array;
  readonly heightM: Float32Array;
  readonly baseW: Float32Array;
  readonly topW: Float32Array;
  readonly driftSpeed: Float32Array;
  readonly phaseRad: Float32Array;
  readonly hueSeed: Float32Array;
  readonly spinSign: Float32Array;
  readonly tiltFrac: Float32Array;
  readonly kind: Uint8Array;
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

/** Returns decoded bytes of the synchronous zero-import `sand-devils-kernel.wasm`. */
export function getSandDevilsWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(SAND_DEVILS_KERNEL_WASM_B64);
}

let cachedRuntime: SandDevilsWasmRuntime | null | undefined;
let wasmEnabled = true;

/** Test hook toggling WASM execution to verify seamless pure-TS fallback. */
export function setSandDevilsWasmEnabledForTests(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets cached WASM module/instance (used in `atob`/`WebAssembly` fallback tests). */
export function resetSandDevilsWasmForTests(): void {
  cachedRuntime = undefined;
}

function getRuntime(): SandDevilsWasmRuntime | null {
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
    const bytes = getSandDevilsWasmBytes();
    if (bytes.byteLength !== SAND_DEVILS_KERNEL_WASM_BYTES) {
      cachedRuntime = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as Partial<SandDevilsWasmExports>;
    if (!exports.mem || typeof exports.packSandDevils !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports: exports as SandDevilsWasmExports,
      hdrF64: new Float64Array(buf, 0, 4),
      hdrI32: new Int32Array(buf, 0, 12),
      absS: new Float64Array(buf, OFF_ABS_S, MAX_ANCHORS),
      u: new Float32Array(buf, OFF_U, MAX_ANCHORS),
      groundH: new Float32Array(buf, OFF_GROUND_H, MAX_ANCHORS),
      heightM: new Float32Array(buf, OFF_HEIGHT_M, MAX_ANCHORS),
      baseW: new Float32Array(buf, OFF_BASE_W, MAX_ANCHORS),
      topW: new Float32Array(buf, OFF_TOP_W, MAX_ANCHORS),
      driftSpeed: new Float32Array(buf, OFF_DRIFT_SPEED, MAX_ANCHORS),
      phaseRad: new Float32Array(buf, OFF_PHASE_RAD, MAX_ANCHORS),
      hueSeed: new Float32Array(buf, OFF_HUE_SEED, MAX_ANCHORS),
      spinSign: new Float32Array(buf, OFF_SPIN_SIGN, MAX_ANCHORS),
      tiltFrac: new Float32Array(buf, OFF_TILT_FRAC, MAX_ANCHORS),
      kind: new Uint8Array(buf, OFF_KIND, MAX_ANCHORS),
      outInst: new Float32Array(buf, OFF_OUT_INST, MAX_ANCHORS * INSTANCE_FLOATS),
      syncedCacheGen: -1,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

/** Reports whether the synchronous zero-import WASM kernel compiled and is ready. */
export function isSandDevilsWasmSupported(): boolean {
  return getRuntime() !== null;
}

/**
 * Packs visible dust devil & sand veil instances into `scratch.instances` using synchronous
 * fixed-memory WASM. Returns `-1` when WASM is disabled/unavailable or `anchorCount > MAX_ANCHORS`.
 */
export function tryPackSandDevilsInstancesWasm(
  scratch: SandDevilsWasmScratchView,
  wrappedCamS: number,
  camU: number,
  circ: number,
  maxR2: number,
  anchorCount: number,
): number {
  const rt = getRuntime();
  if (!rt || anchorCount < 0 || anchorCount > MAX_ANCHORS || scratch.wasmCacheGen <= 0) {
    return -1;
  }
  if (anchorCount === 0) return 0;

  if (rt.syncedCacheGen !== scratch.wasmCacheGen) {
    rt.absS.set(scratch.anchorAbsS.subarray(0, anchorCount));
    rt.u.set(scratch.anchorU.subarray(0, anchorCount));
    rt.groundH.set(scratch.anchorGroundH.subarray(0, anchorCount));
    rt.heightM.set(scratch.anchorHeightM.subarray(0, anchorCount));
    rt.baseW.set(scratch.anchorBaseWidthM.subarray(0, anchorCount));
    rt.topW.set(scratch.anchorTopWidthM.subarray(0, anchorCount));
    rt.driftSpeed.set(scratch.anchorDriftSpeed.subarray(0, anchorCount));
    rt.phaseRad.set(scratch.anchorPhaseRad.subarray(0, anchorCount));
    rt.hueSeed.set(scratch.anchorHueSeed.subarray(0, anchorCount));
    rt.spinSign.set(scratch.anchorSpinSign.subarray(0, anchorCount));
    rt.tiltFrac.set(scratch.anchorTiltFrac.subarray(0, anchorCount));
    rt.kind.set(scratch.anchorKind.subarray(0, anchorCount));
    rt.syncedCacheGen = scratch.wasmCacheGen;
  }

  rt.hdrF64[0] = wrappedCamS;
  rt.hdrF64[1] = camU;
  rt.hdrF64[2] = circ;
  rt.hdrF64[3] = maxR2;
  rt.hdrI32[8] = anchorCount;

  const visible = rt.exports.packSandDevils();
  if (visible > 0) {
    scratch.instances.set(rt.outInst.subarray(0, visible * INSTANCE_FLOATS));
  }
  return visible;
}
