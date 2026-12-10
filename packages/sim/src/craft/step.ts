// Pure deterministic RK2 craft integrator for suit boost, flycycle hover, and personal ship
// flight (docs/tasks/sim-flycycle-and-boost.md, Refs #331).
import type { Ground, RingPos, RingSpec, Water } from '@arcward/core';
import { clampPitch, wrapAngle } from '../core/look.ts';
import { wrapPos } from '../core/pos.ts';
import {
  CYLINDER_G0_MPS2,
  coriolisAcceleration,
  effectiveGravityAt,
  isClosedCylinderPhysics,
} from '../cylinder-physics/physics.ts';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  MIN_WALKABLE_NORMAL_H,
  STANDARD_GRAVITY_MPS2,
} from '../player/capsule.ts';
import { isSurfaceWater } from '../water/state.ts';
import {
  airDensityAt,
  ringGravityMps2,
  ringOmegaRadS,
  rotatingFrameAccel,
  safeGravityG,
} from './physics.ts';
import {
  DEFAULT_CRAFT_TUNING,
  DISCONTINUITY_DELTA_SPEED_MPS,
  FLYCYCLE_CUSHION_FADE_END_M,
  FLYCYCLE_CUSHION_FULL_M,
  FLYCYCLE_LOOKAHEAD_MAX_M,
  FLYCYCLE_LOOKAHEAD_MAX_RISE_M,
  FLYCYCLE_LOOKAHEAD_S,
  MAX_COMFORT_ROLL_RAD,
  MIN_AXIS_CLEARANCE_M,
  REDUCED_MOTION_ROLL_SCALE,
  RIM_MARGIN_M,
  SHIP_ATMO_HOVER_DAMP_PER_S,
  SHIP_MIN_SPEED_CAP_MPS,
  SHIP_PULSE_AIR_THRESHOLD,
  SHIP_PULSE_DRAIN_SCALE,
  SHIP_PULSE_MAX_ACCEL_MPS2,
  SHIP_PULSE_MIN_ACCEL_MPS2,
  SHIP_PULSE_SPIN_ACCEL_FACTOR,
  SHIP_SPIN_SPEED_CAP_FACTOR,
} from './tuning.ts';
import type { CraftAccel, CraftControls, CraftState, CraftTier, CraftTierParams } from './types.ts';
import { runCraftLiveStepWasm } from './wasm/live.ts';
import { runCraftStepWasm } from './wasm.ts';

interface StepAux {
  hoverTrimM: number;
  prevYaw: number;
  hasPrevYaw: boolean;
  prevAscend: boolean;
  hopCooldownS: number;
}

const auxMap = new WeakMap<CraftState, StepAux>();

function getAux(state: CraftState): StepAux {
  let aux = auxMap.get(state);
  if (!aux) {
    aux = {
      hoverTrimM: DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM,
      prevYaw: 0,
      hasPrevYaw: false,
      prevAscend: false,
      hopCooldownS: 0,
    };
    auxMap.set(state, aux);
  }
  return aux;
}

/** Resets internal trim/turn trackers for `state` (called on mount/tier switch/teleport). */
export function resetCraftAux(state: CraftState, hoverTargetM?: number): void {
  if (!state || typeof state !== 'object') return;
  const aux = getAux(state);
  aux.hoverTrimM =
    hoverTargetM !== undefined && Number.isFinite(hoverTargetM) && hoverTargetM >= 0
      ? hoverTargetM
      : DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM;
  aux.prevYaw = 0;
  aux.hasPrevYaw = false;
  aux.prevAscend = false;
  aux.hopCooldownS = 0;
}

