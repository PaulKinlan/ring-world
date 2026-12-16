// Synchronous WAT/WASM live terrain & water-coupled craft RK2 runtime
// for packages/sim/src/craft/step.ts (issues #736, #2329).
//
// Zero external imports, <= 4,096 B (`live-kernel.wasm`), automatic pure-TS fallback
// under `workerd`/CSP or unsupported multi-substep cliff transitions.
import { type Ground, type RingPos, type RingSpec, TILE_BASE_M, type Water } from '@arcward/core';
import { clampPitch, wrapAngle } from '../../core/look.ts';
import { wrapPos } from '../../core/pos.ts';
import { STANDARD_GRAVITY_MPS2 } from '../../player/capsule.ts';
import {
  craftAirThicknessM,
  craftAxisClearanceM,
  ringGravityMps2,
  ringOmegaRadS,
  safeGravityG,
} from '../physics.ts';
import {
  DEFAULT_CRAFT_TUNING,
  EARTH_SCALE_HEIGHT_M,
  FLYCYCLE_LOOKAHEAD_MAX_M,
  FLYCYCLE_LOOKAHEAD_S,
  MAX_COMFORT_ROLL_RAD,
  MIN_AXIS_CLEARANCE_M,
  REDUCED_MOTION_ROLL_SCALE,
  RIM_MARGIN_M,
  SHIP_MIN_SPEED_CAP_MPS,
  SHIP_PULSE_MAX_ACCEL_MPS2,
  SHIP_PULSE_MIN_ACCEL_MPS2,
  SHIP_PULSE_SPIN_ACCEL_FACTOR,
  SHIP_SPIN_SPEED_CAP_FACTOR,
} from '../tuning.ts';
import type { CraftControls, CraftState, CraftTier, CraftTierParams } from '../types.ts';
import type { CraftAuxState } from '../wasm.ts';
import { CRAFT_LIVE_KERNEL_WASM_B64 } from './live-bytes.ts';

export interface LiveSupportSample {
  groundH: number;
  supportH: number;
  overWater: boolean;
}

export type SupportSampler = (
  pos: RingPos,
  ground: Ground | null,
  water: Water | null,
  out?: LiveSupportSample,
) => LiveSupportSample;

interface CraftLiveWasmExports {
  readonly mem: WebAssembly.Memory;
  stepLiveConstant(supH: number): number;
  stepFlycyclePhase1(supH0: number, aheadH1: number): number;
  stepFlycyclePhase2(midSupH: number, aheadH2: number): void;
  finalizeLive(endSupH: number): void;
}

const MAX_VEL = 1e7;
const CRAFT_LIVE_SWEEP_STEP_M = 2.0;
const MAX_CRAFT_LIVE_SWEEP_SAMPLES = 8;
const IDLE_DISPOSE_MS = 1000;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let validLen = b64.length;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array(new ArrayBuffer((validLen * 3) >> 2));
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < validLen; i++) {
    const code = b64.charCodeAt(i);
    if (code >= 128) continue;
    const val = B64_LUT[code] ?? -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >> bits) & 0xff;
    }
  }
  return outIdx === out.length ? out : out.subarray(0, outIdx);
}

let cachedModule: WebAssembly.Module | null = null;
let cachedExports: CraftLiveWasmExports | null = null;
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

/** Releases the live 64 KiB craft live-step WASM instance while keeping the Module cached. */
export function disposeCraftLiveWasmInstance(): void {
  clearIdleTimer();
  cachedExports = null;
  cachedBuffer = null;
  cachedF64 = null;
  packInitialized = false;
  ctrlPackValid = false;
}

function touchIdleTimer(): void {
  clearIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(disposeCraftLiveWasmInstance, IDLE_DISPOSE_MS);
  (timer as { unref?: () => void }).unref?.();
  idleTimer = timer;
}

export function hasCraftLiveWasmInstanceForTests(): boolean {
  return cachedExports !== null;
}

