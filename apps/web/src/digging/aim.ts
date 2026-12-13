// Pure aim-raycast & sloped-column surface-chunk helpers for web terrain digging (#5781).
// Keeps the center aim reticle and `digAtView()` 100% aligned on flat ground, steep downward look
// angles, downhill slopes, non-default high-altitude generators, and freshly carved pits.
import { type DigBrushTool, type DigRayHit, digRaycastView, MAX_DIG_REACH_M } from '@arcward/sim';
import {
  chunkKeyId,
  chunkOriginS,
  fillPaddedChunk,
  heightAt,
  type PaddedChunkField,
  type RingContext,
  VOLUME_CHUNK_SPAN_M,
  VOLUME_CHUNK_VOXELS,
  VOLUME_PAD,
  VOLUME_VOXEL_M,
  type VolumeBrushOp,
  type VolumeChunkKey,
  type VolumeStore,
} from '@arcward/worldgen';
import { type DiggingDensityChunkPayload, hasSdfSurfaceCrossing } from './render-bridge.ts';

/** Minimum downward pitch (rad, ~-7 deg) required before downward slope/pit-rim assist engages. */
export const DIG_SLOPE_ASSIST_MIN_DOWN_PITCH_RAD = -0.12;
/** Maximum foreground distance (m) accepted by downward slope/pit-rim fallback probes. */
export const DIG_SLOPE_ASSIST_MAX_DIST_M = 10;
/** Steeper downward pitch deltas (rad) probed along the same yaw when gazing over a slope/pit rim. */
const SLOPE_ASSIST_DELTAS_RAD: readonly number[] = [-0.14, -0.3, -0.48];
const MAX_DOWN_PITCH_RAD = -1.48;
const STRAIGHT_DOWN_PITCH_RAD = -Math.PI * 0.5 + 0.02;

export interface DigAimViewLike {
  readonly pos: DigRayHit['pos'];
  readonly yaw: number;
  readonly pitch: number;
}

export interface ResolvedDigAim {
  readonly hit: DigRayHit;
  /** True when a secondary probe (generator ceiling fallback or downward slope/pit assist) matched. */
  readonly usedAssist: boolean;
}

/**
 * Resolves the digging aim hit for `view`:
 * 1. Primary exact center ray via `digRaycastView(ctx, store, view, reachM)`.
 * 2. High-altitude custom-generator fallback when `store` has edits and `view.pos.h` sits above
 *    `ctx.maxPossibleHeightM` (where `raycastVolume`'s base segment uses `ctx.maxPossibleHeightM`
 *    while `raycastGround` applies `Math.max(maxH, 8000)`).
 * 3. Downward-slope / carved-pit-rim assist ONLY when actively looking downward
 *    (`pitch <= -0.12 rad`, never when looking at the sky or straight out horizontally): probes
 *    gently steeper downward pitches along the same yaw within `10 m` so aiming down over a
 *    downhill slope or freshly dug pit rim locks cleanly onto the nearby ground/pit wall instead
 *    of falsely showing `Too far · aim at ground within 16 m`.
 */
export function resolveDigAimHit(
  ctx: RingContext,
  store: VolumeStore | null,
  view: DigAimViewLike,
  maxReachM = MAX_DIG_REACH_M,
): ResolvedDigAim {
  const reachM =
    Number.isFinite(maxReachM) && maxReachM > 0
      ? Math.min(maxReachM, MAX_DIG_REACH_M)
      : MAX_DIG_REACH_M;
  const direct = digRaycastView(ctx, store, view, reachM);
  if (direct.hit && Number.isFinite(direct.distM)) {
    return { hit: direct, usedAssist: false };
  }

  // Fallback for non-default generators whose terrain exceeds `ctx.maxPossibleHeightM` once
  // `store.editedChunkCount > 0` switches `digRaycastView` onto `raycastVolume`.
  if (
    store &&
    store.editedChunkCount > 0 &&
    Number.isFinite(view.pos?.h) &&
    Number.isFinite(ctx.maxPossibleHeightM) &&
    view.pos.h > ctx.maxPossibleHeightM
  ) {
    const baseHit = digRaycastView(ctx, null, view, reachM);
    if (baseHit.hit && Number.isFinite(baseHit.distM)) {
      return { hit: baseHit, usedAssist: true };
    }
  }

  if (!Number.isFinite(view.pitch) || view.pitch > DIG_SLOPE_ASSIST_MIN_DOWN_PITCH_RAD) {
    return { hit: direct, usedAssist: false };
  }

  const assistReach = Math.min(reachM, DIG_SLOPE_ASSIST_MAX_DIST_M);
  for (let i = 0; i < SLOPE_ASSIST_DELTAS_RAD.length; i++) {
    const delta = SLOPE_ASSIST_DELTAS_RAD[i] as number;
    const probePitch = Math.max(MAX_DOWN_PITCH_RAD, view.pitch + delta);
    if (probePitch >= view.pitch - 1e-4) continue;
    const probe = digRaycastView(
      ctx,
      store,
      { pos: view.pos, yaw: view.yaw, pitch: probePitch },
      assistReach,
    );
    if (probe.hit && Number.isFinite(probe.distM) && probe.distM <= assistReach + 1e-4) {
      return { hit: probe, usedAssist: true };
    }
  }

  // Steep downward look inside/over a pit: check nearly straight down within close reach.
  if (view.pitch <= -1.25) {
    const steep = digRaycastView(
      ctx,
      store,
      { pos: view.pos, yaw: view.yaw, pitch: STRAIGHT_DOWN_PITCH_RAD },
      assistReach,
    );
    if (steep.hit && Number.isFinite(steep.distM) && steep.distM <= assistReach + 1e-4) {
      return { hit: steep, usedAssist: true };
    }
  }

  return { hit: direct, usedAssist: false };
}

