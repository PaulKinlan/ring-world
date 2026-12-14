// Player movement system: kinematic capsule walking, running and jumping in the sim worker,
// cooperating with `fly/system.ts` (order 100) for walk <-> fly mode switching.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import {
  effectiveSpinGravityG,
  type Ground,
  INPUT_BUTTONS,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { discretePressCount } from '../core/input.ts';
import type { System, ViewMode, World } from '../core/types.ts';
import { copyPos, getBaseFovRad, setMode, teleport } from '../core/world.ts';
import { isCraftControllingView, isGliderControllingView } from '../craft/control.ts';
import { type WaterMove, waterStep } from '../water/controller.ts';
import { dryWaterState, getWaterState } from '../water/state.ts';
import {
  type CapsuleState,
  createCapsuleState,
  didLastStepUseSupportCache,
  EYE_HEIGHT_M,
  getFootPos,
  invalidateCapsuleSupportCache,
  JUMP_VELOCITY_MPS,
  RUN_SPEED_MPS,
  resetCapsule,
  type SpinFrame,
  stepCapsule,
  WALK_SPEED_MPS,
} from './capsule.ts';
import {
  isFiniteRingPos,
  isImmutableGround,
  isValidCircumference,
  wrapPlayerDeltaS,
} from './geom.ts';
import { type PlacementResult, resolvePlacement, type SafePlacementOptions } from './place.ts';
import { defaultGroundForRing, isFullRingSpec } from './ring-ground.ts';
import { enforceWalkUnderTerrainSafety, type WalkUnderTerrainRecovery } from './safety.ts';

export { defaultGroundForRing, isFullRingSpec, type WalkUnderTerrainRecovery };

import {
  applyTraversalStepSmoothing,
  applyWalkPaceWheel,
  createTraversalFeelRuntime,
  isTraversalFeelEnabled,
  isTraversalFeelReducedMotion,
  resetTraversalFeelMotion,
  stepDynamicFov,
  stepTraversalFeelMove,
  TRAVERSAL_FEEL,
  type TraversalFeelRuntime,
  type TraversalFeelState,
  type TraversalFeelStepOut,
} from './traversal-feel.ts';

interface PlayerRuntime {
  capsule: CapsuleState;
  /** Explicitly attached Ground (e.g. worldgen's `groundFor(ctx)` or a test terrain). */
  customGround: Ground | null;
  /** Optional carved-volume under-terrain recovery callback paired with `customGround`. */
  walkRecovery: WalkUnderTerrainRecovery | null;
  /** Default flat stand-in Ground created per ring when no custom Ground is attached. */
  defaultGround: Ground | null;
  lastRing: RingSpec | null;
  lastMode: ViewMode;
  /** Eye position written by this system at the end of the previous walk tick, to detect teleports/paths. */
  lastEyePos: RingPos;
  hasLastEye: boolean;
  /** Opt-in brisk exploration & feel state (`?flags=traversal-feel`). */
  feel: TraversalFeelRuntime;
  /** Revision fields ensuring stationary grounded cache invalidates on any env change (#6088). */
  cacheWalkRecovery: WalkUnderTerrainRecovery | null;
  cacheCustomGround: Ground | null;
  cacheGround: Ground | null;
  cacheGravityG: number;
  cacheOmegaRadS: number;
  cacheRadiusM: number;
  cacheSpinMps: number;
  cacheDtS: number;
  cacheWaterKind: string;
  cacheWaterMode: string;
  cacheWaterDepthM: number;
  cacheWaterSurfaceM: number;
  cacheFlagsSig: number;
  cacheSafetyClean: boolean;
}

const runtimes = new WeakMap<World, PlayerRuntime>();

