// Auto-discovered ringworld thermal & MV2 glider sim system (`order: 125`, strictly after
// `player` 110 and `craft` 120, before `survey` 200). Completely inert (`0.000 ms`, zero
// allocations) unless `?flags=ring-thermals` is present in `world.flags`.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import { type Ground, INPUT_BUTTONS, type RingPos, type Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import { discretePressCount } from '../core/input.ts';
import { wrapPos } from '../core/pos.ts';
import type { System, World } from '../core/types.ts';
import { activeSpinRing, copyPos, getBaseFovRad } from '../core/world.ts';
import {
  consumeSuitGlideHandoff,
  isCraftControllingView,
  type SuitGlideHandoff,
  setGliderControllingView,
} from '../craft/control.ts';
import { EYE_HEIGHT_M, isFiniteRingPos } from '../player/capsule.ts';
import { getPlayerState, isFullRingSpec } from '../player/system.ts';
import {
  isTraversalFeelEnabled,
  isTraversalFeelReducedMotion,
  stepDynamicFov,
} from '../player/traversal-feel.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { SWIM_DEPTH_M } from '../water/controller.ts';
import {
  activeWater,
  dryWaterState,
  getWaterState,
  isSurfaceWater,
  sharedRingContext,
  waterEnabled,
} from '../water/state.ts';
import { clearThermalFeatureCache, queryCachedThermalFeatures } from './feature-cache.ts';
import {
  collectThermalColumns,
  evaluateThermalField,
  isWithinDist2D,
  wrapThermalDeltaS,
} from './field.ts';
import { stepThermalGlide } from './glide.ts';
import { rollbackThermalColumnPool } from './pool.ts';
import {
  getOrCreateThermalRuntime,
  peekThermalRuntime,
  resolveThermalsGround,
  type ThermalRuntime,
} from './state.ts';
import { DEFAULT_THERMAL_TUNING } from './tuning.ts';
import { type GliderControls, RING_THERMALS_FLAG } from './types.ts';

const DEEP_WATER_HANDOFF_DEPTH_M = 0.5;
/** Lowered glider deploy AGL threshold (metres) under `?flags=traversal-feel` for flat-ground & Suit-hop launches. */
const TRAVERSAL_FEEL_GLIDER_DEPLOY_AGL_M = 1.1;
/**
 * Local column refresh hysteresis and feature sub-query radii when using the ring-scoped
 * sliding-window feature cache:
 * - Features (`spire`/`waterfall`) have support <= 360 m (`2 * spireMaxRadiusM`), so `660 m`
 *   around `columnOrigin` guarantees exact parity across `280 m` of travel (`660 - 280 = 380 > 360`).
 * - Rim cascades have support <= 1_080 m (`2 * 1.2 * rimCascadeRadiusM`), so `1_500 m` around
 *   `columnOrigin` guarantees exact parity across `280 m` of travel (`1_500 - 280 = 1_220 > 1_080`).
 */
const THERMAL_CACHE_REFRESH_DIST_M = 250;
const THERMAL_FEATURE_SUBQUERY_RADIUS_M = 640;

const scratchHandoff: SuitGlideHandoff = { velS: 0, velU: 0, velH: 0, aglM: 0 };

const scratchControls: GliderControls = {
  forward: 0,
  strafe: 0,
  flare: false,
  dive: false,
  yaw: 0,
  pitch: 0,
  reducedMotion: false,
};

const scratchSamplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchPrevWrap: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchEyeWrap: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from deterministic sim ticks.
  }
}

function safeGroundHeight(ground: Ground | null | undefined, pos: Readonly<RingPos>): number {
  if (!ground || typeof ground.heightAt !== 'function' || !isFiniteRingPos(pos)) return 0;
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
    !isFiniteRingPos(viewPrev) ||
    !isFiniteRingPos(lastEye) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return true;
  }
  copyPos(viewPrev, scratchPrevWrap);
  copyPos(lastEye, scratchEyeWrap);
  wrapPos(scratchPrevWrap, circumferenceM);
  wrapPos(scratchEyeWrap, circumferenceM);
  const ds = wrapThermalDeltaS(scratchPrevWrap, scratchEyeWrap, circumferenceM);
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

function touchedDeepWater(pos: Readonly<RingPos>, water: Water | null): boolean {
  if (!water || typeof water.waterAt !== 'function' || !isFiniteRingPos(pos)) return false;
  try {
    const sample = water.waterAt(pos.ts0, pos.s, pos.u);
    return (
      sample != null &&
      isSurfaceWater(sample.kind) &&
      Number.isFinite(sample.depthM) &&
      sample.depthM > SWIM_DEPTH_M &&
      Number.isFinite(sample.surfaceM) &&
      pos.h <= sample.surfaceM + 0.1
    );
  } catch {
    return false;
  }
}

