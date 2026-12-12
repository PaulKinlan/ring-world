// Notable underside hull features for survey & field-guide discovery (docs/tasks/worldgen-hull.md,
// docs/design/60-the-hull-walk.md HU2). Strictly deterministic per sector and seamless across s = 0.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import type { RingContext } from '../context/ring-context.ts';
import {
  evalPatchBayCell,
  evalRadiatorCell,
  evalScarCell,
  evalSpillPipeCell,
  makeHullPos,
  type PatchBayCellSpec,
  type RadiatorCellSpec,
  type ScarCellSpec,
  type SpillPipeCellSpec,
} from './cells.ts';
import { hullHatches, resolveHullSectorBounds } from './hatches.ts';
import { hullSurfaceInto } from './surface.ts';
import {
  createHullSurfaceSample,
  getHullContext,
  HULL_MAX_SECTOR_FEATURES,
  HULL_PATCH_CELL_M,
  HULL_RADIATOR_CELL_M,
  HULL_RIM_ROOT_START_FRAC,
  HULL_SCAR_CELL_M,
  HULL_SPILL_CELL_M,
  type HullFeature,
  type HullSector,
  hashHullCell2,
  isValidHullContext,
  normaliseHullTS,
} from './types.ts';

const scratchSurface = createHullSurfaceSample();
const scratchNorm: [number, number, number] = [0, 0, 0];
const featScarScratch: ScarCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  radiusM: 0,
  depthM: 0,
  rimM: 0,
  seed: 0,
};
const featRadScratch: RadiatorCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  halfSM: 0,
  halfUM: 0,
  heat: 0,
  seed: 0,
};
const featSpillScratch: SpillPipeCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  radiusM: 0,
  rimHeightM: 0,
  seed: 0,
};
const featPatchScratch: PatchBayCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  halfSM: 0,
  halfUM: 0,
  liftM: 0,
  seed: 0,
};
/** Maximum cell probes per axis inside one sector so giant rings (`orbital`/`great`) stay O(1). */
const MAX_FEATURE_PROBES_PER_AXIS = 8;

function inSectorBounds(
  absS: number,
  u: number,
  bounds: {
    readonly sStart: number;
    readonly sEnd: number;
    readonly uStart: number;
    readonly uEnd: number;
  },
): boolean {
  return absS >= bounds.sStart && absS < bounds.sEnd && u >= bounds.uStart && u <= bounds.uEnd;
}

/** Computes a bounded integer stride so `[lo..hi]` executes at most `MAX_FEATURE_PROBES_PER_AXIS` probes. */
function boundedStride(lo: number, hi: number): number {
  const span = hi - lo + 1;
  if (span <= MAX_FEATURE_PROBES_PER_AXIS) return 1;
  return Math.max(1, Math.ceil(span / MAX_FEATURE_PROBES_PER_AXIS));
}

/**
 * Returns deterministic notable underside hull features inside `sector` for survey & field guide:
 * hatches, impact scars, thermal radiator fields, rim-wall buttress roots, sea spill-pipe vents,
 * and major bolted patch bays. Sorted by descending `salience` then `id`, capped at `24` per sector.
 */
