// Shared transit WeakMap runtime state, scratch buffers, and core invariants (`0` tick heap allocs).
import { deltaPosS, isZeroSpinRing, type RingPos, type RingSpec } from '@arcward/core';
import type { World } from '../../core/types.ts';
import { activeSpinRing, DEFAULT_FOV_RAD } from '../../core/world.ts';
import { isFiniteRingPos } from '../../player/capsule.ts';
import { getPlayerState } from '../../player/system.ts';
import { isTraversalFeelEnabled } from '../../player/traversal-feel.ts';
import { transitSegmentKey, WORLDGEN_TRANSIT_SOURCE } from '../source.ts';
import {
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_FLAG,
  type TransitFlickerSample,
  type TransitNetworkSource,
  type TransitRideTelemetry,
  type TransitRoute,
  type TransitStateSnapshot,
  type TransitStation,
} from '../types.ts';
import type { TransitScanResult, TransitStepTelemetry } from '../wasm/index.ts';

export interface TransitRuntime {
  source: TransitNetworkSource;
  lastRing: RingSpec | null;
  discovered: Set<string>;
  repaired: Set<string>;
  stationCache: Map<string, TransitStation>;
  hasScanAnchor: boolean;
  scanAnchorPos: RingPos;
  nearestStation: TransitStation | null;
  nearestDistanceM: number;
  // Active ride execution state (flat scalar fields + route ref; zero tick allocations).
  route: TransitRoute | null;
  hopStations: TransitStation[];
  hopCumEndS: number[];
  lockCamera: boolean;
  eyeHeightM: number;
  reducedMotion: boolean;
  hasLastEye: boolean;
  lastEyePos: RingPos;
  lastLook: { yaw: number; pitch: number };
  lastDeriv: { dsDerivScale: number; duDerivScale: number };
  finishLook: [number, number];
  hasSavedViewMode: boolean;
  savedViewMode: 'walk' | 'fly';
  ride: TransitRideTelemetry;
  snapshot: TransitStateSnapshot;
}

export const runtimes = new WeakMap<World, TransitRuntime>();
export const scratchPose: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const scratchScanResult: TransitScanResult = {
  bestIdx: -1,
  bestDist: Number.POSITIVE_INFINITY,
  unlockFlags: null,
};
export const scratchStepTelemetry: TransitStepTelemetry = {
  dsDerivScale: 0,
  duDerivScale: 0,
  physSpeedS: 0,
  effectiveG: 1,
  visualSpeed: 0,
  dsHop: 0,
  duHop: 0,
};

function createIdleFlicker(): TransitFlickerSample {
  return {
    sunVisible: 1,
    dayNightTransitionsPerS: 0,
    flickerHz: 0,
    bandPhase: 0,
    safePulseGain: 1,
    epilepsySafeClamped: false,
  };
}

function createIdleRide(): TransitRideTelemetry {
  return {
    phase: 'idle',
    fromId: '',
    toId: '',
    lineId: 0,
    hopIndex: 0,
    hopCount: 0,
    direction: 'spinward',
    isRimExpress: false,
    elapsedS: 0,
    totalDurationS: 0,
    progress: 0,
    distanceM: 0,
    traveledM: 0,
    visualSpeedMps: 0,
    physicalSpeedMps: 0,
    effectiveG: 1,
    minEffectiveG: 1,
    weightless: false,
    altitudeM: 0,
    flicker: createIdleFlicker(),
    discontinuity: false,
  };
}

export function resetRideTelemetry(rt: TransitRuntime, gravityG = 1): void {
  const r = rt.ride;
  r.phase = 'idle';
  r.fromId = '';
  r.toId = '';
  r.lineId = 0;
  r.hopIndex = 0;
  r.hopCount = 0;
  r.direction = 'spinward';
  r.isRimExpress = false;
  r.elapsedS = 0;
  r.totalDurationS = 0;
  r.progress = 0;
  r.distanceM = 0;
  r.traveledM = 0;
  r.visualSpeedMps = 0;
  r.physicalSpeedMps = 0;
  r.effectiveG = gravityG;
  r.minEffectiveG = gravityG;
  r.weightless = false;
  r.altitudeM = 0;
  r.flicker.sunVisible = 1;
  r.flicker.dayNightTransitionsPerS = 0;
  r.flicker.flickerHz = 0;
  r.flicker.bandPhase = 0;
  r.flicker.safePulseGain = 1;
  r.flicker.epilepsySafeClamped = false;
  r.discontinuity = false;
  rt.route = null;
  rt.hopStations.length = 0;
  rt.hopCumEndS.length = 0;
  rt.hasLastEye = false;
  rt.hasSavedViewMode = false;
}

