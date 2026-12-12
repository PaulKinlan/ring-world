// Hull-walk movement controller, free-drift state machine, automatic safety tether recovery,
// and `hullWalkSystem` (docs/tasks/sim-hull-walk.md, docs/design/60-the-hull-walk.md).
//
// Stored in a `WeakMap<World, HullWalkRuntime>` so `World` stays untouched and completely inert
// (`0.000 ms`, `0` heap allocs) whenever `?flags=hull-walk` is disabled.
import {
  deltaPosS,
  INPUT_BUTTONS,
  type RingPos,
  type RingSpec,
  STANDARD_GRAVITY_MPS2,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { discretePressCount } from '../core/input.ts';
import { wrapPos } from '../core/pos.ts';
import type { System, World } from '../core/types.ts';
import { activeSpinRing, teleport } from '../core/world.ts';
import { createBootHoldEvaluation, evaluateBootHoldInto } from './boots.ts';
import {
  createFlatHullSampler,
  createHullSurfaceSample,
  createWorldgenHatchesProvider,
  createWorldgenHullSampler,
  HULL_WALK_FLAG,
  type HullHatch,
  type HullSurfaceSample,
  type HullSurfaceSampler,
} from './hull-surface.ts';
import { createFreeDriftSample, evaluateFreeDriftInto, outwardSpinGravityMps2 } from './physics.ts';
import {
  type BootHoldEvaluation,
  DEFAULT_HULL_BOOT_CONFIG,
  DEFAULT_HULL_TETHER_CONFIG,
  type FreeDriftSample,
  HULL_EYE_HEIGHT_M,
  HULL_WALK_SYSTEM_ORDER,
  type HullBootConfig,
  type HullReleaseReason,
  type HullTetherConfig,
  type HullVelocity,
  type HullWalkComfort,
  type HullWalkEvent,
  type HullWalkPhase,
  type HullWalkSnapshot,
  REDUCED_MOTION_HULL_TETHER_CONFIG,
} from './types.ts';

type HullWalkEventListener = (event: HullWalkEvent) => void;

const MAX_PENDING_EVENTS = 64;
const MAX_DT_S = 0.25;

interface HullWalkRuntime {
  phase: HullWalkPhase;
  lastRing: RingSpec | null;
  sampler: HullSurfaceSampler;
  hatchesProvider: ((pos: RingPos, radiusM: number) => readonly HullHatch[]) | null;
  /** True once a caller attached its own sampler / provider; otherwise worldgen's are used. */
  customSampler: boolean;
  customHatches: boolean;
  /** The ring the default worldgen sampler / provider were built for. */
  defaultsRing: RingSpec | null;
  bootConfig: HullBootConfig;
  comfort: HullWalkComfort;
  lastHatch: HullHatch | null;
  footPos: RingPos;
  eyePos: RingPos;
  vel: HullVelocity;
  speedMps: number;
  outwardGravityMps2: number;
  holdLoad: number;
  surface: HullSurfaceSample;
  probeSurface: HullSurfaceSample;
  prevSurfaceHeightM: number;
  hasPrevSurface: boolean;
  // Free-drift anchor (exact analytic evaluation).
  releasePos: RingPos;
  releaseVel: HullVelocity;
  driftElapsedS: number;
  driftDistanceM: number;
  maxDriftDistanceM: number;
  radialSeparationM: number;
  lastReleaseReason: HullReleaseReason | null;
  // Tether return interpolation anchor.
  tetherStartPos: RingPos;
  tetherElapsedS: number;
  tetherDurationS: number;
  tetherProgress: number;
  // Scratch & event queues.
  driftScratch: FreeDriftSample;
  holdScratch: BootHoldEvaluation;
  listeners: Set<HullWalkEventListener>;
  pendingEvents: HullWalkEvent[];
  checkpointScanCounter: number;
}

const runtimes = new WeakMap<World, HullWalkRuntime>();

function clonePos(src: RingPos): RingPos {
  return { ts0: src.ts0, s: src.s, u: src.u, h: src.h };
}

function copyPosInto(src: RingPos, dst: RingPos): void {
  dst.ts0 = src.ts0;
  dst.s = src.s;
  dst.u = src.u;
  dst.h = src.h;
}

function smootherstep01(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function activeTetherConfig(rt: HullWalkRuntime): HullTetherConfig {
  return rt.comfort.reducedMotion ? REDUCED_MOTION_HULL_TETHER_CONFIG : DEFAULT_HULL_TETHER_CONFIG;
}

function createRuntime(ring: RingSpec | null): HullWalkRuntime {
  return {
    phase: 'inside',
    lastRing: ring,
    sampler: createFlatHullSampler(-520, 1),
    hatchesProvider: null,
    customSampler: false,
    customHatches: false,
    defaultsRing: null,
    bootConfig: DEFAULT_HULL_BOOT_CONFIG,
    comfort: {
      reducedMotion: false,
      showFloorGrid: false,
      fixedHorizon: false,
    },
    lastHatch: null,
    footPos: { ts0: 0, s: 0, u: 0, h: -520 },
    eyePos: { ts0: 0, s: 0, u: 0, h: -520 - HULL_EYE_HEIGHT_M },
    vel: { vS: 0, vU: 0, vH: 0 },
    speedMps: 0,
    outwardGravityMps2: 0,
    holdLoad: 0,
    surface: createHullSurfaceSample(),
    probeSurface: createHullSurfaceSample(),
    prevSurfaceHeightM: -520,
    hasPrevSurface: false,
    releasePos: { ts0: 0, s: 0, u: 0, h: -520 },
    releaseVel: { vS: 0, vU: 0, vH: 0 },
    driftElapsedS: 0,
    driftDistanceM: 0,
    maxDriftDistanceM: 0,
    radialSeparationM: 0,
    lastReleaseReason: null,
    tetherStartPos: { ts0: 0, s: 0, u: 0, h: -520 },
    tetherElapsedS: 0,
    tetherDurationS: DEFAULT_HULL_TETHER_CONFIG.returnDurationS,
    tetherProgress: 0,
    driftScratch: createFreeDriftSample(),
    holdScratch: createBootHoldEvaluation(),
    listeners: new Set(),
    pendingEvents: [],
    checkpointScanCounter: 0,
  };
}

function getOrCreateRuntime(world: World): HullWalkRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = createRuntime(world.ring);
    runtimes.set(world, rt);
  }
  return rt;
}

