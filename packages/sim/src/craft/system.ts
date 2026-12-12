// Auto-discovered craft sim system (order 120: after clock 0, water 50, fly 100, player 110;
// before survey 200). Strictly inactive unless `?flags=craft` is in `world.flags`.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import { type Ground, INPUT_BUTTONS, type RingPos, type Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import { discretePressCount } from '../core/input.ts';
import { wrapPos } from '../core/pos.ts';
import type { System, World } from '../core/types.ts';
import { activeSpinRing, copyPos, getBaseFovRad } from '../core/world.ts';
import { EYE_HEIGHT_M, STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import { getPlayerState } from '../player/system.ts';
import {
  isTraversalFeelEnabled,
  isTraversalFeelReducedMotion,
  stepDynamicFov,
} from '../player/traversal-feel.ts';
import { getGliderState } from '../thermals/state.ts';
import { RING_THERMALS_FLAG } from '../thermals/types.ts';
import { SWIM_DEPTH_M } from '../water/controller.ts';
import { dryWaterState, getWaterState, isSurfaceWater, waterEnabled } from '../water/state.ts';
import {
  clearSuitGlideHandoff,
  isGliderControllingView,
  setCraftControllingView,
  setSuitGlideHandoff,
} from './control.ts';
import {
  createCraftCruiseSafetySample,
  evaluateCraftCruiseSafetyInto,
  wrapCraftDeltaS,
} from './envelope.ts';
import {
  airDensityAt,
  craftAxisClearanceM,
  ringOmegaRadS,
  rotatingFrameAccel,
  safeGravityG,
} from './physics.ts';
import {
  createCraftLandingLevelSample,
  createCraftSlipstreamSample,
  evaluateCraftBoostRegenMultiplier,
  evaluateCraftLandingAutoLevelInto,
  evaluateCraftSlipstreamInto,
} from './polish.ts';
import {
  type CraftRuntime,
  peekCraftRuntime,
  resolveCraftGround,
  resolveCraftWater,
} from './state.ts';
import {
  isCraftTier,
  isFinitePos,
  resetCraftAux,
  sampleCraftSupport,
  sanitisePos,
  stepCraft,
} from './step.ts';
import { DEFAULT_CRAFT_TUNING } from './tuning.ts';
import { CRAFT_FLAG, type CraftAccel, type CraftControls } from './types.ts';

const scratchControls: CraftControls = {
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

const scratchRot: CraftAccel = { aS: 0, aU: 0, aH: 0 };
const scratchCruiseSafety = createCraftCruiseSafetySample();
const scratchCruiseAheadPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchCruiseSup = { groundH: 0, supportH: 0, overWater: false };
const scratchCruiseAheadSup = { groundH: 0, supportH: 0, overWater: false };
const scratchLandingLevel = createCraftLandingLevelSample();
const scratchSlipstream = createCraftSlipstreamSample();

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from deterministic craft ticks.
  }
}

