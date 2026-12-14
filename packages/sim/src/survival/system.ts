// Auto-discovered M5 opt-in Survival system (`order: 230`, strictly dormant unless
// `?flags=survival` or `setSurvivalEnabled(world, true)`).
import { deltaPosS, INPUT_BUTTONS, type RingPos, type RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringNowS } from '../clock/clock.ts';
import type { System, World } from '../core/types.ts';
import { DEFAULT_FOV_RAD, teleport } from '../core/world.ts';
import { airDensityAt } from '../craft/physics.ts';
import { getCraftState } from '../craft/state.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState } from '../player/system.ts';
import { getGliderState } from '../thermals/state.ts';
import { activeWater, getWaterState } from '../water/state.ts';
import {
  isSurvivalPosOnOptionBWindow,
  isSurvivalVacuumRing,
  snapSurvivalPosToLandStripInto,
  wrapSurvivalAbsS,
} from './exposure.ts';
import { computeAlertLevel, createSurvivalState, stepSurvivalState } from './model.ts';
import { DEFAULT_SURVIVAL_TUNING } from './tuning.ts';
import {
  SIM_SURVIVAL_FLAG,
  type SurvivalEnvironmentInput,
  type SurvivalState,
  type SurvivalStepInputs,
} from './types.ts';

interface SurvivalRuntime {
  readonly state: SurvivalState;
  lastRing: RingSpec | null;
  enabledOverride: boolean | undefined;
  envOverride: SurvivalEnvironmentInput | null;
  arrivalPos: RingPos | null;
  shelterPos: RingPos | null;
  shelterRadiusM: number;
  wasGrounded: boolean;
  prevVelH: number;
  prevFootH: number;
  prevViewH: number;
  hasPrevPose: boolean;
}

const runtimes = new WeakMap<World, SurvivalRuntime>();
const scratchLight = createLightSample();
const scratchRespawnRawPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchRespawnPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchInputs: SurvivalStepInputs = {
  altitudeM: 0,
  exerting: false,
  inWater: false,
  inFreshwater: false,
  sheltered: false,
  pressurized: false,
  airDensity: 1,
  sunVisible: 1,
  biomeHeatC: 0,
  precipCooling: 0,
  windMps: 0,
  stalledPlate: false,
  breachProximity: 0,
  landingSpeedMps: 0,
  fallDampingFactor: 1,
  crouchDrink: false,
};