function emitEvent(rt: HullWalkRuntime, event: HullWalkEvent): void {
  if (rt.pendingEvents.length >= MAX_PENDING_EVENTS) {
    rt.pendingEvents.shift();
  }
  rt.pendingEvents.push(event);
  if (event.type === 'released') {
    obs.event('hull-walk.released', {
      reason: event.reason,
      hatchId: event.hatchId,
      speedMps: Number(event.speedMps.toFixed(2)),
    });
  } else {
    obs.event('hull-walk.tetherReturn', {
      stage: event.stage,
      hatchId: event.hatchId,
      maxDriftDistanceM: Number(event.maxDriftDistanceM.toFixed(1)),
      reducedMotion: event.reducedMotion,
    });
  }
  for (const fn of rt.listeners) {
    try {
      fn(event);
    } catch {
      // Isolate external listener failures from sim stepping.
    }
  }
}

function syncEyeToView(rt: HullWalkRuntime, world: World): void {
  rt.eyePos.ts0 = rt.footPos.ts0;
  rt.eyePos.s = rt.footPos.s;
  rt.eyePos.u = rt.footPos.u;
  // On the underside hull, boots cling to `footPos.h` and head hangs outward (`-h`).
  rt.eyePos.h = rt.footPos.h - HULL_EYE_HEIGHT_M;
  copyPosInto(rt.eyePos, world.view.pos);
}

function distToHatchM(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.hypot(ds, du, dh);
}

