// Zero-import WAT/WASM runtime for `@arcward/sim/maneuvers` (Refs #736, #2219).
// Uses a pure-JS base64 LUT (no `atob`, no `Buffer`), static 1-page memory (65,536 B),
// and transparent fallback to pure-TS when `WebAssembly` is unavailable or compilation fails.
import { CRAFT_MANEUVER_PROFILES, type CraftManeuverProfile } from '../types.ts';
import { MANEUVERS_KERNEL_WASM_B64 } from './bytes.ts';

export const MANEUVER_SLOT_BASE_BYTES = 640;
export const MANEUVER_SLOT_BASE_F64 = MANEUVER_SLOT_BASE_BYTES / 8;
export const MANEUVER_SLOT_STRIDE_F64 = 64;
export const MANEUVER_SLOT_STRIDE_BYTES = MANEUVER_SLOT_STRIDE_F64 * 8;
export const MANEUVER_MAX_BATCH = 126;

export interface ManeuversWasmExports {
  readonly mem: WebAssembly.Memory;
  readonly stepSlot: (baseByteOffset: number) => void;
  readonly stepBatch: (count: number) => void;
}

export interface ManeuversWasmRuntime {
  readonly exports: ManeuversWasmExports;
  readonly f64: Float64Array;
  readonly byteLength: number;
}

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS base64 decoder (`0` `atob`, `0` `Buffer`, safe in workers and worklets). */
export function decodeManeuversWasmB64(b64: string): Uint8Array {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array((end * 3) >> 2);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < end; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const v = B64_LUT[code] ?? -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, outIdx);
}

function writeProfileTable(f64: Float64Array, base: number, p: CraftManeuverProfile): void {
  f64[base + 0] = p.baseBoostSpeedMps;
  f64[base + 1] = p.overdriveSpeedMultiplier;
  f64[base + 2] = p.pulseImpulseMps;
  f64[base + 3] = p.pulseDurationS;
  f64[base + 4] = p.pulseEnergyCost;
  f64[base + 5] = p.pulseHeatSpike;
  f64[base + 6] = p.pulseCooldownS;
  f64[base + 7] = p.boostHeatRatePerS;
  f64[base + 8] = p.boostEnergyDrainPerS;
  f64[base + 9] = p.boostMinEnergy;
  f64[base + 10] = p.baseCoolRatePerS;
  f64[base + 11] = p.highAltitudeCoolBonusPerS;
  f64[base + 12] = p.vacuumRadiativeCoolRatePerS;
  f64[base + 13] = p.overheatVentRatePerS;
  f64[base + 14] = p.overheatRecoveryThreshold;
  f64[base + 15] = p.energyRechargeRatePerS;
  f64[base + 16] = p.energyRechargeDelayS;
  f64[base + 17] = p.barrelRollDurationS;
  f64[base + 18] = p.barrelRollCooldownS;
  f64[base + 19] = p.barrelRollEnergyCost;
  f64[base + 20] = p.barrelRollEvadeStartFrac;
  f64[base + 21] = p.barrelRollEvadeEndFrac;
  f64[base + 22] = p.barrelRollCrosswindShed;
  f64[base + 23] = p.barrelRollLateralDodgeMps;
  f64[base + 24] = p.splitSDurationS;
  f64[base + 25] = p.splitSCooldownS;
  f64[base + 26] = p.splitSEnergyCost;
  f64[base + 27] = p.splitSMaxGLoad;
  f64[base + 28] = p.splitSMinAglM;
  f64[base + 29] = p.splitSExitBurstMps;
  f64[base + 30] = p.slingshotMinUpdraftMps;
  f64[base + 31] = p.slingshotCooldownS;
  f64[base + 32] = p.slingshotEnergyGain;
  f64[base + 33] = p.slingshotHeatVent;
  f64[base + 34] = p.slingshotSpeedBurstMps;
  f64[base + 35] = p.slingshotDurationS;
  f64[base + 36] = p.skimTickIntervalS;
  f64[base + 37] = p.comboDecayDurationS;
}

export const MANEUVERS_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedByteLength = 0;
let cachedRuntime: ManeuversWasmRuntime | null = null;
let forceTsFallback = false;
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
    disposeManeuversWasmInstance();
  }, MANEUVERS_WASM_IDLE_MS);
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

/** Releases the live WASM instance (64 KiB -> 0 B idle) while retaining the compiled Module. */
export function disposeManeuversWasmInstance(): void {
  clearIdleTimer();
  cachedRuntime = null;
}

/** Clears both live instance and cached compiled Module (for cold-boot & fault tests). */
export function resetManeuversWasmCacheForTest(): void {
  disposeManeuversWasmInstance();
  cachedModule = undefined;
}

/** Returns current live WASM linear memory bytes held by maneuvers (`65,536` active, `0` idle). */
export function getManeuversWasmMemoryBytes(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

/** Force pure-TS fallback (for deterministic parity tests and mid-stream fallback verification). */
export function setForceManeuversTsFallback(force: boolean): void {
  forceTsFallback = Boolean(force);
}

/** Returns true when the zero-import maneuvers WASM kernel is compiled and active. */
export function isManeuversWasmActive(): boolean {
  return !forceTsFallback && getManeuversWasmRuntime() !== null;
}

/** Lazily compiles and caches the <= 4,096 B maneuvers WASM kernel; returns null on fallback. */
export function getManeuversWasmRuntime(): ManeuversWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime) {
    touchIdleTimer();
    return cachedRuntime;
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
      const bytes = decodeManeuversWasmB64(MANEUVERS_KERNEL_WASM_B64);
      cachedByteLength = bytes.byteLength;
      cachedModule = new WebAssembly.Module(bytes as unknown as BufferSource);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as ManeuversWasmExports;
    if (!exports?.mem || typeof exports.stepSlot !== 'function') return null;
    const f64 = new Float64Array(exports.mem.buffer);
    writeProfileTable(f64, 0, CRAFT_MANEUVER_PROFILES.flycycle);
    writeProfileTable(f64, 38, CRAFT_MANEUVER_PROFILES.ship);
    cachedRuntime = {
      exports,
      f64,
      byteLength: cachedByteLength,
    };
    armIdleTimer();
    return cachedRuntime;
  } catch {
    cachedModule = null;
    return null;
  }
}
