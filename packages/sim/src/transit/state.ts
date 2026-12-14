// Per-world transit runtime: station discovery/unlock state, repair map, snapshots,
// ride progression, and WeakMap pre-allocation (`0` heap allocs during tick).
import { absS, deltaPosS, isZeroSpinRing, type RingPos, type RingSpec } from '@arcward/core';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '@arcward/light';
import { obs } from '@arcward/obs';
import { clampPitch, wrapAngle } from '../core/look.ts';
import type { World } from '../core/types.ts';
import { activeSpinRing, copyPos, DEFAULT_FOV_RAD, teleport } from '../core/world.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { getPlayerState } from '../player/system.ts';
import { isTraversalFeelEnabled } from '../player/traversal-feel.ts';
import {
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  effectiveGravityG,
  isWeightlessRegime,
  sampleCompressedRidePoseTs,
  sampleShadowFlickerInto,
} from './kinematics.ts';
import { snapTransitStopToLandStripInto } from './option-b.ts';
import { transitSegmentKey, WORLDGEN_TRANSIT_SOURCE } from './source.ts';
import {
  DISCOVERY_QUERY_RADIUS_M,
  DISCOVERY_RESCAN_DISTANCE_M,
  RIM_DISCOVER_RADIUS_M,
  type StartTransitRideOptions,
  type StartTransitRideResult,
  SURFACE_DISCOVER_RADIUS_M,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_FLAG,
  type TransitDiscoveryMethod,
  type TransitFlickerSample,
  type TransitNetworkSource,
  type TransitRideTelemetry,
  type TransitRoute,
  type TransitSnapshot,
  type TransitStateSnapshot,
  type TransitStation,
  UNDERCROFT_DISCOVER_RADIUS_M,
} from './types.ts';
import {
  evalRideStepWasmInto,
  scanStationsWasmInto,
  type TransitScanResult,
  type TransitStepTelemetry,
} from './wasm/index.ts';