function resetToInside(rt: HullWalkRuntime): void {
  rt.phase = 'inside';
  rt.vel.vS = 0;
  rt.vel.vU = 0;
  rt.vel.vH = 0;
  rt.speedMps = 0;
  rt.holdLoad = 0;
  rt.driftElapsedS = 0;
  rt.driftDistanceM = 0;
  rt.maxDriftDistanceM = 0;
  rt.radialSeparationM = 0;
  rt.tetherElapsedS = 0;
  rt.tetherProgress = 0;
  rt.hasPrevSurface = false;
}

function beginFreeDrift(
  rt: HullWalkRuntime,
  world: World,
  reason: HullReleaseReason,
  pushOffOutwardMps: number,
): void {
  const physRing = activeSpinRing(world) ?? world.ring;
  if (pushOffOutwardMps > 0) {
    // Outward push-off moves away from the ring in the `-h` direction.
    rt.vel.vH -= pushOffOutwardMps;
  }
  copyPosInto(rt.footPos, rt.releasePos);
  rt.releaseVel.vS = rt.vel.vS;
  rt.releaseVel.vU = rt.vel.vU;
  rt.releaseVel.vH = rt.vel.vH;
  rt.phase = 'drifting';
  rt.driftElapsedS = 0;
  rt.driftDistanceM = 0;
  rt.maxDriftDistanceM = 0;
  rt.radialSeparationM = 0;
  rt.tetherElapsedS = 0;
  rt.tetherProgress = 0;
  rt.lastReleaseReason = reason;
  rt.outwardGravityMps2 = physRing ? outwardSpinGravityMps2(physRing, rt.footPos.h, rt.vel.vS) : 0;
  rt.holdLoad = 1;

  emitEvent(rt, {
    type: 'released',
    tick: world.tick,
    timeS: world.clock.timeS,
    reason,
    hatchId: rt.lastHatch?.id ?? 'unknown',
    pos: clonePos(rt.releasePos),
    vel: { vS: rt.releaseVel.vS, vU: rt.releaseVel.vU, vH: rt.releaseVel.vH },
    outwardGravityMps2: rt.outwardGravityMps2,
    speedMps: rt.speedMps,
  });
}

function engageTether(rt: HullWalkRuntime, world: World): void {
  if (!rt.lastHatch) {
    resetToInside(rt);
    return;
  }
  const tCfg = activeTetherConfig(rt);
  copyPosInto(rt.footPos, rt.tetherStartPos);
  rt.phase = 'tether-returning';
  rt.tetherElapsedS = 0;
  rt.tetherDurationS = Math.max(0.25, tCfg.returnDurationS);
  rt.tetherProgress = 0;

  emitEvent(rt, {
    type: 'tetherReturn',
    stage: 'engaged',
    tick: world.tick,
    timeS: world.clock.timeS,
    hatchId: rt.lastHatch.id,
    fromPos: clonePos(rt.tetherStartPos),
    toPos: clonePos(rt.lastHatch.pos),
    maxDriftDistanceM: rt.maxDriftDistanceM,
    driftDurationS: rt.driftElapsedS,
    reducedMotion: rt.comfort.reducedMotion,
  });
}

/**
 * Uses the ring's generated underside (`@arcward/worldgen` `hullSurfaceInto` / `hullHatchesNear`)
 * unless a caller attached its own; partial specs keep the flat stand-in.
 */
function ensureWorldgenDefaults(rt: HullWalkRuntime, ring: RingSpec): void {
  if (rt.defaultsRing === ring) return;
  rt.defaultsRing = ring;
  if (!rt.customSampler) {
    rt.sampler = createWorldgenHullSampler(ring) ?? createFlatHullSampler(-520, 1);
  }
  if (!rt.customHatches) {
    rt.hatchesProvider = createWorldgenHatchesProvider(ring);
  }
}

/** Attaches a custom hull surface sampler (e.g. `@arcward/worldgen` `hullSurfaceInto` or test terrain). */
export function setHullSurfaceSampler(world: World, sampler: HullSurfaceSampler): void {
  const rt = getOrCreateRuntime(world);
  rt.sampler = sampler;
  rt.customSampler = true;
}

