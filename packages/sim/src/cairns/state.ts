// Per-world signal-cairn runtime, proximity recharge step, and imperative placement APIs
// (docs/tasks/sim-signal-cairns.md). Zero allocations on idle ticks when flag is off or empty.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { featuresNear } from '@arcward/worldgen';
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import type { FeatureSource } from '../atlas/state.ts';
import { ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { activeWater, sharedRingContext } from '../water/state.ts';
import { RingCairnLog, validateCairnPlacement } from './log.ts';
import { normaliseCairnPosSafe, wrapCairnPosInto } from './option-b.ts';
import {
  CAIRN_AUTO_RECHARGE_MIN_AGE_S,
  CAIRN_RECHARGE_RADIUS_M,
  type CairnOp,
  type CairnRecord,
  type CairnSnapshot,
  type PlaceCairnOutcome,
  type PlaceCairnRequest,
  SIGNAL_CAIRNS_FLAG,
  type VisibleCairn,
} from './types.ts';

interface CairnsRuntime {
  log: RingCairnLog | null;
  lastRing: RingSpec | null;
  featureSource: FeatureSource | null;
  spawnAnchor: RingPos | null;
  lastTrailTick: number;
  lastBeaconTick: number;
}

const MAX_SPAWN_ANCHOR_COORD = 1e15;
const stepOriginScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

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

const runtimes = new WeakMap<World, CairnsRuntime>();

/** True when `?flags=signal-cairns` is enabled for `world`. */
export function cairnsEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(SIGNAL_CAIRNS_FLAG);
}

function getOrCreateRuntime(world: World): CairnsRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      log: null,
      lastRing: null,
      featureSource: null,
      spawnAnchor: null,
      lastTrailTick: Number.NEGATIVE_INFINITY,
      lastBeaconTick: Number.NEGATIVE_INFINITY,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function activeLog(rt: CairnsRuntime, ring: RingSpec): RingCairnLog {
  const key = ringKeyForSpec(ring);
  if (!rt.log || rt.lastRing !== ring || rt.log.ringKey !== key) {
    rt.log = new RingCairnLog(key);
    rt.lastRing = ring;
    rt.spawnAnchor = null;
    rt.lastTrailTick = Number.NEGATIVE_INFINITY;
    rt.lastBeaconTick = Number.NEGATIVE_INFINITY;
  }
  return rt.log;
}

/** Attaches a deterministic `FeatureSource` for protected-zone checks (`null` restores worldgen). */
export function setWorldCairnsFeatureSource(world: World, source: FeatureSource | null): void {
  getOrCreateRuntime(world).featureSource = source;
}

