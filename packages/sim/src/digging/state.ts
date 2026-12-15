// Lazy per-world digging state, active brush tool clamping, and dirty-chunk queue (task sim-digging).
import { floorMod, type Ground, type MaterialId, type RingSpec } from '@arcward/core';
import {
  chunkKeyId,
  createVolumeStore,
  groundWithVolume,
  type RingContext,
  raycastVolume,
  VOLUME_CHUNK_VOXELS,
  VOLUME_VOXEL_M,
  type VolumeChunkKey,
  type VolumeStore,
} from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { defaultGroundForRing, isFullRingSpec, setPlayerGround } from '../player/system.ts';
import { registerSurveyVolumeRaycast } from '../survey/volume-raycast-hook.ts';
import { sharedRingContext } from '../water/state.ts';
import { DEFAULT_MAX_EDIT_HISTORY, DigEditLog } from './edit-log.ts';
import { createDigWalkRecovery } from './recovery.ts';
import {
  DEFAULT_DIG_RADIUS_M,
  DEFAULT_DIG_STRENGTH,
  DIGGING_FLAG,
  type DigBrushKind,
  type DigBrushPatch,
  type DigBrushTool,
  type DiggingState,
  diggingEnabled,
  digRuntimes,
  getActiveDigVolume,
  MAX_DIG_RADIUS_M,
  MAX_DIG_STRENGTH,
  MIN_DIG_CADENCE_TICKS,
  MIN_DIG_RADIUS_M,
  MIN_DIG_STRENGTH,
  peekDiggingState,
  registerDigTickHook,
} from './runtime-core.ts';

export {
  DEFAULT_DIG_RADIUS_M,
  DEFAULT_DIG_STRENGTH,
  DIGGING_FLAG,
  type DigBrushKind,
  type DigBrushPatch,
  type DigBrushTool,
  type DiggingState,
  diggingEnabled,
  getActiveDigVolume,
  MAX_DIG_RADIUS_M,
  MAX_DIG_STRENGTH,
  MIN_DIG_CADENCE_TICKS,
  MIN_DIG_RADIUS_M,
  MIN_DIG_STRENGTH,
  peekDiggingState,
};

const CHUNKS_PER_TILE0 = 64 / (VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M);

function defaultFillMaterial(ring: RingSpec | null): MaterialId {
  if (ring && isFullRingSpec(ring)) {
    return sharedRingContext(ring).materialIds.rock;
  }
  return 3;
}

/** Returns or lazily creates the per-`World` digging runtime (without allocating a `VolumeStore`). */
export function getDiggingState(world: World): DiggingState {
  let rt = digRuntimes.get(world);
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
    digRuntimes.set(world, rt);
  }
  return rt;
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
  const rt = digRuntimes.get(world);
  if (!rt || rt.ring !== world.ring || rt.dirty.size === 0) return [];
  const out = [...rt.dirty.values()];
  rt.dirty.clear();
  out.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
  return out;
}

/** Synchronizes `groundWithVolume` and walk recovery onto `world` when edits are active. */
export function syncPlayerGround(world: World): void {
  const rt = peekDiggingState(world);
  if (!rt) return;

  const active = getActiveDigVolume(world);
  if (active) {
    const base = world.ring ? defaultGroundForRing(world.ring) : undefined;
    const targetGround = getOrCreateVolumeGround(rt, active.ctx, active.store, base);
    if (!rt.walkRecovery) {
      rt.walkRecovery = createDigWalkRecovery(active.ctx, active.store, targetGround);
    }
    if (rt.attachedGround !== targetGround) {
      setPlayerGround(world, targetGround, rt.walkRecovery);
      rt.attachedGround = targetGround;
    }
    return;
  }

  if (rt.attachedGround !== null) {
    setPlayerGround(world, null);
    rt.attachedGround = null;
  }
}

function syncDiggingWorldTick(world: World): void {
  const rt = peekDiggingState(world);
  if (!rt) return;

  if (!diggingEnabled(world)) {
    if (
      rt.store ||
      rt.dirty.size > 0 ||
      rt.attachedGround !== null ||
      rt.log.length > 0 ||
      rt.ring !== world.ring ||
      rt.lastEditTick !== Number.NEGATIVE_INFINITY
    ) {
      resetDiggingVolume(rt, world.ring);
      if (rt.attachedGround !== null) {
        setPlayerGround(world, null);
        rt.attachedGround = null;
      }
    }
    return;
  }

  if (rt.ring !== world.ring) {
    resetDiggingVolume(rt, world.ring);
    if (rt.attachedGround !== null) {
      setPlayerGround(world, null);
      rt.attachedGround = null;
    }
    return;
  }

  syncPlayerGround(world);
}

registerDigTickHook(syncDiggingWorldTick);
registerSurveyVolumeRaycast(raycastVolume);
