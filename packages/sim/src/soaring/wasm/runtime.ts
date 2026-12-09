// Lazy synchronous WebAssembly runtime for @arcward/sim soaring flight computer
// (`packages/sim/src/soaring/computer.ts`, Refs #736).
//
// `soaring-kernel.wasm` is strictly <= 4,096 B with zero external imports and fixed 1-page
// (65,536 B) linear memory (0 memory.grow), falling back cleanly to pure TypeScript when
// dynamic WebAssembly compilation is disallowed (e.g. Cloudflare Workers).
import { SOARING_KERNEL_WASM_B64 } from './bytes.ts';

export const SOARING_WASM_BATCH_LIMIT = 512;

// Pure-JS base64 LUT decode (no host `atob` dependency so bare Workers / sandboxes work identically).
const B64_LUT = new Uint8Array(128);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodeBase64NoAtob(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let outPos = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outPos < outLen) out[outPos++] = (triple >>> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (triple >>> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = triple & 0xff;
  }
  return out;
}

interface SoaringKernelExports {
  mem: WebAssembly.Memory;
  stepVariometer(
    velH: number,
    airspeed: number,
    yaw: number,
    reducedMotion: number,
    dtS: number,
    localGMps2: number,
  ): void;
  stepVariometerBatch(count: number, reducedMotion: number, dtS: number, localGMps2: number): void;
  computeGlideReach(
    fromTs0: number,
    fromS: number,
    fromU: number,
    fromH: number,
    targetTs0: number,
    targetS: number,
    targetU: number,
    targetH: number,
    C: number,
    gravityRatio: number,
    nominalLD: number,
    cruiseMps: number,
    headwindMps: number,
    safetyMarginM: number,
  ): void;
  computeGlideReachBatch(
    count: number,
    fromTs0: number,
    fromS: number,
    fromU: number,
    fromH: number,
    C: number,
    gravityRatio: number,
    nominalLD: number,
    cruiseMps: number,
    headwindMps: number,
    safetyMarginM: number,
  ): void;
  stepCrossCountry(
    ts0: number,
    s: number,
    u: number,
    h: number,
    C: number,
    gliderActive: number,
    altAglM: number,
    teClimbMps: number,
    dtS: number,
  ): void;
}

