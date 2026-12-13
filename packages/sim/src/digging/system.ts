// Digging simulation system (order 105, before `player` at 110): keeps `groundWithVolume`
// synchronized with the player capsule controller, executes brush edits / undo / snapshot
// persistence hooks, and emits `obs` telemetry (task sim-digging).
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import { floorMod, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  baseFoundationHeightAt,
  chunksAround0,
  heightAt,
  normaliseSU,
  type RingContext,
  sampleVolumeInto,
  VOLUME_CHUNK_SPAN_M,
  type VolumeBrushOp,
  type VolumeChunkKey,
  type VolumeEditResult,
  type VolumeSample,
  type VolumeStore,
} from '@arcward/worldgen';
import type { System, World } from '../core/types.ts';
import { CAPSULE_RADIUS_M, EYE_HEIGHT_M } from '../player/capsule.ts';
import {
  defaultGroundForRing,
  isFullRingSpec,
  setPlayerGround,
  type WalkUnderTerrainRecovery,
} from '../player/system.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  commitStagedDigSnapshot,
  type DigAuthorKind,
  type DigEditEntry,
  type DigRollbackResult,
  type DigSnapshot,
  type DigUndoResult,
  exportDigSnapshot,
  stageDigSnapshot,
} from './edit-log.ts';
import { isDigPosOnOptionBWindow, wrapDigDeltaS } from './excavation.ts';
import { DIG_ANCHOR_OFFSET_M, type DigRayHit, digRaycastView, MAX_DIG_REACH_M } from './raycast.ts';
import {
  diggingEnabled,
  ensureDigStore,
  getActiveDigVolume,
  getDiggingState,
  getOrCreateVolumeGround,
  MAX_DIG_RADIUS_M,
  MAX_DIG_STRENGTH,
  MIN_DIG_CADENCE_TICKS,
  MIN_DIG_RADIUS_M,
  MIN_DIG_STRENGTH,
  peekDiggingState,
  recordDirtyChunks,
  resetDiggingVolume,
  sanitizeFillMaterial,
} from './state.ts';

const applyHist = obs.hist('dig.applyMs');
const WALK_UNTOUCHED_UNDER_TOLERANCE_M = 0.45;
const WALK_FOUNDATION_FLOOR_EPS_M = 0.05;
const WALK_SOLID_EMBED_THRESHOLD_M = 0.25;
const WALK_RECOVERY_CLEAR_EPS_M = 0.02;
const WALK_RECOVERY_SCAN_STEP_M = 0.25;
const WALK_RECOVERY_BISECT_ITERS = 8;
const recoverySample: VolumeSample = { densityM: 0, material: 0 };

function columnTouchesEditedChunk(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  padM: number,
): boolean {
  const totalChunks = chunksAround0(ctx);
  if (!Number.isFinite(totalChunks) || totalChunks <= 0) return false;
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const sAbs = norm.ts0 * TILE_BASE_M + norm.s;
  const csMin = Math.floor((sAbs - padM) / VOLUME_CHUNK_SPAN_M);
  const csMax = Math.floor((sAbs + padM) / VOLUME_CHUNK_SPAN_M);
  const cuMin = Math.floor((u - padM) / VOLUME_CHUNK_SPAN_M);
  const cuMax = Math.floor((u + padM) / VOLUME_CHUNK_SPAN_M);
  if (
    !Number.isSafeInteger(csMin) ||
    !Number.isSafeInteger(csMax + 1) ||
    !Number.isSafeInteger(cuMin) ||
    !Number.isSafeInteger(cuMax + 1)
  ) {
    return true;
  }
  for (let cu = cuMin; cu <= cuMax; cu++) {
    for (let csRaw = csMin; csRaw <= csMax; csRaw++) {
      if (store.getColumnSpan(floorMod(csRaw, totalChunks), cu) !== undefined) {
        return true;
      }
    }
  }
  return false;
}

