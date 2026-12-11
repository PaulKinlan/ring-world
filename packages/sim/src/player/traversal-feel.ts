// Opt-in brisk exploration physics, jump forgiveness, momentum strider, smooth fly damping,
// and reduced-motion-safe dynamic speed FOV (`?flags=traversal-feel`, Refs #331).
// Pure math + zero per-tick heap allocations; completely inactive unless `traversal-feel` is set.

import type { View, World } from '../core/types.ts';
import { DEFAULT_FOV_RAD, MAX_DYNAMIC_FOV_RAD } from '../core/world.ts';
import { WHEEL_PX_PER_NOTCH } from '../fly/fly.ts';
import { JUMP_VELOCITY_MPS, STANDARD_GRAVITY_MPS2 } from './capsule.ts';

/** Feature flag enabling the brisk traversal feel tuning in walk & fly modes. */
export const TRAVERSAL_FEEL_FLAG = 'traversal-feel';

/** Optional comfort flag that disables dynamic FOV widening and landing camera dip. */
export const REDUCED_MOTION_FLAG = 'reduced-motion';

const DEG_TO_RAD = Math.PI / 180;

/** Tuned constants for `?flags=traversal-feel`. */
export const TRAVERSAL_FEEL = Object.freeze({
  /** Default brisk exploration walk speed on flat ground (m/s; 500 m in ~2m 05s). */
  walkSpeedMps: 4.0,
  /** Slow inspection walk speed when holding crouch on ground (m/s). */
  slowWalkSpeedMps: 1.8,
  /** Sprint speed when holding Shift (m/s; 500 m in ~53 s). */
  sprintSpeedMps: 9.5,
  /** Peak momentum-strider speed after sustained straight sprinting (m/s; 1 km in ~67 s). */
  striderSpeedMps: 15.0,
  /** Sustained sprint duration (seconds) before strider ramp begins. */
  striderRampDelayS: 2.0,
  /** Ramp duration (seconds) from sprintSpeedMps to striderSpeedMps. */
  striderRampDurationS: 2.5,
  /** Decay rate (seconds of strider timer lost per second) when not sprinting. */
  striderDecayPerS: 2.5,
  /** Up to +25% bonus speed when moving downhill along a walkable slope. */
  downhillBoostMax: 0.25,
  /** Walk-mode scroll-wheel pace range (m/s). */
  walkPaceMinMps: 1.5,
  walkPaceMaxMps: 10.0,
  walkPaceWheelStepMps: 0.75,
  /** Ground exponential acceleration, braking, and direction-reversal traction rates (1/s). */
  groundAccelPerS: 14.0,
  groundDecelPerS: 20.0,
  /** Extra-crisp counter-steering traction when reversing direction on ground (zero ice-skating). */
  groundReversePerS: 26.0,
  /** Airborne horizontal steering rate and gentle air drag (1/s). */
  airAccelPerS: 6.0,
  airDragPerS: 0.35,
  /** Ledge-off jump forgiveness window (seconds). */
  coyoteTimeS: 0.12,
  /** Pre-landing jump input buffer window (seconds). */
  jumpBufferS: 0.12,
  /** Target full-hop jump apex at 1 g while walking vs sprinting (metres). */
  jumpApexWalkM: 1.35,
  jumpApexSprintM: 1.65,
  /** Extra upward gravity multiplier when Space is released early while ascending (short-hop). */
  lowJumpGravityMult: 1.42,
  /** Snappy descent gravity multiplier while falling (weighty landings, zero floatiness). */
  fallGravityMult: 1.55,
  /** Bounded curb/terrace step-up height in metres (strictly requires walkable flat top <= 45 deg). */
  stepHeightM: 0.32,
  /** Exponential eye-height smoothing rate after stepping up a curb (1/s, 0 under reducedMotion). */
  stepEyeSmoothPerS: 18.0,
  /** Brisk starting fly speed when `traversal-feel` is active (m/s). */
  flyStartSpeedMps: 25.0,
  /** Starting fly speed on the log10 m/s scale (`log10(25) ~= 1.39794`). */
  flyStartSpeedLog10: Math.log10(25.0),
  /** Exponential velocity damping rate for smooth drone-like Free-Fly (1/s, tau ~= 118 ms). */
  flyDampingRatePerS: 8.5,
  /** Dynamic vertical FOV boost milestones (radians), clamped to 0 under reducedMotion. */
  fovSprintBoostRad: 3.5 * DEG_TO_RAD,
  fovStriderBoostRad: 6.0 * DEG_TO_RAD,
  fovHighSpeedBoostRad: 9.0 * DEG_TO_RAD,
  /** Reference high-speed threshold (m/s) where FOV reaches fovHighSpeedBoostRad. */
  fovHighSpeedMps: 45.0,
  /** Exponential FOV smoothing rate (1/s, tau ~= 180 ms). */
  fovSmoothRatePerS: 5.5,
  /** Minimum downward landing speed (m/s) to trigger a tactile eye compression dip. */
  landingDipMinSpeedMps: 5.0,
  /** Downward speed (m/s) producing full landing dip amplitude. */
  landingDipFullSpeedMps: 15.0,
  /** Maximum downward camera dip on landing (metres, purely visual eye offset). */
  landingDipMaxM: 0.09,
  /** Exponential recovery rate for landing eye dip (1/s). */
  landingDipRecoverPerS: 12.0,
});

