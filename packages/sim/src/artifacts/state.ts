// Per-world physical artifacts runtime, bottle advection step, and imperative placement APIs
// (`docs/tasks/physical-artifacts.md`, #194).
// Strictly O(1) zero-allocation on idle ticks when flag is off or 0 drifting bottles exist.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { featuresNear } from '@arcward/worldgen';
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import type { FeatureSource } from '../atlas/state.ts';
import { ringNowS } from '../clock/clock.ts';
import { TICK_S } from '../core/sim.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { activeWater, sharedRingContext } from '../water/state.ts';
import {
  type ArtifactValidationContext,
  RingArtifactLog,
  validateBottlePlacement,
  validateChimePlacement,
} from './log.ts';
import { normaliseArtifactPosSafe } from './option-b.ts';
import {
  type ArtifactOp,
  type ArtifactRecord,
  type ArtifactSnapshot,
  type AudibleChime,
  type BottleRecord,
  type ChimeRecord,
  PHYSICAL_ARTIFACTS_FLAG,
  type PlaceArtifactOutcome,
  type PlaceBottleRequest,
  type PlaceChimeRequest,
  type VisibleArtifact,
} from './types.ts';

interface ArtifactsRuntime {
  log: RingArtifactLog | null;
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

const runtimes = new WeakMap<World, ArtifactsRuntime>();

/** True when `?flags=physical-artifacts` is enabled for `world`. */
export function artifactsEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(PHYSICAL_ARTIFACTS_FLAG);
}

