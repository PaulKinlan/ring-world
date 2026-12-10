// Per-world WeakMap runtime, zero-alloc snapshot container, and public controls/transitions
// for `sim-system-space` (`?flags=system-space`, docs/design/29-leaving-the-ring.md).
import { deltaPosS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { World } from '../core/types.ts';
import { setMode, teleport } from '../core/world.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import {
  createRingStarFrame,
  type RingStarFrame,
  ringPosToStarPosVelInto,
  updateRingStarFrame,
  updateShadowPlatesInto,
} from './orbit.ts';
import {
  findRimPort,
  type NearestRimPortOut,
  nearestRimPortInto,
  rimPortsForRing,
  wrapSystemSpaceAbsS,
} from './ports.ts';
import {
  type BeginLaunchOptions,
  type JumpRequestOutcome,
  type LaunchOutcome,
  type ReturnOutcome,
  type RimLaunchPort,
  type StarVec3,
  SYSTEM_SPACE_AU_M,
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M,
  SYSTEM_SPACE_RETURN_DURATION_S,
  SYSTEM_SPACE_SUN_RADIUS_M,
  SYSTEM_SPACE_TRAJECTORY_SAMPLES,
  type SystemSpaceOrbitalControls,
  type SystemSpacePhase,
  type SystemSpaceShadowPlates,
  type SystemSpaceSnapshot,
} from './types.ts';

interface MutableShadowPlates extends SystemSpaceShadowPlates {
  count: number;
  plateRadiusM: number;
  angularLength: number;
  phaseRad: number;
}

interface MutableReturnGuidance {
  targetPortId: string | null;
  readonly targetPortStarPos: StarVec3;
  readonly targetPortStarVel: StarVec3;
  distanceM: number;
  relativeSpeedMps: number;
  spinMatched: boolean;
  alignedForEntry: boolean;
  etaS: number;
}

interface MutableSystemSpaceSnapshot extends SystemSpaceSnapshot {
  active: boolean;
  phase: SystemSpacePhase;
  phaseElapsedS: number;
  phaseDurationS: number;
  phaseProgress: number;
  ringKey: string;
  starClass: string;
  starColorRGB: [number, number, number];
  starLuminositySun: number;
  starRadiusM: number;
  starOrbitDistanceM: number;
  ringRadiusM: number;
  ringWidthM: number;
  ringCircumferenceM: number;
  ringRimWallHeightM: number;
  ringSpinMps: number;
  readonly ringCenterStarPos: StarVec3;
  readonly ringAxisDir: StarVec3;
  ringPhaseRad: number;
  shadowPlates: MutableShadowPlates | null;
  readonly shipStarPos: StarVec3;
  readonly shipStarVel: StarVec3;
  shipSpeedMps: number;
  shipLookYawRad: number;
  shipLookPitchRad: number;
  altitudeAboveFloorM: number;
  distanceFromRingAxisM: number;
  nearestPortId: string | null;
  nearestPortName: string | null;
  nearestPortDistM: number;
  nearestPortHasGate: boolean;
  canLaunchFromPort: boolean;
  inOrbitalSpace: boolean;
  readonly guidance: MutableReturnGuidance;
  readonly trajectoryPreview: StarVec3[];
  trajectoryCount: number;
  lastJumpTarget: string | null;
  jumpRequestCount: number;
}

export interface SystemSpaceRuntime {
  lastRing: RingSpec | null;
  cachedRingKey: string;
  hasTicked: boolean;
  phase: SystemSpacePhase;
  phaseElapsedS: number;
  phaseDurationS: number;
  activePortId: string | null;
  hasSavedViewMode: boolean;
  savedViewMode: 'walk' | 'fly';
  launchStartPos: StarVec3;
  launchStartVel: StarVec3;
  returnStartPos: StarVec3;
  returnStartVel: StarVec3;
  orbitalControls: SystemSpaceOrbitalControls;
  controlsDirty: boolean;
  readonly frame: RingStarFrame;
  readonly shadowPlatesBuf: MutableShadowPlates;
  readonly nearestHit: NearestRimPortOut;
  readonly scratchRingPos: RingPos;
  readonly scratchPortPos: StarVec3;
  readonly scratchPortVel: StarVec3;
  readonly snapshot: MutableSystemSpaceSnapshot;
}