/** Attaches a nearby-hatch query provider so walking past another hatch updates `lastHatch`. */
export function setHullHatchesProvider(
  world: World,
  provider: ((pos: RingPos, radiusM: number) => readonly HullHatch[]) | null,
): void {
  const rt = getOrCreateRuntime(world);
  rt.hatchesProvider = provider;
  rt.customHatches = provider !== null;
}

/** Overrides magnetic boot hold parameters (primarily for tests or difficulty presets). */
export function setHullBootConfig(world: World, config: Partial<HullBootConfig>): void {
  const rt = getOrCreateRuntime(world);
  rt.bootConfig = { ...rt.bootConfig, ...config };
}

/** Updates hull-walk comfort settings (`reducedMotion`, `showFloorGrid`, `fixedHorizon`). */
export function setHullWalkComfort(world: World, patch: Partial<HullWalkComfort>): HullWalkComfort {
  const rt = getOrCreateRuntime(world);
  rt.comfort = {
    reducedMotion: patch.reducedMotion ?? rt.comfort.reducedMotion,
    showFloorGrid: patch.showFloorGrid ?? rt.comfort.showFloorGrid,
    fixedHorizon: patch.fixedHorizon ?? rt.comfort.fixedHorizon,
  };
  return rt.comfort;
}

/** Subscribes to `released` and `tetherReturn` events emitted by `world`. Returns an unsubscribe callback. */
export function onHullWalkEvent(world: World, listener: HullWalkEventListener): () => void {
  const rt = getOrCreateRuntime(world);
  rt.listeners.add(listener);
  return () => {
    rt.listeners.delete(listener);
  };
}

/** Drains and returns all queued `HullWalkEvent`s since the last drain call. */
export function drainHullWalkEvents(world: World): HullWalkEvent[] {
  const rt = runtimes.get(world);
  if (!rt || rt.pendingEvents.length === 0) return [];
  const out = rt.pendingEvents.slice();
  rt.pendingEvents.length = 0;
  return out;
}

/** True when the player is currently outside the ring in hull-walk, drifting, or tether-returning mode. */
export function isHullWalkActive(world: World): boolean {
  const rt = runtimes.get(world);
  return rt !== undefined && rt.phase !== 'inside';
}

/** Cycles the player OUT through an undercroft airlock `hatch` onto the underside hull. */
export function enterHullWalk(world: World, hatch: HullHatch): boolean {
  if (!world.flags.has(HULL_WALK_FLAG) || !world.ring || !hatch) return false;
  const rt = getOrCreateRuntime(world);
  rt.lastRing = world.ring;
  ensureWorldgenDefaults(rt, world.ring);
  rt.lastHatch = hatch;
  copyPosInto(hatch.pos, rt.footPos);
  wrapPos(rt.footPos, world.ring.circumferenceM);

  // Snap to sampled hull height if finite, falling back to hatch threshold height.
  rt.sampler.sampleInto(rt.footPos, 'fine', rt.surface);
  if (Number.isFinite(rt.surface.heightM)) {
    rt.footPos.h = rt.surface.heightM;
  }
  rt.prevSurfaceHeightM = rt.footPos.h;
  rt.hasPrevSurface = true;

  rt.phase = 'walking';
  rt.vel.vS = 0;
  rt.vel.vU = 0;
  rt.vel.vH = 0;
  rt.speedMps = 0;
  rt.driftElapsedS = 0;
  rt.driftDistanceM = 0;
  rt.maxDriftDistanceM = 0;
  rt.radialSeparationM = 0;
  rt.tetherElapsedS = 0;
  rt.tetherProgress = 0;
  rt.lastReleaseReason = null;

  const physRing = activeSpinRing(world) ?? world.ring;
  rt.outwardGravityMps2 = outwardSpinGravityMps2(physRing, rt.footPos.h, 0);
  evaluateBootHoldInto(
    physRing,
    rt.surface,
    rt.prevSurfaceHeightM,
    0,
    0,
    false,
    rt.bootConfig,
    rt.holdScratch,
  );
  rt.holdLoad = rt.holdScratch.holdLoad;

  syncEyeToView(rt, world);
  copyPosInto(rt.eyePos, world.view.prev);
  obs.event('hull-walk.enter', { hatchId: hatch.id });
  return true;
}