/** Returns true when every coordinate of `pos` is finite. */
export function isFinitePos(pos: Readonly<RingPos>): boolean {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Replaces any non-finite coordinate fields in `pos` in-place with `0` (`fallbackH` for `h`). */
export function sanitisePos(pos: RingPos, fallbackH = 0): void {
  if (!pos || typeof pos !== 'object') return;
  if (!Number.isFinite(pos.ts0)) pos.ts0 = 0;
  if (!Number.isFinite(pos.s)) pos.s = 0;
  if (!Number.isFinite(pos.u)) pos.u = 0;
  if (!Number.isFinite(pos.h)) pos.h = fallbackH;
}

/** Creates a fresh normalised `CraftState` anchored at `pos`. */
export function createCraftState(
  pos: RingPos,
  circumferenceM: number,
  tier: CraftTier = 'none',
): CraftState {
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 64;
  const p: RingPos = {
    ts0: pos?.ts0 ?? 0,
    s: pos?.s ?? 0,
    u: pos?.u ?? 0,
    h: pos?.h ?? 0,
  };
  sanitisePos(p);
  wrapPos(p, safeC);
  const state: CraftState = {
    tier,
    mounted: tier === 'flycycle' || tier === 'ship',
    pos: p,
    velS: 0,
    velU: 0,
    velH: 0,
    rollRad: 0,
    energy: 1,
    boostActive: false,
    rechargeDelayS: 0,
    altAglM: 0,
    overWater: false,
    grounded: false,
    airDensity: 0,
    effectiveG: 1,
    discontinuity: false,
  };
  getAux(state);
  return state;
}

const MAX_CRAFT_VEL_MPS = 1e7;

/**
 * Longest tick one call integrates, seconds. The fixed sim tick is 1/60 s; a host stall
 * (tab sleep, debugger) handing over seconds would otherwise blow up the flycycle hover
 * spring, whose 16-substep cap cannot keep `omega * dt` small, and fling the craft.
 */
export const MAX_CRAFT_STEP_DT_S = 0.25;
/** Most ticks one trajectory call steps (about 18 minutes at 60 Hz). */
export const MAX_CRAFT_TRAJECTORY_TICKS = 65_536;

type CraftTuning = Readonly<Record<Exclude<CraftTier, 'none'>, CraftTierParams>>;

const NEUTRAL_CONTROLS: Readonly<CraftControls> = {
  forward: 0,
  strafe: 0,
  ascend: false,
  descend: false,
  boost: false,
  boostPressed: false,
  yaw: 0,
  pitch: 0,
  reducedMotion: false,
};

/** True for the four craft tiers (rejects corrupted strings and prototype keys). */
export function isCraftTier(tier: unknown): tier is CraftTier {
  return tier === 'none' || tier === 'suit' || tier === 'flycycle' || tier === 'ship';
}

/** `tuning` when it has its own parameter object for `tier`, else the default tuning. */
function tuningFor(
  tuning: CraftTuning | null | undefined,
  tier: Exclude<CraftTier, 'none'>,
): CraftTuning {
  if (tuning === DEFAULT_CRAFT_TUNING) return DEFAULT_CRAFT_TUNING;
  if (
    tuning !== null &&
    typeof tuning === 'object' &&
    Object.hasOwn(tuning, tier) &&
    tuning[tier] !== null &&
    typeof tuning[tier] === 'object'
  ) {
    return tuning;
  }
  return DEFAULT_CRAFT_TUNING;
}

/** Neutral controls for a missing or non-object `controls`. */
function safeControls(
  controls: Readonly<CraftControls> | null | undefined,
): Readonly<CraftControls> {
  return controls !== null && typeof controls === 'object' ? controls : NEUTRAL_CONTROLS;
}

/** True when `state` and `ring` are objects a step can read (`state.pos` included). */
function canStep(state: CraftState | null | undefined, ring: RingSpec | null | undefined): boolean {
  return (
    state !== null &&
    typeof state === 'object' &&
    state.pos !== null &&
    typeof state.pos === 'object' &&
    ring !== null &&
    typeof ring === 'object'
  );
}

function clampFinite(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(hi, Math.max(lo, v));
}

function clampVel(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v > MAX_CRAFT_VEL_MPS) return MAX_CRAFT_VEL_MPS;
  if (v < -MAX_CRAFT_VEL_MPS) return -MAX_CRAFT_VEL_MPS;
  return v;
}

interface SupportSample {
  groundH: number;
  supportH: number;
  overWater: boolean;
}

const CRAFT_SWEEP_STEP_M = 2.0;
const MAX_CRAFT_SWEEP_SAMPLES = 8;

const scratchSupport: SupportSample = { groundH: 0, supportH: 0, overWater: false };
const scratchAheadSupport: SupportSample = { groundH: 0, supportH: 0, overWater: false };
const scratchSweptPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchRot: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchA1: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchA2: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchMidPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchAheadPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchSweepFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchSweepTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Queries effective support surface `max(groundH, waterSurfaceM)` with zero heap allocations. */
export function sampleCraftSupport(
  pos: RingPos,
  ground: Ground | null,
  water: Water | null,
  out: SupportSample = scratchSupport,
): SupportSample {
  const target = out && typeof out === 'object' ? out : scratchSupport;
  const safeTs0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos?.s) ? pos.s : 0;
  const safeU = Number.isFinite(pos?.u) ? pos.u : 0;
  let groundH = 0;
  if (ground && typeof ground.heightAt === 'function') {
    try {
      const gh = ground.heightAt(safeTs0, safeS, safeU);
      if (Number.isFinite(gh)) groundH = gh;
    } catch {
      groundH = 0;
    }
  }
  let supportH = groundH;
  let overWater = false;
  if (water && typeof water.waterAt === 'function') {
    try {
      const sample = water.waterAt(safeTs0, safeS, safeU);
      if (
        sample != null &&
        isSurfaceWater(sample.kind) &&
        Number.isFinite(sample.depthM) &&
        sample.depthM > 0 &&
        Number.isFinite(sample.surfaceM) &&
        sample.surfaceM >= groundH
      ) {
        supportH = sample.surfaceM;
        overWater = true;
      }
    } catch {
      // Leave terrain support fallback intact.
    }
  }
  target.groundH = groundH;
  target.supportH = supportH;
  target.overWater = overWater;
  return target;
}

