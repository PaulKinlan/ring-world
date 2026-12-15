// Per-world surface-marking runtime, imperative placement/erase/query APIs, and O(1) tick step
// (docs/tasks/world-markings.md). Strictly zero allocations on idle ticks when flag is off or empty.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { featuresNear } from '@arcward/worldgen';
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import type { FeatureSource } from '../atlas/state.ts';
import { ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import { RingMarkingLog, validateMarkingPlacement } from './log.ts';
import { normaliseMarkingPosSafe } from './option-b.ts';
import {
  MARKING_DEFAULT_RADIUS_M,
  type StampMarkingOutcome,
  type StampMarkingRequest,
  type VisibleWorldMarking,
  WORLD_MARKINGS_FLAG,
  type WorldMarkingOp,
  type WorldMarkingRecord,
  type WorldMarkingSnapshot,
} from './types.ts';

interface MarkingsRuntime {
  log: RingMarkingLog | null;
  lastRing: RingSpec | null;
  featureSource: FeatureSource | null;
  spawnAnchor: RingPos | null;
  lastPlaceTick: number;
}

const EMPTY_FEATURES = [] as const;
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

const runtimes = new WeakMap<World, MarkingsRuntime>();

/** True when `?flags=world-markings` is enabled for `world`. */
export function markingsEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(WORLD_MARKINGS_FLAG);
}

function getOrCreateRuntime(world: World): MarkingsRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      log: null,
      lastRing: null,
      featureSource: null,
      spawnAnchor: null,
      lastPlaceTick: Number.NEGATIVE_INFINITY,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function activeLog(rt: MarkingsRuntime, ring: RingSpec): RingMarkingLog {
  const key = ringKeyForSpec(ring);
  if (!rt.log || rt.lastRing !== ring || rt.log.ringKey !== key) {
    rt.log = new RingMarkingLog(key);
    rt.lastRing = ring;
    rt.spawnAnchor = null;
    rt.lastPlaceTick = Number.NEGATIVE_INFINITY;
  }
  return rt.log;
}

/** Attaches a deterministic `FeatureSource` for protected-zone checks (`null` restores worldgen). */
export function setWorldMarkingsFeatureSource(world: World, source: FeatureSource | null): void {
  getOrCreateRuntime(world).featureSource = source;
}

const MAX_SAFE_RING_COORD = 1e15;

function isValidAnchorPos(pos: RingPos | null): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_SAFE_RING_COORD &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_SAFE_RING_COORD
  );
}

/** Records the spawn / arrival protected-zone anchor for the active ring (`null` clears). */
export function setWorldMarkingSpawnAnchor(world: World, pos: RingPos | null): void {
  const rt = getOrCreateRuntime(world);
  if (world.ring) activeLog(rt, world.ring);
  if (!isValidAnchorPos(pos)) {
    rt.spawnAnchor = null;
    return;
  }
  const circM = world.ring?.circumferenceM;
  if (circM !== undefined && Number.isFinite(circM) && circM > 0) {
    const norm = normaliseMarkingPosSafe(pos, circM);
    rt.spawnAnchor = isValidAnchorPos(norm) ? norm : null;
  } else {
    rt.spawnAnchor = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
  }
}

function clearMarkingsRuntime(rt: MarkingsRuntime): void {
  rt.log = null;
  rt.lastRing = null;
  rt.spawnAnchor = null;
  rt.lastPlaceTick = Number.NEGATIVE_INFINITY;
}

/** Returns the active ring's `RingMarkingLog`, or `null` when disabled or no ring is loaded. */
export function getWorldMarkingLog(world: World): RingMarkingLog | null {
  if (!world.ring) {
    const rt = runtimes.get(world);
    if (rt && (rt.log || rt.lastRing || rt.spawnAnchor)) clearMarkingsRuntime(rt);
    return null;
  }
  if (!markingsEnabled(world)) return null;
  return activeLog(getOrCreateRuntime(world), world.ring);
}