interface TransitRuntime {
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

const POS_TELEPORT_TOLERANCE_M = 0.25;
const runtimes = new WeakMap<World, TransitRuntime>();
const scratchPose: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchScanResult: TransitScanResult = {
  bestIdx: -1,
  bestDist: Number.POSITIVE_INFINITY,
  unlockFlags: null,
};
const scratchStepTelemetry: TransitStepTelemetry = {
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

function resetRideTelemetry(rt: TransitRuntime, gravityG = 1): void {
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

function getOrCreateRuntime(world: World): TransitRuntime {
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

function resetTransitFovIfNeeded(world: World): void {
  if (world.view && isTraversalFeelEnabled(world)) {
    world.view.fovRad = DEFAULT_FOV_RAD;
  }
}

function clearPlayerVelocityOnTransitExit(world: World): void {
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

function restoreViewModeIfSaved(rt: TransitRuntime, world: World): void {
  if (rt.hasSavedViewMode) {
    world.view.mode = rt.savedViewMode;
    rt.hasSavedViewMode = false;
  }
  resetTransitFovIfNeeded(world);
  clearPlayerVelocityOnTransitExit(world);
}

function isValidStationId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0;
}

function safeRingGravityG(
  ring: (Pick<RingSpec, 'gravityG'> & Partial<Pick<RingSpec, 'spinMps'>>) | null | undefined,
): number {
  if (ring && isZeroSpinRing(ring)) return 0;
  return ring && Number.isFinite(ring.gravityG) && ring.gravityG > 0 ? ring.gravityG : 1;
}

function safeNonNeg(v: number): number {
  return Number.isFinite(v) && v >= 0 ? v : 0;
}

function parseCanonicalSegmentKey(key: unknown): string | null {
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

function syncRingState(rt: TransitRuntime, world: World): void {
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

/** Injects a custom transit network source (e.g., unit-test harness or mock lattice). */
export function setTransitNetworkSource(world: World, source: TransitNetworkSource | null): void {
  const rt = getOrCreateRuntime(world);
  rt.source = source ?? WORLDGEN_TRANSIT_SOURCE;
  rt.stationCache.clear();
  rt.hasScanAnchor = false;
}

function lookupStation(rt: TransitRuntime, ring: RingSpec, id: string): TransitStation | null {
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

function safeFindRoute(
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

function horizontalAnd3dDistM(a: RingPos, b: RingPos, circM: number): number {
  if (!isFiniteRingPos(a) || !isFiniteRingPos(b)) return Number.POSITIVE_INFINITY;
  const ds = deltaPosS(a, b, circM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.hypot(ds, du, dh);
}

/**
 * Unlocks one transit station explicitly (e.g., via survey lock or buried breach trigger).
 * Emits a transition-only `obs.event` on first discovery.
 */
export function discoverTransitStation(
  world: World,
  stationId: string,
  method: TransitDiscoveryMethod = 'manual',
): boolean {
  if (!transitEnabled(world) || !world.ring || !isValidStationId(stationId)) return false;
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  if (rt.discovered.has(stationId)) return false;

  const st = lookupStation(rt, world.ring, stationId);
  if (!st) return false;
  rt.discovered.add(stationId);
  obs.event('transit.station.discovered', { kind: st.kind, method });
  return true;
}

/** True when `stationId` has been unlocked on this world's active ring. */
export function isTransitStationDiscovered(world: World, stationId: string): boolean {
  if (!transitEnabled(world) || !world.ring) return false;
  const rt = runtimes.get(world);
  if (!rt || rt.lastRing !== world.ring) return false;
  return rt.discovered.has(stationId);
}

/** Sorted list of discovered station IDs on the active ring (allocates on demand). */
export function listDiscoveredStationIds(world: World): string[] {
  if (!transitEnabled(world) || !world.ring) return [];
  const rt = runtimes.get(world);
  if (!rt || rt.lastRing !== world.ring) return [];
  return Array.from(rt.discovered).sort();
}

/**
 * Scans near `world.view.pos` using the configured `TransitNetworkSource`:
 * - `'surface-hub'` unlocks within `SURFACE_DISCOVER_RADIUS_M` around `surfacePos` (and `vaultPos`).
 * - `'rim-terminal'` unlocks within `RIM_DISCOVER_RADIUS_M` around `surfacePos`.
 * - `'buried-undercroft'` unlocks ONLY within `UNDERCROFT_DISCOVER_RADIUS_M` around underground `vaultPos`.
 * Returns count of newly unlocked stations.
 */
export function discoverNearbyStations(world: World): number {
  if (!transitEnabled(world) || !world.ring) return 0;
  const ring = world.ring;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;

  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);

  const viewPos = world.view?.pos;
  if (!isFiniteRingPos(viewPos)) return 0;
  let nearby: readonly TransitStation[] = [];
  try {
    const found = rt.source.stationsNear(ring, viewPos, DISCOVERY_QUERY_RADIUS_M);
    nearby = Array.isArray(found) ? found : [];
  } catch {
    nearby = [];
  }
  let newlyUnlocked = 0;
  let bestStation: TransitStation | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  if (
    scanStationsWasmInto(
      nearby,
      rt.discovered,
      viewPos,
      C,
      SURFACE_DISCOVER_RADIUS_M,
      RIM_DISCOVER_RADIUS_M,
      UNDERCROFT_DISCOVER_RADIUS_M,
      scratchScanResult,
    )
  ) {
    const unlockFlags = scratchScanResult.unlockFlags;
    for (let i = 0; i < nearby.length; i++) {
      const st = nearby[i];
      if (!st || typeof st !== 'object' || !isValidStationId(st.id)) continue;
      if (rt.stationCache.get(st.id) !== st) rt.stationCache.set(st.id, st);
      const uf = unlockFlags?.[i] ?? 0;
      if (uf !== 0 && !rt.discovered.has(st.id)) {
        rt.discovered.add(st.id);
        newlyUnlocked++;
        obs.event('transit.station.discovered', {
          kind: st.kind,
          method: uf === 2 ? 'undercroft-breach' : 'surface-proximity',
        });
      }
    }
    bestStation =
      scratchScanResult.bestIdx >= 0 ? (nearby[scratchScanResult.bestIdx] ?? null) : null;
    bestDist = scratchScanResult.bestDist;
  } else {
    for (let i = 0; i < nearby.length; i++) {
      const st = nearby[i];
      if (!st || typeof st !== 'object' || !isValidStationId(st.id)) continue;
      rt.stationCache.set(st.id, st);
      const dSurf = horizontalAnd3dDistM(viewPos, st.surfacePos, C);
      const dVault = horizontalAnd3dDistM(viewPos, st.vaultPos, C);
      const dBest = Math.min(dSurf, dVault);
      if (dBest < bestDist) {
        bestDist = dBest;
        bestStation = st;
      }

      if (rt.discovered.has(st.id)) continue;

      if (
        st.kind === 'surface-hub' &&
        st.accessibleFromSurface &&
        dBest <= SURFACE_DISCOVER_RADIUS_M
      ) {
        rt.discovered.add(st.id);
        newlyUnlocked++;
        obs.event('transit.station.discovered', { kind: st.kind, method: 'surface-proximity' });
      } else if (st.kind === 'rim-terminal' && dBest <= RIM_DISCOVER_RADIUS_M) {
        rt.discovered.add(st.id);
        newlyUnlocked++;
        obs.event('transit.station.discovered', { kind: st.kind, method: 'surface-proximity' });
      } else if (st.kind === 'buried-undercroft' && dVault <= UNDERCROFT_DISCOVER_RADIUS_M) {
        rt.discovered.add(st.id);
        newlyUnlocked++;
        obs.event('transit.station.discovered', { kind: st.kind, method: 'undercroft-breach' });
      }
    }
  }

  rt.nearestStation = bestStation;
  rt.nearestDistanceM = bestDist;
  copyPos(viewPos, rt.scanAnchorPos);
  rt.hasScanAnchor = true;
  return newlyUnlocked;
}

/** Marks an undirected segment `(fromId, toId)` as repaired for subsequent route validation. */
export function repairTransitSegment(world: World, fromId: string, toId: string): boolean {
  if (
    !transitEnabled(world) ||
    !world.ring ||
    !isValidStationId(fromId) ||
    !isValidStationId(toId) ||
    fromId === toId ||
    fromId.includes('|') ||
    toId.includes('|')
  ) {
    return false;
  }
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  const key = transitSegmentKey(fromId, toId);
  if (rt.repaired.has(key)) return false;
  rt.repaired.add(key);
  obs.event('transit.segment.repaired', {});
  return true;
}

/** True if `(fromId, toId)` has been repaired on this world's active ring. */
export function isTransitSegmentRepaired(world: World, fromId: string, toId: string): boolean {
  if (
    !transitEnabled(world) ||
    !world.ring ||
    !isValidStationId(fromId) ||
    !isValidStationId(toId)
  ) {
    return false;
  }
  const rt = runtimes.get(world);
  if (!rt || rt.lastRing !== world.ring) return false;
  return rt.repaired.has(transitSegmentKey(fromId, toId));
}

function hasUnrepairedBrokenHop(rt: TransitRuntime, route: TransitRoute): boolean {
  for (let i = 0; i < route.hops.length; i++) {
    const hop = route.hops[i];
    if (!hop) continue;
    if (hop.state === 'broken' && !rt.repaired.has(transitSegmentKey(hop.fromId, hop.toId))) {
      return true;
    }
  }
  return false;
}

function hopIsRimExpress(fromSt: TransitStation, toSt: TransitStation, lineId: number): boolean {
  return lineId >= 10 || (fromSt.kind === 'rim-terminal' && toSt.kind === 'rim-terminal');
}

/** Begins a compressed scenic tube or rim-express ride between two transit stations. */
export function startTransitRide(
  world: World,
  fromId: string,
  toId: string,
  opts: StartTransitRideOptions = {},
): StartTransitRideResult {
  if (!transitEnabled(world)) {
    return { ok: false, reason: 'disabled', route: null };
  }
  const ring = world.ring;
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return { ok: false, reason: 'no-ring', route: null };
  }

  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);

  if (rt.ride.phase === 'riding') {
    return { ok: false, reason: 'already-riding', route: rt.route };
  }
  if (!isValidStationId(fromId) || !isValidStationId(toId) || fromId === toId) {
    return { ok: false, reason: 'same-station', route: null };
  }

  const fromSt = lookupStation(rt, ring, fromId);
  const toSt = lookupStation(rt, ring, toId);
  if (!fromSt || !toSt) {
    return { ok: false, reason: 'unknown-station', route: null };
  }

  const safeOpts: StartTransitRideOptions = opts && typeof opts === 'object' ? opts : {};
  const requireDiscovered = safeOpts.requireDiscovered ?? true;
  if (requireDiscovered && (!rt.discovered.has(fromId) || !rt.discovered.has(toId))) {
    return { ok: false, reason: 'not-discovered', route: null };
  }

  // First try bypassing broken segments if requested; if all hops were repaired locally, allow route.
  const allowBroken = safeOpts.allowBroken ?? true;
  let route = safeFindRoute(rt, ring, fromId, toId, allowBroken);
  if (!route && !allowBroken && rt.repaired.size > 0) {
    const candidate = safeFindRoute(rt, ring, fromId, toId, true);
    if (candidate && !hasUnrepairedBrokenHop(rt, candidate)) {
      route = candidate;
    }
  }
  if (!route) {
    const anyRoute = safeFindRoute(rt, ring, fromId, toId, true);
    if (anyRoute && !allowBroken && hasUnrepairedBrokenHop(rt, anyRoute)) {
      return { ok: false, reason: 'broken-route', route: null };
    }
    return { ok: false, reason: 'no-route', route: null };
  }
  if (!allowBroken && hasUnrepairedBrokenHop(rt, route)) {
    return { ok: false, reason: 'broken-route', route: null };
  }
  if (
    !Array.isArray(route.hops) ||
    !Array.isArray(route.stationIds) ||
    route.hops.length === 0 ||
    !(route.compressedRideS > 0)
  ) {
    return { ok: false, reason: 'no-route', route: null };
  }

  // Materialize all intermediate station endpoints upfront (zero allocations during ticks).
  const stations: TransitStation[] = [];
  for (let i = 0; i < route.stationIds.length; i++) {
    const sid = route.stationIds[i];
    if (!isValidStationId(sid)) return { ok: false, reason: 'unknown-station', route: null };
    const st = lookupStation(rt, ring, sid);
    if (!st) return { ok: false, reason: 'unknown-station', route: null };
    if (!isFiniteRingPos(st.surfacePos) || !isFiniteRingPos(st.vaultPos)) {
      return { ok: false, reason: 'no-route', route: null };
    }
    stations.push(st);
  }
  if (stations.length !== route.hops.length + 1) {
    return { ok: false, reason: 'no-route', route: null };
  }

  let cum = 0;
  const hopEnds: number[] = [];
  for (let i = 0; i < route.hops.length; i++) {
    const h = route.hops[i];
    const dur = h && Number.isFinite(h.durationS) && h.durationS > 0 ? h.durationS : 1;
    cum += dur;
    hopEnds.push(cum);
  }
  if (!Number.isFinite(cum) || cum <= 0) {
    return { ok: false, reason: 'no-route', route: null };
  }

  rt.hopStations.length = 0;
  rt.hopCumEndS.length = 0;
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    if (st) rt.hopStations.push(st);
  }
  for (let i = 0; i < hopEnds.length; i++) {
    rt.hopCumEndS.push(hopEnds[i] ?? cum);
  }

  rt.route = route;
  rt.lockCamera = safeOpts.lockCamera ?? true;
  rt.eyeHeightM =
    safeOpts.eyeHeightM !== undefined && Number.isFinite(safeOpts.eyeHeightM)
      ? safeOpts.eyeHeightM
      : TRANSIT_DEFAULT_EYE_HEIGHT_M;
  rt.reducedMotion = safeOpts.reducedMotion ?? false;

  const firstHop = route.hops[0];
  const firstTarget = stations[1] ?? toSt;
  const rimStart = firstHop ? hopIsRimExpress(fromSt, firstTarget, firstHop.lineId) : false;
  const dir = computeTransitDirection(ring, fromSt.surfacePos, firstTarget.surfacePos);

  const gNom = safeRingGravityG(activeSpinRing(world) ?? ring);
  const r = rt.ride;
  r.phase = 'riding';
  r.fromId = fromId;
  r.toId = toId;
  r.lineId = firstHop?.lineId ?? 0;
  r.hopIndex = 0;
  r.hopCount = route.hops.length;
  r.direction = dir;
  r.isRimExpress = rimStart;
  r.elapsedS = 0;
  r.totalDurationS = cum;
  r.progress = 0;
  r.distanceM = safeNonNeg(route.distanceM);
  r.traveledM = 0;
  r.visualSpeedMps = 0;
  r.physicalSpeedMps = 0;
  r.effectiveG = gNom;
  r.minEffectiveG = gNom;
  r.weightless = false;
  r.altitudeM = fromSt.surfacePos.h + rt.eyeHeightM;
  r.discontinuity = false;

  const startEye: RingPos = {
    ts0: fromSt.surfacePos.ts0,
    s: fromSt.surfacePos.s,
    u: fromSt.surfacePos.u,
    h: fromSt.surfacePos.h,
  };
  snapTransitStopToLandStripInto(ring, startEye, startEye);
  startEye.h += rt.eyeHeightM;
  const initDs = deltaPosS(startEye, firstTarget.surfacePos, ring.circumferenceM);
  const initDu = firstTarget.surfacePos.u - startEye.u;
  const initYaw = initDs === 0 && initDu === 0 ? 0 : wrapAngle(Math.atan2(initDu, initDs));
  const initLook: [number, number] = [initYaw, clampPitch(0)];
  rt.savedViewMode = world.view.mode;
  rt.hasSavedViewMode = true;
  world.view.mode = 'fly';
  resetTransitFovIfNeeded(world);
  clearPlayerVelocityOnTransitExit(world);
  teleport(world, startEye, initLook);
  copyPos(world.view.pos, rt.lastEyePos);
  rt.lastLook.yaw = world.view.yaw;
  rt.lastLook.pitch = world.view.pitch;
  rt.hasLastEye = true;

  obs.event('transit.ride.started', {
    hops: route.hops.length,
    rim: rimStart,
    brokenHops: route.brokenHops,
  });
  return { ok: true, route };
}

/** Cancels an active ride cleanly in place. */
export function abortTransitRide(world: World): boolean {
  const rt = runtimes.get(world);
  if (!rt) return false;
  if (rt.ride.phase !== 'riding') return false;
  restoreViewModeIfSaved(rt, world);
  resetRideTelemetry(rt, safeRingGravityG(activeSpinRing(world) ?? world.ring));
  obs.event('transit.ride.aborted', { reason: 'manual' });
  return true;
}

function posMovedExternally(a: RingPos, b: RingPos, circM: number): boolean {
  if (!isFiniteRingPos(a) || !isFiniteRingPos(b)) return true;
  const ds = deltaPosS(a, b, circM);
  const du = a.u - b.u;
  const dh = a.h - b.h;
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) return true;
  return (
    Math.abs(ds) > POS_TELEPORT_TOLERANCE_M ||
    Math.abs(du) > POS_TELEPORT_TOLERANCE_M ||
    Math.abs(dh) > POS_TELEPORT_TOLERANCE_M
  );
}

/**
 * Advances active transit discovery scan & compressed ride progression for one fixed tick.
 * Completely inert (`0.000 ms`, zero allocations) when `?flags=transit` is absent.
 */
export function stepTransit(world: World, dtS: number): void {
  if (!transitEnabled(world) || !world.ring) {
    const existing = runtimes.get(world);
    if (existing) {
      if (existing.lastRing !== world.ring) {
        syncRingState(existing, world);
      } else if (existing.ride.phase === 'riding' || existing.hasSavedViewMode) {
        restoreViewModeIfSaved(existing, world);
        resetRideTelemetry(existing, safeRingGravityG(world.ring));
        obs.event('transit.ride.aborted', { reason: 'disabled' });
      }
    }
    return;
  }
  const ring = world.ring;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) {
    const existing = runtimes.get(world);
    if (existing) {
      if (existing.lastRing !== ring) {
        syncRingState(existing, world);
      } else if (existing.ride.phase === 'riding' || existing.hasSavedViewMode) {
        restoreViewModeIfSaved(existing, world);
        resetRideTelemetry(existing, safeRingGravityG(ring));
        obs.event('transit.ride.aborted', { reason: 'invalid-ring' });
      }
    }
    return;
  }

  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);

  if (rt.ride.phase === 'idle') {
    if (!isFiniteRingPos(world.view.pos)) return;
    const distFromAnchor = rt.hasScanAnchor
      ? Math.hypot(
          deltaPosS(world.view.pos, rt.scanAnchorPos, C),
          world.view.pos.u - rt.scanAnchorPos.u,
          world.view.pos.h - rt.scanAnchorPos.h,
        )
      : Number.POSITIVE_INFINITY;
    if (!rt.hasScanAnchor || !(distFromAnchor < DISCOVERY_RESCAN_DISTANCE_M)) {
      discoverNearbyStations(world);
    }
    return;
  }

  const physRing = activeSpinRing(world) ?? ring;
  const gNom = safeRingGravityG(physRing);

  // Active compressed ride. Abort cleanly if caller explicitly started a path or teleported.
  if (world.path !== null) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    obs.event('transit.ride.aborted', { reason: 'path' });
    return;
  }
  if (
    rt.hasLastEye &&
    posMovedExternally(world.view.pos, rt.lastEyePos, C) &&
    posMovedExternally(world.view.prev, rt.lastEyePos, C)
  ) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    obs.event('transit.ride.aborted', { reason: 'teleport' });
    return;
  }