// Ring/params packing cache (verified against raw primitive values so in-place mutations stay safe).
let packInitialized = false;
let pkRing: RingSpec | null = null;
let pkTier: string = '';
let pkParams: CraftTierParams | null = null;
let pkR = 0;
let pkC = 0;
let pkW = 0;
let pkG: number | undefined;
let pkSpin: number | undefined;
let pkD0 = 0;
let pkRimH: number | undefined;
let pkEnds: RingSpec['ends'] | undefined;
let pkDtS = 0;
let pkReducedMotion = false;
let pkCachedR = MIN_AXIS_CLEARANCE_M;
let pkAxisClearanceM = MIN_AXIS_CLEARANCE_M;
let pkCachedC = 64;
let pkCachedTiles = 1;
let pkCachedMaxRoll = 0;
let pkCachedRollBlend = 0;

// Controls & trig packing cache.
let ctrlPackValid = false;
let ctrlLastFwd = Number.NaN;
let ctrlLastStr = Number.NaN;
let ctrlLastAscend = false;
let ctrlLastDescend = false;
let ctrlLastBoost = false;
let ctrlLastIsFly = false;
let ctrlLastYaw = Number.NaN;
let ctrlLastPitch = Number.NaN;
let ctrlCy = 1;
let ctrlSy = 0;
let ctrlCp = 1;
let ctrlSp = 0;

const scratchPos0: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchAhead: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchMid: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchFinal: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchSweep: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchSup0: LiveSupportSample = { groundH: 0, supportH: 0, overWater: false };
const scratchSup1: LiveSupportSample = { groundH: 0, supportH: 0, overWater: false };
const scratchSupMid: LiveSupportSample = { groundH: 0, supportH: 0, overWater: false };
const scratchSup2: LiveSupportSample = { groundH: 0, supportH: 0, overWater: false };
const scratchSupEnd: LiveSupportSample = { groundH: 0, supportH: 0, overWater: false };

/**
 * Checks whether the linear trajectory from `pos0` to `pos1` intersects any intermediate
 * terrain/water peak taller than `endH`. When true, callers bail out to `stepCraftTs` so
 * substep swept anti-tunneling matches TypeScript bit-for-bit without changing the WASM ABI.
 */
function hasSweptSupportCollision(
  pos0: Readonly<RingPos>,
  pos1: Readonly<RingPos>,
  endH: number,
  minClearanceM: number,
  C: number,
  ground: Ground | null,
  water: Water | null,
  sampleSupport: SupportSampler,
): boolean {
  let dS = (pos1.ts0 - pos0.ts0) * TILE_BASE_M + (pos1.s - pos0.s);
  const halfC = C * 0.5;
  if (dS > halfC) dS -= C;
  else if (dS < -halfC) dS += C;
  const dU = pos1.u - pos0.u;
  const horiz = Math.hypot(dS, dU);
  if (!Number.isFinite(horiz) || horiz <= CRAFT_LIVE_SWEEP_STEP_M) return false;
  const samples = Math.min(
    MAX_CRAFT_LIVE_SWEEP_SAMPLES,
    Math.ceil(horiz / CRAFT_LIVE_SWEEP_STEP_M),
  );
  const h0 = pos0.h;
  const h1 = pos1.h;
  for (let k = 1; k < samples; k++) {
    const frac = k / samples;
    const pS = pos0.s + dS * frac;
    const pU = pos0.u + dU * frac;
    const lineH = h0 + (h1 - h0) * frac;
    if (!Number.isFinite(pS) || !Number.isFinite(pU) || !Number.isFinite(lineH)) continue;
    scratchSweep.ts0 = pos0.ts0;
    scratchSweep.s = pS;
    scratchSweep.u = pU;
    scratchSweep.h = lineH;
    if (!(pS >= 0 && pS < TILE_BASE_M)) wrapPos(scratchSweep, C);
    const midSup = sampleSupport(scratchSweep, ground, water, scratchSup2).supportH;
    if (lineH < midSup + minClearanceM && midSup > endH) {
      return true;
    }
  }
  return false;
}