/** Cycles the player BACK INSIDE through `lastHatch` into the undercroft when within hatch reach. */
export function exitHullWalk(world: World, force = false): boolean {
  const rt = runtimes.get(world);
  if (!rt || rt.phase === 'inside' || !world.ring || !rt.lastHatch) return false;
  if (!force) {
    if (rt.phase !== 'walking') return false;
    const dist = distToHatchM(rt.footPos, rt.lastHatch.pos, world.ring.circumferenceM);
    if (dist > activeTetherConfig(rt).hatchCheckpointRadiusM) return false;
  }
  const dest = rt.lastHatch.undercroftPos;
  const hatchId = rt.lastHatch.id;
  resetToInside(rt);
  teleport(world, dest, [world.view.yaw, world.view.pitch]);
  obs.event('hull-walk.exit', { hatchId });
  return true;
}

/** Explicitly releases magnetic boots while walking on the hull, entering exact free drift. */
export function releaseHullBoots(
  world: World,
  reason: HullReleaseReason = 'manual',
  pushOffOutwardMps = 0,
): boolean {
  const rt = runtimes.get(world);
  if (rt?.phase !== 'walking' || !world.ring) return false;
  beginFreeDrift(
    rt,
    world,
    reason,
    Math.max(0, Number.isFinite(pushOffOutwardMps) ? pushOffOutwardMps : 0),
  );
  return true;
}

/** Immediately engages the safety tether during free drift to reel the player back to `lastHatch`. */
export function triggerTetherReturn(world: World): boolean {
  const rt = runtimes.get(world);
  if (rt?.phase !== 'drifting' || !world.ring) return false;
  engageTether(rt, world);
  return true;
}

/** Returns a read-only telemetry snapshot of the current hull-walk state. */
export function getHullWalkState(world: World): HullWalkSnapshot {
  const rt = runtimes.get(world);
  if (!rt) {
    return {
      active: false,
      phase: 'inside',
      footPos: clonePos(world.view.pos),
      eyePos: clonePos(world.view.pos),
      vel: { vS: 0, vU: 0, vH: 0 },
      speedMps: 0,
      outwardGravityMps2: 0,
      outwardGravityG: 0,
      holdLoad: 0,
      surfaceMaterial: 'plate',
      surfaceGrip: 1,
      surfaceFeatureKind: null,
      lastHatchId: null,
      lastHatchPos: null,
      canExitAtHatch: false,
      driftElapsedS: 0,
      driftDistanceM: 0,
      radialSeparationM: 0,
      tetherProgress: 0,
      lastReleaseReason: null,
      comfort: { reducedMotion: false, showFloorGrid: false, fixedHorizon: false },
    };
  }
  const C = world.ring?.circumferenceM ?? 64;
  const canExitAtHatch =
    rt.phase === 'walking' &&
    rt.lastHatch !== null &&
    distToHatchM(rt.footPos, rt.lastHatch.pos, C) <= activeTetherConfig(rt).hatchCheckpointRadiusM;
  return {
    active: rt.phase !== 'inside',
    phase: rt.phase,
    footPos: clonePos(rt.footPos),
    eyePos: clonePos(rt.eyePos),
    vel: { vS: rt.vel.vS, vU: rt.vel.vU, vH: rt.vel.vH },
    speedMps: rt.speedMps,
    outwardGravityMps2: rt.outwardGravityMps2,
    outwardGravityG: rt.outwardGravityMps2 / STANDARD_GRAVITY_MPS2,
    holdLoad: rt.holdLoad,
    surfaceMaterial: rt.surface.material,
    surfaceGrip: rt.surface.grip,
    surfaceFeatureKind: rt.surface.featureKind,
    lastHatchId: rt.lastHatch?.id ?? null,
    lastHatchPos: rt.lastHatch ? clonePos(rt.lastHatch.pos) : null,
    canExitAtHatch,
    driftElapsedS: rt.driftElapsedS,
    driftDistanceM: rt.driftDistanceM,
    radialSeparationM: rt.radialSeparationM,
    tetherProgress: rt.tetherProgress,
    lastReleaseReason: rt.lastReleaseReason,
    comfort: rt.comfort,
  };
}

