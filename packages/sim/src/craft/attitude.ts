// Independent vehicle attitude & bank-to-turn chase-target steering for mounted craft (#7184).
// Keeps Flycycle and Personal Ship steering like real banked flying vehicles with yaw/roll/pitch
// inertia rather than snapping instantaneously to raw camera mouse look. Zero per-tick allocations.
import { INPUT_BUTTONS } from '@arcward/core';
import { MAX_COMFORT_ROLL_RAD, REDUCED_MOTION_ROLL_SCALE } from './tuning.ts';
import type { CraftControls, CraftState, MountedCraftTier } from './types.ts';

const TWO_PI = 2 * Math.PI;

export interface CraftVehicleAttitude {
  /** Independent vehicle nose heading in radians (`0` = `+s`, `+pi/2` = `+u`). */
  headingYawRad: number;
  /** Independent vehicle nose pitch in radians (positive = nose up). */
  pitchRad: number;
  /** Full 3D vehicle bank roll angle in radians (positive = bank right). */
  bankRollRad: number;
  /** Smoothed heading angular velocity, rad/s. */
  yawRateRadS: number;
  /** True once initialised from mount / teleport view yaw. */
  initialized: boolean;
}

interface CraftAttitudeTuning {
  readonly maxBankRad: number;
  readonly reducedMaxBankRad: number;
  readonly maxPitchRad: number;
  readonly maxYawRateRadS: number;
  readonly bankGain: number;
  readonly bankTurnScale: number;
  readonly chaseYawGain: number;
  readonly strafeBankWeight: number;
  readonly carveYawRateRadS: number;
  readonly rollResponsePerS: number;
  readonly yawResponsePerS: number;
  readonly pitchResponsePerS: number;
}

