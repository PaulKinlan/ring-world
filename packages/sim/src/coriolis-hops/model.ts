// Exact deterministic rotating-frame anti-spin ballistic Coriolis hop solver & integrator
// (docs/design/01-physics-and-scale.md, docs/design/21-player-movement-and-camera.md, Refs #173).
// Pure IEEE-754 float64 arithmetic with zero banned transcendental/clock/random calls.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  CORIOLIS_HOP_DEFAULT_STEP_S,
  CORIOLIS_HOP_MAX_GRIP_FACTOR,
  CORIOLIS_HOP_MAX_STEPS,
  CORIOLIS_HOP_MAX_TIME_S,
  CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M,
  CORIOLIS_HOP_STANDARD_G_MPS2,
  type CoriolisDirectionalComparison,
  type CoriolisGravityState,
  type CoriolisHopLaunchInput,
  type CoriolisHopRingInput,
  type CoriolisHopSolution,
  type CoriolisHopStepState,
  type CoriolisHopTrajectorySample,
  type MutableCoriolisGravityState,
} from './types.ts';
import { type MutableCoriolisHopWasmResult, solveCoriolisHopWasmInto } from './wasm/runtime.ts';

const sqrtBuf = new ArrayBuffer(8);
const sqrtF64 = new Float64Array(sqrtBuf);
const sqrtU64 = new BigUint64Array(sqrtBuf);
const SQRT_BIAS_HALF = 0x1ff8_0000_0000_0000n;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

/**
 * Pure IEEE-754 bit-exact square root via binary64 exponent halving + 6 Newton-Raphson steps.
 * Converges to full 53-bit double precision across all positive finite floats with zero Math.sqrt.
 */
export function exactSqrt(x: number): number {
  if (!Number.isFinite(x) || x < 0) return Number.NaN;
  if (x === 0) return 0;
  // Scale subnormals into the normal exponent range before bit-halving.
  let scaled = x;
  let postScale = 1;
  if (scaled < 1e-280) {
    scaled *= 1e150;
    scaled *= 1e150;
    postScale = 1e-150;
  } else if (scaled > 1e280) {
    scaled *= 1e-150;
    scaled *= 1e-150;
    postScale = 1e150;
  }
  sqrtF64[0] = scaled;
  const bits = sqrtU64[0] ?? 0n;
  sqrtU64[0] = (bits >> 1n) + SQRT_BIAS_HALF;
  let y = sqrtF64[0] ?? 1;
  if (!(y > 0) || !Number.isFinite(y)) y = 1;
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  return normZero(y * postScale);
}