function createDigWalkRecovery(
  ctx: RingContext,
  store: VolumeStore,
  volumeGround: Ground,
): WalkUnderTerrainRecovery {
  const isClearAt = (ts0: number, s: number, u: number, footH: number): boolean => {
    const dFoot = sampleVolumeInto(
      ctx,
      store,
      ts0,
      s,
      u,
      footH + CAPSULE_RADIUS_M,
      recoverySample,
    ).densityM;
    if (dFoot > WALK_RECOVERY_CLEAR_EPS_M) return false;
    const dEye = sampleVolumeInto(
      ctx,
      store,
      ts0,
      s,
      u,
      footH + EYE_HEIGHT_M,
      recoverySample,
    ).densityM;
    return dEye <= WALK_RECOVERY_CLEAR_EPS_M;
  };

  return (foot: Readonly<RingPos>): number | null => {
    const { ts0, s, u, h: footH } = foot;
    if (store.editedChunkCount === 0 || !columnTouchesEditedChunk(ctx, store, ts0, s, u, 1.0)) {
      const baseH = heightAt(ctx, ts0, s, u);
      if (Number.isFinite(baseH) && footH < baseH - WALK_UNTOUCHED_UNDER_TOLERANCE_M) {
        obs.count('dig.walkRecovery', 1);
        return baseH;
      }
      return null;
    }

    const baseH = heightAt(ctx, ts0, s, u);
    const foundH = baseFoundationHeightAt(ctx, ts0, s, u, baseH);
    const belowFoundation = Number.isFinite(foundH) && footH < foundH - WALK_FOUNDATION_FLOOR_EPS_M;
    const dFoot = sampleVolumeInto(
      ctx,
      store,
      ts0,
      s,
      u,
      footH + CAPSULE_RADIUS_M,
      recoverySample,
    ).densityM;
    const dEye = sampleVolumeInto(
      ctx,
      store,
      ts0,
      s,
      u,
      footH + EYE_HEIGHT_M,
      recoverySample,
    ).densityM;
    const buriedInSolid =
      dFoot > WALK_SOLID_EMBED_THRESHOLD_M || dEye > WALK_SOLID_EMBED_THRESHOLD_M;

    if (!belowFoundation && !buriedInSolid) {
      return null;
    }

    const startH = Number.isFinite(foundH) ? Math.max(footH, foundH) : footH;
    let volTopH = Number.NaN;
    try {
      volTopH = volumeGround.heightAt(ts0, s, u);
    } catch {
      volTopH = Number.NaN;
    }
    const safeTop = Math.max(
      startH,
      Number.isFinite(volTopH) ? volTopH : startH,
      Number.isFinite(baseH) ? baseH : startH,
    );
    const maxScanH = safeTop + 2.0;

    for (let h = startH; h <= maxScanH; h += WALK_RECOVERY_SCAN_STEP_M) {
      if (isClearAt(ts0, s, u, h)) {
        let lo = Math.max(startH, h - WALK_RECOVERY_SCAN_STEP_M);
        let hi = h;
        if (hi > lo + 1e-4) {
          for (let it = 0; it < WALK_RECOVERY_BISECT_ITERS; it++) {
            const mid = 0.5 * (lo + hi);
            if (isClearAt(ts0, s, u, mid)) {
              hi = mid;
            } else {
              lo = mid;
            }
          }
        }
        obs.count('dig.walkRecovery', 1);
        return hi;
      }
    }

    obs.count('dig.walkRecovery', 1);
    return Number.isFinite(volTopH)
      ? Math.max(volTopH, Number.isFinite(foundH) ? foundH : volTopH)
      : Number.isFinite(baseH)
        ? Math.max(baseH, Number.isFinite(foundH) ? foundH : baseH)
        : startH;
  };
}

export interface ApplyDigOptions {
  /** Override maximum reach check (clamped to `MAX_DIG_REACH_M`). */
  readonly maxReachM?: number;
  /** Skip edit cadence throttling (useful for replay/programmatic tests). */
  readonly ignoreCadence?: boolean;
  /** Include 6 face-adjacent ghost-apron neighbour chunks in dirty notifications (default true). */
  readonly includeGhostNeighbours?: boolean;
  /** Author identifier recorded on the resulting edit entry (defaults to `'local'`). */
  readonly author?: string;
  /** Whether the edit author is a `'human'` player or an `'agent'` explorer (defaults to `'human'`). */
  readonly authorKind?: DigAuthorKind;
}

export interface ApplyDigOutcome {
  readonly applied: boolean;
  readonly reason?:
    | 'disabled'
    | 'no-ring'
    | 'cadence'
    | 'invalid-op'
    | 'out-of-reach'
    | 'option-b-window'
    | 'no-hit'
    | 'no-change';
  readonly hit?: DigRayHit;
  readonly entry: DigEditEntry | null;
  readonly result: VolumeEditResult | null;
  readonly dirtyChunks: readonly VolumeChunkKey[];
}

