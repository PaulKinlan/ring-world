// Zero-import WebAssembly runtime for `packages/sim/src/coriolis-hops` (Refs #173).
// Runs exact IEEE-754 float64 RK4 ballistic Coriolis hop integration + secant touchdown refinement
// with static 1-page (65,536 B) linear memory, zero `memory.grow`, pure-JS `B64_LUT`, and clean
// fallback when WebAssembly is unavailable or disabled.
import type { CoriolisHopTrajectorySample } from '../types.ts';
import { SIM_CORIOLIS_HOPS_KERNEL_WASM_B64 } from './bytes.ts';

const OFF_RESULT_BYTES = 0;
const RESULT_FLOATS = 16;
const OFF_SAMPLES_BYTES = 128;
const MAX_RECORDED_SAMPLES = 256;
const SAMPLE_FLOATS = 8;

let b64Lut: Int16Array | null = null;

function getB64Lut(): Int16Array {
  if (b64Lut) return b64Lut;
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  b64Lut = lut;
  return lut;
}

/** Pure-JS base64 decoder matching RFC 4648 without `atob` or `Buffer`. */
export function decodeBase64Pure(b64: string): Uint8Array {
  const lut = getB64Lut();
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (lut[code] ?? -1) : -1;
    if (val < 0) continue;
    bits = (bits << 6) | val;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      out[outPos++] = (bits >>> bitCount) & 0xff;
    }
  }
  return outPos === outLen ? out : out.subarray(0, outPos);
}

let decodedWasmBytes: Uint8Array | null = null;

