// Pure-TypeScript reference RK2 craft step and trajectory steppers.
import type { Ground, RingSpec, Water } from '@arcward/core';
import { clampPitch } from '../../core/look.ts';
import { craftAxisClearanceM, ringGravityMps2, ringOmegaRadS } from '../physics.ts';
import { DEFAULT_CRAFT_TUNING, MIN_AXIS_CLEARANCE_M, RIM_MARGIN_M } from '../tuning.ts';
import type { CraftControls, CraftState } from '../types.ts';
import { stepMountedCraft } from './mounted.ts';
import {
  type CraftTuning,
  canStep,
  clampFinite,
  getAux,
  isCraftTier,
  MAX_CRAFT_STEP_DT_S,
  MAX_CRAFT_TRAJECTORY_TICKS,
  safeControls,
  sanitiseState,
  tuningFor,
  updateTelemetry,
} from './shared.ts';
import { stepSuitCraft } from './suit.ts';

/** Pure-TypeScript reference RK2 craft integrator (used directly when ground/water callbacks or WASM fallback apply). */
export function stepCraftTs(
  state: CraftState,
  ring: RingSpec,
  ground: Ground | null,
  water: Water | null,
  rawControls: Readonly<CraftControls>,
  rawDtS: number,
  rawTuning: CraftTuning = DEFAULT_CRAFT_TUNING,
): CraftState {
  if (!Number.isFinite(rawDtS) || rawDtS <= 0 || !canStep(state, ring)) return state;
  const dtS = Math.min(rawDtS, MAX_CRAFT_STEP_DT_S);
  const controls = safeControls(rawControls);
  // A corrupted tier (or a prototype key such as 'toString') steps as 'none'.
  if (!isCraftTier(state.tier)) state.tier = 'none';
  const R = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : MIN_AXIS_CLEARANCE_M;
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 64;
  const W = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM : 0;
  const maxU = W > 2 * RIM_MARGIN_M ? W * 0.5 - RIM_MARGIN_M : 0;
  const axisClearanceM = craftAxisClearanceM(ring);
  const maxH = Math.max(0, R - axisClearanceM);
  const omega = ringOmegaRadS(ring);
  const gMps2 = ringGravityMps2(ring);
  const vSpin = omega * R;

  sanitiseState(state, C);

  const fwd = clampFinite(controls?.forward ?? 0, -1, 1);
  const str = clampFinite(controls?.strafe ?? 0, -1, 1);
  const ascend = Boolean(controls?.ascend);
  const descend = Boolean(controls?.descend);
  const boostHeld = Boolean(controls?.boost);
  const boostPressed = Boolean(controls?.boostPressed);
  const yaw = Number.isFinite(controls?.yaw) ? controls.yaw : 0;
  const pitch = Number.isFinite(controls?.pitch) ? clampPitch(controls.pitch) : 0;
  const reducedMotion = Boolean(controls?.reducedMotion);

  const prevVelS = state.velS;
  const prevVelU = state.velU;
  const prevVelH = state.velH;
  state.discontinuity = false;

  if (state.tier === 'none') {
    state.mounted = false;
    state.boostActive = false;
    state.rollRad = 0;
    updateTelemetry(state, ring, omega, ground, water, 0, 0);
    return state;
  }

  const params = tuningFor(rawTuning, state.tier)[state.tier];
  const aux = getAux(state);

  if (state.tier === 'suit') {
    return stepSuitCraft(
      state,
      ring,
      ground,
      water,
      dtS,
      fwd,
      str,
      ascend,
      boostPressed,
      yaw,
      params,
      aux,
      R,
      C,
      omega,
      maxH,
      maxU,
      axisClearanceM,
      prevVelS,
      prevVelU,
      prevVelH,
    );
  }

  return stepMountedCraft(
    state,
    ring,
    ground,
    water,
    dtS,
    fwd,
    str,
    ascend,
    descend,
    boostHeld,
    boostPressed,
    yaw,
    pitch,
    reducedMotion,
    params,
    aux,
    R,
    C,
    omega,
    gMps2,
    vSpin,
    maxH,
    maxU,
    axisClearanceM,
    prevVelS,
    prevVelU,
    prevVelH,
  );
}

/** Pure-TypeScript reference trajectory stepper (steps `ticks` consecutive fixed-dt steps). */
export function stepCraftTrajectoryTs(
  state: CraftState,
  ring: RingSpec,
  controls: Readonly<CraftControls>,
  dtS: number,
  ticks: number,
  tuning: CraftTuning = DEFAULT_CRAFT_TUNING,
): CraftState {
  if (
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(ticks) ||
    ticks <= 0 ||
    !canStep(state, ring)
  ) {
    return state;
  }
  const count = Math.min(Math.floor(ticks), MAX_CRAFT_TRAJECTORY_TICKS);
  for (let i = 0; i < count; i++) {
    stepCraftTs(state, ring, null, null, controls, dtS, tuning);
  }
  return state;
}
