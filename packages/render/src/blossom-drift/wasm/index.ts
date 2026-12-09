// Zero-import synchronous WebAssembly runtime bridge for BlossomDriftPass placement (#736, #2873).
// Environments blocking runtime Wasm compilation or disabling WebAssembly fall back cleanly to TS.
import { BLOSSOM_DRIFT_KERNEL_WASM_B64 } from './bytes.ts';

export const BLOSSOM_DRIFT_WASM_MAX_CAP = 512;

const ABS_S_OFFSET = 256;
const U_OFFSET = 4352;
const GROUND_H_OFFSET = 6400;
const BASE_AGL_OFFSET = 8448;
const FALL_SPEED_OFFSET = 10496;
const DRIFT_SPEED_OFFSET = 12544;
const TUMBLE_HZ_OFFSET = 14592;
const PHASE_RAD_OFFSET = 16640;
const HUE_SEED_OFFSET = 18688;
const SIZE_M_OFFSET = 20736;
const ASPECT_OFFSET = 22784;
const KIND_OFFSET = 24832;
const OUT_OFFSET = 25344;
const OUT_INSTANCE_FLOATS = 12;

interface BlossomDriftKernelExports {
  readonly mem: WebAssembly.Memory;
  beginRebuild(seedLo: number, seedHi: number, c: number, pairs: number, margin: number): void;
  isWindowStrip(absSM: number): number;
  emitCell(
    count: number,
    cap: number,
    cs: number,
    cu: number,
    cellCenterS: number,
    cellCenterU: number,
    cellStepS: number,
    groundH: number,
  ): number;
  packVisible(
    anchorCount: number,
    wrappedCamS: number,
    camU: number,
    c: number,
    maxR2: number,
  ): number;
}

export interface BlossomDriftWasmRuntime {
  readonly exports: BlossomDriftKernelExports;
  readonly anchorAbsS: Float64Array;
  readonly anchorU: Float32Array;
  readonly anchorGroundH: Float32Array;
  readonly anchorBaseAgl: Float32Array;
  readonly anchorFallSpeed: Float32Array;
  readonly anchorDriftSpeed: Float32Array;
  readonly anchorTumbleHz: Float32Array;
  readonly anchorPhaseRad: Float32Array;
  readonly anchorHueSeed: Float32Array;
  readonly anchorSizeM: Float32Array;
  readonly anchorAspect: Float32Array;
  readonly anchorKind: Uint8Array;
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

export function decodeBlossomDriftWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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
let cachedRuntime: BlossomDriftWasmRuntime | null | undefined;
let forceTsFallback = false;

export function getBlossomDriftWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeBlossomDriftWasmBase64(BLOSSOM_DRIFT_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setForceBlossomDriftWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetBlossomDriftWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function invalidateBlossomDriftWasmOwner(owner: object): void {
  if (cachedRuntime && cachedRuntime.owner === owner) {
    cachedRuntime.owner = null;
  }
}

export function getBlossomDriftWasmRuntime(): BlossomDriftWasmRuntime | null {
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
    const mod = new WebAssembly.Module(getBlossomDriftWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as BlossomDriftKernelExports;
    if (
      !exp.mem ||
      typeof exp.beginRebuild !== 'function' ||
      typeof exp.isWindowStrip !== 'function' ||
      typeof exp.emitCell !== 'function' ||
      typeof exp.packVisible !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      anchorAbsS: new Float64Array(buf, ABS_S_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorU: new Float32Array(buf, U_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorGroundH: new Float32Array(buf, GROUND_H_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorBaseAgl: new Float32Array(buf, BASE_AGL_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorFallSpeed: new Float32Array(buf, FALL_SPEED_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorDriftSpeed: new Float32Array(buf, DRIFT_SPEED_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorTumbleHz: new Float32Array(buf, TUMBLE_HZ_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorPhaseRad: new Float32Array(buf, PHASE_RAD_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorHueSeed: new Float32Array(buf, HUE_SEED_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorSizeM: new Float32Array(buf, SIZE_M_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorAspect: new Float32Array(buf, ASPECT_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      anchorKind: new Uint8Array(buf, KIND_OFFSET, BLOSSOM_DRIFT_WASM_MAX_CAP),
      outInstances: new Float32Array(
        buf,
        OUT_OFFSET,
        BLOSSOM_DRIFT_WASM_MAX_CAP * OUT_INSTANCE_FLOATS,
      ),
      owner: null,
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}