function ensureLiveKernel(): boolean {
  if (forceFallback || wasmUnavailable) return false;
  if (cachedExports !== null && cachedF64 !== null) {
    touchIdleTimer();
    return true;
  }
  try {
    if (cachedModule === null) {
      const bytes = decodeBase64(CRAFT_LIVE_KERNEL_WASM_B64);
      if (bytes.byteLength === 0) {
        wasmUnavailable = true;
        return false;
      }
      cachedModule = new WebAssembly.Module(bytes);
    }
    const inst = new WebAssembly.Instance(cachedModule, {});
    const exp = inst.exports as unknown as CraftLiveWasmExports;
    if (
      !exp.mem ||
      typeof exp.stepLiveConstant !== 'function' ||
      typeof exp.stepFlycyclePhase1 !== 'function' ||
      typeof exp.stepFlycyclePhase2 !== 'function' ||
      typeof exp.finalizeLive !== 'function'
    ) {
      wasmUnavailable = true;
      return false;
    }
    cachedExports = exp;
    cachedBuffer = exp.mem.buffer;
    cachedF64 = new Float64Array(cachedBuffer);
    packInitialized = false;
    ctrlPackValid = false;
    touchIdleTimer();
    return true;
  } catch {
    wasmUnavailable = true;
    return false;
  }
}

export function getCraftLiveWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(CRAFT_LIVE_KERNEL_WASM_B64);
}

export function isCraftLiveWasmAvailable(): boolean {
  return ensureLiveKernel();
}

export function setCraftLiveWasmFallbackForTests(disabled: boolean): void {
  forceFallback = disabled;
}

export function resetCraftLiveWasmForTests(): void {
  clearIdleTimer();
  cachedModule = null;
  cachedExports = null;
  cachedBuffer = null;
  cachedF64 = null;
  wasmUnavailable = false;
  forceFallback = false;
  packInitialized = false;
  ctrlPackValid = false;
}

function clampFinite(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(hi, Math.max(lo, v));
}

function clampVel(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(MAX_VEL, Math.max(-MAX_VEL, v));
}

const FLYCYCLE_LOOKAHEAD_CAP_SQ =
  (FLYCYCLE_LOOKAHEAD_MAX_M / FLYCYCLE_LOOKAHEAD_S) *
  (FLYCYCLE_LOOKAHEAD_MAX_M / FLYCYCLE_LOOKAHEAD_S);

function computeAheadPos(
  ts0: number,
  s: number,
  u: number,
  h: number,
  vS: number,
  vU: number,
  hSpdSq: number,
  R: number,
  C: number,
  out: RingPos,
  axisClearanceM = MIN_AXIS_CLEARANCE_M,
): void {
  let invSpd = FLYCYCLE_LOOKAHEAD_S;
  if (hSpdSq > FLYCYCLE_LOOKAHEAD_CAP_SQ) {
    const hSpd = Math.sqrt(hSpdSq);
    invSpd = FLYCYCLE_LOOKAHEAD_MAX_M / hSpd;
  }
  const rEffLocal = Math.max(axisClearanceM, R - h);
  const sOut = s + (R / rEffLocal) * (vS * invSpd);
  out.ts0 = ts0;
  out.s = sOut;
  out.u = u + vU * invSpd;
  out.h = h;
  if (!(sOut >= 0 && sOut < TILE_BASE_M)) {
    wrapPos(out, C);
  }
}

function packStateAndAux(
  f64: Float64Array,
  pos0: RingPos,
  state: CraftState,
  aux: CraftAuxState,
): void {
  f64[50] = pos0.ts0;
  f64[51] = pos0.s;
  f64[52] = pos0.u;
  f64[53] = pos0.h;
  f64[54] = state.velS;
  f64[55] = state.velU;
  f64[56] = state.velH;
  f64[58] = state.energy;
  f64[59] = state.boostActive ? 1 : 0;
  f64[60] = state.rechargeDelayS;
  f64[61] = state.grounded ? 1 : 0;
  f64[66] = aux.hoverTrimM;
  f64[69] = aux.prevAscend ? 1 : 0;
  f64[70] = aux.hopCooldownS;
}