function getDecodedWasmBytes(): Uint8Array {
  if (!decodedWasmBytes) {
    decodedWasmBytes = decodeBase64Pure(SIM_CORIOLIS_HOPS_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `coriolis-hops-kernel.wasm` (strictly `<= 4,096 B`). */
export const CORIOLIS_HOPS_KERNEL_WASM_BYTE_LENGTH = (() => {
  let end = SIM_CORIOLIS_HOPS_KERNEL_WASM_B64.length;
  while (end > 0 && SIM_CORIOLIS_HOPS_KERNEL_WASM_B64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
})();

interface CoriolisHopsKernelExports {
  readonly memory: WebAssembly.Memory;
  solve_hop(
    radiusM: number,
    g0: number,
    startH: number,
    velSMps: number,
    velUMps: number,
    velHMps: number,
    groundH: number,
    maxTimeS: number,
    dt: number,
    maxSteps: number,
    recordSamples: number,
  ): number;
}

interface CoriolisHopsWasmInstance {
  readonly exports: CoriolisHopsKernelExports;
  readonly resultF64: Float64Array;
  readonly samplesF64: Float64Array;
}

/** Mutable output record populated by `solveCoriolisHopWasmInto` (zero heap allocations). */
export interface MutableCoriolisHopWasmResult {
  landed: boolean;
  weightlessEscape: boolean;
  airtimeS: number;
  apexHeightM: number;
  rangeSM: number;
  rangeUM: number;
  finalH: number;
  finalVs: number;
  finalVh: number;
  launchGRatio: number;
  apexGRatio: number;
  minGRatio: number;
  maxGRatio: number;
  angularMomentumDriftRel: number;
  horizontalRangeM: number;
  landingSpeedMps: number;
}

const IDLE_DISPOSE_MS = 1000;

let wasmEnabled = true;
let wasmInitFailed = false;
let cachedModule: WebAssembly.Module | null = null;
let wasmInstance: CoriolisHopsWasmInstance | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/** Releases the live 64 KiB WASM instance + linear memory while keeping the compiled Module cached. */
export function disposeCoriolisHopsWasmInstance(): void {
  clearIdleTimer();
  wasmInstance = null;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeCoriolisHopsWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ensureWasmInstance(): CoriolisHopsWasmInstance | null {
  if (!wasmEnabled || wasmInitFailed) return null;
  if (wasmInstance !== null) {
    touchIdleTimer();
    return wasmInstance;
  }
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmInitFailed = true;
    return null;
  }
  try {
    if (cachedModule === null) {
      cachedModule = new WebAssembly.Module(getDecodedWasmBytes() as unknown as BufferSource);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as CoriolisHopsKernelExports;
    if (!(exp.memory instanceof WebAssembly.Memory) || typeof exp.solve_hop !== 'function') {
      wasmInitFailed = true;
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      resultF64: new Float64Array(buf, OFF_RESULT_BYTES, RESULT_FLOATS),
      samplesF64: new Float64Array(buf, OFF_SAMPLES_BYTES, MAX_RECORDED_SAMPLES * SAMPLE_FLOATS),
    };
    touchIdleTimer();
  } catch {
    wasmInitFailed = true;
    wasmInstance = null;
  }
  return wasmInstance;
}

/** Test helper returning current active WASM linear-memory byte size (`0` when idle-disposed). */
export function getCoriolisHopsWasmMemoryBytesForTest(): number {
  return wasmInstance ? wasmInstance.exports.memory.buffer.byteLength : 0;
}

/** Test helper returning whether the compiled `WebAssembly.Module` is currently cached. */
export function hasCoriolisHopsWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

/** True when WebAssembly compiled and instantiated cleanly on this runtime. */
export function isCoriolisHopsWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM kernel is currently enabled and instantiated. */
export function isCoriolisHopsWasmActive(): boolean {
  return ensureWasmInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setCoriolisHopsWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets lazy initialization state for deterministic unit tests (e.g. mocked WebAssembly failure). */
export function resetCoriolisHopsWasmRuntimeForTest(): void {
  clearIdleTimer();
  wasmEnabled = true;
  wasmInitFailed = false;
  cachedModule = null;
  wasmInstance = null;
}

/**
 * Executes the WASM RK4 ballistic hop solver into `out` (and optionally appends recorded trajectory
 * samples to `samplesOut`). Returns `true` when executed via WASM, or `false` to fall back to TS.
 */
export function solveCoriolisHopWasmInto(
  radiusM: number,
  g0: number,
  startH: number,
  velSMps: number,
  velUMps: number,
  velHMps: number,
  groundH: number,
  maxTimeS: number,
  dt: number,
  maxSteps: number,
  recordSamples: number,
  out: MutableCoriolisHopWasmResult,
  samplesOut?: CoriolisHopTrajectorySample[],
): boolean {
  const inst = ensureWasmInstance();
  if (!inst) return false;
  if (
    !Number.isFinite(radiusM) ||
    radiusM <= 10 ||
    !Number.isFinite(g0) ||
    g0 <= 0 ||
    !Number.isFinite(startH) ||
    !Number.isFinite(velSMps) ||
    !Number.isFinite(velUMps) ||
    !Number.isFinite(velHMps) ||
    !Number.isFinite(groundH) ||
    !Number.isFinite(maxTimeS) ||
    !(maxTimeS > 0) ||
    !Number.isFinite(dt) ||
    !(dt > 0)
  ) {
    return false;
  }

  const safeMaxSteps = Math.max(0, Math.min(4096, Math.floor(maxSteps)));
  const safeRecord = Math.max(0, Math.min(MAX_RECORDED_SAMPLES, Math.floor(recordSamples)));

  const sampleCount = inst.exports.solve_hop(
    radiusM,
    g0,
    startH,
    velSMps,
    velUMps,
    velHMps,
    groundH,
    maxTimeS,
    dt,
    safeMaxSteps,
    safeRecord,
  );

  const r = inst.resultF64;
  out.landed = (r[0] ?? 0) > 0.5;
  out.weightlessEscape = (r[1] ?? 0) > 0.5;
  out.airtimeS = normZero(r[2] ?? 0);
  out.apexHeightM = normZero(r[3] ?? 0);
  out.rangeSM = normZero(r[4] ?? 0);
  out.rangeUM = normZero(r[5] ?? 0);
  out.finalH = normZero(r[6] ?? 0);
  out.finalVs = normZero(r[7] ?? 0);
  out.finalVh = normZero(r[8] ?? 0);
  out.launchGRatio = normZero(r[9] ?? 0);
  out.apexGRatio = normZero(r[10] ?? 0);
  out.minGRatio = normZero(r[11] ?? 0);
  out.maxGRatio = normZero(r[12] ?? 0);
  out.angularMomentumDriftRel = normZero(r[13] ?? 0);
  out.horizontalRangeM = normZero(r[14] ?? 0);
  out.landingSpeedMps = normZero(r[15] ?? 0);

  if (samplesOut && sampleCount > 0) {
    const sBuf = inst.samplesF64;
    const clampedCount = Math.min(sampleCount, MAX_RECORDED_SAMPLES);
    for (let i = 0; i < clampedCount; i++) {
      const base = i * SAMPLE_FLOATS;
      samplesOut.push({
        timeS: normZero(sBuf[base] ?? 0),
        deltaSM: normZero(sBuf[base + 1] ?? 0),
        deltaUM: normZero(sBuf[base + 2] ?? 0),
        heightM: normZero(sBuf[base + 3] ?? 0),
        velSMps: normZero(sBuf[base + 4] ?? 0),
        velUMps: normZero(sBuf[base + 5] ?? 0),
        velHMps: normZero(sBuf[base + 6] ?? 0),
        gRatio: normZero(sBuf[base + 7] ?? 0),
      });
    }
  }
  return true;
}