/** Read-only snapshot of live traversal-feel state for HUD/telemetry and tests. */
export interface TraversalFeelState {
  readonly enabled: boolean;
  readonly walkPaceMps: number;
  readonly striderFraction: number;
  readonly downhillFraction: number;
  readonly coyoteTimerS: number;
  readonly jumpBufferS: number;
  readonly eyeDipOffsetM: number;
  readonly eyeStepOffsetM: number;
  readonly gravityMultiplier: number;
  readonly horizontalSpeedMps: number;
  readonly fovBoostRad: number;
  readonly reducedMotion: boolean;
}

/** Mutable per-world runtime state for traversal feel (zero per-tick allocations). */
export interface TraversalFeelRuntime {
  velS: number;
  velU: number;
  walkPaceMps: number;
  sprintSustainedS: number;
  striderFraction: number;
  downhillFraction: number;
  coyoteTimerS: number;
  jumpBufferS: number;
  wasGrounded: boolean;
  jumpAscentActive: boolean;
  lastGravityMultiplier: number;
  lastAirborneVelH: number;
  eyeDipOffsetM: number;
  eyeStepOffsetM: number;
}

const reducedMotionByWorld = new WeakMap<World, boolean>();

/** Scratch output for `stepTraversalFeelMove` (reused per tick, zero allocations). */
export interface TraversalFeelStepOut {
  moveS: number;
  moveU: number;
  jumpTriggered: boolean;
  useCoyoteGround: boolean;
  jumpVelocityMps: number;
  gravityMultiplier: number;
  stepHeightM: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

/** Creates a fresh per-world traversal-feel runtime with default brisk walk pace. */
export function createTraversalFeelRuntime(): TraversalFeelRuntime {
  return {
    velS: 0,
    velU: 0,
    walkPaceMps: TRAVERSAL_FEEL.walkSpeedMps,
    sprintSustainedS: 0,
    striderFraction: 0,
    downhillFraction: 0,
    coyoteTimerS: 0,
    jumpBufferS: 0,
    wasGrounded: false,
    jumpAscentActive: false,
    lastGravityMultiplier: 1,
    lastAirborneVelH: 0,
    eyeDipOffsetM: 0,
    eyeStepOffsetM: 0,
  };
}

/** Resets transient momentum, jump timers, and eye dip/step offsets (e.g. on teleport, mode switch, or ring swap). */
export function resetTraversalFeelMotion(rt: TraversalFeelRuntime): void {
  rt.velS = 0;
  rt.velU = 0;
  rt.sprintSustainedS = 0;
  rt.striderFraction = 0;
  rt.downhillFraction = 0;
  rt.coyoteTimerS = 0;
  rt.jumpBufferS = 0;
  rt.wasGrounded = false;
  rt.jumpAscentActive = false;
  rt.lastGravityMultiplier = 1;
  rt.lastAirborneVelH = 0;
  rt.eyeDipOffsetM = 0;
  rt.eyeStepOffsetM = 0;
}

/**
 * Absorbs a sharp grounded curb/step-up vertical rise into `rt.eyeStepOffsetM` so the
 * first-person eye eases smoothly upward instead of popping vertically (0 under `reducedMotion`).
 */
export function applyTraversalStepSmoothing(
  rt: TraversalFeelRuntime,
  deltaFootH: number,
  reducedMotion: boolean,
): void {
  if (reducedMotion || !Number.isFinite(deltaFootH)) {
    if (reducedMotion) rt.eyeStepOffsetM = 0;
    return;
  }
  if (deltaFootH > 0.04 && deltaFootH <= TRAVERSAL_FEEL.stepHeightM + 0.08) {
    rt.eyeStepOffsetM = clamp(rt.eyeStepOffsetM - deltaFootH, -TRAVERSAL_FEEL.stepHeightM, 0);
  }
}

/** True when `?flags=traversal-feel` is active on `world`. */
export function isTraversalFeelEnabled(world: World | null | undefined): boolean {
  return Boolean(world?.flags?.has(TRAVERSAL_FEEL_FLAG));
}

/** Overrides comfort reduced-motion mode for `world` (`null` restores `?flags=reduced-motion`). */
export function setTraversalFeelReducedMotion(world: World, enabled: boolean | null): void {
  if (!world || typeof world !== 'object') return;
  if (enabled === null) {
    reducedMotionByWorld.delete(world);
    return;
  }
  reducedMotionByWorld.set(world, Boolean(enabled));
}

/** True when comfort reduced-motion mode is active via override or `?flags=reduced-motion`. */
export function isTraversalFeelReducedMotion(world: World | null | undefined): boolean {
  if (!world || typeof world !== 'object') return false;
  const override = reducedMotionByWorld.get(world);
  if (override !== undefined) return override;
  return Boolean(world.flags?.has(REDUCED_MOTION_FLAG));
}

/** Upward launch speed (m/s) that reaches `apexM` under 1 g (scales cleanly as 1 / gravityG). */
export function jumpVelocityForApex(apexM: number): number {
  if (!Number.isFinite(apexM) || apexM <= 0) return JUMP_VELOCITY_MPS;
  return Math.sqrt(2 * STANDARD_GRAVITY_MPS2 * apexM);
}

/** Adjusts ground walk pace via mouse/trackpad scroll notches while in walk mode. */
export function applyWalkPaceWheel(rt: TraversalFeelRuntime, wheelDeltaPx: number): void {
  if (!Number.isFinite(wheelDeltaPx) || wheelDeltaPx === 0) return;
  const base = Number.isFinite(rt.walkPaceMps) ? rt.walkPaceMps : TRAVERSAL_FEEL.walkSpeedMps;
  const notches = wheelDeltaPx / WHEEL_PX_PER_NOTCH;
  if (!Number.isFinite(notches)) {
    rt.walkPaceMps =
      wheelDeltaPx > 0 ? TRAVERSAL_FEEL.walkPaceMaxMps : TRAVERSAL_FEEL.walkPaceMinMps;
    return;
  }
  rt.walkPaceMps = clamp(
    base + notches * TRAVERSAL_FEEL.walkPaceWheelStepMps,
    TRAVERSAL_FEEL.walkPaceMinMps,
    TRAVERSAL_FEEL.walkPaceMaxMps,
  );
}

/**
 * Downhill alignment fraction in `[0, 1]` along the supporting walkable slope.
 * On a slope tilting downward toward `+s`, `groundNormal[0] > 0`, so moving in `(dirS, dirU)`
 * has positive dot product with `(ns, nu)` when heading downhill (peaking at `sin(45 deg) = SQRT1_2`).
 */
export function computeDownhillFraction(
  dirS: number,
  dirU: number,
  groundNormal: readonly [number, number, number],
): number {
  if (!Number.isFinite(dirS) || !Number.isFinite(dirU)) return 0;
  const ns = groundNormal[0];
  const nu = groundNormal[1];
  if (!Number.isFinite(ns) || !Number.isFinite(nu)) return 0;
  const dot = dirS * ns + dirU * nu;
  if (!(dot > 0)) return 0;
  return clamp(dot / Math.SQRT1_2, 0, 1);
}

/**
 * Computes the desired vertical FOV boost (radians) for a given movement speed (m/s).
 * Strictly `0` when `reducedMotion` is true or speed is at/below default walk speed.
 */
export function targetFovBoostRad(speedMps: number, reducedMotion: boolean): number {
  if (reducedMotion || !Number.isFinite(speedMps) || speedMps <= TRAVERSAL_FEEL.walkSpeedMps) {
    return 0;
  }
  const {
    walkSpeedMps,
    sprintSpeedMps,
    striderSpeedMps,
    fovHighSpeedMps,
    fovSprintBoostRad,
    fovStriderBoostRad,
    fovHighSpeedBoostRad,
  } = TRAVERSAL_FEEL;
  if (speedMps <= sprintSpeedMps) {
    const t = (speedMps - walkSpeedMps) / Math.max(1e-6, sprintSpeedMps - walkSpeedMps);
    return t * fovSprintBoostRad;
  }
  if (speedMps <= striderSpeedMps) {
    const t = (speedMps - sprintSpeedMps) / Math.max(1e-6, striderSpeedMps - sprintSpeedMps);
    return fovSprintBoostRad + t * (fovStriderBoostRad - fovSprintBoostRad);
  }
  const t = clamp(
    (speedMps - striderSpeedMps) / Math.max(1e-6, fovHighSpeedMps - striderSpeedMps),
    0,
    1,
  );
  return fovStriderBoostRad + t * (fovHighSpeedBoostRad - fovStriderBoostRad);
}

/** Smoothly updates `view.fovRad` toward `baseFovRad + targetFovBoostRad(...)`. */
export function stepDynamicFov(
  view: View,
  speedMps: number,
  dtS: number,
  reducedMotion: boolean,
  baseFovRad = DEFAULT_FOV_RAD,
): number {
  const safeBase =
    Number.isFinite(baseFovRad) && baseFovRad > 0 && baseFovRad < Math.PI
      ? baseFovRad
      : DEFAULT_FOV_RAD;
  if (!Number.isFinite(dtS) || dtS <= 0) {
    return Number.isFinite(view.fovRad) ? Math.max(0, view.fovRad - safeBase) : 0;
  }
  const boost = targetFovBoostRad(speedMps, reducedMotion);
  const maxFov = Math.min(MAX_DYNAMIC_FOV_RAD, safeBase + TRAVERSAL_FEEL.fovHighSpeedBoostRad);
  const targetFov = Math.min(maxFov, safeBase + boost);
  const curFov = Number.isFinite(view.fovRad) && view.fovRad > 0 ? view.fovRad : safeBase;
  const alpha = 1 - Math.exp(-TRAVERSAL_FEEL.fovSmoothRatePerS * dtS);
  const nextFov = curFov + (targetFov - curFov) * alpha;
  const clamped =
    Math.abs(nextFov - targetFov) < 1e-5 ? targetFov : clamp(nextFov, safeBase, maxFov);
  view.fovRad = clamped;
  return Math.max(0, clamped - safeBase);
}

/**
 * Advances one tick of brisk ground/air feel kinematics, coyote time, jump buffering,
 * strider buildup, downhill boost, and landing dip recovery. Writes results into `out`.
 */
export function stepTraversalFeelMove(
  rt: TraversalFeelRuntime,
  grounded: boolean,
  capsuleVelH: number,
  groundNormal: readonly [number, number, number],
  dirS: number,
  dirU: number,
  inputMag: number,
  run: boolean,
  crouch: boolean,
  jumpPressed: boolean,
  reducedMotion: boolean,
  dtS: number,
  out: TraversalFeelStepOut,
  jumpHeld = true,
): void {
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
  const safeMag = clamp(inputMag, 0, 1);
  const hasMove = safeMag > 1e-6;
  const unitS = hasMove && Number.isFinite(dirS) ? dirS : 0;
  const unitU = hasMove && Number.isFinite(dirU) ? dirU : 0;

  // Detect landing impact for subtle visual eye compression dip (zero under reducedMotion).
  if (grounded && !rt.wasGrounded) {
    const impactSpeed = Number.isFinite(rt.lastAirborneVelH) ? -rt.lastAirborneVelH : 0;
    if (!reducedMotion && impactSpeed >= TRAVERSAL_FEEL.landingDipMinSpeedMps) {
      const t = clamp(
        (impactSpeed - TRAVERSAL_FEEL.landingDipMinSpeedMps) /
          Math.max(
            1e-6,
            TRAVERSAL_FEEL.landingDipFullSpeedMps - TRAVERSAL_FEEL.landingDipMinSpeedMps,
          ),
        0,
        1,
      );
      rt.eyeDipOffsetM = Math.min(rt.eyeDipOffsetM, -t * TRAVERSAL_FEEL.landingDipMaxM);
    }
    rt.lastAirborneVelH = 0;
  } else if (!grounded) {
    rt.lastAirborneVelH = Number.isFinite(capsuleVelH) ? capsuleVelH : rt.lastAirborneVelH;
    rt.eyeDipOffsetM = 0;
  }

  // Smoothly recover visual landing dip & step-up eye offsets while grounded (or snap to 0 under reducedMotion).
  if (reducedMotion || !grounded) {
    rt.eyeDipOffsetM = 0;
    rt.eyeStepOffsetM = 0;
  } else if (safeDt > 0) {
    if (rt.eyeDipOffsetM !== 0) {
      const rec = Math.exp(-TRAVERSAL_FEEL.landingDipRecoverPerS * safeDt);
      rt.eyeDipOffsetM *= rec;
      if (Math.abs(rt.eyeDipOffsetM) < 1e-4) rt.eyeDipOffsetM = 0;
    }
    if (rt.eyeStepOffsetM !== 0) {
      const stepRec = Math.exp(-TRAVERSAL_FEEL.stepEyeSmoothPerS * safeDt);
      rt.eyeStepOffsetM *= stepRec;
      if (Math.abs(rt.eyeStepOffsetM) < 1e-4) rt.eyeStepOffsetM = 0;
    }
  }

  // Coyote time & jump input buffer.
  if (grounded) {
    rt.coyoteTimerS = TRAVERSAL_FEEL.coyoteTimeS;
    rt.jumpAscentActive = false;
  } else if (rt.coyoteTimerS > 0) {
    rt.coyoteTimerS = Math.max(0, rt.coyoteTimerS - safeDt);
  }

  if (jumpPressed) {
    rt.jumpBufferS = TRAVERSAL_FEEL.jumpBufferS;
  } else if (rt.jumpBufferS > 0) {
    rt.jumpBufferS = Math.max(0, rt.jumpBufferS - safeDt);
  }

  const canJump = grounded || rt.coyoteTimerS > 0;
  const jumpTriggered = rt.jumpBufferS > 0 && canJump;
  const useCoyoteGround = jumpTriggered && !grounded;
  if (jumpTriggered) {
    rt.coyoteTimerS = 0;
    rt.jumpBufferS = 0;
    rt.eyeDipOffsetM = 0;
    rt.eyeStepOffsetM = 0;
    rt.jumpAscentActive = true;
  } else if (!grounded && (!Number.isFinite(capsuleVelH) || capsuleVelH <= 0)) {
    rt.jumpAscentActive = false;
  }

  // Snappy variable-height jump arc + weighty descent gravity (scales with ring gravityG).
  let gravityMultiplier = 1;
  if (jumpTriggered) {
    gravityMultiplier = 1;
  } else if (!grounded) {
    if (Number.isFinite(capsuleVelH) && capsuleVelH > 0) {
      gravityMultiplier = rt.jumpAscentActive && !jumpHeld ? TRAVERSAL_FEEL.lowJumpGravityMult : 1;
    } else {
      gravityMultiplier = TRAVERSAL_FEEL.fallGravityMult;
    }
  }
  rt.lastGravityMultiplier = gravityMultiplier;

  // Momentum strider buildup when sprinting continuously on ground.
  const sprintingNow = run && !crouch && hasMove && safeMag >= 0.7;
  if (grounded && sprintingNow) {
    rt.sprintSustainedS = Math.min(
      TRAVERSAL_FEEL.striderRampDelayS + TRAVERSAL_FEEL.striderRampDurationS,
      rt.sprintSustainedS + safeDt,
    );
  } else if (!grounded && sprintingNow) {
    // Preserve strider charge during brief sprint hops across ridges.
  } else {
    rt.sprintSustainedS = Math.max(
      0,
      rt.sprintSustainedS - safeDt * TRAVERSAL_FEEL.striderDecayPerS,
    );
  }
  rt.striderFraction = clamp(
    (rt.sprintSustainedS - TRAVERSAL_FEEL.striderRampDelayS) /
      Math.max(1e-6, TRAVERSAL_FEEL.striderRampDurationS),
    0,
    1,
  );

  // Downhill slope momentum bonus when grounded and moving downhill.
  rt.downhillFraction =
    grounded && hasMove ? computeDownhillFraction(unitS, unitU, groundNormal) : 0;

  // Target horizontal speed (m/s).
  const walkPace = clamp(
    rt.walkPaceMps,
    TRAVERSAL_FEEL.walkPaceMinMps,
    TRAVERSAL_FEEL.walkPaceMaxMps,
  );
  let targetSpeed = walkPace;
  if (crouch) {
    targetSpeed = Math.min(walkPace, TRAVERSAL_FEEL.slowWalkSpeedMps);
  } else if (run) {
    const sprintFloor = Math.max(walkPace, TRAVERSAL_FEEL.sprintSpeedMps);
    targetSpeed =
      sprintFloor + rt.striderFraction * Math.max(0, TRAVERSAL_FEEL.striderSpeedMps - sprintFloor);
  }
  const downhillMult = 1 + rt.downhillFraction * TRAVERSAL_FEEL.downhillBoostMax;
  const wishSpeed = targetSpeed * downhillMult * safeMag;
  const wishS = unitS * wishSpeed;
  const wishU = unitU * wishSpeed;

  if (!Number.isFinite(rt.velS)) rt.velS = 0;
  if (!Number.isFinite(rt.velU)) rt.velU = 0;

  if (grounded) {
    const reversing = hasMove && rt.velS * unitS + rt.velU * unitU < -0.1;
    const rate = reversing
      ? TRAVERSAL_FEEL.groundReversePerS
      : hasMove
        ? TRAVERSAL_FEEL.groundAccelPerS
        : TRAVERSAL_FEEL.groundDecelPerS;
    const blend = 1 - Math.exp(-rate * safeDt);
    rt.velS += (wishS - rt.velS) * blend;
    rt.velU += (wishU - rt.velU) * blend;
    if (!hasMove && rt.velS * rt.velS + rt.velU * rt.velU < 1e-4) {
      rt.velS = 0;
      rt.velU = 0;
    }
  } else {
    // Airborne: preserve launch momentum on release; allow intuitive air steering when input held.
    if (hasMove) {
      const airBlend = 1 - Math.exp(-TRAVERSAL_FEEL.airAccelPerS * safeDt);
      rt.velS += (wishS - rt.velS) * airBlend;
      rt.velU += (wishU - rt.velU) * airBlend;
    } else if (safeDt > 0) {
      const drag = Math.exp(-TRAVERSAL_FEEL.airDragPerS * safeDt);
      rt.velS *= drag;
      rt.velU *= drag;
      if (rt.velS * rt.velS + rt.velU * rt.velU < 1e-4) {
        rt.velS = 0;
        rt.velU = 0;
      }
    }
  }

  rt.wasGrounded = grounded && !jumpTriggered;

  const apexM = run && !crouch ? TRAVERSAL_FEEL.jumpApexSprintM : TRAVERSAL_FEEL.jumpApexWalkM;
  out.moveS = rt.velS;
  out.moveU = rt.velU;
  out.jumpTriggered = jumpTriggered;
  out.useCoyoteGround = useCoyoteGround;
  out.jumpVelocityMps = jumpVelocityForApex(apexM);
  out.gravityMultiplier = gravityMultiplier;
  out.stepHeightM = grounded && !jumpTriggered ? TRAVERSAL_FEEL.stepHeightM : 0;
}
