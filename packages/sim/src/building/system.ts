// Auto-discovered M4-C Modular Building sim system (`order: 234`, strictly dormant
// unless `?flags=building` or `setBuildingEnabled(world, true)`).
import type { Ground, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKeyForSpec } from '../atlas/ring-key.ts';
import type { System, World } from '../core/types.ts';
import { getPlayerGround } from '../player/system.ts';
import { createBuildingInstanceBuffer, RingBuildingLog } from './log.ts';
import {
  BUILDING_FLAG,
  BUILDING_MAX_PARTS,
  BUILDING_SHELTER_RADIUS_M,
  type BuildingPartInstanceBuffer,
  type BuildingPlaceOutcome,
  type BuildingPlaceRequest,
  type BuildingRemoveOptions,
  type BuildingRollbackResult,
  type BuildingSnapshot,
  type BuildingStateSnapshot,
} from './types.ts';

interface BuildingRuntime {
  readonly log: RingBuildingLog;
  readonly parts: BuildingPartInstanceBuffer;
  readonly state: BuildingStateSnapshot;
  enabledOverride: boolean | undefined;
  customGround: Ground | null;
  lastRing: RingSpec | null;
  lastPatinaSyncTick: number;
}

const runtimes = new WeakMap<World, BuildingRuntime>();

