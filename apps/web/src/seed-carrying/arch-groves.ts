// Planted groves on the arch (task render-planted-groves-world, #5133, design 56; decision
// 2026-12-11-groves-mark-the-arch, accepted: a full-grown grove marks its own overview texel,
// not to scale, so it can be found on the arch).
// Runs in the render worker, where the worldgen link holds the overview bands. The base bands
// are never changed (they are cached and written to OPFS): initial band uploads apply active
// grove texels to a copy, while subsequent grove changes diff against the previously applied
// patches so the overview passes can patch only the changed texels (#5202, #5279).
import type { OverviewData, Planting } from '@arcward/core';
import { type GroveOverviewPatch, groveOverviewPatches, type RingContext } from '@arcward/worldgen';

/** Minimal RGB texel patch matching `OverviewTexelPatch` (`@arcward/render`, #5202). */
export interface ArchGroveTexelPatch {
  readonly x: number;
  readonly y: number;
  readonly rgb: readonly [number, number, number];
}

/**
 * Compute the overview texel patches planted groves apply to `band` at ring time `timeS`.
 * Pure: never mutates `band`.
 */
export function archGrovePatches(
  ctx: RingContext,
  band: OverviewData,
  plantings: readonly Planting[],
  timeS: number,
): GroveOverviewPatch[] {
  if (plantings.length === 0) return [];
  return groveOverviewPatches(ctx, band, plantings, timeS);
}

/**
 * Index `patches` by full-overview texel id (`y * width + x`), or `null` when empty.
 */
export function indexArchGrovePatches(
  width: number,
  patches: readonly GroveOverviewPatch[],
): Map<number, GroveOverviewPatch> | null {
  if (patches.length === 0) return null;
  const map = new Map<number, GroveOverviewPatch>();
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (!p) continue;
    map.set(p.y * width + p.x, p);
  }
  return map;
}

/**
 * Return `band` with `patches` applied in a copy of `band.albedo`, or `band` itself when
 * `patches` is empty. Never mutates `band`.
 */
export function applyArchGrovePatches(
  band: OverviewData,
  patches: readonly GroveOverviewPatch[],
): OverviewData {
  if (patches.length === 0) return band;
  const albedo = band.albedo.slice();
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i];
    if (!p) continue;
    albedo[p.offset] = p.rgb[0];
    albedo[p.offset + 1] = p.rgb[1];
    albedo[p.offset + 2] = p.rgb[2];
  }
  return { ...band, albedo };
}

/**
 * `band` with the texels planted groves change at ring time `timeS` patched in, or `band`
 * itself when no grove changes any texel of it. Never changes `band`.
 */
export function withArchGroves(
  ctx: RingContext,
  band: OverviewData,
  plantings: readonly Planting[],
  timeS: number,
): OverviewData {
  return applyArchGrovePatches(band, archGrovePatches(ctx, band, plantings, timeS));
}

/**
 * Diff previously applied grove patches on a band against `next`, returning only the minimal
 * RGB texel writes needed to transition the overview texture from `prev` to `next`:
 * - added or colour-changed texels write `next.rgb`,
 * - removed texels write `prev.before` (restoring the underlying band colour),
 * - unchanged texels emit nothing.
 * Also returns the indexed map for `next` (or `null` when empty) to store as the next `prev`.
 */
export function diffArchGrovePatches(
  width: number,
  prev: ReadonlyMap<number, GroveOverviewPatch> | undefined,
  next: readonly GroveOverviewPatch[],
): {
  readonly delta: ArchGroveTexelPatch[];
  readonly nextMap: Map<number, GroveOverviewPatch> | null;
} {
  const delta: ArchGroveTexelPatch[] = [];
  let nextMap: Map<number, GroveOverviewPatch> | null = null;
  if (next.length > 0) {
    nextMap = new Map<number, GroveOverviewPatch>();
    for (let i = 0; i < next.length; i++) {
      const p = next[i];
      if (!p) continue;
      const k = p.y * width + p.x;
      nextMap.set(k, p);
      const old = prev?.get(k);
      if (!old || old.rgb[0] !== p.rgb[0] || old.rgb[1] !== p.rgb[1] || old.rgb[2] !== p.rgb[2]) {
        delta.push({ x: p.x, y: p.y, rgb: p.rgb });
      }
    }
  }
  if (prev) {
    for (const [k, old] of prev) {
      if (!nextMap?.has(k)) {
        delta.push({ x: old.x, y: old.y, rgb: old.before });
      }
    }
  }
  return { delta, nextMap };
}