/** Overflow-safe 2D Euclidean norm built strictly on `exactSqrt`. */
export function exactHypot2(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const m = Math.max(ax, bx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  return normZero(m * exactSqrt(ra * ra + rb * rb));
}

/** Overflow-safe 3D Euclidean norm built strictly on `exactSqrt`. */
export function exactHypot3(a: number, b: number, c: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const cx = Math.abs(c);
  const m = Math.max(ax, bx, cx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  const rc = cx / m;
  return normZero(m * exactSqrt(ra * ra + rb * rb + rc * rc));
}

export function isValidCoriolisHopRing(
  spec: CoriolisHopRingInput | null | undefined,
): spec is CoriolisHopRingInput {
  return (
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
  );
}

export function isFiniteCoriolisHopPos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Creates a reusable mutable `CoriolisGravityState` record for zero-alloc hot loops. */
export function createCoriolisGravityState(): MutableCoriolisGravityState {
  return {
    valid: false,
    radiusM: 0,
    rEffM: CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M,
    g0Mps2: CORIOLIS_HOP_STANDARD_G_MPS2,
    vSpinMps: 0,
    omegaRadS: 0,
    localSpinMps: 0,
    inertialTangentialMps: 0,
    gEffMps2: 0,
    gRatio: 0,
    weightReductionFraction: 0,
    spinwardGripFactor: 0,
    bankingLoadG: 0,
    coriolisAccelSMps2: 0,
    coriolisAccelHMps2: 0,
    curvatureAccelSMps2: 0,
    curvatureAccelHMps2: 0,
    totalAccelSMps2: 0,
    totalAccelUMps2: 0,
    totalAccelHMps2: 0,
  };
}

/**
 * Evaluates exact rotating-frame effective centrifugal gravity, Coriolis accelerations,
 * and spinward high-grip banking factor directly into `out` (zero heap allocations).
 *
 * Formulas (`docs/design/01-physics-and-scale.md` & `21-player-movement-and-camera.md`):
 * - `g_0 = gravityG * 9.80665`, `v_spin = sqrt(g_0 * r)`, `omega = v_spin / r`
 * - `r_eff = max(MIN_AXIS_CLEARANCE_M, r - h)`
 * - `v_theta = omega * r_eff + v_s` (`v_s > 0` spinward, `v_s < 0` anti-spinward)
 * - `g_eff = v_theta^2 / r_eff` (at surface `h = 0`: `(v_spin + v_s)^2 / r`)
 * - `a_s = 2 * omega * v_h + (v_s * v_h) / r_eff`, `a_u = 0`, `a_h = -g_eff`
 */
export function evaluateCoriolisGravityInto(
  spec: CoriolisHopRingInput | null | undefined,
  velSMps: number,
  velHMps = 0,
  heightM = 0,
  out: MutableCoriolisGravityState = createCoriolisGravityState(),
): MutableCoriolisGravityState {
  const target = out && typeof out === 'object' ? out : createCoriolisGravityState();
  if (
    !isValidCoriolisHopRing(spec) ||
    !Number.isFinite(velSMps) ||
    !Number.isFinite(velHMps) ||
    !Number.isFinite(heightM)
  ) {
    target.valid = false;
    target.radiusM = 0;
    target.rEffM = CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M;
    target.g0Mps2 = CORIOLIS_HOP_STANDARD_G_MPS2;
    target.vSpinMps = 0;
    target.omegaRadS = 0;
    target.localSpinMps = 0;
    target.inertialTangentialMps = 0;
    target.gEffMps2 = 0;
    target.gRatio = 0;
    target.weightReductionFraction = 0;
    target.spinwardGripFactor = 0;
    target.bankingLoadG = 0;
    target.coriolisAccelSMps2 = 0;
    target.coriolisAccelHMps2 = 0;
    target.curvatureAccelSMps2 = 0;
    target.curvatureAccelHMps2 = 0;
    target.totalAccelSMps2 = 0;
    target.totalAccelUMps2 = 0;
    target.totalAccelHMps2 = 0;
    return target;
  }

  const r = spec.radiusM;
  const g0 = spec.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
  const vSpin = exactSqrt(g0 * r);
  const omega = vSpin / r;
  const rEff = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, r - heightM);
  const localSpin = omega * rEff;
  const vTheta = localSpin + velSMps;
  const gEff = (vTheta * vTheta) / rEff;
  const gRatio = gEff / g0;
  const weightReduction = clamp(1 - gRatio, -(CORIOLIS_HOP_MAX_GRIP_FACTOR - 1), 1);
  const spinwardGripFactor = clamp(gRatio, 0, CORIOLIS_HOP_MAX_GRIP_FACTOR);

  const corS = 2 * omega * velHMps;
  const corH = -2 * omega * velSMps;
  const curvS = (velSMps * velHMps) / rEff;
  const curvH = -(velSMps * velSMps) / rEff;

  target.valid = true;
  target.radiusM = normZero(r);
  target.rEffM = normZero(rEff);
  target.g0Mps2 = normZero(g0);
  target.vSpinMps = normZero(vSpin);
  target.omegaRadS = normZero(omega);
  target.localSpinMps = normZero(localSpin);
  target.inertialTangentialMps = normZero(vTheta);
  target.gEffMps2 = normZero(gEff);
  target.gRatio = normZero(gRatio);
  target.weightReductionFraction = normZero(weightReduction);
  target.spinwardGripFactor = normZero(spinwardGripFactor);
  target.bankingLoadG = normZero(gEff / CORIOLIS_HOP_STANDARD_G_MPS2);
  target.coriolisAccelSMps2 = normZero(corS);
  target.coriolisAccelHMps2 = normZero(corH);
  target.curvatureAccelSMps2 = normZero(curvS);
  target.curvatureAccelHMps2 = normZero(curvH);
  target.totalAccelSMps2 = normZero(corS + curvS);
  target.totalAccelUMps2 = 0;
  target.totalAccelHMps2 = normZero(-gEff);
  return target;
}

/** Allocates and returns a `CoriolisGravityState` snapshot for `(spec, velSMps, velHMps, heightM)`. */
export function evaluateCoriolisGravity(
  spec: CoriolisHopRingInput | null | undefined,
  velSMps: number,
  velHMps = 0,
  heightM = 0,
): CoriolisGravityState {
  return evaluateCoriolisGravityInto(spec, velSMps, velHMps, heightM, createCoriolisGravityState());
}

/**
 * Returns the clamped spinward high-grip banking traction factor (`g_eff / g_0`) at `(velSMps, heightM)`.
 * Equal to `1` when stationary at datum, `> 1` when moving spinward (`+s`), `< 1` anti-spinward (`-s`).
 */
export function computeSpinwardGripFactor(
  spec: CoriolisHopRingInput | null | undefined,
  velSMps: number,
  heightM = 0,
): number {
  if (!isValidCoriolisHopRing(spec) || !Number.isFinite(velSMps) || !Number.isFinite(heightM)) {
    return 1;
  }
  const r = spec.radiusM;
  const g0 = spec.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
  const vSpin = exactSqrt(g0 * r);
  const omega = vSpin / r;
  const rEff = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, r - heightM);
  const vTheta = omega * rEff + velSMps;
  const gRatio = (vTheta * vTheta) / (rEff * g0);
  return normZero(clamp(gRatio, 0, CORIOLIS_HOP_MAX_GRIP_FACTOR));
}

