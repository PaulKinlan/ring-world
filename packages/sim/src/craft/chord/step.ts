// Pure deterministic float64 RK2 stepper and phase state machine for the Tier 4
// Sub-Orbital Pulse / Ballistic Chord Drive (docs/tasks/sim-suborbital-chord-drive.md, Refs #331).
import { deltaPosS, type Ground, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { wrapPos } from '../../core/pos.ts';
import { STANDARD_GRAVITY_MPS2 } from '../../player/capsule.ts';
import { airDensityAt, craftAirThicknessM, ringOmegaRadS, rotatingFrameAccel } from '../physics.ts';
import { sanitisePos } from '../step.ts';
import { MIN_AXIS_CLEARANCE_M, RIM_MARGIN_M } from '../tuning.ts';
import type { CraftAccel, CraftControls, CraftState } from '../types.ts';
import {
  type BallisticLaunchVel,
  isFiniteRingPos,
  isValidChordRing,
  offsetPosSInPlace,
  solveBallisticChord,
} from './solver.ts';
import {
  CHORD_PULSE_CLIMB_S,
  CHORD_REENTRY_HANDOFF_AGL_M,
  type ChordDriveState,
  type ChordHopPlan,
} from './types.ts';
import { getChordWasmKernel } from './wasm/index.ts';

const MAX_STEP_DT_S = 0.25;
const MAX_COAST_SUBSTEPS = 32;
const MAX_COAST_SUBSTEP_DT_S = 0.05;
const MAX_COAST_SUBSTEP_RAD = 0.001;
const MIN_FLARE_DURATION_S = 3;
const MAX_FLARE_COAST_FRACTION = 0.2;
const TARGET_FLARE_COAST_LEAD_S = 4;

const scratchRot: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchA1: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchA2: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchAnchor: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchSolve: BallisticLaunchVel = {
  velS: 0,
  velU: 0,
  velH: 0,
  phi: 0,
  dx: 0,
  dy: 0,
  rMin: 0,
  apexAltM: 0,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidChordPlan(plan: ChordHopPlan | null | undefined): plan is ChordHopPlan {
  return (
    isPlainObject(plan) &&
    plan.valid === true &&
    Number.isFinite(plan.flightTimeS) &&
    plan.flightTimeS > 0 &&
    isFiniteRingPos(plan.launchPos) &&
    isFiniteRingPos(plan.targetPos) &&
    Number.isFinite(plan.launchVelS) &&
    Number.isFinite(plan.launchVelU) &&
    Number.isFinite(plan.launchVelH)
  );
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function copyChordState(src: Readonly<ChordDriveState>, dst: ChordDriveState): ChordDriveState {
  if (src === dst) return dst;
  dst.phase = src.phase;
  dst.plan = src.plan;
  if (!isPlainObject(dst.pos)) {
    dst.pos = { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const srcPos = isPlainObject(src.pos) ? src.pos : undefined;
  dst.pos.ts0 = srcPos ? srcPos.ts0 : 0;
  dst.pos.s = srcPos ? srcPos.s : 0;
  dst.pos.u = srcPos ? srcPos.u : 0;
  dst.pos.h = srcPos ? srcPos.h : 0;
  dst.velS = src.velS;
  dst.velU = src.velU;
  dst.velH = src.velH;
  dst.phaseElapsedS = src.phaseElapsedS;
  dst.coastElapsedS = src.coastElapsedS;
  dst.coastTotalS = src.coastTotalS;
  dst.coastStopS = src.coastStopS;
  dst.etaS = src.etaS;
  dst.altAglM = src.altAglM;
  dst.airDensity = src.airDensity;
  dst.effectiveG = src.effectiveG;
  dst.targetGroundH = src.targetGroundH;
  dst.discontinuity = src.discontinuity;
  dst.pulseDurationS = src.pulseDurationS;
  dst.pulseStartH = src.pulseStartH;
  dst.pulseStartVelS = src.pulseStartVelS;
  dst.pulseStartVelU = src.pulseStartVelU;
  dst.pulseStartVelH = src.pulseStartVelH;
  dst.flareDurationS = src.flareDurationS;
  dst.flareStartTs0 = src.flareStartTs0;
  dst.flareStartS = src.flareStartS;
  dst.flareStartU = src.flareStartU;
  dst.flareStartH = src.flareStartH;
  dst.flareRemS = src.flareRemS;
  dst.flareRemU = src.flareRemU;
  dst.flareRemH = src.flareRemH;
  dst.flareInitDsDt = src.flareInitDsDt;
  dst.flareInitVelU = src.flareInitVelU;
  dst.flareInitVelH = src.flareInitVelH;
  return dst;
}

function cloneChordState(src: Readonly<ChordDriveState>): ChordDriveState {
  const srcPos = isPlainObject(src.pos) ? src.pos : undefined;
  return {
    phase: src.phase,
    plan: src.plan,
    pos: {
      ts0: srcPos ? srcPos.ts0 : 0,
      s: srcPos ? srcPos.s : 0,
      u: srcPos ? srcPos.u : 0,
      h: srcPos ? srcPos.h : 0,
    },
    velS: src.velS,
    velU: src.velU,
    velH: src.velH,
    phaseElapsedS: src.phaseElapsedS,
    coastElapsedS: src.coastElapsedS,
    coastTotalS: src.coastTotalS,
    coastStopS: src.coastStopS,
    etaS: src.etaS,
    altAglM: src.altAglM,
    airDensity: src.airDensity,
    effectiveG: src.effectiveG,
    targetGroundH: src.targetGroundH,
    discontinuity: src.discontinuity,
    pulseDurationS: src.pulseDurationS,
    pulseStartH: src.pulseStartH,
    pulseStartVelS: src.pulseStartVelS,
    pulseStartVelU: src.pulseStartVelU,
    pulseStartVelH: src.pulseStartVelH,
    flareDurationS: src.flareDurationS,
    flareStartTs0: src.flareStartTs0,
    flareStartS: src.flareStartS,
    flareStartU: src.flareStartU,
    flareStartH: src.flareStartH,
    flareRemS: src.flareRemS,
    flareRemU: src.flareRemU,
    flareRemH: src.flareRemH,
    flareInitDsDt: src.flareInitDsDt,
    flareInitVelU: src.flareInitVelU,
    flareInitVelH: src.flareInitVelH,
  };
}

function sanitiseChordState(state: ChordDriveState, circumferenceM: number): void {
  if (!isPlainObject(state.pos)) {
    state.pos = { ts0: 0, s: 0, u: 0, h: 0 };
  }
  sanitisePos(state.pos);
  state.velS = finiteOr(state.velS, 0);
  state.velU = finiteOr(state.velU, 0);
  state.velH = finiteOr(state.velH, 0);
  state.phaseElapsedS = Math.max(0, finiteOr(state.phaseElapsedS, 0));
  state.coastElapsedS = Math.max(0, finiteOr(state.coastElapsedS, 0));
  state.coastTotalS = Math.max(0, finiteOr(state.coastTotalS, 0));
  state.coastStopS = Math.max(0, finiteOr(state.coastStopS, 0));
  state.etaS = Math.max(0, finiteOr(state.etaS, 0));
  state.targetGroundH = finiteOr(state.targetGroundH, 0);
  state.pulseDurationS = Math.max(0, finiteOr(state.pulseDurationS, 0));
  state.pulseStartH = finiteOr(state.pulseStartH, state.pos.h);
  state.pulseStartVelS = finiteOr(state.pulseStartVelS, 0);
  state.pulseStartVelU = finiteOr(state.pulseStartVelU, 0);
  state.pulseStartVelH = finiteOr(state.pulseStartVelH, 0);
  state.flareDurationS = Math.max(0, finiteOr(state.flareDurationS, 0));
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    wrapPos(state.pos, circumferenceM);
  }
}

function computeFlareTiming(coastTotalS: number): { coastStopS: number; flareDurationS: number } {
  const safeT = Math.max(1, coastTotalS);
  const flareFraction = Math.min(MAX_FLARE_COAST_FRACTION, TARGET_FLARE_COAST_LEAD_S / safeT);
  const coastStopS = safeT * (1 - flareFraction);
  const flareDurationS = Math.max(MIN_FLARE_DURATION_S, 2 * (safeT - coastStopS));
  return { coastStopS, flareDurationS };
}

function resolveGroundH(pos: Readonly<RingPos>, fallbackH: number, ground?: Ground | null): number {
  if (ground && typeof ground.heightAt === 'function') {
    const sampled = ground.heightAt(pos.ts0, pos.s, pos.u);
    if (Number.isFinite(sampled)) return sampled;
  }
  return fallbackH;
}

function updateChordTelemetry(
  state: ChordDriveState,
  ring: RingSpec,
  omega: number,
  ground?: Ground | null,
): void {
  const groundH = resolveGroundH(state.pos, state.targetGroundH, ground);
  state.altAglM = Math.max(0, state.pos.h - groundH);
  state.airDensity = airDensityAt(ring, state.pos.h);
  const rot = rotatingFrameAccel(
    ring.radiusM,
    omega,
    state.pos.h,
    state.velS,
    state.velH,
    scratchRot,
  );
  const effG = -rot.aH / STANDARD_GRAVITY_MPS2;
  state.effectiveG = effG === 0 ? 0 : effG;

  if (state.phase === 'pulse-climb') {
    const pulseRem = Math.max(0, state.pulseDurationS - state.phaseElapsedS);
    state.etaS = pulseRem + state.coastStopS + state.flareDurationS;
  } else if (state.phase === 'ballistic-coast') {
    const coastRem = Math.max(0, state.coastStopS - state.coastElapsedS);
    state.etaS = coastRem + state.flareDurationS;
  } else if (state.phase === 'reentry-flare') {
    state.etaS = Math.max(0, state.flareDurationS - state.phaseElapsedS);
  } else {
    state.etaS = 0;
  }
  state.discontinuity = false;
}

/** Creates a fresh idle `ChordDriveState` anchored at `pos`. */
export function createChordDriveState(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  targetGroundH = 0,
): ChordDriveState {
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 64;
  const p: RingPos = isPlainObject(pos)
    ? { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h }
    : { ts0: 0, s: 0, u: 0, h: 0 };
  sanitisePos(p);
  wrapPos(p, safeC);
  const safeGround = finiteOr(targetGroundH, 0);
  return {
    phase: 'idle',
    plan: null,
    pos: p,
    velS: 0,
    velU: 0,
    velH: 0,
    phaseElapsedS: 0,
    coastElapsedS: 0,
    coastTotalS: 0,
    coastStopS: 0,
    etaS: 0,
    altAglM: Math.max(0, p.h - safeGround),
    airDensity: 0,
    effectiveG: 1,
    targetGroundH: safeGround,
    discontinuity: false,
    pulseDurationS: 0,
    pulseStartH: p.h,
    pulseStartVelS: 0,
    pulseStartVelU: 0,
    pulseStartVelH: 0,
    flareDurationS: 0,
    flareStartTs0: p.ts0,
    flareStartS: p.s,
    flareStartU: p.u,
    flareStartH: p.h,
    flareRemS: 0,
    flareRemU: 0,
    flareRemH: 0,
    flareInitDsDt: 0,
    flareInitVelU: 0,
    flareInitVelH: 0,
  };
}

/**
 * Engages a validated `ChordHopPlan` on `state`.
 *
 * Enters `ballistic-coast` immediately when the craft is already positioned and velocity-matched
 * at the vacuum release point, otherwise runs a smooth `pulse-climb` burn into ballistic coast.
 */
export function engageChordDrive(
  ring: RingSpec,
  state: ChordDriveState,
  plan: ChordHopPlan,
  targetGroundH = plan?.targetPos?.h ?? 0,
): ChordDriveState {
  if (!isPlainObject(state)) {
    return createChordDriveState({ ts0: 0, s: 0, u: 0, h: 0 }, 64, 0);
  }
  if (!isValidChordRing(ring) || !isValidChordPlan(plan)) {
    obs.event('chord-drive.engage', {
      valid: false,
      reason: isPlainObject(plan) && plan.rejectReason ? plan.rejectReason : 'invalid-ring',
    });
    state.phase = 'idle';
    state.plan = null;
    state.etaS = 0;
    state.discontinuity = false;
    return state;
  }

  sanitiseChordState(state, ring.circumferenceM);
  const safeGround = finiteOr(targetGroundH, finiteOr(plan.targetPos.h, 0));
  state.plan = plan;
  state.targetGroundH = safeGround;
  state.phaseElapsedS = 0;
  state.coastElapsedS = 0;
  state.coastTotalS = plan.flightTimeS;

  const timing = computeFlareTiming(plan.flightTimeS);
  state.coastStopS = timing.coastStopS;
  state.flareDurationS = timing.flareDurationS;

  const posDeltaM = Math.hypot(
    deltaPosS(state.pos, plan.launchPos, ring.circumferenceM),
    state.pos.u - plan.launchPos.u,
  );
  const velDeltaMps = Math.hypot(
    state.velS - plan.launchVelS,
    state.velU - plan.launchVelU,
    state.velH - plan.launchVelH,
  );
  const alreadyInjected = state.pos.h >= plan.launchPos.h - 1 && posDeltaM <= 1 && velDeltaMps <= 1;

  if (alreadyInjected) {
    state.phase = 'ballistic-coast';
    state.pulseDurationS = 0;
  } else {
    const climbNeededM = Math.max(0, plan.launchPos.h - state.pos.h);
    state.phase = 'pulse-climb';
    state.pulseDurationS = Math.min(6, CHORD_PULSE_CLIMB_S + climbNeededM / 2_500);
    state.pulseStartH = state.pos.h;
    state.pulseStartVelS = state.velS;
    state.pulseStartVelU = state.velU;
    state.pulseStartVelH = state.velH;
  }

  const omega = ringOmegaRadS(ring);
  updateChordTelemetry(state, ring, omega);
  obs.event('chord-drive.engage', {
    valid: true,
    phase: state.phase,
    flightTimeS: plan.flightTimeS,
    apexAltM: plan.apexAltM,
    minEffectiveG: plan.minEffectiveG,
  });
  return state;
}

/**
 * Cleanly aborts an active chord drive hop at any tick, returning the craft to manual ship control
 * while preserving finite position and momentum with zero discontinuity.
 */
export function abortChordDrive(
  state: Readonly<ChordDriveState>,
  out?: ChordDriveState,
): ChordDriveState {
  if (!isPlainObject(state)) {
    return isPlainObject(out) ? out : createChordDriveState({ ts0: 0, s: 0, u: 0, h: 0 }, 64, 0);
  }
  const dst = isPlainObject(out) ? copyChordState(state, out) : cloneChordState(state);
  const prevPhase = dst.phase;
  if (
    prevPhase === 'pulse-climb' ||
    prevPhase === 'ballistic-coast' ||
    prevPhase === 'reentry-flare'
  ) {
    dst.phase = 'aborted';
    dst.plan = null;
    dst.etaS = 0;
    dst.discontinuity = false;
    obs.event('chord-drive.abort', { fromPhase: prevPhase });
  }
  return dst;
}

/**
 * Copies the current `ChordDriveState` kinematics seamlessly back into a `CraftState` (`ship` tier)
 * on arrival handoff or mid-flight emergency abort.
 */
export function applyChordDriveToCraft(
  chord: Readonly<ChordDriveState>,
  craft: CraftState,
  ring: RingSpec,
): CraftState {
  if (!isPlainObject(craft) || !isPlainObject(craft.pos)) return craft;
  const chordPos = isPlainObject(chord) && isPlainObject(chord.pos) ? chord.pos : undefined;
  craft.tier = 'ship';
  craft.mounted = true;
  craft.grounded = false;
  craft.pos.ts0 = chordPos ? finiteOr(chordPos.ts0, 0) : 0;
  craft.pos.s = chordPos ? finiteOr(chordPos.s, 0) : 0;
  craft.pos.u = chordPos ? finiteOr(chordPos.u, 0) : 0;
  craft.pos.h = chordPos ? finiteOr(chordPos.h, 0) : 0;
  if (isValidChordRing(ring)) {
    wrapPos(craft.pos, ring.circumferenceM);
  }
  craft.velS = isPlainObject(chord) ? finiteOr(chord.velS, 0) : 0;
  craft.velU = isPlainObject(chord) ? finiteOr(chord.velU, 0) : 0;
  craft.velH = isPlainObject(chord) ? finiteOr(chord.velH, 0) : 0;
  craft.rollRad = 0;
  craft.altAglM = isPlainObject(chord) ? Math.max(0, finiteOr(chord.altAglM, 0)) : 0;
  craft.airDensity = isPlainObject(chord) ? Math.max(0, finiteOr(chord.airDensity, 0)) : 0;
  craft.effectiveG = isPlainObject(chord) ? Math.max(0, finiteOr(chord.effectiveG, 1)) : 1;
  craft.discontinuity = false;
  return craft;
}

function enterReentryFlare(
  dst: ChordDriveState,
  plan: ChordHopPlan,
  R: number,
  C: number,
  handoffH: number,
): void {
  dst.flareStartTs0 = dst.pos.ts0;
  dst.flareStartS = dst.pos.s;
  dst.flareStartU = dst.pos.u;
  dst.flareStartH = dst.pos.h;
  dst.flareRemS = deltaPosS(dst.pos, plan.targetPos, C);
  dst.flareRemU = plan.targetPos.u - dst.pos.u;
  dst.flareRemH = handoffH - dst.pos.h;
  const rEffEntry = Math.max(MIN_AXIS_CLEARANCE_M, R - dst.pos.h);
  dst.flareInitDsDt = (R / rEffEntry) * dst.velS;
  dst.flareInitVelU = dst.velU;
  dst.flareInitVelH = dst.velH;
  dst.phase = 'reentry-flare';
  dst.phaseElapsedS = 0;
  obs.event('chord-drive.phase', { to: 'reentry-flare' });
}

function stepPulseClimb(
  dst: ChordDriveState,
  plan: ChordHopPlan,
  R: number,
  C: number,
  omega: number,
  airTopM: number,
  maxSafeAltM: number,
  maxU: number,
  handoffH: number,
  remDt: number,
): number {
  const phaseRem = Math.max(0, dst.pulseDurationS - dst.phaseElapsedS);
  const dt = Math.min(remDt, phaseRem);
  const releaseAltM = Math.min(maxSafeAltM, Math.max(dst.pulseStartH, plan.launchPos.h));
  const coastEndAltM = Math.min(maxSafeAltM, Math.max(plan.targetPos.h, airTopM));

  const dsRem = deltaPosS(dst.pos, plan.targetPos, C);
  const duRem = plan.targetPos.u - dst.pos.u;
  let activeCoastS = plan.flightTimeS;
  if (plan.minEffectiveG < 1e-4 && dsRem < 0 && omega > 0) {
    const tZeroG = -dsRem / (omega * R);
    if (tZeroG > 2) activeCoastS = tZeroG;
  }

  solveBallisticChord(
    R,
    omega,
    dsRem,
    duRem,
    releaseAltM,
    coastEndAltM,
    activeCoastS,
    scratchSolve,
  );

  dst.phaseElapsedS += dt;
  const p = dst.pulseDurationS > 0 ? Math.min(1, dst.phaseElapsedS / dst.pulseDurationS) : 1;
  const blend = p * p * (3 - 2 * p);

  const prevVS = dst.velS;
  const prevVU = dst.velU;
  const nextVS = dst.pulseStartVelS + (scratchSolve.velS - dst.pulseStartVelS) * blend;
  const nextVU = dst.pulseStartVelU + (scratchSolve.velU - dst.pulseStartVelU) * blend;
  const nextVH = dst.pulseStartVelH + (scratchSolve.velH - dst.pulseStartVelH) * blend;

  const rEff = Math.max(MIN_AXIS_CLEARANCE_M, R - dst.pos.h);
  dst.pos.s += (R / rEff) * (0.5 * (prevVS + nextVS)) * dt;
  dst.pos.u = Math.max(-maxU, Math.min(maxU, dst.pos.u + 0.5 * (prevVU + nextVU) * dt));
  const targetH = dst.pulseStartH + (releaseAltM - dst.pulseStartH) * blend;
  dst.pos.h = Math.min(maxSafeAltM, Math.max(handoffH, targetH));
  wrapPos(dst.pos, C);

  dst.velS = nextVS;
  dst.velU = nextVU;
  dst.velH = nextVH;

  if (p >= 1) {
    // Re-solve exact ballistic injection velocity from the actual coast-entry position.
    const exitDs = deltaPosS(dst.pos, plan.targetPos, C);
    const exitDu = plan.targetPos.u - dst.pos.u;
    let finalCoastS = plan.flightTimeS;
    if (plan.minEffectiveG < 1e-4 && exitDs < 0 && omega > 0) {
      const tZG = -exitDs / (omega * R);
      if (tZG > 2) finalCoastS = tZG;
    }
    solveBallisticChord(
      R,
      omega,
      exitDs,
      exitDu,
      dst.pos.h,
      coastEndAltM,
      finalCoastS,
      scratchSolve,
    );
    dst.velS = scratchSolve.velS;
    dst.velU = scratchSolve.velU;
    dst.velH = scratchSolve.velH;
    dst.coastElapsedS = 0;
    dst.coastTotalS = finalCoastS;
    const timing = computeFlareTiming(finalCoastS);
    dst.coastStopS = timing.coastStopS;
    dst.flareDurationS = timing.flareDurationS;
    dst.phase = 'ballistic-coast';
    dst.phaseElapsedS = 0;
    obs.event('chord-drive.phase', { to: 'ballistic-coast' });
  }

  return remDt - dt;
}

function stepBallisticCoast(
  dst: ChordDriveState,
  plan: ChordHopPlan,
  R: number,
  C: number,
  omega: number,
  maxSafeAltM: number,
  maxU: number,
  handoffH: number,
  remDt: number,
): number {
  const coastRem = Math.max(0, dst.coastStopS - dst.coastElapsedS);
  const dt = Math.min(remDt, coastRem);

  if (dt > 0) {
    const rEff0 = Math.max(MIN_AXIS_CLEARANCE_M, R - dst.pos.h);
    let steps = Math.max(1, Math.ceil(dt / MAX_COAST_SUBSTEP_DT_S));
    const arcSteps = Math.ceil((Math.abs(dst.velS) * dt) / (rEff0 * MAX_COAST_SUBSTEP_RAD));
    if (arcSteps > steps) steps = arcSteps;
    if (steps > MAX_COAST_SUBSTEPS) steps = MAX_COAST_SUBSTEPS;

    const hDt = dt / steps;
    const kernel = steps > 1 ? getChordWasmKernel() : null;
    const tilesAround = C / TILE_BASE_M;
    if (
      kernel &&
      Number.isFinite(R) &&
      R > 0 &&
      Number.isFinite(omega) &&
      Number.isFinite(tilesAround) &&
      tilesAround > 0 &&
      Number.isFinite(dst.pos.ts0) &&
      Number.isFinite(dst.pos.s) &&
      Number.isFinite(dst.pos.u) &&
      Number.isFinite(dst.pos.h) &&
      Number.isFinite(dst.velS) &&
      Number.isFinite(dst.velU) &&
      Number.isFinite(dst.velH)
    ) {
      wrapPos(dst.pos, C);
      const f = kernel.memF64;
      f[0] = R;
      f[1] = omega;
      f[2] = hDt;
      f[3] = maxSafeAltM;
      f[4] = maxU;
      f[5] = handoffH;
      f[6] = tilesAround;
      f[7] = dst.pos.ts0;
      f[8] = dst.pos.s;
      f[9] = dst.pos.u;
      f[10] = dst.pos.h;
      f[11] = dst.velS;
      f[12] = dst.velU;
      f[13] = dst.velH;
      kernel.stepCoast(steps);
      dst.pos.ts0 = finiteOr(f[7] as number, dst.pos.ts0);
      dst.pos.s = finiteOr(f[8] as number, dst.pos.s);
      dst.pos.u = finiteOr(f[9] as number, dst.pos.u);
      dst.pos.h = finiteOr(f[10] as number, dst.pos.h);
      dst.velS = finiteOr(f[11] as number, dst.velS);
      dst.velH = finiteOr(f[13] as number, dst.velH);
    } else {
      const halfDt = 0.5 * hDt;

      for (let i = 0; i < steps; i++) {
        const h0 = dst.pos.h;
        const vS0 = dst.velS;
        const vU0 = dst.velU;
        const vH0 = dst.velH;

        rotatingFrameAccel(R, omega, h0, vS0, vH0, scratchA1);

        const midVS = vS0 + scratchA1.aS * halfDt;
        const midVU = vU0 + scratchA1.aU * halfDt;
        const midVH = vH0 + scratchA1.aH * halfDt;
        const midH = Math.min(maxSafeAltM, Math.max(handoffH, h0 + vH0 * halfDt));

        rotatingFrameAccel(R, omega, midH, midVS, midVH, scratchA2);

        const rEffMid = Math.max(MIN_AXIS_CLEARANCE_M, R - midH);
        dst.pos.s += (R / rEffMid) * midVS * hDt;
        dst.pos.u = Math.max(-maxU, Math.min(maxU, dst.pos.u + midVU * hDt));
        const nextH = h0 + midVH * hDt;
        if (nextH > maxSafeAltM) {
          dst.pos.h = maxSafeAltM;
          dst.velH = Math.min(0, vH0 + scratchA2.aH * hDt);
        } else if (nextH < handoffH) {
          dst.pos.h = handoffH;
          dst.velH = Math.max(0, vH0 + scratchA2.aH * hDt);
        } else {
          dst.pos.h = nextH;
          dst.velH = vH0 + scratchA2.aH * hDt;
        }
        wrapPos(dst.pos, C);

        dst.velS = vS0 + scratchA2.aS * hDt;
        dst.velU = vU0 + scratchA2.aU * hDt;
      }
    }

    dst.coastElapsedS += dt;
    dst.phaseElapsedS += dt;
  }

  if (dst.coastElapsedS >= dst.coastStopS - 1e-12) {
    enterReentryFlare(dst, plan, R, C, handoffH);
  }

  return remDt - dt;
}

function stepReentryFlare(
  dst: ChordDriveState,
  plan: ChordHopPlan,
  R: number,
  C: number,
  maxSafeAltM: number,
  maxU: number,
  handoffH: number,
  remDt: number,
): number {
  const flareDurationS = Math.max(1e-3, dst.flareDurationS);
  const flareRem = Math.max(0, flareDurationS - dst.phaseElapsedS);
  const dt = Math.min(remDt, flareRem);

  dst.phaseElapsedS += dt;
  const tau = Math.min(1, dst.phaseElapsedS / flareDurationS);

  if (tau >= 1) {
    dst.pos.ts0 = plan.targetPos.ts0;
    dst.pos.s = plan.targetPos.s;
    dst.pos.u = Math.max(-maxU, Math.min(maxU, plan.targetPos.u));
    dst.pos.h = Math.min(maxSafeAltM, handoffH);
    wrapPos(dst.pos, C);
    dst.velS = 0;
    dst.velU = 0;
    dst.velH = 0;
    dst.phase = 'handoff';
    dst.phaseElapsedS = 0;
    dst.etaS = 0;
    obs.event('chord-drive.phase', { to: 'handoff' });
    return 0;
  }

  // Exact C1-continuous cubic Hermite entry-braking flare from flareStart -> targetPos (vel = 0).
  const tau2 = tau * tau;
  const tau3 = tau2 * tau;
  const h01 = 3 * tau2 - 2 * tau3;
  const h10 = tau - 2 * tau2 + tau3;
  const dh01 = 6 * tau * (1 - tau);
  const dh10 = 1 - 4 * tau + 3 * tau2;

  const ds = h01 * dst.flareRemS + h10 * (dst.flareInitDsDt * flareDurationS);
  const dsDt = (dh01 * dst.flareRemS) / flareDurationS + dh10 * dst.flareInitDsDt;

  const du = h01 * dst.flareRemU + h10 * (dst.flareInitVelU * flareDurationS);
  const velU = (dh01 * dst.flareRemU) / flareDurationS + dh10 * dst.flareInitVelU;

  const dh = h01 * dst.flareRemH + h10 * (dst.flareInitVelH * flareDurationS);
  let velH = (dh01 * dst.flareRemH) / flareDurationS + dh10 * dst.flareInitVelH;

  let nextH = dst.flareStartH + dh;
  if (nextH < handoffH) {
    nextH = handoffH;
    velH = Math.max(0, velH);
  } else if (nextH > maxSafeAltM) {
    nextH = maxSafeAltM;
    velH = Math.min(0, velH);
  }

  scratchAnchor.ts0 = dst.flareStartTs0;
  scratchAnchor.s = dst.flareStartS;
  scratchAnchor.u = dst.flareStartU;
  scratchAnchor.h = dst.flareStartH;

  const nextU = Math.max(-maxU, Math.min(maxU, dst.flareStartU + du));
  offsetPosSInPlace(scratchAnchor, ds, nextU, nextH, C, dst.pos);

  const rEff = Math.max(MIN_AXIS_CLEARANCE_M, R - dst.pos.h);
  dst.velS = (rEff / R) * dsDt;
  dst.velU = velU;
  dst.velH = velH;

  return remDt - dt;
}

/**
 * Advances the Tier 4 Sub-Orbital Pulse / Chord Drive state machine by `dtS` seconds.
 *
 * Uses exact float64 `rotatingFrameAccel` RK2 midpoint integration during `ballistic-coast`,
 * automatic C1-continuous atmosphere re-entry flare to `altAglM >= 150 m`, finite guards on all
 * inputs, and zero heap allocations when `out` (such as `state` itself) is provided.
 */
export function stepChordDrive(
  ring: RingSpec,
  state: Readonly<ChordDriveState>,
  controls: Readonly<CraftControls>,
  dtS: number,
  out?: ChordDriveState,
  ground?: Ground | null,
): ChordDriveState {
  if (!isPlainObject(state)) {
    return isPlainObject(out) ? out : createChordDriveState({ ts0: 0, s: 0, u: 0, h: 0 }, 64, 0);
  }
  const dst = isPlainObject(out) ? copyChordState(state, out) : cloneChordState(state);

  if (!isValidChordRing(ring)) {
    sanitiseChordState(dst, 64);
    dst.etaS = 0;
    dst.discontinuity = false;
    return dst;
  }

  const R = ring.radiusM;
  const C = ring.circumferenceM;
  const omega = ringOmegaRadS(ring);
  sanitiseChordState(dst, C);

  // Emergency abort via descend + boostPressed at any active tick.
  const isActive =
    dst.phase === 'pulse-climb' || dst.phase === 'ballistic-coast' || dst.phase === 'reentry-flare';
  if (isActive && controls?.descend && controls?.boostPressed) {
    abortChordDrive(dst, dst);
    updateChordTelemetry(dst, ring, omega, ground);
    return dst;
  }

  if (!isActive || !isValidChordPlan(dst.plan)) {
    dst.etaS = 0;
    updateChordTelemetry(dst, ring, omega, ground);
    return dst;
  }

  if (!Number.isFinite(dtS) || dtS <= 0) {
    updateChordTelemetry(dst, ring, omega, ground);
    return dst;
  }

  const plan = dst.plan;
  const airTopM = craftAirThicknessM(ring);
  const maxSafeAltM = Math.max(0, R - MIN_AXIS_CLEARANCE_M);
  const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
  const targetGroundH = resolveGroundH(plan.targetPos, dst.targetGroundH, ground);
  const handoffH = Math.min(
    maxSafeAltM,
    Math.max(plan.targetPos.h, targetGroundH + CHORD_REENTRY_HANDOFF_AGL_M),
  );

  let remDt = Math.min(dtS, MAX_STEP_DT_S);
  let transitions = 0;
  while (remDt > 1e-12 && transitions < 4) {
    transitions++;
    if (dst.phase === 'pulse-climb') {
      remDt = stepPulseClimb(dst, plan, R, C, omega, airTopM, maxSafeAltM, maxU, handoffH, remDt);
    } else if (dst.phase === 'ballistic-coast') {
      remDt = stepBallisticCoast(dst, plan, R, C, omega, maxSafeAltM, maxU, handoffH, remDt);
    } else if (dst.phase === 'reentry-flare') {
      remDt = stepReentryFlare(dst, plan, R, C, maxSafeAltM, maxU, handoffH, remDt);
    } else {
      break;
    }
  }

  updateChordTelemetry(dst, ring, omega, ground);
  return dst;
}