export interface SoaringKernelRuntime {
  readonly exports: SoaringKernelExports;
  readonly varioF64: Float64Array;
  readonly varioI32: Int32Array;
  readonly reachF64: Float64Array;
  readonly reachI32: Int32Array;
  readonly xcF64: Float64Array;
  readonly xcI32: Int32Array;
  readonly inA: Float64Array;
  readonly inB: Float64Array;
  readonly inC: Float64Array;
  readonly inD: Float64Array;
  readonly outA: Float64Array;
  readonly outB: Float64Array;
  readonly outC: Float64Array;
  readonly outD: Float64Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: SoaringKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Test-only toggle for differential WASM vs Pure-TS parity & fallback testing. */
export function setForceSoaringTsFallback(force: boolean): void {
  forceTsFallback = force;
}

/** Returns raw `soaring-kernel.wasm` bytes (`<= 4,096 B`, zero imports). */
export function getSoaringKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64NoAtob(SOARING_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches `soaring-kernel.wasm`, or returns null when dynamic Wasm is unavailable. */
export function getSoaringKernelWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getSoaringKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled `soaring-kernel.wasm` module transferred across workers. */
export function seedSoaringKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

export function getSoaringKernelRuntime(): SoaringKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getSoaringKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as SoaringKernelExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      varioF64: new Float64Array(buffer, 0, 10),
      varioI32: new Int32Array(buffer, 128, 5),
      reachF64: new Float64Array(buffer, 256, 8),
      reachI32: new Int32Array(buffer, 384, 1),
      xcF64: new Float64Array(buffer, 512, 10),
      xcI32: new Int32Array(buffer, 640, 3),
      inA: new Float64Array(buffer, 4096, SOARING_WASM_BATCH_LIMIT),
      inB: new Float64Array(buffer, 8192, SOARING_WASM_BATCH_LIMIT),
      inC: new Float64Array(buffer, 12288, SOARING_WASM_BATCH_LIMIT),
      inD: new Float64Array(buffer, 16384, SOARING_WASM_BATCH_LIMIT),
      outA: new Float64Array(buffer, 20480, SOARING_WASM_BATCH_LIMIT),
      outB: new Float64Array(buffer, 24576, SOARING_WASM_BATCH_LIMIT),
      outC: new Float64Array(buffer, 28672, SOARING_WASM_BATCH_LIMIT),
      outD: new Float64Array(buffer, 32768, SOARING_WASM_BATCH_LIMIT),
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when `soaring-kernel.wasm` is compiled, instantiated, and active. */
export function isSoaringWasmAvailable(): boolean {
  return getSoaringKernelRuntime() !== null;
}

/**
 * Evaluates 1 glider origin -> `N` wrap-safe final-glide targets in chunked 512-item WASM batches.
 * Returns `false` cleanly when WASM is disabled or inputs exceed safe fmod magnitude (`1e14`).
 */
export function computeGlideReachBatchWasm(
  fromTs0: number,
  fromS: number,
  fromU: number,
  fromH: number,
  targetTs0: Float64Array,
  targetS: Float64Array,
  targetU: Float64Array,
  targetH: Float64Array,
  C: number,
  gravityRatio: number,
  nominalLD: number,
  cruiseMps: number,
  headwindMps: number,
  safetyMarginM: number,
  outDistM: Float64Array,
  outMarginM: Float64Array,
  outMaxReachM: Float64Array,
  outEtaS: Float64Array,
): boolean {
  const n = Math.min(
    targetTs0.length,
    targetS.length,
    targetU.length,
    targetH.length,
    outDistM.length,
    outMarginM.length,
    outMaxReachM.length,
    outEtaS.length,
  );
  if (n <= 0) return true;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(fromTs0) || !Number.isFinite(fromS)) {
    return false;
  }
  const rt = getSoaringKernelRuntime();
  if (!rt) return false;
  for (let start = 0; start < n; start += SOARING_WASM_BATCH_LIMIT) {
    const count = Math.min(SOARING_WASM_BATCH_LIMIT, n - start);
    for (let i = 0; i < count; i++) {
      const ts0 = targetTs0[start + i] as number;
      const s = targetS[start + i] as number;
      if (
        !Number.isFinite(ts0) ||
        !Number.isFinite(s) ||
        Math.abs(ts0 - fromTs0) > 1e14 ||
        Math.abs(s - fromS) > 1e14
      ) {
        return false;
      }
    }
    rt.inA.set(targetTs0.subarray(start, start + count));
    rt.inB.set(targetS.subarray(start, start + count));
    rt.inC.set(targetU.subarray(start, start + count));
    rt.inD.set(targetH.subarray(start, start + count));
    rt.exports.computeGlideReachBatch(
      count,
      fromTs0,
      fromS,
      fromU,
      fromH,
      C,
      gravityRatio,
      nominalLD,
      cruiseMps,
      headwindMps,
      safetyMarginM,
    );
    outDistM.set(rt.outA.subarray(0, count), start);
    outMarginM.set(rt.outB.subarray(0, count), start);
    outMaxReachM.set(rt.outC.subarray(0, count), start);
    outEtaS.set(rt.outD.subarray(0, count), start);
  }
  return true;
}

/**
 * Evaluates a variometer trajectory of `N` fixed-`dtS` samples in 512-tick WASM chunks,
 * updating the internal variometer state in linear memory and returning `teClimb`, `pitchHz`,
 * and `cadenceHz` arrays.
 */
export function stepVariometerBatchWasm(
  initialState: {
    initialized: boolean;
    prevAirspeedMps: number;
    prevYawRad: number;
    prevTeClimbMps: number;
    teClimbMps: number;
    rawClimbMps: number;
    yawRateRadS: number;
    lastGoodTurnDir: 1 | -1;
    beepPhase: number;
  },
  velH: Float64Array,
  airspeed: Float64Array,
  yawRad: Float64Array,
  reducedMotion: boolean,
  dtS: number,
  localGMps2: number,
  outTeClimb: Float64Array,
  outPitchHz: Float64Array,
  outCadenceHz: Float64Array,
): boolean {
  const n = Math.min(
    velH.length,
    airspeed.length,
    yawRad.length,
    outTeClimb.length,
    outPitchHz.length,
    outCadenceHz.length,
  );
  if (n <= 0) return true;
  if (!Number.isFinite(dtS) || dtS <= 0 || !Number.isFinite(localGMps2) || localGMps2 <= 0) {
    return false;
  }
  const rt = getSoaringKernelRuntime();
  if (!rt) return false;
  const f = rt.varioF64;
  const iv = rt.varioI32;
  f[0] = initialState.prevAirspeedMps;
  f[1] = initialState.prevYawRad;
  f[2] = initialState.prevTeClimbMps;
  f[3] = initialState.teClimbMps;
  f[4] = initialState.rawClimbMps;
  f[5] = initialState.yawRateRadS;
  f[6] = initialState.beepPhase;
  iv[0] = initialState.initialized ? 1 : 0;
  iv[1] = initialState.lastGoodTurnDir;

  const rm = reducedMotion ? 1 : 0;
  for (let start = 0; start < n; start += SOARING_WASM_BATCH_LIMIT) {
    const count = Math.min(SOARING_WASM_BATCH_LIMIT, n - start);
    rt.inB.set(velH.subarray(start, start + count));
    rt.inC.set(airspeed.subarray(start, start + count));
    rt.inD.set(yawRad.subarray(start, start + count));
    rt.exports.stepVariometerBatch(count, rm, dtS, localGMps2);
    outTeClimb.set(rt.outA.subarray(0, count), start);
    outPitchHz.set(rt.outB.subarray(0, count), start);
    outCadenceHz.set(rt.outC.subarray(0, count), start);
  }
  return true;
}
