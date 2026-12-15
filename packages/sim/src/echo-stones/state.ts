// Per-world Resonance Echo-Stone runtime, ring-change isolation, and imperative placement APIs
// (docs/tasks/audio-echo-stones.md, #193). Strictly O(1) zero-allocation on idle ticks.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { featuresNear } from '@arcward/worldgen';
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import type { FeatureSource } from '../atlas/state.ts';
import { ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/ring-ground.ts';
import { activeWater, sharedRingContext } from '../water/state.ts';
import { RingEchoStoneLog, validateEchoStonePlacement } from './log.ts';
import { normaliseEchoStonePosSafe } from './option-b.ts';
import {
  ECHO_STONE_AUDIBLE_RANGE_M,
  ECHO_STONES_FLAG,
  type EchoStoneOp,
  type EchoStoneRecord,
  type EchoStoneSnapshot,
  type NearbyEchoStone,
  type PlaceEchoStoneOutcome,
  type PlaceEchoStoneRequest,
} from './types.ts';

interface EchoStonesRuntime {
  log: RingEchoStoneLog | null;
  lastRing: RingSpec | null;
  featureSource: FeatureSource | null;
  spawnAnchor: RingPos | null;
  lastPlaceTick: number;
}

const MAX_SPAWN_ANCHOR_COORD = 1e15;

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

const runtimes = new WeakMap<World, EchoStonesRuntime>();

/** True when `?flags=echo-stones` is enabled for `world`. */
export function echoStonesEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(ECHO_STONES_FLAG);
}

function getOrCreateRuntime(world: World): EchoStonesRuntime {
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

function activeLog(rt: EchoStonesRuntime, ring: RingSpec): RingEchoStoneLog {
  const key = ringKeyForSpec(ring);
  if (!rt.log || rt.lastRing !== ring || rt.log.ringKey !== key) {
    rt.log = new RingEchoStoneLog(key);
    rt.lastRing = ring;
    rt.spawnAnchor = null;
    rt.lastPlaceTick = Number.NEGATIVE_INFINITY;
  }
  return rt.log;
}

/** Attaches a deterministic `FeatureSource` for protected-zone checks (`null` restores worldgen). */
export function setWorldEchoStonesFeatureSource(world: World, source: FeatureSource | null): void {
  getOrCreateRuntime(world).featureSource = source;
}

/** Records the spawn / arrival protected-zone anchor for the active ring (`null` clears). */
export function setWorldEchoStoneSpawnAnchor(world: World, pos: RingPos | null): void {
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
        ? normaliseEchoStonePosSafe(pos, C)
        : { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
  } else {
    rt.spawnAnchor = null;
  }
}

/** Returns the active ring's `RingEchoStoneLog`, or `null` when disabled or no ring is loaded. */
export function getWorldEchoStoneLog(world: World): RingEchoStoneLog | null {
  if (!echoStonesEnabled(world) || !world.ring) return null;
  return activeLog(getOrCreateRuntime(world), world.ring);
}

/** Validates and places a Resonance Echo-Stone on `world`. */
export function placeWorldEchoStone(
  world: World,
  req: PlaceEchoStoneRequest,
): PlaceEchoStoneOutcome {
  if (!echoStonesEnabled(world)) {
    return { ok: false, reason: 'disabled', stone: null, op: null };
  }
  if (!world.ring) {
    return { ok: false, reason: 'no-ring', stone: null, op: null };
  }
  if (!req || typeof req !== 'object') {
    obs.count('echo_stones.rejected', 1);
    obs.event('echo_stones.rejected', { reason: 'invalid-timbre' });
    return { ok: false, reason: 'invalid-timbre', stone: null, op: null };
  }
  const rt = getOrCreateRuntime(world);
  const log = activeLog(rt, world.ring);
  const reject = validateEchoStonePlacement(log, req, {
    spec: world.ring,
    playerPos: world.view.pos,
    tick: world.tick,
    lastPlaceTick: rt.lastPlaceTick,
    water: activeWater(world),
    featureSource: rt.featureSource ?? WORLDGEN_SOURCE,
    spawnAnchor: rt.spawnAnchor,
  });
  if (reject) {
    obs.count('echo_stones.rejected', 1);
    obs.event('echo_stones.rejected', { reason: reject });
    return { ok: false, reason: reject, stone: null, op: null };
  }

  const { stone, op } = log.applyPlace(
    req.pos,
    req.timbre,
    req.cadence,
    req.phrase,
    ringNowS(world.clock),
    world.ring.circumferenceM,
    req.author,
  );
  if (Number.isFinite(world.tick)) {
    rt.lastPlaceTick = world.tick;
  }
  return { ok: true, reason: null, stone, op };
}

/** Removes an Echo-Stone by `id` on `world`. */
export function removeWorldEchoStone(
  world: World,
  id: string,
  author?: string,
): EchoStoneOp | null {
  const log = getWorldEchoStoneLog(world);
  if (!log) return null;
  return log.applyRemove(id, ringNowS(world.clock), author);
}

/** Lists all Echo-Stones placed on the active ring (empty when disabled or no ring). */
export function listWorldEchoStones(world: World): EchoStoneRecord[] {
  const log = getWorldEchoStoneLog(world);
  return log ? log.list() : [];
}

/** Queries nearby Echo-Stones from `world.view.pos` sorted by ascending distance then `id`. */
export function queryNearbyWorldEchoStones(
  world: World,
  maxDistM = ECHO_STONE_AUDIBLE_RANGE_M,
  maxCount = 8,
): NearbyEchoStone[] {
  if (!world.ring) return [];
  const log = getWorldEchoStoneLog(world);
  if (!log) return [];
  return log.queryNearby(world.ring, world.view.pos, maxDistM, maxCount, ringNowS(world.clock));
}

/** Exports the active ring's Echo-Stone snapshot (or `null` when disabled / no ring). */
export function exportWorldEchoStoneSnapshot(world: World): EchoStoneSnapshot | null {
  const log = getWorldEchoStoneLog(world);
  return log ? log.exportSnapshot() : null;
}

/** Validates and atomically imports an Echo-Stone snapshot into `world`'s active ring. */
export function importWorldEchoStoneSnapshot(world: World, snapshot: unknown): boolean {
  if (!world.ring) return false;
  const log = getWorldEchoStoneLog(world);
  if (!log) return false;
  const ok = log.importSnapshot(snapshot, world.ring.circumferenceM, world.ring);
  if (ok) log.reanchorTimestamps(world.clock);
  return ok;
}

/**
 * Per-tick Echo-Stones maintenance step (order 222, strictly after `cairns`, `artifacts`, and
 * `markings`). Strictly O(1) zero-allocation no-op when disabled, empty, or on the same ring.
 */
export function stepEchoStones(world: World): void {
  if (!echoStonesEnabled(world) || !world.ring) {
    const rt = runtimes.get(world);
    if (rt && (rt.log || rt.lastRing || rt.spawnAnchor)) {
      rt.log = null;
      rt.lastRing = null;
      rt.spawnAnchor = null;
      rt.lastPlaceTick = Number.NEGATIVE_INFINITY;
    }
    return;
  }
  const rt = runtimes.get(world);
  if (!rt?.log) return;
  if (rt.lastRing !== world.ring) {
    activeLog(rt, world.ring);
  }
}