function advanceCapacitor(
  state: CraftState,
  params: CraftTierParams,
  wantBoost: boolean,
  dtS: number,
  drainScale = 1,
): void {
  const canBurn = state.boostActive ? state.energy > 0 : state.energy >= params.boostMinEnergy;
  if (wantBoost && canBurn) {
    state.boostActive = true;
    const safeDrainScale = Number.isFinite(drainScale) && drainScale > 0 ? drainScale : 1;
    state.energy = Math.max(0, state.energy - params.boostDrainPerS * safeDrainScale * dtS);
    state.rechargeDelayS = params.rechargeDelayS;
    if (state.energy <= 0) state.boostActive = false;
    return;
  }
  state.boostActive = false;
  if (state.rechargeDelayS > 0) {
    state.rechargeDelayS = Math.max(0, state.rechargeDelayS - dtS);
    return;
  }
  if (state.energy < 1) {
    const rate = state.grounded ? params.rechargeRateGroundedPerS : params.rechargeRateAirbornePerS;
    state.energy = Math.min(1, state.energy + rate * dtS);
  }
}

function enforceEnvelopes(
  pos: RingPos,
  state: CraftState,
  supportH: number,
  minClearanceM: number,
  maxH: number,
  maxU: number,
  maxSpeedMps: number,
): void {
  sanitisePos(pos);
  state.velS = clampVel(state.velS);
  state.velU = clampVel(state.velU);
  state.velH = clampVel(state.velH);
  const minH = supportH + minClearanceM;
  if (pos.h < minH) {
    pos.h = minH;
    if (state.velH < 0) state.velH = 0;
  }
  if (pos.h > maxH) {
    pos.h = maxH;
    if (state.velH > 0) state.velH = 0;
  }
  if (pos.u > maxU) {
    pos.u = maxU;
    if (state.velU > 0) state.velU = 0;
  } else if (pos.u < -maxU) {
    pos.u = -maxU;
    if (state.velU < 0) state.velU = 0;
  }
  const speed = Math.hypot(state.velS, state.velU, state.velH);
  if (!Number.isFinite(speed)) {
    state.velS = 0;
    state.velU = 0;
    state.velH = 0;
  } else if (maxSpeedMps > 0 && speed > maxSpeedMps) {
    const scale = maxSpeedMps / speed;
    state.velS *= scale;
    state.velU *= scale;
    state.velH *= scale;
  }
}

function updateTelemetry(
  state: CraftState,
  ring: RingSpec,
  omega: number,
  ground: Ground | null,
  water: Water | null,
  minClearanceM: number,
  hoverTrimM: number,
): void {
  const sup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
  state.overWater = sup.overWater;
  const rawAgl = state.pos.h - sup.supportH;
  state.altAglM = Number.isFinite(rawAgl) ? Math.max(0, rawAgl) : 0;
  if (state.tier === 'flycycle') {
    state.grounded = state.altAglM <= hoverTrimM + 0.6;
  } else if (state.tier === 'ship') {
    state.grounded = state.altAglM <= minClearanceM + 0.05 && Math.abs(state.velH) < 0.5;
  }
  state.airDensity = airDensityAt(ring, state.pos.h);
  if (state.tier === 'suit' && isClosedCylinderPhysics(ring)) {
    const baseDownMps2 = effectiveGravityAt(ring, state.pos.h, 0);
    const cor = coriolisAcceleration(ring, {
      vs: state.velS,
      vu: state.velU,
      vh: state.velH,
    });
    state.effectiveG = Math.max(0, (baseDownMps2 - cor.ah) / CYLINDER_G0_MPS2);
  } else {
    const rot = rotatingFrameAccel(
      ring.radiusM,
      omega,
      state.pos.h,
      state.velS,
      state.velH,
      scratchRot,
    );
    state.effectiveG = -rot.aH / STANDARD_GRAVITY_MPS2;
  }
}