export function hullFeaturesInSector(ctx: RingContext, sector: HullSector): readonly HullFeature[] {
  if (!isValidHullContext(ctx)) return [];
  const boundsList = resolveHullSectorBounds(ctx, sector);
  if (boundsList.length === 0) return [];

  const hctx = getHullContext(ctx);
  const C = ctx.spec.circumferenceM;
  const out: HullFeature[] = [];
  const seen = new Set<string>();

  // 1. Undercroft airlock hatches (highest survey salience).
  const hatches = hullHatches(ctx, sector);
  for (let i = 0; i < hatches.length; i++) {
    const h = hatches[i];
    if (!h || seen.has(h.id)) continue;
    seen.add(h.id);
    out.push({
      id: h.id,
      kind: 'hatch',
      pos: h.pos,
      radiusM: h.radiusM,
      reliefM: -0.45,
      salience: 1.0,
      nameSeed: h.seed,
      sectorI: h.sectorI,
      sectorJ: h.sectorJ,
    });
  }

  for (let b = 0; b < boundsList.length; b++) {
    const bounds = boundsList[b];
    if (!bounds) continue;

    // 2. Meteorite impact scars (bounded O(1) strided scan across sector).
    const scCellS = C / hctx.scarPeriodS;
    const scXMin = Math.floor(bounds.sStart / scCellS);
    const scXMax = Math.floor(Math.max(bounds.sStart, bounds.sEnd - 1e-6) / scCellS);
    const scUMin = Math.floor(bounds.uStart / HULL_SCAR_CELL_M);
    const scUMax = Math.floor(Math.max(bounds.uStart, bounds.uEnd - 1e-6) / HULL_SCAR_CELL_M);
    const scStepX = boundedStride(scXMin, scXMax);
    const scStepU = boundedStride(scUMin, scUMax);
    for (let cx = scXMin; cx <= scXMax; cx += scStepX) {
      for (let cu = scUMin; cu <= scUMax; cu += scStepU) {
        const scar = evalScarCell(ctx, hctx, cx, cu, featScarScratch);
        if (!scar) continue;
        const absS = scar.centerSNorm * C;
        if (!inSectorBounds(absS, scar.centerU, bounds)) continue;
        const id = `hs:${scar.cx}:${scar.cu}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const pos0 = makeHullPos(ctx, scar.centerSNorm, scar.centerU, 0);
        hullSurfaceInto(ctx, pos0, 'fine', scratchSurface);
        out.push({
          id,
          kind: 'impact-scar',
          pos: { ts0: pos0.ts0, s: pos0.s, u: pos0.u, h: scratchSurface.heightM },
          radiusM: scar.radiusM,
          reliefM: -scar.depthM,
          salience: clamp(0.65 + (scar.radiusM / 160) * 0.3, 0.65, 0.95),
          nameSeed: scar.seed & 0x7fff_ffff || 1,
          sectorI: bounds.i,
          sectorJ: bounds.j,
        });
      }
    }

    // 3. Thermal radiator fields (bounded O(1) strided scan across sector).
    const rdCellS = C / hctx.radiatorPeriodS;
    const rdXMin = Math.floor(bounds.sStart / rdCellS);
    const rdXMax = Math.floor(Math.max(bounds.sStart, bounds.sEnd - 1e-6) / rdCellS);
    const rdUMin = Math.floor(bounds.uStart / HULL_RADIATOR_CELL_M);
    const rdUMax = Math.floor(Math.max(bounds.uStart, bounds.uEnd - 1e-6) / HULL_RADIATOR_CELL_M);
    const rdStepX = boundedStride(rdXMin, rdXMax);
    const rdStepU = boundedStride(rdUMin, rdUMax);
    for (let cx = rdXMin; cx <= rdXMax; cx += rdStepX) {
      for (let cu = rdUMin; cu <= rdUMax; cu += rdStepU) {
        const rad = evalRadiatorCell(ctx, hctx, cx, cu, featRadScratch);
        if (!rad) continue;
        const absS = rad.centerSNorm * C;
        if (!inSectorBounds(absS, rad.centerU, bounds)) continue;
        const id = `hr:${rad.cx}:${rad.cu}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const pos0 = makeHullPos(ctx, rad.centerSNorm, rad.centerU, 0);
        hullSurfaceInto(ctx, pos0, 'fine', scratchSurface);
        const radiusM = dsqrt(rad.halfSM * rad.halfSM + rad.halfUM * rad.halfUM);
        out.push({
          id,
          kind: 'radiator-field',
          pos: { ts0: pos0.ts0, s: pos0.s, u: pos0.u, h: scratchSurface.heightM },
          radiusM,
          reliefM: 0.8,
          salience: clamp(0.6 + rad.heat * 0.28, 0.6, 0.88),
          nameSeed: rad.seed & 0x7fff_ffff || 1,
          sectorI: bounds.i,
          sectorJ: bounds.j,
        });
      }
    }

    // 4. Sea spill-pipe manifolds (only beneath interior seas; bounded O(1) strided scan).
    const spCellS = C / hctx.spillPeriodS;
    const spXMin = Math.floor(bounds.sStart / spCellS);
    const spXMax = Math.floor(Math.max(bounds.sStart, bounds.sEnd - 1e-6) / spCellS);
    const spUMin = Math.floor(bounds.uStart / HULL_SPILL_CELL_M);
    const spUMax = Math.floor(Math.max(bounds.uStart, bounds.uEnd - 1e-6) / HULL_SPILL_CELL_M);
    const spStepX = boundedStride(spXMin, spXMax);
    const spStepU = boundedStride(spUMin, spUMax);
    for (let cx = spXMin; cx <= spXMax; cx += spStepX) {
      for (let cu = spUMin; cu <= spUMax; cu += spStepU) {
        const spill = evalSpillPipeCell(ctx, hctx, cx, cu, featSpillScratch);
        if (!spill) continue;
        const absS = spill.centerSNorm * C;
        if (!inSectorBounds(absS, spill.centerU, bounds)) continue;
        const id = `hp:${spill.cx}:${spill.cu}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const pos0 = makeHullPos(ctx, spill.centerSNorm, spill.centerU, 0);
        hullSurfaceInto(ctx, pos0, 'fine', scratchSurface);
        out.push({
          id,
          kind: 'spill-pipe',
          pos: { ts0: pos0.ts0, s: pos0.s, u: pos0.u, h: scratchSurface.heightM },
          radiusM: spill.radiusM,
          reliefM: spill.rimHeightM,
          salience: 0.78,
          nameSeed: spill.seed & 0x7fff_ffff || 1,
          sectorI: bounds.i,
          sectorJ: bounds.j,
        });
      }
    }

    // 5. Rim-wall buttress roots when this sector touches either rim band.
    const rimThresholdU = ctx.halfWidthM * HULL_RIM_ROOT_START_FRAC;
    const rimSides: number[] = [];
    if (bounds.uEnd >= rimThresholdU) rimSides.push(1);
    if (bounds.uStart <= -rimThresholdU) rimSides.push(-1);
    for (let sIdx = 0; sIdx < rimSides.length; sIdx++) {
      const sign = rimSides[sIdx] as number;
      const uRoot = sign * clamp(ctx.halfWidthM * 0.93, rimThresholdU + 1, ctx.halfWidthM - 4);
      const midAbsS = 0.5 * (bounds.sStart + bounds.sEnd);
      const sNorm = floorMod(midAbsS / C, 1);
      const pos0 = makeHullPos(ctx, sNorm, uRoot, 0);
      if (isCavePosInOneillWindow(ctx.spec, pos0.ts0, pos0.s, 0.015)) continue;
      const id = `hroot:${bounds.i}:${bounds.j}:${sign > 0 ? 'p' : 'm'}`;
      if (seen.has(id)) continue;
      seen.add(id);
      hullSurfaceInto(ctx, pos0, 'fine', scratchSurface);
      out.push({
        id,
        kind: 'rim-root',
        pos: { ts0: pos0.ts0, s: pos0.s, u: pos0.u, h: scratchSurface.heightM },
        radiusM: 64,
        reliefM: scratchSurface.reliefM,
        salience: 0.74,
        nameSeed:
          hashHullCell2(hctx.ribSeed, bounds.i, bounds.j * 2 + (sign > 0 ? 1 : 0), 0xee) &
            0x7fff_ffff || 1,
        sectorI: bounds.i,
        sectorJ: bounds.j,
      });
    }

    // 6. Largest bolted patch bay in this sector (bounded O(1) strided scan).
    const ptCellS = C / hctx.patchPeriodS;
    const ptXMin = Math.floor(bounds.sStart / ptCellS);
    const ptXMax = Math.floor(Math.max(bounds.sStart, bounds.sEnd - 1e-6) / ptCellS);
    const ptUMin = Math.floor(bounds.uStart / HULL_PATCH_CELL_M);
    const ptUMax = Math.floor(Math.max(bounds.uStart, bounds.uEnd - 1e-6) / HULL_PATCH_CELL_M);
    const ptStepX = boundedStride(ptXMin, ptXMax);
    const ptStepU = boundedStride(ptUMin, ptUMax);
    let bestPatch: HullFeature | null = null;
    for (let cx = ptXMin; cx <= ptXMax; cx += ptStepX) {
      for (let cu = ptUMin; cu <= ptUMax; cu += ptStepU) {
        const patch = evalPatchBayCell(ctx, hctx, cx, cu, featPatchScratch);
        if (!patch) continue;
        const absS = patch.centerSNorm * C;
        if (!inSectorBounds(absS, patch.centerU, bounds)) continue;
        const r = dsqrt(patch.halfSM * patch.halfSM + patch.halfUM * patch.halfUM);
        if (bestPatch && r <= bestPatch.radiusM) continue;
        const pos0 = makeHullPos(ctx, patch.centerSNorm, patch.centerU, 0);
        hullSurfaceInto(ctx, pos0, 'fine', scratchSurface);
        bestPatch = {
          id: `hpatch:${patch.cx}:${patch.cu}`,
          kind: 'patch-bay',
          pos: { ts0: pos0.ts0, s: pos0.s, u: pos0.u, h: scratchSurface.heightM },
          radiusM: r,
          reliefM: patch.liftM,
          salience: clamp(0.45 + (r / 80) * 0.2, 0.45, 0.65),
          nameSeed: patch.seed & 0x7fff_ffff || 1,
          sectorI: bounds.i,
          sectorJ: bounds.j,
        };
      }
    }
    if (bestPatch && !seen.has(bestPatch.id)) {
      seen.add(bestPatch.id);
      out.push(bestPatch);
    }
  }

  out.sort((a, b) => {
    if (a.salience !== b.salience) return b.salience - a.salience;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // Preserve survey variety per sector (hatches, rim-roots, spill-pipes, scars, radiators, patches)
  // rather than letting dense scar/radiator bands crowd out rim-roots or spill-pipes.
  if (out.length > HULL_MAX_SECTOR_FEATURES) {
    const picked: HullFeature[] = [];
    const kindCounts = new Map<string, number>();
    const perKindSoftCap = 4;
    const deferred: HullFeature[] = [];
    for (let i = 0; i < out.length; i++) {
      const f = out[i] as HullFeature;
      const used = kindCounts.get(f.kind) ?? 0;
      if (f.kind === 'hatch' || used < perKindSoftCap) {
        picked.push(f);
        kindCounts.set(f.kind, used + 1);
      } else {
        deferred.push(f);
      }
    }
    for (let i = 0; i < deferred.length && picked.length < HULL_MAX_SECTOR_FEATURES; i++) {
      picked.push(deferred[i] as HullFeature);
    }
    picked.sort((a, b) => {
      if (a.salience !== b.salience) return b.salience - a.salience;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    if (picked.length > HULL_MAX_SECTOR_FEATURES) {
      picked.length = HULL_MAX_SECTOR_FEATURES;
    }
    return picked;
  }
  return out;
}

/**
 * Queries notable underside hull features within `radiusM` of `pos`, wrapped seamlessly across
 * the `s = 0` seam and sorted by ascending horizontal distance then `id`.
 */
export function hullFeaturesNear(
  ctx: RingContext,
  pos: RingPos,
  radiusM: number,
): readonly HullFeature[] {
  if (
    !isValidHullContext(ctx) ||
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return [];
  }

  const C = ctx.spec.circumferenceM;
  const clampedR = Math.min(radiusM, Math.max(C * 0.5, ctx.spec.widthM));
  normaliseHullTS(ctx.tilesAround0, ctx.invTilesAround0, pos.ts0, pos.s, scratchNorm);
  const originAbsS = scratchNorm[0] * TILE_BASE_M + scratchNorm[1];
  const originPos: RingPos = { ts0: scratchNorm[0], s: scratchNorm[1], u: pos.u, h: 0 };

  const S = resolveHullSectorBounds(ctx, 0)[0]?.sectorSizeM ?? 16_384;
  const countS = Math.max(1, Math.ceil(C / S));
  const centerI = Math.floor(originAbsS / S);
  const spanI = Math.min(countS, Math.ceil(clampedR / S) + 1);
  const jMin = Math.floor((pos.u - clampedR) / S + 0.5);
  const jMax = Math.floor((pos.u + clampedR) / S + 0.5);

  const hits: { readonly feat: HullFeature; readonly dist: number }[] = [];
  const seen = new Set<string>();

  for (let di = -spanI; di <= spanI; di++) {
    const wi = floorMod(centerI + di, countS);
    for (let j = jMin; j <= jMax; j++) {
      const feats = hullFeaturesInSector(ctx, { i: wi, j });
      for (let k = 0; k < feats.length; k++) {
        const f = feats[k];
        if (!f || seen.has(f.id)) continue;
        seen.add(f.id);
        const ds = deltaPosS(originPos, f.pos, C);
        const du = f.pos.u - pos.u;
        const dist = dsqrt(ds * ds + du * du);
        if (dist <= clampedR) {
          hits.push({ feat: f, dist });
        }
      }
    }
  }

  hits.sort((a, b) => {
    if (a.dist !== b.dist) return a.dist - b.dist;
    return a.feat.id < b.feat.id ? -1 : a.feat.id > b.feat.id ? 1 : 0;
  });
  return hits.map((h) => h.feat);
}
