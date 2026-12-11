// Deterministic placement of reachable repair sites across transit hubs, rim installations,
// natural caves/starwells, foundation vaults, and dry surface fallbacks (#4934).
import {
  floorMod,
  fromAbsS,
  type RingFaultAccess,
  type RingFaultSite,
  type RingFaultSpan,
  type RingPos,
} from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import { queryNearbyCaveEntrances } from '../caves/entrances.ts';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import { caveSampleInto } from '../caves/sdf.ts';
import { createCaveSample } from '../caves/types.ts';
import { type RingContext, SEA_LEVEL_M } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import {
  getTransitLayout,
  materializeStation,
  ringPosAbsS,
  transitSegmentState,
} from '../transit/lattice.ts';
import {
  isTransitPosInOneillOptionBWindow,
  isTransitRingPosInOneillOptionBWindow,
  snapTransitAbsSToOneillLandStrip,
} from '../transit/option-b.ts';
import { FOUNDATION_SHELL_MARGIN_M, foundationHeightAt } from '../volume/foundation.ts';
import { sampleSurfaceSlope } from './reachability.ts';

const MAX_STANDABLE_SLOPE = 0.55;
const MAX_DIG_COVER_M = 330;
const CAVE_STEP_M = 3.5;

const scratchCave = createCaveSample();

export interface PlacedSite {
  readonly site: RingFaultSite;
  readonly accessNote: string;
}

export interface PlacedTransitCorridor {
  readonly span: RingFaultSpan;
  readonly site: RingFaultSite;
  readonly accessNote: string;
  readonly edgeKey: string;
}

function snapSafeAbsS(ctx: RingContext, rawAbsS: number): number {
  const circ = ctx.spec.circumferenceM;
  let absS = floorMod(rawAbsS, circ);
  if (isTransitPosInOneillOptionBWindow(ctx.spec, absS)) {
    absS = snapTransitAbsSToOneillLandStrip(ctx.spec, absS);
  }
  return floorMod(absS, circ);
}

function isWindowPos(ctx: RingContext, pos: RingPos): boolean {
  if (isCavePosInOneillWindow(ctx.spec, pos.ts0, pos.s)) return true;
  return isTransitRingPosInOneillOptionBWindow(ctx.spec, pos);
}

function findSafeDrySurface(
  ctx: RingContext,
  targetAbsS: number,
  targetU: number,
  maxCoverM: number | null,
): { readonly pos: RingPos; readonly groundH: number; readonly foundH: number } | null {
  const circ = ctx.spec.circumferenceM;
  const maxU = ctx.halfWidthM * 0.9;
  const stepS = clamp(circ * 0.002, 256, 20_000);
  const stepU = clamp(ctx.spec.widthM * 0.06, 256, 12_000);

  // Bounded deterministic 25-point spiral around (targetAbsS, targetU).
  const offsets: readonly (readonly [number, number])[] = [
    [0, 0],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
    [2, 0],
    [-2, 0],
    [0, 2],
    [0, -2],
    [3, 1],
    [-3, -1],
    [4, 0],
    [-4, 0],
    [0, 3],
    [0, -3],
    [6, 2],
    [-6, -2],
    [8, -1],
    [-8, 1],
    [12, 0],
    [-12, 0],
  ];

  for (let i = 0; i < offsets.length; i++) {
    const off = offsets[i];
    if (!off) continue;
    const absS = snapSafeAbsS(ctx, targetAbsS + off[0] * stepS);
    const u = clamp(targetU + off[1] * stepU, -maxU, maxU);
    const base = fromAbsS(absS, circ, u, 0);
    if (isWindowPos(ctx, base)) continue;
    const surf = sampleSurfaceSlope(ctx, base.ts0, base.s, base.u);
    if (!Number.isFinite(surf.h) || surf.h < SEA_LEVEL_M + 0.5) continue;
    if (surf.slope > MAX_STANDABLE_SLOPE) continue;
    const foundH = foundationHeightAt(ctx, base.ts0, base.s, base.u);
    if (!Number.isFinite(foundH)) continue;
    if (maxCoverM !== null) {
      const cover = surf.h - foundH;
      if (cover < 2 || cover > maxCoverM) continue;
    }
    return {
      pos: { ts0: base.ts0, s: base.s, u: base.u, h: surf.h },
      groundH: surf.h,
      foundH,
    };
  }
  return null;
}

