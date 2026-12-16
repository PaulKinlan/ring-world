// Zero-import WebAssembly runtime for `packages/sim/src/hydro-skimmer/model.ts` (Refs #173).
// Static 1-page (65,536 B) linear memory, zero `memory.grow`, zero `atob`/`Buffer`,
// and transparent fallback to pure-TS whenever WebAssembly is unavailable/throws or disabled.
import type { HydroSkimmerRegime, RiverSkimSample } from '../types.ts';
import { getHydroSkimmerWasmBytes, SIM_HYDRO_SKIMMER_KERNEL_WASM_BYTES } from './bytes.ts';

export const HYDRO_SKIMMER_WASM_MAX_BYTES = 4096;
export const HYDRO_SKIMMER_WASM_PAGE_BYTES = 65_536;
export const HYDRO_SKIMMER_WASM_MAX_STEPS = 2000;
export const HYDRO_SKIMMER_WASM_MAX_SAMPLES = 128;
export const HYDRO_SKIMMER_SUMMARY_OFFSET_F64 = 32;
export const HYDRO_SKIMMER_SAMPLES_OFFSET_F64 = 64;
export const HYDRO_SKIMMER_SAMPLE_STRIDE_F64 = 9;
export const HYDRO_SKIMMER_WASM_BYTE_LENGTH = SIM_HYDRO_SKIMMER_KERNEL_WASM_BYTES;

interface HydroSkimmerKernelExports {
  readonly memory: WebAssembly.Memory;
  solve_run(steps: number, sampleCap: number): number;
}

export interface HydroSkimmerWasmInstance {
  readonly memory: WebAssembly.Memory;
  readonly f64: Float64Array;
  readonly solveRun: (steps: number, sampleCap: number) => number;
  readonly byteLength: number;
}

export interface MutableHydroSkimmerWasmSummary {
  timeS: number;
  distanceM: number;
  finalSpeedMps: number;
  peakSpeedMps: number;
  finalRegime: HydroSkimmerRegime;
  foilTakeoffTimeS: number;
  foilTimeS: number;
  cavitated: boolean;
  gliderHandoffAchieved: boolean;
  peakGliderClimbRateMps: number;
  peakCoriolisAccelMps2: number;
  minFoilDragDropRatio: number;
  totalPropulsionWorkJ: number;
  totalWakeEnergyJ: number;
  finalHeightM: number;
  sampleCount: number;
}

const IDLE_DISPOSE_MS = 1000;

let wasmEnabled = true;
let wasmInitFailed = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedInstance: HydroSkimmerWasmInstance | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/** Releases the live 64 KiB WASM instance + linear memory while retaining the compiled Module. */
export function disposeHydroSkimmerWasmInstance(): void {
  clearIdleTimer();
  cachedInstance = null;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeHydroSkimmerWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function regimeFromCode(code: number): HydroSkimmerRegime {
  if (code === 2) return 'foil-borne';
  if (code === 1) return 'planing';
  return 'displacement';
}

function ensureHydroSkimmerWasmInstance(): HydroSkimmerWasmInstance | null {
  if (cachedInstance !== null) {
    touchIdleTimer();
    return cachedInstance;
  }
  if (wasmInitFailed) return null;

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
      const bytes = getHydroSkimmerWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > HYDRO_SKIMMER_WASM_MAX_BYTES) {
        wasmInitFailed = true;
        return null;
      }
      const mod = new WebAssembly.Module(bytes);
      if (WebAssembly.Module.imports(mod).length !== 0) {
        wasmInitFailed = true;
        return null;
      }
      cachedModule = mod;
    }
    const instance = new WebAssembly.Instance(cachedModule);
    const exports = instance.exports as unknown as Partial<HydroSkimmerKernelExports>;
    if (!exports.memory || typeof exports.solve_run !== 'function') {
      wasmInitFailed = true;
      return null;
    }
    if (exports.memory.buffer.byteLength !== HYDRO_SKIMMER_WASM_PAGE_BYTES) {
      wasmInitFailed = true;
      return null;
    }
    cachedInstance = {
      memory: exports.memory,
      f64: new Float64Array(exports.memory.buffer),
      solveRun: exports.solve_run,
      byteLength: HYDRO_SKIMMER_WASM_BYTE_LENGTH,
    };
    touchIdleTimer();
    return cachedInstance;
  } catch {
    wasmInitFailed = true;
    cachedInstance = null;
    return null;
  }
}

/** Test helper returning active WASM linear-memory byte size (`0` when idle-disposed). */
export function getHydroSkimmerWasmMemoryBytesForTest(): number {
  return cachedInstance ? cachedInstance.memory.buffer.byteLength : 0;
}

/** Test helper returning whether the compiled `WebAssembly.Module` is cached. */
export function hasHydroSkimmerWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

/** Returns true when the zero-import hydro-skimmer WASM kernel compiled cleanly and is ready. */
export function isHydroSkimmerWasmAvailable(): boolean {
  return ensureHydroSkimmerWasmInstance() !== null;
}

/** Enables or disables WASM acceleration for `solveRiverSkimRun` (disabling forces pure-TS). */
export function setHydroSkimmerWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Returns whether WASM acceleration is currently enabled for `solveRiverSkimRun`. */
export function isHydroSkimmerWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Internal test helper to clear cached compilation state when testing fallback error paths. */
export function resetHydroSkimmerWasmRuntimeForTests(): void {
  clearIdleTimer();
  cachedInstance = null;
  cachedModule = null;
  wasmInitFailed = false;
  wasmEnabled = true;
}