function commitToState(
  f64: Float64Array,
  state: CraftState,
  aux: CraftAuxState,
  overWater: boolean,
  yaw: number,
  ascend: boolean,
  str: number,
  dtS: number,
): void {
  const vS = f64[54] as number;
  const vU = f64[55] as number;
  const vH = f64[56] as number;
  const horizSpeed = Math.sqrt(vS * vS + vU * vU);
  const maxRoll = pkCachedMaxRoll;
  let targetRoll = 0;
  if (horizSpeed >= 0.5 && maxRoll > 0) {
    const yawRate = aux.hasPrevYaw && yaw !== aux.prevYaw ? wrapAngle(yaw - aux.prevYaw) / dtS : 0;
    const speedFactor = horizSpeed >= 10 ? 1 : horizSpeed * 0.1;
    const rawRoll = (yawRate * 0.18 + str * 0.16) * speedFactor;
    targetRoll = Math.min(maxRoll, Math.max(-maxRoll, rawRoll));
  }
  let rollRad = Number.isFinite(state.rollRad) ? state.rollRad : 0;
  rollRad += (targetRoll - rollRad) * pkCachedRollBlend;
  if (horizSpeed < 0.5 && Math.abs(rollRad) < 1e-4) rollRad = 0;
  if (Math.abs(rollRad) > maxRoll) rollRad = rollRad > 0 ? maxRoll : -maxRoll;

  const pos = state.pos;
  pos.ts0 = f64[50] as number;
  pos.s = f64[51] as number;
  pos.u = f64[52] as number;
  pos.h = f64[53] as number;
  state.mounted = true;
  state.overWater = overWater;
  state.velS = vS;
  state.velU = vU;
  state.velH = vH;
  state.rollRad = rollRad;
  state.energy = f64[58] as number;
  state.boostActive = (f64[59] as number) !== 0;
  state.rechargeDelayS = f64[60] as number;
  state.grounded = (f64[61] as number) !== 0;
  state.airDensity = f64[62] as number;
  state.effectiveG = f64[63] as number;
  state.altAglM = f64[64] as number;
  state.discontinuity = (f64[65] as number) !== 0;

  aux.hoverTrimM = f64[66] as number;
  aux.prevYaw = yaw;
  aux.hasPrevYaw = true;
  aux.prevAscend = ascend;
  aux.hopCooldownS = f64[70] as number;
}

/**
 * Executes one live terrain/water-coupled `stepCraft` tick (`flycycle` or `ship`) using the
 * `<= 4,096 B` zero-import WAT/WASM kernel. Returns `false` cleanly (leaving `state`/`aux`
 * unmodified) when WASM is unavailable/disabled or when a multi-substep cliff requires full TS stepping.
 */
