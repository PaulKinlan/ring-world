// Shared types, constants, WeakMap aux state, pre-allocated scratch buffers, and support/envelope helpers.
import type { Ground, RingPos, RingSpec, Water } from '@arcward/core';
import { wrapPos } from '../../core/pos.ts';
import { STANDARD_GRAVITY_MPS2 } from '../../player/capsule.ts';
import { isSurfaceWater } from '../../water/state.ts';
import { airDensityAt, craftAxisClearanceM, rotatingFrameAccel } from '../physics.ts';
import { DEFAULT_CRAFT_TUNING } from '../tuning.ts';
import type {
  CraftAccel,
  CraftControls,
  CraftState,
  CraftTier,
  CraftTierParams,
} from '../types.ts';

export const MAX_CRAFT_VEL_MPS = 1e7;
export const CRAFT_SWEEP_STEP_M = 2.0;
export const MAX_CRAFT_SWEEP_SAMPLES = 8;

/**
 * Longest tick one call integrates, seconds. The fixed sim tick is 1/60 s; a host stall
 * (tab sleep, debugger) handing over seconds would otherwise blow up the flycycle hover
 * spring, whose 16-substep cap cannot keep `omega * dt` small, and fling the craft.
 */
export const MAX_CRAFT_STEP_DT_S = 0.25;
/** Most ticks one trajectory call steps (about 18 minutes at 60 Hz). */
export const MAX_CRAFT_TRAJECTORY_TICKS = 65_536;

export type CraftTuning = Readonly<Record<Exclude<CraftTier, 'none'>, CraftTierParams>>;

export interface StepAux {
  hoverTrimM: number;
  prevYaw: number;
  hasPrevYaw: boolean;
  prevAscend: boolean;
  hopCooldownS: number;
}

export interface SupportSample {
  groundH: number;
  supportH: number;
  overWater: boolean;
}

export const NEUTRAL_CONTROLS: Readonly<CraftControls> = {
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

const auxMap = new WeakMap<CraftState, StepAux>();

export const scratchSupport: SupportSample = { groundH: 0, supportH: 0, overWater: false };
export const scratchAheadSupport: SupportSample = { groundH: 0, supportH: 0, overWater: false };
export const scratchSweptPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchRot: CraftAccel = { aS: 0, aU: 0, aH: 0 };
export const scratchA1: CraftAccel = { aS: 0, aU: 0, aH: 0 };
export const scratchA2: CraftAccel = { aS: 0, aU: 0, aH: 0 };
export const scratchMidPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchAheadPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchSweepFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchSweepTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export function getAux(state: CraftState): StepAux {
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

/** True for the four craft tiers (rejects corrupted strings and prototype keys). */
export function isCraftTier(tier: unknown): tier is CraftTier {
  return tier === 'none' || tier === 'suit' || tier === 'flycycle' || tier === 'ship';
}

/** `tuning` when it has its own parameter object for `tier`, else the default tuning. */
export function tuningFor(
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
export function safeControls(
  controls: Readonly<CraftControls> | null | undefined,
): Readonly<CraftControls> {
  return controls !== null && typeof controls === 'object' ? controls : NEUTRAL_CONTROLS;
}

/** True when `state` and `ring` are objects a step can read (`state.pos` included). */
export function canStep(
  state: CraftState | null | undefined,
  ring: RingSpec | null | undefined,
): boolean {
  return (
    state !== null &&
    typeof state === 'object' &&
    state.pos !== null &&
    typeof state.pos === 'object' &&
    ring !== null &&
    typeof ring === 'object'
  );
}

export function clampFinite(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(hi, Math.max(lo, v));
}

export function clampVel(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v > MAX_CRAFT_VEL_MPS) return MAX_CRAFT_VEL_MPS;
  if (v < -MAX_CRAFT_VEL_MPS) return -MAX_CRAFT_VEL_MPS;
  return v;
}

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

export function advanceCapacitor(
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

export function enforceEnvelopes(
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

export function updateTelemetry(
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
  const rot = rotatingFrameAccel(
    ring.radiusM,
    omega,
    state.pos.h,
    state.velS,
    state.velH,
    scratchRot,
    craftAxisClearanceM(ring),
  );
  state.effectiveG = -rot.aH / STANDARD_GRAVITY_MPS2;
}

export function sanitiseState(state: CraftState, circumferenceM: number): void {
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