const runtimes = new WeakMap<World, SystemSpaceRuntime>();

function createEmptySnapshot(): MutableSystemSpaceSnapshot {
  const trajectoryPreview: StarVec3[] = [];
  for (let i = 0; i < SYSTEM_SPACE_TRAJECTORY_SAMPLES; i++) {
    trajectoryPreview.push({ x: 0, y: 0, z: 0 });
  }
  return {
    active: false,
    phase: 'on-ring',
    phaseElapsedS: 0,
    phaseDurationS: 0,
    phaseProgress: 0,
    ringKey: '',
    starClass: 'yellow',
    starColorRGB: [1, 1, 1],
    starLuminositySun: 1,
    starRadiusM: SYSTEM_SPACE_SUN_RADIUS_M,
    starOrbitDistanceM: SYSTEM_SPACE_AU_M,
    ringRadiusM: 0,
    ringWidthM: 0,
    ringCircumferenceM: 0,
    ringRimWallHeightM: 0,
    ringSpinMps: 0,
    ringCenterStarPos: { x: 0, y: 0, z: 0 },
    ringAxisDir: { x: 0, y: 1, z: 0 },
    ringPhaseRad: 0,
    shadowPlates: null,
    shipStarPos: { x: 0, y: 0, z: 0 },
    shipStarVel: { x: 0, y: 0, z: 0 },
    shipSpeedMps: 0,
    shipLookYawRad: 0,
    shipLookPitchRad: 0,
    altitudeAboveFloorM: 0,
    distanceFromRingAxisM: 0,
    nearestPortId: null,
    nearestPortName: null,
    nearestPortDistM: Number.POSITIVE_INFINITY,
    nearestPortHasGate: false,
    canLaunchFromPort: false,
    inOrbitalSpace: false,
    guidance: {
      targetPortId: null,
      targetPortStarPos: { x: 0, y: 0, z: 0 },
      targetPortStarVel: { x: 0, y: 0, z: 0 },
      distanceM: Number.POSITIVE_INFINITY,
      relativeSpeedMps: 0,
      spinMatched: false,
      alignedForEntry: false,
      etaS: Number.POSITIVE_INFINITY,
    },
    trajectoryPreview,
    trajectoryCount: 0,
    lastJumpTarget: null,
    jumpRequestCount: 0,
  };
}

export function peekSystemSpaceRuntime(world: World): SystemSpaceRuntime | null {
  return runtimes.get(world) ?? null;
}

export function getOrCreateSystemSpaceRuntime(world: World): SystemSpaceRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      lastRing: null,
      cachedRingKey: '',
      hasTicked: false,
      phase: 'on-ring',
      phaseElapsedS: 0,
      phaseDurationS: 0,
      activePortId: null,
      hasSavedViewMode: false,
      savedViewMode: 'walk',
      launchStartPos: { x: 0, y: 0, z: 0 },
      launchStartVel: { x: 0, y: 0, z: 0 },
      returnStartPos: { x: 0, y: 0, z: 0 },
      returnStartVel: { x: 0, y: 0, z: 0 },
      orbitalControls: {
        forward: 0,
        strafe: 0,
        up: 0,
        boost: false,
        brake: false,
        matchRingSpin: false,
      },
      controlsDirty: false,
      frame: createRingStarFrame(),
      shadowPlatesBuf: { count: 0, plateRadiusM: 0, angularLength: 0, phaseRad: 0 },
      nearestHit: { port: null, distM: Number.POSITIVE_INFINITY },
      scratchRingPos: { ts0: 0, s: 0, u: 0, h: 0 },
      scratchPortPos: { x: 0, y: 0, z: 0 },
      scratchPortVel: { x: 0, y: 0, z: 0 },
      snapshot: createEmptySnapshot(),
    };
    runtimes.set(world, rt);
  }
  return rt;
}