  const route = rt.route;
  if (!route) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    return;
  }

  const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
  const r = rt.ride;
  r.elapsedS = Math.min(r.totalDurationS, r.elapsedS + safeDt);
  const progress = r.totalDurationS > 0 ? Math.min(1, r.elapsedS / r.totalDurationS) : 1;
  r.progress = progress;

  // Locate current hop and completion distance.
  let hopIdx = 0;
  let hopStartS = 0;
  let distBefore = 0;
  for (let i = 0; i < route.hops.length; i++) {
    const endS = rt.hopCumEndS[i] ?? r.totalDurationS;
    if (r.elapsedS <= endS || i === route.hops.length - 1) {
      hopIdx = i;
      break;
    }
    hopStartS = endS;
    distBefore += safeNonNeg(route.hops[i]?.distanceM ?? 0);
  }

  const hop = route.hops[hopIdx];
  const fromSt = rt.hopStations[hopIdx];
  const toSt = rt.hopStations[hopIdx + 1];
  if (!hop || !fromSt || !toSt) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    return;
  }

  const hopDur = Math.max(1e-6, (rt.hopCumEndS[hopIdx] ?? hop.durationS) - hopStartS);
  const hopFrac = Math.max(0, Math.min(1, (r.elapsedS - hopStartS) / hopDur));
  const rimHop = hopIsRimExpress(fromSt, toSt, hop.lineId);
  const dir = computeTransitDirection(ring, fromSt.surfacePos, toSt.surfacePos);

  let speedS = 0;
  let speedU = 0;
  let visualSpeed = 0;
  let physSpeedS = 0;
  let effG = gNom;
  if (
    evalRideStepWasmInto(
      physRing,
      fromSt.surfacePos,
      toSt.surfacePos,
      hopFrac,
      fromSt.surfacePos.h,
      toSt.surfacePos.h,
      fromSt.vaultPos.h,
      toSt.vaultPos.h,
      rimHop,
      rt.eyeHeightM,
      hopDur,
      scratchPose,
      rt.lastLook,
      scratchStepTelemetry,
    )
  ) {
    speedS = (scratchStepTelemetry.dsHop * scratchStepTelemetry.dsDerivScale) / hopDur;
    speedU = (scratchStepTelemetry.duHop * scratchStepTelemetry.duDerivScale) / hopDur;
    visualSpeed = scratchStepTelemetry.visualSpeed;
    physSpeedS = scratchStepTelemetry.physSpeedS;
    effG = scratchStepTelemetry.effectiveG;
  } else {
    const deriv = sampleCompressedRidePoseTs(
      ring,
      fromSt.surfacePos,
      toSt.surfacePos,
      hopFrac,
      fromSt.surfacePos.h,
      toSt.surfacePos.h,
      fromSt.vaultPos.h,
      toSt.vaultPos.h,
      rimHop,
      scratchPose,
      rt.lastLook,
      rt.eyeHeightM,
      rt.lastDeriv,
    );
    const dsHop = deltaPosS(fromSt.surfacePos, toSt.surfacePos, C);
    const duHop = toSt.surfacePos.u - fromSt.surfacePos.u;
    speedS = (dsHop * deriv.dsDerivScale) / hopDur;
    speedU = (duHop * deriv.duDerivScale) / hopDur;
    visualSpeed = Math.hypot(speedS, speedU);
    physSpeedS = computePhysicalCarriageSpeedMps(physRing, dir, rimHop, scratchPose.h, hopFrac);
    effG = effectiveGravityG(physRing, physSpeedS, scratchPose.h);
  }

  copyPos(scratchPose, world.view.pos);
  copyPos(scratchPose, rt.lastEyePos);
  rt.hasLastEye = true;

  if (rt.lockCamera) {
    world.view.yaw = rt.lastLook.yaw;
    world.view.pitch = rt.lastLook.pitch;
  }

  const safeEffG = Number.isFinite(effG) ? effG : gNom;

  r.lineId = hop.lineId;
  r.hopIndex = hopIdx;
  r.direction = dir;
  r.isRimExpress = rimHop;
  r.traveledM = distBefore + safeNonNeg(hop.distanceM) * hopFrac;
  r.visualSpeedMps = Number.isFinite(visualSpeed) ? visualSpeed : 0;
  r.physicalSpeedMps = Number.isFinite(physSpeedS) ? physSpeedS : 0;
  r.effectiveG = safeEffG;
  world.spin.effectiveG = safeEffG;
  r.minEffectiveG = Math.min(r.minEffectiveG, safeEffG);
  r.weightless = isWeightlessRegime(safeEffG);
  r.altitudeM = scratchPose.h;

  sampleShadowFlickerInto(
    physRing,
    absS(scratchPose),
    scratchPose.u,
    world.clock.timeS,
    speedS,
    speedU,
    rt.reducedMotion,
    world.flags.has(CYLINDER_LIGHT_SOURCES_FLAG),
    r.flicker,
  );

  // Arrival completion when ride duration finishes.
  if (r.elapsedS >= r.totalDurationS - 1e-9) {
    const dest = rt.hopStations[rt.hopStations.length - 1] ?? toSt;
    snapTransitStopToLandStripInto(ring, dest.surfacePos, scratchPose);
    scratchPose.h += rt.eyeHeightM;
    restoreViewModeIfSaved(rt, world);
    rt.finishLook[0] = world.view.yaw;
    rt.finishLook[1] = 0;
    teleport(world, scratchPose, rt.finishLook);
    rt.discovered.add(dest.id);
    rt.nearestStation = dest;
    rt.nearestDistanceM = rt.eyeHeightM;
    copyPos(scratchPose, rt.scanAnchorPos);
    rt.hasScanAnchor = true;

    const completedMinG = r.minEffectiveG;
    resetRideTelemetry(rt, gNom);
    obs.event('transit.ride.completed', {
      hops: route.hops.length,
      minG: Math.round(completedMinG * 100) / 100,
    });
  }
}