function getOrCreateRuntime(world: World): ArtifactsRuntime {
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

function activeLog(rt: ArtifactsRuntime, ring: RingSpec): RingArtifactLog {
  const key = ringKeyForSpec(ring);
  if (!rt.log || rt.lastRing !== ring || rt.log.ringKey !== key) {
    rt.log = new RingArtifactLog(key);
    rt.lastRing = ring;
    rt.spawnAnchor = null;
    rt.lastPlaceTick = Number.NEGATIVE_INFINITY;
  }
  return rt.log;
}

function buildValidationContext(world: World, rt: ArtifactsRuntime): ArtifactValidationContext {
  return {
    spec: world.ring as RingSpec,
    playerPos: world.view.pos,
    tick: world.tick,
    lastPlaceTick: rt.lastPlaceTick,
    water: activeWater(world),
    featureSource: rt.featureSource ?? WORLDGEN_SOURCE,
    spawnAnchor: rt.spawnAnchor,
  };
}

/** Attaches a deterministic `FeatureSource` for protected-zone checks (`null` restores worldgen). */
export function setWorldArtifactsFeatureSource(world: World, source: FeatureSource | null): void {
  getOrCreateRuntime(world).featureSource = source;
}

/** Records the spawn / arrival protected-zone anchor for the active ring (`null` clears). */
export function setWorldArtifactSpawnAnchor(world: World, pos: RingPos | null): void {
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
        ? normaliseArtifactPosSafe(pos, C)
        : { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
  } else {
    rt.spawnAnchor = null;
  }
}

/** Returns the active ring's `RingArtifactLog`, or `null` when disabled or no ring is loaded. */
export function getWorldArtifactLog(world: World): RingArtifactLog | null {
  if (!artifactsEnabled(world) || !world.ring) return null;
  return activeLog(getOrCreateRuntime(world), world.ring);
}

/** Validates and drops a river bottle into surface water on `world`. */
export function placeWorldBottle(
  world: World,
  req: PlaceBottleRequest,
): PlaceArtifactOutcome<BottleRecord> {
  if (!artifactsEnabled(world)) {
    return { ok: false, reason: 'disabled', artifact: null, op: null };
  }
  if (!world.ring) {
    return { ok: false, reason: 'no-ring', artifact: null, op: null };
  }
  if (!req || typeof req !== 'object') {
    obs.count('artifacts.rejected', 1);
    obs.event('artifacts.rejected', { reason: 'invalid-phrase', kind: 'bottle' });
    return { ok: false, reason: 'invalid-phrase', artifact: null, op: null };
  }
  const rt = getOrCreateRuntime(world);
  const log = activeLog(rt, world.ring);
  const reject = validateBottlePlacement(log, req, buildValidationContext(world, rt));
  if (reject) {
    obs.count('artifacts.rejected', 1);
    obs.event('artifacts.rejected', { reason: reject, kind: 'bottle' });
    return { ok: false, reason: reject, artifact: null, op: null };
  }
  const { bottle, op } = log.applyPlaceBottle(
    req.pos,
    req.phrase,
    ringNowS(world.clock),
    world.ring.circumferenceM,
    req.author,
  );
  if (Number.isFinite(world.tick)) {
    rt.lastPlaceTick = world.tick;
  }
  return { ok: true, artifact: bottle, op };
}

/** Validates and hangs a procedural wind chime on dry ground / shallow edge on `world`. */
export function placeWorldChime(
  world: World,
  req: PlaceChimeRequest,
): PlaceArtifactOutcome<ChimeRecord> {
  if (!artifactsEnabled(world)) {
    return { ok: false, reason: 'disabled', artifact: null, op: null };
  }
  if (!world.ring) {
    return { ok: false, reason: 'no-ring', artifact: null, op: null };
  }
  if (!req || typeof req !== 'object') {
    obs.count('artifacts.rejected', 1);
    obs.event('artifacts.rejected', { reason: 'invalid-scale', kind: 'chime' });
    return { ok: false, reason: 'invalid-scale', artifact: null, op: null };
  }
  const rt = getOrCreateRuntime(world);
  const log = activeLog(rt, world.ring);
  const reject = validateChimePlacement(log, req, buildValidationContext(world, rt));
  if (reject) {
    obs.count('artifacts.rejected', 1);
    obs.event('artifacts.rejected', { reason: reject, kind: 'chime' });
    return { ok: false, reason: reject, artifact: null, op: null };
  }
  const { chime, op } = log.applyPlaceChime(
    req.pos,
    req.scale,
    req.material,
    ringNowS(world.clock),
    world.ring.circumferenceM,
    req.author,
  );
  if (Number.isFinite(world.tick)) {
    rt.lastPlaceTick = world.tick;
  }
  return { ok: true, artifact: chime, op };
}

/** Removes an artifact by `id` on `world`. */
export function removeWorldArtifact(world: World, id: string, author?: string): ArtifactOp | null {
  const log = getWorldArtifactLog(world);
  if (!log) return null;
  return log.applyRemove(id, ringNowS(world.clock), author);
}

/** Lists all artifacts on the active ring (empty when disabled or no ring). */
export function listWorldArtifacts(world: World): ArtifactRecord[] {
  const log = getWorldArtifactLog(world);
  return log ? log.list() : [];
}

/** Queries visible bottles and wind chimes around `world.view.pos`. */
export function queryVisibleWorldArtifacts(world: World, maxCount = 12): VisibleArtifact[] {
  if (!world.ring) return [];
  const log = getWorldArtifactLog(world);
  if (!log) return [];
  return log.queryVisible(world.ring, world.view.pos, ringNowS(world.clock), maxCount);
}

/** Queries audible wind chimes around `world.view.pos` in listener camera stereo frame. */
export function queryAudibleWorldChimes(world: World): AudibleChime[] {
  if (!world.ring) return [];
  const log = getWorldArtifactLog(world);
  if (!log) return [];
  return log.queryAudibleChimes(world.ring, world.view.pos, world.view.yaw);
}

/** Exports the active ring's artifact snapshot (or `null` when disabled / no ring). */
export function exportWorldArtifactSnapshot(world: World): ArtifactSnapshot | null {
  const log = getWorldArtifactLog(world);
  return log ? log.exportSnapshot() : null;
}

/** Validates and atomically imports an artifact snapshot into `world`'s active ring. */
export function importWorldArtifactSnapshot(world: World, snapshot: unknown): boolean {
  if (!world.ring) return false;
  const log = getWorldArtifactLog(world);
  if (!log) return false;
  const ok = log.importSnapshot(snapshot, world.ring.circumferenceM, world.ring);
  if (ok) log.reanchorTimestamps(world.clock);
  return ok;
}

/**
 * Per-tick river-bottle advection step (`order: 216`, right after `cairns` at `215`).
 * Strictly O(1) zero-allocation when disabled or zero drifting bottles exist.
 */
export function stepArtifacts(world: World, dtS = TICK_S): void {
  if (!artifactsEnabled(world) || !world.ring) {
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
  const ring = world.ring;
  if (rt.lastRing !== ring) {
    activeLog(rt, ring);
    return;
  }
  if (rt.log.driftingCount === 0) return;
  if (
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return;
  }
  const water = activeWater(world);
  if (!water) return;
  rt.log.stepDrifting(ring, water, dtS);
}
