// Deterministic zero-allocation Ringworld Flycycle Slalom & Thermal Vortex runtime evaluator
// (`packages/sim/src/slalom-course/`, Refs #2119).
// Uses wrap-safe `deltaPosS` swept-segment intersection, smooth thermal vortex updraft & swirl
// shear, vacuum damping, reduced-motion comfort calm, combo chains, and 0 per-step heap allocs.
import { deltaPosS } from '@arcward/core';
import {
  SLALOM_MIN_AIR_DENSITY,
  SLALOM_VORTEX_INFLUENCE_RADIUS_M,
  type SlalomCourse,
  type SlalomGate,
  type SlalomSessionState,
  type SlalomStepInput,
  type SlalomStepOutput,
} from './types.ts';

const COMBO_WINDOW_S = 6.5;

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return cleanZero(lo);
  return cleanZero(v < lo ? lo : Math.min(v, hi));
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? cleanZero(v) : cleanZero(fallback);
}

/** Creates a reusable zero-allocation `SlalomSessionState`. */
export function createSlalomSessionState(): SlalomSessionState {
  return {
    nextGateIndex: 0,
    gatesCleared: 0,
    gatesMissed: 0,
    score: 0,
    comboCount: 0,
    bestCombo: 0,
    comboTimerS: 0,
    elapsedTimeS: 0,
    finished: false,
    steps: 0,
  };
}

/** Creates a reusable zero-allocation `SlalomStepOutput`. */
export function createSlalomStepOutput(): SlalomStepOutput {
  return {
    gateClearedThisStep: false,
    clearedGateIndex: -1,
    gateMissedThisStep: false,
    missedGateIndex: -1,
    courseCompletedThisStep: false,
    updraftMps: 0,
    crosswindS: 0,
    crosswindU: 0,
    boostBonusMps: 0,
    targetYawRad: 0,
    targetAltM: 0,
    distanceToNextM: 0,
    inThermalVortex: false,
    comboCount: 0,
    score: 0,
    elapsedTimeS: 0,
    finished: false,
  };
}

/** Resets `SlalomSessionState` cleanly in place with zero heap allocations. */
export function resetSlalomSessionState(state: SlalomSessionState): SlalomSessionState {
  state.nextGateIndex = 0;
  state.gatesCleared = 0;
  state.gatesMissed = 0;
  state.score = 0;
  state.comboCount = 0;
  state.bestCombo = 0;
  state.comboTimerS = 0;
  state.elapsedTimeS = 0;
  state.finished = false;
  state.steps = 0;
  return state;
}

/** Shortest 3D distance squared from `gate.pos` to swept segment `[prevPos -> curPos]` using `deltaPosS`. */
function segmentToGateDistSq(
  gate: SlalomGate,
  curPos: SlalomStepInput['pos'],
  prevPos: SlalomStepInput['pos'],
  circumferenceM: number,
): number {
  const gs = deltaPosS(prevPos, gate.pos, circumferenceM);
  const gu = finiteOr(gate.pos.u, 0) - finiteOr(prevPos.u, 0);
  const gh = finiteOr(gate.pos.h, 0) - finiteOr(prevPos.h, 0);

  const ds = deltaPosS(prevPos, curPos, circumferenceM);
  const du = finiteOr(curPos.u, 0) - finiteOr(prevPos.u, 0);
  const dh = finiteOr(curPos.h, 0) - finiteOr(prevPos.h, 0);

  const segLenSq = ds * ds + du * du + dh * dh;
  if (!(segLenSq > 1e-8)) {
    return gs * gs + gu * gu + gh * gh;
  }
  const t = clamp((gs * ds + gu * du + gh * dh) / segLenSq, 0, 1);
  const cx = gs - ds * t;
  const cy = gu - du * t;
  const cz = gh - dh * t;
  return cx * cx + cy * cy + cz * cz;
}

/**
 * Evaluates deterministic canyon slalom progression, swept-segment gate capture/miss,
 * combo chain scoring, thermal vortex updraft & swirl crosswind shear, and autopilot
 * target guidance directly into `out` with zero heap allocations.
 */