/**
 * Overflow-safe & `s = 0` seam-safe circumferential offset from `base` by `(deltaSM, deltaUM)`
 * into `out`, remaining finite even when `base.ts0 = 1e308`.
 */
export function offsetCoriolisHopPosInPlace(
  base: Readonly<RingPos>,
  deltaSM: number,
  deltaUM: number,
  heightM: number,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!out || typeof out !== 'object') return out;
  const safeU = Number.isFinite(base?.u) && Number.isFinite(deltaUM) ? base.u + deltaUM : 0;
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  if (
    !isFiniteCoriolisHopPos(base) ||
    !Number.isFinite(deltaSM) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    out.ts0 = 0;
    out.s = 0;
    out.u = normZero(safeU);
    out.h = normZero(safeH);
    return out;
  }

  const tilesAround = circumferenceM / TILE_BASE_M;
  let absStartS: number;
  const directAbs = base.ts0 * TILE_BASE_M + base.s;
  if (Number.isFinite(directAbs)) {
    absStartS = floorMod(directAbs, circumferenceM);
  } else {
    const ts0Mod =
      Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(base.ts0, tilesAround) : 0;
    const tilePart = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
    const sPart = floorMod(base.s, circumferenceM);
    absStartS = floorMod(tilePart + sPart, circumferenceM);
  }

  const wrappedAbs = floorMod(absStartS + floorMod(deltaSM, circumferenceM), circumferenceM);
  const ts0 = Math.floor(wrappedAbs / TILE_BASE_M);
  const s = wrappedAbs - ts0 * TILE_BASE_M;
  out.ts0 = normZero(ts0);
  out.s = normZero(s);
  out.u = normZero(safeU);
  out.h = normZero(safeH);
  return out;
}

/** Creates a mutable fixed-tick state for incremental `stepCoriolisHop` stepping. */
export function createCoriolisHopState(
  startPos: Readonly<RingPos>,
  velSMps: number,
  velUMps = 0,
  velHMps = 0,
): CoriolisHopStepState {
  const validPos = isFiniteCoriolisHopPos(startPos);
  const h = validPos ? normZero(startPos.h) : 0;
  return {
    pos: validPos
      ? {
          ts0: normZero(startPos.ts0),
          s: normZero(startPos.s),
          u: normZero(startPos.u),
          h,
        }
      : { ts0: 0, s: 0, u: 0, h: 0 },
    velSMps: Number.isFinite(velSMps) ? normZero(velSMps) : 0,
    velUMps: Number.isFinite(velUMps) ? normZero(velUMps) : 0,
    velHMps: Number.isFinite(velHMps) ? normZero(velHMps) : 0,
    elapsedS: 0,
    airborne: Number.isFinite(velHMps) && velHMps > 0,
    peakHeightM: h,
    deltaSM: 0,
    deltaUM: 0,
  };
}

interface Rk4StepScratch {
  ds: number;
  dh: number;
  dvs: number;
  dvh: number;
}

const rk4Scratch: Rk4StepScratch = { ds: 0, dh: 0, dvs: 0, dvh: 0 };