function copyFinitePos(pos: Readonly<RingPos> | null | undefined): RingPos | null {
  if (!isFinitePos(pos)) return null;
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

function getOrCreateRuntime(world: World): SurvivalRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      state: createSurvivalState(world.flags.has(SIM_SURVIVAL_FLAG)),
      lastRing: world.ring,
      enabledOverride: undefined,
      envOverride: null,
      arrivalPos: copyFinitePos(world.view.pos),
      shelterPos: null,
      shelterRadiusM: DEFAULT_SURVIVAL_TUNING.defaultShelterRadiusM,
      wasGrounded: true,
      prevVelH: 0,
      prevFootH: 0,
      prevViewH: 0,
      hasPrevPose: false,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function syncRingState(rt: SurvivalRuntime, world: World): boolean {
  if (rt.lastRing === world.ring) return false;
  rt.lastRing = world.ring;
  rt.arrivalPos = copyFinitePos(world.view.pos);
  rt.shelterPos = null;
  rt.state.shelterPos = null;
  rt.wasGrounded = true;
  rt.prevVelH = 0;
  rt.prevFootH = 0;
  rt.prevViewH = 0;
  rt.hasPrevPose = false;
  return true;
}

/** Returns the ring's captured arrival position (never updated to later death locations). */
export function getSurvivalArrivalPos(world: World): RingPos | null {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  return copyFinitePos(rt.arrivalPos);
}

/** True when opt-in survival is active for `world`. */
export function survivalEnabled(world: World): boolean {
  const rt = runtimes.get(world);
  if (rt && rt.enabledOverride !== undefined) return rt.enabledOverride;
  return world.flags.has(SIM_SURVIVAL_FLAG);
}

/** Programmatically enables or disables survival (passing `undefined` defers back to `world.flags`). */
export function setSurvivalEnabled(world: World, enabled: boolean | undefined): void {
  const rt = getOrCreateRuntime(world);
  rt.enabledOverride = enabled;
  rt.state.active = survivalEnabled(world);
}

/** Returns the zero-allocation per-world survival snapshot. */
export function getSurvivalState(world: World): SurvivalState {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  rt.state.active = survivalEnabled(world);
  return rt.state;
}

/** Attaches environmental overrides (biome heat, rain chill, stalled plate, hull breach) or clears them. */
export function setSurvivalEnvironment(
  world: World,
  env: Partial<SurvivalEnvironmentInput> | null,
): void {
  const rt = getOrCreateRuntime(world);
  rt.envOverride = env ? { ...env } : null;
}

/** Sets or clears the active shelter position & safe warmth/respawn radius in metres. */
export function setSurvivalShelterPos(
  world: World,
  pos: Readonly<RingPos> | null,
  radiusM = DEFAULT_SURVIVAL_TUNING.defaultShelterRadiusM,
): void {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  if (
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    rt.shelterPos = null;
    rt.state.shelterPos = null;
    return;
  }
  if (!rt.shelterPos) {
    rt.shelterPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
  } else {
    rt.shelterPos.ts0 = pos.ts0;
    rt.shelterPos.s = pos.s;
    rt.shelterPos.u = pos.u;
    rt.shelterPos.h = pos.h;
  }
  rt.state.shelterPos = rt.shelterPos;
  if (Number.isFinite(radiusM) && radiusM > 0) {
    rt.shelterRadiusM = radiusM;
  }
}

function isNearShelter(world: World, rt: SurvivalRuntime): boolean {
  if (!rt.shelterPos || !world.ring) return false;
  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const ds = deltaPosS(world.view.pos, rt.shelterPos, C);
  const du = world.view.pos.u - rt.shelterPos.u;
  const dh = world.view.pos.h - EYE_HEIGHT_M - rt.shelterPos.h;
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) return false;
  const distSq = ds * ds + du * du + dh * dh;
  return distSq <= rt.shelterRadiusM * rt.shelterRadiusM;
}

function isFreshwaterKind(kind: string): boolean {
  return kind === 'river' || kind === 'stream' || kind === 'lake';
}