/** Returns the active WASM instance when enabled and compiled, or `null` to use pure-TS fallback. */
export function getActiveHydroSkimmerWasmInstance(): HydroSkimmerWasmInstance | null {
  if (!wasmEnabled) return null;
  return ensureHydroSkimmerWasmInstance();
}

/** Creates a reusable mutable scratch target for zero-allocation WASM summary reads. */
export function createHydroSkimmerWasmSummary(): MutableHydroSkimmerWasmSummary {
  return {
    timeS: 0,
    distanceM: 0,
    finalSpeedMps: 0,
    peakSpeedMps: 0,
    finalRegime: 'displacement',
    foilTakeoffTimeS: -1,
    foilTimeS: 0,
    cavitated: false,
    gliderHandoffAchieved: false,
    peakGliderClimbRateMps: 0,
    peakCoriolisAccelMps2: 0,
    minFoilDragDropRatio: 1,
    totalPropulsionWorkJ: 0,
    totalWakeEnergyJ: 0,
    finalHeightM: 0,
    sampleCount: 0,
  };
}

/**
 * Executes the multi-step hydro-skimmer midpoint integrator inside static 1-page WASM memory.
 * Returns `true` on success (populating `outSummary` and `outSamples`), or `false` to fall back
 * transparently to the pure-TS path.
 */
export function solveRiverSkimRunWasmInto(
  radiusM: number,
  g0: number,
  initialSpeed: number,
  startHeightM: number,
  durationS: number,
  dt: number,
  thrustN: number,
  rideSign: number,
  currentSpeed: number,
  flowS: number,
  flowU: number,
  slopeGrade: number,
  cascadeUpdraft: number,
  massKg: number,
  foilAreaM2: number,
  foilClMax: number,
  foilDepthM: number,
  cavitationIndex: number,
  hullAreaM2: number,
  aeroDragAreaM2: number,
  gliderLaunch1GMps: number,
  steps: number,
  sampleCap: number,
  outSummary: MutableHydroSkimmerWasmSummary,
  outSamples: RiverSkimSample[] | null,
): boolean {
  const inst = getActiveHydroSkimmerWasmInstance();
  if (!inst) return false;
  if (steps < 1 || steps > HYDRO_SKIMMER_WASM_MAX_STEPS) return false;

  const f64 = inst.f64;
  f64[0] = radiusM;
  f64[1] = g0;
  f64[2] = initialSpeed;
  f64[3] = startHeightM;
  f64[4] = durationS;
  f64[5] = dt;
  f64[6] = thrustN;
  f64[7] = rideSign;
  f64[8] = currentSpeed;
  f64[9] = flowS;
  f64[10] = flowU;
  f64[11] = slopeGrade;
  f64[12] = cascadeUpdraft;
  f64[13] = massKg;
  f64[14] = foilAreaM2;
  f64[15] = foilClMax;
  f64[16] = foilDepthM;
  f64[17] = cavitationIndex;
  f64[18] = hullAreaM2;
  f64[19] = aeroDragAreaM2;
  f64[20] = gliderLaunch1GMps;

  const sampleCount = inst.solveRun(steps, sampleCap);
  if (sampleCount < 0) return false;

  const base = HYDRO_SKIMMER_SUMMARY_OFFSET_F64;
  outSummary.timeS = normZero(f64[base + 0] ?? 0);
  outSummary.distanceM = normZero(f64[base + 1] ?? 0);
  outSummary.finalSpeedMps = normZero(f64[base + 2] ?? 0);
  outSummary.peakSpeedMps = normZero(f64[base + 3] ?? 0);
  outSummary.finalRegime = regimeFromCode(f64[base + 4] ?? 0);
  outSummary.foilTakeoffTimeS = normZero(f64[base + 5] ?? -1);
  outSummary.foilTimeS = normZero(f64[base + 6] ?? 0);
  outSummary.cavitated = (f64[base + 7] ?? 0) !== 0;
  outSummary.gliderHandoffAchieved = (f64[base + 8] ?? 0) !== 0;
  outSummary.peakGliderClimbRateMps = normZero(f64[base + 9] ?? 0);
  outSummary.peakCoriolisAccelMps2 = normZero(f64[base + 10] ?? 0);
  outSummary.minFoilDragDropRatio = normZero(f64[base + 11] ?? 1);
  outSummary.totalPropulsionWorkJ = normZero(f64[base + 12] ?? 0);
  outSummary.totalWakeEnergyJ = normZero(f64[base + 13] ?? 0);
  outSummary.finalHeightM = normZero(f64[base + 14] ?? 0);
  outSummary.sampleCount = sampleCount;

  if (outSamples !== null && sampleCount > 0) {
    for (let k = 0; k < sampleCount; k++) {
      const off = HYDRO_SKIMMER_SAMPLES_OFFSET_F64 + k * HYDRO_SKIMMER_SAMPLE_STRIDE_F64;
      outSamples.push({
        timeS: normZero(f64[off + 0] ?? 0),
        distanceM: normZero(f64[off + 1] ?? 0),
        groundSpeedMps: normZero(f64[off + 2] ?? 0),
        waterRelativeSpeedMps: normZero(f64[off + 3] ?? 0),
        regime: regimeFromCode(f64[off + 4] ?? 0),
        foilFraction: normZero(f64[off + 5] ?? 0),
        totalDragForceN: normZero(f64[off + 6] ?? 0),
        wakePowerW: normZero(f64[off + 7] ?? 0),
        gliderHandoffReady: (f64[off + 8] ?? 0) !== 0,
      });
    }
  }

  return true;
}