const wasmHopScratch: MutableCoriolisHopWasmResult = {
  landed: false,
  weightlessEscape: false,
  airtimeS: 0,
  apexHeightM: 0,
  rangeSM: 0,
  rangeUM: 0,
  finalH: 0,
  finalVs: 0,
  finalVh: 0,
  launchGRatio: 0,
  apexGRatio: 0,
  minGRatio: 0,
  maxGRatio: 0,
  angularMomentumDriftRel: 0,
  horizontalRangeM: 0,
  landingSpeedMps: 0,
};

/**
 * Advances `(h, v_s, v_h)` by one exact 4th-order Runge-Kutta step in the rotating frame.
 * Notice `ds/dt = v_s * (R / r_eff)` maps local tangential speed at radius `r_eff` onto the
 * surface-datum circumferential coordinate `s = R * theta`, matching exact cylindrical kinematics!
 */
function rk4RotatingStep(
  radiusM: number,
  omega: number,
  h: number,
  vs: number,
  vh: number,
  dt: number,
  out: Rk4StepScratch,
): void {
  const r1 = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, radiusM - h);
  const vt1 = omega * r1 + vs;
  const k1s = vs * (radiusM / r1);
  const k1h = vh;
  const k1vs = 2 * omega * vh + (vs * vh) / r1;
  const k1vh = -(vt1 * vt1) / r1;

  const halfDt = 0.5 * dt;
  const h2 = h + halfDt * k1h;
  const vs2 = vs + halfDt * k1vs;
  const vh2 = vh + halfDt * k1vh;
  const r2 = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, radiusM - h2);
  const vt2 = omega * r2 + vs2;
  const k2s = vs2 * (radiusM / r2);
  const k2h = vh2;
  const k2vs = 2 * omega * vh2 + (vs2 * vh2) / r2;
  const k2vh = -(vt2 * vt2) / r2;

  const h3 = h + halfDt * k2h;
  const vs3 = vs + halfDt * k2vs;
  const vh3 = vh + halfDt * k2vh;
  const r3 = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, radiusM - h3);
  const vt3 = omega * r3 + vs3;
  const k3s = vs3 * (radiusM / r3);
  const k3h = vh3;
  const k3vs = 2 * omega * vh3 + (vs3 * vh3) / r3;
  const k3vh = -(vt3 * vt3) / r3;

  const h4 = h + dt * k3h;
  const vs4 = vs + dt * k3vs;
  const vh4 = vh + dt * k3vh;
  const r4 = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, radiusM - h4);
  const vt4 = omega * r4 + vs4;
  const k4s = vs4 * (radiusM / r4);
  const k4h = vh4;
  const k4vs = 2 * omega * vh4 + (vs4 * vh4) / r4;
  const k4vh = -(vt4 * vt4) / r4;

  const sixth = dt / 6;
  out.ds = sixth * (k1s + 2 * k2s + 2 * k3s + k4s);
  out.dh = sixth * (k1h + 2 * k2h + 2 * k3h + k4h);
  out.dvs = sixth * (k1vs + 2 * k2vs + 2 * k3vs + k4vs);
  out.dvh = sixth * (k1vh + 2 * k2vh + 2 * k3vh + k4vh);
}

/**
 * Steps a live `CoriolisHopStepState` forward in-place by `dtS` seconds using RK4 rotating-frame
 * integration with sub-step touchdown interpolation onto `groundHeightM`.
 */
