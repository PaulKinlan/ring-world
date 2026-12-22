// Per-world atlas runtime, walking-scale query cache, feature source binding and survey hook.
import {
  type AtlasSnapshot,
  deltaPosS,
  type Feature,
  type FeatureRef,
  floorMod,
  type RingPos,
  type RingSpec,
  type SimToMain,
  type SurveyResult,
  sectorKey,
  TILE_BASE_M,
  type Waypoint,
} from '@arcward/core';
import { nowEpoch } from '@arcward/obs';
import { sectorCounts, sectorSizeM } from '@arcward/ringspec';
import { featuresNear } from '@arcward/worldgen';
import type { View, World } from '../core/types.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState, isFullRingSpec } from '../player/system.ts';
import { sectorCoordsAt, viewDirection } from '../survey/arch.ts';
import { sharedRingContext } from '../water/state.ts';
import { isValidPos, MAX_ARRIVAL_ALTITUDE_M, RingAtlas, type WaypointIdCounter } from './atlas.ts';
import { type AtlasLookup, atlasLookup } from './lookup.ts';
import {
  ATLAS_OPTION_B_WINDOW_MARGIN,
  isAtlasPosOnOptionBWindow,
  normaliseAtlasPosSafe,
  resolveAtlasOptionBBandPairs,
  snapAtlasPosToLandStripInto,
  wrapAtlasAbsS,
  wrapAtlasPosInto,
} from './option-b.ts';
import { ringKeyForSpec } from './ring-key.ts';
import { snapFeatureOnRay } from './snap.ts';
import { atlasFlagOn, registerAtlasSurveyHook, SIM_ATLAS_FLAG } from './survey-hook.ts';
import { type AtlasArrivalScanResult, scanCachedAtlasArrivals } from './wasm/runtime.ts';
import {
  ATLAS_QUERY_RADIUS_M,
  ATLAS_WINDOW_QUERY_RADIUS_M,
  type AtlasWindowState,
  type CachedFeatureEntry,
  collectSurveyCandidates,
  EMPTY_FEATURES,
  type FeatureSource,
  filterAtlasWindowCellFeatures,
  isUsableFeature,
  needsAtlasWindowRefresh,
  populateAtlasWindowFromNearby,
  safeFeaturesNear,
  syncCellFeatureBuffer,
} from './window-cache.ts';

export type { FeatureSource };
export {
  ATLAS_OPTION_B_WINDOW_MARGIN,
  isAtlasPosOnOptionBWindow,
  normaliseAtlasPosSafe,
  resolveAtlasOptionBBandPairs,
  ringKeyForSpec,
  snapAtlasPosToLandStripInto,
  wrapAtlasAbsS,
  wrapAtlasPosInto,
};

/** Outbox message union emitted for newly recorded discoveries. */
export type DiscoveryMessage = Extract<SimToMain, { type: 'discovery' }>;

/** Query radius cached per 64 m tile cell around the player so a still player makes zero lookups. */
export { ATLAS_QUERY_RADIUS_M };

interface AtlasRuntime extends AtlasWindowState {
  atlas: RingAtlas | null;
  lastRing: RingSpec | null;
  lastSeed: RingSpec['seed'] | undefined;
  lastGen: RingSpec['gen'] | undefined;
  lastCirc: number;
  lastWidth: number;
  lastRingClass: RingSpec['ringClass'] | undefined;
  lastName: string;
  readonly waypointIds: WaypointIdCounter;
  source: FeatureSource | null;
  nowMs: () => number;
  /** A search in another worker has not answered yet. */
  lookingUp: boolean;
  hasCell: boolean;
  cellS: number;
  cellU: number;
  /** Where the last tick was, and how many ticks in a row moved too fast to arrive anywhere. */
  readonly lastTickPos: RingPos;
  fastTicks: number;
  hasWalkSector: boolean;
  walkSectorI: number;
  walkSectorJ: number;
  sectorSize: number;
  alongCount: number;
  maxAbsJ: number;
  scanOut: AtlasArrivalScanResult;
  lastScanVer: number;
  lastScanTs0: number;
  lastScanS: number;
  lastScanU: number;
  lastScanFootH: number;
  lastScanHits: number;
}

const WORLDGEN_SOURCE: FeatureSource = {
  featuresNear(spec, pos, radiusM) {
    if (!isFullRingSpec(spec)) return EMPTY_FEATURES;
    try {
      return featuresNear(sharedRingContext(spec), pos, radiusM);
    } catch {
      return EMPTY_FEATURES;
    }
  },
};