function safeGroundHeight(ground: Ground | null | undefined, pos: Readonly<RingPos>): number {
  if (!ground || typeof ground.heightAt !== 'function' || !isFinitePos(pos)) return 0;
  try {
    const h = ground.heightAt(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

function posChangedExternally(
  viewPrev: RingPos,
  lastEye: RingPos,
  circumferenceM: number,
  groundH: number,
): boolean {
  if (
    !isFinitePos(viewPrev) ||
    !isFinitePos(lastEye) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return true;
  }
  const ds = wrapCraftDeltaS(viewPrev, lastEye, circumferenceM);
  if (!Number.isFinite(ds) || Math.abs(ds) > 1e-6) return true;
  if (Math.abs(viewPrev.u - lastEye.u) > 1e-6) return true;
  if (Math.abs(viewPrev.h - lastEye.h) <= 1e-6) return false;
  // `player/system.ts` clamps `view.prev.h` upward to `groundH + EYE_HEIGHT_M` when
  // `rawFootH < groundH`; treat that exact clamp as internal rather than an external teleport.
  if (
    Number.isFinite(groundH) &&
    lastEye.h - EYE_HEIGHT_M < groundH &&
    Math.abs(viewPrev.h - (groundH + EYE_HEIGHT_M)) <= 1e-5
  ) {
    viewPrev.h = lastEye.h;
    return false;
  }
  return true;
}

const DEEP_WATER_HANDOFF_DEPTH_M = 0.5;
/** Minimum AGL (metres) to hand off a Suit boost-hop directly into MV2 Glider under `?flags=traversal-feel`. */
const SUIT_GLIDE_HANDOFF_MIN_AGL_M = 1.1;
/** Vertical velocity ceiling (m/s) at which holding Space smoothly opens the glider near Suit boost-hop apex. */
const SUIT_GLIDE_APEX_VEL_H_MPS = 1.0;

function plungedIntoDeepWater(pos: Readonly<RingPos>, velH: number, water: Water | null): boolean {
  if (!water || typeof water.waterAt !== 'function' || velH > 0 || !isFinitePos(pos)) return false;
  try {
    const sample = water.waterAt(pos.ts0, pos.s, pos.u);
    return (
      sample != null &&
      isSurfaceWater(sample.kind) &&
      Number.isFinite(sample.depthM) &&
      sample.depthM > SWIM_DEPTH_M &&
      Number.isFinite(sample.surfaceM) &&
      pos.h <= sample.surfaceM - DEEP_WATER_HANDOFF_DEPTH_M
    );
  } catch {
    return false;
  }
}

function endSuitDash(rt: CraftRuntime, world: World): void {
  rt.suitDashActive = false;
  rt.wasAirborne = false;
  rt.hasLastEye = false;
  rt.prevBoostActive = false;
  rt.state.boostActive = false;
  setCraftControllingView(world, false);
}

function resetOnPause(rt: CraftRuntime, world: World): void {
  rt.state.velS = 0;
  rt.state.velU = 0;
  rt.state.velH = 0;
  rt.state.boostActive = false;
  rt.state.rollRad = 0;
  rt.state.discontinuity = false;
  rt.hasLastEye = false;
  rt.wasAirborne = false;
  rt.suitDashActive = false;
  rt.prevBoostActive = false;
  rt.summonSettleS = 0;
  rt.prevMach = 0;
  clearSuitGlideHandoff(world);
  setCraftControllingView(world, false);
}

function resetOnDisabledOrCleared(rt: CraftRuntime, world: World): void {
  rt.state.velS = 0;
  rt.state.velU = 0;
  rt.state.velH = 0;
  rt.state.boostActive = false;
  rt.state.rollRad = 0;
  rt.state.discontinuity = false;
  rt.hasLastEye = false;
  rt.wasAirborne = false;
  rt.suitDashActive = false;
  rt.prevBoostActive = false;
  rt.summonSettleS = 0;
  rt.prevMach = 0;
  rt.lastRing = null;
  clearSuitGlideHandoff(world);
  setCraftControllingView(world, false);
}

/** Personal craft, flycycle hover, and suit boost system (`order: 120`). */
export const system: System = {
  name: 'craft',
  order: 120,
  tick(world, dtS) {
    if (!world || typeof world !== 'object') return;
    if (!world.flags?.has(CRAFT_FLAG) || !world.ring || !world.view?.pos || !world.input?.cur) {
      const existing = peekCraftRuntime(world);
      if (existing) resetOnDisabledOrCleared(existing, world);
      else setCraftControllingView(world, false);
      return;
    }
    const rt = peekCraftRuntime(world);
    if (!rt) {
      setCraftControllingView(world, false);
      return;
    }

    const { ring, view, input } = world;
    const state = rt.state;

    // A corrupted tier has no tuning: drop to 'none' rather than read undefined parameters.
    if (!isCraftTier(state.tier)) {
      state.tier = 'none';
      state.mounted = false;
      state.boostActive = false;
    }

    // Debug fly camera and scripted camera paths keep full authority.
    if (world.path || view.mode !== 'walk') {
      resetOnPause(rt, world);
      rt.lastRing = ring;
      return;
    }

    if (state.tier === 'none') {
      state.discontinuity = false;
      rt.hasLastEye = false;
      rt.wasAirborne = false;
      rt.suitDashActive = false;
      rt.prevBoostActive = false;
      rt.lastRing = ring;
      setCraftControllingView(world, false);
      return;
    }

    const C = ring.circumferenceM;
    if (!Number.isFinite(C) || !(C > 0)) {
      resetOnDisabledOrCleared(rt, world);
      return;
    }
    const physRing = activeSpinRing(world) ?? ring;
    const ground = resolveCraftGround(rt, world, ring);
    const water = resolveCraftWater(world, ring);
    const cur = input.cur;
    const feelEnabled = isTraversalFeelEnabled(world);
    const feelReducedMotion = feelEnabled
      ? rt.reducedMotion || isTraversalFeelReducedMotion(world)
      : false;
    clearSuitGlideHandoff(world);

    // --- Tier 1: Suit mid-air jet dash ---
    if (state.tier === 'suit') {
      const suitParams = DEFAULT_CRAFT_TUNING.suit;
      const ringChanged = rt.lastRing !== ring;
      const playerState = getPlayerState(world);
      const jumpPressed = discretePressCount(input, INPUT_BUTTONS.jump, 'jumpPresses') > 0;

      if (rt.suitDashActive) {
        const teleported =
          !ringChanged &&
          (!rt.hasLastEye ||
            posChangedExternally(view.prev, rt.lastEyePos, C, safeGroundHeight(ground, view.prev)));
        if (ringChanged || teleported) {
          endSuitDash(rt, world);
          rt.lastRing = ring;
          state.velS = 0;
          state.velU = 0;
          state.velH = 0;
          state.discontinuity = true;
          if (feelEnabled) view.fovRad = getBaseFovRad(world);
          return;
        }

        const chainDash = jumpPressed && state.energy >= suitParams.boostMinEnergy;
        if (chainDash && state.velH < 0) {
          // Arrest downward fall velocity before applying the upward thruster pulse (#331).
          state.velH = 0;
        }
        const preEnergy = state.energy;

        scratchControls.forward = cur.moveY;
        scratchControls.strafe = cur.moveX;
        scratchControls.ascend = (cur.buttons & INPUT_BUTTONS.jump) !== 0;
        scratchControls.descend = (cur.buttons & INPUT_BUTTONS.crouch) !== 0;
        scratchControls.boost = false;
        scratchControls.boostPressed = chainDash;
        scratchControls.yaw = view.yaw;
        scratchControls.pitch = view.pitch;
        scratchControls.reducedMotion = rt.reducedMotion;

        stepCraft(state, physRing, ground, water, scratchControls, dtS);
        world.spin.effectiveG = state.effectiveG;
        if (chainDash && state.energy < preEnergy) {
          state.discontinuity = true;
          safeObsEvent('craft.boost.start', { tier: 'suit', energy: state.energy });
        }

        view.pos.ts0 = state.pos.ts0;
        view.pos.s = state.pos.s;
        view.pos.u = state.pos.u;
        view.pos.h = state.pos.h + EYE_HEIGHT_M;
        copyPos(view.pos, rt.lastEyePos);
        rt.hasLastEye = true;
        rt.lastRing = ring;

        if (feelEnabled) {
          const speedMps = Math.hypot(state.velS, state.velU, state.velH);
          stepDynamicFov(view, speedMps, dtS, feelReducedMotion, getBaseFovRad(world));
        }

        const landedOrPlunged =
          state.grounded || plungedIntoDeepWater(state.pos, state.velH, water);
        if (landedOrPlunged) {
          endSuitDash(rt, world);
          return;
        }

        // Under `?flags=traversal-feel` + `?flags=ring-thermals`, seamlessly hand off an airborne
        // Suit boost-hop into MV2 Glider soaring when holding Space near/past apex or tapping
        // Space once capacitor is below chain-dash threshold (preserving full horizontal speed).
        const wantsGlideHandoff =
          feelEnabled &&
          world.flags.has(RING_THERMALS_FLAG) &&
          state.airDensity > 0 &&
          state.altAglM >= SUIT_GLIDE_HANDOFF_MIN_AGL_M &&
          ((scratchControls.ascend && state.velH <= SUIT_GLIDE_APEX_VEL_H_MPS) ||
            (jumpPressed && !chainDash));
        if (wantsGlideHandoff) {
          setSuitGlideHandoff(world, state.velS, state.velU, state.velH, state.altAglM);
          endSuitDash(rt, world);
        }
        return;
      }

      // Not currently in a suit dash: never touch `view.pos` unless a mid-air dash ignites.
      setCraftControllingView(world, false);
      if (ringChanged) {
        rt.wasAirborne = false;
        rt.hasLastEye = false;
        rt.lastRing = ring;
        state.discontinuity = true;
      }

      const waterState = waterEnabled(world) ? getWaterState(world) : null;
      const inSwimWater = waterState?.mode === 'swim';
      const gliderActive = isGliderControllingView(world);
      const gliderState = gliderActive ? getGliderState(world) : null;
      const grounded = gliderActive ? false : playerState ? playerState.grounded : true;
      const validDt = Number.isFinite(dtS) && dtS > 0;
      // Recharge capacitor during ordinary walking, falling, or passive MV2 gliding. A non-finite
      // charge or delay (corrupted state) would otherwise stick: NaN fails every comparison, so the
      // suit could never dash again.
      if (!Number.isFinite(state.energy)) state.energy = 1;
      if (!Number.isFinite(state.rechargeDelayS) || state.rechargeDelayS < 0) {
        state.rechargeDelayS = 0;
      }
      if (validDt) {
        if (state.rechargeDelayS > 0) {
          state.rechargeDelayS = Math.max(0, state.rechargeDelayS - dtS);
        } else if (state.energy < 1) {
          const rate = grounded
            ? suitParams.rechargeRateGroundedPerS
            : suitParams.rechargeRateAirbornePerS;
          const curSpd = gliderState
            ? Math.hypot(gliderState.velS, gliderState.velU, gliderState.velH)
            : Math.hypot(state.velS, state.velU, state.velH);
          const mult = evaluateCraftBoostRegenMultiplier(
            state.energy,
            grounded,
            state.airDensity,
            curSpd,
            'suit',
          );
          state.energy = Math.min(1, state.energy + rate * mult * dtS);
        }
      }

      if (
        !gliderActive &&
        validDt &&
        !ringChanged &&
        !inSwimWater &&
        rt.wasAirborne &&
        jumpPressed &&
        playerState !== null &&
        !playerState.grounded &&
        state.energy >= suitParams.boostMinEnergy
      ) {
        if (waterState) dryWaterState(waterState);
        // Seed suit dash from live player capsule position & velocity before touching view.pos.
        state.pos.ts0 = view.pos.ts0;
        state.pos.s = view.pos.s;
        state.pos.u = view.pos.u;
        state.pos.h = view.pos.h - EYE_HEIGHT_M;
        sanitisePos(state.pos);
        wrapPos(state.pos, C);
        state.velS = Number.isFinite(playerState.velS) ? playerState.velS : 0;
        state.velU = Number.isFinite(playerState.velU) ? playerState.velU : 0;
        // Preserve upward jump momentum while arresting steep downward falls cleanly (#331).
        state.velH = Number.isFinite(playerState.velH) ? Math.max(0, playerState.velH) : 0;
        state.grounded = false;

        scratchControls.forward = cur.moveY;
        scratchControls.strafe = cur.moveX;
        scratchControls.ascend = true;
        scratchControls.descend = false;
        scratchControls.boost = false;
        scratchControls.boostPressed = true;
        scratchControls.yaw = view.yaw;
        scratchControls.pitch = view.pitch;
        scratchControls.reducedMotion = rt.reducedMotion;

        stepCraft(state, physRing, ground, water, scratchControls, dtS);
        state.discontinuity = true;
        const keepDash = !state.grounded && !plungedIntoDeepWater(state.pos, state.velH, water);
        rt.suitDashActive = keepDash;
        rt.prevBoostActive = state.boostActive;

        view.pos.ts0 = state.pos.ts0;
        view.pos.s = state.pos.s;
        view.pos.u = state.pos.u;
        view.pos.h = state.pos.h + EYE_HEIGHT_M;
        copyPos(view.pos, rt.lastEyePos);
        rt.hasLastEye = keepDash;
        rt.lastRing = ring;
        setCraftControllingView(world, keepDash);
        if (keepDash) {
          world.spin.effectiveG = state.effectiveG;
        }

        if (!keepDash) endSuitDash(rt, world);
        if (feelEnabled) {
          stepDynamicFov(
            view,
            Math.hypot(state.velS, state.velU, state.velH),
            dtS,
            feelReducedMotion,
            getBaseFovRad(world),
          );
        }
        safeObsEvent('craft.boost.start', { tier: 'suit', energy: state.energy });
        return;
      }

      // Mirror read-only telemetry without mutating `view.pos` (and without hijacking glider flare).
      if (gliderState) {
        copyPos(gliderState.pos, state.pos);
        state.velS = Number.isFinite(gliderState.velS) ? gliderState.velS : 0;
        state.velU = Number.isFinite(gliderState.velU) ? gliderState.velU : 0;
        state.velH = Number.isFinite(gliderState.velH) ? gliderState.velH : 0;
      } else {
        state.pos.ts0 = view.pos.ts0;
        state.pos.s = view.pos.s;
        state.pos.u = view.pos.u;
        state.pos.h = view.pos.h - EYE_HEIGHT_M;
        sanitisePos(state.pos);
        wrapPos(state.pos, C);
        state.velS = playerState && Number.isFinite(playerState.velS) ? playerState.velS : 0;
        state.velU = playerState && Number.isFinite(playerState.velU) ? playerState.velU : 0;
        state.velH = playerState && Number.isFinite(playerState.velH) ? playerState.velH : 0;
      }
      state.grounded = grounded;
      state.boostActive = false;
      state.rollRad = 0;
      if (!ringChanged) state.discontinuity = false;
      const sup = sampleCraftSupport(state.pos, ground, water);
      state.overWater = sup.overWater;
      const rawAgl = state.pos.h - sup.supportH;
      state.altAglM = Number.isFinite(rawAgl) ? Math.max(0, rawAgl) : 0;
      state.airDensity = airDensityAt(physRing, state.pos.h);
      const omega = ringOmegaRadS(physRing);
      const rot = rotatingFrameAccel(
        physRing.radiusM,
        omega,
        state.pos.h,
        state.velS,
        state.velH,
        scratchRot,
        craftAxisClearanceM(physRing),
      );
      state.effectiveG = -rot.aH / STANDARD_GRAVITY_MPS2;

      // Arm `wasAirborne` only after a non-swimming, non-gliding airborne walk tick so pressing Space
      // to flare an active MV2 Glider never ignites a Suit dash from stale pre-glide player velocity.
      rt.wasAirborne =
        !gliderActive && playerState !== null && !playerState.grounded && !inSwimWater;
      rt.lastRing = ring;
      return;
    }

    // --- Mounted craft tiers: 'flycycle' and 'ship' ---
    setCraftControllingView(world, true);
    const params = DEFAULT_CRAFT_TUNING[state.tier];
    const ringChanged = rt.lastRing !== ring;
    const teleported =
      !ringChanged &&
      (!rt.hasLastEye ||
        posChangedExternally(view.prev, rt.lastEyePos, C, safeGroundHeight(ground, view.prev)));
    let forcedDiscontinuity = false;

    if (ringChanged || teleported) {
      rt.lastRing = ring;
      state.pos.ts0 = view.prev.ts0;
      state.pos.s = view.prev.s;
      state.pos.u = view.prev.u;
      state.pos.h = view.prev.h - params.eyeOffsetM;
      sanitisePos(state.pos);
      wrapPos(state.pos, C);
      state.velS = 0;
      state.velU = 0;
      state.velH = 0;
      state.rollRad = 0;
      state.boostActive = false;
      rt.prevBoostActive = false;
      rt.prevMach = 0;
      resetCraftAux(state, params.hoverTargetM);
      forcedDiscontinuity = true;
      if (feelEnabled && ringChanged) {
        view.fovRad = getBaseFovRad(world);
      }
    }

    const boostHeld = (cur.buttons & INPUT_BUTTONS.run) !== 0;
    const prevBoostHeld = ((input.prev?.buttons ?? 0) & INPUT_BUTTONS.run) !== 0;

    scratchControls.forward = cur.moveY;
    scratchControls.strafe = cur.moveX;
    scratchControls.ascend = (cur.buttons & INPUT_BUTTONS.jump) !== 0;
    scratchControls.descend = (cur.buttons & INPUT_BUTTONS.crouch) !== 0;
    scratchControls.boost = boostHeld;
    scratchControls.boostPressed = boostHeld && !prevBoostHeld;
    scratchControls.yaw = view.yaw;
    scratchControls.pitch = view.pitch;
    scratchControls.reducedMotion = rt.reducedMotion;

    const preStepEnergy = state.energy;
    stepCraft(state, physRing, ground, water, scratchControls, dtS);

    // Apply smooth curved boost capacitor regeneration (deep-reserve recovery kick + exosphere
    // trickle + top-off taper) outside `stepCraft` so TS/WASM kernel bit-parity stays exact.
    if (
      !state.boostActive &&
      state.rechargeDelayS <= 0 &&
      state.energy > preStepEnergy &&
      preStepEnergy < 1
    ) {
      const baseDelta = state.energy - preStepEnergy;
      const mult = evaluateCraftBoostRegenMultiplier(
        preStepEnergy,
        state.grounded,
        state.airDensity,
        Math.hypot(state.velS, state.velU, state.velH),
        state.tier,
      );
      state.energy = Math.min(1, Math.max(0, preStepEnergy + baseDelta * mult));
    }

    // Smooth summon hover-settle, automatic atmospheric terrain-clearance floor, and
    // O'Neill Option B 3L+3W glass-bay / 0.85 R ceiling safety envelope (zero heap allocs).
    const safeDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, 0.25) : 0;
    if (safeDt > 0 && (state.tier === 'flycycle' || state.tier === 'ship')) {
      const supNow = sampleCraftSupport(state.pos, ground, water, scratchCruiseSup);
      let aheadSupH = supNow.supportH;
      const hSpd = Math.hypot(state.velS, state.velU);
      if (state.tier === 'ship' && Number.isFinite(hSpd) && hSpd > 10) {
        const leadM = Math.min(35, hSpd * 0.35);
        const inv = leadM / hSpd;
        scratchCruiseAheadPos.ts0 = state.pos.ts0;
        scratchCruiseAheadPos.s = state.pos.s + state.velS * inv;
        scratchCruiseAheadPos.u = state.pos.u + state.velU * inv;
        scratchCruiseAheadPos.h = state.pos.h;
        wrapPos(scratchCruiseAheadPos, C);
        const aheadSup = sampleCraftSupport(
          scratchCruiseAheadPos,
          ground,
          water,
          scratchCruiseAheadSup,
        );
        if (aheadSup.supportH > aheadSupH) aheadSupH = aheadSup.supportH;
      }

      const hasManualHoriz = Math.abs(cur.moveX) > 1e-4 || Math.abs(cur.moveY) > 1e-4;
      evaluateCraftCruiseSafetyInto(
        physRing,
        state.pos,
        state.velS,
        state.velU,
        state.velH,
        state.tier,
        supNow.supportH,
        aheadSupH,
        scratchControls.descend,
        hasManualHoriz,
        scratchCruiseSafety,
      );

      if (scratchCruiseSafety.climbAssistMps2 > 0) {
        state.velH += scratchCruiseSafety.climbAssistMps2 * safeDt;
        state.pos.h += scratchCruiseSafety.climbAssistMps2 * safeDt * safeDt * 0.5;
      }
      if (scratchCruiseSafety.windowAvoidanceAccelS !== 0) {
        state.velS += scratchCruiseSafety.windowAvoidanceAccelS * safeDt;
        state.pos.s += scratchCruiseSafety.windowAvoidanceAccelS * safeDt * safeDt * 0.5;
      }
      if (rt.summonSettleS > 0) {
        rt.summonSettleS = Math.max(0, rt.summonSettleS - safeDt);
        if (!scratchControls.ascend && !scratchControls.descend) {
          state.velH *= Math.exp(-6 * safeDt);
        }
      }
      evaluateCraftLandingAutoLevelInto(
        state.tier,
        Math.max(0, state.pos.h - supNow.supportH),
        state.velH,
        state.airDensity,
        safeGravityG(ring),
        state.grounded,
        scratchControls.descend,
        state.rollRad,
        safeDt,
        scratchLandingLevel,
      );
      state.rollRad = scratchLandingLevel.leveledRollRad;
      if (scratchLandingLevel.flareClimbAssistMps2 > 0 && state.velH < 0) {
        const nextVelH = Math.min(
          0,
          state.velH + scratchLandingLevel.flareClimbAssistMps2 * safeDt,
        );
        const avgVelH = 0.5 * (state.velH + nextVelH);
        state.pos.h += (avgVelH - state.velH) * safeDt;
        state.velH = nextVelH;
      }
      const minH = supNow.supportH + params.minClearanceM;
      if (state.pos.h < minH) {
        state.pos.h = minH;
        if (state.velH < 0) state.velH = 0;
      }
      if (state.pos.h > scratchCruiseSafety.ceilingClampH) {
        state.pos.h = scratchCruiseSafety.ceilingClampH;
        if (state.velH > 0) state.velH = 0;
      }
      const rawAgl = state.pos.h - supNow.supportH;
      state.altAglM = Number.isFinite(rawAgl) ? Math.max(0, rawAgl) : 0;
    }
    world.spin.effectiveG = state.effectiveG;

    if (forcedDiscontinuity) state.discontinuity = true;
    sanitisePos(state.pos);
    wrapPos(state.pos, C);

    const startedBoost = state.boostActive && !rt.prevBoostActive;
    rt.prevBoostActive = state.boostActive;
    if (startedBoost) {
      safeObsEvent('craft.boost.start', { tier: state.tier, energy: state.energy });
    }

    const totalSpeedMps = Math.hypot(state.velS, state.velU, state.velH);
    evaluateCraftSlipstreamInto(
      ring,
      state.pos.h,
      totalSpeedMps,
      state.boostActive,
      rt.prevMach,
      scratchSlipstream,
    );
    rt.prevMach = scratchSlipstream.mach;
    if (scratchSlipstream.sonicBoomTriggered) {
      safeObsEvent('craft.sonic_boom', {
        tier: state.tier,
        mach: scratchSlipstream.mach,
        altAglM: state.altAglM,
        airDensity: state.airDensity,
      });
    }

    view.pos.ts0 = state.pos.ts0;
    view.pos.s = state.pos.s;
    view.pos.u = state.pos.u;
    view.pos.h = state.pos.h + params.eyeOffsetM;
    if (feelEnabled) {
      stepDynamicFov(view, totalSpeedMps, dtS, feelReducedMotion, getBaseFovRad(world));
    }
    copyPos(view.pos, rt.lastEyePos);
    rt.hasLastEye = true;
    rt.lastRing = ring;
  },
};