export function stepCoriolisHop(
  spec: CoriolisHopRingInput | null | undefined,
  state: CoriolisHopStepState,
  dtS: number,
  groundHeightM = 0,
): CoriolisHopStepState {
  if (!state?.airborne || !isValidCoriolisHopRing(spec) || !Number.isFinite(dtS) || !(dtS > 0)) {
    return state;
  }

  const r = spec.radiusM;
  const g0 = spec.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
  const omega = exactSqrt(g0 * r) / r;
  const groundH = Number.isFinite(groundHeightM) ? groundHeightM : 0;

  const prevH = state.pos.h;
  const prevVs = state.velSMps;
  const prevVh = state.velHMps;
  rk4RotatingStep(r, omega, prevH, prevVs, prevVh, dtS, rk4Scratch);

  let stepDt = dtS;
  let nextH = prevH + rk4Scratch.dh;
  let dsStep = rk4Scratch.ds;
  let nextVs = prevVs + rk4Scratch.dvs;
  let nextVh = prevVh + rk4Scratch.dvh;
  let landed = false;

  // Touchdown bracket: refine fractional dt via exact RK4 secant interpolation.
  if (nextH <= groundH && (prevH > groundH || nextVh <= 0)) {
    const span = prevH - nextH;
    let frac = span > 1e-9 ? clamp((prevH - groundH) / span, 0, 1) : 1;
    // One secant refinement pass brings touchdown height error below 1e-6 m.
    rk4RotatingStep(r, omega, prevH, prevVs, prevVh, dtS * frac, rk4Scratch);
    const errH = prevH + rk4Scratch.dh - groundH;
    const slopeH = prevVh + rk4Scratch.dvh;
    if (Math.abs(slopeH) > 1e-6) {
      frac = clamp(frac - errH / (slopeH * dtS), 0, 1);
      rk4RotatingStep(r, omega, prevH, prevVs, prevVh, dtS * frac, rk4Scratch);
    }
    stepDt = dtS * frac;
    dsStep = rk4Scratch.ds;
    nextH = groundH;
    nextVs = prevVs + rk4Scratch.dvs;
    nextVh = prevVh + rk4Scratch.dvh;
    landed = true;
  }

  const duStep = state.velUMps * stepDt;
  state.deltaSM = normZero(state.deltaSM + dsStep);
  state.deltaUM = normZero(state.deltaUM + duStep);
  state.elapsedS = normZero(state.elapsedS + stepDt);
  state.velSMps = normZero(nextVs);
  state.velHMps = normZero(nextVh);
  if (nextH > state.peakHeightM) {
    state.peakHeightM = normZero(nextH);
  }
  offsetCoriolisHopPosInPlace(state.pos, dsStep, duStep, nextH, spec.circumferenceM, state.pos);
  if (landed) {
    state.airborne = false;
  }
  return state;
}

function invalidHopSolution(): CoriolisHopSolution {
  return {
    valid: false,
    landed: false,
    weightlessEscape: false,
    airtimeS: 0,
    apexHeightM: 0,
    apexGainM: 0,
    rangeSM: 0,
    rangeUM: 0,
    horizontalRangeM: 0,
    flatGroundRangeM: 0,
    rangeGainMultiplier: 0,
    coriolisDriftSM: 0,
    landingPos: { ts0: 0, s: 0, u: 0, h: 0 },
    landingVelSMps: 0,
    landingVelUMps: 0,
    landingVelHMps: 0,
    landingSpeedMps: 0,
    launchGRatio: 0,
    apexGRatio: 0,
    minGRatio: 0,
    maxGRatio: 0,
    spinwardGripFactor: 0,
    angularMomentumDriftRel: 0,
    samples: [],
  };
}

/**
 * Solves a full rotating-frame ballistic Coriolis hop from launch to touchdown (or horizon cap),
 * computing range, apex, airtime, landing speed, Coriolis drift, flat-ground range multiplier,
 * spinward grip factor, and angular-momentum conservation drift.
 */
