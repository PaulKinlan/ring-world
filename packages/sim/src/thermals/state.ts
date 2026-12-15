// Per-world WeakMap runtime state and public getters/setters for `?flags=ring-thermals`
// (docs/tasks/sim-ring-thermals.md, Refs #173).
import type { Ground, RingPos, RingSpec } from '@arcward/core';
import type { World } from '../core/types.ts';
import { getPlayerGround } from '../player/system.ts';
import {
  clearThermalFeatureCache,
  createThermalFeatureCache,
  type ThermalFeatureCache,
} from './feature-cache.ts';
import { createThermalSample } from './field.ts';
import { createGliderState } from './glide.ts';
import { markTrustedThermalColumnArray } from './pool.ts';
import {
  type GliderState,
  RING_THERMALS_FLAG,
  type ThermalColumn,
  type ThermalFeatureSource,
  type ThermalSample,
  type ThermalSourceKind,
} from './types.ts';

/** Internal per-world mutable runtime held strictly in a WeakMap (zero World schema edits). */
export interface ThermalRuntime {
  sample: ThermalSample;
  hasSample: boolean;
  glider: GliderState;
  columns: ThermalColumn[];
  hasColumns: boolean;
  columnOrigin: RingPos;
  lastRing: RingSpec | null;
  lastEyePos: RingPos;
  hasLastEye: boolean;
  wasAirborne: boolean;
  lastDominantSource: ThermalSourceKind;
  customGround: Ground | null;
  customFeatureSource: ThermalFeatureSource | null;
  featureCache: ThermalFeatureCache;
  reducedMotion: boolean;
  hasCachedGround: boolean;
  cachedGroundRef: Ground | null;
  cachedGroundTs0: number;
  cachedGroundS: number;
  cachedGroundU: number;
  cachedGroundH: number;
}

const runtimes = new WeakMap<World, ThermalRuntime>();

const DEFAULT_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function isWorldObject(world: World | null | undefined): world is World {
  return world != null && typeof world === 'object';
}

export function peekThermalRuntime(world: World): ThermalRuntime | null {
  if (!isWorldObject(world)) return null;
  return runtimes.get(world) ?? null;
}

export function getOrCreateThermalRuntime(world: World): ThermalRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    const C = world.ring?.circumferenceM ?? 0;
    const columns: ThermalColumn[] = [];
    markTrustedThermalColumnArray(columns);
    rt = {
      sample: createThermalSample(),
      hasSample: false,
      glider: createGliderState(world.view?.pos ?? DEFAULT_POS, C),
      columns,
      hasColumns: false,
      columnOrigin: { ts0: 0, s: 0, u: 0, h: 0 },
      lastRing: null,
      lastEyePos: { ts0: 0, s: 0, u: 0, h: 0 },
      hasLastEye: false,
      wasAirborne: false,
      lastDominantSource: 'none',
      customGround: null,
      customFeatureSource: null,
      featureCache: createThermalFeatureCache(),
      reducedMotion: false,
      hasCachedGround: false,
      cachedGroundRef: null,
      cachedGroundTs0: 0,
      cachedGroundS: 0,
      cachedGroundU: 0,
      cachedGroundH: 0,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

export function resolveThermalsGround(rt: ThermalRuntime, world: World, ring: RingSpec): Ground {
  return rt.customGround ?? getPlayerGround(world, ring);
}

/**
 * Latest evaluated `ThermalSample` for `world`, or `null` when `?flags=ring-thermals` is inactive,
 * `world.ring` is unset, the ring changed since the last tick, or no tick has run yet.
 */
export function getThermalState(world: World): Readonly<ThermalSample> | null {
  if (!isWorldObject(world) || !world.flags?.has(RING_THERMALS_FLAG) || !world.ring) return null;
  const rt = runtimes.get(world);
  return rt?.hasSample && rt.lastRing === world.ring ? rt.sample : null;
}

/**
 * Latest `GliderState` for `world`, or `null` when `?flags=ring-thermals` is inactive,
 * `world.ring` is unset, the ring changed since the last tick, or no tick has run yet.
 */
export function getGliderState(world: World): Readonly<GliderState> | null {
  if (!isWorldObject(world) || !world.flags?.has(RING_THERMALS_FLAG) || !world.ring) return null;
  const rt = runtimes.get(world);
  return rt?.hasSample && rt.lastRing === world.ring ? rt.glider : null;
}

/** Attaches a custom `Ground` stand-in for thermal gliding tests/tooling (null restores default). */
export function setThermalsGround(world: World, ground: Ground | null): void {
  if (!isWorldObject(world)) return;
  const rt = getOrCreateThermalRuntime(world);
  rt.customGround = ground ?? null;
  rt.hasCachedGround = false;
  rt.cachedGroundRef = null;
}

/** Toggles comfort-attenuated glider roll (`0.25x` max bank) for `world`. */
export function setThermalsReducedMotion(world: World, reducedMotion: boolean): void {
  if (!isWorldObject(world)) return;
  const rt = getOrCreateThermalRuntime(world);
  rt.reducedMotion = Boolean(reducedMotion);
}

/** Attaches a custom notable-feature provider for deterministic thermal column tests. */
export function setThermalsFeatureSource(world: World, source: ThermalFeatureSource | null): void {
  if (!isWorldObject(world)) return;
  const rt = getOrCreateThermalRuntime(world);
  rt.customFeatureSource = typeof source === 'function' ? source : null;
  rt.hasColumns = false;
  rt.columns.length = 0;
  clearThermalFeatureCache(rt.featureCache);
}
