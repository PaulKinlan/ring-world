// Lazy per-world digging state, active brush tool clamping, and dirty-chunk queue (task sim-digging).
import { floorMod, type Ground, type MaterialId, type RingSpec } from '@arcward/core';
import {
  chunkKeyId,
  createVolumeStore,
  groundWithVolume,
  type RingContext,
  VOLUME_CHUNK_VOXELS,
  VOLUME_VOXEL_M,
  type VolumeChunkKey,
  type VolumeStore,
} from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import {
  isFullRingSpec,
  setPlayerGround,
  type WalkUnderTerrainRecovery,
} from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import { DEFAULT_MAX_EDIT_HISTORY, DigEditLog } from './edit-log.ts';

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

const CHUNKS_PER_TILE0 = 64 / (VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M);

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

const runtimes = new WeakMap<World, DiggingState>();

/** True when `?flags=digging` (or an explicit `setWorldDigging(world, true)`) is active. */
export function diggingEnabled(world: { flags: ReadonlySet<string> }): boolean {
  if (!world || typeof world !== 'object') return false;
  const rt = runtimes.get(world as World);
  if (rt?.enabledOverride !== undefined) return rt.enabledOverride;
  return typeof world.flags?.has === 'function' ? world.flags.has(DIGGING_FLAG) : false;
}

function defaultFillMaterial(ring: RingSpec | null): MaterialId {
  if (ring && isFullRingSpec(ring)) {
    return sharedRingContext(ring).materialIds.rock;
  }
  return 3;
}

/** Returns or lazily creates the per-`World` digging runtime (without allocating a `VolumeStore`). */
export function getDiggingState(world: World): DiggingState {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      tool: {
        kind: 'dig',
        radiusM: DEFAULT_DIG_RADIUS_M,
        strength: DEFAULT_DIG_STRENGTH,
        fillMaterial: defaultFillMaterial(world.ring),
      },
      store: null,
      ring: world.ring,
      volumeGround: null,
      walkRecovery: null,
      attachedGround: null,
      enabledOverride: undefined,
      log: new DigEditLog(DEFAULT_MAX_EDIT_HISTORY),
      dirty: new Map(),
      lastEditTick: Number.NEGATIVE_INFINITY,
      totalEdits: 0,
      totalFoundationHits: 0,
      totalUndos: 0,
    };
    runtimes.set(world, rt);
  }
  return rt;
}

/** Peek existing per-world digging runtime without allocating (for zero-alloc idle ticks). */
export function peekDiggingState(world: World): DiggingState | undefined {
  if (!world || typeof world !== 'object') return undefined;
  return runtimes.get(world);
}

/** Clears dirty chunk state, edit log, and store when switching rings or disabling digging. */
export function resetDiggingVolume(rt: DiggingState, nextRing: RingSpec | null): void {
  rt.store?.clear();
  rt.store = null;
  rt.volumeGround = null;
  rt.walkRecovery = null;
  rt.ring = nextRing;
  rt.log.clear();
  rt.dirty.clear();
  rt.lastEditTick = Number.NEGATIVE_INFINITY;
}

/**
 * Enables or disables digging on `world`. Disabling clears dirty chunk state and detaches the
 * volume store so untouched `/r/...` views allocate nothing.
 */
export function setWorldDigging(world: World, enabled: boolean): DiggingState {
  const rt = getDiggingState(world);
  rt.enabledOverride = enabled;
  if (!enabled) {
    resetDiggingVolume(rt, world.ring);
    if (rt.attachedGround !== null) {
      setPlayerGround(world, null);
      rt.attachedGround = null;
    }
  }
  return rt;
}

/** Sanitizes a player fill material, blocking `ctx.materialIds.foundation` (falling back to rock). */
export function sanitizeFillMaterial(ctx: RingContext, material: MaterialId): MaterialId {
  if (!Number.isInteger(material) || material < 0 || material > 254) {
    return ctx.materialIds.rock;
  }
  if (material === ctx.materialIds.foundation || material === ctx.materialIds.water) {
    return ctx.materialIds.rock;
  }
  return material;
}

const VALID_KINDS = new Set<DigBrushKind>(['dig', 'fill', 'flatten', 'smooth']);