function stepWalking(
  rt: HullWalkRuntime,
  world: World,
  ring: RingSpec,
  physRing: RingSpec,
  dtS: number,
): void {
  const cur = world.input.cur;
  const fwd = Number.isFinite(cur.moveY) ? cur.moveY : 0;
  const side = Number.isFinite(cur.moveX) ? cur.moveX : 0;
  const run = (cur.buttons & INPUT_BUTTONS.run) !== 0;
  const jumpPressed = discretePressCount(world.input, INPUT_BUTTONS.jump, 'jumpPresses') > 0;

  let wishVS = 0;
  let wishVU = 0;
  if ((fwd !== 0 || side !== 0) && Number.isFinite(world.view.yaw)) {
    const cy = Math.cos(world.view.yaw);
    const sy = Math.sin(world.view.yaw);
    const axisMax = Math.max(Math.abs(fwd), Math.abs(side));
    const preScale = axisMax > 1 ? 1 / axisMax : 1;
    const normFwd = fwd * preScale;
    const normSide = side * preScale;
    const dirS = normFwd * cy - normSide * sy;
    const dirU = normFwd * sy + normSide * cy;
    const len = Math.hypot(dirS, dirU);
    if (len > 0 && Number.isFinite(len)) {
      const mag = Math.min(1, len);
      const targetSpeed = run ? rt.bootConfig.runSpeedMps : rt.bootConfig.walkSpeedMps;
      wishVS = (dirS / len) * mag * targetSpeed;
      wishVU = (dirU / len) * mag * targetSpeed;
    }
  }

  // Smooth tangential acceleration toward wish velocity.
  const maxDv = rt.bootConfig.accelMps2 * dtS;
  const dvS = wishVS - rt.vel.vS;
  const dvU = wishVU - rt.vel.vU;
  const dvLen = Math.hypot(dvS, dvU);
  if (dvLen <= maxDv || dvLen <= 1e-12) {
    rt.vel.vS = wishVS;
    rt.vel.vU = wishVU;
  } else {
    const scale = maxDv / dvLen;
    rt.vel.vS += dvS * scale;
    rt.vel.vU += dvU * scale;
  }
  rt.vel.vH = 0;
  rt.speedMps = Math.hypot(rt.vel.vS, rt.vel.vU);

  // Advance foot position tangentially across the underside hull, clamping inside ±halfWidthM.
  const C = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const ds = rt.vel.vS * dtS;
  const du = rt.vel.vU * dtS;
  if (ds !== 0) {
    rt.footPos.s += ds;
    wrapPos(rt.footPos, C);
  }
  rt.footPos.u = Math.max(-halfW, Math.min(halfW, rt.footPos.u + du));

  // Sample hull surface under boots at new position.
  rt.sampler.sampleInto(rt.footPos, 'fine', rt.probeSurface);
  const prevH = rt.hasPrevSurface ? rt.prevSurfaceHeightM : rt.footPos.h;

  // Evaluate magnetic boot hold limits before committing new surface height.
  const hold = evaluateBootHoldInto(
    physRing,
    rt.probeSurface,
    prevH,
    rt.speedMps,
    rt.vel.vS,
    jumpPressed,
    rt.bootConfig,
    rt.holdScratch,
  );
  rt.outwardGravityMps2 = hold.outwardGravityMps2;
  rt.holdLoad = hold.holdLoad;

  if (!hold.held && hold.reason !== null) {
    const pushOff = hold.reason === 'jump' ? rt.bootConfig.jumpPushOffMps : 0;
    beginFreeDrift(rt, world, hold.reason, pushOff);
    syncEyeToView(rt, world);
    return;
  }

  // Boots hold cleanly: commit hull surface height and copy sample state.
  rt.surface.datumM = rt.probeSurface.datumM;
  rt.surface.reliefM = rt.probeSurface.reliefM;
  rt.surface.heightM = rt.probeSurface.heightM;
  rt.surface.normalS = rt.probeSurface.normalS;
  rt.surface.normalU = rt.probeSurface.normalU;
  rt.surface.normalH = rt.probeSurface.normalH;
  rt.surface.material = rt.probeSurface.material;
  rt.surface.materialId = rt.probeSurface.materialId;
  rt.surface.roughness = rt.probeSurface.roughness;
  rt.surface.grip = rt.probeSurface.grip;
  rt.surface.emissive = rt.probeSurface.emissive;
  rt.surface.featureKind = rt.probeSurface.featureKind;

  rt.footPos.h = rt.surface.heightM;
  rt.prevSurfaceHeightM = rt.footPos.h;
  rt.hasPrevSurface = true;

  // Periodically check if the player walked closer to another hatch to update the tether anchor.
  if (rt.hatchesProvider) {
    rt.checkpointScanCounter = (rt.checkpointScanCounter + 1) & 15;
    if (rt.checkpointScanCounter === 0) {
      const tCfg = activeTetherConfig(rt);
      const near = rt.hatchesProvider(rt.footPos, tCfg.hatchCheckpointRadiusM);
      let bestHatch: HullHatch | null = null;
      let bestDist = tCfg.hatchCheckpointRadiusM;
      for (let i = 0; i < near.length; i++) {
        const cand = near[i];
        if (!cand) continue;
        const d = distToHatchM(rt.footPos, cand.pos, C);
        if (d <= bestDist) {
          bestDist = d;
          bestHatch = cand;
        }
      }
      if (bestHatch !== null) {
        rt.lastHatch = bestHatch;
      }
    }
  }

  syncEyeToView(rt, world);
}