function getOrCreateRuntime(world: World): BuildingRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    const log = new RingBuildingLog();
    const parts = createBuildingInstanceBuffer(BUILDING_MAX_PARTS);
    const active = world.flags.has(BUILDING_FLAG);
    rt = {
      log,
      parts,
      enabledOverride: undefined,
      customGround: null,
      lastRing: world.ring,
      lastPatinaSyncTick: -1,
      state: {
        active,
        ringKey: world.ring ? ringKeyForSpec(world.ring) : 'unknown',
        count: 0,
        enclosedShelter: {
          sheltered: false,
          shelterCenter: null,
          radiusM: BUILDING_SHELTER_RADIUS_M,
          wallCount: 0,
          roofCount: 0,
        },
        parts,
      },
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function syncRing(world: World, rt: BuildingRuntime): void {
  if (rt.lastRing === world.ring) return;
  rt.lastRing = world.ring;
  rt.state.ringKey = world.ring ? ringKeyForSpec(world.ring) : 'unknown';
  rt.log.clear();
  rt.parts.count = 0;
  rt.state.count = 0;
  rt.lastPatinaSyncTick = -1;
  rt.state.enclosedShelter.sheltered = false;
  rt.state.enclosedShelter.shelterCenter = null;
  rt.state.enclosedShelter.radiusM = BUILDING_SHELTER_RADIUS_M;
  rt.state.enclosedShelter.wallCount = 0;
  rt.state.enclosedShelter.roofCount = 0;
}

/** True when opt-in modular building is active on `world`. */
export function buildingEnabled(world: World): boolean {
  const rt = runtimes.get(world);
  if (rt && rt.enabledOverride !== undefined) return rt.enabledOverride;
  return world.flags.has(BUILDING_FLAG);
}

/** Programmatically overrides building enablement on `world`. */
export function setBuildingEnabled(world: World, enabled: boolean | undefined): void {
  const rt = getOrCreateRuntime(world);
  rt.enabledOverride = enabled;
  rt.state.active = buildingEnabled(world);
}

/** Attaches a custom terrain `Ground` (primarily for unit tests). */
export function setBuildingGround(world: World, ground: Ground | null): void {
  getOrCreateRuntime(world).customGround = ground;
}

/** Returns the mutable `RingBuildingLog` for `world`. */
export function getBuildingLog(world: World): RingBuildingLog {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  return rt.log;
}

/** Returns the preallocated SoA `BuildingPartInstanceBuffer` consumed by `render-building`. */
export function getBuildingInstanceBuffer(world: World): BuildingPartInstanceBuffer {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  return rt.parts;
}

/** Returns the full zero-allocation `BuildingStateSnapshot` for `world`. */
export function getBuildingState(world: World): BuildingStateSnapshot {
  const rt = getOrCreateRuntime(world);
  rt.state.active = buildingEnabled(world);
  syncRing(world, rt);
  if (rt.log.dirty && world.ring) {
    rt.log.syncToBuffer(rt.parts, world.tick, world.ring.circumferenceM, rt.state.enclosedShelter);
    rt.state.count = rt.parts.count;
  }
  return rt.state;
}

/** Places a snapped structural part on `world` with slope, reach, support & overlap checks. */
export function placeWorldBuildingPart(
  world: World,
  req: BuildingPlaceRequest,
): BuildingPlaceOutcome {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  if (!buildingEnabled(world) || !world.ring) {
    return { placed: false, reason: 'inactive' };
  }
  const ground = rt.customGround ?? getPlayerGround(world, world.ring);
  const wasClean = !rt.log.dirty;
  const res = rt.log.place(req, world.ring, world.view.pos, ground, world.tick);
  if (res.placed) {
    rt.log.syncToBuffer(
      rt.parts,
      world.tick,
      world.ring.circumferenceM,
      rt.state.enclosedShelter,
      wasClean,
    );
    rt.state.count = rt.parts.count;
    obs.event('building.place', { kind: req.kind, count: rt.state.count });
  }
  return res;
}

/** Removes an existing placed part by ID and refreshes shelter evaluation. */
export function removeWorldBuildingPart(
  world: World,
  partId: number,
  opts?: BuildingRemoveOptions,
): boolean {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  if (!buildingEnabled(world)) return false;
  const ok = rt.log.remove(partId, {
    author: opts?.author,
    authorKind: opts?.authorKind,
    tick: opts?.tick ?? world.tick,
  });
  if (ok && world.ring) {
    rt.log.syncToBuffer(rt.parts, world.tick, world.ring.circumferenceM, rt.state.enclosedShelter);
    rt.state.count = rt.parts.count;
    obs.event('building.remove', { partId, count: rt.state.count });
  }
  return ok;
}

/**
 * Rolls back every building op and part attributed to `author` on `world`, restoring any
 * parts from other authors that `author` removed and refreshing SoA + shelter state (design 22).
 */
export function rollbackWorldBuildingByAuthor(
  world: World,
  author: string,
): BuildingRollbackResult {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  if (!buildingEnabled(world)) {
    return { author: '', removedOps: 0, removedParts: 0, restoredParts: 0 };
  }
  const res = rt.log.rollbackByAuthor(author);
  if ((res.removedOps > 0 || res.removedParts > 0 || res.restoredParts > 0) && world.ring) {
    rt.log.syncToBuffer(rt.parts, world.tick, world.ring.circumferenceM, rt.state.enclosedShelter);
    rt.state.count = rt.parts.count;
    obs.event('building.rollbackAuthor', {
      removedOps: res.removedOps,
      removedParts: res.removedParts,
      restoredParts: res.restoredParts,
      count: rt.state.count,
    });
  }
  return res;
}

export function exportWorldBuildingSnapshot(world: World): BuildingSnapshot {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  return rt.log.exportSnapshot();
}

export function importWorldBuildingSnapshot(world: World, raw: unknown): boolean {
  const rt = getOrCreateRuntime(world);
  syncRing(world, rt);
  const ring = world.ring;
  if (
    !ring ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0
  ) {
    return false;
  }
  const ok = rt.log.importSnapshot(raw, ring.circumferenceM, ring.widthM * 0.5, ring);
  if (ok) {
    rt.log.syncToBuffer(rt.parts, world.tick, ring.circumferenceM, rt.state.enclosedShelter);
    rt.state.count = rt.parts.count;
  }
  return ok;
}

/** Auto-discovered modular building system (`order: 234`). Zero allocations per tick. */
export const system: System = {
  name: 'building',
  order: 234,
  tick(world: World): void {
    const rt = runtimes.get(world);
    const enabled =
      rt && rt.enabledOverride !== undefined ? rt.enabledOverride : world.flags.has(BUILDING_FLAG);
    if (!enabled) {
      if (rt) {
        syncRing(world, rt);
        rt.state.active = false;
      }
      return;
    }

    const activeRt = rt ?? getOrCreateRuntime(world);
    activeRt.state.active = true;
    syncRing(world, activeRt);
    const ring = world.ring;
    if (!ring) return;

    // Re-sync SoA instance buffer on placement mutations, tick rewinds, or once per 600 ticks for patina drift.
    const tickFinite = Number.isFinite(world.tick);
    const patinaDue =
      tickFinite &&
      (world.tick - activeRt.lastPatinaSyncTick >= 600 || world.tick < activeRt.lastPatinaSyncTick);
    if (activeRt.log.dirty || patinaDue) {
      activeRt.log.syncToBuffer(
        activeRt.parts,
        world.tick,
        ring.circumferenceM,
        activeRt.state.enclosedShelter,
      );
      activeRt.state.count = activeRt.parts.count;
      if (tickFinite) activeRt.lastPatinaSyncTick = world.tick;
    }
  },
};