function syncPlayerGround(world: World): void {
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

/**
 * Validates and applies an explicit `VolumeBrushOp` to `world`:
 * - Requires `?flags=digging` (or `setWorldDigging(world, true)`) and a full `RingSpec`.
 * - Rejects non-finite coordinates/radii, centres beyond `MAX_DIG_REACH_M` from `world.view.pos`,
 *   and rapid-fire edits faster than `MIN_DIG_CADENCE_TICKS`.
 * - Blocks `ctx.materialIds.foundation` as a player fill material.
 */
export function applyDigOp(
  world: World,
  op: VolumeBrushOp,
  opts: ApplyDigOptions = {},
): ApplyDigOutcome {
  return applyDigOpInternal(world, op, opts, 0);
}

function resolveMaxReachM(maxReachM: number | undefined): number {
  return maxReachM !== undefined && Number.isFinite(maxReachM) && maxReachM > 0
    ? Math.min(MAX_DIG_REACH_M, maxReachM)
    : MAX_DIG_REACH_M;
}

function syncRingWithoutAlloc(world: World) {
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
  return { ctx: sharedRingContext(world.ring), rt };
}

function isValidBrushKind(kind: unknown): boolean {
  return kind === 'dig' || kind === 'fill' || kind === 'flatten' || kind === 'smooth';
}

function applyDigOpInternal(
  world: World,
  op: VolumeBrushOp,
  opts: ApplyDigOptions,
  anchorReachMarginM: number,
): ApplyDigOutcome {
  const empty: ApplyDigOutcome = {
    applied: false,
    entry: null,
    result: null,
    dirtyChunks: [],
  };

  if (!world || typeof world !== 'object' || !diggingEnabled(world)) {
    return { ...empty, reason: 'disabled' };
  }
  const safeOpts: ApplyDigOptions = opts && typeof opts === 'object' ? opts : {};
  const ringState = syncRingWithoutAlloc(world);
  if (!ringState) return { ...empty, reason: 'no-ring' };

  const { ctx, rt } = ringState;

  if (
    !safeOpts.ignoreCadence &&
    (!Number.isFinite(world.tick) || world.tick - rt.lastEditTick < MIN_DIG_CADENCE_TICKS)
  ) {
    return { ...empty, reason: 'cadence' };
  }

  if (
    !op ||
    typeof op !== 'object' ||
    !isValidBrushKind(op.kind) ||
    !op.centre ||
    typeof op.centre !== 'object' ||
    Array.isArray(op.centre)
  ) {
    return { ...empty, reason: 'invalid-op' };
  }

  const { centre, radiusM } = op;
  if (
    !Number.isFinite(centre.ts0) ||
    !Number.isFinite(centre.s) ||
    !Number.isFinite(centre.u) ||
    !Number.isFinite(centre.h) ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0 ||
    (op.kind === 'flatten' && !Number.isFinite(op.targetHM)) ||
    (op.strength !== undefined && !Number.isFinite(op.strength))
  ) {
    return { ...empty, reason: 'invalid-op' };
  }

  const viewPos = world.view?.pos;
  if (
    !viewPos ||
    typeof viewPos !== 'object' ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return { ...empty, reason: 'out-of-reach' };
  }

  const baseMaxReachM = resolveMaxReachM(safeOpts.maxReachM);
  const maxReachM = baseMaxReachM + anchorReachMarginM;
  const ds = wrapDigDeltaS(viewPos, centre, ctx.spec.circumferenceM);
  const du = centre.u - viewPos.u;
  const dh = centre.h - viewPos.h;
  const distM = Math.hypot(ds, du, dh);
  if (!Number.isFinite(distM) || distM > maxReachM + 1e-6) {
    return { ...empty, reason: 'out-of-reach' };
  }

  const clampedRadius = Math.max(MIN_DIG_RADIUS_M, Math.min(MAX_DIG_RADIUS_M, radiusM));
  if (isDigPosOnOptionBWindow(ctx.spec, centre, clampedRadius)) {
    return { ...empty, reason: 'option-b-window' };
  }
  const clampedStrength = Math.max(
    MIN_DIG_STRENGTH,
    Math.min(MAX_DIG_STRENGTH, op.strength ?? rt.tool.strength),
  );

  let safeOp: VolumeBrushOp;
  if (op.kind === 'fill') {
    if (op.material === ctx.materialIds.foundation) {
      return { ...empty, reason: 'invalid-op' };
    }
    safeOp = {
      kind: 'fill',
      centre,
      radiusM: clampedRadius,
      strength: clampedStrength,
      material: sanitizeFillMaterial(ctx, op.material),
    };
  } else if (op.kind === 'flatten') {
    safeOp = {
      kind: 'flatten',
      centre,
      radiusM: clampedRadius,
      strength: clampedStrength,
      targetHM: op.targetHM,
    };
  } else {
    safeOp = {
      kind: op.kind,
      centre,
      radiusM: clampedRadius,
      strength: clampedStrength,
    };
  }

  const ctxStore = ensureDigStore(world);
  if (!ctxStore) return { ...empty, reason: 'no-ring' };
  const { store } = ctxStore;

  const t0 = performance.now();
  const safeTick = Number.isFinite(world.tick) ? world.tick : 0;
  const { entry, result } = rt.log.applyEdit(ctx, store, safeOp, safeTick, {
    author: safeOpts.author,
    authorKind: safeOpts.authorKind,
  });
  applyHist.add(performance.now() - t0);

  if (!entry) {
    if (result.hitFoundation) {
      rt.totalFoundationHits++;
      obs.count('dig.hitFoundation', 1);
    }
    return { ...empty, reason: 'no-change', result };
  }

  if (Number.isFinite(world.tick)) {
    rt.lastEditTick = world.tick;
  }
  rt.totalEdits++;
  obs.count('dig.apply', 1);
  if (result.hitFoundation) {
    rt.totalFoundationHits++;
    obs.count('dig.hitFoundation', 1);
  }

  const dirtyChunks = recordDirtyChunks(
    rt,
    ctx,
    result.touched,
    safeOpts.includeGhostNeighbours ?? true,
  );
  if (dirtyChunks.length > 0) {
    obs.count('dig.dirtyChunks', dirtyChunks.length);
  }

  syncPlayerGround(world);

  return {
    applied: true,
    entry,
    result,
    dirtyChunks,
  };
}

/**
 * Casts from `world.view` using `digRaycastView` and stamps the active `DigBrushTool` at the hit.
 */
export function applyDigAtView(world: World, opts: ApplyDigOptions = {}): ApplyDigOutcome {
  const empty: ApplyDigOutcome = {
    applied: false,
    entry: null,
    result: null,
    dirtyChunks: [],
  };
  if (!world || typeof world !== 'object' || !diggingEnabled(world)) {
    return { ...empty, reason: 'disabled' };
  }
  const safeOpts: ApplyDigOptions = opts && typeof opts === 'object' ? opts : {};
  const ringState = syncRingWithoutAlloc(world);
  if (!ringState) return { ...empty, reason: 'no-ring' };

  const { ctx, rt } = ringState;
  const maxReachM = resolveMaxReachM(safeOpts.maxReachM);
  const hit = digRaycastView(ctx, rt.store, world.view, maxReachM);
  if (!hit.hit) {
    return { ...empty, reason: 'no-hit', hit };
  }

  const tool = rt.tool;
  let op: VolumeBrushOp;
  if (tool.kind === 'dig') {
    op = { kind: 'dig', centre: hit.digAnchor, radiusM: tool.radiusM, strength: tool.strength };
  } else if (tool.kind === 'fill') {
    op = {
      kind: 'fill',
      centre: hit.placeAnchor,
      radiusM: tool.radiusM,
      strength: tool.strength,
      material: sanitizeFillMaterial(ctx, tool.fillMaterial),
    };
  } else if (tool.kind === 'flatten') {
    op = {
      kind: 'flatten',
      centre: hit.pos,
      radiusM: tool.radiusM,
      strength: tool.strength,
      targetHM: hit.pos.h,
    };
  } else {
    op = { kind: 'smooth', centre: hit.pos, radiusM: tool.radiusM, strength: tool.strength };
  }

  // `digAnchor` is nudged `+DIG_ANCHOR_OFFSET_M` inward along the ray past the hit surface;
  // allow that anchor offset here because `digRaycastView` already verified `hit.distM <= maxReachM`.
  const anchorMarginM = tool.kind === 'dig' ? DIG_ANCHOR_OFFSET_M + 1e-4 : 0;
  const outcome = applyDigOpInternal(world, op, { ...safeOpts, maxReachM }, anchorMarginM);
  return { ...outcome, hit };
}

/** Undoes the last edit on `world`, pruning fully reverted chunks and detaching volume ground if empty. */
export function undoWorldDig(
  world: World,
): (DigUndoResult & { dirtyChunks: readonly VolumeChunkKey[] }) | null {
  if (!diggingEnabled(world) || !world.ring || !isFullRingSpec(world.ring)) return null;
  const rt = peekDiggingState(world);
  if (!rt) return null;
  if (rt.ring !== world.ring) {
    resetDiggingVolume(rt, world.ring);
    if (rt.attachedGround !== null) {
      setPlayerGround(world, null);
      rt.attachedGround = null;
    }
    return null;
  }
  if (!rt.store) return null;

  const ctx = sharedRingContext(world.ring);
  const undone = rt.log.undoLastEdit(rt.store);
  if (!undone) return null;

  rt.totalUndos++;
  obs.count('dig.undo', 1);
  const dirtyChunks = recordDirtyChunks(rt, ctx, undone.touched, true);
  if (dirtyChunks.length > 0) {
    obs.count('dig.dirtyChunks', dirtyChunks.length);
  }
  syncPlayerGround(world);
  return { ...undone, dirtyChunks };
}

/**
 * Rolls back every logged dig edit authored by `author` on `world`, preserving and replaying
 * all other authors' later edits cleanly and syncing player ground + dirty chunks (design 22).
 */
export function rollbackWorldDigByAuthor(
  world: World,
  author: string,
): (DigRollbackResult & { dirtyChunks: readonly VolumeChunkKey[] }) | null {
  if (!diggingEnabled(world) || !world.ring || !isFullRingSpec(world.ring)) return null;
  const rt = peekDiggingState(world);
  if (!rt) return null;
  if (rt.ring !== world.ring) {
    resetDiggingVolume(rt, world.ring);
    if (rt.attachedGround !== null) {
      setPlayerGround(world, null);
      rt.attachedGround = null;
    }
    return null;
  }
  if (!rt.store) return null;

  const ctx = sharedRingContext(world.ring);
  const res = rt.log.rollbackByAuthor(ctx, rt.store, author);
  if (res.removedCount === 0) {
    return { ...res, dirtyChunks: [] };
  }

  obs.count('dig.rollbackAuthor', res.removedCount);
  const dirtyChunks = recordDirtyChunks(rt, ctx, res.touched, true);
  if (dirtyChunks.length > 0) {
    obs.count('dig.dirtyChunks', dirtyChunks.length);
  }
  syncPlayerGround(world);
  return { ...res, dirtyChunks };
}

/** Exports `world`'s edited chunks as a deterministic snapshot (empty snapshot if untouched). */
export function exportWorldDigSnapshot(world: World): DigSnapshot {
  const rt = peekDiggingState(world);
  if (
    !diggingEnabled(world) ||
    !world.ring ||
    !rt?.store ||
    rt.ring !== world.ring ||
    rt.store.editedChunkCount === 0
  ) {
    return { version: 1, chunks: [] };
  }
  return exportDigSnapshot(rt.store);
}

/**
 * Validates and imports a `DigSnapshot` into `world`, clearing undo history and synchronizing
 * player ground + dirty chunks. Throws `RangeError` on invalid/tampered snapshots without
 * mutating existing state.
 */
export function importWorldDigSnapshot(world: World, snapshot: unknown): VolumeChunkKey[] {
  if (!diggingEnabled(world) || !world.ring || !isFullRingSpec(world.ring)) {
    throw new RangeError('cannot import dig snapshot: digging is disabled or world has no ring');
  }
  const ctx = sharedRingContext(world.ring);
  // Stage and validate before allocating or mutating live digging state.
  const staging = stageDigSnapshot(ctx, snapshot);

  const existing = peekDiggingState(world);
  if (staging.editedChunkCount === 0 && (!existing?.store || existing.ring !== world.ring)) {
    if (existing) {
      resetDiggingVolume(existing, world.ring);
      if (existing.attachedGround !== null) {
        setPlayerGround(world, null);
        existing.attachedGround = null;
      }
    }
    return [];
  }

  const ctxStore = ensureDigStore(world);
  if (!ctxStore) {
    throw new RangeError('cannot import dig snapshot: digging is disabled or world has no ring');
  }
  const rt = getDiggingState(world);
  const touched = commitStagedDigSnapshot(staging, ctxStore.store);
  rt.log.clear();
  const dirtyChunks = recordDirtyChunks(rt, ctxStore.ctx, touched, true);
  if (dirtyChunks.length > 0) {
    obs.count('dig.dirtyChunks', dirtyChunks.length);
  }
  syncPlayerGround(world);
  return dirtyChunks;
}

/**
 * Digging simulation system (order 105, strictly before `player` at 110).
 * Untouched `/r/...` worlds and disabled worlds pay O(1) zero-allocation steady-state cost (< 1 µs).
 */
export const system: System = {
  name: 'digging',
  order: 105,
  tick(world) {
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
  },
};
