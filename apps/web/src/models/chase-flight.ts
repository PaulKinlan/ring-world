// Smooth 60–120 Hz 3rd-person chase-cam vehicle pose & 3D attitude solver for Flycycle & Ship (#7184).
// Decouples the 3D craft mesh from raw mouse look so the vehicle visibly banks into turns
// (±39° Flycycle / ±58° Ship), pitches into climbs/dives, swings naturally in the chase frame,
// pulls back subtly under boost, and holds its heading while Alt / right-drag free-look orbits it.
import type { CraftTelemetry, MountedCraftTier } from '@arcward/core';
import type { CraftCameraViewMode } from './craft-camera-view.ts';
import { CRAFT_MODEL_PLACEMENT } from './packer.ts';

const TWO_PI = 2 * Math.PI;

/** Fraction of craft bank roll coupled into chase camera roll (18% = cinematic without nausea). */
export const CHASE_CAMERA_ROLL_COUPLING = 0.18;

/** Pilot-eye placement in 1st-person cockpit view (`ship` hides opaque enclosed exterior shell). */
export const FIRST_PERSON_EYE_PLACEMENT: Readonly<
  Record<
    MountedCraftTier,
    { readonly forwardM: number; readonly upM: number; readonly hideExteriorMesh: boolean }
  >
> = Object.freeze({
  flycycle: Object.freeze({ forwardM: 0.38, upM: -1.42, hideExteriorMesh: false }),
  ship: Object.freeze({ forwardM: 0, upM: -1.8, hideExteriorMesh: true }),
});

interface ChaseFlightState {
  tier: MountedCraftTier | null;
  craftYawRad: number;
  craftPitchRad: number;
  craftRollRad: number;
  lateralSwingM: number;
  forwardPullM: number;
  prevCamYawRad: number;
  hasPrevCamYaw: boolean;
  initialized: boolean;
}

interface ChaseFlightFrame {
  readonly localOffsetM: readonly [number, number, number];
  readonly craftYawRad: number;
  readonly craftPitchRad: number;
  readonly craftRollRad: number;
  /** Subtle banking-coupled chase-camera roll (18% of craft roll; 0 under reducedMotion/freeLook). */
  readonly cameraRollRad: number;
  readonly yawOffsetRad: number;
  /** Signed angular lead of camera aim ahead of craft nose (`wrapAngle(camYaw - craftYaw)`). */
  readonly aimLeadYawRad: number;
  /** Signed pitch lead of camera aim relative to craft nose (`camPitch - craftPitch`). */
  readonly aimLeadPitchRad: number;
  /** Active camera view mode (`'chase'` or `'first-person'`). */
  readonly viewMode: CraftCameraViewMode;
  /** True when the opaque exterior hull should be hidden (1st-person enclosed ship cockpit). */
  readonly hideExteriorMesh: boolean;
}

interface ChaseTierSpec {
  readonly baseForwardM: number;
  readonly baseUpM: number;
  readonly yawOffsetRad: number;
  readonly maxBankRad: number;
  readonly reducedMaxBankRad: number;
  readonly maxPitchRad: number;
  readonly yawFollowPerS: number;
  readonly rollFollowPerS: number;
  readonly pitchFollowPerS: number;
  readonly maxLateralSwingM: number;
  readonly boostPullbackM: number;
}