export function clearOrbitalControls(rt: SystemSpaceRuntime): void {
  const c = rt.orbitalControls;
  c.forward = 0;
  c.strafe = 0;
  c.up = 0;
  c.boost = false;
  c.brake = false;
  c.matchRingSpin = false;
  rt.controlsDirty = false;
}

function restoreSavedViewMode(rt: SystemSpaceRuntime, world: World): void {
  if (rt.hasSavedViewMode) {
    setMode(world, rt.savedViewMode);
    rt.hasSavedViewMode = false;
  }
}

export function resetSystemSpaceToSurface(
  rt: SystemSpaceRuntime,
  world: World | null,
  clearRingHistory = false,
): void {
  if (world) {
    restoreSavedViewMode(rt, world);
  } else {
    rt.hasSavedViewMode = false;
  }
  rt.phase = 'on-ring';
  rt.phaseElapsedS = 0;
  rt.phaseDurationS = 0;
  rt.activePortId = null;
  clearOrbitalControls(rt);
  rt.snapshot.phase = 'on-ring';
  rt.snapshot.phaseElapsedS = 0;
  rt.snapshot.phaseDurationS = 0;
  rt.snapshot.phaseProgress = 0;
  rt.snapshot.inOrbitalSpace = false;
  rt.snapshot.trajectoryCount = 0;
  if (clearRingHistory) {
    rt.snapshot.active = false;
    rt.snapshot.lastJumpTarget = null;
    rt.snapshot.jumpRequestCount = 0;
    rt.hasTicked = false;
  }
}

export function isValidRingSpec(ring: RingSpec | null | undefined): ring is RingSpec {
  return (
    ring != null &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0
  );
}