/** Builds the concrete `VolumeBrushOp` matching `applyDigAtView` for a resolved `DigRayHit`. */
export function buildToolBrushOpForHit(
  tool: Readonly<DigBrushTool>,
  hit: DigRayHit,
): VolumeBrushOp {
  if (tool.kind === 'dig') {
    return { kind: 'dig', centre: hit.digAnchor, radiusM: tool.radiusM, strength: tool.strength };
  }
  if (tool.kind === 'fill') {
    return {
      kind: 'fill',
      centre: hit.placeAnchor,
      radiusM: tool.radiusM,
      strength: tool.strength,
      material: tool.fillMaterial,
    };
  }
  if (tool.kind === 'flatten') {
    return {
      kind: 'flatten',
      centre: hit.pos,
      radiusM: tool.radiusM,
      strength: tool.strength,
      targetHM: hit.pos.h,
    };
  }
  return { kind: 'smooth', centre: hit.pos, radiusM: tool.radiusM, strength: tool.strength };
}

const colOriginScratch: [number, number] = [0, 0];

/**
 * Samples the 4 corners and center of chunk column `(cs, cu)` to determine the inclusive vertical
 * `ch` slice range `[minCh, maxCh]` crossed by the base terrain surface. Ensures sloped terrain
 * inside a cutout column never leaves an unsynced vertical chunk slice missing in `DiggingPass`.
 */