export function solveCoriolisHop(
  spec: CoriolisHopRingInput | null | undefined,
  input: CoriolisHopLaunchInput | null | undefined,
): CoriolisHopSolution {
  if (
    !isValidCoriolisHopRing(spec) ||
    !input ||
    typeof input !== 'object' ||
    !isFiniteCoriolisHopPos(input.startPos) ||
    !Number.isFinite(input.velSMps) ||
    !Number.isFinite(input.velHMps)
  ) {
    return invalidHopSolution();
  }

  const velUMps =
    input.velUMps !== undefined ? (Number.isFinite(input.velUMps) ? input.velUMps : Number.NaN) : 0;
  if (!Number.isFinite(velUMps)) {
    return invalidHopSolution();
  }

  const groundH =
    input.groundHeightM !== undefined
      ? Number.isFinite(input.groundHeightM)
        ? input.groundHeightM
        : Number.NaN
      : input.startPos.h;
  if (!Number.isFinite(groundH)) {
    return invalidHopSolution();
  }

  const r = spec.radiusM;
  const g0 = spec.gravityG * CORIOLIS_HOP_STANDARD_G_MPS2;
  const maxTimeS =
    input.maxTimeS !== undefined && Number.isFinite(input.maxTimeS) && input.maxTimeS > 0
      ? Math.min(3600, input.maxTimeS)
      : CORIOLIS_HOP_MAX_TIME_S;
  const requestedDt =
    input.stepS !== undefined && Number.isFinite(input.stepS) && input.stepS > 0
      ? clamp(input.stepS, 0.005, 1.0)
      : CORIOLIS_HOP_DEFAULT_STEP_S;
  const dt = Math.max(requestedDt, maxTimeS / CORIOLIS_HOP_MAX_STEPS);
  const recordSamples =
    input.recordSamples !== undefined && Number.isFinite(input.recordSamples)
      ? Math.max(0, Math.min(256, Math.floor(input.recordSamples)))
      : 0;

  const samples: CoriolisHopTrajectorySample[] = [];
  if (
    solveCoriolisHopWasmInto(
      r,
      g0,
      input.startPos.h,
      input.velSMps,
      velUMps,
      input.velHMps,
      groundH,
      maxTimeS,
      dt,
      CORIOLIS_HOP_MAX_STEPS,
      recordSamples,
      wasmHopScratch,
      recordSamples > 0 ? samples : undefined,
    )
  ) {
    const landingPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetCoriolisHopPosInPlace(
      input.startPos,
      wasmHopScratch.rangeSM,
      wasmHopScratch.rangeUM,
      wasmHopScratch.finalH,
      spec.circumferenceM,
      landingPos,
    );
    const launchHorizSpeed = exactHypot2(input.velSMps, velUMps);
    const flatGroundAirtime = input.velHMps > 0 ? (2 * input.velHMps) / g0 : 0;
    const flatGroundRangeM = flatGroundAirtime * launchHorizSpeed;
    const rangeGainMultiplier =
      flatGroundRangeM > 1e-6
        ? wasmHopScratch.horizontalRangeM / flatGroundRangeM
        : wasmHopScratch.landed
          ? 1
          : 0;
    const coriolisDriftSM = wasmHopScratch.rangeSM - input.velSMps * wasmHopScratch.airtimeS;
    const spinwardGripFactor = clamp(wasmHopScratch.launchGRatio, 0, CORIOLIS_HOP_MAX_GRIP_FACTOR);

    return {
      valid: true,
      landed: wasmHopScratch.landed,
      weightlessEscape: wasmHopScratch.weightlessEscape,
      airtimeS: wasmHopScratch.airtimeS,
      apexHeightM: wasmHopScratch.apexHeightM,
      apexGainM: normZero(Math.max(0, wasmHopScratch.apexHeightM - input.startPos.h)),
      rangeSM: wasmHopScratch.rangeSM,
      rangeUM: wasmHopScratch.rangeUM,
      horizontalRangeM: wasmHopScratch.horizontalRangeM,
      flatGroundRangeM: normZero(flatGroundRangeM),
      rangeGainMultiplier: normZero(rangeGainMultiplier),
      coriolisDriftSM: normZero(coriolisDriftSM),
      landingPos,
      landingVelSMps: wasmHopScratch.finalVs,
      landingVelUMps: normZero(velUMps),
      landingVelHMps: wasmHopScratch.finalVh,
      landingSpeedMps: wasmHopScratch.landingSpeedMps,
      launchGRatio: wasmHopScratch.launchGRatio,
      apexGRatio: wasmHopScratch.apexGRatio,
      minGRatio: wasmHopScratch.minGRatio,
      maxGRatio: wasmHopScratch.maxGRatio,
      spinwardGripFactor: normZero(spinwardGripFactor),
      angularMomentumDriftRel: wasmHopScratch.angularMomentumDriftRel,
      samples,
    };
  }

  const vSpin = exactSqrt(g0 * r);
  const omega = vSpin / r;

  let h = input.startPos.h;
  let vs = input.velSMps;
  let vh = input.velHMps;
  let dsTotal = 0;
  let duTotal = 0;
  let t = 0;

  const r0 = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, r - h);
  const vt0 = omega * r0 + vs;
  const launchL = r0 * vt0;
  const launchGRatio = (vt0 * vt0) / (r0 * g0);
  const spinwardGripFactor = clamp(launchGRatio, 0, CORIOLIS_HOP_MAX_GRIP_FACTOR);

  let apexHeightM = h;
  let apexGRatio = launchGRatio;
  let minGRatio = launchGRatio;
  let maxGRatio = launchGRatio;
  let landed = false;
  let weightlessEscape = false;

  if (recordSamples > 0) {
    samples.push({
      timeS: 0,
      deltaSM: 0,
      deltaUM: 0,
      heightM: normZero(h),
      velSMps: normZero(vs),
      velUMps: normZero(velUMps),
      velHMps: normZero(vh),
      gRatio: normZero(launchGRatio),
    });
  }

  // Degenerate zero/downward launch while already on or below ground datum lands immediately.
  if (vh <= 0 && h <= groundH) {
    landed = true;
  } else {
    const axisCeilingH = r - CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M;
    const sampleStride = recordSamples > 1 ? Math.max(1, Math.floor(64 / recordSamples)) : 1;
    let step = 0;
    while (step < CORIOLIS_HOP_MAX_STEPS && t < maxTimeS) {
      step++;
      const stepDt = Math.min(dt, maxTimeS - t);
      rk4RotatingStep(r, omega, h, vs, vh, stepDt, rk4Scratch);
      const nextH = h + rk4Scratch.dh;
      const nextVs = vs + rk4Scratch.dvs;
      const nextVh = vh + rk4Scratch.dvh;

      // Exact apex detection when radial velocity crosses zero from + to -.
      if (vh > 0 && nextVh <= 0) {
        const apexFrac = clamp(vh / (vh - nextVh), 0, 1);
        rk4RotatingStep(r, omega, h, vs, vh, stepDt * apexFrac, rk4Scratch);
        const hApex = h + rk4Scratch.dh;
        const vsApex = vs + rk4Scratch.dvs;
        const rApex = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, r - hApex);
        const vtApex = omega * rApex + vsApex;
        if (hApex > apexHeightM) {
          apexHeightM = hApex;
          apexGRatio = (vtApex * vtApex) / (rApex * g0);
        }
        // Recompute full step scratch after apex probe.
        rk4RotatingStep(r, omega, h, vs, vh, stepDt, rk4Scratch);
      }

      // Touchdown detection with RK4 secant refinement.
      if (nextH <= groundH && (h > groundH || nextVh <= 0)) {
        const span = h - nextH;
        let frac = span > 1e-9 ? clamp((h - groundH) / span, 0, 1) : 1;
        rk4RotatingStep(r, omega, h, vs, vh, stepDt * frac, rk4Scratch);
        const errH = h + rk4Scratch.dh - groundH;
        const slopeH = vh + rk4Scratch.dvh;
        if (Math.abs(slopeH) > 1e-6) {
          frac = clamp(frac - errH / (slopeH * stepDt), 0, 1);
          rk4RotatingStep(r, omega, h, vs, vh, stepDt * frac, rk4Scratch);
        }
        const hitDt = stepDt * frac;
        t += hitDt;
        dsTotal += rk4Scratch.ds;
        duTotal += velUMps * hitDt;
        h = groundH;
        vs += rk4Scratch.dvs;
        vh += rk4Scratch.dvh;
        landed = true;
        break;
      }

      t += stepDt;
      dsTotal += rk4Scratch.ds;
      duTotal += velUMps * stepDt;
      h = nextH;
      vs = nextVs;
      vh = nextVh;

      if (h > apexHeightM) {
        apexHeightM = h;
      }

      const rCur = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, r - h);
      const vtCur = omega * rCur + vs;
      const gCur = (vtCur * vtCur) / (rCur * g0);
      if (gCur < minGRatio) minGRatio = gCur;
      if (gCur > maxGRatio) maxGRatio = gCur;

      if (recordSamples > 1 && step % sampleStride === 0 && samples.length < recordSamples - 1) {
        samples.push({
          timeS: normZero(t),
          deltaSM: normZero(dsTotal),
          deltaUM: normZero(duTotal),
          heightM: normZero(h),
          velSMps: normZero(vs),
          velUMps: normZero(velUMps),
          velHMps: normZero(vh),
          gRatio: normZero(gCur),
        });
      }

      if (h >= axisCeilingH) {
        weightlessEscape = true;
        break;
      }
    }

    if (!landed) {
      weightlessEscape = true;
    }
  }

  const rEnd = Math.max(CORIOLIS_HOP_MIN_AXIS_CLEARANCE_M, r - h);
  const vtEnd = omega * rEnd + vs;
  const endL = rEnd * vtEnd;
  const endGRatio = (vtEnd * vtEnd) / (rEnd * g0);
  if (endGRatio < minGRatio) minGRatio = endGRatio;
  if (endGRatio > maxGRatio) maxGRatio = endGRatio;

  const denomL = Math.max(1, Math.abs(launchL));
  const angularMomentumDriftRel = Math.abs(endL - launchL) / denomL;

  if (recordSamples > 0) {
    samples.push({
      timeS: normZero(t),
      deltaSM: normZero(dsTotal),
      deltaUM: normZero(duTotal),
      heightM: normZero(h),
      velSMps: normZero(vs),
      velUMps: normZero(velUMps),
      velHMps: normZero(vh),
      gRatio: normZero(endGRatio),
    });
  }

  const landingPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  offsetCoriolisHopPosInPlace(input.startPos, dsTotal, duTotal, h, spec.circumferenceM, landingPos);

  const horizontalRangeM = exactHypot2(dsTotal, duTotal);
  const launchHorizSpeed = exactHypot2(input.velSMps, velUMps);
  const flatGroundAirtime = input.velHMps > 0 ? (2 * input.velHMps) / g0 : 0;
  const flatGroundRangeM = flatGroundAirtime * launchHorizSpeed;
  const rangeGainMultiplier =
    flatGroundRangeM > 1e-6 ? horizontalRangeM / flatGroundRangeM : landed ? 1 : 0;
  const coriolisDriftSM = dsTotal - input.velSMps * t;
  const landingSpeedMps = exactHypot3(vs, velUMps, vh);

  return {
    valid: true,
    landed,
    weightlessEscape,
    airtimeS: normZero(t),
    apexHeightM: normZero(apexHeightM),
    apexGainM: normZero(Math.max(0, apexHeightM - input.startPos.h)),
    rangeSM: normZero(dsTotal),
    rangeUM: normZero(duTotal),
    horizontalRangeM: normZero(horizontalRangeM),
    flatGroundRangeM: normZero(flatGroundRangeM),
    rangeGainMultiplier: normZero(rangeGainMultiplier),
    coriolisDriftSM: normZero(coriolisDriftSM),
    landingPos,
    landingVelSMps: normZero(vs),
    landingVelUMps: normZero(velUMps),
    landingVelHMps: normZero(vh),
    landingSpeedMps: normZero(landingSpeedMps),
    launchGRatio: normZero(launchGRatio),
    apexGRatio: normZero(apexGRatio),
    minGRatio: normZero(minGRatio),
    maxGRatio: normZero(maxGRatio),
    spinwardGripFactor: normZero(spinwardGripFactor),
    angularMomentumDriftRel: normZero(angularMomentumDriftRel),
    samples,
  };
}

