// Zero-import synchronous WebAssembly runtime bridge for LenticularCapsPass (#736, #2823).
// Environments blocking runtime Wasm compilation or disabling WebAssembly fall back cleanly to TS.
import { LENTICULAR_CAPS_KERNEL_WASM_B64 } from './bytes.ts';

export const LENTICULAR_CAPS_WASM_MAX_PEAKS = 24;
export const LENTICULAR_CAPS_WASM_MAX_TIERS = 72;

const PARAMS_I32_OFFSET = 128;
const PEAK_WORLD_S_OFFSET = 256;
const PEAK_WORLD_U_OFFSET = 512;
const PEAK_DIST2_OFFSET = 768;
const PEAK_SUMMIT_H_OFFSET = 1024;
const PEAK_PROMINENCE_OFFSET = 1280;
const PEAK_BASE_RADIUS_OFFSET = 1536;
const PEAK_ELONGATION_OFFSET = 1792;
const PEAK_YAW_ANGLE_OFFSET = 2048;
const PEAK_PHASE_SEED_OFFSET = 2304;
const PEAK_TIER_COUNT_OFFSET = 2560;
const OUT_OFFSET = 4096;
const OUT_INSTANCE_FLOATS = 12;

interface LenticularCapsKernelExports {
  readonly mem: WebAssembly.Memory;
  isWindowStrip(worldS: number): number;
  prepareCell(rawCs: number, cu: number): number;
  insertPeak(
    count: number,
    cs: number,
    cu: number,
    worldS: number,
    worldU: number,
    summitH: number,
    prominence: number,
    d2: number,
  ): number;
  packTiers(
    peakCount: number,
    wrappedCamS: number,
    camU: number,
    circ: number,
    maxCeilingH: number,
    densityGain: number,
  ): number;
}

export interface LenticularCapsWasmRuntime {
  readonly exports: LenticularCapsKernelExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly peakWorldS: Float64Array;
  readonly peakWorldU: Float64Array;
  readonly peakDist2: Float64Array;
  readonly peakSummitH: Float64Array;
  readonly peakProminence: Float64Array;
  readonly peakBaseRadius: Float64Array;
  readonly peakElongation: Float64Array;
  readonly peakYawAngle: Float64Array;
  readonly peakPhaseSeed: Float64Array;
  readonly peakTierCount: Int32Array;
  readonly outInstances: Float32Array;
  owner: object | null;
}

const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

export function decodeLenticularCapsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedRuntime: LenticularCapsWasmRuntime | null | undefined;
let forceTsFallback = false;

export function getLenticularCapsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeLenticularCapsWasmBase64(LENTICULAR_CAPS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setForceLenticularCapsWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetLenticularCapsWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function invalidateLenticularCapsWasmOwner(owner: object): void {
  if (cachedRuntime && cachedRuntime.owner === owner) {
    cachedRuntime.owner = null;
  }
}

export function getLenticularCapsWasmRuntime(): LenticularCapsWasmRuntime | null {
  if (forceTsFallback) return null;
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
    const mod = new WebAssembly.Module(getLenticularCapsWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as LenticularCapsKernelExports;
    if (
      !exp.mem ||
      typeof exp.isWindowStrip !== 'function' ||
      typeof exp.prepareCell !== 'function' ||
      typeof exp.insertPeak !== 'function' ||
      typeof exp.packTiers !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      paramsF64: new Float64Array(buf, 0, 16),
      paramsI32: new Int32Array(buf, PARAMS_I32_OFFSET, 16),
      peakWorldS: new Float64Array(buf, PEAK_WORLD_S_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakWorldU: new Float64Array(buf, PEAK_WORLD_U_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakDist2: new Float64Array(buf, PEAK_DIST2_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakSummitH: new Float64Array(buf, PEAK_SUMMIT_H_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakProminence: new Float64Array(buf, PEAK_PROMINENCE_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakBaseRadius: new Float64Array(
        buf,
        PEAK_BASE_RADIUS_OFFSET,
        LENTICULAR_CAPS_WASM_MAX_PEAKS,
      ),
      peakElongation: new Float64Array(buf, PEAK_ELONGATION_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakYawAngle: new Float64Array(buf, PEAK_YAW_ANGLE_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakPhaseSeed: new Float64Array(buf, PEAK_PHASE_SEED_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      peakTierCount: new Int32Array(buf, PEAK_TIER_COUNT_OFFSET, LENTICULAR_CAPS_WASM_MAX_PEAKS),
      outInstances: new Float32Array(
        buf,
        OUT_OFFSET,
        LENTICULAR_CAPS_WASM_MAX_TIERS * OUT_INSTANCE_FLOATS,
      ),
      owner: null,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}
