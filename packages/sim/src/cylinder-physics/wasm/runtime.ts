// Lazy synchronous WebAssembly runtime for @arcward/sim O'Neill cylinder interior physics
// (`packages/sim/src/cylinder-physics/physics.ts`, Refs #736).
//
// `cylinder-kernel.wasm` is 1,986 B (<= 4,096 B) with zero external imports and fixed 1-page
// (65,536 B) linear memory (0 memory.grow), falling back cleanly to pure TypeScript when
// dynamic WebAssembly compilation is disallowed (e.g. Cloudflare Workers).
import { CYLINDER_KERNEL_WASM_B64 } from './bytes.ts';

export const CYLINDER_WASM_BATCH_LIMIT = 512;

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

interface CylinderKernelExports {
  mem: WebAssembly.Memory;
  cylinderRimSpeed(radiusM: number, g0: number, spinMps: number): number;
  cylinderAngularVelocity(isClosed: number, radiusM: number, g0: number, spinMps: number): number;
  effectiveGravityAt(
    isClosed: number,
    radiusM: number,
    g0: number,
    spinMps: number,
    altitudeM: number,
    spinwardSpeedMps: number,
  ): number;
  coriolisAcceleration(
    isClosed: number,
    radiusM: number,
    g0: number,
    spinMps: number,
    vs: number,
    vh: number,
    comfortScale: number,
  ): void;
  evalAxialMicrogravity(
    isClosed: number,
    radiusM: number,
    g0: number,
    spinMps: number,
    altitudeM: number,
    comfortScale: number,
  ): void;
  evalEffectiveGravityBatch(
    count: number,
    isClosed: number,
    radiusM: number,
    g0: number,
    spinMps: number,
  ): void;
  evalCoriolisBatch(
    count: number,
    isClosed: number,
    radiusM: number,
    g0: number,
    spinMps: number,
    comfortScale: number,
  ): void;
  evalMicrogravityBatch(
    count: number,
    isClosed: number,
    radiusM: number,
    g0: number,
    spinMps: number,
  ): void;
}