/** Records the spawn / arrival protected-zone anchor for the active ring (`null` clears). */
export function setWorldCairnSpawnAnchor(world: World, pos: RingPos | null): void {
  const rt = getOrCreateRuntime(world);
  if (world.ring) activeLog(rt, world.ring);
  if (
    pos &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SPAWN_ANCHOR_COORD &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SPAWN_ANCHOR_COORD &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_SPAWN_ANCHOR_COORD &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_SPAWN_ANCHOR_COORD
  ) {
    const C = world.ring?.circumferenceM;
    rt.spawnAnchor =
      typeof C === 'number' && Number.isFinite(C) && C > 0
        ? normaliseCairnPosSafe(pos, C)
        : { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
  } else {
    rt.spawnAnchor = null;
  }
}

/** Returns the active ring's `RingCairnLog`, or `null` when disabled or no ring is loaded. */
export function getWorldCairnLog(world: World): RingCairnLog | null {
  if (!cairnsEnabled(world) || !world.ring) return null;
  return activeLog(getOrCreateRuntime(world), world.ring);
}

/** Validates and places a Trail Cairn or Signal Beacon on `world`. */
export function placeWorldCairn(world: World, req: PlaceCairnRequest): PlaceCairnOutcome {
  if (!cairnsEnabled(world)) {
    return { ok: false, reason: 'disabled', cairn: null, op: null };
  }
  if (!world.ring) {
    return { ok: false, reason: 'no-ring', cairn: null, op: null };
  }
  if (!req || typeof req !== 'object') {
    obs.count('cairns.rejected', 1);
    obs.event('cairns.rejected', { reason: 'invalid-kind', kind: 'unknown' });
    return { ok: false, reason: 'invalid-kind', cairn: null, op: null };
  }
  const rt = getOrCreateRuntime(world);
  const log = activeLog(rt, world.ring);
  const reject = validateCairnPlacement(log, req, {
    spec: world.ring,
    playerPos: world.view.pos,
    tick: world.tick,
    lastTrailTick: rt.lastTrailTick,
    lastBeaconTick: rt.lastBeaconTick,
    water: activeWater(world),
    featureSource: rt.featureSource ?? WORLDGEN_SOURCE,
    spawnAnchor: rt.spawnAnchor,
  });
  if (reject) {
    obs.count('cairns.rejected', 1);
    obs.event('cairns.rejected', { reason: reject, kind: req.kind });
    return { ok: false, reason: reject, cairn: null, op: null };
  }

  const { cairn, op } = log.applyPlace(
    req.pos,
    req.kind,
    req.phrase,
    ringNowS(world.clock),
    world.ring.circumferenceM,
    req.author,
  );
  if (Number.isFinite(world.tick)) {
    if (req.kind === 'beacon') rt.lastBeaconTick = world.tick;
    else rt.lastTrailTick = world.tick;
  }
  return { ok: true, cairn, op };
}

/** Removes a cairn by `id` on `world`. */
export function removeWorldCairn(world: World, id: string, author?: string): CairnOp | null {
  const log = getWorldCairnLog(world);
  if (!log) return null;
  return log.applyRemove(id, ringNowS(world.clock), author);
}

/** Manually recharges a cairn by `id` on `world`. */
export function rechargeWorldCairn(world: World, id: string, author?: string): CairnOp | null {
  const log = getWorldCairnLog(world);
  if (!log) return null;
  return log.applyRecharge(id, ringNowS(world.clock), author);
}

/** Lists all cairns placed on the active ring (empty when disabled or no ring). */
export function listWorldCairns(world: World): CairnRecord[] {
  const log = getWorldCairnLog(world);
  return log ? log.list() : [];
}

/** Queries visible cairns from `world.view.pos` on the active ring. */
export function queryVisibleWorldCairns(world: World, maxCount = 12): VisibleCairn[] {
  if (!world.ring) return [];
  const log = getWorldCairnLog(world);
  if (!log) return [];
  return log.queryVisible(world.ring, world.view.pos, ringNowS(world.clock), maxCount);
}

/** Exports the active ring's cairn snapshot (or `null` when disabled / no ring). */
export function exportWorldCairnSnapshot(world: World): CairnSnapshot | null {
  const log = getWorldCairnLog(world);
  return log ? log.exportSnapshot() : null;
}

/** Validates and atomically imports a cairn snapshot into `world`'s active ring. */
export function importWorldCairnSnapshot(world: World, snapshot: unknown): boolean {
  if (!world.ring) return false;
  const log = getWorldCairnLog(world);
  if (!log) return false;
  const ok = log.importSnapshot(snapshot, world.ring.circumferenceM, world.ring);
  if (ok) log.reanchorTimestamps(world.clock);
  return ok;
}

const RECHARGE_RADIUS_SQ = CAIRN_RECHARGE_RADIUS_M * CAIRN_RECHARGE_RADIUS_M;

/**
 * Per-tick proximity auto-recharge step (order 215, right after `atlas` at 210).
 * Strictly O(1) zero-allocation when disabled or no cairns are present on the ring.
 */
export function stepCairns(world: World): void {
  if (!cairnsEnabled(world)) return;
  const rt = runtimes.get(world);
  if (!rt?.log) return;
  const ring = world.ring;
  if (!ring) {
    rt.log = null;
    rt.lastRing = null;
    rt.spawnAnchor = null;
    rt.lastTrailTick = Number.NEGATIVE_INFINITY;
    rt.lastBeaconTick = Number.NEGATIVE_INFINITY;
    return;
  }
  if (rt.lastRing !== ring) {
    activeLog(rt, ring);
    return;
  }
  if (rt.log.count === 0) return;

  const pos = world.view.pos;
  const C = ring.circumferenceM;
  const simTimeS = ringNowS(world.clock);
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(simTimeS) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
  ) {
    return;
  }

  const wrappedOrigin = wrapCairnPosInto(pos, C, stepOriginScratch);
  for (const rec of rt.log.valuesUnsafe()) {
    if (simTimeS - rec.lastVisitedSimS < CAIRN_AUTO_RECHARGE_MIN_AGE_S) continue;
    const ds = deltaPosS(wrappedOrigin, rec.pos, C);
    if (!Number.isFinite(ds)) continue;
    const du = rec.pos.u - wrappedOrigin.u;
    const dh = rec.pos.h - wrappedOrigin.h;
    if (ds * ds + du * du + dh * dh <= RECHARGE_RADIUS_SQ) {
      rt.log.applyRecharge(rec.id, simTimeS);
    }
  }
}
