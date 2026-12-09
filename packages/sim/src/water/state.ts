// The water a player is in (35-water.md, task `sim-water`): the per-world `WaterState`
// the water system writes each tick, and the `Water` source it samples.
//
// On by default; `?flags=no-sim-water` turns it off.
import type { RingSpec, Water, WaterKind } from '@arcward/core';
import { createWater, type RingContext, ringContext } from '@arcward/worldgen';
import type { World } from '../core/types.ts';

/** The flag that used to switch water on (`?flags=sim-water`). Water is on by default now. */
export const SIM_WATER_FLAG = 'sim-water';
/** The flag that turns water off in the sim (`?flags=no-sim-water`). */
export const NO_SIM_WATER_FLAG = 'no-sim-water';

/** True unless `?flags=no-sim-water` turned water off for this world. */
export function waterEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return !world.flags.has(NO_SIM_WATER_FLAG);
}

/** How the controller moves the player this tick, from the water depth over the bed. */
export type WaterMode = 'dry' | 'walk' | 'wade' | 'swim';

/** The water at the player, written by `water/system.ts` and the controller's water hook. */
export interface WaterState {
  /** Surface water at the player's column; `'none'` for dry ground and groundwater. */
  kind: WaterKind;
  /** Water surface, metres above the datum (NaN when `kind` is `'none'`). */
  surfaceM: number;
  /** Depth of water over the bed at the player's column, metres. */
  depthM: number;
  /** Depth of the surface above the player's feet, metres (0 when the feet are above it). */
  feetDepthM: number;
  /** Flow velocity along s and u, m/s. */
  flowS: number;
  flowU: number;
  /** How the controller moved the player on the last tick. */
  mode: WaterMode;
}

export function dryWaterState(out?: WaterState): WaterState {
  const s = out ?? ({} as WaterState);
  s.kind = 'none';
  s.surfaceM = Number.NaN;
  s.depthM = 0;
  s.feetDepthM = 0;
  s.flowS = 0;
  s.flowU = 0;
  s.mode = 'dry';
  return s;
}

/** Kinds the player can stand, wade or swim in. Groundwater is below the ground: dry here. */
export function isSurfaceWater(kind: WaterKind): boolean {
  return kind === 'river' || kind === 'stream' || kind === 'lake' || kind === 'sea';
}

interface WaterRuntime {
  state: WaterState;
  /** Attached `Water` (tests, or a host-provided service). Null uses the ring's generated water. */
  custom: Water | null;
  lastRing: RingSpec | null;
}

const runtimes = new WeakMap<World, WaterRuntime>();
const contextCache = new WeakMap<RingSpec, RingContext>();
const waterCache = new WeakMap<RingSpec, Water>();

/**
 * One `RingContext` per ring spec for the whole sim worker, so ground, water and survey share
 * the province water networks they build (25-95 ms each) instead of building them twice.
 */
export function sharedRingContext(spec: RingSpec): RingContext {
  let ctx = contextCache.get(spec);
  if (!ctx) {
    ctx = ringContext(spec);
    contextCache.set(spec, ctx);
  }
  return ctx;
}

/** True when `ring` carries the full valid RingSpec metadata `@arcward/worldgen` needs. */
function isFullRingSpec(ring: RingSpec): boolean {
  return (
    typeof ring.seed === 'bigint' &&
    typeof ring.ringClass === 'string' &&
    Number.isFinite(ring.radiusM) &&
    ring.radiusM > 0 &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Number.isFinite(ring.widthM) &&
    ring.widthM > 0
  );
}

/** The ring's generated water (`createWater`), or null for partial test fixtures. */
export function defaultWaterForRing(ring: RingSpec): Water | null {
  if (!isFullRingSpec(ring)) return null;
  let w = waterCache.get(ring);
  if (!w) {
    w = createWater(sharedRingContext(ring));
    waterCache.set(ring, w);
  }
  return w;
}

function runtime(world: World): WaterRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = { state: dryWaterState(), custom: null, lastRing: null };
    runtimes.set(world, rt);
  }
  return rt;
}

/** Resets any existing water runtime to dry without allocating on dormant/disabled worlds. */
export function resetWaterIfPresent(world: World): void {
  const rt = runtimes.get(world);
  if (!rt) return;
  rt.lastRing = null;
  if (
    rt.state.kind !== 'none' ||
    rt.state.mode !== 'dry' ||
    rt.state.depthM !== 0 ||
    rt.state.feetDepthM !== 0 ||
    rt.state.flowS !== 0 ||
    rt.state.flowU !== 0 ||
    !Number.isNaN(rt.state.surfaceM)
  ) {
    dryWaterState(rt.state);
  }
}

/** Returns the world's water state, resetting stale swim/wade state on ring transitions. */
export function syncWaterStateForRing(world: World, ring: RingSpec): WaterState {
  const rt = runtime(world);
  if (rt.lastRing !== ring) {
    rt.lastRing = ring;
    dryWaterState(rt.state);
  }
  return rt.state;
}

/** Attaches a `Water` to `world` (a fake in tests); null goes back to the ring's own water. */
export function setWorldWater(world: World, water: Water | null): void {
  runtime(world).custom = water;
}

/** The `Water` the sim samples for `world`, or null when there is none. */
export function activeWater(world: World): Water | null {
  const rt = runtimes.get(world);
  if (rt?.custom) return rt.custom;
  return world.ring ? defaultWaterForRing(world.ring) : null;
}

/** The live water state for `world`: the water at the player, and how they move in it. */
export function getWaterState(world: World): WaterState {
  return runtime(world).state;
}
