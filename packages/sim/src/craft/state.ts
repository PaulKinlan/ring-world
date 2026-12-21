// Per-world craft runtime state and public mount/dismount/tier helpers
// (docs/tasks/sim-flycycle-and-boost.md, Refs #331).
import type { Ground, RingPos, RingSpec, Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import { wrapPos } from '../core/pos.ts';
import type { World } from '../core/types.ts';
import { activeSpinRing, copyPos, getBaseFovRad } from '../core/world.ts';
import { createFlatGround, EYE_HEIGHT_M, STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import { getPlayerGround } from '../player/system.ts';
import { isTraversalFeelEnabled } from '../player/traversal-feel.ts';
import { activeWater, dryWaterState, getWaterState, waterEnabled } from '../water/state.ts';
import {
  type CraftVehicleAttitude,
  createCraftVehicleAttitude,
  resetCraftVehicleAttitude,
} from './attitude.ts';
import { setCraftControllingView } from './control.ts';
import {
  CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
  CRAFT_OPTION_B_WINDOW_FLOOR_FLYCYCLE_M,
  CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M,
  isCraftPosOverOptionBWindow,
  SHIP_SUMMON_CLEARANCE_M,
} from './envelope.ts';
import { airDensityAt, craftAxisClearanceM, ringOmegaRadS, rotatingFrameAccel } from './physics.ts';
import {
  createCraftState,
  isCraftTier,
  resetCraftAux,
  sampleCraftSupport,
  sanitisePos,
} from './step.ts';
import { DEFAULT_CRAFT_TUNING } from './tuning.ts';
import type { CraftAccel, CraftState, CraftTier, MountedCraftTier } from './types.ts';

export interface CraftRuntime {
  state: CraftState;
  customGround: Ground | null;
  lastRing: RingSpec | null;
  lastEyePos: RingPos;
  hasLastEye: boolean;
  /** Armed at the end of an airborne walk tick so an initial grounded jump never triggers suit dash. */
  wasAirborne: boolean;
  /** True while craft temporarily owns an airborne suit-dash arc until touchdown. */
  suitDashActive: boolean;
  /** True when the last tick had boostActive=true (used to emit low-frequency `craft.boost.start`). */
  prevBoostActive: boolean;
  /** Accessibility comfort flag attenuating first-person craft banking roll (`30-accessibility`). */
  reducedMotion: boolean;
  /** Remaining smooth hover-settle damping window after mounting a craft, seconds. */
  summonSettleS: number;
  /** Previous tick Mach number for rising-edge transonic boom detection. */
  prevMach: number;
  /** Independent vehicle heading, pitch, and bank-to-turn attitude state (#7184). */
  attitude: CraftVehicleAttitude;
}

const runtimes = new WeakMap<World, CraftRuntime>();
const scratchRot: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const FALLBACK_FLAT_GROUND = createFlatGround(64, 0);

function isWorldObject(world: World | null | undefined): world is World {
  return world != null && typeof world === 'object';
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from deterministic craft state transitions.
  }
}

function hasValidRingDims(ring: RingSpec | null | undefined): boolean {
  return (
    ring != null &&
    typeof ring === 'object' &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0
  );
}

export function peekCraftRuntime(world: World): CraftRuntime | undefined {
  if (!isWorldObject(world)) return undefined;
  return runtimes.get(world);
}

export function getOrCreateCraftRuntime(world: World): CraftRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    const C = world.ring?.circumferenceM ?? 64;
    const vp = world.view?.pos;
    const footPos: RingPos = {
      ts0: vp?.ts0 ?? 0,
      s: vp?.s ?? 0,
      u: vp?.u ?? 0,
      h: (vp?.h ?? EYE_HEIGHT_M) - EYE_HEIGHT_M,
    };
    rt = {
      state: createCraftState(footPos, C, 'none'),
      customGround: null,
      lastRing: world.ring ?? null,
      lastEyePos: { ts0: 0, s: 0, u: 0, h: 0 },
      hasLastEye: false,
      wasAirborne: false,
      suitDashActive: false,
      prevBoostActive: false,
      reducedMotion: false,
      summonSettleS: 0,
      prevMach: 0,
      attitude: createCraftVehicleAttitude(world.view?.yaw ?? 0),
    };
    runtimes.set(world, rt);
  }
  return rt;
}