function sanitiseState(state: CraftState, circumferenceM: number): void {
  sanitisePos(state.pos);
  state.velS = clampVel(state.velS);
  state.velU = clampVel(state.velU);
  state.velH = clampVel(state.velH);
  if (!Number.isFinite(state.rollRad)) state.rollRad = 0;
  if (!Number.isFinite(state.energy)) state.energy = 1;
  else state.energy = Math.min(1, Math.max(0, state.energy));
  if (!Number.isFinite(state.rechargeDelayS) || state.rechargeDelayS < 0) state.rechargeDelayS = 0;
  wrapPos(state.pos, circumferenceM);
}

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
  const axisClearanceM = isClosedCylinderPhysics(ring)
    ? Math.min(MIN_AXIS_CLEARANCE_M, Math.max(50, R * 0.03))
    : MIN_AXIS_CLEARANCE_M;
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

  // --- Tier 1: Suit mid-air jet dash ---
  if (state.tier === 'suit') {
    state.mounted = false;
    state.rollRad = 0;
    if (boostPressed && !state.grounded && state.energy >= params.boostMinEnergy) {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      let dS = fwd * cy - str * sy;
      let dU = fwd * sy + str * cy;
      const dLen = Math.hypot(dS, dU);
      if (dLen > 1e-6) {
        dS /= dLen;
        dU /= dLen;
      } else {
        dS = cy;
        dU = sy;
      }
      state.velS += dS * params.cruiseSpeedMps;
      state.velU += dU * params.cruiseSpeedMps;
      state.velH += params.suitDashUpMps;
      state.energy = Math.max(0, state.energy - params.boostDrainPerS);
      state.rechargeDelayS = params.rechargeDelayS;
      state.boostActive = true;
      state.grounded = false;
    } else if (state.rechargeDelayS > 0) {
      state.rechargeDelayS = Math.max(0, state.rechargeDelayS - dtS);
    } else if (state.energy < 1) {
      const rate = state.grounded
        ? params.rechargeRateGroundedPerS
        : params.rechargeRateAirbornePerS;
      state.energy = Math.min(1, state.energy + rate * dtS);
    }

    if (!state.grounded) {
      let aS: number;
      let aH: number;
      if (isClosedCylinderPhysics(ring)) {
        // Closed O'Neill cylinder suit arc (#2219): smooth altitude-tapered gravity toward 0g
        // at the central axis (singularity-free) + comfort-scaled Coriolis deflection.
        const baseDownMps2 = effectiveGravityAt(ring, state.pos.h, 0);
        const cor = coriolisAcceleration(ring, {
          vs: state.velS,
          vu: state.velU,
          vh: state.velH,
        });
        aS = cor.as;
        aH = -baseDownMps2 + cor.ah;
      } else {
        const rot = rotatingFrameAccel(R, omega, state.pos.h, state.velS, state.velH, scratchRot);
        aS = rot.aS;
        aH = rot.aH;
      }
      const nextVelS = clampVel(state.velS + aS * dtS);
      const nextVelH = clampVel(state.velH + aH * dtS);
      const avgVelS = 0.5 * (state.velS + nextVelS);
      const avgVelH = 0.5 * (state.velH + nextVelH);
      const rEff = Math.max(MIN_AXIS_CLEARANCE_M, R - state.pos.h);
      const dsDatum = (R / rEff) * avgVelS * dtS;
      const du = state.velU * dtS;
      const dh = avgVelH * dtS;
      state.velS = nextVelS;
      state.velH = nextVelH;

      scratchSweepFrom.ts0 = state.pos.ts0;
      scratchSweepFrom.s = state.pos.s;
      scratchSweepFrom.u = state.pos.u;
      scratchSweepFrom.h = state.pos.h;

      scratchSweepTo.ts0 = state.pos.ts0;
      scratchSweepTo.s = state.pos.s + dsDatum;
      scratchSweepTo.u = state.pos.u + du;
      scratchSweepTo.h = state.pos.h + dh;
      sanitisePos(scratchSweepTo, state.pos.h);
      wrapPos(scratchSweepTo, C);

      if (ground && typeof ground.sweepCapsule === 'function') {
        let hit: ReturnType<Ground['sweepCapsule']> | null = null;
        try {
          hit = ground.sweepCapsule(
            scratchSweepFrom,
            scratchSweepTo,
            CAPSULE_RADIUS_M,
            CAPSULE_HEIGHT_M,
          );
        } catch {
          hit = null;
        }
        if (hit?.pos && isFinitePos(hit.pos)) {
          state.pos.ts0 = hit.pos.ts0;
          state.pos.s = hit.pos.s;
          state.pos.u = hit.pos.u;
          state.pos.h = hit.pos.h;
        } else {
          state.pos.ts0 = scratchSweepTo.ts0;
          state.pos.s = scratchSweepTo.s;
          state.pos.u = scratchSweepTo.u;
          state.pos.h = scratchSweepTo.h;
        }
        wrapPos(state.pos, C);
        if (hit?.hitNormal) {
          const nLen = Math.hypot(hit.hitNormal[0], hit.hitNormal[1], hit.hitNormal[2]);
          if (Number.isFinite(nLen) && nLen > 1e-9) {
            const ns = hit.hitNormal[0] / nLen;
            const nu = hit.hitNormal[1] / nLen;
            const nh = hit.hitNormal[2] / nLen;
            if (nh >= MIN_WALKABLE_NORMAL_H && state.velH <= 0) {
              state.grounded = true;
              state.boostActive = false;
              state.velS = 0;
              state.velU = 0;
              state.velH = 0;
            } else {
              const vInto = state.velS * ns + state.velU * nu + state.velH * nh;
              if (vInto < 0) {
                state.velS -= vInto * ns;
                state.velU -= vInto * nu;
                state.velH -= vInto * nh;
              }
            }
          }
        }
      } else {
        state.pos.ts0 = scratchSweepTo.ts0;
        state.pos.s = scratchSweepTo.s;
        state.pos.u = scratchSweepTo.u;
        state.pos.h = scratchSweepTo.h;
        if (state.pos.h <= 0) {
          state.pos.h = 0;
          state.grounded = true;
          state.boostActive = false;
          state.velS = 0;
          state.velU = 0;
          state.velH = 0;
        }
      }
      const sup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
      enforceEnvelopes(state.pos, state, sup.groundH, 0, maxH, maxU, 0);
      if (state.pos.h <= sup.groundH + 1e-4 && state.velH <= 0) {
        state.grounded = true;
        state.boostActive = false;
        state.velS = 0;
        state.velU = 0;
        state.velH = 0;
      }
    }

    updateTelemetry(state, ring, omega, ground, water, 0, 0);
    const dv = Math.hypot(state.velS - prevVelS, state.velU - prevVelU, state.velH - prevVelH);
    state.discontinuity = dv > DISCONTINUITY_DELTA_SPEED_MPS;
    aux.prevYaw = yaw;
    aux.hasPrevYaw = true;
    aux.prevAscend = ascend;
    return state;
  }

  // --- Mounted tiers: 'flycycle' and 'ship' ---
  state.mounted = true;
  const isFlycycle = state.tier === 'flycycle';
  const maxSpeedMps = isFlycycle
    ? 0
    : Math.max(SHIP_MIN_SPEED_CAP_MPS, SHIP_SPIN_SPEED_CAP_FACTOR * vSpin);

  // Capacitor update (boost held or rising edge). In exospheric vacuum, personal ship pulse drive
  // faces zero atmospheric drag so capacitor drain scales down smoothly for long ballistic burns.
  const initRho = isFlycycle ? 1 : airDensityAt(ring, state.pos.h);
  const initExo =
    !isFlycycle && initRho < SHIP_PULSE_AIR_THRESHOLD ? 1 - initRho / SHIP_PULSE_AIR_THRESHOLD : 0;
  const boostDrainScale = 1 - initExo * (1 - SHIP_PULSE_DRAIN_SCALE);
  advanceCapacitor(state, params, boostHeld || boostPressed, dtS, boostDrainScale);

  // Flycycle hover trim & ridge-hop impulse.
  if (isFlycycle) {
    if (ascend && !descend) {
      aux.hoverTrimM = Math.min(
        params.hoverMaxTrimM,
        aux.hoverTrimM + params.hoverTrimRateMps * dtS,
      );
    } else if (descend && !ascend) {
      aux.hoverTrimM = Math.max(
        params.hoverMinTrimM,
        aux.hoverTrimM - params.hoverTrimRateMps * dtS,
      );
    }
    const initSup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    const initAlt = state.pos.h - initSup.supportH;
    if (ascend && !aux.prevAscend && aux.hopCooldownS <= 0 && initAlt <= aux.hoverTrimM + 1.5) {
      state.velH = Math.max(state.velH, params.ridgeHopVelMps);
      aux.hopCooldownS = 0.6;
    }
  }

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Precompute horizontal wish vector (flycycle) or 3D thrust vector (ship).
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
  let shipHasThrust = false;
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
        shipHasThrust = true;
        const climbFloor = Math.max(1.8, 1.5 * safeGravityG(ring)) * STANDARD_GRAVITY_MPS2;
        shipBaseThrustMag = Math.max(params.thrustAccelMps2, climbFloor);
        shipBoostThrustMag = Math.max(params.boostThrustAccelMps2, shipBaseThrustMag * 3.6);
        // Ring-scaled Exospheric Pulse Drive acceleration active strictly near/above atmosphere top.
        const rawPulse = Math.max(SHIP_PULSE_MIN_ACCEL_MPS2, vSpin * SHIP_PULSE_SPIN_ACCEL_FACTOR);
        shipPulseThrustMag = Math.max(
          shipBoostThrustMag,
          Math.min(SHIP_PULSE_MAX_ACCEL_MPS2, rawPulse),
        );
      }
    }
  }

  const evalAccel = (
    p: RingPos,
    vS: number,
    vU: number,
    vH: number,
    supH: number,
    out: CraftAccel,
  ): void => {
    rotatingFrameAccel(R, omega, p.h, vS, vH, scratchRot);
    let aS = scratchRot.aS;
    let aU = scratchRot.aU;
    let aH = scratchRot.aH;

    if (isFlycycle) {
      const targetSpeed = state.boostActive ? params.boostSpeedMps : params.cruiseSpeedMps;
      const wFwd = wishFwd * targetSpeed;
      const wLat = wishStr * targetSpeed;
      const vFwd = vS * cy + vU * sy;
      const vLat = -vS * sy + vU * cy;
      const fwdGain = state.boostActive ? 3.2 : 2.2;
      const maxFwdA = state.boostActive ? params.boostThrustAccelMps2 : params.thrustAccelMps2;
      const aFwd = Math.max(-maxFwdA, Math.min(maxFwdA, (wFwd - vFwd) * fwdGain));
      const aLat = (wLat - vLat) * params.lateralGripPerS;
      aS += aFwd * cy - aLat * sy;
      aU += aFwd * sy + aLat * cy;

      // Predictive terrain-following look-ahead & slope feedforward for upslopes at speed
      // (zero-alloc, never dips below current underfoot support so ridge crests and flat water stay steady).
      let effectiveSupH = supH;
      let slopeVelH = 0;
      if (ground || water) {
        const hSpd = Math.sqrt(vS * vS + vU * vU);
        if (Number.isFinite(hSpd) && hSpd > 5) {
          const leadM = Math.min(FLYCYCLE_LOOKAHEAD_MAX_M, hSpd * FLYCYCLE_LOOKAHEAD_S);
          const invSpd = leadM / hSpd;
          const rEffLocal = Math.max(MIN_AXIS_CLEARANCE_M, R - p.h);
          scratchAheadPos.ts0 = p.ts0;
          scratchAheadPos.s = p.s + (R / rEffLocal) * (vS * invSpd);
          scratchAheadPos.u = p.u + vU * invSpd;
          scratchAheadPos.h = p.h;
          wrapPos(scratchAheadPos, C);
          const aheadSup = sampleCraftSupport(scratchAheadPos, ground, water, scratchAheadSupport);
          if (aheadSup.supportH > supH) {
            const rawRise = aheadSup.supportH - supH;
            const rise = Math.min(rawRise, FLYCYCLE_LOOKAHEAD_MAX_RISE_M);
            effectiveSupH = supH + rise * 0.35;
            // Track rideable hills smoothly without launching off sheer vertical steps,
            // and fade feedforward out once above hover trim.
            const rawSlope = rawRise / leadM;
            const effSlope = rawSlope <= 0.65 ? Math.min(rawSlope, 0.35) : 0.15;
            const trimHeadroom = Math.max(
              0,
              1 - Math.max(0, p.h - (effectiveSupH + aux.hoverTrimM)) / 1.0,
            );
            slopeVelH = Math.min(16, effSlope * hSpd) * trimHeadroom;
          }
        }
      }

      // Critically damped ground-effect cushion over terrain & surface water (active even on vacuum
      // rings), smoothly feathered across [FLYCYCLE_CUSHION_FULL_M, FLYCYCLE_CUSHION_FADE_END_M]
      // so cresting hills or hopping never hits a vertical acceleration discontinuity.
      const targetH = effectiveSupH + aux.hoverTrimM;
      const altAboveTarget = p.h - targetH;
      if (altAboveTarget < FLYCYCLE_CUSHION_FADE_END_M) {
        let cushionWeight = 1;
        if (altAboveTarget > FLYCYCLE_CUSHION_FULL_M) {
          const t =
            (altAboveTarget - FLYCYCLE_CUSHION_FULL_M) /
            (FLYCYCLE_CUSHION_FADE_END_M - FLYCYCLE_CUSHION_FULL_M);
          cushionWeight = 1 - t * t * (3 - 2 * t);
        }
        const k = params.hoverOmegaRadS * params.hoverOmegaRadS;
        const c = 2 * params.hoverDampingRatio * params.hoverOmegaRadS;
        const gravCancel = Number.isFinite(scratchRot.aH) ? -scratchRot.aH : 0;
        const rawHover = gravCancel + k * (targetH - p.h) + c * (slopeVelH - vH);
        const hopping = aux.hopCooldownS > 0.15 && vH > 0;
        const minHover = hopping ? 0 : -0.5 * gMps2;
        aH += Math.max(minHover, rawHover) * cushionWeight;
      }
    } else {
      const rho = airDensityAt(ring, p.h);
      if (rho > 0) {
        const drag = params.dragPerS * rho;
        aS -= drag * vS;
        aU -= drag * vU;
        aH -= drag * vH;
        // Atmospheric VTOL lift & station-keeping smoothly balances apparent ring gravity whenever
        // inside air and not actively descending; in vacuum (rho === 0) zero stabilizers apply.
        if (!descend && Number.isFinite(scratchRot.aH)) {
          const liftAuth = Math.min(1, rho / 0.1);
          aH += -scratchRot.aH * liftAuth;
          if (!shipHasThrust) {
            aH -= vH * SHIP_ATMO_HOVER_DAMP_PER_S * liftAuth;
          }
        }
      }
      if (shipHasThrust) {
        let thrustMag = shipBaseThrustMag;
        if (state.boostActive) {
          if (rho < SHIP_PULSE_AIR_THRESHOLD) {
            const t = 1 - rho / SHIP_PULSE_AIR_THRESHOLD;
            const pulseBlend = t * t * (3 - 2 * t);
            thrustMag = shipBoostThrustMag + (shipPulseThrustMag - shipBoostThrustMag) * pulseBlend;
          } else {
            thrustMag = shipBoostThrustMag;
          }
        }
        aS += shipDirS * thrustMag;
        aU += shipDirU * thrustMag;
        aH += shipDirH * thrustMag;
      }
    }

    out.aS = aS;
    out.aU = aU;
    out.aH = aH;
  };

  // Adaptive RK2 substep count (1..16) driven by hover frequency & angular arc rate.
  const rEff0 = Math.max(MIN_AXIS_CLEARANCE_M, R - state.pos.h);
  let steps = 1;
  if (isFlycycle && params.hoverOmegaRadS > 0) {
    steps = Math.max(steps, Math.ceil((dtS * params.hoverOmegaRadS) / 0.25));
  }
  const arcSteps = Math.ceil((Math.abs(state.velS) * dtS) / (rEff0 * 0.002));
  if (arcSteps > steps) steps = arcSteps;
  if (steps > 16) steps = 16;

  const hDt = dtS / steps;
  for (let i = 0; i < steps; i++) {
    const sup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    const supH = sup.supportH;
    const h0 = state.pos.h;
    const vS0 = state.velS;
    const vU0 = state.velU;
    const vH0 = state.velH;
    const rEff1 = Math.max(MIN_AXIS_CLEARANCE_M, R - h0);

    evalAccel(state.pos, vS0, vU0, vH0, supH, scratchA1);

    // Midpoint estimate at t + 0.5 * hDt.
    const halfDt = 0.5 * hDt;
    const midVS = clampVel(vS0 + scratchA1.aS * halfDt);
    const midVU = clampVel(vU0 + scratchA1.aU * halfDt);
    const midVH = clampVel(vH0 + scratchA1.aH * halfDt);
    scratchMidPos.ts0 = state.pos.ts0;
    scratchMidPos.s = state.pos.s + (R / rEff1) * vS0 * halfDt;
    scratchMidPos.u = state.pos.u + vU0 * halfDt;
    scratchMidPos.h = Math.min(maxH, h0 + vH0 * halfDt);
    sanitisePos(scratchMidPos, h0);
    wrapPos(scratchMidPos, C);

    const midSupH = isFlycycle
      ? sampleCraftSupport(scratchMidPos, ground, water, scratchSupport).supportH
      : supH;
    evalAccel(scratchMidPos, midVS, midVU, midVH, midSupH, scratchA2);

    const rEffMid = Math.max(MIN_AXIS_CLEARANCE_M, R - scratchMidPos.h);
    const subStartTs0 = state.pos.ts0;
    const subStartS = state.pos.s;
    const subStartU = state.pos.u;
    const stepDS = (R / rEffMid) * midVS * hDt;
    const stepDU = midVU * hDt;
    state.pos.s += stepDS;
    state.pos.u += stepDU;
    state.pos.h += midVH * hDt;
    sanitisePos(state.pos, h0);
    wrapPos(state.pos, C);

    state.velS = clampVel(vS0 + scratchA2.aS * hDt);
    state.velU = clampVel(vU0 + scratchA2.aU * hDt);
    state.velH = clampVel(vH0 + scratchA2.aH * hDt);

    const endSup = sampleCraftSupport(state.pos, ground, water, scratchSupport);
    let floorSupportH = endSup.supportH;
    // High-speed swept anti-tunneling: prevent fast ship/flycycle steps from cutting through hills/ridges.
    if (ground !== null || water !== null) {
      const horizStep = Math.hypot(stepDS, stepDU);
      if (Number.isFinite(horizStep) && horizStep > CRAFT_SWEEP_STEP_M) {
        const sweepSamples = Math.min(
          MAX_CRAFT_SWEEP_SAMPLES,
          Math.ceil(horizStep / CRAFT_SWEEP_STEP_M),
        );
        const endH = state.pos.h;
        for (let k = 1; k < sweepSamples; k++) {
          const frac = k / sweepSamples;
          const pS = subStartS + stepDS * frac;
          const pU = subStartU + stepDU * frac;
          const lineH = h0 + (endH - h0) * frac;
          if (!Number.isFinite(pS) || !Number.isFinite(pU) || !Number.isFinite(lineH)) continue;
          scratchSweptPos.ts0 = subStartTs0;
          scratchSweptPos.s = pS;
          scratchSweptPos.u = pU;
          scratchSweptPos.h = lineH;
          wrapPos(scratchSweptPos, C);
          const midSup = sampleCraftSupport(scratchSweptPos, ground, water, scratchAheadSupport);
          if (lineH < midSup.supportH + params.minClearanceM && midSup.supportH > floorSupportH) {
            floorSupportH = midSup.supportH;
          }
        }
      }
    }
    enforceEnvelopes(
      state.pos,
      state,
      floorSupportH,
      params.minClearanceM,
      maxH,
      maxU,
      maxSpeedMps,
    );
  }

  updateTelemetry(state, ring, omega, ground, water, params.minClearanceM, aux.hoverTrimM);

  // First-person comfort-clamped banking roll (positive into right turns, <= 0.22 rad).
  const horizSpeed = Math.hypot(state.velS, state.velU);
  const maxRoll =
    Math.min(MAX_COMFORT_ROLL_RAD, params.maxRollRad) *
    (reducedMotion ? REDUCED_MOTION_ROLL_SCALE : 1);
  let targetRoll = 0;
  if (horizSpeed >= 0.5 && maxRoll > 0) {
    const yawRate = aux.hasPrevYaw ? wrapAngle(yaw - aux.prevYaw) / dtS : 0;
    const speedFactor = Math.min(1, horizSpeed / 10);
    const rawRoll = (yawRate * 0.18 + str * 0.16) * speedFactor;
    targetRoll = Math.max(-maxRoll, Math.min(maxRoll, rawRoll));
  }
  const rollBlend = 1 - Math.exp(-10 * dtS);
  state.rollRad += (targetRoll - state.rollRad) * rollBlend;
  if (horizSpeed < 0.5 && Math.abs(state.rollRad) < 1e-4) state.rollRad = 0;
  if (Math.abs(state.rollRad) > maxRoll) state.rollRad = Math.sign(state.rollRad) * maxRoll;

  const dv = Math.hypot(state.velS - prevVelS, state.velU - prevVelU, state.velH - prevVelH);
  state.discontinuity = dv > DISCONTINUITY_DELTA_SPEED_MPS;

  aux.prevYaw = yaw;
  aux.hasPrevYaw = true;
  aux.prevAscend = ascend;
  aux.hopCooldownS = Math.max(0, aux.hopCooldownS - dtS);
  return state;
}