function buildSnapshot(rt: TransitRuntime): TransitStateSnapshot {
  const s = rt.snapshot as {
    enabled: boolean;
    discoveredIds: readonly string[];
    discoveredCount: number;
    repairedSegments: readonly string[];
    nearestStation: TransitStation | null;
    nearestDistanceM: number;
    ride: TransitRideTelemetry;
  };
  s.enabled = true;
  s.discoveredIds = Array.from(rt.discovered).sort();
  s.discoveredCount = rt.discovered.size;
  s.repairedSegments = Array.from(rt.repaired).sort();
  s.nearestStation = rt.nearestStation;
  s.nearestDistanceM = rt.nearestDistanceM;
  s.ride = rt.ride;
  return s;
}

/** Returns the transit runtime snapshot if enabled and initialized (`null` when dormant). */
export function peekTransitState(world: World): TransitStateSnapshot | null {
  if (!transitEnabled(world) || !world.ring) return null;
  const rt = runtimes.get(world);
  if (!rt || rt.lastRing !== world.ring) return null;
  return buildSnapshot(rt);
}

/** Returns (creating if enabled) the live transit runtime snapshot (`null` when dormant). */
export function getTransitState(world: World): TransitStateSnapshot | null {
  if (!transitEnabled(world) || !world.ring) return null;
  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  return buildSnapshot(rt);
}