/**
 * Movement in one tick (240 m/s) above which the player passes landmarks and does not arrive. A
 * lookup there would meet a new sector every few ticks, at 15 to 120 ms each.
 */
const MAX_ARRIVAL_STEP_M = 4;
/** A few long steps are teleports, which can end at a landmark. */
const FAST_TICKS = 4;

const stepPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const waypointPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

const runtimes = new WeakMap<World, AtlasRuntime>();

/** True when an atlas flag (`sim-atlas` or `atlas-reach`) is on for this world. */
export function atlasEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return atlasFlagOn(world?.flags);
}

function safeNowMs(rt: AtlasRuntime): number {
  try {
    const v = rt.nowMs();
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function safeAlongM(pos: RingPos, circumferenceM: number): number {
  return wrapAtlasAbsS(pos, circumferenceM);
}

const EMPTY_SCAN_INDICES = new Int32Array(0);

function runtime(world: World): AtlasRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      atlas: null,
      lastRing: null,
      lastSeed: undefined,
      lastGen: undefined,
      lastCirc: Number.NaN,
      lastWidth: Number.NaN,
      lastRingClass: undefined,
      lastName: '',
      waypointIds: { next: 1 },
      source: null,
      nowMs: nowEpoch,
      lookingUp: false,
      hasCell: false,
      cellS: 0,
      cellU: 0,
      hasWindow: false,
      windowOrigin: { ts0: 0, s: 0, u: 0, h: 0 },
      windowNeedsPerCellFilter: false,
      windowFeatures: [],
      lastTickPos: { ts0: 0, s: 0, u: 0, h: 0 },
      fastTicks: 0,
      hasWalkSector: false,
      walkSectorI: 0,
      walkSectorJ: 0,
      sectorSize: 1,
      alongCount: 1,
      maxAbsJ: 0,
      cellFeatures: [],
      cellBuffer: null,
      scanOut: { count: 0, indices: EMPTY_SCAN_INDICES },
      lastScanVer: -1,
      lastScanTs0: Number.NaN,
      lastScanS: Number.NaN,
      lastScanU: Number.NaN,
      lastScanFootH: Number.NaN,
      lastScanHits: -1,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

/** Canonical `(i, j, id)` ref for a notable feature on `spec`. */
export function featureRefFor(spec: RingSpec, feature: Pick<Feature, 'id' | 'pos'>): FeatureRef {
  if (!spec || !feature?.pos) return { i: 0, j: 0, id: 0 };
  const along = safeAlongM(feature.pos, spec.circumferenceM);
  const { i, j } = sectorCoordsAt(spec, along, feature.pos.u);
  return { i, j, id: feature.id };
}

function clearAtlasCache(rt: AtlasRuntime, clearRing: boolean): void {
  if (clearRing) {
    rt.lastRing = null;
    rt.lastSeed = undefined;
    rt.lastGen = undefined;
    rt.lastCirc = Number.NaN;
    rt.lastWidth = Number.NaN;
    rt.lastRingClass = undefined;
    rt.lastName = '';
    rt.atlas = null;
  }
  rt.hasCell = false;
  rt.hasWindow = false;
  rt.lastScanHits = -1;
  rt.windowFeatures.length = 0;
  rt.hasWalkSector = false;
  rt.cellFeatures.length = 0;
  if (rt.cellBuffer) {
    rt.cellBuffer.count = 0;
    rt.cellBuffer.version++;
  }
}

function activeAtlas(rt: AtlasRuntime, ring: RingSpec): RingAtlas {
  if (
    rt.atlas &&
    rt.lastRing === ring &&
    rt.lastSeed === ring.seed &&
    rt.lastGen === ring.gen &&
    rt.lastCirc === ring.circumferenceM &&
    rt.lastWidth === ring.widthM &&
    rt.lastRingClass === ring.ringClass &&
    rt.lastName === ring.name
  ) {
    return rt.atlas;
  }
  const key = ringKeyForSpec(ring);
  if (!rt.atlas || rt.lastRing !== ring || rt.atlas.ringKey !== key) {
    const rawSize = sectorSizeM(ring);
    const size = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 1;
    const counts = sectorCounts(ring);
    rt.atlas = new RingAtlas(key, rt.waypointIds);
    rt.lastRing = ring;
    rt.lastSeed = ring.seed;
    rt.lastGen = ring.gen;
    rt.lastCirc = ring.circumferenceM;
    rt.lastWidth = ring.widthM;
    rt.lastRingClass = ring.ringClass;
    rt.lastName = ring.name;
    rt.sectorSize = size;
    rt.alongCount = counts.along;
    rt.maxAbsJ = counts.maxAbsJ;
    rt.hasCell = false;
    rt.hasWindow = false;
    rt.windowFeatures.length = 0;
    rt.hasWalkSector = false;
    rt.cellFeatures.length = 0;
    if (rt.cellBuffer) {
      rt.cellBuffer.count = 0;
      rt.cellBuffer.version++;
    }
  } else {
    rt.lastSeed = ring.seed;
    rt.lastGen = ring.gen;
    rt.lastCirc = ring.circumferenceM;
    rt.lastWidth = ring.widthM;
    rt.lastRingClass = ring.ringClass;
    rt.lastName = ring.name;
  }
  return rt.atlas;
}

function syncCellBuffer(rt: AtlasRuntime): void {
  syncCellFeatureBuffer(rt);
}

function activeSource(rt: AtlasRuntime): FeatureSource {
  return rt.source ?? WORLDGEN_SOURCE;
}

/** Asks another worker for the window round `pos`; until it answers, the old window stays in use. */
function requestAtlasWindow(
  rt: AtlasRuntime,
  atlas: RingAtlas,
  ring: RingSpec,
  pos: Readonly<RingPos>,
  lookup: AtlasLookup,
): void {
  if (rt.lookingUp) return;
  rt.lookingUp = true;
  const origin = { ...pos };
  lookup(ring, origin, ATLAS_WINDOW_QUERY_RADIUS_M, (features) => {
    rt.lookingUp = false;
    if (rt.atlas !== atlas || rt.lastRing !== ring) {
      rt.hasCell = false;
      return;
    }
    fillAtlasWindow(rt, ring, origin, features ?? EMPTY_FEATURES);
    rt.hasCell = false;
  });
}

function fillAtlasWindow(
  rt: AtlasRuntime,
  ring: RingSpec,
  origin: Readonly<RingPos>,
  features: readonly Feature[],
): void {
  populateAtlasWindowFromNearby(
    rt,
    ring,
    origin,
    features,
    isUsableFeature,
    isAtlasPosOnOptionBWindow,
    featureRefFor,
  );
}

function pushOutbox(world: World, msg: Extract<SimToMain, { type: 'discovery' | 'atlas' }>): void {
  world.outbox.push(msg);
}

/** Attaches a feature source (e.g. a deterministic fake in tests); `null` restores the default. */
export function setWorldFeatureSource(world: World, source: FeatureSource | null): void {
  const rt = runtime(world);
  rt.source = source;
  rt.hasCell = false;
  rt.hasWindow = false;
  rt.lastScanHits = -1;
  rt.windowFeatures.length = 0;
  rt.cellFeatures.length = 0;
  if (rt.cellBuffer) {
    rt.cellBuffer.count = 0;
    rt.cellBuffer.version++;
  }
}

/** Overrides the wall-clock timestamp function stored on newly recorded `AtlasEntry.atMs`. */
export function setAtlasClock(world: World, nowMs: (() => number) | null): void {
  runtime(world).nowMs = nowMs ?? nowEpoch;
}

/** Returns the active `RingAtlas` for `world`, or `null` until `world.ring` is assigned. */
export function getWorldAtlas(world: World): RingAtlas | null {
  if (!world.ring) {
    const existing = runtimes.get(world);
    if (existing) clearAtlasCache(existing, true);
    return null;
  }
  return activeAtlas(runtime(world), world.ring);
}

function isStandingOnGround(world: World): boolean {
  return world.view.mode === 'walk' && !world.path && getPlayerState(world)?.grounded === true;
}

/** Replaces the active ring's atlas from `loadAtlas` and returns the synced snapshot if accepted. */
export function handleLoadAtlas(
  world: World,
  snapshot: AtlasSnapshot | null,
): AtlasSnapshot | null {
  if (!atlasEnabled(world) || !world.ring) return null;
  const rt = runtime(world);
  const atlas = activeAtlas(rt, world.ring);
  let standingKey: string | null = null;
  if (isStandingOnGround(world) && isValidPos(world.view.pos)) {
    const along = safeAlongM(world.view.pos, world.ring.circumferenceM);
    const { i, j } = sectorCoordsAt(world.ring, along, world.view.pos.u);
    if (Number.isSafeInteger(i) && Number.isSafeInteger(j)) {
      standingKey = sectorKey(i, j);
    }
  }
  if (!atlas.loadSnapshot(snapshot, standingKey, world.ring)) return null;
  rt.hasWalkSector = false;
  return atlas.takePendingSnapshot(world.tick);
}

/** Places a waypoint on the active ring (`setWaypoint`), snapping Option B glass targets to safe land. */
export function handleSetWaypoint(
  world: World,
  pos: RingPos,
  label: string,
  feature?: FeatureRef,
): Waypoint | null {
  if (!atlasEnabled(world) || !world.ring || !isValidPos(pos)) return null;
  const ring = world.ring;
  let targetPos = pos;
  if (Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0) {
    if (resolveAtlasOptionBBandPairs(ring) > 0) {
      snapAtlasPosToLandStripInto(ring, pos, waypointPosScratch, ATLAS_OPTION_B_WINDOW_MARGIN);
      targetPos = waypointPosScratch;
    } else {
      wrapAtlasPosInto(pos, ring.circumferenceM, waypointPosScratch);
      targetPos = waypointPosScratch;
    }
  }
  return activeAtlas(runtime(world), ring).setWaypoint(targetPos, label, feature);
}

/** Clears a waypoint by id on the active ring (`clearWaypoint`). */
export function handleClearWaypoint(world: World, id: number): boolean {
  if (!atlasEnabled(world) || !world.ring) return false;
  return activeAtlas(runtime(world), world.ring).clearWaypoint(id);
}

/**
 * Snaps a ground survey result to the best notable feature within 2 degrees of the view ray,
 * fills `result.feature` (`discovered` reflects status prior to this survey so the UI can flag
 * newly found features), and queues a `discovery` message when newly recorded.
 */
export function attachSurveyFeature(
  world: World,
  ring: RingSpec,
  result: SurveyResult,
  hitPos: RingPos,
  hitDistM: number,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
): DiscoveryMessage | null {
  if (
    !atlasEnabled(world) ||
    !isValidPos(view.pos) ||
    !isValidPos(hitPos) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    return null;
  }
  const rt = runtime(world);
  const candidates = collectSurveyCandidates(
    activeSource(rt),
    ring,
    view.pos,
    hitPos,
    hitDistM,
    featureRefFor,
  );
  if (candidates.length === 0) return null;
  const snapped = snapFeatureOnRay(
    ring,
    view.pos,
    viewDirection(view.yaw, view.pitch),
    candidates,
    hitDistM,
  );
  if (!snapped) return null;
  const ref = featureRefFor(ring, snapped);
  const atlas = activeAtlas(rt, ring);
  const outcome = atlas.recordDiscovery(ref, snapped, 'surveyed', safeNowMs(rt));
  result.feature = {
    ref,
    kind: snapped.kind,
    nameSeed: snapped.nameSeed,
    discovered: !outcome.isNew,
  };
  return outcome.isNew ? { v: 1, type: 'discovery', entry: outcome.entry } : null;
}

registerAtlasSurveyHook(attachSurveyFeature);

/** Advances arrival detection, visited-sector tracking and throttled `atlas` sync by one tick. */
export function stepAtlas(world: World): void {
  if (!atlasEnabled(world) || !world.ring) {
    const existing = runtimes.get(world);
    if (existing) {
      clearAtlasCache(existing, !world.ring);
    }
    return;
  }
  const pos = world.view.pos;
  const ring = world.ring;
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (!isValidPos(pos) || !Number.isFinite(C) || !(C > 0) || !Number.isFinite(W) || !(W > 0)) {
    return;
  }
  const rt = runtime(world);
  const atlas = activeAtlas(rt, ring);

  const wrappedPos = wrapAtlasPosInto(pos, C, stepPosScratch);
  const tilesAround0 = Math.max(1, Math.round(C / TILE_BASE_M));
  const cellS = floorMod(wrappedPos.ts0, tilesAround0);
  const cellU = Math.floor(wrappedPos.u / TILE_BASE_M);
  const cellChanged = !rt.hasCell || rt.cellS !== cellS || rt.cellU !== cellU;

  if (isStandingOnGround(world)) {
    const rawAlong = wrappedPos.ts0 * TILE_BASE_M + wrappedPos.s;
    const along = rawAlong >= 0 && rawAlong < C ? rawAlong : floorMod(rawAlong, C);
    const halfW = W * 0.5;
    const clampedU = wrappedPos.u < -halfW ? -halfW : Math.min(wrappedPos.u, halfW);
    const rawI = Math.floor(along / rt.sectorSize);
    const i = !Number.isFinite(rawI)
      ? 0
      : rawI < 0
        ? 0
        : rawI >= rt.alongCount
          ? rt.alongCount - 1
          : rawI;
    const rawJ = Math.floor(clampedU / rt.sectorSize + 0.5);
    const j = !Number.isFinite(rawJ)
      ? 0
      : rawJ < -rt.maxAbsJ
        ? -rt.maxAbsJ
        : Math.min(rawJ, rt.maxAbsJ);
    if (!rt.hasWalkSector || rt.walkSectorI !== i || rt.walkSectorJ !== j) {
      atlas.visitSector(i, j);
      rt.walkSectorI = i;
      rt.walkSectorJ = j;
      rt.hasWalkSector = true;
    }
  }

  const stepS = deltaPosS(rt.lastTickPos, wrappedPos, C);
  const stepU = wrappedPos.u - rt.lastTickPos.u;
  const fast = stepS * stepS + stepU * stepU > MAX_ARRIVAL_STEP_M * MAX_ARRIVAL_STEP_M;
  rt.fastTicks = fast ? rt.fastTicks + 1 : 0;
  rt.lastTickPos.ts0 = wrappedPos.ts0;
  rt.lastTickPos.s = wrappedPos.s;
  rt.lastTickPos.u = wrappedPos.u;
  const passing = rt.fastTicks >= FAST_TICKS;

  if (cellChanged && !passing) {
    if (rt.source !== null) {
      const nearby = safeFeaturesNear(rt.source, ring, wrappedPos, ATLAS_QUERY_RADIUS_M);
      rt.cellFeatures.length = 0;
      for (let k = 0; k < nearby.length; k++) {
        const feature = nearby[k];
        if (!isUsableFeature(feature) || isAtlasPosOnOptionBWindow(ring, feature.pos)) continue;
        rt.cellFeatures.push({ feature, ref: featureRefFor(ring, feature) });
      }
      syncCellBuffer(rt);
    } else {
      if (needsAtlasWindowRefresh(rt, wrappedPos, C)) {
        const lookup = atlasLookup();
        if (lookup) {
          requestAtlasWindow(rt, atlas, ring, wrappedPos, lookup);
        } else if (world.flags.has(SIM_ATLAS_FLAG)) {
          const nearby = safeFeaturesNear(
            WORLDGEN_SOURCE,
            ring,
            wrappedPos,
            ATLAS_WINDOW_QUERY_RADIUS_M,
          );
          fillAtlasWindow(rt, ring, wrappedPos, nearby);
        }
      }
      if (rt.windowNeedsPerCellFilter) {
        filterAtlasWindowCellFeatures(rt, wrappedPos, C);
      }
    }
    rt.cellS = cellS;
    rt.cellU = cellU;
    // With only `atlas-reach`, nothing is searched until another worker offers to: ask again.
    rt.hasCell = rt.source !== null || rt.hasWindow || rt.lookingUp;
  }

  if (!passing && rt.cellBuffer && rt.cellBuffer.count > 0) {
    const footH = wrappedPos.h - EYE_HEIGHT_M;
    const bufVer = rt.cellBuffer.version;
    if (
      rt.lastScanHits === 0 &&
      rt.lastScanVer === bufVer &&
      rt.lastScanTs0 === wrappedPos.ts0 &&
      rt.lastScanS === wrappedPos.s &&
      rt.lastScanU === wrappedPos.u &&
      rt.lastScanFootH === footH
    ) {
      // Stationary player at an empty scan point cannot trigger new arrivals until moving or buffer updates.
    } else {
      const arrived = scanCachedAtlasArrivals(
        rt.cellBuffer,
        wrappedPos.ts0,
        wrappedPos.s,
        wrappedPos.u,
        footH,
        C,
        MAX_ARRIVAL_ALTITUDE_M,
        rt.scanOut,
      );
      rt.lastScanVer = bufVer;
      rt.lastScanTs0 = wrappedPos.ts0;
      rt.lastScanS = wrappedPos.s;
      rt.lastScanU = wrappedPos.u;
      rt.lastScanFootH = footH;
      rt.lastScanHits = arrived.count;
      for (let k = 0; k < arrived.count; k++) {
        const item = rt.cellFeatures[arrived.indices[k] as number] as
          | CachedFeatureEntry
          | undefined;
        if (!item) continue;
        const outcome = atlas.recordDiscovery(item.ref, item.feature, 'arrived', safeNowMs(rt));
        if (outcome.isNew) {
          pushOutbox(world, { v: 1, type: 'discovery', entry: outcome.entry });
        }
      }
    }
  }

  const pending = atlas.takePendingSnapshot(world.tick);
  if (pending) {
    pushOutbox(world, { v: 1, type: 'atlas', snapshot: pending });
  }
}