function sameFloat(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function resetSupportCacheRevision(rt: PlayerRuntime): void {
  rt.cacheWalkRecovery = null;
  rt.cacheCustomGround = null;
  rt.cacheGround = null;
  rt.cacheGravityG = Number.NaN;
  rt.cacheOmegaRadS = Number.NaN;
  rt.cacheRadiusM = Number.NaN;
  rt.cacheSpinMps = Number.NaN;
  rt.cacheDtS = Number.NaN;
  rt.cacheWaterKind = '';
  rt.cacheWaterMode = '';
  rt.cacheWaterDepthM = Number.NaN;
  rt.cacheWaterSurfaceM = Number.NaN;
  rt.cacheFlagsSig = -1;
  rt.cacheSafetyClean = false;
}

function computeRelevantFlagsSig(flags: ReadonlySet<string> | undefined): number {
  if (!flags) return 0;
  return (
    (flags.size << 8) |
    (flags.has('digging') ? 1 : 0) |
    (flags.has('building') ? 2 : 0) |
    (flags.has('water') ? 4 : 0) |
    (flags.has('no-sim-water') ? 8 : 0) |
    (flags.has('pump-basin') ? 16 : 0) |
    (flags.has('traversal-feel') ? 32 : 0) |
    (flags.has('reduced-motion') ? 64 : 0)
  );
}

function createPlayerRuntime(
  capsule: CapsuleState,
  customGround: Ground | null,
  walkRecovery: WalkUnderTerrainRecovery | null,
  defaultGround: Ground | null,
  lastRing: RingSpec | null,
  lastMode: ViewMode,
): PlayerRuntime {
  return {
    capsule,
    customGround,
    walkRecovery,
    defaultGround,
    lastRing,
    lastMode,
    lastEyePos: { ts0: 0, s: 0, u: 0, h: 0 },
    hasLastEye: false,
    feel: createTraversalFeelRuntime(),
    cacheWalkRecovery: null,
    cacheCustomGround: null,
    cacheGround: null,
    cacheGravityG: Number.NaN,
    cacheOmegaRadS: Number.NaN,
    cacheRadiusM: Number.NaN,
    cacheSpinMps: Number.NaN,
    cacheDtS: Number.NaN,
    cacheWaterKind: '',
    cacheWaterMode: '',
    cacheWaterDepthM: Number.NaN,
    cacheWaterSurfaceM: Number.NaN,
    cacheFlagsSig: -1,
    cacheSafetyClean: false,
  };
}

function getOrCreateRuntime(world: World, ring: RingSpec): PlayerRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    const footPos: RingPos = {
      ts0: world.view.pos.ts0,
      s: world.view.pos.s,
      u: world.view.pos.u,
      h: world.view.pos.h - EYE_HEIGHT_M,
    };
    rt = createPlayerRuntime(
      createCapsuleState(footPos, ring.circumferenceM, false),
      null,
      null,
      defaultGroundForRing(ring),
      ring,
      world.view.mode,
    );
    runtimes.set(world, rt);
  }
  return rt;
}

function activeGround(rt: PlayerRuntime, ring: RingSpec): Ground {
  if (rt.customGround) return rt.customGround;
  if (!rt.defaultGround || rt.lastRing !== ring) {
    rt.defaultGround = defaultGroundForRing(ring);
  }
  return rt.defaultGround;
}

function isWorldObject(world: World | null | undefined): world is World {
  return world != null && typeof world === 'object' && !Array.isArray(world);
}

function posChangedExternally(a: RingPos, b: RingPos, circumferenceM: number): boolean {
  if (!isFiniteRingPos(a) || !isFiniteRingPos(b)) return true;
  const ds = wrapPlayerDeltaS(a, b, circumferenceM);
  return (
    !Number.isFinite(ds) ||
    Math.abs(ds) > 1e-6 ||
    Math.abs(a.u - b.u) > 1e-6 ||
    Math.abs(a.h - b.h) > 1e-6
  );
}

/** Returns the attached custom `Ground` for `world`, or the ring's cached default ground. */
export function getPlayerGround(world: World, ring: RingSpec): Ground {
  if (!isWorldObject(world)) return defaultGroundForRing(ring);
  const rt = runtimes.get(world);
  return rt ? activeGround(rt, ring) : defaultGroundForRing(ring);
}