function tryPlaceCaveSite(
  ctx: RingContext,
  targetAbsS: number,
  targetU: number,
  radiusM: number,
  preferStarwell: boolean,
  usedAnchors: Set<string>,
): PlacedSite | null {
  const circ = ctx.spec.circumferenceM;
  const maxU = ctx.halfWidthM * 0.85;
  const searchRadiusM = clamp(circ * 0.04, 1_500, 12_000);
  const probeStepS = clamp(circ * 0.008, 1_024, 16_000);
  const probeOffsets: readonly (readonly [number, number])[] = [
    [0, 0],
    [1, 0],
    [-1, 0],
    [2, 0.35],
    [-2, -0.35],
  ];

  for (let p = 0; p < probeOffsets.length; p++) {
    const po = probeOffsets[p];
    if (!po) continue;
    const absS = snapSafeAbsS(ctx, targetAbsS + po[0] * probeStepS);
    const u = clamp(targetU + po[1] * maxU * 0.35, -maxU, maxU);
    const probePos = fromAbsS(absS, circ, u, 0);
    const nearby = queryNearbyCaveEntrances(ctx, probePos, searchRadiusM);

    // Try starwells first when foundation access is desired, then any dry open entrance.
    for (let pass = 0; pass < (preferStarwell ? 2 : 1); pass++) {
      for (let i = 0; i < nearby.length; i++) {
        const hit = nearby[i];
        if (!hit) continue;
        const ent = hit.entrance;
        if (preferStarwell && pass === 0 && ent.kind !== 'starwell') continue;
        const anchorKey = `cave:${ent.id}`;
        if (usedAnchors.has(anchorKey)) continue;
        if (ent.topHM < SEA_LEVEL_M + 0.5) continue;
        if (isWindowPos(ctx, ent.pos)) continue;

        const groundH = heightAt(ctx, ent.pos.ts0, ent.pos.s, ent.pos.u);
        const foundH = foundationHeightAt(ctx, ent.pos.ts0, ent.pos.s, ent.pos.u);
        if (!Number.isFinite(groundH) || !Number.isFinite(foundH)) continue;

        const minDryH = Math.max(
          ent.bottomHM + 1.5,
          foundH + FOUNDATION_SHELL_MARGIN_M + 0.5,
          SEA_LEVEL_M + 1.0,
        );
        const topCarveH = Math.min(ent.topHM - 0.5, groundH - 0.5);
        if (minDryH > topCarveH) continue;

        // Verify continuous dry carved air from topCarveH down to minDryH.
        const drop = topCarveH - minDryH;
        const steps = Math.max(1, Math.ceil(drop / CAVE_STEP_M));
        let ok = true;
        for (let k = 0; k <= steps; k++) {
          const frac = k / steps;
          const h = topCarveH - drop * frac;
          caveSampleInto(ctx, ent.pos.ts0, ent.pos.s, ent.pos.u, h, groundH, foundH, scratchCave);
          if (!(scratchCave.carveM > 0) || (k === steps && scratchCave.flooded)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;

        usedAnchors.add(anchorKey);
        const access: RingFaultAccess =
          preferStarwell && ent.kind === 'starwell' ? 'foundation' : 'cave';
        return {
          site: {
            pos: { ts0: ent.pos.ts0, s: ent.pos.s, u: ent.pos.u, h: minDryH },
            access,
            radiusM,
          },
          accessNote:
            access === 'foundation'
              ? `Foundation vault via ${ent.kind} shaft (${Math.round(drop)} m descent)`
              : `Subterranean relay inside ${ent.kind} (${ent.theme}, ${Math.round(drop)} m descent)`,
        };
      }
    }
  }
  return null;
}

function tryPlaceFoundationSite(
  ctx: RingContext,
  targetAbsS: number,
  targetU: number,
  radiusM: number,
  usedAnchors: Set<string>,
): PlacedSite | null {
  // First prefer a natural starwell shaft descending cleanly to the foundation.
  const starwell = tryPlaceCaveSite(ctx, targetAbsS, targetU, radiusM, true, usedAnchors);
  if (starwell && starwell.site.access === 'foundation') return starwell;

  // Otherwise find dry standable plain/basin ground with diggable cover (<= 330 m) down to foundation.
  const dry = findSafeDrySurface(ctx, targetAbsS, targetU, MAX_DIG_COVER_M);
  if (dry) {
    const siteH = Math.min(dry.groundH - 0.5, dry.foundH + 1.5);
    const coverM = Math.max(0, dry.groundH - siteH);
    return {
      site: {
        pos: { ts0: dry.pos.ts0, s: dry.pos.s, u: dry.pos.u, h: siteH },
        access: 'foundation',
        radiusM,
      },
      accessNote: `Foundation junction (${Math.round(coverM)} m dig cover beneath dry plain)`,
    };
  }
  return null;
}

function tryPlaceRimSite(
  ctx: RingContext,
  targetAbsS: number,
  rimSign: 1 | -1,
  radiusM: number,
  usedAnchors: Set<string>,
): PlacedSite | null {
  if (ctx.spec.ends === 'caps' || !(ctx.spec.rimWallHeightM > 0)) return null;
  const layout = getTransitLayout(ctx);

  // Prefer a genuine rim-terminal station when the ring has rim express lines.
  if (layout.hasRimLines && layout.rowCount >= 2) {
    const rowIdx = rimSign > 0 ? layout.rowCount - 1 : 0;
    const baseCol = floorMod(Math.round(targetAbsS / layout.cellSpanS), layout.cellsS);
    const maxScan = Math.min(layout.cellsS, 12);
    for (let step = 0; step < maxScan; step++) {
      const delta = step === 0 ? 0 : step % 2 === 1 ? Math.ceil(step / 2) : -Math.ceil(step / 2);
      const col = floorMod(baseCol + delta, layout.cellsS);
      const st = materializeStation(ctx, layout, col, rowIdx);
      if (st.kind !== 'rim-terminal') continue;
      if (usedAnchors.has(st.id)) continue;
      if (isWindowPos(ctx, st.surfacePos)) continue;
      const foundH = foundationHeightAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
      if (st.surfacePos.h < foundH - 0.01) continue;
      usedAnchors.add(st.id);
      return {
        site: { pos: st.surfacePos, access: 'rim', radiusM },
        accessNote: `Rim-wall installation at ${st.id} (${rimSign > 0 ? 'north' : 'south'} rim terminal)`,
      };
    }
  }

  // Fallback on open rings without rim express terminals: dry inner rim apron.
  const rimInset = clamp(ctx.spec.widthM * 0.08, 256, 6_000);
  const targetU = rimSign * Math.max(0, ctx.halfWidthM - rimInset);
  const dry = findSafeDrySurface(ctx, targetAbsS, targetU, null);
  if (dry) {
    return {
      site: { pos: dry.pos, access: 'rim', radiusM },
      accessNote: `Rim-wall apron installation (${rimSign > 0 ? 'north' : 'south'} rim terrace)`,
    };
  }
  return null;
}

function tryPlaceTransitStationSite(
  ctx: RingContext,
  targetAbsS: number,
  radiusM: number,
  usedAnchors: Set<string>,
): PlacedSite | null {
  const layout = getTransitLayout(ctx);
  const baseCol = floorMod(Math.round(targetAbsS / layout.cellSpanS), layout.cellsS);
  const maxScan = Math.min(layout.cellsS, 16);

  for (let step = 0; step < maxScan; step++) {
    const delta = step === 0 ? 0 : step % 2 === 1 ? Math.ceil(step / 2) : -Math.ceil(step / 2);
    const col = floorMod(baseCol + delta, layout.cellsS);
    for (let r = 0; r < layout.rowCount; r++) {
      const st = materializeStation(ctx, layout, col, r);
      if (!st.accessibleFromSurface) continue;
      if (usedAnchors.has(st.id)) continue;
      if (isWindowPos(ctx, st.surfacePos)) continue;
      const foundH = foundationHeightAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
      if (st.surfacePos.h < foundH - 0.01) continue;
      usedAnchors.add(st.id);
      return {
        site: { pos: st.surfacePos, access: 'transit', radiusM },
        accessNote: `Transit relay bay at ${st.id} (${st.kind})`,
      };
    }
  }
  return null;
}

function placeSurfaceFallback(
  ctx: RingContext,
  targetAbsS: number,
  targetU: number,
  radiusM: number,
): PlacedSite {
  const dry = findSafeDrySurface(ctx, targetAbsS, targetU, null);
  if (dry) {
    return {
      site: { pos: dry.pos, access: 'surface', radiusM },
      accessNote: 'Surface access housing on dry terrain',
    };
  }
  // Pure waterworld fallback: elevated above-sea service pylon outside Option B glass strips.
  const circ = ctx.spec.circumferenceM;
  const absS = snapSafeAbsS(ctx, targetAbsS);
  const u = clamp(targetU, -ctx.halfWidthM * 0.8, ctx.halfWidthM * 0.8);
  const base = fromAbsS(absS, circ, u, 0);
  const groundH = heightAt(ctx, base.ts0, base.s, base.u);
  const foundH = foundationHeightAt(ctx, base.ts0, base.s, base.u);
  const pylonH = Math.max(
    SEA_LEVEL_M + 2,
    Number.isFinite(groundH) ? groundH + 1 : SEA_LEVEL_M + 2,
    Number.isFinite(foundH) ? foundH + 1.5 : SEA_LEVEL_M + 2,
  );
  return {
    site: {
      pos: { ts0: base.ts0, s: base.s, u: base.u, h: pylonH },
      access: 'surface',
      radiusM,
    },
    accessNote: 'Elevated sea-service pylon above ocean basin',
  };
}

/**
 * Places a reachable repair site near `targetNormS` with preference for `preferredAccess`,
 * falling through verified backup strategies so every ring geometry yields a reachable site.
 */
export function placeRepairSite(
  ctx: RingContext,
  targetNormS: number,
  preferredAccess: RingFaultAccess,
  radiusM: number,
  rng: Pcg32,
  usedAnchors: Set<string>,
): PlacedSite {
  const circ = ctx.spec.circumferenceM;
  const targetAbsS = snapSafeAbsS(ctx, targetNormS * circ);
  const targetU = (rng.nextFloat() * 2 - 1) * ctx.halfWidthM * 0.65;
  const rimSign: 1 | -1 = (rng.nextU32() & 1) === 0 ? 1 : -1;

  const order: RingFaultAccess[] =
    preferredAccess === 'rim'
      ? ['rim', 'foundation', 'cave', 'transit', 'surface']
      : preferredAccess === 'cave'
        ? ['cave', 'foundation', 'transit', 'rim', 'surface']
        : preferredAccess === 'foundation'
          ? ['foundation', 'cave', 'transit', 'rim', 'surface']
          : preferredAccess === 'transit'
            ? ['transit', 'foundation', 'cave', 'rim', 'surface']
            : ['surface', 'transit', 'foundation', 'cave', 'rim'];

  for (let i = 0; i < order.length; i++) {
    const mode = order[i];
    if (mode === 'rim') {
      const placed = tryPlaceRimSite(ctx, targetAbsS, rimSign, radiusM, usedAnchors);
      if (placed) return placed;
    } else if (mode === 'cave') {
      const placed = tryPlaceCaveSite(ctx, targetAbsS, targetU, radiusM, false, usedAnchors);
      if (placed) return placed;
    } else if (mode === 'foundation') {
      const placed = tryPlaceFoundationSite(ctx, targetAbsS, targetU, radiusM, usedAnchors);
      if (placed) return placed;
    } else if (mode === 'transit') {
      const placed = tryPlaceTransitStationSite(ctx, targetAbsS, radiusM, usedAnchors);
      if (placed) return placed;
    } else {
      return placeSurfaceFallback(ctx, targetAbsS, targetU, radiusM);
    }
  }
  return placeSurfaceFallback(ctx, targetAbsS, targetU, radiusM);
}

/**
 * Finds a real broken or degraded transit corridor near `targetNormS` and anchors the
 * `'transit-line'` repair site at an accessible station endpoint of that cut corridor.
 */
export function placeTransitLineFault(
  ctx: RingContext,
  targetNormS: number,
  radiusM: number,
  rng: Pcg32,
  usedAnchors: Set<string>,
  usedEdges: Set<string>,
): PlacedTransitCorridor {
  const circ = ctx.spec.circumferenceM;
  const layout = getTransitLayout(ctx);
  const baseCol = floorMod(Math.round(targetNormS * layout.cellsS), layout.cellsS);
  const maxScan = Math.min(layout.cellsS, 24);
  const rowStart = layout.rowCount > 0 ? rng.nextU32() % layout.rowCount : 0;

  // Pass 0: broken segment with accessible endpoint; Pass 1: degraded; Pass 2: any unused edge.
  for (let pass = 0; pass < 3; pass++) {
    for (let step = 0; step < maxScan; step++) {
      const delta = step === 0 ? 0 : step % 2 === 1 ? Math.ceil(step / 2) : -Math.ceil(step / 2);
      const colA = floorMod(baseCol + delta, layout.cellsS);
      const colB = floorMod(colA + 1, layout.cellsS);
      for (let ri = 0; ri < layout.rowCount; ri++) {
        const r = (rowStart + ri) % layout.rowCount;
        const edgeKey = `${colA}:${r}->${colB}:${r}`;
        if (usedEdges.has(edgeKey)) continue;
        const segState = transitSegmentState(layout, colA, r, colB, r);
        if (pass === 0 && segState !== 'broken') continue;
        if (pass === 1 && segState !== 'degraded') continue;

        const stA = materializeStation(ctx, layout, colA, r);
        const stB = materializeStation(ctx, layout, colB, r);
        const endpoint =
          stA.accessibleFromSurface && !usedAnchors.has(stA.id) && !isWindowPos(ctx, stA.surfacePos)
            ? stA
            : stB.accessibleFromSurface &&
                !usedAnchors.has(stB.id) &&
                !isWindowPos(ctx, stB.surfacePos)
              ? stB
              : null;
        if (!endpoint) continue;

        const foundH = foundationHeightAt(
          ctx,
          endpoint.surfacePos.ts0,
          endpoint.surfacePos.s,
          endpoint.surfacePos.u,
        );
        if (endpoint.surfacePos.h < foundH - 0.01) continue;

        const sA = ringPosAbsS(stA.surfacePos, circ);
        const sB = ringPosAbsS(stB.surfacePos, circ);
        const spanM = floorMod(sB - sA, circ);
        const startNorm = floorMod(sA / circ, 1);
        const lengthNorm = clamp(spanM / circ, 1 / Math.max(layout.cellsS, 64), 0.25);

        usedEdges.add(edgeKey);
        usedAnchors.add(endpoint.id);
        return {
          span: { startNorm, lengthNorm },
          site: { pos: endpoint.surfacePos, access: 'transit', radiusM },
          accessNote: `Cut ${segState} transit corridor ${stA.id}–${stB.id}, serviced at ${endpoint.id}`,
          edgeKey,
        };
      }
    }
  }

  // Fallback when all nearby stations are buried/used: place a reachable site along the corridor.
  const placed = placeRepairSite(ctx, targetNormS, 'transit', radiusM, rng, usedAnchors);
  const startNorm = floorMod(targetNormS, 1);
  const lengthNorm = clamp(1 / Math.max(layout.cellsS, 16), 0.015, 0.12);
  return {
    span: { startNorm, lengthNorm },
    site: placed.site,
    accessNote: placed.accessNote,
    edgeKey: `fallback:${startNorm}`,
  };
}
