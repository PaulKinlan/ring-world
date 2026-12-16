// Live transit state snapshot getters and JSON-serializable save/restore helpers.
import type { World } from '../../core/types.ts';
import type {
  TransitRideTelemetry,
  TransitSnapshot,
  TransitStateSnapshot,
  TransitStation,
} from '../types.ts';
import {
  getOrCreateRuntime,
  isValidStationId,
  parseCanonicalSegmentKey,
  runtimes,
  syncRingState,
  type TransitRuntime,
  transitEnabled,
} from './runtime.ts';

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
