// Lazy synchronous WebAssembly runtime for @arcward/sim craft RK2 flight physics,
// boost/capacitor, exospheric aerodynamics, and ground-effect hover (`packages/sim/src/craft/step.ts`,
// issue #1941, keeping `chord/**` untouched).
//
// `craft-kernel.wasm` is strictly <= 4,096 bytes with zero imports so
// `new WebAssembly.Module(bytes)` compiles synchronously everywhere, degrading gracefully to the
// pure-TypeScript path under Cloudflare `workerd` or restricted CSP environments.
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clampPitch } from '../core/look.ts';
import { STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import {
  craftAirThicknessM,
  craftAxisClearanceM,
  ringGravityMps2,
  ringOmegaRadS,
  safeGravityG,
} from './physics.ts';
import {
  DEFAULT_CRAFT_TUNING,
  EARTH_SCALE_HEIGHT_M,
  MAX_COMFORT_ROLL_RAD,
  MIN_AXIS_CLEARANCE_M,
  REDUCED_MOTION_ROLL_SCALE,
  RIM_MARGIN_M,
  SHIP_MIN_SPEED_CAP_MPS,
  SHIP_PULSE_MAX_ACCEL_MPS2,
  SHIP_PULSE_MIN_ACCEL_MPS2,
  SHIP_PULSE_SPIN_ACCEL_FACTOR,
  SHIP_SPIN_SPEED_CAP_FACTOR,
} from './tuning.ts';
import type { CraftControls, CraftState, CraftTier, CraftTierParams } from './types.ts';
import { CRAFT_KERNEL_WASM_B64 } from './wasm/bytes.ts';

interface CraftWasmExports {
  readonly mem: WebAssembly.Memory;
  stepCraftTicks(ticks: number): void;
}

export interface CraftAuxState {
  hoverTrimM: number;
  prevYaw: number;
  hasPrevYaw: boolean;
  prevAscend: boolean;
  hopCooldownS: number;
}

const MAX_I32 = 0x7fffffff;
const IDLE_DISPOSE_MS = 1000;

let cachedModule: WebAssembly.Module | null = null;
let cachedExports: CraftWasmExports | null = null;
let cachedBuffer: ArrayBufferLike | null = null;
let cachedF64: Float64Array | null = null;
let wasmUnavailable = false;
let forceFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

/** Releases the live 64 KiB craft WASM instance + linear memory while keeping Module cached. */
export function disposeCraftWasmInstance(): void {
  clearIdleTimer();
  cachedExports = null;
  cachedBuffer = null;
  cachedF64 = null;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  const timer = setTimeout(disposeCraftWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getKernel(): { exp: CraftWasmExports; f64: Float64Array } | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedExports !== null) {
    try {
      const buf = cachedExports.mem.buffer;
      if (cachedF64 === null || cachedBuffer !== buf) {
        cachedBuffer = buf;
        cachedF64 = new Float64Array(buf);
      }
      touchIdleTimer();
      return { exp: cachedExports, f64: cachedF64 };
    } catch {
      return null;
    }
  }
  try {
    if (cachedModule === null) {
      const bytes = decodeBase64(CRAFT_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as CraftWasmExports;
    if (!exp.mem || typeof exp.stepCraftTicks !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedExports = exp;
    cachedBuffer = exp.mem.buffer;
    cachedF64 = new Float64Array(cachedBuffer);
    touchIdleTimer();
    return { exp, f64: cachedF64 };
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Test-only helper returning current active WASM linear-memory bytes (`0` when idle-disposed). */
export function getCraftWasmMemoryBytesForTest(): number {
  return cachedExports ? cachedExports.mem.buffer.byteLength : 0;
}

/** Test-only helper returning whether the compiled `WebAssembly.Module` is currently cached. */
export function hasCraftWasmCompiledModuleForTest(): boolean {
  return cachedModule !== null;
}

/** Decodes the bundled synchronous WASM module bytes (`<= 4,096 B`). */
export function getCraftWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(CRAFT_KERNEL_WASM_B64);
}

/** Returns true when the synchronous craft RK2 WASM kernel compiled cleanly and is enabled. */
export function isCraftWasmAvailable(): boolean {
  return getKernel() !== null;
}

/** Test-only helper to force or unforce the TS fallback path (simulating workerd / CSP). */
export function setCraftWasmFallbackForTests(disabled: boolean): void {
  forceFallback = disabled;
}

/** Test-only helper to reset compiled module caches. */
export function resetCraftWasmForTests(): void {
  clearIdleTimer();
  cachedModule = null;
  cachedExports = null;
  cachedBuffer = null;
  cachedF64 = null;
  wasmUnavailable = false;
  forceFallback = false;
}

function clampFinite(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Executes `ticks` steps of `state` (`tier === 'flycycle' | 'ship'`) inside WASM linear memory
 * assuming `ground === null && water === null` (`supH = 0`). Returns `false` if WASM is disabled
 * or unavailable so callers fall back to `stepCraftTs`.
 */
export function runCraftStepWasm(
  state: CraftState,
  aux: CraftAuxState,
  ring: RingSpec,
  controls: Readonly<CraftControls>,
  dtS: number,
  ticks: number,
  tuning: Readonly<Record<Exclude<CraftTier, 'none'>, CraftTierParams>> = DEFAULT_CRAFT_TUNING,
): boolean {
  if (
    !state ||
    typeof state !== 'object' ||
    !state.pos ||
    typeof state.pos !== 'object' ||
    !aux ||
    typeof aux !== 'object' ||
    !ring ||
    typeof ring !== 'object' ||
    !controls ||
    typeof controls !== 'object' ||
    !Number.isFinite(dtS) ||
    !(dtS > 0) ||
    !Number.isInteger(ticks) ||
    ticks < 1 ||
    ticks > MAX_I32
  ) {
    return false;
  }
  if (state.tier !== 'flycycle' && state.tier !== 'ship') return false;
  const cfg = tuning && typeof tuning === 'object' ? tuning : DEFAULT_CRAFT_TUNING;
  const params = cfg[state.tier];
  if (!params) return false;
  const k = getKernel();
  if (k === null) return false;

  const { exp, f64 } = k;
  const isFlycycle = state.tier === 'flycycle';

  const R = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : MIN_AXIS_CLEARANCE_M;
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 64;
  const tilesPerRing = C / TILE_BASE_M;
  if (!Number.isFinite(tilesPerRing) || !(tilesPerRing > 0)) return false;
  const W = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM : 0;
  const maxU = W > 2 * RIM_MARGIN_M ? W * 0.5 - RIM_MARGIN_M : 0;
  const axisClearanceM = craftAxisClearanceM(ring);
  const maxH = Math.max(0, R - axisClearanceM);
  const omega = ringOmegaRadS(ring);
  const gMps2 = ringGravityMps2(ring);
  const vSpin = omega * R;

  const rawD0 = ring.atmosphere?.density ?? 0;
  const atmoD0 = Number.isFinite(rawD0) && rawD0 > 0 ? rawD0 : 0;
  const topM = craftAirThicknessM(ring);
  const gClamped = Math.max(0.1, safeGravityG(ring));
  const scaleH = EARTH_SCALE_HEIGHT_M / gClamped;
  const fadeStart = topM * 0.85;
  const maxSpeedMps = isFlycycle
    ? 0
    : Math.max(SHIP_MIN_SPEED_CAP_MPS, SHIP_SPIN_SPEED_CAP_FACTOR * vSpin);

  const fwd = clampFinite(controls.forward, -1, 1);
  const str = clampFinite(controls.strafe, -1, 1);
  const ascend = Boolean(controls.ascend);
  const descend = Boolean(controls.descend);
  const wantBoost = Boolean(controls.boost) || Boolean(controls.boostPressed);
  const yaw = Number.isFinite(controls.yaw) ? controls.yaw : 0;
  const pitch = Number.isFinite(controls.pitch) ? clampPitch(controls.pitch) : 0;
  const reducedMotion = Boolean(controls.reducedMotion);

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  let wishFwd = fwd;
  let wishStr = str;
  const hInLen = Math.hypot(wishFwd, wishStr);
  if (hInLen > 1) {
    wishFwd /= hInLen;
    wishStr /= hInLen;
  }

  let shipDirS = 0;
  let shipDirU = 0;
  let shipDirH = 0;
  let shipHasThrust = 0;
  let shipBaseThrustMag = 0;
  let shipBoostThrustMag = 0;
  let shipPulseThrustMag = 0;
  if (!isFlycycle) {
    const vertCmd = (ascend ? 1 : 0) - (descend ? 1 : 0);
    if (fwd !== 0 || str !== 0 || vertCmd !== 0) {
      shipDirS = fwd * cp * cy - str * sy;
      shipDirU = fwd * cp * sy + str * cy;
      shipDirH = fwd * sp + vertCmd;
      const dLen = Math.hypot(shipDirS, shipDirU, shipDirH);
      if (dLen > 1e-9) {
        const inv = dLen > 1 ? 1 / dLen : 1;
        shipDirS *= inv;
        shipDirU *= inv;
        shipDirH *= inv;
        shipHasThrust = 1;
        const climbFloor = Math.max(1.8, 1.5 * gClamped) * STANDARD_GRAVITY_MPS2;
        shipBaseThrustMag = Math.max(params.thrustAccelMps2, climbFloor);
        shipBoostThrustMag = Math.max(params.boostThrustAccelMps2, shipBaseThrustMag * 3.6);
        const rawPulse = Math.max(SHIP_PULSE_MIN_ACCEL_MPS2, vSpin * SHIP_PULSE_SPIN_ACCEL_FACTOR);
        shipPulseThrustMag = Math.max(
          shipBoostThrustMag,
          Math.min(SHIP_PULSE_MAX_ACCEL_MPS2, rawPulse),
        );
      }
    }
  }

  const maxRoll =
    Math.min(MAX_COMFORT_ROLL_RAD, params.maxRollRad) *
    (reducedMotion ? REDUCED_MOTION_ROLL_SCALE : 1);

  // Pack ring & tier constants (0..35)
  f64[0] = R;
  f64[1] = C;
  f64[2] = tilesPerRing;
  f64[3] = omega;
  f64[4] = gMps2;
  f64[5] = maxU;
  f64[6] = maxH;
  f64[7] = atmoD0;
  f64[8] = topM;
  f64[9] = scaleH;
  f64[10] = fadeStart;
  f64[11] = maxSpeedMps;
  f64[12] = dtS;
  f64[13] = isFlycycle ? 1 : 0;

  f64[14] = params.minClearanceM;
  f64[15] = params.cruiseSpeedMps;
  f64[16] = params.boostSpeedMps;
  f64[17] = params.thrustAccelMps2;
  f64[18] = params.boostThrustAccelMps2;
  f64[19] = params.hoverMinTrimM;
  f64[20] = params.hoverMaxTrimM;
  f64[21] = params.hoverTrimRateMps;
  f64[22] = params.hoverOmegaRadS;
  f64[23] = params.hoverDampingRatio;
  f64[24] = params.ridgeHopVelMps;
  f64[25] = params.lateralGripPerS;
  f64[26] = params.dragPerS;
  f64[27] = maxRoll;
  f64[28] = params.boostDrainPerS;
  f64[29] = params.boostMinEnergy;
  f64[30] = params.rechargeDelayS;
  f64[31] = params.rechargeRateGroundedPerS;
  f64[32] = params.rechargeRateAirbornePerS;
  f64[33] = shipPulseThrustMag;
  f64[34] = shipBaseThrustMag;
  f64[35] = shipBoostThrustMag;

  // Pack per-step controls (36..49)
  f64[36] = fwd;
  f64[37] = str;
  f64[38] = wishFwd;
  f64[39] = wishStr;
  f64[40] = cy;
  f64[41] = sy;
  f64[42] = yaw;
  f64[43] = ascend ? 1 : 0;
  f64[44] = descend ? 1 : 0;
  f64[45] = wantBoost ? 1 : 0;
  f64[46] = shipHasThrust;
  f64[47] = shipDirS;
  f64[48] = shipDirU;
  f64[49] = shipDirH;

  // Pack mutable state + aux IN (50..70)
  f64[50] = state.pos.ts0;
  f64[51] = state.pos.s;
  f64[52] = state.pos.u;
  f64[53] = state.pos.h;
  f64[54] = state.velS;
  f64[55] = state.velU;
  f64[56] = state.velH;
  f64[57] = state.rollRad;
  f64[58] = state.energy;
  f64[59] = state.boostActive ? 1 : 0;
  f64[60] = state.rechargeDelayS;
  f64[61] = state.grounded ? 1 : 0;
  f64[66] = aux.hoverTrimM;
  f64[67] = aux.prevYaw;
  f64[68] = aux.hasPrevYaw ? 1 : 0;
  f64[69] = aux.prevAscend ? 1 : 0;
  f64[70] = aux.hopCooldownS;
  f64[74] = axisClearanceM;

  try {
    exp.stepCraftTicks(ticks | 0);
  } catch {
    return false;
  }

  state.mounted = true;
  state.overWater = false;
  state.pos.ts0 = f64[50] ?? 0;
  state.pos.s = f64[51] ?? 0;
  state.pos.u = f64[52] ?? 0;
  state.pos.h = f64[53] ?? 0;
  state.velS = f64[54] ?? 0;
  state.velU = f64[55] ?? 0;
  state.velH = f64[56] ?? 0;
  state.rollRad = f64[57] ?? 0;
  state.energy = f64[58] ?? 0;
  state.boostActive = (f64[59] ?? 0) !== 0;
  state.rechargeDelayS = f64[60] ?? 0;
  state.grounded = (f64[61] ?? 0) !== 0;
  state.airDensity = f64[62] ?? 0;
  state.effectiveG = f64[63] ?? 0;
  state.altAglM = f64[64] ?? 0;
  state.discontinuity = (f64[65] ?? 0) !== 0;

  aux.hoverTrimM = f64[66] ?? aux.hoverTrimM;
  aux.prevYaw = f64[67] ?? aux.prevYaw;
  aux.hasPrevYaw = (f64[68] ?? 0) !== 0;
  aux.prevAscend = (f64[69] ?? 0) !== 0;
  aux.hopCooldownS = f64[70] ?? aux.hopCooldownS;

  return true;
}