/** Validates and stamps a closed-vocabulary surface marking onto `world`. */
export function stampWorldMarking(world: World, req: StampMarkingRequest): StampMarkingOutcome {
  if (!markingsEnabled(world)) {
    return { ok: false, reason: 'disabled', marking: null, op: null };
  }
  if (!world.ring) {
    return { ok: false, reason: 'no-ring', marking: null, op: null };
  }
  if (!req || typeof req !== 'object') {
    return { ok: false, reason: 'invalid-stamp', marking: null, op: null };
  }
  const rt = getOrCreateRuntime(world);
  const log = activeLog(rt, world.ring);
  const reject = validateMarkingPlacement(log, req, {
    spec: world.ring,
    playerPos: world.view.pos,
    tick: world.tick,
    lastPlaceTick: rt.lastPlaceTick,
    featureSource: rt.featureSource ?? WORLDGEN_SOURCE,
    spawnAnchor: rt.spawnAnchor,
  });
  if (reject) {
    obs.count('markings.rejected', 1);
    obs.event('markings.rejected', { reason: reject, stampId: req.stampId, pigment: req.pigment });
    return { ok: false, reason: reject, marking: null, op: null };
  }

  const radiusM = req.radiusM ?? MARKING_DEFAULT_RADIUS_M;
  const { marking, op } = log.applyStamp(
    req.pos,
    req.normal,
    req.tangent,
    radiusM,
    req.stampId,
    req.pigment,
    req.sheltered,
    ringNowS(world.clock),
    world.ring.circumferenceM,
    req.author,
  );
  if (Number.isFinite(world.tick)) {
    rt.lastPlaceTick = world.tick;
  }
  obs.count('markings.place', 1);
  obs.event('markings.place', {
    stampId: marking.stampId,
    pigment: marking.pigment,
    sheltered: marking.sheltered,
  });
  return { ok: true, reason: null, marking, op };
}

/** Erases a surface marking by `id` on `world` (`null` if disabled, no ring, or not found). */
export function eraseWorldMarking(
  world: World,
  id: string,
  author?: string,
): WorldMarkingOp | null {
  if (typeof id !== 'string' || id.trim().length === 0) return null;
  const log = getWorldMarkingLog(world);
  if (!log) return null;
  const trimmedId = id.trim();
  const op = log.applyErase(trimmedId, ringNowS(world.clock), author);
  if (op) {
    obs.count('markings.remove', 1);
    obs.event('markings.remove', { id: trimmedId });
  }
  return op;
}

/** Lists all markings placed on the active ring (empty when disabled or no ring). */
export function listWorldMarkings(world: World): WorldMarkingRecord[] {
  const log = getWorldMarkingLog(world);
  return log ? log.list() : [];
}

/** Queries nearby markings from `world.view.pos` sorted by ascending distance then `id`. */
export function queryNearbyWorldMarkings(
  world: World,
  maxDistM = 160,
  maxCount = 64,
): readonly VisibleWorldMarking[] {
  if (!world.ring) return [];
  const log = getWorldMarkingLog(world);
  if (!log) return [];
  return log.queryNearby(world.ring, world.view.pos, maxDistM, maxCount, ringNowS(world.clock));
}

/** Exports the active ring's marking snapshot (or `null` when disabled / no ring). */
export function exportWorldMarkingSnapshot(world: World): WorldMarkingSnapshot | null {
  const log = getWorldMarkingLog(world);
  return log ? log.exportSnapshot() : null;
}

/** Validates and atomically imports a marking snapshot into `world`'s active ring. */
export function importWorldMarkingSnapshot(world: World, snapshot: unknown): boolean {
  const ring = world.ring;
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(ring.widthM) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(ring.radiusM) ||
    !(ring.radiusM > 0)
  ) {
    return false;
  }
  const log = getWorldMarkingLog(world);
  if (!log) return false;
  const ok = log.importSnapshot(snapshot, ring.circumferenceM, ring.widthM * 0.5, ring);
  if (ok) {
    log.reanchorTimestamps(world.clock);
  } else {
    obs.count('markings.store.rejected', 1);
    obs.event('markings.store.rejected', { ringKey: log.ringKey });
  }
  return ok;
}

/**
 * Per-tick world-markings maintenance step (order 218, right after `cairns` at 215).
 * Strictly O(1) zero-allocation no-op when disabled, empty, or on the same active ring.
 */
export function stepMarkings(world: World): void {
  const rt = runtimes.get(world);
  if (!markingsEnabled(world) || !world.ring) {
    if (rt && (rt.log || rt.lastRing || rt.spawnAnchor)) {
      clearMarkingsRuntime(rt);
    }
    return;
  }
  if (!rt?.log) return;
  if (rt.lastRing !== world.ring) {
    activeLog(rt, world.ring);
  }
}
