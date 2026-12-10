// Zero-import WebAssembly runtime & pure-TS fallback for `packages/sim/src/soaring`.
// Accelerates batched final-glide reach solving (`computeGlideReachBatch`, 0-ULP `Object.is`)
// and batched Total-Energy variometer sequences (`stepVariometerBatch`, <= 1e-12 accuracy)
// using static 1-page (65,536 B) linear memory, zero `memory.grow`, and pure-JS `B64_LUT`.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import {
  CYLINDER_G0_MPS2,
  type CylinderPhysicsSpec,
  effectiveGravityAt,
  isClosedCylinderPhysics,
} from '../../cylinder-physics/physics.ts';
import { SIM_SOARING_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum targets or ticks processed per single WASM kernel chunk (fits in 1 static page). */
export const SOARING_KERNEL_MAX_BATCH = 512;

const OFF_IN0 = 0;
const OFF_IN1 = 4096;
const OFF_IN2 = 8192;
const OFF_IN3 = 12288;
const OFF_OUT0 = 16384;
const OFF_OUT1 = 20480;
const OFF_OUT2 = 24576;
const OFF_OUT3 = 28672;
const OFF_OUT4 = 32768;
const OFF_IN4 = 36864;
const OFF_FLAGS = 40960;

const VARIO_SMOOTH_TAU_S = 0.6;
const VARIO_LIFT_THRESHOLD_MPS = 0.18;
const VARIO_SINK_THRESHOLD_MPS = -0.35;
const VARIO_MAX_SCALE_LIFT_MPS = 6.0;
const VARIO_MAX_SCALE_SINK_MPS = 5.0;
const VARIO_MIN_G_MPS2 = 0.5;
const DEFAULT_GLIDER_NOMINAL_LD = 10;
const DEFAULT_GLIDER_CRUISE_MPS = 16;
const MAX_EFFECTIVE_GLIDE_LD = 120;

// Pure-JS base64 lookup table (zero `atob` or Node `Buffer` dependency).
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

const DECODED_WASM_BYTES = decodeBase64Pure(SIM_SOARING_KERNEL_WASM_B64);

/** Exact compiled byte length of `soaring-kernel.wasm` (strictly `<= 4,096 B`). */
export const SOARING_KERNEL_WASM_BYTE_LENGTH = DECODED_WASM_BYTES.byteLength;

interface SoaringKernelExports {
  readonly memory: WebAssembly.Memory;
  glide_reach_batch(
    count: number,
    fromTs0: number,
    fromS: number,
    fromU: number,
    fromH: number,
    circumferenceM: number,
    trackLD: number,
    groundSpeedMps: number,
  ): number;
  vario_step_seq(
    count: number,
    dtS: number,
    isCyl: number,
    radiusM: number,
    gSurface: number,
    reducedMotion: number,
    initFlag: number,
    prevAir: number,
    prevYaw: number,
    teClimb: number,
    yawRateS: number,
    lastGoodDir: number,
    beepPhase: number,
  ): number;
}

interface SoaringWasmInstance {
  readonly exports: SoaringKernelExports;
  readonly in0: Float64Array;
  readonly in1: Float64Array;
  readonly in2: Float64Array;
  readonly in3: Float64Array;
  readonly in4: Float64Array;
  readonly out0: Float64Array;
  readonly out1: Float64Array;
  readonly out2: Float64Array;
  readonly out3: Float64Array;
  readonly out4: Float64Array;
  readonly outFlags: Int32Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: SoaringWasmInstance | null = null;

const scratchOrigin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function ensureWasmInstance(): SoaringWasmInstance | null {
  if (!wasmEnabled) return null;
  if (wasmInitAttempted) return wasmInstance;
  wasmInitAttempted = true;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmInstance = null;
    return null;
  }
  try {
    const mod = new WebAssembly.Module(DECODED_WASM_BYTES as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as SoaringKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.glide_reach_batch !== 'function' ||
      typeof exp.vario_step_seq !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      in0: new Float64Array(buf, OFF_IN0, SOARING_KERNEL_MAX_BATCH),
      in1: new Float64Array(buf, OFF_IN1, SOARING_KERNEL_MAX_BATCH),
      in2: new Float64Array(buf, OFF_IN2, SOARING_KERNEL_MAX_BATCH),
      in3: new Float64Array(buf, OFF_IN3, SOARING_KERNEL_MAX_BATCH),
      in4: new Float64Array(buf, OFF_IN4, SOARING_KERNEL_MAX_BATCH),
      out0: new Float64Array(buf, OFF_OUT0, SOARING_KERNEL_MAX_BATCH),
      out1: new Float64Array(buf, OFF_OUT1, SOARING_KERNEL_MAX_BATCH),
      out2: new Float64Array(buf, OFF_OUT2, SOARING_KERNEL_MAX_BATCH),
      out3: new Float64Array(buf, OFF_OUT3, SOARING_KERNEL_MAX_BATCH),
      out4: new Float64Array(buf, OFF_OUT4, SOARING_KERNEL_MAX_BATCH),
      outFlags: new Int32Array(buf, OFF_FLAGS, SOARING_KERNEL_MAX_BATCH),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly compiled and instantiated successfully on this runtime. */
export function isSoaringWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureWasmInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM kernel is enabled and actively compiled. */
export function isSoaringWasmActive(): boolean {
  return ensureWasmInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity & fallback tests). */
export function setSoaringWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets lazy initialization for deterministic unit tests. */
export function resetSoaringWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
}

/** Overflow-safe 2D Euclidean norm matching `soaring-kernel.wat` (`0`-ULP). */
export function hypot2(a: number, b: number): number {
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  if (!Number.isFinite(m)) return m;
  const sx = ax / m;
  const sy = ay / m;
  return m * Math.sqrt(sx * sx + sy * sy);
}

/** O(1) modular angle delta wrap into `[-Math.PI, Math.PI]` safe at arbitrary finite magnitudes. */
export function wrapDeltaAngle(cur: number, prev: number): number {
  let d = cur - prev;
  if (Math.abs(d) <= Math.PI) return d;
  d = (d + Math.PI) % (2 * Math.PI);
  if (d < 0) d += 2 * Math.PI;
  return d - Math.PI;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

export interface GlideBatchSpecParams {
  readonly circumferenceM: number;
  readonly trackLD: number;
  readonly groundSpeedMps: number;
}

/** Computes shared origin aerodynamic parameters for `computeGlideReachBatch`. */
export function resolveGlideSpecParams(
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'gravityG'> & Partial<Pick<RingSpec, 'ends'>>,
  fromH: number,
  nominalLD = DEFAULT_GLIDER_NOMINAL_LD,
  cruiseSpeedMps = DEFAULT_GLIDER_CRUISE_MPS,
  headwindMps = 0,
): GlideBatchSpecParams {
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const safeNominal = Math.max(1, safeFinite(nominalLD, DEFAULT_GLIDER_NOMINAL_LD));
  const safeCruise = Math.max(2, safeFinite(cruiseSpeedMps, DEFAULT_GLIDER_CRUISE_MPS));
  const safeHead = safeFinite(headwindMps, 0);
  const safeFromH = safeFinite(fromH, 0);
  const gSurface =
    (Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1) * CYLINDER_G0_MPS2;
  let gravityRatio = 1;
  if (isClosedCylinderPhysics(spec) && gSurface > 0) {
    const localG = effectiveGravityAt(spec, safeFromH, 0);
    gravityRatio = clamp(localG / gSurface, 0.05, 1);
  }
  const effectiveLD = Math.min(MAX_EFFECTIVE_GLIDE_LD, safeNominal / gravityRatio);
  const groundSpeedMps = Math.max(2, safeCruise - safeHead);
  const trackLD = Math.min(MAX_EFFECTIVE_GLIDE_LD, effectiveLD * (groundSpeedMps / safeCruise));
  return { circumferenceM: C, trackLD, groundSpeedMps };
}

/**
 * Evaluates final-glide reach from one glider position against arbitrary-length SoA target
 * arrays (chunks transparently at `512`). Matches pure-TS at 0-ULP `Object.is` parity.
 * @returns count of reachable targets (`outAltitudeMarginM[i] >= 0`).
 */
export function computeGlideReachBatch(
  from: Readonly<RingPos>,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'gravityG'> & Partial<Pick<RingSpec, 'ends'>>,
  targetTs0: Float64Array,
  targetS: Float64Array,
  targetU: Float64Array,
  targetH: Float64Array,
  safetyMarginM: Float64Array,
  count: number,
  outDistanceM: Float64Array,
  outRequiredAltM: Float64Array,
  outAltitudeMarginM: Float64Array,
  outMaxReachM: Float64Array,
  outEtaS: Float64Array,
  outReachable: Int32Array,
  nominalLD = DEFAULT_GLIDER_NOMINAL_LD,
  cruiseSpeedMps = DEFAULT_GLIDER_CRUISE_MPS,
  headwindMps = 0,
): number {
  const total = Math.min(
    count,
    targetTs0.length,
    targetS.length,
    targetU.length,
    targetH.length,
    safetyMarginM.length,
    outDistanceM.length,
    outRequiredAltM.length,
    outAltitudeMarginM.length,
    outMaxReachM.length,
    outEtaS.length,
    outReachable.length,
  );
  if (total <= 0) return 0;

  const fromH = safeFinite(from.h, 0);
  const fromU = safeFinite(from.u, 0);
  const {
    circumferenceM: C,
    trackLD,
    groundSpeedMps,
  } = resolveGlideSpecParams(spec, fromH, nominalLD, cruiseSpeedMps, headwindMps);

  const inst = ensureWasmInstance();
  if (!inst) {
    scratchOrigin.ts0 = from.ts0;
    scratchOrigin.s = from.s;
    scratchOrigin.u = fromU;
    scratchOrigin.h = fromH;
    const safeLD = Math.max(0.1, trackLD);
    let reachableCount = 0;
    for (let i = 0; i < total; i++) {
      scratchTarget.ts0 = targetTs0[i] as number;
      scratchTarget.s = targetS[i] as number;
      const tu = safeFinite(targetU[i] as number, 0);
      const th = safeFinite(targetH[i] as number, 0);
      const margin = Math.max(0, safeFinite(safetyMarginM[i] as number, 30));
      const ds = deltaPosS(scratchOrigin, scratchTarget, C);
      const du = tu - fromU;
      const distM = hypot2(ds, du);
      const reqAlt = th + margin + distM / safeLD;
      const altMargin = fromH - reqAlt;
      const availDrop = Math.max(0, fromH - (th + margin));
      outDistanceM[i] = distM;
      outRequiredAltM[i] = reqAlt;
      outAltitudeMarginM[i] = altMargin;
      outMaxReachM[i] = availDrop * trackLD;
      outEtaS[i] = distM / groundSpeedMps;
      if (altMargin >= 0) {
        outReachable[i] = 1;
        reachableCount++;
      } else {
        outReachable[i] = 0;
      }
    }
    return reachableCount;
  }

  let reachableCount = 0;
  for (let off = 0; off < total; off += SOARING_KERNEL_MAX_BATCH) {
    const chunk = Math.min(SOARING_KERNEL_MAX_BATCH, total - off);
    inst.in0.set(targetTs0.subarray(off, off + chunk));
    inst.in1.set(targetS.subarray(off, off + chunk));
    inst.in2.set(targetU.subarray(off, off + chunk));
    inst.in3.set(targetH.subarray(off, off + chunk));
    inst.in4.set(safetyMarginM.subarray(off, off + chunk));

    reachableCount += inst.exports.glide_reach_batch(
      chunk,
      from.ts0,
      from.s,
      fromU,
      fromH,
      C,
      trackLD,
      groundSpeedMps,
    );

    outDistanceM.set(inst.out0.subarray(0, chunk), off);
    outRequiredAltM.set(inst.out1.subarray(0, chunk), off);
    outAltitudeMarginM.set(inst.out2.subarray(0, chunk), off);
    outMaxReachM.set(inst.out3.subarray(0, chunk), off);
    outEtaS.set(inst.out4.subarray(0, chunk), off);
    outReachable.set(inst.outFlags.subarray(0, chunk), off);
  }
  return reachableCount;
}

/**
 * Simulates a sequence of up to `512` Total-Energy variometer ticks using the WASM solver
 * (or pure-TS fallback when WebAssembly is absent/disabled).
 */
export function stepVariometerBatch(
  spec: CylinderPhysicsSpec | null | undefined,
  velHMps: Float64Array,
  airspeedMps: Float64Array,
  yawRad: Float64Array,
  altitudeM: Float64Array,
  count: number,
  dtS: number,
  reducedMotion: boolean,
  outTeClimbMps: Float64Array,
  outPitchHz: Float64Array,
  outCadenceHz: Float64Array,
  outDutyCycle: Float64Array,
  outYawRateRadS: Float64Array,
  outFlags: Int32Array,
): number {
  const n = Math.min(
    count,
    SOARING_KERNEL_MAX_BATCH,
    velHMps.length,
    airspeedMps.length,
    yawRad.length,
    altitudeM.length,
    outTeClimbMps.length,
    outPitchHz.length,
    outCadenceHz.length,
    outDutyCycle.length,
    outYawRateRadS.length,
    outFlags.length,
  );
  if (n <= 0 || !Number.isFinite(dtS) || dtS <= 0) return 0;

  const isCyl = isClosedCylinderPhysics(spec) ? 1 : 0;
  const radiusM = spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1;
  const gG = spec && Number.isFinite(spec.gravityG) && spec.gravityG >= 0 ? spec.gravityG : 1;
  const gSurface = gG * CYLINDER_G0_MPS2;

  const inst = ensureWasmInstance();
  if (inst) {
    inst.in0.set(velHMps.subarray(0, n));
    inst.in1.set(airspeedMps.subarray(0, n));
    inst.in2.set(yawRad.subarray(0, n));
    inst.in3.set(altitudeM.subarray(0, n));
    const ran = inst.exports.vario_step_seq(
      n,
      dtS,
      isCyl,
      radiusM,
      gSurface,
      reducedMotion ? 1 : 0,
      0,
      0,
      0,
      0,
      0,
      1,
      0,
    );
    outTeClimbMps.set(inst.out0.subarray(0, ran));
    outPitchHz.set(inst.out1.subarray(0, ran));
    outCadenceHz.set(inst.out2.subarray(0, ran));
    outDutyCycle.set(inst.out3.subarray(0, ran));
    outYawRateRadS.set(inst.out4.subarray(0, ran));
    outFlags.set(inst.outFlags.subarray(0, ran));
    return ran;
  }

  const alpha = 1 - Math.exp(-dtS / VARIO_SMOOTH_TAU_S);
  let initFlag = false;
  let prevAir = 0;
  let prevYaw = 0;
  let teClimb = 0;
  let yawRateS = 0;
  let lastGoodDir = 1;
  let beepPhase = 0;

  for (let i = 0; i < n; i++) {
    const velH = safeFinite(velHMps[i] as number, 0);
    const air = Math.max(0, safeFinite(airspeedMps[i] as number, 0));
    const yaw = safeFinite(yawRad[i] as number, 0);
    const alt = safeFinite(altitudeM[i] as number, 0);
    let locG = gSurface;
    if (isCyl) {
      const radFrac = clamp(1 - Math.max(0, alt) / radiusM, 0, 1);
      locG = gSurface * radFrac;
    }
    locG = Math.max(VARIO_MIN_G_MPS2, locG);

    let dvDt = 0;
    let dyDt = 0;
    if (initFlag) {
      dvDt = clamp((air - prevAir) / dtS, -30, 30);
      dyDt = clamp(wrapDeltaAngle(yaw, prevYaw) / dtS, -6, 6);
    } else {
      initFlag = true;
      teClimb = velH;
    }

    const avgAir = 0.5 * (air + prevAir);
    const teInst = velH + (avgAir * dvDt) / locG;
    const prevTe = teClimb;
    const nextTe = prevTe + (teInst - prevTe) * alpha;
    const dTeDt = (nextTe - prevTe) / dtS;
    prevAir = air;
    prevYaw = yaw;
    teClimb = nextTe;
    yawRateS = yawRateS + (dyDt - yawRateS) * alpha;

    let hint = 0;
    if (nextTe < VARIO_LIFT_THRESHOLD_MPS) hint = 0;
    else if (Math.abs(dTeDt) < 0.08 && nextTe >= 0.4) hint = 1;
    else if (Math.abs(yawRateS) > 0.05) {
      lastGoodDir = yawRateS > 0 === dTeDt >= 0 ? 1 : -1;
      hint = lastGoodDir > 0 ? 2 : 3;
    } else if (dTeDt >= -0.02) hint = 1;
    else hint = lastGoodDir > 0 ? 2 : 3;

    let mode = 0;
    let pitch = 0;
    let cad = 0;
    let duty = 0.5;
    let beep = 0;
    if (nextTe >= VARIO_LIFT_THRESHOLD_MPS) {
      const t = clamp(nextTe / VARIO_MAX_SCALE_LIFT_MPS, 0, 1);
      mode = 1;
      pitch = 520 + t * 760;
      duty = 0.5;
      if (reducedMotion) {
        cad = 0;
        beep = 1;
      } else {
        cad = 1.4 + t * 3.8;
        beepPhase = (beepPhase + cad * dtS) % 1;
        beep = beepPhase < 0.5 ? 1 : 0;
      }
    } else if (nextTe <= VARIO_SINK_THRESHOLD_MPS) {
      const t = clamp(
        (-nextTe - Math.abs(VARIO_SINK_THRESHOLD_MPS)) / VARIO_MAX_SCALE_SINK_MPS,
        0,
        1,
      );
      mode = 2;
      pitch = 360 - t * 160;
      cad = 0;
      duty = 1;
      beep = 1;
      beepPhase = 0;
    } else {
      mode = 0;
      pitch = 0;
      cad = 0;
      duty = 0.5;
      beep = 0;
      beepPhase = 0;
    }

    outTeClimbMps[i] = nextTe;
    outPitchHz[i] = pitch;
    outCadenceHz[i] = cad;
    outDutyCycle[i] = duty;
    outYawRateRadS[i] = yawRateS;
    outFlags[i] = beep | (mode << 1) | (hint << 3);
  }
  return n;
}