function isFinitePos(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Replenishes hydration when standing near/in freshwater (or explicitly from a flask). */
export function drinkFreshwater(world: World, amount = 35, allowCanteen = false): boolean {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  if (!survivalEnabled(world) || rt.state.needsRespawn) return false;
  const waterState = getWaterState(world);
  const dryRingSurface =
    world.ring != null &&
    (isSurvivalVacuumRing(world.ring) || isSurvivalPosOnOptionBWindow(world.ring, world.view.pos));
  let canDrink = allowCanteen || (!dryRingSurface && isFreshwaterKind(waterState.kind));
  if (!canDrink && !dryRingSurface && world.ring && isFinitePos(world.view.pos)) {
    const src = activeWater(world);
    if (src) {
      let sample: ReturnType<typeof src.waterAt> | null = null;
      try {
        sample = src.waterAt(world.view.pos.ts0, world.view.pos.s, world.view.pos.u);
      } catch {
        sample = null;
      }
      if (sample && Number.isFinite(sample.depthM) && sample.depthM > 0) {
        canDrink = isFreshwaterKind(sample.kind);
      }
    }
  }
  if (!canDrink) return false;
  const gain = Number.isFinite(amount) && amount > 0 ? amount : 0;
  const curHydration = Number.isFinite(rt.state.hydration) ? rt.state.hydration : 0;
  rt.state.hydration = Math.max(0, Math.min(100, curHydration + gain));
  rt.state.hazards.dehydrated = rt.state.hydration <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
  rt.state.alert = computeAlertLevel(rt.state, DEFAULT_SURVIVAL_TUNING);
  obs.event('survival.drink', { hydration: Math.round(rt.state.hydration) });
  return true;
}

/** Consumes native forage/food items to replenish nutrition and optional moisture. */
export function consumeNativeFood(world: World, nutritionGain = 40, hydrationGain = 0): boolean {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  if (!survivalEnabled(world) || rt.state.needsRespawn) return false;
  const nGain = Number.isFinite(nutritionGain) && nutritionGain > 0 ? nutritionGain : 0;
  const hGain = Number.isFinite(hydrationGain) && hydrationGain > 0 ? hydrationGain : 0;
  const curNutrition = Number.isFinite(rt.state.nutrition) ? rt.state.nutrition : 0;
  const curHydration = Number.isFinite(rt.state.hydration) ? rt.state.hydration : 0;
  rt.state.nutrition = Math.max(0, Math.min(100, curNutrition + nGain));
  rt.state.hydration = Math.max(0, Math.min(100, curHydration + hGain));
  rt.state.hazards.hungry = rt.state.nutrition <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
  rt.state.hazards.dehydrated = rt.state.hydration <= DEFAULT_SURVIVAL_TUNING.warningThreshold;
  rt.state.alert = computeAlertLevel(rt.state, DEFAULT_SURVIVAL_TUNING);
  obs.event('survival.eat', { nutrition: Math.round(rt.state.nutrition) });
  return true;
}

/** Warms up when inside the registered shelter sanctuary. */
export function restAtShelter(world: World): boolean {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  if (!survivalEnabled(world) || rt.state.needsRespawn || !isNearShelter(world, rt)) return false;
  rt.state.sheltered = true;
  rt.state.hazards.sheltered = true;
  const curWarmth = Number.isFinite(rt.state.warmth) ? rt.state.warmth : 0;
  const curHealth = Number.isFinite(rt.state.health) ? rt.state.health : 0;
  rt.state.warmth = Math.max(0, Math.min(100, curWarmth + 25));
  rt.state.health = Math.max(0, Math.min(100, curHealth + 10));
  rt.state.hazards.chilled =
    rt.state.warmth <= DEFAULT_SURVIVAL_TUNING.warningThreshold ||
    rt.state.ambientTempC < DEFAULT_SURVIVAL_TUNING.coldThresholdC;
  rt.state.alert = computeAlertLevel(rt.state, DEFAULT_SURVIVAL_TUNING);
  obs.event('survival.rest', { warmth: Math.round(rt.state.warmth) });
  return true;
}

/**
 * Non-destructive Option S3a wake recovery: teleports player cleanly back to their registered
 * camp/shelter (or ring arrival point when no camp exists; never respawns in place), clears
 * `needsRespawn`, and restores ~2/3 vitals.
 */
export function respawnAtShelter(world: World): boolean {
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  if (!survivalEnabled(world)) return false;
  if (rt.shelterPos) {
    scratchRespawnRawPos.ts0 = rt.shelterPos.ts0;
    scratchRespawnRawPos.s = rt.shelterPos.s;
    scratchRespawnRawPos.u = rt.shelterPos.u;
    scratchRespawnRawPos.h = rt.shelterPos.h + EYE_HEIGHT_M;
  } else if (rt.arrivalPos) {
    scratchRespawnRawPos.ts0 = rt.arrivalPos.ts0;
    scratchRespawnRawPos.s = rt.arrivalPos.s;
    scratchRespawnRawPos.u = rt.arrivalPos.u;
    scratchRespawnRawPos.h = rt.arrivalPos.h + EYE_HEIGHT_M;
  } else {
    scratchRespawnRawPos.ts0 = 0;
    scratchRespawnRawPos.s = 0;
    scratchRespawnRawPos.u = 0;
    scratchRespawnRawPos.h = EYE_HEIGHT_M;
  }
  snapSurvivalPosToLandStripInto(world.ring, scratchRespawnRawPos, scratchRespawnPos);
  const safeYaw = Number.isFinite(world.view.yaw) ? world.view.yaw : 0;
  const safePitch = Number.isFinite(world.view.pitch) ? world.view.pitch : 0;
  teleport(world, scratchRespawnPos, [safeYaw, safePitch]);
  world.view.fovRad = DEFAULT_FOV_RAD;
  const player = getPlayerState(world) as {
    velS: number;
    velU: number;
    velH: number;
    grounded: boolean;
  } | null;
  if (player) {
    player.velS = 0;
    player.velU = 0;
    player.velH = 0;
    player.grounded = true;
  }
  rt.state.health = DEFAULT_SURVIVAL_TUNING.respawnHealth;
  rt.state.hydration = DEFAULT_SURVIVAL_TUNING.respawnHydration;
  rt.state.nutrition = DEFAULT_SURVIVAL_TUNING.respawnNutrition;
  rt.state.warmth = DEFAULT_SURVIVAL_TUNING.respawnWarmth;
  rt.state.air = 100;
  rt.state.wetness = 0;
  rt.state.needsRespawn = false;
  rt.state.lastFallDamage = 0;
  rt.state.lastFallSpeedMps = 0;
  rt.state.hazards.dehydrated = false;
  rt.state.hazards.hungry = false;
  rt.state.hazards.chilled = false;
  rt.state.hazards.hypoxia = false;
  rt.state.hazards.overheated = false;
  rt.state.hazards.incapacitated = false;
  rt.state.hazards.fallImpact = false;
  rt.state.alert = computeAlertLevel(rt.state, DEFAULT_SURVIVAL_TUNING);
  rt.state.respawnCount++;
  rt.wasGrounded = true;
  rt.prevVelH = 0;
  rt.hasPrevPose = false;
  obs.event('survival.respawn', { respawnCount: rt.state.respawnCount });
  return true;
}

/** Auto-discovered survival sim system (`order: 230`). */
export const system: System = {
  name: 'survival',
  order: 230,
  tick(world: World, dtS: number): void {
    const rt = runtimes.get(world);
    const enabled =
      rt && rt.enabledOverride !== undefined
        ? rt.enabledOverride
        : world.flags.has(SIM_SURVIVAL_FLAG);
    if (!enabled) {
      if (rt) {
        syncRingState(rt, world);
        rt.state.active = false;
        rt.wasGrounded = true;
        rt.prevVelH = 0;
        rt.hasPrevPose = false;
      }
      return;
    }

    const activeRt = rt ?? getOrCreateRuntime(world);
    const ringChanged = syncRingState(activeRt, world);
    activeRt.state.active = true;
    const ring = world.ring;
    if (!ring) return;

    const rawViewH = Number.isFinite(world.view.pos.h) ? world.view.pos.h : EYE_HEIGHT_M;
    const rawPrevViewH = Number.isFinite(world.view.prev.h) ? world.view.prev.h : rawViewH;
    const rawFootH = rawViewH - EYE_HEIGHT_M;
    const altitudeM = Math.max(0, rawFootH);
    const player = getPlayerState(world);
    const craft = getCraftState(world);
    const glider = getGliderState(world);
    const water = getWaterState(world);

    // Suppress fall-impact velocity spikes across teleports (where `world.view.prev` jumped),
    // ring switches, fly mode, and scripted camera paths.
    const jumped =
      ringChanged ||
      world.view.mode === 'fly' ||
      world.path !== null ||
      (activeRt.hasPrevPose && Math.abs(rawPrevViewH - activeRt.prevViewH) > 0.5);

    const groundedNow = player ? player.grounded : true;
    const velH = player && Number.isFinite(player.velH) ? player.velH : 0;
    let landingSpeedMps = 0;
    if (!jumped && !activeRt.wasGrounded && groundedNow) {
      const dropVel = activeRt.prevVelH < 0 ? -activeRt.prevVelH : 0;
      const posVel =
        activeRt.hasPrevPose && Number.isFinite(dtS) && dtS > 0
          ? Math.max(0, (activeRt.prevFootH - rawFootH) / dtS)
          : 0;
      landingSpeedMps = Math.max(dropVel, posVel);
    }
    activeRt.wasGrounded = jumped ? true : groundedNow;
    activeRt.prevVelH = jumped ? 0 : velH;
    activeRt.prevFootH = rawFootH;
    activeRt.prevViewH = rawViewH;
    activeRt.hasPrevPose = true;

    let fallDamping = 1;
    if (craft?.mounted) {
      fallDamping = craft.tier === 'suit' ? 0.55 : 0.25;
    } else if (glider?.active) {
      fallDamping = 0.25;
    }

    const onOptionBWindow = isSurvivalPosOnOptionBWindow(ring, world.view.pos);
    const drySurface = onOptionBWindow || isSurvivalVacuumRing(ring);
    const inSurfaceWater =
      !drySurface &&
      (water.kind === 'river' ||
        water.kind === 'stream' ||
        water.kind === 'lake' ||
        water.kind === 'sea');
    const inFreshwater =
      !drySurface &&
      isFreshwaterKind(water.kind) &&
      (water.feetDepthM > 0.02 || (Number.isFinite(water.surfaceM) && water.surfaceM >= rawFootH));

    const env = activeRt.envOverride;
    let sunVisible = 1;
    if (env?.sunVisible !== undefined) {
      sunVisible = env.sunVisible;
    } else if (Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0) {
      const safeAbsS = wrapSurvivalAbsS(world.view.pos, ring.circumferenceM);
      const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
      const rawU = Number.isFinite(world.view.pos.u) ? world.view.pos.u : 0;
      const safeU = halfW > 0 ? Math.max(-halfW, Math.min(halfW, rawU)) : 0;
      const safeTimeS = ringNowS(world.clock);
      try {
        lightAtInto(ring, safeAbsS, safeU, safeTimeS, scratchLight);
        sunVisible = Number.isFinite(scratchLight.sunVisible) ? scratchLight.sunVisible : 1;
      } catch {
        sunVisible = 1;
      }
    }

    const pressurized = craft?.mounted === true && craft.tier === 'ship';
    const sheltered = isNearShelter(world, activeRt);
    const glassRadiantShiftC =
      onOptionBWindow && env?.biomeHeatC === undefined
        ? sunVisible * 5.5 - (1 - sunVisible) * 4.0
        : 0;

    const si = scratchInputs;
    si.altitudeM = altitudeM;
    si.exerting = (world.input.cur.buttons & INPUT_BUTTONS.run) !== 0 || water.mode === 'swim';
    si.inWater = inSurfaceWater && water.feetDepthM > 0.05;
    si.inFreshwater = inFreshwater;
    si.sheltered = sheltered;
    si.pressurized = pressurized;
    si.airDensity = airDensityAt(ring, altitudeM);
    si.sunVisible = sunVisible;
    si.biomeHeatC = (env?.biomeHeatC ?? 0) + glassRadiantShiftC;
    si.precipCooling = env?.precipCooling ?? 0;
    si.windMps = env?.windMps ?? 0;
    si.stalledPlate = env?.stalledPlate ?? false;
    si.breachProximity = env?.breachProximity ?? 0;
    si.landingSpeedMps = landingSpeedMps;
    si.fallDampingFactor = fallDamping;
    si.crouchDrink = (world.input.cur.buttons & INPUT_BUTTONS.crouch) !== 0;

    const prevHealth = activeRt.state.health;
    const prevRespawn = activeRt.state.needsRespawn;
    stepSurvivalState(activeRt.state, si, dtS, DEFAULT_SURVIVAL_TUNING);

    if (activeRt.state.lastFallDamage > 0 && activeRt.state.health < prevHealth) {
      obs.event('survival.fall_impact', {
        speedMps: Math.round(activeRt.state.lastFallSpeedMps * 10) / 10,
        damage: Math.round(activeRt.state.lastFallDamage * 10) / 10,
      });
    }
    if (!prevRespawn && activeRt.state.needsRespawn) {
      obs.event('survival.incapacitated', {
        health: 0,
      });
    }
  },
};