const CRAFT_ATTITUDE_TUNING: Readonly<Record<MountedCraftTier, CraftAttitudeTuning>> =
  Object.freeze({
    flycycle: Object.freeze({
      maxBankRad: 0.68, // ~39° agile speeder-bike lean into turns
      reducedMaxBankRad: 0.28,
      maxPitchRad: 0.42, // ~24° nose pitch on climbs/dives & boost
      maxYawRateRadS: 2.55,
      bankGain: 1.45,
      bankTurnScale: 2.35,
      chaseYawGain: 3.1,
      strafeBankWeight: 0.85,
      carveYawRateRadS: 1.75,
      rollResponsePerS: 7.0,
      yawResponsePerS: 7.5,
      pitchResponsePerS: 5.5,
    }),
    ship: Object.freeze({
      maxBankRad: 1.02, // ~58° fighter-jet wing bank into sweeping turns
      reducedMaxBankRad: 0.36,
      maxPitchRad: 0.96, // ~55° climbs & dives
      maxYawRateRadS: 1.85,
      bankGain: 1.3,
      bankTurnScale: 1.45,
      chaseYawGain: 2.2,
      strafeBankWeight: 0.95,
      carveYawRateRadS: 1.4,
      rollResponsePerS: 4.8,
      yawResponsePerS: 5.0,
      pitchResponsePerS: 4.5,
    }),
  });

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapCraftAngle(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = (rad + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

export function createCraftVehicleAttitude(initialYawRad = 0): CraftVehicleAttitude {
  return {
    headingYawRad: Number.isFinite(initialYawRad) ? wrapCraftAngle(initialYawRad) : 0,
    pitchRad: 0,
    bankRollRad: 0,
    yawRateRadS: 0,
    initialized: false,
  };
}

export function resetCraftVehicleAttitude(att: CraftVehicleAttitude, yawRad = 0): void {
  att.headingYawRad = Number.isFinite(yawRad) ? wrapCraftAngle(yawRad) : 0;
  att.pitchRad = 0;
  att.bankRollRad = 0;
  att.yawRateRadS = 0;
  att.initialized = true;
}

/**
 * Advances independent vehicle heading, bank roll, and nose pitch toward the chase aim target
 * `(targetYawRad, targetPitchRad)` with coordinated bank-to-turn inertia and direct `A/D`
 * (`moveX`) bank/carve authority. Mutates `att` in-place (zero heap allocations).
 */
function stepCraftVehicleAttitude(
  att: CraftVehicleAttitude,
  tier: MountedCraftTier,
  targetYawRad: number,
  targetPitchRad: number,
  moveX: number,
  moveY: number,
  velS: number,
  velU: number,
  velH: number,
  boostActive: boolean,
  reducedMotion: boolean,
  dtS: number,
): CraftVehicleAttitude {
  const safeTargetYaw = Number.isFinite(targetYawRad) ? wrapCraftAngle(targetYawRad) : 0;
  const safeTargetPitch = Number.isFinite(targetPitchRad) ? clamp(targetPitchRad, -1.4, 1.4) : 0;
  if (!att.initialized) {
    resetCraftVehicleAttitude(att, safeTargetYaw);
  }
  if (!Number.isFinite(dtS) || dtS <= 0) return att;

  const safeDt = Math.min(dtS, 0.25);
  const cfg = CRAFT_ATTITUDE_TUNING[tier];
  const safeMoveX = Number.isFinite(moveX) ? clamp(moveX, -1, 1) : 0;
  const safeMoveY = Number.isFinite(moveY) ? clamp(moveY, -1, 1) : 0;
  const safeVS = Number.isFinite(velS) ? velS : 0;
  const safeVU = Number.isFinite(velU) ? velU : 0;
  const safeVH = Number.isFinite(velH) ? velH : 0;
  const horizSpeed = Math.hypot(safeVS, safeVU);

  const maxBank = reducedMotion ? cfg.reducedMaxBankRad : cfg.maxBankRad;
  const headingErr = wrapCraftAngle(safeTargetYaw - att.headingYawRad);

  // Speed factor lets the vehicle pivot smoothly at hover while banking dramatically at speed.
  const bankSpeedScale = clamp(horizSpeed / 12, 0.25, 1);
  const chaseBank = clamp(headingErr * cfg.bankGain, -maxBank, maxBank) * bankSpeedScale;
  const strafeBank = safeMoveX * maxBank * cfg.strafeBankWeight;
  const desiredBank = clamp(chaseBank + strafeBank, -maxBank, maxBank);

  const rollAlpha = 1 - Math.exp(-cfg.rollResponsePerS * safeDt);
  att.bankRollRad += (desiredBank - att.bankRollRad) * rollAlpha;
  if (Math.abs(att.bankRollRad) < 1e-4 && Math.abs(desiredBank) < 1e-4) att.bankRollRad = 0;

  // Coordinated bank-to-turn heading rate:
  // Banking drives the turn arc at cruise speed, blended with low-speed hover pivot authority
  // so steering toward the aim reticle always feels crisp yet physically curved.
  const bankTurn = Math.tan(clamp(att.bankRollRad, -1.08, 1.08)) * cfg.bankTurnScale;
  const chaseTurn = clamp(headingErr * cfg.chaseYawGain, -cfg.maxYawRateRadS, cfg.maxYawRateRadS);
  const carveTurn = safeMoveX * cfg.carveYawRateRadS * clamp(horizSpeed / 8, 0.35, 1);
  const cruiseBlend = clamp(horizSpeed / 18, 0, 1);
  const rawYawRate =
    chaseTurn * (1 - 0.52 * cruiseBlend) + bankTurn * (0.58 * cruiseBlend) + carveTurn * 0.45;
  const desiredYawRate = clamp(rawYawRate, -cfg.maxYawRateRadS, cfg.maxYawRateRadS);

  const yawAlpha = 1 - Math.exp(-cfg.yawResponsePerS * safeDt);
  att.yawRateRadS += (desiredYawRate - att.yawRateRadS) * yawAlpha;
  att.headingYawRad = wrapCraftAngle(att.headingYawRad + att.yawRateRadS * safeDt);

  // Pitch: Ship follows aim pitch blended with flight-path climb; Flycycle tracks terrain/climb
  // slope with subtle throttle crouch and boost flare.
  const flightPitch = Math.atan2(safeVH, Math.max(12, horizSpeed));
  let desiredPitch: number;
  if (tier === 'ship') {
    desiredPitch = clamp(
      safeTargetPitch * 0.72 + flightPitch * 0.28,
      -cfg.maxPitchRad,
      cfg.maxPitchRad,
    );
  } else {
    const accelPitch = boostActive ? 0.06 : -0.04 * safeMoveY;
    desiredPitch = clamp(
      flightPitch * 0.85 + safeTargetPitch * 0.18 + accelPitch,
      -cfg.maxPitchRad,
      cfg.maxPitchRad,
    );
  }
  const pitchAlpha = 1 - Math.exp(-cfg.pitchResponsePerS * safeDt);
  att.pitchRad += (desiredPitch - att.pitchRad) * pitchAlpha;
  if (Math.abs(att.pitchRad) < 1e-4 && Math.abs(desiredPitch) < 1e-4) att.pitchRad = 0;

  return att;
}

/**
 * Projects full 3D vehicle `bankRollRad` into the comfort-clamped camera/HUD `rollRad` channel
 * (`<= MAX_COMFORT_ROLL_RAD`, attenuated by `REDUCED_MOTION_ROLL_SCALE` when reducedMotion is on).
 */
export function comfortRollFromVehicleBank(
  bankRollRad: number,
  tier: MountedCraftTier,
  reducedMotion: boolean,
): number {
  if (!Number.isFinite(bankRollRad) || bankRollRad === 0) return 0;
  const cfg = CRAFT_ATTITUDE_TUNING[tier];
  const fullMax = reducedMotion ? cfg.reducedMaxBankRad : cfg.maxBankRad;
  const norm = fullMax > 1e-6 ? clamp(bankRollRad / fullMax, -1, 1) : 0;
  const cap = MAX_COMFORT_ROLL_RAD * (reducedMotion ? REDUCED_MOTION_ROLL_SCALE : 1);
  return norm * cap;
}

/**
 * Steps independent vehicle heading/pitch/bank attitude and fills `out` controls for `stepCraft`.
 */
export function applyMountedCraftControls(
  att: CraftVehicleAttitude,
  state: CraftState & { tier: MountedCraftTier },
  view: { readonly yaw: number; readonly pitch: number },
  cur: { readonly moveX: number; readonly moveY: number; readonly buttons: number },
  prevButtons: number,
  reducedMotion: boolean,
  dtS: number,
  out: CraftControls,
): void {
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 0.25) : 0;
  stepCraftVehicleAttitude(
    att,
    state.tier,
    view.yaw,
    view.pitch,
    cur.moveX,
    cur.moveY,
    state.velS,
    state.velU,
    state.velH,
    state.boostActive,
    reducedMotion,
    safeDt,
  );
  const boostHeld = (cur.buttons & INPUT_BUTTONS.run) !== 0;
  const prevBoostHeld = (prevButtons & INPUT_BUTTONS.run) !== 0;
  out.forward = cur.moveY;
  out.strafe = cur.moveX * 0.35;
  out.ascend = (cur.buttons & INPUT_BUTTONS.jump) !== 0;
  out.descend = (cur.buttons & INPUT_BUTTONS.crouch) !== 0;
  out.boost = boostHeld;
  out.boostPressed = boostHeld && !prevBoostHeld;
  out.yaw = att.headingYawRad;
  out.pitch = att.pitchRad;
  out.reducedMotion = reducedMotion;
}

/** Resets mounted craft kinematics and vehicle attitude after a ring switch or external teleport. */
export function resetMountedCraftOnTeleport(
  state: CraftState,
  att: CraftVehicleAttitude,
  viewPrev: { readonly ts0: number; readonly s: number; readonly u: number; readonly h: number },
  viewYaw: number,
  eyeOffsetM: number,
): void {
  state.pos.ts0 = viewPrev.ts0;
  state.pos.s = viewPrev.s;
  state.pos.u = viewPrev.u;
  state.pos.h = viewPrev.h - eyeOffsetM;
  state.velS = 0;
  state.velU = 0;
  state.velH = 0;
  state.rollRad = 0;
  state.boostActive = false;
  resetCraftVehicleAttitude(att, viewYaw);
}