/** Attaches a `Ground` implementation (such as worldgen's `groundFor(ctx)`) to `world`. */
export function setPlayerGround(
  world: World,
  ground: Ground | null,
  walkRecovery: WalkUnderTerrainRecovery | null = null,
): void {
  if (!isWorldObject(world)) return;
  const safeRecovery = typeof walkRecovery === 'function' ? walkRecovery : null;
  const existing = runtimes.get(world);
  if (existing) {
    existing.customGround = ground ?? null;
    existing.walkRecovery = safeRecovery;
    invalidateCapsuleSupportCache(existing.capsule);
    resetSupportCacheRevision(existing);
    return;
  }
  if (!world.ring) {
    // Store with placeholder origin; will sync when `setRing` runs.
    runtimes.set(
      world,
      createPlayerRuntime(
        {
          origin: { ts0: 0, s: 0, u: 0, h: 0 },
          localS: 0,
          localU: 0,
          localH: 0,
          velS: 0,
          velU: 0,
          velH: 0,
          grounded: false,
          onSteepSlope: false,
          groundNormal: [0, 0, 1],
          rebaseCount: 0,
        },
        ground ?? null,
        safeRecovery,
        null,
        null,
        world.view?.mode ?? 'walk',
      ),
    );
    return;
  }
  const rt = getOrCreateRuntime(world, world.ring);
  rt.customGround = ground ?? null;
  rt.walkRecovery = safeRecovery;
  invalidateCapsuleSupportCache(rt.capsule);
  resetSupportCacheRevision(rt);
}

/** Returns the live capsule state for `world` (useful for tests and HUD/debug). */
export function getPlayerState(world: World): Readonly<CapsuleState> | null {
  if (!isWorldObject(world)) return null;
  return runtimes.get(world)?.capsule ?? null;
}

/** Returns a read-only snapshot of live traversal-feel state (`?flags=traversal-feel`). */
export function getTraversalFeelState(world: World): TraversalFeelState {
  const rt = isWorldObject(world) ? runtimes.get(world) : undefined;
  const feel = rt?.feel;
  const cap = rt?.capsule;
  const horiz = cap ? Math.hypot(cap.velS, cap.velU) : 0;
  const fovRad = world?.view?.fovRad;
  const baseFovRad = getBaseFovRad(world);
  const fovBoostRad = Number.isFinite(fovRad) && fovRad > baseFovRad ? fovRad - baseFovRad : 0;
  return {
    enabled: isTraversalFeelEnabled(world),
    walkPaceMps: feel ? feel.walkPaceMps : TRAVERSAL_FEEL.walkSpeedMps,
    striderFraction: feel ? feel.striderFraction : 0,
    downhillFraction: feel ? feel.downhillFraction : 0,
    coyoteTimerS: feel ? feel.coyoteTimerS : 0,
    jumpBufferS: feel ? feel.jumpBufferS : 0,
    eyeDipOffsetM: feel ? feel.eyeDipOffsetM : 0,
    eyeStepOffsetM: feel ? feel.eyeStepOffsetM : 0,
    gravityMultiplier: 1,
    horizontalSpeedMps: Number.isFinite(horiz) ? horiz : 0,
    fovBoostRad,
    reducedMotion: isTraversalFeelReducedMotion(world),
  };
}

/** Sets the ground exploration walk pace in m/s (clamped to `[walkPaceMinMps, walkPaceMaxMps]`). */
export function setTraversalFeelWalkPace(world: World, speedMps: number): void {
  if (!isWorldObject(world) || !Number.isFinite(speedMps)) return;
  const clamped = Math.min(
    TRAVERSAL_FEEL.walkPaceMaxMps,
    Math.max(TRAVERSAL_FEEL.walkPaceMinMps, speedMps),
  );
  const existing = runtimes.get(world);
  if (existing) {
    existing.feel.walkPaceMps = clamped;
    return;
  }
  if (world.ring) {
    getOrCreateRuntime(world, world.ring).feel.walkPaceMps = clamped;
    return;
  }
  setPlayerGround(world, null);
  const created = runtimes.get(world);
  if (created) created.feel.walkPaceMps = clamped;
}

