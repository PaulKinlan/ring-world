// Transit station discovery, proximity scanning, network source injection, and segment repair.
import { obs } from '@arcward/obs';
import type { World } from '../../core/types.ts';
import { copyPos } from '../../core/world.ts';
import { isFiniteRingPos } from '../../player/capsule.ts';
import { transitSegmentKey, WORLDGEN_TRANSIT_SOURCE } from '../source.ts';
import {
  DISCOVERY_QUERY_RADIUS_M,
  RIM_DISCOVER_RADIUS_M,
  SURFACE_DISCOVER_RADIUS_M,
  type TransitDiscoveryMethod,
  type TransitNetworkSource,
  type TransitStation,
  UNDERCROFT_DISCOVER_RADIUS_M,
} from '../types.ts';
import { scanStationsWasmInto } from '../wasm/index.ts';
import {
  getOrCreateRuntime,
  horizontalAnd3dDistM,
  isValidStationId,
  lookupStation,
  runtimes,
  scratchScanResult,
  syncRingState,
  transitEnabled,
} from './runtime.ts';

/** Injects a custom transit network source (e.g., unit-test harness or mock lattice). */
export function setTransitNetworkSource(world: World, source: TransitNetworkSource | null): void {
  const rt = getOrCreateRuntime(world);
  rt.source = source ?? WORLDGEN_TRANSIT_SOURCE;
  rt.stationCache.clear();
  rt.hasScanAnchor = false;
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