export function resolveCraftGround(rt: CraftRuntime, world: World, ring: RingSpec): Ground {
  if (rt.customGround) return rt.customGround;
  if (!hasValidRingDims(ring)) return FALLBACK_FLAT_GROUND;
  return getPlayerGround(world, ring);
}

export function resolveCraftWater(world: World, ring: RingSpec): Water | null {
  if (!waterEnabled(world) || !hasValidRingDims(ring)) return null;
  return activeWater(world);
}

/** Returns the live craft state for `world`, or `null` when craft has never been activated. */
export function getCraftState(world: World): Readonly<CraftState> | null {
  if (!isWorldObject(world)) return null;
  return runtimes.get(world)?.state ?? null;
}

/** True when `world` currently has a mounted craft (`'flycycle'` or `'ship'`). */
export function isCraftMounted(world: World): boolean {
  if (!isWorldObject(world)) return false;
  return runtimes.get(world)?.state.mounted ?? false;
}

/** Attaches a test/host `Ground` override for craft queries (`null` falls back to `getPlayerGround`). */
export function setCraftGround(world: World, ground: Ground | null): void {
  if (!isWorldObject(world)) return;
  getOrCreateCraftRuntime(world).customGround = ground ?? null;
}

function refreshMountTelemetry(rt: CraftRuntime, world: World, tier: CraftTier): void {
  const ring = world.ring;
  if (!ring) return;
  const physRing = activeSpinRing(world) ?? ring;
  const ground = resolveCraftGround(rt, world, ring);
  const water = resolveCraftWater(world, ring);
  const sup = sampleCraftSupport(rt.state.pos, ground, water);
  rt.state.overWater = sup.overWater;
  const rawAgl = rt.state.pos.h - sup.supportH;
  rt.state.altAglM = Number.isFinite(rawAgl) ? Math.max(0, rawAgl) : 0;
  rt.state.airDensity = airDensityAt(physRing, rt.state.pos.h);
  const omega = ringOmegaRadS(physRing);
  const rot = rotatingFrameAccel(
    physRing.radiusM,
    omega,
    rt.state.pos.h,
    rt.state.velS,
    rt.state.velH,
    scratchRot,
    craftAxisClearanceM(physRing),
  );
  rt.state.effectiveG = -rot.aH / STANDARD_GRAVITY_MPS2;
  world.spin.effectiveG = rt.state.effectiveG;
  if (tier === 'flycycle') {
    rt.state.grounded = rt.state.altAglM <= DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM + 0.6;
  } else if (tier === 'ship') {
    rt.state.grounded = rt.state.altAglM <= DEFAULT_CRAFT_TUNING.ship.minClearanceM + 0.05;
  }
}