function stepDrifting(rt: HullWalkRuntime, world: World, physRing: RingSpec, dtS: number): void {
  rt.driftElapsedS += dtS;
  const sample = evaluateFreeDriftInto(
    physRing,
    rt.releasePos,
    rt.releaseVel,
    rt.driftElapsedS,
    rt.driftScratch,
  );
  copyPosInto(sample.pos, rt.footPos);
  rt.vel.vS = sample.vel.vS;
  rt.vel.vU = sample.vel.vU;
  rt.vel.vH = sample.vel.vH;
  rt.speedMps = Math.hypot(rt.vel.vS, rt.vel.vU, rt.vel.vH);
  rt.driftDistanceM = sample.driftDistanceM;
  if (sample.driftDistanceM > rt.maxDriftDistanceM) {
    rt.maxDriftDistanceM = sample.driftDistanceM;
  }
  rt.radialSeparationM = sample.radialSeparationM;
  rt.outwardGravityMps2 = outwardSpinGravityMps2(physRing, rt.footPos.h, rt.vel.vS);
  rt.holdLoad = 1;

  const tCfg = activeTetherConfig(rt);
  if (rt.driftDistanceM >= tCfg.maxDriftDistanceM || rt.driftElapsedS >= tCfg.maxDriftDurationS) {
    engageTether(rt, world);
  }
  syncEyeToView(rt, world);
}

