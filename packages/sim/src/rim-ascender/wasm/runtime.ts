// Zero-import WebAssembly runtime & pure-TS fallback dispatch for `packages/sim/src/rim-ascender`.
// Accelerates `solveRimClimbProfile` and `solveRimReentryProfile` using native IEEE-754 `f64.sqrt`
// and bit-exact Cody-Waite `exp`/`ln` in static 1-page (65,536 B) linear memory with zero
// `memory.grow`, zero WASM imports, pure-JS `B64_LUT` decoding, and zero hot-loop JS allocations.
import type {
  RimClimbProfileResult,
  RimClimbSample,
  RimReentrySample,
  RimWallSide,
} from '../types.ts';
import { SIM_RIM_ASCENDER_KERNEL_WASM_B64 } from './bytes.ts';

const SCALAR_F64_COUNT = 19;
const SAMPLE_OUT_OFFSET = 256;
const REENTRY_RAW_OFFSET = 9472;
const CLIMB_SAMPLE_STRIDE_F64 = 8;
const REENTRY_SAMPLE_STRIDE_F64 = 9;
const MAX_SAMPLES = 128;
const MAX_RAW_REENTRY_SAMPLES = 512;

// Pure-JS base64 lookup table (zero `atob` or Node `Buffer` dependency at runtime).
const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS base64 decoder matching RFC 4648 without `atob` or `Buffer`. */
export function decodeBase64Pure(b64: string): Uint8Array {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (B64_LUT[code] ?? -1) : -1;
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

const DECODED_WASM_BYTES = decodeBase64Pure(SIM_RIM_ASCENDER_KERNEL_WASM_B64);

/** Exact compiled byte length of `rim-ascender-kernel.wasm` (strictly `<= 4,096 B`). */
export const RIM_ASCENDER_KERNEL_WASM_BYTE_LENGTH = DECODED_WASM_BYTES.byteLength;

interface RimAscenderKernelExports {
  readonly memory: WebAssembly.Memory;
  solve_climb_profile(
    radiusM: number,
    rimWallHeightM: number,
    gravityG: number,
    surfaceDensityScale: number,
    startAlt: number,
    targetAlt: number,
    sinTheta: number,
    massKg: number,
    dragAreaM2: number,
    driveEff: number,
    maglevCoeff: number,
    maxComfortG: number,
    cruiseSpeed: number,
    userMaxAccel: number,
    segments: number,
    sampleCount: number,
  ): number;
  solve_reentry_profile(
    radiusM: number,
    gravityG: number,
    surfaceDensityKgM3: number,
    startAlt: number,
    targetAlt: number,
    entrySpeedMps: number,
    targetSpeedMps: number,
    directionSign: number,
    maxComfortG: number,
    maxDescentSpeed: number,
    massKg: number,
    dragAreaM2: number,
    regenEff: number,
    stepS: number,
    sampleCap: number,
  ): number;
}

interface RimAscenderWasmInstance {
  readonly exports: RimAscenderKernelExports;
  readonly scalars: Float64Array;
  readonly sampleOut: Float64Array;
  readonly reentryRaw: Float64Array;
}

export const RIM_ASCENDER_WASM_IDLE_MS = 1000;

let wasmEnabled = true;
let cachedModule: WebAssembly.Module | null | undefined;
let wasmInstance: RimAscenderWasmInstance | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let idleTouched = false;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  idleTouched = false;
}