/**
 * Advances `state` in place by one tick `dtS` under `controls`, mutating `state` with zero
 * heap allocations on the steady path (accelerating null-ground/water mounted tiers via WASM).
 */
export function stepCraft(
  state: CraftState,
  ring: RingSpec,
  ground: Ground | null,
  water: Water | null,
  rawControls: Readonly<CraftControls>,
  rawDtS: number,
  tuning: CraftTuning = DEFAULT_CRAFT_TUNING,
): CraftState {
  if (!Number.isFinite(rawDtS) || rawDtS <= 0 || !canStep(state, ring)) return state;
  // Clamp before dispatch so the WASM kernel and the TS reference integrate the same tick.
  const dtS = Math.min(rawDtS, MAX_CRAFT_STEP_DT_S);
  const controls = safeControls(rawControls);
  if (state.tier === 'flycycle' || state.tier === 'ship') {
    const aux = getAux(state);
    const tierTuning = tuningFor(tuning, state.tier);
    if (ground === null && water === null) {
      if (runCraftStepWasm(state, aux, ring, controls, dtS, 1, tierTuning)) {
        return state;
      }
    } else if (
      runCraftLiveStepWasm(
        state,
        aux,
        ring,
        ground,
        water,
        controls,
        dtS,
        sampleCraftSupport,
        tierTuning,
      )
    ) {
      return state;
    }
  }
  return stepCraftTs(state, ring, ground, water, controls, dtS, tuning);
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

/**
 * Batched free-space craft trajectory stepper (`ground === null && water === null`): steps `ticks`
 * consecutive fixed-`dtS` RK2 ticks in a single synchronous WASM call (or TS fallback).
 */
export function stepCraftTrajectory(
  state: CraftState,
  ring: RingSpec,
  rawControls: Readonly<CraftControls>,
  rawDtS: number,
  ticks: number,
  tuning: CraftTuning = DEFAULT_CRAFT_TUNING,
): CraftState {
  if (!Number.isFinite(rawDtS) || rawDtS <= 0 || !Number.isFinite(ticks) || ticks <= 0) {
    return state;
  }
  if (!canStep(state, ring)) return state;
  const count = Math.min(Math.floor(ticks), MAX_CRAFT_TRAJECTORY_TICKS);
  if (count <= 0) return state;
  const dtS = Math.min(rawDtS, MAX_CRAFT_STEP_DT_S);
  const controls = safeControls(rawControls);
  if (
    (state.tier === 'flycycle' || state.tier === 'ship') &&
    runCraftStepWasm(
      state,
      getAux(state),
      ring,
      controls,
      dtS,
      count,
      tuningFor(tuning, state.tier),
    )
  ) {
    return state;
  }
  return stepCraftTrajectoryTs(state, ring, controls, dtS, count, tuning);
}