/** Mounts the player into `'flycycle'` or `'ship'`, placing craft datum cleanly above support. */
export function mountCraft(world: World, tier: MountedCraftTier): void {
  // Only the two mounted tiers have mount tuning; anything else (a corrupted string, a
  // prototype key) would read undefined parameters and write NaN into the view.
  if (!isWorldObject(world) || (tier !== 'flycycle' && tier !== 'ship')) return;
  const rt = getOrCreateCraftRuntime(world);
  const prevTier = rt.state.tier;
  const wasMounted = rt.state.mounted;
  const params = DEFAULT_CRAFT_TUNING[tier];
  const prevEyeOffset =
    wasMounted && (prevTier === 'flycycle' || prevTier === 'ship')
      ? DEFAULT_CRAFT_TUNING[prevTier].eyeOffsetM
      : EYE_HEIGHT_M;

  const ring = world.ring;
  const C =
    ring && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : 64;
  const vp = world.view?.pos;
  rt.state.pos.ts0 = vp?.ts0 ?? 0;
  rt.state.pos.s = vp?.s ?? 0;
  rt.state.pos.u = vp?.u ?? 0;
  rt.state.pos.h = (vp?.h ?? prevEyeOffset) - prevEyeOffset;
  sanitisePos(rt.state.pos);
  wrapPos(rt.state.pos, C);
  if (ring) {
    const ground = resolveCraftGround(rt, world, ring);
    const water = resolveCraftWater(world, ring);
    const sup = sampleCraftSupport(rt.state.pos, ground, water);
    const overOptBWindow = isCraftPosOverOptionBWindow(ring, rt.state.pos);
    let summonClearanceM =
      tier === 'flycycle'
        ? params.hoverTargetM
        : !wasMounted
          ? Math.max(params.minClearanceM, SHIP_SUMMON_CLEARANCE_M)
          : params.minClearanceM;
    if (overOptBWindow) {
      const winFloor =
        tier === 'ship'
          ? CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M
          : CRAFT_OPTION_B_WINDOW_FLOOR_FLYCYCLE_M;
      if (winFloor > summonClearanceM) summonClearanceM = winFloor;
    }
    let minMountH = sup.supportH + summonClearanceM;
    if (ring.ends === 'caps' && Number.isFinite(ring.radiusM) && ring.radiusM > 0) {
      const maxInteriorH = ring.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC;
      minMountH = Math.min(minMountH, maxInteriorH);
      if (rt.state.pos.h > maxInteriorH) rt.state.pos.h = maxInteriorH;
    }
    if (rt.state.pos.h < minMountH) rt.state.pos.h = minMountH;
  }

  // Carry bounded horizontal momentum smoothly when switching directly between mounted craft
  // tiers (e.g. Flycycle -> Ship takeoff or Ship -> Flycycle glide), clamping to the new tier's
  // cruise envelope so downshifting from Mach speed stays safe and controllable (#331).
  let carryVelS = 0;
  let carryVelU = 0;
  if (wasMounted && prevTier !== tier) {
    const rawS = Number.isFinite(rt.state.velS) ? rt.state.velS : 0;
    const rawU = Number.isFinite(rt.state.velU) ? rt.state.velU : 0;
    const hSpd = Math.hypot(rawS, rawU);
    if (Number.isFinite(hSpd) && hSpd > 0) {
      const cap = params.cruiseSpeedMps;
      const scale = hSpd > cap ? cap / hSpd : 1;
      carryVelS = rawS * scale;
      carryVelU = rawU * scale;
    }
  }

  rt.state.tier = tier;
  rt.state.mounted = true;
  rt.state.velS = carryVelS;
  rt.state.velU = carryVelU;
  rt.state.velH = 0;
  rt.state.rollRad = 0;
  rt.state.boostActive = false;
  rt.state.discontinuity = true;
  rt.wasAirborne = false;
  rt.suitDashActive = false;
  rt.prevBoostActive = false;
  rt.summonSettleS = 0.65;
  rt.prevMach = 0;
  rt.lastRing = ring;
  resetCraftAux(rt.state, params.hoverTargetM);
  resetCraftVehicleAttitude(rt.attitude, world.view?.yaw ?? 0);
  dryWaterState(getWaterState(world));
  setCraftControllingView(world, true);

  // Sync camera eye cleanly to the craft eye datum.
  if (world.view?.pos) {
    world.view.pos.ts0 = rt.state.pos.ts0;
    world.view.pos.s = rt.state.pos.s;
    world.view.pos.u = rt.state.pos.u;
    world.view.pos.h = rt.state.pos.h + params.eyeOffsetM;
    if (world.view.prev) copyPos(world.view.pos, world.view.prev);
    copyPos(world.view.pos, rt.lastEyePos);
    rt.hasLastEye = true;
  } else {
    rt.hasLastEye = false;
  }

  refreshMountTelemetry(rt, world, tier);

  if (prevTier !== tier) {
    safeObsEvent('craft.tier', { from: prevTier, to: tier });
  }
  if (!wasMounted || prevTier !== tier) {
    safeObsEvent('craft.mount', { tier });
  }
}