export function runCraftLiveStepWasm(
  state: CraftState,
  aux: CraftAuxState,
  ring: RingSpec,
  ground: Ground | null,
  water: Water | null,
  controls: Readonly<CraftControls>,
  dtS: number,
  sampleSupport: SupportSampler,
  tuning: Readonly<Record<Exclude<CraftTier, 'none'>, CraftTierParams>> = DEFAULT_CRAFT_TUNING,
): boolean {
  if (!state?.pos || !aux || !ring || !controls || !(dtS > 0 && Number.isFinite(dtS))) {
    return false;
  }
  const tier = state.tier;
  if (tier !== 'flycycle' && tier !== 'ship') return false;
  const cfg = tuning && typeof tuning === 'object' ? tuning : DEFAULT_CRAFT_TUNING;
  const params = cfg[tier];
  if (!params) return false;
  if (!ensureLiveKernel()) return false;

  const exp = cachedExports as CraftLiveWasmExports;
  const f64 = cachedF64 as Float64Array;
  const isFlycycle = tier === 'flycycle';
  const reducedMotion = Boolean(controls.reducedMotion);
  const rawD0 = ring.atmosphere?.density ?? 0;
  const atmoD0 = Number.isFinite(rawD0) && rawD0 > 0 ? rawD0 : 0;

  if (
    !packInitialized ||
    pkRing !== ring ||
    pkTier !== state.tier ||
    pkParams !== params ||
    pkR !== ring.radiusM ||
    pkC !== ring.circumferenceM ||
    pkW !== ring.widthM ||
    pkG !== ring.gravityG ||
    pkSpin !== ring.spinMps ||
    pkD0 !== atmoD0 ||
    pkRimH !== ring.rimWallHeightM ||
    pkEnds !== ring.ends ||
    pkDtS !== dtS ||
    pkReducedMotion !== reducedMotion
  ) {
    const R =
      Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : MIN_AXIS_CLEARANCE_M;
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
    const topM = craftAirThicknessM(ring);
    const gClamped = Math.max(0.1, safeGravityG(ring));
    const scaleH = EARTH_SCALE_HEIGHT_M / gClamped;
    const fadeStart = topM * 0.85;
    const maxSpeedMps = isFlycycle
      ? 0
      : Math.max(SHIP_MIN_SPEED_CAP_MPS, SHIP_SPIN_SPEED_CAP_FACTOR * vSpin);
    const maxRoll =
      Math.min(MAX_COMFORT_ROLL_RAD, params.maxRollRad) *
      (reducedMotion ? REDUCED_MOTION_ROLL_SCALE : 1);

    let shipBaseThrustMag = 0;
    let shipBoostThrustMag = 0;
    let shipPulseThrustMag = 0;
    if (!isFlycycle) {
      const climbFloor = Math.max(1.8, 1.5 * gClamped) * STANDARD_GRAVITY_MPS2;
      shipBaseThrustMag = Math.max(params.thrustAccelMps2, climbFloor);
      shipBoostThrustMag = Math.max(params.boostThrustAccelMps2, shipBaseThrustMag * 3.6);
      const rawPulse = Math.max(SHIP_PULSE_MIN_ACCEL_MPS2, vSpin * SHIP_PULSE_SPIN_ACCEL_FACTOR);
      shipPulseThrustMag = Math.max(
        shipBoostThrustMag,
        Math.min(SHIP_PULSE_MAX_ACCEL_MPS2, rawPulse),
      );
    }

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
    f64[74] = axisClearanceM;

    packInitialized = true;
    pkRing = ring;
    pkTier = state.tier;
    pkParams = params;
    pkR = ring.radiusM;
    pkC = ring.circumferenceM;
    pkW = ring.widthM;
    pkG = ring.gravityG;
    pkSpin = ring.spinMps;
    pkD0 = atmoD0;
    pkRimH = ring.rimWallHeightM;
    pkEnds = ring.ends;
    pkDtS = dtS;
    pkReducedMotion = reducedMotion;
    pkCachedR = R;
    pkAxisClearanceM = axisClearanceM;
    pkCachedC = C;
    pkCachedTiles = tilesPerRing;
    pkCachedMaxRoll = maxRoll;
    pkCachedRollBlend = 1 - Math.exp(-10 * dtS);
    ctrlPackValid = false;
  }

  const R = pkCachedR;
  const C = pkCachedC;
  const hasSupport = ground !== null || water !== null;
  f64[71] = hasSupport ? 1 : 0;

  const rawFwd = controls.forward;
  const fwd = rawFwd >= -1 && rawFwd <= 1 ? rawFwd : clampFinite(rawFwd, -1, 1);
  const rawStr = controls.strafe;
  const str = rawStr >= -1 && rawStr <= 1 ? rawStr : clampFinite(rawStr, -1, 1);
  const ascend = Boolean(controls.ascend);
  const descend = Boolean(controls.descend);
  const wantBoost = Boolean(controls.boost) || Boolean(controls.boostPressed);
  const rawYaw = controls.yaw;
  const yaw = Number.isFinite(rawYaw) ? rawYaw : 0;
  const rawPitch = controls.pitch;
  const pitch = isFlycycle ? 0 : Number.isFinite(rawPitch) ? clampPitch(rawPitch) : 0;

  if (
    !ctrlPackValid ||
    ctrlLastIsFly !== isFlycycle ||
    ctrlLastFwd !== fwd ||
    ctrlLastStr !== str ||
    ctrlLastAscend !== ascend ||
    ctrlLastDescend !== descend ||
    ctrlLastBoost !== wantBoost ||
    ctrlLastYaw !== yaw ||
    (!isFlycycle && ctrlLastPitch !== pitch)
  ) {
    if (!ctrlPackValid || ctrlLastYaw !== yaw) {
      ctrlCy = Math.cos(yaw);
      ctrlSy = Math.sin(yaw);
      ctrlLastYaw = yaw;
    }
    if (!isFlycycle && (!ctrlPackValid || ctrlLastPitch !== pitch)) {
      ctrlCp = Math.cos(pitch);
      ctrlSp = Math.sin(pitch);
      ctrlLastPitch = pitch;
    }
    ctrlLastIsFly = isFlycycle;
    ctrlLastFwd = fwd;
    ctrlLastStr = str;
    ctrlLastAscend = ascend;
    ctrlLastDescend = descend;
    ctrlLastBoost = wantBoost;
    ctrlPackValid = true;

    let wishFwd = fwd;
    let wishStr = str;
    const hInSq = wishFwd * wishFwd + wishStr * wishStr;
    if (hInSq > 1) {
      const invH = 1 / Math.sqrt(hInSq);
      wishFwd *= invH;
      wishStr *= invH;
    }

    let shipDirS = 0;
    let shipDirU = 0;
    let shipDirH = 0;
    let shipHasThrust = 0;
    if (!isFlycycle) {
      const vertCmd = (ascend ? 1 : 0) - (descend ? 1 : 0);
      if (fwd !== 0 || str !== 0 || vertCmd !== 0) {
        shipDirS = fwd * ctrlCp * ctrlCy - str * ctrlSy;
        shipDirU = fwd * ctrlCp * ctrlSy + str * ctrlCy;
        shipDirH = fwd * ctrlSp + vertCmd;
        const dLen = Math.sqrt(shipDirS * shipDirS + shipDirU * shipDirU + shipDirH * shipDirH);
        if (dLen > 1e-9) {
          const inv = dLen > 1 ? 1 / dLen : 1;
          shipDirS *= inv;
          shipDirU *= inv;
          shipDirH *= inv;
          shipHasThrust = 1;
        }
      }
    }

    f64[36] = fwd;
    f64[37] = str;
    f64[38] = wishFwd;
    f64[39] = wishStr;
    f64[40] = ctrlCy;
    f64[41] = ctrlSy;
    f64[42] = yaw;
    f64[43] = ascend ? 1 : 0;
    f64[44] = descend ? 1 : 0;
    f64[45] = wantBoost ? 1 : 0;
    f64[46] = shipHasThrust;
    f64[47] = shipDirS;
    f64[48] = shipDirU;
    f64[49] = shipDirH;
  }

  // Snapshot sanitised pos0 for support sampling before mutating JS `state`.
  const stPos = state.pos;
  const pTs0 = Number.isFinite(stPos.ts0) ? stPos.ts0 : 0;
  const pS = Number.isFinite(stPos.s) ? stPos.s : 0;
  scratchPos0.ts0 = pTs0;
  scratchPos0.s = pS;
  scratchPos0.u = Number.isFinite(stPos.u) ? stPos.u : 0;
  scratchPos0.h = Number.isFinite(stPos.h) ? stPos.h : 0;
  if (
    !(pS >= 0 && pS < TILE_BASE_M) ||
    !(pTs0 >= 0 && pTs0 < pkCachedTiles && Math.floor(pTs0) === pTs0)
  ) {
    wrapPos(scratchPos0, C);
  }

  if (!hasSupport) {
    packStateAndAux(f64, scratchPos0, state, aux);
    exp.stepLiveConstant(0);
    commitToState(f64, state, aux, false, yaw, ascend, str, dtS);
    return true;
  }

  // --- Ship over ground/water: evalAccel ignores ground/water cleanly across substeps ---
  if (!isFlycycle) {
    const vS0 = clampVel(state.velS);
    const rEff0 = Math.max(pkAxisClearanceM, R - scratchPos0.h);
    const stepsEst = Math.min(16, Math.max(1, Math.ceil((Math.abs(vS0) * dtS) / (rEff0 * 0.002))));
    const sup0H =
      stepsEst > 1 ? sampleSupport(scratchPos0, ground, water, scratchSup0).supportH : 0;
    packStateAndAux(f64, scratchPos0, state, aux);
    exp.stepLiveConstant(sup0H);
    scratchFinal.ts0 = f64[50] as number;
    scratchFinal.s = f64[51] as number;
    scratchFinal.u = f64[52] as number;
    scratchFinal.h = f64[53] as number;
    const endSup = sampleSupport(scratchFinal, ground, water, scratchSupEnd);
    const endH = endSup.supportH;
    if (
      hasSweptSupportCollision(
        scratchPos0,
        scratchFinal,
        endH,
        params.minClearanceM,
        C,
        ground,
        water,
        sampleSupport,
      )
    ) {
      return false;
    }
    if (stepsEst === 1 && endH < 0 && scratchFinal.h <= params.minClearanceM + 1e-6) {
      return false;
    }
    if (stepsEst > 1 && endH !== sup0H) {
      const minSubH = f64[72] as number;
      if (minSubH < Math.max(sup0H, endH) + params.minClearanceM) {
        return false;
      }
    }
    if (endH !== sup0H) {
      if (
        scratchFinal.h < endH + params.minClearanceM ||
        scratchFinal.h < sup0H + params.minClearanceM
      ) {
        exp.finalizeLive(endH);
      } else {
        const rawAgl = scratchFinal.h - endH;
        const altAglM = Number.isFinite(rawAgl) ? Math.max(0, rawAgl) : 0;
        f64[64] = altAglM;
        f64[61] =
          altAglM <= params.minClearanceM + 0.05 && Math.abs(f64[56] as number) < 0.5 ? 1 : 0;
      }
    }
    commitToState(f64, state, aux, endSup.overWater, yaw, ascend, str, dtS);
    return true;
  }

  // --- Flycycle over ground/water ---
  const sup0 = sampleSupport(scratchPos0, ground, water, scratchSup0);
  const sup0H = sup0.supportH;
  const vS0 = clampVel(state.velS);
  const vU0 = clampVel(state.velU);
  const hSpd0Sq = vS0 * vS0 + vU0 * vU0;
  let ahead1H = sup0H;
  if (Number.isFinite(hSpd0Sq) && hSpd0Sq > 25) {
    computeAheadPos(
      scratchPos0.ts0,
      scratchPos0.s,
      scratchPos0.u,
      scratchPos0.h,
      vS0,
      vU0,
      hSpd0Sq,
      R,
      C,
      scratchAhead,
      pkAxisClearanceM,
    );
    ahead1H = sampleSupport(scratchAhead, ground, water, scratchSup1).supportH;
  }

  // Fast Path 2A: locally constant support height (`flat` ground / lakes / plateaus).
  if (ahead1H === sup0H) {
    packStateAndAux(f64, scratchPos0, state, aux);
    const stepsUsed = exp.stepLiveConstant(sup0H);
    scratchFinal.ts0 = f64[50] as number;
    scratchFinal.s = f64[51] as number;
    scratchFinal.u = f64[52] as number;
    scratchFinal.h = f64[53] as number;
    const endSup = sampleSupport(scratchFinal, ground, water, scratchSupEnd);
    let constantValid = endSup.supportH === sup0H;
    if (
      constantValid &&
      hasSweptSupportCollision(
        scratchPos0,
        scratchFinal,
        endSup.supportH,
        params.minClearanceM,
        C,
        ground,
        water,
        sampleSupport,
      )
    ) {
      return false;
    }
    if (constantValid) {
      const finVS = f64[54] as number;
      const finVU = f64[55] as number;
      const finHSpdSq = finVS * finVS + finVU * finVU;
      if (Number.isFinite(finHSpdSq) && finHSpdSq > 25) {
        computeAheadPos(
          scratchFinal.ts0,
          scratchFinal.s,
          scratchFinal.u,
          scratchFinal.h,
          finVS,
          finVU,
          finHSpdSq,
          R,
          C,
          scratchAhead,
          pkAxisClearanceM,
        );
        if (sampleSupport(scratchAhead, ground, water, scratchSup2).supportH !== sup0H) {
          constantValid = false;
        }
      }
      if (constantValid && stepsUsed > 1) {
        scratchMid.ts0 = scratchPos0.ts0;
        scratchMid.s =
          scratchPos0.s + (R / Math.max(pkAxisClearanceM, R - scratchPos0.h)) * vS0 * (dtS * 0.5);
        scratchMid.u = scratchPos0.u + vU0 * (dtS * 0.5);
        scratchMid.h = scratchPos0.h;
        wrapPos(scratchMid, C);
        if (sampleSupport(scratchMid, ground, water, scratchSupMid).supportH !== sup0H) {
          constantValid = false;
        }
      }
    }
    if (constantValid) {
      commitToState(f64, state, aux, endSup.overWater, yaw, ascend, str, dtS);
      return true;
    }
    if (stepsUsed !== 1) return false;
  }

  // Dynamic Path 2B: sloped / stepped / wavy terrain & water (`steps === 1` at 60 Hz).
  packStateAndAux(f64, scratchPos0, state, aux);
  if (exp.stepFlycyclePhase1(sup0H, ahead1H) !== 1) return false;
  scratchMid.ts0 = f64[87] as number;
  scratchMid.s = f64[88] as number;
  scratchMid.u = f64[89] as number;
  scratchMid.h = f64[90] as number;
  if (!(scratchMid.s >= 0 && scratchMid.s < TILE_BASE_M)) {
    wrapPos(scratchMid, C);
  }
  const midSupH = sampleSupport(scratchMid, ground, water, scratchSupMid).supportH;
  const midVS = f64[83] as number;
  const midVU = f64[84] as number;
  const midHSpdSq = midVS * midVS + midVU * midVU;
  let ahead2H = midSupH;
  if (Number.isFinite(midHSpdSq) && midHSpdSq > 25) {
    computeAheadPos(
      scratchMid.ts0,
      scratchMid.s,
      scratchMid.u,
      scratchMid.h,
      midVS,
      midVU,
      midHSpdSq,
      R,
      C,
      scratchAhead,
      pkAxisClearanceM,
    );
    ahead2H = sampleSupport(scratchAhead, ground, water, scratchSup2).supportH;
  }
  exp.stepFlycyclePhase2(midSupH, ahead2H);
  scratchFinal.ts0 = f64[50] as number;
  scratchFinal.s = f64[51] as number;
  scratchFinal.u = f64[52] as number;
  scratchFinal.h = f64[53] as number;
  const endSup = sampleSupport(scratchFinal, ground, water, scratchSupEnd);
  if (
    hasSweptSupportCollision(
      scratchPos0,
      scratchFinal,
      endSup.supportH,
      params.minClearanceM,
      C,
      ground,
      water,
      sampleSupport,
    )
  ) {
    return false;
  }
  exp.finalizeLive(endSup.supportH);
  commitToState(f64, state, aux, endSup.overWater, yaw, ascend, str, dtS);
  return true;
}