export interface CylinderKernelRuntime {
  readonly exports: CylinderKernelExports;
  readonly outScalarF64: Float64Array;
  readonly outScalarI32: Int32Array;
  readonly inAltM: Float64Array;
  readonly inVelS: Float64Array;
  readonly inVelH: Float64Array;
  readonly outA: Float64Array;
  readonly outB: Float64Array;
  readonly outC: Float64Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: CylinderKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Test-only toggle for differential WASM vs Pure-TS parity & fallback testing. */
export function setForceCylinderPhysicsTsFallback(force: boolean): void {
  forceTsFallback = force;
}

/** Returns raw `cylinder-kernel.wasm` bytes (`<= 4,096 B`, zero imports). */
export function getCylinderKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64NoAtob(CYLINDER_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches `cylinder-kernel.wasm`, or returns null when dynamic Wasm is unavailable. */
export function getCylinderKernelWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getCylinderKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled `cylinder-kernel.wasm` module (e.g. transferred across workers). */
export function seedCylinderKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

export function getCylinderKernelRuntime(): CylinderKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getCylinderKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as CylinderKernelExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      outScalarF64: new Float64Array(buffer, 0, 9),
      outScalarI32: new Int32Array(buffer, 128, 3),
      inAltM: new Float64Array(buffer, 4096, CYLINDER_WASM_BATCH_LIMIT),
      inVelS: new Float64Array(buffer, 8192, CYLINDER_WASM_BATCH_LIMIT),
      inVelH: new Float64Array(buffer, 12288, CYLINDER_WASM_BATCH_LIMIT),
      outA: new Float64Array(buffer, 16384, CYLINDER_WASM_BATCH_LIMIT),
      outB: new Float64Array(buffer, 20480, CYLINDER_WASM_BATCH_LIMIT),
      outC: new Float64Array(buffer, 24576, CYLINDER_WASM_BATCH_LIMIT),
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when `cylinder-kernel.wasm` is compiled, instantiated, and active. */
export function isCylinderPhysicsWasmAvailable(): boolean {
  return getCylinderKernelRuntime() !== null;
}

/** Batched `effectiveGravityAt` evaluation across `(altsM[i], spinSpeedsMps[i]) -> out[i]`. */
export function evalEffectiveGravityBatchWasm(
  isClosed: boolean,
  radiusM: number,
  g0: number,
  spinMps: number,
  altsM: Float64Array,
  spinSpeedsMps: Float64Array,
  out: Float64Array,
): boolean {
  const n = Math.min(altsM.length, spinSpeedsMps.length, out.length);
  if (n <= 0) return true;
  const rt = getCylinderKernelRuntime();
  if (!rt) return false;
  const closedFlag = isClosed ? 1 : 0;
  for (let start = 0; start < n; start += CYLINDER_WASM_BATCH_LIMIT) {
    const count = Math.min(CYLINDER_WASM_BATCH_LIMIT, n - start);
    rt.inAltM.set(altsM.subarray(start, start + count));
    rt.inVelS.set(spinSpeedsMps.subarray(start, start + count));
    rt.exports.evalEffectiveGravityBatch(count, closedFlag, radiusM, g0, spinMps);
    out.set(rt.outA.subarray(0, count), start);
  }
  return true;
}

/** Batched Coriolis `(vsArr[i], vhArr[i]) -> (outAs[i], outAh[i])`. */
export function evalCoriolisBatchWasm(
  isClosed: boolean,
  radiusM: number,
  g0: number,
  spinMps: number,
  comfortScale: number,
  vsArr: Float64Array,
  vhArr: Float64Array,
  outAs: Float64Array,
  outAh: Float64Array,
): boolean {
  const n = Math.min(vsArr.length, vhArr.length, outAs.length, outAh.length);
  if (n <= 0) return true;
  const rt = getCylinderKernelRuntime();
  if (!rt) return false;
  const closedFlag = isClosed ? 1 : 0;
  for (let start = 0; start < n; start += CYLINDER_WASM_BATCH_LIMIT) {
    const count = Math.min(CYLINDER_WASM_BATCH_LIMIT, n - start);
    rt.inVelS.set(vsArr.subarray(start, start + count));
    rt.inVelH.set(vhArr.subarray(start, start + count));
    rt.exports.evalCoriolisBatch(count, closedFlag, radiusM, g0, spinMps, comfortScale);
    outAs.set(rt.outA.subarray(0, count), start);
    outAh.set(rt.outB.subarray(0, count), start);
  }
  return true;
}

/** Batched microgravity `altsM[i] -> (outEffG[i], outZeroG[i], outLocalSpin[i])`. */
export function evalMicrogravityBatchWasm(
  isClosed: boolean,
  radiusM: number,
  g0: number,
  spinMps: number,
  altsM: Float64Array,
  outEffG: Float64Array,
  outZeroG: Float64Array,
  outLocalSpin: Float64Array,
): boolean {
  const n = Math.min(altsM.length, outEffG.length, outZeroG.length, outLocalSpin.length);
  if (n <= 0) return true;
  const rt = getCylinderKernelRuntime();
  if (!rt) return false;
  const closedFlag = isClosed ? 1 : 0;
  for (let start = 0; start < n; start += CYLINDER_WASM_BATCH_LIMIT) {
    const count = Math.min(CYLINDER_WASM_BATCH_LIMIT, n - start);
    rt.inAltM.set(altsM.subarray(start, start + count));
    rt.exports.evalMicrogravityBatch(count, closedFlag, radiusM, g0, spinMps);
    outEffG.set(rt.outA.subarray(0, count), start);
    outZeroG.set(rt.outB.subarray(0, count), start);
    outLocalSpin.set(rt.outC.subarray(0, count), start);
  }
  return true;
}