export function surfaceChRangeForColumn(
  ctx: RingContext,
  cs: number,
  cu: number,
): readonly [number, number] | null {
  chunkOriginS(cs, colOriginScratch);
  const ts0 = colOriginScratch[0];
  const s0 = colOriginScratch[1];
  const u0 = cu * VOLUME_CHUNK_SPAN_M;
  const span = VOLUME_CHUNK_SPAN_M;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  const offsets: readonly (readonly [number, number])[] = [
    [0, 0],
    [span, 0],
    [0, span],
    [span, span],
    [span * 0.5, span * 0.5],
  ];
  for (let i = 0; i < offsets.length; i++) {
    const pair = offsets[i] as readonly [number, number];
    const h = heightAt(ctx, ts0, s0 + pair[0], u0 + pair[1]);
    if (!Number.isFinite(h)) continue;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  if (!Number.isFinite(minH) || !Number.isFinite(maxH)) return null;
  const minCh = Math.floor((minH - 1) / span);
  const maxCh = Math.floor((maxH + 1) / span);
  // Clamp runaway pathological slopes to a modest vertical band around the column surface.
  if (maxCh - minCh > 6) return [minCh, minCh + 6];
  return [minCh, maxCh];
}

/** Collects missing vertical companion chunk keys for every surface-active `(cs, cu)` column. */
export function collectCompanionColumnChunks(
  ctx: RingContext,
  columns: ReadonlyMap<string, { readonly cs: number; readonly cu: number }>,
  alreadySeen: ReadonlySet<string>,
): VolumeChunkKey[] {
  const extra: VolumeChunkKey[] = [];
  for (const col of columns.values()) {
    const range = surfaceChRangeForColumn(ctx, col.cs, col.cu);
    if (!range) continue;
    for (let ch = range[0]; ch <= range[1]; ch++) {
      const id = `${col.cs}:${col.cu}:${ch}`;
      if (!alreadySeen.has(id)) {
        extra.push({ cs: col.cs, cu: col.cu, ch });
      }
    }
  }
  return extra;
}

const syncOriginScratch: [number, number] = [0, 0];

/**
 * Builds the `DiggingPass` upsert & removal batch for `dirtyChunks`:
 * - Omits 0-triangle all-solid/all-air ghost neighbors so they never punch empty terrain cutouts.
 * - Syncs companion vertical surface slices for sloped cutout columns and prunes them on undo.
 */
export function extractDirtyChunkSyncBatch(
  ctx: RingContext,
  store: VolumeStore,
  dirtyChunks: readonly VolumeChunkKey[],
  paddedScratchIn: PaddedChunkField | undefined,
  syncedColumnCompanions: Map<string, Set<string>>,
): {
  readonly upserts: DiggingDensityChunkPayload[];
  readonly removals: string[];
  readonly paddedScratch: PaddedChunkField | undefined;
} {
  let paddedScratch = paddedScratchIn;
  const seen = new Set<string>();
  const upserts: DiggingDensityChunkPayload[] = [];
  const removals: string[] = [];
  const surfaceColumns = new Map<string, { readonly cs: number; readonly cu: number }>();
  const removedColumns = new Set<string>();

  const pushUpsert = (keyStr: string, field: PaddedChunkField): void => {
    chunkOriginS(field.key.cs, syncOriginScratch);
    upserts.push({
      key: keyStr,
      origin: {
        ts0: syncOriginScratch[0],
        s: syncOriginScratch[1],
        u: field.key.cu * VOLUME_CHUNK_SPAN_M,
        h: field.key.ch * VOLUME_CHUNK_SPAN_M,
      },
      size: field.size,
      pad: VOLUME_PAD,
      voxelSizeM: VOLUME_VOXEL_M,
      positiveIsSolid: true,
      foundationMaterialId: ctx.materialIds.foundation,
      sdf: field.sdf.slice(),
      material: field.material.slice(),
    });
  };

  for (let i = 0; i < dirtyChunks.length; i++) {
    const k = dirtyChunks[i] as VolumeChunkKey;
    const keyStr = chunkKeyId(k.cs, k.cu, k.ch);
    if (seen.has(keyStr)) continue;
    seen.add(keyStr);

    paddedScratch = fillPaddedChunk(ctx, store, k, paddedScratch, {
      spanVoxels: VOLUME_CHUNK_VOXELS,
      lod: 0,
    });
    const colId = `${k.cs}:${k.cu}`;
    if (!paddedScratch.hasEdits) {
      removals.push(keyStr);
      removedColumns.add(colId);
      continue;
    }

    const inStore = store.getRecord(k.cs, k.cu, k.ch) !== undefined;
    const hasSurface = hasSdfSurfaceCrossing(paddedScratch.sdf);
    if (!hasSurface && !inStore) {
      removals.push(keyStr);
      continue;
    }
    pushUpsert(keyStr, paddedScratch);
    if (hasSurface) surfaceColumns.set(colId, { cs: k.cs, cu: k.cu });
  }

  const companions = collectCompanionColumnChunks(ctx, surfaceColumns, seen);
  for (let i = 0; i < companions.length; i++) {
    const ck = companions[i] as VolumeChunkKey;
    const keyStr = chunkKeyId(ck.cs, ck.cu, ck.ch);
    seen.add(keyStr);
    paddedScratch = fillPaddedChunk(ctx, store, ck, paddedScratch, {
      spanVoxels: VOLUME_CHUNK_VOXELS,
      lod: 0,
    });
    if (!hasSdfSurfaceCrossing(paddedScratch.sdf)) continue;
    pushUpsert(keyStr, paddedScratch);
    const colId = `${ck.cs}:${ck.cu}`;
    let tracked = syncedColumnCompanions.get(colId);
    if (!tracked) {
      tracked = new Set<string>();
      syncedColumnCompanions.set(colId, tracked);
    }
    tracked.add(keyStr);
  }

  if (removedColumns.size > 0 && syncedColumnCompanions.size > 0) {
    const editedCols = new Set<string>();
    const edited = store.listEditedChunks();
    for (let i = 0; i < edited.length; i++) {
      const e = edited[i] as VolumeChunkKey;
      editedCols.add(`${e.cs}:${e.cu}`);
    }
    for (const colId of removedColumns) {
      if (editedCols.has(colId)) continue;
      const tracked = syncedColumnCompanions.get(colId);
      if (!tracked) continue;
      for (const ckKey of tracked) {
        if (!seen.has(ckKey)) removals.push(ckKey);
      }
      syncedColumnCompanions.delete(colId);
    }
  }

  return { upserts, removals, paddedScratch };
}