/** Dismounts any mounted craft and restores player eye height cleanly above support. */
export function dismountCraft(world: World): void {
  if (!isWorldObject(world)) return;
  const rt = runtimes.get(world);
  if (!rt?.state.mounted) return;
  const prevTier = rt.state.tier;
  const ring = world.ring;

  sanitisePos(rt.state.pos);
  let footH = rt.state.pos.h;
  if (ring) {
    const C =
      Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 64;
    wrapPos(rt.state.pos, C);
    const ground = resolveCraftGround(rt, world, ring);
    const water = resolveCraftWater(world, ring);
    const sup = sampleCraftSupport(rt.state.pos, ground, water);
    footH = Math.max(sup.supportH, footH);
    rt.state.pos.h = footH;
  }

  rt.state.pos.h = footH;
  rt.state.tier = 'none';
  rt.state.mounted = false;
  rt.state.velS = 0;
  rt.state.velU = 0;
  rt.state.velH = 0;
  rt.state.rollRad = 0;
  rt.state.boostActive = false;
  rt.state.discontinuity = true;
  rt.hasLastEye = false;
  rt.wasAirborne = false;
  rt.suitDashActive = false;
  rt.prevBoostActive = false;
  rt.summonSettleS = 0;
  rt.prevMach = 0;
  resetCraftAux(rt.state);
  resetCraftVehicleAttitude(rt.attitude, world.view?.yaw ?? 0);
  setCraftControllingView(world, false);

  if (world.view?.pos) {
    world.view.pos.ts0 = rt.state.pos.ts0;
    world.view.pos.s = rt.state.pos.s;
    world.view.pos.u = rt.state.pos.u;
    world.view.pos.h = footH + EYE_HEIGHT_M;
    if (isTraversalFeelEnabled(world)) {
      world.view.fovRad = getBaseFovRad(world);
    }
    if (world.view.prev) copyPos(world.view.pos, world.view.prev);
  }

  safeObsEvent('craft.dismount', { tier: prevTier });
}

/** Switches the player's craft tier, mounting/dismounting and emitting lifecycle obs events. */
export function setCraftTier(world: World, tier: CraftTier): void {
  if (!isWorldObject(world) || !isCraftTier(tier)) return;
  if (tier === 'flycycle' || tier === 'ship') {
    mountCraft(world, tier);
    return;
  }
  if (tier !== 'none' && tier !== 'suit') return;
  const rt = getOrCreateCraftRuntime(world);
  const prevTier = rt.state.tier;
  if (rt.state.mounted) {
    dismountCraft(world);
  }
  rt.state.tier = tier;
  rt.state.mounted = false;
  rt.state.boostActive = false;
  rt.state.rollRad = 0;
  rt.wasAirborne = false;
  rt.suitDashActive = false;
  rt.prevBoostActive = false;
  rt.hasLastEye = false;
  rt.prevMach = 0;
  setCraftControllingView(world, false);
  if (prevTier !== tier) {
    rt.state.discontinuity = true;
    safeObsEvent('craft.tier', { from: prevTier, to: tier });
  }
}

/** Updates per-world comfort banking roll attenuation (`reducedMotion`) for personal craft. */
export function setCraftReducedMotion(world: World, reducedMotion: boolean): void {
  if (!isWorldObject(world)) return;
  const rt = getOrCreateCraftRuntime(world);
  rt.reducedMotion = Boolean(reducedMotion);
}

/** Returns whether craft comfort banking roll attenuation (`reducedMotion`) is active for `world`. */
export function getCraftReducedMotion(world: World): boolean {
  if (!isWorldObject(world)) return false;
  return runtimes.get(world)?.reducedMotion ?? false;
}

/** Returns the live independent vehicle attitude (`headingYawRad`, `pitchRad`, `bankRollRad`) for `world`. */
export function getCraftVehicleAttitude(world: World): Readonly<CraftVehicleAttitude> | null {
  if (!isWorldObject(world)) return null;
  return runtimes.get(world)?.attitude ?? null;
}