export function getOrCreateRuntime(world: World): TransitRuntime {
  const existing = runtimes.get(world);
  if (existing) return existing;

  const discovered = new Set<string>();
  const repaired = new Set<string>();
  const ride = createIdleRide();

  const rt: TransitRuntime = {
    source: WORLDGEN_TRANSIT_SOURCE,
    lastRing: null,
    discovered,
    repaired,
    stationCache: new Map(),
    hasScanAnchor: false,
    scanAnchorPos: { ts0: 0, s: 0, u: 0, h: 0 },
    nearestStation: null,
    nearestDistanceM: Number.POSITIVE_INFINITY,
    route: null,
    hopStations: [],
    hopCumEndS: [],
    lockCamera: true,
    eyeHeightM: TRANSIT_DEFAULT_EYE_HEIGHT_M,
    reducedMotion: false,
    hasLastEye: false,
    lastEyePos: { ts0: 0, s: 0, u: 0, h: 0 },
    lastLook: { yaw: 0, pitch: 0 },
    lastDeriv: { dsDerivScale: 0, duDerivScale: 0 },
    finishLook: [0, 0],
    hasSavedViewMode: false,
    savedViewMode: 'walk',
    ride,
    snapshot: {
      enabled: true,
      discoveredIds: [],
      discoveredCount: 0,
      repairedSegments: [],
      nearestStation: null,
      nearestDistanceM: Number.POSITIVE_INFINITY,
      ride,
    },
  };
  runtimes.set(world, rt);
  return rt;
}

/** True when `?flags=transit` is active for this world. */
export function transitEnabled(world: { flags: ReadonlySet<string> } | null | undefined): boolean {
  return Boolean(
    world?.flags && typeof world.flags.has === 'function' && world.flags.has(TRANSIT_FLAG),
  );
}

export function resetTransitFovIfNeeded(world: World): void {
  if (world.view && isTraversalFeelEnabled(world)) {
    world.view.fovRad = DEFAULT_FOV_RAD;
  }
}

export function clearPlayerVelocityOnTransitExit(world: World): void {
  const playerState = getPlayerState(world) as {
    velS: number;
    velU: number;
    velH: number;
  } | null;
  if (!playerState) return;
  playerState.velS = 0;
  playerState.velU = 0;
  playerState.velH = 0;
}

export function restoreViewModeIfSaved(rt: TransitRuntime, world: World): void {
  if (rt.hasSavedViewMode) {
    world.view.mode = rt.savedViewMode;
    rt.hasSavedViewMode = false;
  }
  resetTransitFovIfNeeded(world);
  clearPlayerVelocityOnTransitExit(world);
}

export function isValidStationId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0;
}

export function safeRingGravityG(
  ring: (Pick<RingSpec, 'gravityG'> & Partial<Pick<RingSpec, 'spinMps'>>) | null | undefined,
): number {
  if (ring && isZeroSpinRing(ring)) return 0;
  return ring && Number.isFinite(ring.gravityG) && ring.gravityG > 0 ? ring.gravityG : 1;
}

export function safeNonNeg(v: number): number {
  return Number.isFinite(v) && v >= 0 ? v : 0;
}

export function parseCanonicalSegmentKey(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const sep = key.indexOf('|');
  if (sep <= 0 || sep >= key.length - 1 || key.indexOf('|', sep + 1) !== -1) {
    return null;
  }
  const a = key.slice(0, sep);
  const b = key.slice(sep + 1);
  if (a.trim().length === 0 || b.trim().length === 0 || a === b) return null;
  return transitSegmentKey(a, b);
}

export function syncRingState(rt: TransitRuntime, world: World): void {
  if (rt.lastRing === world.ring) return;
  restoreViewModeIfSaved(rt, world);
  rt.lastRing = world.ring;
  rt.discovered.clear();
  rt.repaired.clear();
  rt.stationCache.clear();
  rt.hasScanAnchor = false;
  rt.nearestStation = null;
  rt.nearestDistanceM = Number.POSITIVE_INFINITY;
  resetRideTelemetry(rt, safeRingGravityG(activeSpinRing(world) ?? world.ring));
}

export function lookupStation(
  rt: TransitRuntime,
  ring: RingSpec,
  id: string,
): TransitStation | null {
  const cached = rt.stationCache.get(id);
  if (cached) return cached;
  let loaded: TransitStation | null = null;
  try {
    loaded = rt.source.stationById(ring, id) ?? null;
  } catch {
    loaded = null;
  }
  if (loaded) rt.stationCache.set(id, loaded);
  return loaded;
}

export function safeFindRoute(
  rt: TransitRuntime,
  ring: RingSpec,
  fromId: string,
  toId: string,
  allowBroken: boolean,
): TransitRoute | null {
  try {
    return rt.source.findTransitRoute(ring, fromId, toId, { allowBroken }) ?? null;
  } catch {
    return null;
  }
}

export function horizontalAnd3dDistM(a: RingPos, b: RingPos, circM: number): number {
  if (!isFiniteRingPos(a) || !isFiniteRingPos(b)) return Number.POSITIVE_INFINITY;
  const ds = deltaPosS(a, b, circM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.hypot(ds, du, dh);
}
