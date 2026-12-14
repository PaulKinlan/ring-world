// The water a player is in (35-water.md, task `sim-water`): the per-world `WaterState`
// the water system writes each tick, and the `Water` source it samples.
//
// On by default; `?flags=no-sim-water` turns it off.
import {
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type Water,
  type WaterKind,
} from '@arcward/core';
import { createWater, type RingContext, ringContext } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { isFiniteRingPos } from '../player/geom.ts';

const DEFAULT_OPTION_B_PAIR_COUNT = 3;
/** Maximum O'Neill Option B land/window band pairs allowed (caps pathological `bands` inputs). */
export const MAX_SIM_WATER_OPTION_B_PAIRS = 12;

/** Seam margin fraction (`1.5%`) around O'Neill Option B alternating glass strips. */
export const SIM_WATER_OPTION_B_MARGIN_FRAC = 0.015;

function isOneillBandedGenerator(generator: unknown): boolean {
  return typeof generator === 'string' && generator.trim().toLowerCase() === 'oneill-banded-v1';
}

function isPlainPos(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return pos != null && typeof pos === 'object' && !Array.isArray(pos);
}

function isWorldObject(world: World | null | undefined): world is World {
  return world != null && typeof world === 'object' && !Array.isArray(world);
}

/**
 * Overflow-safe circumferential arc position `[0, circumferenceM)` handling both canonical
 * coordinates and extreme `ts0`/`s` (e.g. `1e308`) or non-tile-quantised cylinders.
 */
export function wrapSimWaterAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !isPlainPos(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return Number.NaN;
  }
  const direct = pos.ts0 * TILE_BASE_M + pos.s;
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const tileTerm = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
  return floorMod(tileTerm + sMod, circumferenceM);
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for `3L+3W` on explicit `bands: 6`,
 * odd `bands: 3`, or omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'`,
 * capped at `MAX_SIM_WATER_OPTION_B_PAIRS = 12`; `0` on solid Option A cylinders `bands < 2` and open rings).
 */
export function resolveSimWaterOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  if (spec.bands === undefined || spec.bands === null) {
    return isOneillBandedGenerator(spec.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  if (typeof spec.bands !== 'number' || !Number.isFinite(spec.bands)) {
    return isOneillBandedGenerator(spec.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  const raw = Math.floor(spec.bands);
  if (raw < 2) return 0;
  return Math.min(MAX_SIM_WATER_OPTION_B_PAIRS, raw % 2 === 0 ? Math.floor(raw / 2) : raw);
}

/**
 * Zero-alloc multi-tile wrap-safe check returning `true` when `pos` sits over (or within
 * `SIM_WATER_OPTION_B_MARGIN_FRAC` of) an O'Neill Option B transparent glass skylight bay.
 */
export function isSimWaterPosInOneillWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  const pairs = resolveSimWaterOptionBBandPairs(spec);
  if (pairs <= 0 || !spec || !isPlainPos(pos) || !isFiniteRingPos(pos)) return false;
  const C = spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const absSM = wrapSimWaterAbsS(pos, C);
  if (!Number.isFinite(absSM)) return false;
  const stripCount = pairs * 2;
  const phase = (absSM / C) * stripCount;
  const idx = Math.floor(phase) % stripCount;
  if (idx % 2 === 1) return true;
  const localFrac = phase - Math.floor(phase);
  return (
    localFrac < SIM_WATER_OPTION_B_MARGIN_FRAC || localFrac > 1 - SIM_WATER_OPTION_B_MARGIN_FRAC
  );
}

/**
 * True when `spec` explicitly declares an airless vacuum atmosphere (`atmosphere.density <= 0`),
 * where open liquid surface water cannot persist. Partial test fixtures omitting `atmosphere`
 * return `false`.
 */
export function isSimWaterVacuumRing(
  spec: Partial<Pick<RingSpec, 'atmosphere'>> | null | undefined,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !spec.atmosphere ||
    typeof spec.atmosphere !== 'object' ||
    Array.isArray(spec.atmosphere)
  ) {
    return false;
  }
  const density = spec.atmosphere.density;
  if (typeof density !== 'number') return false;
  return !Number.isFinite(density) || density <= 0;
}

/** The flag that used to switch water on (`?flags=sim-water`). Water is on by default now. */
export const SIM_WATER_FLAG = 'sim-water';
/** The flag that turns water off in the sim (`?flags=no-sim-water`). */
export const NO_SIM_WATER_FLAG = 'no-sim-water';

/** True unless `?flags=no-sim-water` turned water off for this world. */
export function waterEnabled(world: { flags?: ReadonlySet<string> } | null | undefined): boolean {
  return !world?.flags?.has(NO_SIM_WATER_FLAG);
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

/**
 * Associates an existing immutable `RingContext` with `spec` when not yet cached so callers
 * running both `@arcward/worldgen` and `@arcward/sim` on the same thread reuse one context.
 */
export function registerSharedRingContext(spec: RingSpec, ctx: RingContext): void {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return;
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) return;
  if (ctx.spec !== spec) return;
  if (!contextCache.has(spec)) {
    contextCache.set(spec, ctx);
  }
}

/** True when `ring` carries the full valid RingSpec metadata `@arcward/worldgen` needs. */
function isFullRingSpec(ring: RingSpec | null | undefined): ring is RingSpec {
  return (
    ring != null &&
    typeof ring === 'object' &&
    typeof ring.seed === 'bigint' &&
    typeof ring.ringClass === 'string' &&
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
    try {
      w = createWater(sharedRingContext(ring));
      waterCache.set(ring, w);
    } catch {
      return null;
    }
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
  if (!isWorldObject(world)) return;
  const rt = runtimes.get(world);
  if (!rt) return;
  rt.lastRing = null;
  if (rt.state.kind !== 'none' || rt.state.mode !== 'dry') dryWaterState(rt.state);
}

/** Returns the world's water state, resetting stale swim/wade state on ring transitions. */
export function syncWaterStateForRing(world: World, ring: RingSpec): WaterState {
  if (!isWorldObject(world)) return dryWaterState();
  const rt = runtime(world);
  if (rt.lastRing !== ring) {
    rt.lastRing = ring;
    dryWaterState(rt.state);
  }
  return rt.state;
}

/** Attaches a `Water` to `world` (a fake in tests); null goes back to the ring's own water. */
export function setWorldWater(world: World, water: Water | null): void {
  if (!isWorldObject(world)) return;
  runtime(world).custom = water ?? null;
}

/** The `Water` the sim samples for `world`, or null when there is none. */
export function activeWater(world: World): Water | null {
  if (!isWorldObject(world)) return null;
  const rt = runtimes.get(world);
  if (rt?.custom) return rt.custom;
  return world.ring ? defaultWaterForRing(world.ring) : null;
}

/** The live water state for `world`: the water at the player, and how they move in it. */
export function getWaterState(world: World): WaterState {
  if (!isWorldObject(world)) return dryWaterState();
  return runtime(world).state;
}