const CHASE_SPECS: Readonly<Record<MountedCraftTier, ChaseTierSpec>> = Object.freeze({
  flycycle: Object.freeze({
    baseForwardM: CRAFT_MODEL_PLACEMENT.flycycle?.forwardM ?? 5.5,
    baseUpM: CRAFT_MODEL_PLACEMENT.flycycle?.upM ?? -1.6,
    yawOffsetRad: CRAFT_MODEL_PLACEMENT.flycycle?.yawOffsetRad ?? 0,
    maxBankRad: 0.68, // ~39° speeder-bike bank
    reducedMaxBankRad: 0.28,
    maxPitchRad: 0.42, // ~24° nose pitch
    yawFollowPerS: 4.8,
    rollFollowPerS: 8.0,
    pitchFollowPerS: 6.2,
    maxLateralSwingM: 1.05,
    boostPullbackM: 0.9,
  }),
  ship: Object.freeze({
    baseForwardM: CRAFT_MODEL_PLACEMENT.ship?.forwardM ?? 11.0,
    baseUpM: CRAFT_MODEL_PLACEMENT.ship?.upM ?? -2.8,
    yawOffsetRad: CRAFT_MODEL_PLACEMENT.ship?.yawOffsetRad ?? -Math.PI / 2,
    maxBankRad: 1.02, // ~58° fighter-jet bank
    reducedMaxBankRad: 0.36,
    maxPitchRad: 0.96, // ~55° climb/dive pitch
    yawFollowPerS: 3.4,
    rollFollowPerS: 5.5,
    pitchFollowPerS: 4.8,
    maxLateralSwingM: 2.1,
    boostPullbackM: 1.85,
  }),
});

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let a = (rad + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

export function createChaseFlightState(): ChaseFlightState {
  return {
    tier: null,
    craftYawRad: 0,
    craftPitchRad: 0,
    craftRollRad: 0,
    lateralSwingM: 0,
    forwardPullM: 0,
    prevCamYawRad: 0,
    hasPrevCamYaw: false,
    initialized: false,
  };
}

export function resetChaseFlightState(state: ChaseFlightState, yawRad = 0): void {
  state.tier = null;
  state.craftYawRad = Number.isFinite(yawRad) ? wrapAngleRad(yawRad) : 0;
  state.craftPitchRad = 0;
  state.craftRollRad = 0;
  state.lateralSwingM = 0;
  state.forwardPullM = 0;
  state.prevCamYawRad = state.craftYawRad;
  state.hasPrevCamYaw = false;
  state.initialized = false;
}

/**
 * Advances the 3D chase-cam vehicle pose by `dtS` seconds from live camera look `(camYawRad, camPitchRad)`
 * and latest `CraftTelemetry`. Works smoothly at 60–120 Hz even when telemetry arrives at 15–20 Hz.
 */
export function stepChaseFlightPose(
  state: ChaseFlightState,
  tier: MountedCraftTier,
  camYawRad: number,
  camPitchRad: number,
  telemetry: CraftTelemetry | null | undefined,
  dtS: number,
  freeLookActive = false,
  viewMode: CraftCameraViewMode = 'chase',
): ChaseFlightFrame {
  const spec = CHASE_SPECS[tier];
  const safeCamYaw = Number.isFinite(camYawRad) ? wrapAngleRad(camYawRad) : 0;
  const safeCamPitch = Number.isFinite(camPitchRad) ? clamp(camPitchRad, -1.45, 1.45) : 0;
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 0.1) : 1 / 60;

  if (!state.initialized || state.tier !== tier) {
    state.tier = tier;
    state.craftYawRad = safeCamYaw;
    state.craftPitchRad = 0;
    state.craftRollRad = 0;
    state.lateralSwingM = 0;
    state.forwardPullM = 0;
    state.prevCamYawRad = safeCamYaw;
    state.hasPrevCamYaw = true;
    state.initialized = true;
  }

  const velS = telemetry && Number.isFinite(telemetry.velS) ? telemetry.velS : 0;
  const velU = telemetry && Number.isFinite(telemetry.velU) ? telemetry.velU : 0;
  const velH = telemetry && Number.isFinite(telemetry.velH) ? telemetry.velH : 0;
  const horizSpeed = Math.hypot(velS, velU);
  const reducedMotion = Boolean(telemetry?.reducedMotion);
  const boostActive = Boolean(telemetry?.boostActive);
  const maxBank = reducedMotion ? spec.reducedMaxBankRad : spec.maxBankRad;

  // 1. Target heading: when moving, track real physics velocity heading (which carves banked arcs
  //    in `@arcward/sim`); at hover/slow speed, lag smoothly behind camera aim (unless free-looking).
  let targetYaw = state.craftYawRad;
  if (horizSpeed > 2.0) {
    const velYaw = Math.atan2(velU, velS);
    if (freeLookActive) {
      targetYaw = velYaw;
    } else {
      // Blend velocity vector (true flight path) with a slight lead toward camera aim so nose
      // leads turns dynamically like a real banked aircraft/speeder.
      const lead = clamp(wrapAngleRad(safeCamYaw - velYaw) * 0.25, -0.35, 0.35);
      targetYaw = wrapAngleRad(velYaw + lead);
    }
  } else if (!freeLookActive) {
    targetYaw = safeCamYaw;
  }

  const yawDelta = wrapAngleRad(targetYaw - state.craftYawRad);
  const yawAlpha = 1 - Math.exp(-spec.yawFollowPerS * safeDt);
  state.craftYawRad = wrapAngleRad(state.craftYawRad + yawDelta * yawAlpha);

  // 2. Full 3D bank roll: combine comfort-channel telemetry bank (scaled back up to full 3D visual
  //    wing bank) with live aim-lead & camera-sweep turn rate so banking begins instantaneously!
  const camYawRate =
    state.hasPrevCamYaw && !freeLookActive
      ? clamp(wrapAngleRad(safeCamYaw - state.prevCamYawRad) / safeDt, -5, 5)
      : 0;
  const aimLeadYaw = freeLookActive ? 0 : wrapAngleRad(safeCamYaw - state.craftYawRad);

  const simRoll = telemetry && Number.isFinite(telemetry.rollRad) ? telemetry.rollRad : 0;
  // Project comfort-clamped sim roll (<= 0.22 rad) up into full 3D visual bank envelope.
  const simComfortMax = 0.22 * (reducedMotion ? 0.35 : 1);
  const simBank3D =
    simComfortMax > 1e-6 ? clamp(simRoll / simComfortMax, -1, 1) * maxBank * 0.85 : 0;
  const speedRollScale = clamp(horizSpeed / 10, 0.3, 1);
  const turnBank3D = (aimLeadYaw * 1.35 + camYawRate * 0.22) * speedRollScale;
  const targetRoll = freeLookActive
    ? simBank3D
    : clamp(simBank3D * 0.55 + turnBank3D * 0.85, -maxBank, maxBank);

  const rollAlpha = 1 - Math.exp(-spec.rollFollowPerS * safeDt);
  state.craftRollRad += (targetRoll - state.craftRollRad) * rollAlpha;
  if (Math.abs(state.craftRollRad) < 1e-4 && Math.abs(targetRoll) < 1e-4) {
    state.craftRollRad = 0;
  }

  // 3. Real 3D nose pitch from climb/dive flight path + subtle boost flare / camera pitch blend.
  const flightPitch = Math.atan2(velH, Math.max(12, horizSpeed));
  const targetPitch =
    tier === 'ship'
      ? clamp(
          freeLookActive ? flightPitch : flightPitch * 0.6 + safeCamPitch * 0.45,
          -spec.maxPitchRad,
          spec.maxPitchRad,
        )
      : clamp(
          flightPitch * 0.82 +
            (freeLookActive ? 0 : safeCamPitch * 0.22) +
            (boostActive ? 0.06 : 0),
          -spec.maxPitchRad,
          spec.maxPitchRad,
        );
  const pitchAlpha = 1 - Math.exp(-spec.pitchFollowPerS * safeDt);
  state.craftPitchRad += (targetPitch - state.craftPitchRad) * pitchAlpha;
  if (Math.abs(state.craftPitchRad) < 1e-4 && Math.abs(targetPitch) < 1e-4) {
    state.craftPitchRad = 0;
  }

  const cameraRollRad =
    reducedMotion || freeLookActive
      ? 0
      : clamp(state.craftRollRad * CHASE_CAMERA_ROLL_COUPLING, -0.2, 0.2);

  if (viewMode === 'first-person') {
    const fp = FIRST_PERSON_EYE_PLACEMENT[tier];
    state.lateralSwingM = 0;
    state.forwardPullM = 0;
    state.prevCamYawRad = safeCamYaw;
    state.hasPrevCamYaw = true;

    if (fp.hideExteriorMesh) {
      return {
        localOffsetM: [0, 0, fp.upM],
        craftYawRad: safeCamYaw,
        craftPitchRad: state.craftPitchRad,
        craftRollRad: state.craftRollRad,
        cameraRollRad,
        yawOffsetRad: spec.yawOffsetRad,
        aimLeadYawRad: 0,
        aimLeadPitchRad: 0,
        viewMode,
        hideExteriorMesh: true,
      };
    }

    // Open Flycycle in 1st-person: anchor nose fairing & windscreen brow just ahead/below pilot eye
    // so the 3D cockpit console sits cleanly behind the glass with zero near-plane clipping.
    const anchorPitch = clamp(safeCamPitch, -0.65, 0.65);
    const cy = Math.cos(safeCamYaw);
    const sy = Math.sin(safeCamYaw);
    const cp = Math.cos(anchorPitch);
    const sp = Math.sin(anchorPitch);
    const fx = cp * cy;
    const fy = cp * sy;
    const fz = sp;
    const ux = -sp * cy;
    const uy = -sp * sy;
    const uz = cp;
    const localX = fx * fp.forwardM + ux * fp.upM;
    const localY = fy * fp.forwardM + uy * fp.upM;
    const localZ = fz * fp.forwardM + uz * fp.upM;

    return {
      localOffsetM: [localX, localY, localZ],
      craftYawRad: safeCamYaw,
      craftPitchRad: clamp(safeCamPitch * 0.35 + state.craftPitchRad * 0.25, -0.22, 0.22),
      craftRollRad: clamp(state.craftRollRad * 0.25, -0.18, 0.18),
      cameraRollRad,
      yawOffsetRad: spec.yawOffsetRad,
      aimLeadYawRad: 0,
      aimLeadPitchRad: 0,
      viewMode,
      hideExteriorMesh: false,
    };
  }

  // 4. Chase-camera spring swing & boost pullback:
  //    Banking right nudges the craft slightly left-of-center while leaning right (classic chase-cam
  //    arc feel) and boost extends the chase distance slightly for speed drama.
  const bankNorm = maxBank > 1e-6 ? clamp(state.craftRollRad / maxBank, -1, 1) : 0;
  const targetSwing = freeLookActive ? 0 : -bankNorm * spec.maxLateralSwingM;
  const swingAlpha = 1 - Math.exp(-5.0 * safeDt);
  state.lateralSwingM += (targetSwing - state.lateralSwingM) * swingAlpha;

  const targetPull = (boostActive ? spec.boostPullbackM : 0) + clamp(horizSpeed / 120, 0, 0.45);
  const pullAlpha = 1 - Math.exp(-3.5 * safeDt);
  state.forwardPullM += (targetPull - state.forwardPullM) * pullAlpha;

  // 5. True 3D camera-basis placement so pitching up/down keeps the craft framed in the lower-third.
  const anchorPitch = clamp(safeCamPitch, -0.82, 0.82);
  const cy = Math.cos(safeCamYaw);
  const sy = Math.sin(safeCamYaw);
  const cp = Math.cos(anchorPitch);
  const sp = Math.sin(anchorPitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const dist = spec.baseForwardM + state.forwardPullM;
  const upOffset = spec.baseUpM - Math.sin(state.craftPitchRad) * (tier === 'ship' ? 0.65 : 0.35);

  const localX = fx * dist + ux * upOffset + rx * state.lateralSwingM;
  const localY = fy * dist + uy * upOffset + ry * state.lateralSwingM;
  const localZ = fz * dist + uz * upOffset;

  state.prevCamYawRad = safeCamYaw;
  state.hasPrevCamYaw = true;

  return {
    localOffsetM: [localX, localY, localZ],
    craftYawRad: state.craftYawRad,
    craftPitchRad: state.craftPitchRad,
    craftRollRad: state.craftRollRad,
    cameraRollRad,
    yawOffsetRad: spec.yawOffsetRad,
    aimLeadYawRad: aimLeadYaw,
    aimLeadPitchRad: freeLookActive ? 0 : safeCamPitch - state.craftPitchRad,
    viewMode,
    hideExteriorMesh: false,
  };
}

interface FreeLookTracker {
  readonly active: boolean;
  stop(): void;
}

/**
 * Tracks `Alt` key and right-mouse button (`button === 2`) for chase-cam free-look around the craft.
 */
export function attachFreeLookTracker(win?: Window | null): FreeLookTracker {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  let altHeld = false;
  let rightMouseHeld = false;

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Alt' || ev.altKey) altHeld = true;
  };
  const onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key === 'Alt' || !ev.altKey) altHeld = false;
  };
  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button === 2) rightMouseHeld = true;
  };
  const onPointerUp = (ev: PointerEvent): void => {
    if (ev.button === 2 || (ev.buttons & 2) === 0) rightMouseHeld = false;
  };
  const onBlur = (): void => {
    altHeld = false;
    rightMouseHeld = false;
  };

  target?.addEventListener?.('keydown', onKeyDown);
  target?.addEventListener?.('keyup', onKeyUp);
  target?.addEventListener?.('pointerdown', onPointerDown);
  target?.addEventListener?.('pointerup', onPointerUp);
  target?.addEventListener?.('blur', onBlur);

  return {
    get active(): boolean {
      return altHeld || rightMouseHeld;
    },
    stop(): void {
      altHeld = false;
      rightMouseHeld = false;
      target?.removeEventListener?.('keydown', onKeyDown);
      target?.removeEventListener?.('keyup', onKeyUp);
      target?.removeEventListener?.('pointerdown', onPointerDown);
      target?.removeEventListener?.('pointerup', onPointerUp);
      target?.removeEventListener?.('blur', onBlur);
    },
  };
}