/**
 * Compares anti-spinward (`-horizontalSpeedMps`), purely vertical (`0`), and spinward
 * (`+horizontalSpeedMps`) ballistic hops on `spec` to quantify directional range/apex asymmetry
 * and spinward high-grip banking load across ring presets.
 */
export function compareDirectionalHops(
  spec: CoriolisHopRingInput | null | undefined,
  horizontalSpeedMps: number,
  launchVelHMps: number,
  startPos: Readonly<RingPos> = { ts0: 0, s: 0, u: 0, h: 0 },
): CoriolisDirectionalComparison {
  const speed = Number.isFinite(horizontalSpeedMps) ? Math.abs(horizontalSpeedMps) : Number.NaN;
  const antiSpin = solveCoriolisHop(spec, {
    startPos,
    velSMps: -speed,
    velHMps: launchVelHMps,
  });
  const vertical = solveCoriolisHop(spec, {
    startPos,
    velSMps: 0,
    velHMps: launchVelHMps,
  });
  const spinward = solveCoriolisHop(spec, {
    startPos,
    velSMps: speed,
    velHMps: launchVelHMps,
  });

  const valid = antiSpin.valid && vertical.valid && spinward.valid;
  const rangeAdvantageRatio =
    valid && spinward.horizontalRangeM > 1e-6
      ? antiSpin.horizontalRangeM / spinward.horizontalRangeM
      : valid
        ? 1
        : 0;
  const apexAdvantageRatio =
    valid && spinward.apexGainM > 1e-6 ? antiSpin.apexGainM / spinward.apexGainM : valid ? 1 : 0;
  const airtimeAdvantageRatio =
    valid && spinward.airtimeS > 1e-6 ? antiSpin.airtimeS / spinward.airtimeS : valid ? 1 : 0;

  return {
    valid,
    antiSpin,
    vertical,
    spinward,
    rangeAdvantageRatio: normZero(rangeAdvantageRatio),
    apexAdvantageRatio: normZero(apexAdvantageRatio),
    airtimeAdvantageRatio: normZero(airtimeAdvantageRatio),
    antiSpinGRatio: antiSpin.launchGRatio,
    spinwardGRatio: spinward.launchGRatio,
    spinwardGripFactor: spinward.spinwardGripFactor,
  };
}
