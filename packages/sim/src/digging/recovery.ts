// Carved-volume Walk-mode under-terrain safety & recovery (`#5785`).
// Prevents a walking capsule from falling beneath the solid foundation shell or remaining
// buried inside solid terrain after excavation, low-roof fills, or undo, while keeping
// open-air dug pits, deep shafts, and roofed tunnels completely unrestricted.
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
  type VolumeSample,
  type VolumeStore,
} from '@arcward/worldgen';
import { CAPSULE_RADIUS_M, EYE_HEIGHT_M } from '../player/capsule.ts';
import type { WalkUnderTerrainRecovery } from '../player/safety.ts';
import { columnRangeTouchesEditedVolume } from './aabb.ts';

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

/**
 * Builds a zero-allocation `WalkUnderTerrainRecovery` callback bound to `(ctx, store, volumeGround)`.
 */
export function createDigWalkRecovery(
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
    // Coarse 3D AABB early-skip: if walking on/above untouched ground strictly outside the edited
    // vertical span in this column, neither below-foundation nor solid-burial can occur.
    if (
      Number.isFinite(baseH) &&
      footH >= baseH - WALK_FOUNDATION_FLOOR_EPS_M &&
      !columnRangeTouchesEditedVolume(
        ctx,
        store,
        ts0,
        s,
        u,
        footH + CAPSULE_RADIUS_M - 0.5,
        footH + EYE_HEIGHT_M + 0.5,
        1.0,
      )
    ) {
      return null;
    }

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