/** Updates the active brush tool with safe clamping and foundation-fill blocking. */
export function setDigBrush(world: World, patch: DigBrushPatch): DigBrushTool {
  const rt = getDiggingState(world);
  if (!patch || typeof patch !== 'object') {
    return { ...rt.tool };
  }
  if (patch.kind !== undefined && VALID_KINDS.has(patch.kind)) {
    rt.tool.kind = patch.kind;
  }
  if (patch.radiusM !== undefined && Number.isFinite(patch.radiusM)) {
    rt.tool.radiusM = Math.max(MIN_DIG_RADIUS_M, Math.min(MAX_DIG_RADIUS_M, patch.radiusM));
  }
  if (patch.strength !== undefined && Number.isFinite(patch.strength)) {
    rt.tool.strength = Math.max(MIN_DIG_STRENGTH, Math.min(MAX_DIG_STRENGTH, patch.strength));
  }
  if (patch.fillMaterial !== undefined) {
    if (world.ring && isFullRingSpec(world.ring)) {
      rt.tool.fillMaterial = sanitizeFillMaterial(
        sharedRingContext(world.ring),
        patch.fillMaterial,
      );
    } else if (
      Number.isInteger(patch.fillMaterial) &&
      patch.fillMaterial >= 0 &&
      patch.fillMaterial <= 254
    ) {
      rt.tool.fillMaterial = patch.fillMaterial;
    }
  }
  return { ...rt.tool };
}

/**
 * Lazily allocates the `VolumeStore` for `world` only when digging is enabled on a full `RingSpec`.
 * Returns `null` if digging is disabled or the world lacks a full `RingSpec`.
 */
export function ensureDigStore(world: World): { ctx: RingContext; store: VolumeStore } | null {
  if (!diggingEnabled(world) || !world.ring || !isFullRingSpec(world.ring)) {
    return null;
  }
  const rt = getDiggingState(world);
  if (rt.ring !== world.ring) {
    resetDiggingVolume(rt, world.ring);
    if (rt.attachedGround !== null) {
      setPlayerGround(world, null);
      rt.attachedGround = null;
    }
  }
  const ctx = sharedRingContext(world.ring);
  if (!rt.store) {
    rt.store = createVolumeStore(ctx);
    rt.volumeGround = null;
    rt.walkRecovery = null;
  }
  return { ctx, store: rt.store };
}

/**
 * O(1) zero-allocation lookup for an active edited volume on `world`.
 * Returns `null` when digging is off or no chunks have been edited.
 */
export function getActiveDigVolume(
  world: World,
): { readonly ctx: RingContext; readonly store: VolumeStore } | null {
  if (!diggingEnabled(world) || !world.ring || !isFullRingSpec(world.ring)) return null;
  const rt = runtimes.get(world);
  if (!rt?.store || rt.ring !== world.ring || rt.store.editedChunkCount === 0) return null;
  return { ctx: sharedRingContext(world.ring), store: rt.store };
}

/** Returns the cached `groundWithVolume` adapter for `world`'s active store. */
export function getOrCreateVolumeGround(
  rt: DiggingState,
  ctx: RingContext,
  store: VolumeStore,
  base?: Ground,
): Ground {
  if (!rt.volumeGround) {
    rt.volumeGround = groundWithVolume(ctx, store, base);
  }
  return rt.volumeGround;
}

/**
 * Records touched chunks (and optionally their full 1-voxel ghost apron) into the
 * deduplicated dirty queue for downstream `m2-digging-mesh` remeshing.
 */
export function recordDirtyChunks(
  rt: DiggingState,
  ctx: RingContext,
  touched: readonly VolumeChunkKey[],
  includeGhostNeighbours = true,
): VolumeChunkKey[] {
  const nCs = ctx.tilesAround0 * CHUNKS_PER_TILE0;
  if (!Number.isFinite(nCs) || nCs <= 0) return [];
  const added: VolumeChunkKey[] = [];
  const push = (cs: number, cu: number, ch: number): void => {
    const key: VolumeChunkKey = { cs: floorMod(cs, nCs), cu, ch };
    const ks = chunkKeyId(key.cs, key.cu, key.ch);
    if (!rt.dirty.has(ks)) {
      rt.dirty.set(ks, key);
      added.push(key);
    }
  };
  for (let i = 0; i < touched.length; i++) {
    const k = touched[i] as VolumeChunkKey;
    push(k.cs, k.cu, k.ch);
    if (includeGhostNeighbours) {
      // fillPaddedChunk samples corners and edges too. Missing a diagonal
      // leaves its mesh dependent on which neighbouring edit ran last.
      for (let ds = -1; ds <= 1; ds++) {
        for (let du = -1; du <= 1; du++) {
          for (let dh = -1; dh <= 1; dh++) {
            if (ds || du || dh) push(k.cs + ds, k.cu + du, k.ch + dh);
          }
        }
      }
    }
  }
  return added;
}

/** Drains and returns the sorted list of dirty chunk keys queued since the last drain. */
export function drainDirtyChunks(world: World): VolumeChunkKey[] {
  if (!diggingEnabled(world) || !world.ring) return [];
  const rt = runtimes.get(world);
  if (!rt || rt.ring !== world.ring || rt.dirty.size === 0) return [];
  const out = [...rt.dirty.values()];
  rt.dirty.clear();
  out.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
  return out;
}
