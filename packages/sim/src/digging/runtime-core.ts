// Zero-worldgen per-world digging state registry and idle tick fast path (#6362).
import type { Ground, MaterialId, RingSpec } from '@arcward/core';
import type { RingContext, VolumeChunkKey, VolumeStore } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import type { WalkUnderTerrainRecovery } from '../player/safety.ts';
import { isFullRingSpec } from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import type { DigEditLog } from './edit-log.ts';

/** Feature flag guarding all digging runtime integration (`?flags=digging`). */
export const DIGGING_FLAG = 'digging';

export const MIN_DIG_RADIUS_M = 0.5;
export const MAX_DIG_RADIUS_M = 8;
export const DEFAULT_DIG_RADIUS_M = 2;

export const MIN_DIG_STRENGTH = 0.05;
export const MAX_DIG_STRENGTH = 1;
export const DEFAULT_DIG_STRENGTH = 0.75;

/** Minimum ticks between consecutive player brush edits at 60 Hz (max 15 edits/s). */
export const MIN_DIG_CADENCE_TICKS = 4;

export type DigBrushKind = 'dig' | 'fill' | 'flatten' | 'smooth';

export interface DigBrushTool {
  kind: DigBrushKind;
  radiusM: number;
  strength: number;
  fillMaterial: MaterialId;
}

export interface DigBrushPatch {
  readonly kind?: DigBrushKind;
  readonly radiusM?: number;
  readonly strength?: number;
  readonly fillMaterial?: MaterialId;
}

export interface DiggingState {
  /** Active brush configuration. */
  readonly tool: DigBrushTool;
  /** Lazily allocated sparse volume store (null until first edit or snapshot load). */
  store: VolumeStore | null;
  /** RingSpec the current store belongs to. */
  ring: RingSpec | null;
  /** Cached Ground adapter wrapping `store` (created lazily once edits exist). */
  volumeGround: Ground | null;
  /** Cached Walk-mode under-terrain recovery callback paired with `volumeGround`. */
  walkRecovery: WalkUnderTerrainRecovery | null;
  /** Ground instance currently attached via `setPlayerGround` (null when detached). */
  attachedGround: Ground | null;
  /** Explicit runtime enable override (undefined defers to `world.flags.has('digging')`). */
  enabledOverride: boolean | undefined;
  /** Bounded edit log for undo/replay. */
  readonly log: DigEditLog;
  /** Deduplicated dirty chunk keys pending downstream remeshing. */
  readonly dirty: Map<string, VolumeChunkKey>;
  /** Last simulation tick when a brush edit executed (-Infinity before first edit). */
  lastEditTick: number;
  /** Cumulative stats for diagnostics/tests. */
  totalEdits: number;
  totalFoundationHits: number;
  totalUndos: number;
}

export const digRuntimes = new WeakMap<World, DiggingState>();

let digTickHook: ((world: World) => void) | null = null;

/** Registers the full digging tick handler once `digging/state.ts` loads. */
export function registerDigTickHook(fn: (world: World) => void): void {
  digTickHook = fn;
}

/** True when `?flags=digging` (or an explicit `setWorldDigging(world, true)`) is active. */
export function diggingEnabled(world: { flags: ReadonlySet<string> }): boolean {
  if (!world || typeof world !== 'object') return false;
  const rt = digRuntimes.get(world as World);
  if (rt?.enabledOverride !== undefined) return rt.enabledOverride;
  return typeof world.flags?.has === 'function' ? world.flags.has(DIGGING_FLAG) : false;
}

/** Peek existing per-world digging runtime without allocating (for zero-alloc idle ticks). */
export function peekDiggingState(world: World): DiggingState | undefined {
  if (!world || typeof world !== 'object') return undefined;
  return digRuntimes.get(world);
}

/**
 * O(1) zero-allocation lookup for an active edited volume on `world`.
 * Returns `null` when digging is off or no chunks have been edited.
 */
export function getActiveDigVolume(
  world: World,
): { readonly ctx: RingContext; readonly store: VolumeStore } | null {
  if (!diggingEnabled(world) || !world.ring || !isFullRingSpec(world.ring)) return null;
  const rt = digRuntimes.get(world);
  if (!rt?.store || rt.ring !== world.ring || rt.store.editedChunkCount === 0) return null;
  return { ctx: sharedRingContext(world.ring), store: rt.store };
}

/** Executes digging tick reconciliation only when a runtime already exists for `world`. */
export function runDiggingTick(world: World): void {
  if (!peekDiggingState(world)) return;
  digTickHook?.(world);
}