/**
 * Places the player on `world` using `safePlacement` / `resolvePlacement`:
 * - If `opts.altM` is clear above ground and water, switches to `'fly'` mode at `altM`.
 * - Otherwise switches to `'walk'` mode on safe dry walkable ground, positioning the
 *   camera at `EYE_HEIGHT_M` above the feet and marking the capsule grounded.
 */
export function placePlayer(
  world: World,
  ground: Ground,
  target: RingPos,
  look: readonly [number, number],
  opts: SafePlacementOptions = {},
): PlacementResult {
  const ring = isWorldObject(world) ? world.ring : null;
  const placed = resolvePlacement(ground, target, {
    circumferenceM: ring?.circumferenceM,
    widthM: ring?.widthM,
    ...(opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}),
  });
  if (!isWorldObject(world)) return placed;
  setMode(world, placed.mode);

  const eyePos: RingPos =
    placed.mode === 'walk'
      ? { ts0: placed.pos.ts0, s: placed.pos.s, u: placed.pos.u, h: placed.pos.h + EYE_HEIGHT_M }
      : { ...placed.pos };
  teleport(world, eyePos, look);
  dryWaterState(getWaterState(world));

  if (ring) {
    const rt = getOrCreateRuntime(world, ring);
    // Keep customGround untouched when using the ring's default ground so ring switches
    // continue picking up each new ring's generated terrain automatically.
    const defGround = defaultGroundForRing(ring);
    if (ground === defGround) {
      rt.customGround = null;
      rt.defaultGround = defGround;
    } else {
      rt.customGround = ground;
    }
    rt.lastRing = ring;
    rt.lastMode = placed.mode;
    resetCapsule(rt.capsule, placed.pos, ring.circumferenceM, placed.mode === 'walk');
    resetSupportCacheRevision(rt);
    resetTraversalFeelMotion(rt.feel);
    rt.feel.wasGrounded = placed.mode === 'walk';
    if (isTraversalFeelEnabled(world)) {
      world.view.fovRad = getBaseFovRad(world);
    }
    copyPos(world.view.pos, rt.lastEyePos);
    rt.hasLastEye = placed.mode === 'walk';
  }
  return placed;
}

const scratchFoot: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchMove: WaterMove = { moveS: 0, moveU: 0, run: false, rise: false, dive: false };
const scratchFeelStep: TraversalFeelStepOut = {
  moveS: 0,
  moveU: 0,
  jumpTriggered: false,
  useCoyoteGround: false,
  jumpVelocityMps: JUMP_VELOCITY_MPS,
  cutJump: false,
  stepHeightM: 0,
};
const scratchSpin = {
  radiusM: 1,
  omegaRadS: 0,
};

/** Keeps the capsule's feet at least `SPIN_AXIS_CLEARANCE_M` from the rotation axis, where a weightless player would otherwise coast out of the habitat. */
function keepClearOfSpinAxis(capsule: CapsuleState, radiusM: number, circumferenceM: number): void {
  if (!Number.isFinite(radiusM) || radiusM <= SPIN_AXIS_CLEARANCE_M) return;
  const foot = getFootPos(capsule, circumferenceM, scratchAxisFoot);
  const maxH = Math.max(2, radiusM - SPIN_AXIS_CLEARANCE_M);
  if (foot.h > maxH) {
    capsule.localH -= foot.h - maxH;
    if (capsule.velH > 0) capsule.velH = 0;
  }
}
const SPIN_AXIS_CLEARANCE_M = 2;
const scratchAxisFoot: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function resetRuntimeOnRingDetach(world: World): void {
  if (!isWorldObject(world)) return;
  const rt = runtimes.get(world);
  if (!rt) return;
  rt.lastRing = null;
  rt.defaultGround = null;
  rt.hasLastEye = false;
  rt.capsule.velS = 0;
  rt.capsule.velU = 0;
  rt.capsule.velH = 0;
  rt.capsule.grounded = false;
  rt.capsule.onSteepSlope = false;
  invalidateCapsuleSupportCache(rt.capsule);
  resetSupportCacheRevision(rt);
  resetTraversalFeelMotion(rt.feel);
}