function stepTetherReturning(rt: HullWalkRuntime, world: World, ring: RingSpec, dtS: number): void {
  if (!rt.lastHatch) {
    resetToInside(rt);
    return;
  }
  rt.tetherElapsedS += dtS;
  const p = Math.min(1, rt.tetherElapsedS / Math.max(0.1, rt.tetherDurationS));
  const ease = smootherstep01(p);
  rt.tetherProgress = p;

  const C = ring.circumferenceM;
  const dsTotal = deltaPosS(rt.tetherStartPos, rt.lastHatch.pos, C);
  const duTotal = rt.lastHatch.pos.u - rt.tetherStartPos.u;
  const dhTotal = rt.lastHatch.pos.h - rt.tetherStartPos.h;

  rt.footPos.ts0 = rt.tetherStartPos.ts0;
  rt.footPos.s = rt.tetherStartPos.s + dsTotal * ease;
  rt.footPos.u = rt.tetherStartPos.u + duTotal * ease;
  rt.footPos.h = rt.tetherStartPos.h + dhTotal * ease;
  wrapPos(rt.footPos, C);

  // Keep exterior suit clearance outside the local hull shell during tether pull-in.
  rt.sampler.sampleInto(rt.footPos, 'coarse', rt.probeSurface);
  if (Number.isFinite(rt.probeSurface.heightM) && rt.footPos.h > rt.probeSurface.heightM) {
    rt.footPos.h = rt.probeSurface.heightM;
  }

  if (p >= 1) {
    copyPosInto(rt.lastHatch.pos, rt.footPos);
    wrapPos(rt.footPos, C);
    rt.sampler.sampleInto(rt.footPos, 'fine', rt.surface);
    if (Number.isFinite(rt.surface.heightM)) {
      rt.footPos.h = rt.surface.heightM;
    }
    rt.prevSurfaceHeightM = rt.footPos.h;
    rt.hasPrevSurface = true;
    rt.vel.vS = 0;
    rt.vel.vU = 0;
    rt.vel.vH = 0;
    rt.speedMps = 0;
    rt.driftDistanceM = 0;
    rt.radialSeparationM = 0;
    rt.phase = 'walking';
    rt.holdLoad = 0;

    emitEvent(rt, {
      type: 'tetherReturn',
      stage: 'arrived',
      tick: world.tick,
      timeS: world.clock.timeS,
      hatchId: rt.lastHatch.id,
      fromPos: clonePos(rt.tetherStartPos),
      toPos: clonePos(rt.lastHatch.pos),
      maxDriftDistanceM: rt.maxDriftDistanceM,
      driftDurationS: rt.driftElapsedS,
      reducedMotion: rt.comfort.reducedMotion,
    });
  }

  syncEyeToView(rt, world);
}

/** Steps the hull-walk simulation forward by `dtS` seconds. Zero allocations in steady state. */
export function stepHullWalk(world: World, dtS: number): void {
  if (!world.flags.has(HULL_WALK_FLAG) || !world.ring) {
    const existing = runtimes.get(world);
    if (existing && existing.phase !== 'inside') {
      resetToInside(existing);
    }
    return;
  }
  const rt = runtimes.get(world);
  if (!rt) return;
  if (rt.lastRing !== world.ring) {
    rt.lastRing = world.ring;
    if (rt.phase !== 'inside') {
      resetToInside(rt);
    }
    return;
  }
  if (rt.phase === 'inside') return;
  if (!Number.isFinite(dtS) || dtS <= 0) return;

  const safeDt = Math.min(dtS, MAX_DT_S);
  const physRing = activeSpinRing(world) ?? world.ring;

  if (rt.phase === 'walking') {
    stepWalking(rt, world, world.ring, physRing, safeDt);
  } else if (rt.phase === 'drifting') {
    stepDrifting(rt, world, physRing, safeDt);
  } else {
    stepTetherReturning(rt, world, world.ring, safeDt);
  }
}

/**
 * Hull-walk simulation system (`order: 245`). Completely inert unless `?flags=hull-walk` is active
 * and the player has cycled out through an undercroft hatch.
 */
export const hullWalkSystem: System = {
  name: 'hull-walk',
  order: HULL_WALK_SYSTEM_ORDER,
  tick(world, dtS) {
    stepHullWalk(world, dtS);
  },
};