function armIdleTimer(): void {
  if (typeof setTimeout !== 'function') return;
  idleTouched = false;
  const next = setTimeout(() => {
    idleTimer = null;
    if (idleTouched) {
      armIdleTimer();
      return;
    }
    disposeRimAscenderWasmInstance();
  }, RIM_ASCENDER_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

function touchIdleTimer(): void {
  if (idleTimer !== null) {
    idleTouched = true;
    return;
  }
  armIdleTimer();
}

/** Releases the live 64 KiB WASM instance while retaining the compiled `WebAssembly.Module`. */
export function disposeRimAscenderWasmInstance(): void {
  clearIdleTimer();
  wasmInstance = null;
}

/** Returns current live WASM linear memory bytes (`65,536` active, `0` idle). */
export function getRimAscenderWasmMemoryBytes(): number {
  return wasmInstance ? wasmInstance.exports.memory.buffer.byteLength : 0;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ensureWasmInstance(): RimAscenderWasmInstance | null {
  if (!wasmEnabled) return null;
  if (wasmInstance !== null) {
    touchIdleTimer();
    return wasmInstance;
  }
  if (cachedModule === null) return null;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedModule = null;
    return null;
  }
  try {
    if (cachedModule === undefined) {
      cachedModule = new WebAssembly.Module(DECODED_WASM_BYTES as unknown as BufferSource);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as RimAscenderKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.solve_climb_profile !== 'function' ||
      typeof exp.solve_reentry_profile !== 'function'
    ) {
      cachedModule = null;
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      scalars: new Float64Array(buf, 0, SCALAR_F64_COUNT),
      sampleOut: new Float64Array(buf, SAMPLE_OUT_OFFSET, MAX_SAMPLES * REENTRY_SAMPLE_STRIDE_F64),
      reentryRaw: new Float64Array(
        buf,
        REENTRY_RAW_OFFSET,
        MAX_RAW_REENTRY_SAMPLES * REENTRY_SAMPLE_STRIDE_F64,
      ),
    };
    armIdleTimer();
  } catch {
    cachedModule = null;
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when the hand-written rim-ascender WAT/WASM kernel compiles and instantiates cleanly. */
export function isRimAscenderWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** Enables or disables the rim-ascender WASM fast path (forcing pure-TS fallback when `false`). */
export function setRimAscenderWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** True when the rim-ascender WASM fast path is enabled. */
export function isRimAscenderWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Resets lazy WASM instantiation state for deterministic fallback & fault-injection tests. */
export function resetRimAscenderWasmRuntimeForTest(): void {
  wasmEnabled = true;
  clearIdleTimer();
  cachedModule = undefined;
  wasmInstance = null;
}

/**
 * Runs `solve_climb_profile` in WASM and materializes the `RimClimbProfileResult`.
 * Returns `null` when WebAssembly is disabled or unavailable so `model.ts` falls back to pure TS.
 */
export function runClimbProfileWasm(
  rimSide: RimWallSide,
  rimWallUM: number,
  radiusM: number,
  rimWallHeightM: number,
  gravityG: number,
  surfaceDensityScale: number,
  startAlt: number,
  targetAlt: number,
  verticalGainM: number,
  trackLengthM: number,
  sinTheta: number,
  massKg: number,
  dragAreaM2: number,
  driveEff: number,
  maglevCoeff: number,
  maxComfortG: number,
  cruiseSpeed: number,
  userMaxAccel: number,
  segments: number,
  sampleCount: number,
): RimClimbProfileResult | null {
  const inst = ensureWasmInstance();
  if (!inst) return null;

  const written = inst.exports.solve_climb_profile(
    radiusM,
    rimWallHeightM,
    gravityG,
    surfaceDensityScale,
    startAlt,
    targetAlt,
    sinTheta,
    massKg,
    dragAreaM2,
    driveEff,
    maglevCoeff,
    maxComfortG,
    cruiseSpeed,
    userMaxAccel,
    segments,
    sampleCount,
  );

  const s = inst.scalars;
  const samples: RimClimbSample[] = [];
  if (written >= 2) {
    const buf = inst.sampleOut;
    for (let i = 0; i < written; i++) {
      const base = i * CLIMB_SAMPLE_STRIDE_F64;
      samples.push({
        timeS: normZero(buf[base] as number),
        altitudeM: normZero(buf[base + 1] as number),
        speedMps: normZero(buf[base + 2] as number),
        feltGLoad: normZero(buf[base + 3] as number),
        electricalPowerW: normZero(buf[base + 4] as number),
        earthRelativeDensity: normZero(buf[base + 5] as number),
        requiresPressurization: (buf[base + 6] as number) !== 0,
        inVacuum: (buf[base + 7] as number) !== 0,
      });
    }
  }

  const vacTimeS = normZero(s[13] as number);
  const endInVacuum = (s[14] as number) !== 0;

  return {
    valid: true,
    rimSide,
    rimWallUM: normZero(rimWallUM),
    startAltitudeM: normZero(startAlt),
    targetAltitudeM: normZero(targetAlt),
    verticalGainM: normZero(verticalGainM),
    trackLengthM: normZero(trackLengthM),
    totalTimeS: normZero(s[1] as number),
    peakSpeedMps: normZero(s[0] as number),
    peakGLoad: normZero(s[2] as number),
    peakCoriolisAccelMps2: normZero(s[3] as number),
    peakMechanicalPowerW: normZero(s[4] as number),
    peakElectricalPowerW: normZero(s[5] as number),
    peakDynamicPressurePa: normZero(s[6] as number),
    totalGravityWorkJ: normZero(s[7] as number),
    totalDragEnergyJ: normZero(s[8] as number),
    totalElectricalEnergyJ: normZero(s[9] as number),
    cabinPressurizationAltitudeM: normZero(s[10] as number),
    cabinPressurizationTimeS: normZero(s[11] as number),
    vacuumEntryAltitudeM: normZero(s[12] as number),
    vacuumEntryTimeS: vacTimeS,
    reachesVacuum: endInVacuum || vacTimeS >= 0,
    withinComfortLimit: (s[16] as number) !== 0,
    potentialEnergyRelErr: normZero(s[15] as number),
    samples,
  };
}

/** Zero-allocation scratch output populated by `runReentryProfileWasm`. */
export interface WasmReentryScratch {
  completed: boolean;
  durationS: number;
  altitudeM: number;
  finalSpeedMps: number;
  arcDistanceM: number;
  peakGLoad: number;
  peakDynamicPressurePa: number;
  peakHeatFluxProxyWm2: number;
  regenEnergyRecoveredJ: number;
  aeroDissipatedEnergyJ: number;
  withinComfortLimit: boolean;
}

const reentryScratch: WasmReentryScratch = {
  completed: false,
  durationS: 0,
  altitudeM: 0,
  finalSpeedMps: 0,
  arcDistanceM: 0,
  peakGLoad: 0,
  peakDynamicPressurePa: 0,
  peakHeatFluxProxyWm2: 0,
  regenEnergyRecoveredJ: 0,
  aeroDissipatedEnergyJ: 0,
  withinComfortLimit: false,
};

function pushReentrySample(out: RimReentrySample[], buf: Float64Array, idx: number): void {
  const base = idx * REENTRY_SAMPLE_STRIDE_F64;
  out.push({
    timeS: normZero(buf[base] as number),
    altitudeM: normZero(buf[base + 1] as number),
    speedMps: normZero(buf[base + 2] as number),
    descentSpeedMps: normZero(buf[base + 3] as number),
    feltGLoad: normZero(buf[base + 4] as number),
    aeroDecelMps2: normZero(buf[base + 5] as number),
    retroDecelMps2: normZero(buf[base + 6] as number),
    dynamicPressurePa: normZero(buf[base + 7] as number),
    heatFluxProxyWm2: normZero(buf[base + 8] as number),
  });
}

/**
 * Runs `solve_reentry_profile` in WASM into a zero-alloc scratch record (plus optional `outSamples`).
 * Returns `null` when WebAssembly is disabled or unavailable so `model.ts` falls back to pure TS.
 */
export function runReentryProfileWasm(
  radiusM: number,
  gravityG: number,
  surfaceDensityKgM3: number,
  startAlt: number,
  targetAlt: number,
  entrySpeedMps: number,
  targetSpeedMps: number,
  directionSign: number,
  maxComfortG: number,
  maxDescentSpeed: number,
  massKg: number,
  dragAreaM2: number,
  regenEff: number,
  stepS: number,
  sampleCap: number,
  outSamples: RimReentrySample[],
): WasmReentryScratch | null {
  const inst = ensureWasmInstance();
  if (!inst) return null;

  const ret = inst.exports.solve_reentry_profile(
    radiusM,
    gravityG,
    surfaceDensityKgM3,
    startAlt,
    targetAlt,
    entrySpeedMps,
    targetSpeedMps,
    directionSign,
    maxComfortG,
    maxDescentSpeed,
    massKg,
    dragAreaM2,
    regenEff,
    stepS,
    sampleCap,
  );

  const s = inst.scalars;
  reentryScratch.completed = (s[0] as number) !== 0;
  reentryScratch.durationS = normZero(s[1] as number);
  reentryScratch.altitudeM = normZero(s[2] as number);
  reentryScratch.finalSpeedMps = normZero(s[3] as number);
  reentryScratch.arcDistanceM = normZero(s[4] as number);
  reentryScratch.peakGLoad = normZero(s[5] as number);
  reentryScratch.peakDynamicPressurePa = normZero(s[6] as number);
  reentryScratch.peakHeatFluxProxyWm2 = normZero(s[7] as number);
  reentryScratch.regenEnergyRecoveredJ = normZero(s[8] as number);
  reentryScratch.aeroDissipatedEnergyJ = normZero(s[9] as number);
  reentryScratch.withinComfortLimit = (s[10] as number) !== 0;

  if (sampleCap >= 2) {
    if (ret < 0) {
      const count = -ret;
      const buf = inst.sampleOut;
      for (let j = 0; j < count; j++) {
        pushReentrySample(outSamples, buf, j);
      }
    } else if (ret > 0) {
      const buf = inst.reentryRaw;
      if (ret <= sampleCap) {
        for (let j = 0; j < ret; j++) {
          pushReentrySample(outSamples, buf, j);
        }
      } else {
        for (let j = 0; j < sampleCap; j++) {
          const idx = Math.round((j / (sampleCap - 1)) * (ret - 1));
          pushReentrySample(outSamples, buf, idx);
        }
      }
    }
  }

  return reentryScratch;
}