function plungedIntoDeepWater(pos: Readonly<RingPos>, velH: number, water: Water | null): boolean {
  if (!water || typeof water.waterAt !== 'function' || velH > 0 || !isFiniteRingPos(pos)) {
    return false;
  }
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

function endGlide(rt: ThermalRuntime, reason: 'yield' | 'teleport' | 'touchdown' | 'water'): void {
  const wasActive = rt.glider.active;
  rt.glider.active = false;
  rt.glider.velS = 0;
  rt.glider.velU = 0;
  rt.glider.velH = 0;
  rt.glider.airspeedMps = 0;
  rt.glider.rollRad = 0;
  rt.glider.discontinuity = true;
  rt.wasAirborne = false;
  rt.hasLastEye = false;
  if (wasActive) {
    safeObsEvent('thermals.glide.end', { reason });
  }
}

function maybeRefreshColumns(
  rt: ThermalRuntime,
  world: World,
  pos: Readonly<RingPos>,
  ringChanged: boolean,
): void {
  const ring = world.ring;
  if (!ring) return;
  if (ringChanged) {
    clearThermalFeatureCache(rt.featureCache);
  }
  const useCustomSource = rt.customFeatureSource !== null;
  const threshold = useCustomSource
    ? DEFAULT_THERMAL_TUNING.spireRefreshDistM
    : THERMAL_CACHE_REFRESH_DIST_M;
  const queryRadiusM = DEFAULT_THERMAL_TUNING.spireQueryRadiusM;

  const C = ring.circumferenceM;
  let needRefresh = !rt.hasColumns || ringChanged;
  if (!needRefresh) {
    const ds = wrapThermalDeltaS(rt.columnOrigin, pos, C);
    const du = pos.u - rt.columnOrigin.u;
    if (!isWithinDist2D(ds, du, threshold)) {
      needRefresh = true;
    }
  }
  if (!needRefresh) return;

  let ctx: ReturnType<typeof sharedRingContext> | null = null;
  if (!useCustomSource && isFullRingSpec(ring)) {
    try {
      ctx = sharedRingContext(ring);
    } catch {
      ctx = null;
    }
  }
  let featuresOverride: ReturnType<NonNullable<ThermalRuntime['customFeatureSource']>> | null =
    null;
  if (rt.customFeatureSource) {
    try {
      const queried = rt.customFeatureSource(pos, queryRadiusM);
      featuresOverride = Array.isArray(queried) ? queried : null;
    } catch {
      featuresOverride = null;
    }
  } else if (ctx) {
    featuresOverride = queryCachedThermalFeatures(
      rt.featureCache,
      ring,
      ctx,
      pos,
      THERMAL_FEATURE_SUBQUERY_RADIUS_M,
    );
  }
  collectThermalColumns(
    ring,
    ctx,
    pos,
    queryRadiusM,
    rt.columns,
    DEFAULT_THERMAL_TUNING,
    featuresOverride,
  );
  copyPos(pos, rt.columnOrigin);
  rt.hasColumns = true;
}

function mirrorReadOnlyGlider(
  rt: ThermalRuntime,
  samplePos: Readonly<RingPos>,
  aglM: number,
): void {
  copyPos(samplePos, rt.glider.pos);
  rt.glider.active = false;
  rt.glider.velS = 0;
  rt.glider.velU = 0;
  rt.glider.velH = 0;
  rt.glider.airspeedMps = 0;
  rt.glider.rollRad = 0;
  rt.glider.altAglM = aglM;
  rt.glider.liftMps = rt.sample.liftMps;
  rt.glider.dominantSource = rt.sample.dominantSource;
  rt.glider.effectiveG = rt.sample.effectiveG;
  rt.glider.discontinuity = false;
}

function resetRuntimeState(existing: ThermalRuntime, nextRing: World['ring']): void {
  if (existing.glider.active) {
    endGlide(existing, 'yield');
  }
  existing.hasSample = false;
  existing.hasColumns = false;
  rollbackThermalColumnPool(existing.columns, 0);
  clearThermalFeatureCache(existing.featureCache);
  existing.wasAirborne = false;
  existing.hasLastEye = false;
  existing.lastDominantSource = 'none';
  existing.lastRing = nextRing;
}

function clearStalePlayerVelocityOnGlideEnd(world: World, reason: 'touchdown' | 'water'): void {
  const playerState = getPlayerState(world) as {
    velS: number;
    velU: number;
    velH: number;
    grounded: boolean;
  } | null;
  if (!playerState) return;
  playerState.velS = 0;
  playerState.velU = 0;
  playerState.velH = 0;
  playerState.grounded = reason === 'touchdown';
}

function resetGlideFovIfNeeded(world: World, yieldToCraft = false): void {
  if (yieldToCraft || !world.view) return;
  if (isTraversalFeelEnabled(world)) {
    world.view.fovRad = getBaseFovRad(world);
  }
}

/** Ringworld thermal field & MV2 glider system (`order: 125`). */
export const system: System = {
  name: 'thermals',
  order: 125,
  tick(world, dtS) {
    if (!world || typeof world !== 'object') return;
    if (!world.flags?.has(RING_THERMALS_FLAG) || !world.ring || !world.view?.pos) {
      const existing = peekThermalRuntime(world);
      const wasActive = Boolean(existing?.glider.active);
      if (existing) resetRuntimeState(existing, world.ring ?? null);
      if (wasActive) resetGlideFovIfNeeded(world, isCraftControllingView(world));
      setGliderControllingView(world, false);
      return;
    }

    const ring = world.ring;
    const C = ring.circumferenceM;
    if (
      !Number.isFinite(C) ||
      C <= 0 ||
      !Number.isFinite(ring.radiusM) ||
      ring.radiusM <= 0 ||
      !Number.isFinite(ring.widthM) ||
      ring.widthM <= 0
    ) {
      const existing = peekThermalRuntime(world);
      const wasActive = Boolean(existing?.glider.active);
      if (existing) resetRuntimeState(existing, null);
      if (wasActive) resetGlideFovIfNeeded(world, isCraftControllingView(world));
      setGliderControllingView(world, false);
      return;
    }

    const rt = getOrCreateThermalRuntime(world);
    const { view, input } = world;
    const ringChanged = rt.lastRing !== ring;
    if (ringChanged) {
      rt.lastDominantSource = 'none';
      rt.hasCachedGround = false;
      rt.cachedGroundRef = null;
    }
    const ground = resolveThermalsGround(rt, world, ring);
    const repairedMask = getArtificialRepairedMask(world);
    const validDt = Number.isFinite(dtS) && dtS > 0;

    // Determine authoritative pose for thermal sampling (active glider foot vs view foot).
    const yieldToOther =
      world.path !== null || view.mode !== 'walk' || isCraftControllingView(world);
    const gliderTeleported =
      rt.glider.active &&
      !yieldToOther &&
      (ringChanged ||
        !rt.hasLastEye ||
        posChangedExternally(view.prev, rt.lastEyePos, C, safeGroundHeight(ground, view.prev)));

    if (rt.glider.active && (yieldToOther || gliderTeleported)) {
      endGlide(rt, yieldToOther ? 'yield' : 'teleport');
      resetGlideFovIfNeeded(world, isCraftControllingView(world));
      setGliderControllingView(world, false);
    }

    if (rt.glider.active) {
      copyPos(rt.glider.pos, scratchSamplePos);
    } else {
      scratchSamplePos.ts0 = Number.isFinite(view.pos.ts0) ? view.pos.ts0 : 0;
      scratchSamplePos.s = Number.isFinite(view.pos.s) ? view.pos.s : 0;
      scratchSamplePos.u = Number.isFinite(view.pos.u) ? view.pos.u : 0;
      const rawH = Number.isFinite(view.pos.h) ? view.pos.h : 0;
      scratchSamplePos.h = view.mode === 'walk' ? rawH - EYE_HEIGHT_M : rawH;
      if (
        scratchSamplePos.ts0 < 0 ||
        scratchSamplePos.ts0 >= C / 64 ||
        scratchSamplePos.s < 0 ||
        scratchSamplePos.s >= 64
      ) {
        wrapPos(scratchSamplePos, C);
      }
    }

    const physRing = activeSpinRing(world) ?? ring;
    maybeRefreshColumns(rt, world, scratchSamplePos, ringChanged);
    let groundH: number;
    if (
      rt.customGround === null &&
      rt.hasCachedGround &&
      rt.cachedGroundRef === ground &&
      rt.cachedGroundTs0 === scratchSamplePos.ts0 &&
      rt.cachedGroundS === scratchSamplePos.s &&
      rt.cachedGroundU === scratchSamplePos.u
    ) {
      groundH = rt.cachedGroundH;
    } else {
      groundH = safeGroundHeight(ground, scratchSamplePos);
      if (rt.customGround === null) {
        rt.hasCachedGround = true;
        rt.cachedGroundRef = ground;
        rt.cachedGroundTs0 = scratchSamplePos.ts0;
        rt.cachedGroundS = scratchSamplePos.s;
        rt.cachedGroundU = scratchSamplePos.u;
        rt.cachedGroundH = groundH;
      }
    }
    const rawAgl = scratchSamplePos.h - groundH;
    const aglM = Number.isFinite(rawAgl) ? Math.max(0, rawAgl) : 0;

    evaluateThermalField(
      physRing,
      scratchSamplePos,
      aglM,
      world.clock?.timeS ?? 0,
      rt.columns,
      repairedMask,
      rt.sample,
    );
    rt.hasSample = true;

    if (rt.sample.dominantSource !== 'none' && rt.sample.dominantSource !== rt.lastDominantSource) {
      safeObsEvent('thermals.source.enter', { source: rt.sample.dominantSource });
    }
    rt.lastDominantSource = rt.sample.dominantSource;

    if (yieldToOther || !validDt || !input?.cur) {
      rt.wasAirborne = false;
      rt.hasLastEye = false;
      rt.lastRing = ring;
      setGliderControllingView(world, false);
      mirrorReadOnlyGlider(rt, scratchSamplePos, aglM);
      return;
    }

    const cur = input.cur;
    const feelEnabled = isTraversalFeelEnabled(world);
    const feelReducedMotion = feelEnabled
      ? rt.reducedMotion || isTraversalFeelReducedMotion(world)
      : false;

    // Active MV2 gliding: step from `rt.glider` (immune to intermediate `player/system.ts` gravity).
    if (rt.glider.active) {
      const water = waterEnabled(world) ? activeWater(world) : null;
      scratchControls.forward = cur.moveY;
      scratchControls.strafe = cur.moveX;
      scratchControls.flare = (cur.buttons & INPUT_BUTTONS.jump) !== 0;
      scratchControls.dive = (cur.buttons & INPUT_BUTTONS.crouch) !== 0;
      scratchControls.yaw = view.yaw;
      scratchControls.pitch = view.pitch;
      scratchControls.reducedMotion = rt.reducedMotion;

      stepThermalGlide(rt.glider, physRing, ground, water, rt.sample, scratchControls, dtS);
      world.spin.effectiveG = rt.glider.effectiveG;

      if (rt.glider.active && plungedIntoDeepWater(rt.glider.pos, rt.glider.velH, water)) {
        endGlide(rt, 'water');
        clearStalePlayerVelocityOnGlideEnd(world, 'water');
        resetGlideFovIfNeeded(world);
      } else if (!rt.glider.active) {
        const reason = touchedDeepWater(rt.glider.pos, water) ? 'water' : 'touchdown';
        rt.wasAirborne = false;
        rt.hasLastEye = false;
        clearStalePlayerVelocityOnGlideEnd(world, reason);
        resetGlideFovIfNeeded(world);
        safeObsEvent('thermals.glide.end', { reason });
      }

      view.pos.ts0 = rt.glider.pos.ts0;
      view.pos.s = rt.glider.pos.s;
      view.pos.u = rt.glider.pos.u;
      view.pos.h = rt.glider.pos.h + EYE_HEIGHT_M;
      const gliderSpeedMps = rt.glider.active
        ? Math.hypot(rt.glider.velS, rt.glider.velU, rt.glider.velH)
        : 0;
      if (feelEnabled && rt.glider.active) {
        stepDynamicFov(view, gliderSpeedMps, dtS, feelReducedMotion, getBaseFovRad(world));
      }
      copyPos(view.pos, rt.lastEyePos);
      rt.hasLastEye = rt.glider.active;
      setGliderControllingView(world, rt.glider.active, rt.glider);
      rt.lastRing = ring;
      return;
    }

    // Not currently gliding: deploy on airborne jump press (or same-tick Suit boost-hop handoff
    // under `?flags=traversal-feel`) when AGL >= threshold and airDensity > 0.
    const playerState = getPlayerState(world);
    const waterState = waterEnabled(world) ? getWaterState(world) : null;
    const inSwimWater = waterState?.mode === 'swim';
    const hasSuitHandoff = feelEnabled && consumeSuitGlideHandoff(world, scratchHandoff);
    const effectiveAglM = hasSuitHandoff ? Math.max(aglM, scratchHandoff.aglM) : aglM;
    const minDeployAglM = feelEnabled
      ? TRAVERSAL_FEEL_GLIDER_DEPLOY_AGL_M
      : DEFAULT_THERMAL_TUNING.gliderMinDeployAglM;
    const airborneNow =
      !inSwimWater &&
      (hasSuitHandoff || (playerState !== null ? !playerState.grounded : effectiveAglM > 0.25));
    const jumpPressed = discretePressCount(input, INPUT_BUTTONS.jump, 'jumpPresses') > 0;
    const deployTriggered = hasSuitHandoff || (rt.wasAirborne && airborneNow && jumpPressed);

    if (
      !ringChanged &&
      !inSwimWater &&
      deployTriggered &&
      effectiveAglM >= minDeployAglM &&
      rt.sample.airDensity > 0
    ) {
      const water = waterEnabled(world) ? activeWater(world) : null;
      if (waterState) dryWaterState(waterState);
      copyPos(scratchSamplePos, rt.glider.pos);
      const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const pVelS = hasSuitHandoff
        ? scratchHandoff.velS
        : playerState && Number.isFinite(playerState.velS)
          ? playerState.velS
          : 0;
      const pVelU = hasSuitHandoff
        ? scratchHandoff.velU
        : playerState && Number.isFinite(playerState.velU)
          ? playerState.velU
          : 0;
      const pVelH = hasSuitHandoff
        ? scratchHandoff.velH
        : playerState && Number.isFinite(playerState.velH)
          ? playerState.velH
          : 0;
      const maxLaunchV = DEFAULT_THERMAL_TUNING.gliderMaxSpeedMps * 4;
      const clampedVelS = Math.max(-maxLaunchV, Math.min(maxLaunchV, pVelS));
      const clampedVelU = Math.max(-maxLaunchV, Math.min(maxLaunchV, pVelU));
      const rawHorizSpeed = Math.hypot(clampedVelS, clampedVelU);
      const horizSpeed = Number.isFinite(rawHorizSpeed) ? rawHorizSpeed : 0;
      const launchSpeed = Math.max(DEFAULT_THERMAL_TUNING.gliderMinSpeedMps, horizSpeed);
      rt.glider.velS = horizSpeed >= launchSpeed ? clampedVelS : cy * launchSpeed;
      rt.glider.velU = horizSpeed >= launchSpeed ? clampedVelU : sy * launchSpeed;
      rt.glider.velH = Math.max(-2.0, Math.min(maxLaunchV, pVelH));
      rt.glider.rollRad = 0;
      rt.glider.active = true;

      scratchControls.forward = cur.moveY;
      scratchControls.strafe = cur.moveX;
      scratchControls.flare = (cur.buttons & INPUT_BUTTONS.jump) !== 0;
      scratchControls.dive = (cur.buttons & INPUT_BUTTONS.crouch) !== 0;
      scratchControls.yaw = yaw;
      scratchControls.pitch = view.pitch;
      scratchControls.reducedMotion = rt.reducedMotion;

      stepThermalGlide(rt.glider, physRing, ground, water, rt.sample, scratchControls, dtS);
      world.spin.effectiveG = rt.glider.effectiveG;
      rt.glider.discontinuity = true;

      view.pos.ts0 = rt.glider.pos.ts0;
      view.pos.s = rt.glider.pos.s;
      view.pos.u = rt.glider.pos.u;
      view.pos.h = rt.glider.pos.h + EYE_HEIGHT_M;
      const gliderSpeedMps = rt.glider.active
        ? Math.hypot(rt.glider.velS, rt.glider.velU, rt.glider.velH)
        : 0;
      if (feelEnabled && rt.glider.active) {
        stepDynamicFov(view, gliderSpeedMps, dtS, feelReducedMotion, getBaseFovRad(world));
      }
      copyPos(view.pos, rt.lastEyePos);
      rt.hasLastEye = rt.glider.active;
      setGliderControllingView(world, rt.glider.active, rt.glider);
      rt.lastRing = ring;

      safeObsEvent('thermals.glide.start', {
        source: rt.sample.dominantSource,
        handoff: hasSuitHandoff ? 'suit' : 'jump',
      });
      if (!rt.glider.active) {
        const reason = touchedDeepWater(rt.glider.pos, water) ? 'water' : 'touchdown';
        rt.wasAirborne = false;
        clearStalePlayerVelocityOnGlideEnd(world, reason);
        resetGlideFovIfNeeded(world);
        safeObsEvent('thermals.glide.end', { reason });
      }
      return;
    }

    if (feelEnabled && ringChanged) {
      view.fovRad = getBaseFovRad(world);
    }
    setGliderControllingView(world, false);

    rt.wasAirborne = airborneNow;
    rt.hasLastEye = false;
    rt.lastRing = ring;
    mirrorReadOnlyGlider(rt, scratchSamplePos, aglM);
  },
};