/**
 * Kinematic capsule player controller (order 110, right after `fly` at order 100).
 *
 * `fly/system.ts` owns the `flyToggle` rising-edge switch so both systems never
 * double-toggle `view.mode`. This system tracks mode transitions, teleports, ring
 * changes and scripted paths so switching between fly and walk is seamless.
 */
export const system: System = {
  name: 'player',
  order: 110,
  tick(world, dtS) {
    if (!isWorldObject(world) || !world.view?.pos || !world.input?.cur) return;
    const { ring, view, input } = world;
    if (!ring || !isValidCircumference(ring.circumferenceM)) {
      resetRuntimeOnRingDetach(world);
      return;
    }
    if (!Number.isFinite(dtS) || dtS <= 0) {
      return;
    }

    const rt = getOrCreateRuntime(world, ring);

    // Pause walking while in fly mode, while craft or glider owns the view, or while a scripted path plays.
    if (
      world.path ||
      view.mode !== 'walk' ||
      isCraftControllingView(world) ||
      isGliderControllingView(world)
    ) {
      if (rt.lastMode === 'walk') {
        rt.capsule.velS = 0;
        rt.capsule.velU = 0;
        rt.capsule.velH = 0;
        rt.capsule.grounded = false;
        invalidateCapsuleSupportCache(rt.capsule);
        resetSupportCacheRevision(rt);
        resetTraversalFeelMotion(rt.feel);
        if (isTraversalFeelEnabled(world) && world.path) {
          view.fovRad = getBaseFovRad(world);
        }
      }
      rt.lastMode = view.mode;
      rt.hasLastEye = false;
      return;
    }

    const feelEnabled = isTraversalFeelEnabled(world);
    const C = ring.circumferenceM;
    const ground = activeGround(rt, ring);
    const ringChanged = rt.lastRing !== ring;
    const modeEntered = rt.lastMode !== 'walk';
    // `stepWorld` copied `view.pos` -> `view.prev` at tick start; if `view.prev` differs
    // from the eye position we wrote on the previous tick, someone called `teleport` or `setRing`.
    const teleported = !rt.hasLastEye || posChangedExternally(view.prev, rt.lastEyePos, C);

    if (ringChanged || modeEntered || teleported) {
      rt.lastRing = ring;
      rt.lastMode = 'walk';
      // Clear stale swim hysteresis from the previous ring/position while keeping this tick's
      // fresh water sample (written by water/system at order 50).
      const ws = getWaterState(world);
      if (ws.mode === 'swim') ws.mode = 'dry';
      const posWasCorrupt = !isFiniteRingPos(view.pos);
      const safeTs0 = Number.isFinite(view.pos.ts0) ? view.pos.ts0 : 0;
      const safeS = Number.isFinite(view.pos.s) ? view.pos.s : 0;
      const safeU = Number.isFinite(view.pos.u) ? view.pos.u : 0;
      let groundH = Number.NaN;
      try {
        groundH = ground.heightAt(safeTs0, safeS, safeU);
      } catch {
        groundH = Number.NaN;
      }
      const rawFootH = Number.isFinite(view.pos.h) ? view.pos.h - EYE_HEIGHT_M : Number.NaN;
      const finiteGround = Number.isFinite(groundH);
      const liftedOutOfGround = finiteGround && (!Number.isFinite(rawFootH) || rawFootH < groundH);
      const footH = liftedOutOfGround ? groundH : Number.isFinite(rawFootH) ? rawFootH : 0;
      const onSurface = finiteGround && Math.abs(footH - groundH) <= 0.05;
      resetCapsule(rt.capsule, { ts0: safeTs0, s: safeS, u: safeU, h: footH }, C, onSurface);
      resetSupportCacheRevision(rt);
      resetTraversalFeelMotion(rt.feel);
      rt.feel.wasGrounded = onSurface;
      if (feelEnabled && (ringChanged || (teleported && !modeEntered))) {
        view.fovRad = getBaseFovRad(world);
      }
      if (liftedOutOfGround || posWasCorrupt) {
        view.pos.ts0 = rt.capsule.origin.ts0;
        view.pos.s = rt.capsule.origin.s;
        view.pos.u = rt.capsule.origin.u;
        view.pos.h = footH + EYE_HEIGHT_M;
        copyPos(view.pos, view.prev);
      }
    }

    // Horizontal wish direction in local (s, u) frame (same yaw convention as fly.ts).
    const cur = input.cur;
    const fwd = Number.isFinite(cur.moveY) ? cur.moveY : 0;
    const side = Number.isFinite(cur.moveX) ? cur.moveX : 0;
    const run = (cur.buttons & INPUT_BUTTONS.run) !== 0;
    const crouch = (cur.buttons & INPUT_BUTTONS.crouch) !== 0;
    let unitS = 0;
    let unitU = 0;
    let inputMag = 0;
    let moveS = 0;
    let moveU = 0;
    if ((fwd !== 0 || side !== 0) && Number.isFinite(view.yaw)) {
      const cy = Math.cos(view.yaw);
      const sy = Math.sin(view.yaw);
      const axisMax = Math.max(Math.abs(fwd), Math.abs(side));
      const preScale = axisMax > 1 ? 1 / axisMax : 1;
      const normFwd = fwd * preScale;
      const normSide = side * preScale;
      const dirS = normFwd * cy - normSide * sy;
      const dirU = normFwd * sy + normSide * cy;
      const len = Math.hypot(dirS, dirU);
      if (Number.isFinite(len) && len > 0) {
        unitS = dirS / len;
        unitU = dirU / len;
        inputMag = Math.min(len, 1);
        const speed = run ? RUN_SPEED_MPS : WALK_SPEED_MPS;
        moveS = unitS * inputMag * speed;
        moveU = unitU * inputMag * speed;
      }
    }

    const jumpPressed = discretePressCount(input, INPUT_BUTTONS.jump, 'jumpPresses') > 0;
    const jumpHeld = (cur.buttons & INPUT_BUTTONS.jump) !== 0;
    const gravityG =
      Number.isFinite(world.spin.gravityG) && world.spin.gravityG >= 0 ? world.spin.gravityG : 1;
    let spinFrame: SpinFrame | undefined;
    // Every ring and cylinder is a rotating frame: Coriolis deflection and the spinward weight
    // shift emerge from integrating it, with no per-ring-type rule and no tuning constant.
    if (Number.isFinite(ring.radiusM) && ring.radiusM > 0) {
      scratchSpin.radiusM = ring.radiusM;
      scratchSpin.omegaRadS =
        Number.isFinite(world.spin.omegaRadS) && world.spin.omegaRadS >= 0
          ? world.spin.omegaRadS
          : 0;
      spinFrame = scratchSpin;
    }
    const reducedMotion = feelEnabled ? isTraversalFeelReducedMotion(world) : false;
    let effectiveJumpPressed = jumpPressed;
    let jumpVelocityMps = JUMP_VELOCITY_MPS;
    let feelStepHeightM = 0;

    if (feelEnabled) {
      applyWalkPaceWheel(rt.feel, cur.wheelAccum - input.prev.wheelAccum);
      stepTraversalFeelMove(
        rt.feel,
        rt.capsule.grounded,
        rt.capsule.velH,
        rt.capsule.groundNormal,
        unitS,
        unitU,
        inputMag,
        run,
        crouch,
        jumpPressed,
        reducedMotion,
        dtS,
        scratchFeelStep,
        jumpHeld,
      );
      moveS = scratchFeelStep.moveS;
      moveU = scratchFeelStep.moveU;
      effectiveJumpPressed = scratchFeelStep.jumpTriggered;
      jumpVelocityMps = scratchFeelStep.jumpVelocityMps;
      feelStepHeightM = scratchFeelStep.stepHeightM;
    }

    // Water (`?flags=sim-water`): wading slows and pushes; swimming moves the capsule itself.
    const wm = scratchMove;
    wm.moveS = moveS;
    wm.moveU = moveU;
    wm.run = run;
    wm.rise = jumpHeld;
    wm.dive = crouch;
    const wasGroundedBeforeStep = rt.capsule.grounded;
    const footHBeforeStep = rt.capsule.origin.h + rt.capsule.localH;
    const swam = waterStep(world, rt.capsule, ground, C, wm, dtS);
    if (!swam) {
      if (feelEnabled && scratchFeelStep.useCoyoteGround) {
        // Coyote-time ledge jump: briefly mark grounded so `stepCapsule` performs its exact launch.
        rt.capsule.grounded = true;
      }
      if (feelEnabled && scratchFeelStep.cutJump) {
        rt.capsule.velH *= TRAVERSAL_FEEL.shortHopRetention;
      }
      const ws = getWaterState(world);
      const allowSupportCache = rt.walkRecovery === null;
      const spinOmegaRadS = spinFrame ? spinFrame.omegaRadS : 0;
      const spinRadiusM = spinFrame ? spinFrame.radiusM : 0;
      const spinMps = Number.isFinite(world.spin.spinMps) ? world.spin.spinMps : 0;
      const flagsSig = computeRelevantFlagsSig(world.flags);
      const envChanged =
        !allowSupportCache ||
        rt.cacheWalkRecovery !== rt.walkRecovery ||
        rt.cacheCustomGround !== rt.customGround ||
        rt.cacheGround !== ground ||
        !sameFloat(rt.cacheGravityG, gravityG) ||
        !sameFloat(rt.cacheOmegaRadS, spinOmegaRadS) ||
        !sameFloat(rt.cacheRadiusM, spinRadiusM) ||
        !sameFloat(rt.cacheSpinMps, spinMps) ||
        !sameFloat(rt.cacheDtS, dtS) ||
        rt.cacheWaterKind !== ws.kind ||
        rt.cacheWaterMode !== ws.mode ||
        !sameFloat(rt.cacheWaterDepthM, ws.depthM) ||
        !sameFloat(rt.cacheWaterSurfaceM, ws.surfaceM) ||
        rt.cacheFlagsSig !== flagsSig;

      if (envChanged) {
        invalidateCapsuleSupportCache(rt.capsule);
        rt.cacheSafetyClean = false;
        rt.cacheWalkRecovery = rt.walkRecovery;
        rt.cacheCustomGround = rt.customGround;
        rt.cacheGround = ground;
        rt.cacheGravityG = gravityG;
        rt.cacheOmegaRadS = spinOmegaRadS;
        rt.cacheRadiusM = spinRadiusM;
        rt.cacheSpinMps = spinMps;
        rt.cacheDtS = dtS;
        rt.cacheWaterKind = ws.kind;
        rt.cacheWaterMode = ws.mode;
        rt.cacheWaterDepthM = ws.depthM;
        rt.cacheWaterSurfaceM = ws.surfaceM;
        rt.cacheFlagsSig = flagsSig;
      }

      stepCapsule(
        rt.capsule,
        ground,
        C,
        gravityG,
        wm.moveS,
        wm.moveU,
        effectiveJumpPressed,
        dtS,
        jumpVelocityMps,
        feelStepHeightM,
        spinFrame,
        allowSupportCache,
      );
      if (spinFrame !== undefined) keepClearOfSpinAxis(rt.capsule, ring.radiusM, C);
      const usedSupportCache = allowSupportCache && didLastStepUseSupportCache();
      if (
        !(
          usedSupportCache &&
          rt.cacheSafetyClean &&
          allowSupportCache &&
          rt.customGround === null &&
          isImmutableGround(ground)
        )
      ) {
        const recovered = enforceWalkUnderTerrainSafety(
          rt.capsule,
          ground,
          C,
          rt.walkRecovery,
          rt.customGround === null,
        );
        rt.cacheSafetyClean =
          !recovered && allowSupportCache && rt.customGround === null && isImmutableGround(ground);
      }
      if (feelEnabled && wasGroundedBeforeStep && rt.capsule.grounded && !effectiveJumpPressed) {
        const footHAfterStep = rt.capsule.origin.h + rt.capsule.localH;
        applyTraversalStepSmoothing(rt.feel, footHAfterStep - footHBeforeStep, reducedMotion);
      }
    } else {
      invalidateCapsuleSupportCache(rt.capsule);
      rt.cacheSafetyClean = false;
    }

    if (feelEnabled) {
      if (swam) {
        rt.feel.sprintSustainedS = 0;
        rt.feel.striderFraction = 0;
        rt.feel.coyoteTimerS = 0;
        rt.feel.jumpBufferS = 0;
        rt.feel.jumpAscentActive = false;
        rt.feel.eyeDipOffsetM = 0;
        rt.feel.eyeStepOffsetM = 0;
        rt.feel.wasGrounded = false;
      }
      const capVelS = Number.isFinite(rt.capsule.velS) ? rt.capsule.velS : 0;
      const capVelU = Number.isFinite(rt.capsule.velU) ? rt.capsule.velU : 0;
      const resolvedSpeed = Math.hypot(capVelS, capVelU);
      const wading = !swam && getWaterState(world).mode === 'wade';
      if (wading) {
        // While wading, `waterStep` already applies `wadeSpeedFactor(depth)` to `wm` each tick;
        // avoid feeding the wading-scaled velocity back into `rt.feel.vel` (which would compound
        // the drag factor every tick), and only damp `rt.feel.vel` when a wall/cliff blocks movement.
        const wishSpeed = Math.hypot(wm.moveS, wm.moveU);
        if (wishSpeed > 1e-6 && resolvedSpeed < wishSpeed - 1e-4) {
          const ratio = resolvedSpeed / wishSpeed;
          rt.feel.velS *= ratio;
          rt.feel.velU *= ratio;
        }
      } else {
        // Sync resolved capsule velocity back into feel state so steep walls damp momentum cleanly.
        rt.feel.velS = capVelS;
        rt.feel.velU = capVelU;
      }
      if (
        !swam &&
        resolvedSpeed < TRAVERSAL_FEEL.walkSpeedMps * 0.5 &&
        rt.feel.sprintSustainedS > 0
      ) {
        // Blocked by a cliff/wall: decay strider charge instead of building speed while stuck.
        rt.feel.sprintSustainedS = Math.max(
          0,
          rt.feel.sprintSustainedS - dtS * (TRAVERSAL_FEEL.striderDecayPerS + 1),
        );
        rt.feel.striderFraction = Math.max(
          0,
          Math.min(
            1,
            (rt.feel.sprintSustainedS - TRAVERSAL_FEEL.striderRampDelayS) /
              Math.max(1e-6, TRAVERSAL_FEEL.striderRampDurationS),
          ),
        );
      }
      stepDynamicFov(view, resolvedSpeed, dtS, reducedMotion, getBaseFovRad(world));
    }

    getFootPos(rt.capsule, C, scratchFoot);
    view.pos.ts0 = scratchFoot.ts0;
    view.pos.s = scratchFoot.s;
    view.pos.u = scratchFoot.u;
    view.pos.h =
      scratchFoot.h +
      EYE_HEIGHT_M +
      (feelEnabled ? rt.feel.eyeDipOffsetM + rt.feel.eyeStepOffsetM : 0);
    copyPos(view.pos, rt.lastEyePos);
    rt.hasLastEye = true;
    rt.lastMode = 'walk';
    world.spin.effectiveG =
      Number.isFinite(ring.radiusM) && ring.radiusM > 0
        ? effectiveSpinGravityG(ring.radiusM, world.spin.omegaRadS, scratchFoot.h, rt.capsule.velS)
        : gravityG;
  },
};