export function syncRingMetadata(
  rt: SystemSpaceRuntime,
  baseRing: RingSpec,
  clockTimeS: number,
  world: World | null = null,
  physRing: RingSpec = baseRing,
): void {
  if (rt.lastRing !== baseRing) {
    resetSystemSpaceToSurface(rt, world, true);
    rt.lastRing = baseRing;
    rt.cachedRingKey =
      typeof baseRing.seed === 'bigint' ? ringKey(baseRing) : `${baseRing.gen}:${baseRing.name}`;
  }

  updateRingStarFrame(physRing, clockTimeS, rt.frame);
  const snap = rt.snapshot;
  snap.active = true;
  snap.ringKey = rt.cachedRingKey;
  const star = physRing.star;
  snap.starClass = typeof star?.starClass === 'string' ? star.starClass : 'G2V';
  const rgb = star?.colorRGB;
  snap.starColorRGB[0] = rgb && Number.isFinite(rgb[0]) ? rgb[0] : 1;
  snap.starColorRGB[1] = rgb && Number.isFinite(rgb[1]) ? rgb[1] : 1;
  snap.starColorRGB[2] = rgb && Number.isFinite(rgb[2]) ? rgb[2] : 1;
  snap.starLuminositySun =
    star && Number.isFinite(star.luminositySun) && star.luminositySun > 0 ? star.luminositySun : 1;
  snap.starRadiusM = rt.frame.starRadiusM;
  snap.starOrbitDistanceM = rt.frame.starOrbitDistanceM;
  snap.ringRadiusM =
    Number.isFinite(physRing.radiusM) && physRing.radiusM > 0 ? physRing.radiusM : 1;
  snap.ringWidthM = Number.isFinite(physRing.widthM) && physRing.widthM > 0 ? physRing.widthM : 1;
  snap.ringCircumferenceM =
    Number.isFinite(physRing.circumferenceM) && physRing.circumferenceM > 0
      ? physRing.circumferenceM
      : 1;
  snap.ringRimWallHeightM =
    Number.isFinite(physRing.rimWallHeightM) && physRing.rimWallHeightM >= 0
      ? physRing.rimWallHeightM
      : 0;
  snap.ringSpinMps = Number.isFinite(physRing.spinMps) ? physRing.spinMps : 0;
  snap.ringCenterStarPos.x = rt.frame.center.x;
  snap.ringCenterStarPos.y = rt.frame.center.y;
  snap.ringCenterStarPos.z = rt.frame.center.z;
  snap.ringAxisDir.x = rt.frame.axisDir.x;
  snap.ringAxisDir.y = rt.frame.axisDir.y;
  snap.ringAxisDir.z = rt.frame.axisDir.z;
  snap.ringPhaseRad = rt.frame.ringPhaseRad;
  snap.shadowPlates = updateShadowPlatesInto(physRing, clockTimeS, rt.shadowPlatesBuf)
    ? rt.shadowPlatesBuf
    : null;
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** True when `?flags=system-space` is enabled on `world`. */
export function systemSpaceEnabled(world: World | null | undefined): boolean {
  return Boolean(world?.flags?.has(SYSTEM_SPACE_FLAG));
}

/**
 * Latest zero-allocation `SystemSpaceSnapshot` for `world`, or `null` when
 * `?flags=system-space` is disabled or no ring is loaded yet.
 */
export function getSystemSpaceState(
  world: World | null | undefined,
): Readonly<SystemSpaceSnapshot> | null {
  if (!world?.flags?.has(SYSTEM_SPACE_FLAG) || !world.ring) return null;
  const rt = runtimes.get(world);
  return rt?.hasTicked && rt.lastRing === world.ring ? rt.snapshot : null;
}

/** Sets external/UI assisted orbital maneuvering controls (cleared smoothly if zeroed). */
export function setOrbitalControls(
  world: World,
  controls: Partial<SystemSpaceOrbitalControls>,
): void {
  if (!world?.flags?.has(SYSTEM_SPACE_FLAG) || !controls) return;
  const rt = getOrCreateSystemSpaceRuntime(world);
  const c = rt.orbitalControls;
  if (controls.forward !== undefined && Number.isFinite(controls.forward)) {
    c.forward = Math.max(-1, Math.min(1, controls.forward));
  }
  if (controls.strafe !== undefined && Number.isFinite(controls.strafe)) {
    c.strafe = Math.max(-1, Math.min(1, controls.strafe));
  }
  if (controls.up !== undefined && Number.isFinite(controls.up)) {
    c.up = Math.max(-1, Math.min(1, controls.up));
  }
  if (controls.boost !== undefined) c.boost = Boolean(controls.boost);
  if (controls.brake !== undefined) c.brake = Boolean(controls.brake);
  if (controls.matchRingSpin !== undefined) c.matchRingSpin = Boolean(controls.matchRingSpin);
  rt.controlsDirty =
    c.forward !== 0 || c.strafe !== 0 || c.up !== 0 || c.boost || c.brake || c.matchRingSpin;
}

/** Initiates an assisted rim-wall spin-velocity launch into star-centered system space. */
export function beginRimLaunch(world: World, options: BeginLaunchOptions = {}): LaunchOutcome {
  if (!world?.flags?.has(SYSTEM_SPACE_FLAG)) return { ok: false, reason: 'disabled' };
  const ring = world.ring;
  if (!isValidRingSpec(ring)) return { ok: false, reason: 'no-ring' };

  const rt = getOrCreateSystemSpaceRuntime(world);
  syncRingMetadata(rt, ring, world.clock.timeS, world);
  if (rt.phase !== 'on-ring') return { ok: false, reason: 'already-launched' };

  const opts = options ?? {};
  let chosen: RimLaunchPort | null = null;
  let distM = Number.POSITIVE_INFINITY;
  if (opts.portId !== undefined) {
    if (typeof opts.portId !== 'string') return { ok: false, reason: 'port-not-found' };
    chosen = findRimPort(ring, opts.portId);
    if (!chosen) return { ok: false, reason: 'port-not-found' };
    if (!opts.fastEngage) {
      if (!isFiniteRingPos(world.view.pos)) {
        return { ok: false, reason: 'out-of-range', portId: chosen.id };
      }
      const wrappedAbsS = wrapSystemSpaceAbsS(world.view.pos, ring.circumferenceM);
      const ts0 = Math.floor(wrappedAbsS / TILE_BASE_M);
      rt.scratchRingPos.ts0 = ts0;
      rt.scratchRingPos.s = wrappedAbsS - ts0 * TILE_BASE_M;
      rt.scratchRingPos.u = world.view.pos.u;
      rt.scratchRingPos.h = world.view.pos.h;
      const ds = deltaPosS(rt.scratchRingPos, chosen.pos, ring.circumferenceM);
      distM = Math.hypot(
        ds,
        rt.scratchRingPos.u - chosen.pos.u,
        rt.scratchRingPos.h - chosen.pos.h,
      );
    }
  } else {
    nearestRimPortInto(ring, world.view.pos, rt.nearestHit);
    chosen = rt.nearestHit.port;
    distM = rt.nearestHit.distM;
  }

  if (!chosen) return { ok: false, reason: 'no-port' };
  if (!opts.fastEngage && !(distM <= SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M)) {
    return { ok: false, reason: 'out-of-range', portId: chosen.id };
  }

  if (opts.fastEngage) {
    teleport(world, chosen.pos, [0, 0.15]);
  }
  rt.savedViewMode = world.view.mode;
  rt.hasSavedViewMode = true;
  setMode(world, 'fly');

  ringPosToStarPosVelInto(ring, rt.frame, chosen.pos, rt.launchStartPos, rt.launchStartVel);
  rt.snapshot.shipStarPos.x = rt.launchStartPos.x;
  rt.snapshot.shipStarPos.y = rt.launchStartPos.y;
  rt.snapshot.shipStarPos.z = rt.launchStartPos.z;
  rt.snapshot.shipStarVel.x = rt.launchStartVel.x;
  rt.snapshot.shipStarVel.y = rt.launchStartVel.y;
  rt.snapshot.shipStarVel.z = rt.launchStartVel.z;

  rt.phase = 'launching';
  rt.phaseElapsedS = 0;
  rt.phaseDurationS = SYSTEM_SPACE_LAUNCH_DURATION_S;
  rt.activePortId = chosen.id;
  rt.snapshot.phase = 'launching';
  rt.snapshot.phaseElapsedS = 0;
  rt.snapshot.phaseDurationS = SYSTEM_SPACE_LAUNCH_DURATION_S;
  rt.snapshot.phaseProgress = 0;
  rt.snapshot.inOrbitalSpace = true;
  rt.snapshot.guidance.targetPortId = chosen.id;
  rt.hasTicked = true;

  obs.event('system-space.launch.start', {
    portId: chosen.id,
    spinMps: Number.isFinite(ring.spinMps) ? Math.round(ring.spinMps) : 0,
  });
  return { ok: true, portId: chosen.id };
}

/** Initiates assisted spin-matching return autopilot back to the selected or nearest rim port. */
export function beginReturnEntry(world: World, portId?: string): ReturnOutcome {
  if (!world?.flags?.has(SYSTEM_SPACE_FLAG)) return { ok: false, reason: 'disabled' };
  const ring = world.ring;
  if (!isValidRingSpec(ring)) return { ok: false, reason: 'no-ring' };

  const rt = getOrCreateSystemSpaceRuntime(world);
  syncRingMetadata(rt, ring, world.clock.timeS, world);
  if (rt.phase !== 'orbital' && rt.phase !== 'launching') {
    return { ok: false, reason: 'not-in-space' };
  }

  let target: RimLaunchPort | null = null;
  if (portId !== undefined) {
    if (typeof portId !== 'string') return { ok: false, reason: 'port-not-found' };
    target = findRimPort(ring, portId);
    if (!target) return { ok: false, reason: 'port-not-found' };
  } else if (rt.activePortId !== null) {
    target = findRimPort(ring, rt.activePortId);
  }
  if (!target) {
    target = rimPortsForRing(ring)[0] ?? null;
  }
  if (!target) return { ok: false, reason: 'no-port' };

  const sx = rt.snapshot.shipStarPos.x;
  const sy = rt.snapshot.shipStarPos.y;
  const sz = rt.snapshot.shipStarPos.z;
  rt.returnStartPos.x = Number.isFinite(sx) ? sx : rt.frame.center.x;
  rt.returnStartPos.y = Number.isFinite(sy) ? sy : rt.frame.center.y;
  rt.returnStartPos.z = Number.isFinite(sz) ? sz : rt.frame.center.z;
  rt.returnStartVel.x = Number.isFinite(rt.snapshot.shipStarVel.x) ? rt.snapshot.shipStarVel.x : 0;
  rt.returnStartVel.y = Number.isFinite(rt.snapshot.shipStarVel.y) ? rt.snapshot.shipStarVel.y : 0;
  rt.returnStartVel.z = Number.isFinite(rt.snapshot.shipStarVel.z) ? rt.snapshot.shipStarVel.z : 0;

  rt.activePortId = target.id;
  rt.phase = 'returning';
  rt.phaseElapsedS = 0;
  rt.phaseDurationS = SYSTEM_SPACE_RETURN_DURATION_S;
  rt.snapshot.phase = 'returning';
  rt.snapshot.phaseElapsedS = 0;
  rt.snapshot.phaseDurationS = SYSTEM_SPACE_RETURN_DURATION_S;
  rt.snapshot.phaseProgress = 0;
  rt.snapshot.inOrbitalSpace = true;
  rt.snapshot.guidance.targetPortId = target.id;

  obs.event('system-space.return.start', { portId: target.id });
  return { ok: true, portId: target.id };
}

/** Requests a Builders' Gate inter-ring jump when docked/orbiting near a gate-equipped port. */
export function requestInterRingJump(world: World, targetRingName: string): JumpRequestOutcome {
  if (!world?.flags?.has(SYSTEM_SPACE_FLAG)) return { ok: false, reason: 'disabled' };
  const ring = world.ring;
  if (!isValidRingSpec(ring)) return { ok: false, reason: 'no-ring' };
  if (typeof targetRingName !== 'string') {
    return { ok: false, reason: 'invalid-target' };
  }
  const cleanName = targetRingName.trim();
  if (cleanName.length === 0 || cleanName.length > 80 || hasControlChars(cleanName)) {
    return { ok: false, reason: 'invalid-target' };
  }

  const rt = getOrCreateSystemSpaceRuntime(world);
  syncRingMetadata(rt, ring, world.clock.timeS, world);
  nearestRimPortInto(ring, world.view.pos, rt.nearestHit);
  const gatePort =
    (rt.activePortId ? findRimPort(ring, rt.activePortId) : null) ??
    (rt.nearestHit.port?.hasBuildersGate ? rt.nearestHit.port : null) ??
    rimPortsForRing(ring).find((p) => p.hasBuildersGate) ??
    null;

  if (!gatePort?.hasBuildersGate) {
    return { ok: false, reason: 'no-gate-in-range' };
  }
  if (
    rt.phase === 'on-ring' &&
    (!isFiniteRingPos(world.view.pos) ||
      rt.nearestHit.port?.id !== gatePort.id ||
      !(rt.nearestHit.distM <= SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M))
  ) {
    return { ok: false, reason: 'no-gate-in-range' };
  }

  rt.snapshot.lastJumpTarget = cleanName;
  rt.snapshot.jumpRequestCount += 1;
  obs.event('system-space.jump.request', {
    gatePortId: gatePort.id,
    targetRingName: cleanName,
  });
  return { ok: true, targetRingName: cleanName, gatePortId: gatePort.id };
}

/** Immediately resets orbital flight back to surface coordinates cleanly. */
export function abortSystemSpaceToSurface(world: World | null | undefined): void {
  if (!world) return;
  const rt = runtimes.get(world);
  if (!rt) return;
  resetSystemSpaceToSurface(rt, world, false);
}