export function stepSlalomSessionInto(
  course: SlalomCourse,
  state: SlalomSessionState,
  input: SlalomStepInput,
  out: SlalomStepOutput,
): SlalomStepOutput {
  const safeDt = clamp(finiteOr(input.dtS, 1 / 60), 1e-4, 0.5);
  const gateCount = course.gates.length;
  const C = course.circumferenceM;

  out.gateClearedThisStep = false;
  out.clearedGateIndex = -1;
  out.gateMissedThisStep = false;
  out.missedGateIndex = -1;
  out.courseCompletedThisStep = false;
  out.updraftMps = 0;
  out.crosswindS = 0;
  out.crosswindU = 0;
  out.boostBonusMps = 0;
  out.inThermalVortex = false;

  if (gateCount === 0 || state.finished || state.nextGateIndex >= gateCount) {
    state.finished = true;
    out.targetYawRad = finiteOr(input.yawRad, 0);
    out.targetAltM = finiteOr(input.pos.h, 30);
    out.distanceToNextM = 0;
    out.comboCount = state.comboCount;
    out.score = state.score;
    out.elapsedTimeS = state.elapsedTimeS;
    out.finished = true;
    return out;
  }

  state.steps++;
  state.elapsedTimeS = cleanZero(state.elapsedTimeS + safeDt);
  if (state.comboTimerS > 0) {
    state.comboTimerS = Math.max(0, state.comboTimerS - safeDt);
    if (state.comboTimerS === 0) state.comboCount = 0;
  }

  const prevPos = input.prevPos ?? input.pos;
  const activeGate = course.gates[state.nextGateIndex] as SlalomGate;

  // 1. Check swept-segment gate capture vs overshoot miss.
  const d2 = segmentToGateDistSq(activeGate, input.pos, prevPos, C);
  const captureRadius = activeGate.radiusM;
  if (d2 <= captureRadius * captureRadius) {
    out.gateClearedThisStep = true;
    out.clearedGateIndex = activeGate.index;
    state.gatesCleared++;
    state.comboCount++;
    if (state.comboCount > state.bestCombo) state.bestCombo = state.comboCount;
    state.comboTimerS = COMBO_WINDOW_S;

    const basePts =
      activeGate.kind === 'apex-boost' ? 250 : activeGate.kind === 'shear-ring' ? 150 : 100;
    const mult = Math.min(4, 1 + 0.25 * (state.comboCount - 1));
    state.score = Math.round(state.score + basePts * mult);
    out.boostBonusMps = activeGate.boostImpulseMps;
    state.nextGateIndex++;

    if (state.nextGateIndex >= gateCount) {
      state.finished = true;
      out.courseCompletedThisStep = true;
      if (state.elapsedTimeS <= course.parTimeS) {
        const parBonus = Math.round((course.parTimeS - state.elapsedTimeS) * 20);
        state.score += Math.max(100, parBonus);
      }
    }
  } else {
    // Check if craft bypassed far beyond gate along the gate's forward tangent vector.
    const fwdS = Math.cos(activeGate.tangentYawRad);
    const fwdU = Math.sin(activeGate.tangentYawRad);
    const relFromGateS = deltaPosS(activeGate.pos, input.pos, C);
    const relFromGateU = finiteOr(input.pos.u, 0) - activeGate.pos.u;
    const along = relFromGateS * fwdS + relFromGateU * fwdU;
    const perpSq = Math.max(
      0,
      relFromGateS * relFromGateS + relFromGateU * relFromGateU - along * along,
    );
    if (along > 140 && perpSq > captureRadius * captureRadius * 1.44) {
      out.gateMissedThisStep = true;
      out.missedGateIndex = activeGate.index;
      state.gatesMissed++;
      state.comboCount = 0;
      state.comboTimerS = 0;
      state.nextGateIndex++;
      if (state.nextGateIndex >= gateCount) {
        state.finished = true;
        out.courseCompletedThisStep = true;
      }
    }
  }

  // 2. Sample deterministic thermal vortex updraft & swirl crosswind around active/previous gates.
  const rho = finiteOr(input.airDensity, 1.0);
  const aeroScale =
    rho <= SLALOM_MIN_AIR_DENSITY ? 0 : clamp((rho - SLALOM_MIN_AIR_DENSITY) / 0.98, 0.05, 1.25);
  const comfortScale = input.reducedMotion ? 0.55 : 1.0;

  if (aeroScale > 0) {
    const startIdx = Math.max(0, state.nextGateIndex - 1);
    const endIdx = Math.min(gateCount - 1, state.nextGateIndex + 1);
    let totalUp = 0;
    let totalCrossS = 0;
    let totalCrossU = 0;

    for (let idx = startIdx; idx <= endIdx; idx++) {
      const g = course.gates[idx];
      if (!g) continue;
      const dxS = deltaPosS(g.pos, input.pos, C);
      const dxU = finiteOr(input.pos.u, 0) - g.pos.u;
      const dxH = finiteOr(input.pos.h, 0) - g.pos.h;
      const rad = Math.hypot(dxS, dxU, dxH);
      const maxR = Math.max(g.radiusM * 1.8, SLALOM_VORTEX_INFLUENCE_RADIUS_M);
      if (rad >= maxR) continue;

      const t = 1 - rad / maxR;
      const falloff = t * t;
      totalUp += g.vortexUpdraftMps * falloff * aeroScale;

      // Tangential swirl vector perpendicular to gate forward aperture.
      const gFwdS = Math.cos(g.tangentYawRad);
      const gFwdU = Math.sin(g.tangentYawRad);
      const gRightS = -gFwdU;
      const gRightU = gFwdS;
      const radial2D = Math.hypot(dxS, dxU);
      const swirlGain =
        g.shearCrosswindMps *
        falloff *
        aeroScale *
        comfortScale *
        (radial2D > 1 ? Math.min(1, radial2D / g.radiusM) : 0);
      totalCrossS += gRightS * swirlGain;
      totalCrossU += gRightU * swirlGain;
      out.inThermalVortex = true;
    }

    out.updraftMps = cleanZero(totalUp);
    out.crosswindS = cleanZero(totalCrossS);
    out.crosswindU = cleanZero(totalCrossU);
  }

  // 3. Populate next-gate autopilot lookahead target & distance cleanly.
  if (state.finished || state.nextGateIndex >= gateCount) {
    out.targetYawRad = finiteOr(input.yawRad, 0);
    out.targetAltM = finiteOr(input.pos.h, 30);
    out.distanceToNextM = 0;
  } else {
    const nextGate = course.gates[state.nextGateIndex] as SlalomGate;
    const toS = deltaPosS(input.pos, nextGate.pos, C);
    const toU = nextGate.pos.u - finiteOr(input.pos.u, 0);
    const toH = nextGate.pos.h - finiteOr(input.pos.h, 0);
    out.targetYawRad = cleanZero(Math.atan2(toU, toS));
    out.targetAltM = nextGate.pos.h;
    out.distanceToNextM = cleanZero(Math.hypot(toS, toU, toH));
  }

  out.comboCount = state.comboCount;
  out.score = state.score;
  out.elapsedTimeS = state.elapsedTimeS;
  out.finished = state.finished;
  return out;
}