/** Exports deterministic JSON-serializable transit progression snapshot (`null` when dormant). */
export function exportTransitSnapshot(world: World): TransitSnapshot | null {
  if (!transitEnabled(world) || !world.ring) return null;
  const ringSeed = String(world.ring.seed);
  const rt = runtimes.get(world);
  if (!rt || rt.lastRing !== world.ring) {
    return {
      version: 1,
      ringSeed,
      gen: world.ring.gen,
      discoveredIds: [],
      repairedSegments: [],
    };
  }
  return {
    version: 1,
    ringSeed,
    gen: world.ring.gen,
    discoveredIds: Array.from(rt.discovered).sort(),
    repairedSegments: Array.from(rt.repaired).sort(),
  };
}

/** Restores transit progression snapshot if `ringSeed` and `gen` match the active ring. */
export function importTransitSnapshot(
  world: World,
  snapshot: TransitSnapshot | null | undefined,
): boolean {
  if (
    !transitEnabled(world) ||
    !world.ring ||
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    snapshot.version !== 1
  ) {
    return false;
  }
  if (snapshot.ringSeed !== String(world.ring.seed) || snapshot.gen !== world.ring.gen) {
    return false;
  }

  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);
  rt.discovered.clear();
  if (Array.isArray(snapshot.discoveredIds)) {
    for (let i = 0; i < snapshot.discoveredIds.length; i++) {
      const id = snapshot.discoveredIds[i];
      if (isValidStationId(id)) rt.discovered.add(id);
    }
  }
  rt.repaired.clear();
  if (Array.isArray(snapshot.repairedSegments)) {
    for (let i = 0; i < snapshot.repairedSegments.length; i++) {
      const canonical = parseCanonicalSegmentKey(snapshot.repairedSegments[i]);
      if (canonical) rt.repaired.add(canonical);
    }
  }
  return true;
}
