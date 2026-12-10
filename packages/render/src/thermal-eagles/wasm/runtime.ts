// Lazy synchronous WebAssembly runtime for `packages/render/src/thermal-eagles/placement.ts`.
// Zero WASM imports, zero `atob`/`Buffer` dependency, static 1-page memory (0 memory.grow),
// and zero per-frame heap allocations. Falls back cleanly to pure TS / ArrayBuffer backing.
import { RENDER_THERMAL_EAGLES_KERNEL_WASM_B64 } from './bytes.ts';

export const THERMAL_EAGLES_WASM_MAX_BYTES = 4096;
export const THERMAL_EAGLES_WASM_MAX_PAGES = 1;
export const THERMAL_EAGLES_BACKING_BYTES = 65_536;
export const THERMAL_EAGLES_WASM_INSTANCES = 96;
export const THERMAL_EAGLES_WASM_INSTANCE_FLOATS = 12;
export const THERMAL_EAGLES_MAX_CACHED_RECORDS = THERMAL_EAGLES_WASM_INSTANCES * 2; // 192
export const THERMAL_EAGLES_MAX_PROBES = 256;

const OFF_CFG_F64 = 0;
const OFF_CFG_I32 = 256;
const OFF_CAND_ORBIT_S = 512;
const OFF_CAND_ORBIT_U = 2560;
const OFF_CAND_HC = 6656;
const OFF_REC_ABS_S = 8704;
const OFF_REC_U = 10240;
const OFF_REC_BASE_ALT = 11776;
const OFF_REC_ORBIT_R = 13312;
const OFF_REC_CLIMB_SPAN = 14848;
const OFF_REC_WINGSPAN = 16384;
const OFF_REC_PHASE = 17920;
const OFF_REC_ANG_SPEED = 19456;
const OFF_REC_VARIANT = 20992;
const OFF_SORT_IDX = 22528;
const OFF_SORT_DIST_SQ = 23296;
const OFF_OUT_PACKED = 24064;

interface ThermalEaglesWasmExports {
  readonly mem: WebAssembly.Memory;
  prepareThermalProbes(): number;
  buildThermalRecords(probeCount: number): number;
  packThermalInstances(): number;
}

export interface ThermalEaglesWasmViews {
  readonly isWasm: boolean;
  readonly generation: number;
  readonly wasmByteLength: number;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly candOrbitS: Float64Array;
  readonly candOrbitU: Float64Array;
  readonly candHC: Float64Array;
  readonly recAbsS: Float64Array;
  readonly recU: Float64Array;
  readonly recBaseAltH: Float64Array;
  readonly recOrbitR: Float64Array;
  readonly recClimbSpan: Float64Array;
  readonly recWingspan: Float64Array;
  readonly recPhase: Float64Array;
  readonly recAngSpeed: Float64Array;
  readonly recVariant: Float64Array;
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  readonly outPacked: Float32Array;
  readonly prepareThermalProbes: (() => number) | null;
  readonly buildThermalRecords: ((probeCount: number) => number) | null;
  readonly packThermalInstances: (() => number) | null;
}

let disabledForTest = false;
let wasmGeneration = 1;
let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

export function decodeThermalEaglesWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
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

export function getThermalEaglesWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) {
    cachedBytes = decodeThermalEaglesWasmBase64(RENDER_THERMAL_EAGLES_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function getThermalEaglesWasmModule(): WebAssembly.Module | null {
  if (disabledForTest) return null;
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    const bytes = getThermalEaglesWasmBytes();
    if (bytes.byteLength === 0 || bytes.byteLength > THERMAL_EAGLES_WASM_MAX_BYTES) {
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

function bindViews(
  buf: ArrayBuffer,
  isWasm: boolean,
  generation: number,
  wasmByteLength: number,
  exports: ThermalEaglesWasmExports | null,
): ThermalEaglesWasmViews {
  return {
    isWasm,
    generation,
    wasmByteLength,
    cfgF64: new Float64Array(buf, OFF_CFG_F64, 16),
    cfgI32: new Int32Array(buf, OFF_CFG_I32, 16),
    candOrbitS: new Float64Array(buf, OFF_CAND_ORBIT_S, THERMAL_EAGLES_MAX_PROBES),
    candOrbitU: new Float64Array(buf, OFF_CAND_ORBIT_U, THERMAL_EAGLES_MAX_PROBES),
    candHC: new Float64Array(buf, OFF_CAND_HC, THERMAL_EAGLES_MAX_PROBES),
    recAbsS: new Float64Array(buf, OFF_REC_ABS_S, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recU: new Float64Array(buf, OFF_REC_U, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recBaseAltH: new Float64Array(buf, OFF_REC_BASE_ALT, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recOrbitR: new Float64Array(buf, OFF_REC_ORBIT_R, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recClimbSpan: new Float64Array(buf, OFF_REC_CLIMB_SPAN, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recWingspan: new Float64Array(buf, OFF_REC_WINGSPAN, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recPhase: new Float64Array(buf, OFF_REC_PHASE, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recAngSpeed: new Float64Array(buf, OFF_REC_ANG_SPEED, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    recVariant: new Float64Array(buf, OFF_REC_VARIANT, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    sortIdx: new Int32Array(buf, OFF_SORT_IDX, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    sortDistSq: new Float32Array(buf, OFF_SORT_DIST_SQ, THERMAL_EAGLES_MAX_CACHED_RECORDS),
    outPacked: new Float32Array(
      buf,
      OFF_OUT_PACKED,
      THERMAL_EAGLES_WASM_INSTANCES * THERMAL_EAGLES_WASM_INSTANCE_FLOATS,
    ),
    prepareThermalProbes: exports ? exports.prepareThermalProbes : null,
    buildThermalRecords: exports ? exports.buildThermalRecords : null,
    packThermalInstances: exports ? exports.packThermalInstances : null,
  };
}

export function createThermalEaglesWasmViews(): ThermalEaglesWasmViews {
  const mod = getThermalEaglesWasmModule();
  if (mod !== null) {
    try {
      const instance = new WebAssembly.Instance(mod);
      const exports = instance.exports as unknown as ThermalEaglesWasmExports;
      if (
        exports.mem &&
        typeof exports.prepareThermalProbes === 'function' &&
        typeof exports.buildThermalRecords === 'function' &&
        typeof exports.packThermalInstances === 'function' &&
        exports.mem.buffer.byteLength ===
          THERMAL_EAGLES_WASM_MAX_PAGES * THERMAL_EAGLES_BACKING_BYTES
      ) {
        return bindViews(
          exports.mem.buffer,
          true,
          wasmGeneration,
          getThermalEaglesWasmBytes().byteLength,
          exports,
        );
      }
    } catch {
      // Fall back to pure-JS ArrayBuffer backing below.
    }
  }
  return bindViews(new ArrayBuffer(THERMAL_EAGLES_BACKING_BYTES), false, wasmGeneration, 0, null);
}

export function getThermalEaglesWasmGeneration(): number {
  return wasmGeneration;
}

export function isThermalEaglesWasmDisabledForTest(): boolean {
  return disabledForTest;
}

export function setThermalEaglesWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetThermalEaglesWasmForTest(): void {
  disabledForTest = false;
  cachedBytes = null;
  cachedModule = undefined;
  wasmGeneration++;
}
