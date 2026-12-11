// Periodic cell-level underside hull feature evaluators and core relief/material synthesis
// (docs/tasks/worldgen-hull.md, docs/design/60-the-hull-walk.md, #4951).
// Every feature stays strictly interior to its periodic cell, guaranteeing O(1) lookup and
// zero discontinuity across `s = 0` wrap seams and L0 tile boundaries.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dsqrt, smoothstep } from '@arcward/detmath';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import type { RingContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import {
  HULL_MATERIAL_IDS,
  HULL_PATCH_CELL_M,
  HULL_PLATE_PITCH_M,
  HULL_PRIMARY_RIB_SPACING_M,
  HULL_RADIATOR_CELL_M,
  HULL_RIM_ROOT_START_FRAC,
  HULL_SCAR_CELL_M,
  HULL_SECONDARY_RIB_SPACING_M,
  HULL_SPILL_CELL_M,
  type HullContext,
  type HullFeatureKind,
  type HullMaterial,
  type HullSurfaceSample,
  hashHullCell2,
  u32ToUnit,
} from './types.ts';

export interface ScarCellSpec {
  cx: number;
  cu: number;
  centerSNorm: number;
  centerU: number;
  radiusM: number;
  depthM: number;
  rimM: number;
  seed: number;
}

export interface RadiatorCellSpec {
  cx: number;
  cu: number;
  centerSNorm: number;
  centerU: number;
  halfSM: number;
  halfUM: number;
  heat: number;
  seed: number;
}

export interface SpillPipeCellSpec {
  cx: number;
  cu: number;
  centerSNorm: number;
  centerU: number;
  radiusM: number;
  rimHeightM: number;
  seed: number;
}

export interface PatchBayCellSpec {
  cx: number;
  cu: number;
  centerSNorm: number;
  centerU: number;
  halfSM: number;
  halfUM: number;
  liftM: number;
  seed: number;
}

const MAX_SPILL_CACHE = 4_096;
const scratchTS: [number, number] = [0, 0];
const scratchScar: ScarCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  radiusM: 0,
  depthM: 0,
  rimM: 0,
  seed: 0,
};
const scratchRad: RadiatorCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  halfSM: 0,
  halfUM: 0,
  heat: 0,
  seed: 0,
};
const scratchSpill: SpillPipeCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  radiusM: 0,
  rimHeightM: 0,
  seed: 0,
};
const scratchPatch: PatchBayCellSpec = {
  cx: 0,
  cu: 0,
  centerSNorm: 0,
  centerU: 0,
  halfSM: 0,
  halfUM: 0,
  liftM: 0,
  seed: 0,
};

/** Converts normalized circumferential coordinate `sNorm` in `[0, 1)` to canonical `(ts0, s)`. */
export function sNormToTS(
  ctx: RingContext,
  sNorm: number,
  out: [number, number],
): [number, number] {
  const wrapped = floorMod(sNorm, 1);
  const tileF = wrapped * ctx.tilesAround0;
  let ts0 = Math.floor(tileF);
  let s = (tileF - ts0) * TILE_BASE_M;
  if (ts0 < 0 || ts0 >= ctx.tilesAround0) ts0 = floorMod(ts0, ctx.tilesAround0);
  if (s < 0) s = 0;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 = ts0 + 1 >= ctx.tilesAround0 ? 0 : ts0 + 1;
  }
  out[0] = ts0;
  out[1] = s;
  return out;
}

/** Converts `(sNorm, u, h)` to a canonical `RingPos`. */
export function makeHullPos(ctx: RingContext, sNorm: number, u: number, h: number): RingPos {
  const ts: [number, number] = [0, 0];
  sNormToTS(ctx, sNorm, ts);
  return { ts0: ts[0], s: ts[1], u, h };
}

/** Evaluates whether a periodic impact-scar cell `(cx, cu)` hosts an impact crater (zero-alloc into `out`). */
export function evalScarCell(
  ctx: RingContext,
  hctx: HullContext,
  cx: number,
  cu: number,
  out: ScarCellSpec = scratchScar,
): ScarCellSpec | null {
  const periodS = hctx.scarPeriodS;
  const wCx = floorMod(cx, periodS);
  const uRough = (cu + 0.5) * HULL_SCAR_CELL_M;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.82) return null;

  // ~34% of 2,048 m cells host a visible meteorite impact scar.
  const hProb = hashHullCell2(hctx.scarSeed, wCx, cu, 0x11);
  if (u32ToUnit(hProb) >= 0.34) return null;

  const hPos = hashHullCell2(hctx.scarSeed, wCx, cu, 0x22);
  const hShape = hashHullCell2(hctx.scarSeed, wCx, cu, 0x33);
  const fx = 0.28 + 0.44 * ((hPos & 0xffff) / 65535);
  const fu = 0.28 + 0.44 * (((hPos >>> 16) & 0xffff) / 65535);
  const centerSNorm = floorMod((wCx + fx) / periodS, 1);
  const centerU = (cu + fu) * HULL_SCAR_CELL_M;
  if (Math.abs(centerU) > ctx.halfWidthM * 0.82) return null;

  sNormToTS(ctx, centerSNorm, scratchTS);
  if (isCavePosInOneillWindow(ctx.spec, scratchTS[0], scratchTS[1], 0.02)) return null;

  const sizeT = (hShape & 0xffff) / 65535;
  const cellS = ctx.spec.circumferenceM / periodS;
  const maxR = Math.min(160, Math.min(cellS, HULL_SCAR_CELL_M) * 0.17);
  const minR = Math.min(28, maxR * 0.5);
  out.cx = wCx;
  out.cu = cu;
  out.centerSNorm = centerSNorm;
  out.centerU = centerU;
  out.radiusM = minR + sizeT * sizeT * (maxR - minR);
  out.depthM = 2.2 + sizeT * 9.8;
  out.rimM = 0.9 + sizeT * 3.1;
  out.seed = hShape;
  return out;
}

/** Evaluates whether a periodic radiator-field cell `(cx, cu)` hosts a thermal rejection bay (zero-alloc into `out`). */
export function evalRadiatorCell(
  ctx: RingContext,
  hctx: HullContext,
  cx: number,
  cu: number,
  out: RadiatorCellSpec = scratchRad,
): RadiatorCellSpec | null {
  const periodS = hctx.radiatorPeriodS;
  const wCx = floorMod(cx, periodS);
  const uRough = (cu + 0.5) * HULL_RADIATOR_CELL_M;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.8) return null;

  // ~28% of 1,024 m cells host a thermal radiator array.
  const hProb = hashHullCell2(hctx.radiatorSeed, wCx, cu, 0x41);
  if (u32ToUnit(hProb) >= 0.28) return null;

  const hPos = hashHullCell2(hctx.radiatorSeed, wCx, cu, 0x52);
  const hDim = hashHullCell2(hctx.radiatorSeed, wCx, cu, 0x63);
  const fx = 0.3 + 0.4 * ((hPos & 0xffff) / 65535);
  const fu = 0.3 + 0.4 * (((hPos >>> 16) & 0xffff) / 65535);
  const centerSNorm = floorMod((wCx + fx) / periodS, 1);
  const centerU = (cu + fu) * HULL_RADIATOR_CELL_M;
  if (Math.abs(centerU) > ctx.halfWidthM * 0.8) return null;

  sNormToTS(ctx, centerSNorm, scratchTS);
  if (isCavePosInOneillWindow(ctx.spec, scratchTS[0], scratchTS[1], 0.02)) return null;

  const cellS = ctx.spec.circumferenceM / periodS;
  const maxHalfS = Math.min(130, cellS * 0.22);
  const maxHalfU = Math.min(96, HULL_RADIATOR_CELL_M * 0.22);
  out.cx = wCx;
  out.cu = cu;
  out.centerSNorm = centerSNorm;
  out.centerU = centerU;
  out.halfSM = Math.min(maxHalfS, 38 + ((hDim & 0xff) / 255) * 92);
  out.halfUM = Math.min(maxHalfU, 24 + (((hDim >>> 8) & 0xff) / 255) * 68);
  out.heat = 0.42 + (((hDim >>> 16) & 0xff) / 255) * 0.48;
  out.seed = hDim;
  return out;
}

/**
 * Evaluates whether a spill-pipe cell `(cx, cu)` hosts a sea pressure-relief vent manifold.
 * Strictly gated to cells whose interior terrain surface lies beneath deep sea (`< waterLevelM - 2`).
 */
export function evalSpillPipeCell(
  ctx: RingContext,
  hctx: HullContext,
  cx: number,
  cu: number,
  out: SpillPipeCellSpec = scratchSpill,
): SpillPipeCellSpec | null {
  const periodS = hctx.spillPeriodS;
  const wCx = floorMod(cx, periodS);
  const uRough = (cu + 0.5) * HULL_SPILL_CELL_M;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.8) return null;

  // Pre-filter via hash before probing interior terrain height.
  const hProb = hashHullCell2(hctx.spillSeed, wCx, cu, 0x71);
  if (u32ToUnit(hProb) >= 0.45) return null;

  const hPos = hashHullCell2(hctx.spillSeed, wCx, cu, 0x82);
  const fx = 0.26 + 0.48 * ((hPos & 0xffff) / 65535);
  const fu = 0.26 + 0.48 * (((hPos >>> 16) & 0xffff) / 65535);
  const centerSNorm = floorMod((wCx + fx) / periodS, 1);
  const centerU = (cu + fu) * HULL_SPILL_CELL_M;
  if (Math.abs(centerU) > ctx.halfWidthM * 0.8) return null;

  sNormToTS(ctx, centerSNorm, scratchTS);
  if (isCavePosInOneillWindow(ctx.spec, scratchTS[0], scratchTS[1], 0.02)) return null;

  const key = `${wCx},${cu}`;
  let underSea = hctx.spillSeaCache.get(key);
  if (underSea === undefined) {
    const surfH = heightAt(ctx, scratchTS[0], scratchTS[1], centerU);
    underSea = Number.isFinite(surfH) && surfH < ctx.waterLevelM - 2;
    if (hctx.spillSeaCache.size >= MAX_SPILL_CACHE) {
      hctx.spillSeaCache.clear();
    }
    hctx.spillSeaCache.set(key, underSea);
  }
  if (!underSea) return null;

  const hDim = hashHullCell2(hctx.spillSeed, wCx, cu, 0x93);
  out.cx = wCx;
  out.cu = cu;
  out.centerSNorm = centerSNorm;
  out.centerU = centerU;
  out.radiusM = 9 + ((hDim & 0xff) / 255) * 9;
  out.rimHeightM = 1.6 + (((hDim >>> 8) & 0xff) / 255) * 2.2;
  out.seed = hDim;
  return out;
}

/** Evaluates whether a 512 m cell `(cx, cu)` hosts a raised bolted repair patch bay (zero-alloc into `out`). */
export function evalPatchBayCell(
  ctx: RingContext,
  hctx: HullContext,
  cx: number,
  cu: number,
  out: PatchBayCellSpec = scratchPatch,
): PatchBayCellSpec | null {
  const periodS = hctx.patchPeriodS;
  const wCx = floorMod(cx, periodS);
  const uRough = (cu + 0.5) * HULL_PATCH_CELL_M;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.84) return null;

  const hProb = hashHullCell2(hctx.patchSeed, wCx, cu, 0xa1);
  if (u32ToUnit(hProb) >= 0.32) return null;

  const hPos = hashHullCell2(hctx.patchSeed, wCx, cu, 0xb2);
  const hDim = hashHullCell2(hctx.patchSeed, wCx, cu, 0xc3);
  const fx = 0.28 + 0.44 * ((hPos & 0xffff) / 65535);
  const fu = 0.28 + 0.44 * (((hPos >>> 16) & 0xffff) / 65535);
  const centerSNorm = floorMod((wCx + fx) / periodS, 1);
  const centerU = (cu + fu) * HULL_PATCH_CELL_M;
  if (Math.abs(centerU) > ctx.halfWidthM * 0.84) return null;

  sNormToTS(ctx, centerSNorm, scratchTS);
  if (isCavePosInOneillWindow(ctx.spec, scratchTS[0], scratchTS[1], 0.015)) return null;

  const cellS = ctx.spec.circumferenceM / periodS;
  out.cx = wCx;
  out.cu = cu;
  out.centerSNorm = centerSNorm;
  out.centerU = centerU;
  out.halfSM = Math.min(cellS * 0.2, 22 + ((hDim & 0xff) / 255) * 42);
  out.halfUM = Math.min(HULL_PATCH_CELL_M * 0.2, 18 + (((hDim >>> 8) & 0xff) / 255) * 38);
  out.liftM = 0.24 + (((hDim >>> 16) & 0xff) / 255) * 0.36;
  out.seed = hDim;
  return out;
}

/** Shortest signed distance along circumference from `sNormA` to `sNormB` in metres. */
export function wrappedDeltaSNormM(sNormA: number, sNormB: number, circumferenceM: number): number {
  let d = sNormB - sNormA;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  return d * circumferenceM;
}

/**
 * Evaluates core underside hull relief, material, roughness, grip, and emissive at `(nTs0, nS, sNorm, u)`
 * without hatch overlay or finite-difference normals. Zero heap allocations on plain deck queries.
 */
export function evalCoreHullSurfaceInto(
  ctx: RingContext,
  hctx: HullContext,
  nTs0: number,
  nS: number,
  sNorm: number,
  u: number,
  detail: 0 | 1 | 2,
  out: HullSurfaceSample,
): void {
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const datumM = hctx.datumM;

  // O'Neill Option B glass window strips: structural window-frame mullions & recessed glazing.
  if (isCavePosInOneillWindow(ctx.spec, nTs0, nS, 0)) {
    const mullionPhaseS = floorMod(sNorm * hctx.secondaryRibPeriodS, 1);
    const mullionDistS =
      Math.min(mullionPhaseS, 1 - mullionPhaseS) * (C / hctx.secondaryRibPeriodS);
    const mullionPhaseU = floorMod(u / HULL_SECONDARY_RIB_SPACING_M, 1);
    const mullionDistU = Math.min(mullionPhaseU, 1 - mullionPhaseU) * HULL_SECONDARY_RIB_SPACING_M;
    const isMullion = mullionDistS < 2.4 || mullionDistU < 2.4;
    const reliefM = isMullion ? 0.65 : -1.8;
    out.datumM = datumM;
    out.reliefM = reliefM;
    out.heightM = datumM - reliefM;
    out.normalS = 0;
    out.normalU = 0;
    out.normalH = -1;
    out.material = 'window-frame';
    out.materialId = HULL_MATERIAL_IDS['window-frame'];
    out.roughness = isMullion ? 0.42 : 0.14;
    out.grip = isMullion ? 0.92 : 0.72;
    out.emissive = 0;
    out.featureKind = null;
    return;
  }

  let reliefM = 0;
  let material: HullMaterial = 'plate';
  let roughness = 0.62;
  let grip = 1.0;
  let emissive = 0;
  let featureKind: HullFeatureKind | null = null;

  // 1. Modular deck plates & subtle step variation + recessed panel seams (medium/fine).
  if (detail >= 1) {
    const pS = sNorm * hctx.platePeriodS;
    const pIx = floorMod(Math.floor(pS), hctx.platePeriodS);
    const pFx = pS - Math.floor(pS);
    const pU = u / HULL_PLATE_PITCH_M;
    const pIu = Math.floor(pU);
    const pFu = pU - pIu;
    const plateH = hashHullCell2(hctx.plateSeed, pIx, pIu, 0x05);
    const plateStep = (u32ToUnit(plateH) - 0.5) * 0.18;
    const plateEdgeS = Math.min(pFx, 1 - pFx) * (C / hctx.platePeriodS);
    const plateEdgeU = Math.min(pFu, 1 - pFu) * HULL_PLATE_PITCH_M;
    const seamT = 1 - smoothstep(0.18, 0.75, Math.min(plateEdgeS, plateEdgeU));
    reliefM += plateStep - seamT * 0.12;
    roughness = 0.56 + ((plateH & 0xff) / 255) * 0.16;
  }

  // 2. Primary structural girders (512 m orthogonal lattice, matches undercroft bays).
  const pRibS = sNorm * hctx.primaryRibPeriodS;
  const pRibFracS = pRibS - Math.floor(pRibS);
  const pRibStepS = C / hctx.primaryRibPeriodS;
  const distPrimS = Math.min(pRibFracS, 1 - pRibFracS) * pRibStepS;

  const pRibU = floorMod(u / HULL_PRIMARY_RIB_SPACING_M, 1);
  const distPrimU = Math.min(pRibU, 1 - pRibU) * HULL_PRIMARY_RIB_SPACING_M;

  const primRibProfileS = 1 - smoothstep(4.5, 11.5, distPrimS);
  const primRibProfileU = 1 - smoothstep(4.5, 11.5, distPrimU);
  const primRib = Math.max(primRibProfileS, primRibProfileU);
  if (primRib > 0.001) {
    const nodeBoost = primRibProfileS * primRibProfileU * 1.1;
    reliefM += primRib * 3.1 + nodeBoost;
    if (primRib > 0.35) {
      material = 'rib';
      roughness = 0.44;
      grip = 1.0;
      if (primRibProfileS > 0.7 && primRibProfileU > 0.7) {
        featureKind = 'rib-node';
      }
    }
  }

  // 3. Secondary cross-ribs (64 m L0-tile spacing at medium/fine detail).
  if (detail >= 1) {
    const sRibS = sNorm * hctx.secondaryRibPeriodS;
    const sRibFracS = sRibS - Math.floor(sRibS);
    const distSecS = Math.min(sRibFracS, 1 - sRibFracS) * (C / hctx.secondaryRibPeriodS);
    const sRibU = floorMod(u / HULL_SECONDARY_RIB_SPACING_M, 1);
    const distSecU = Math.min(sRibU, 1 - sRibU) * HULL_SECONDARY_RIB_SPACING_M;
    const secRib = Math.max(1 - smoothstep(1.2, 3.2, distSecS), 1 - smoothstep(1.2, 3.2, distSecU));
    if (secRib > 0.001) {
      reliefM += secRib * 0.82;
      if (secRib > 0.55 && material === 'plate') {
        material = 'rib';
        roughness = 0.48;
        grip = 1.0;
      }
    }
  }

  // 4. Bolted repair patch bays (medium/fine detail, strictly interior to 512 m cell).
  if (detail >= 1) {
    const patchS = sNorm * hctx.patchPeriodS;
    const patchCx = floorMod(Math.floor(patchS), hctx.patchPeriodS);
    const patchCu = Math.floor(u / HULL_PATCH_CELL_M);
    const patch = evalPatchBayCell(ctx, hctx, patchCx, patchCu);
    if (patch !== null) {
      const ds = Math.abs(wrappedDeltaSNormM(patch.centerSNorm, sNorm, C));
      const du = Math.abs(u - patch.centerU);
      const edgeS = 1 - smoothstep(patch.halfSM - 2.5, patch.halfSM, ds);
      const edgeU = 1 - smoothstep(patch.halfUM - 2.5, patch.halfUM, du);
      const mask = edgeS * edgeU;
      if (mask > 0.01) {
        reliefM += mask * patch.liftM;
        if (mask > 0.4 && material === 'plate') {
          material = 'patch';
          roughness = 0.52;
          grip = 0.95;
          featureKind = 'patch-bay';
        }
      }
    }
  }

  // 5. Thermal radiator fields (1,024 m cell, recessed bay + glowing louver fins at fine detail).
  {
    const radS = sNorm * hctx.radiatorPeriodS;
    const radCx = floorMod(Math.floor(radS), hctx.radiatorPeriodS);
    const radCu = Math.floor(u / HULL_RADIATOR_CELL_M);
    const rad = evalRadiatorCell(ctx, hctx, radCx, radCu);
    if (rad !== null) {
      const ds = Math.abs(wrappedDeltaSNormM(rad.centerSNorm, sNorm, C));
      const du = Math.abs(u - rad.centerU);
      const inS = 1 - smoothstep(rad.halfSM - 4, rad.halfSM, ds);
      const inU = 1 - smoothstep(rad.halfUM - 4, rad.halfUM, du);
      const bayMask = inS * inU;
      if (bayMask > 0.01) {
        let finRelief = -0.65;
        let finGlow = rad.heat * 0.55;
        if (detail >= 2) {
          // Parallel thermal rejection fins on 4 m pitch along u.
          const finPhase = floorMod(du / 4, 1);
          const finRidge = 1 - smoothstep(0.18, 0.42, Math.abs(finPhase - 0.5));
          finRelief += finRidge * 1.45;
          finGlow = rad.heat * (0.35 + 0.65 * finRidge);
        }
        reliefM = reliefM * (1 - bayMask * 0.85) + finRelief * bayMask;
        if (bayMask > 0.35) {
          material = 'radiator';
          roughness = 0.36;
          grip = 0.75;
          emissive = clamp(finGlow * bayMask, 0, 1);
          featureKind = 'radiator-field';
        }
      }
    }
  }

  // 6. Sea spill-pipe pressure-relief vent manifolds (strictly beneath deep seas).
  if (detail >= 1) {
    const spS = sNorm * hctx.spillPeriodS;
    const spCx = floorMod(Math.floor(spS), hctx.spillPeriodS);
    const spCu = Math.floor(u / HULL_SPILL_CELL_M);
    const spill = evalSpillPipeCell(ctx, hctx, spCx, spCu);
    if (spill !== null) {
      const ds = wrappedDeltaSNormM(spill.centerSNorm, sNorm, C);
      const du = u - spill.centerU;
      const dist = dsqrt(ds * ds + du * du);
      const outerR = spill.radiusM * 1.35;
      if (dist < outerR) {
        const collar = 1 - smoothstep(spill.radiusM * 0.55, outerR, dist);
        const bore = 1 - smoothstep(spill.radiusM * 0.32, spill.radiusM * 0.58, dist);
        const ventRelief = collar * spill.rimHeightM - bore * (spill.rimHeightM + 1.4);
        reliefM += ventRelief;
        material = 'spill-pipe';
        roughness = 0.32;
        grip = 0.45;
        emissive = 0;
        featureKind = 'spill-pipe';
      }
    }
  }

  // 7. Meteorite impact scars (2,048 m cell, overrides deck/ribs/radiators cleanly).
  {
    const scS = sNorm * hctx.scarPeriodS;
    const scCx = floorMod(Math.floor(scS), hctx.scarPeriodS);
    const scCu = Math.floor(u / HULL_SCAR_CELL_M);
    const scar = evalScarCell(ctx, hctx, scCx, scCu);
    if (scar !== null) {
      const ds = wrappedDeltaSNormM(scar.centerSNorm, sNorm, C);
      const du = u - scar.centerU;
      const dist = dsqrt(ds * ds + du * du);
      const normR = dist / scar.radiusM;
      if (normR < 1.45) {
        const bowl = 1 - smoothstep(0.15, 0.96, normR);
        const rimInner = smoothstep(0.74, 1.0, normR);
        const rimOuter = 1 - smoothstep(1.0, 1.45, normR);
        const rimRing = rimInner * rimOuter;
        let microPit = 0;
        if (detail >= 2 && normR < 1.1) {
          const pitX = Math.floor((ds + scar.radiusM * 2) * 0.25);
          const pitU = Math.floor((du + scar.radiusM * 2) * 0.25);
          const pitH = hashHullCell2(scar.seed, pitX, pitU, 0xd4);
          microPit = (u32ToUnit(pitH) - 0.5) * 0.55 * (1 - normR * 0.8);
        }
        const scarRelief = rimRing * scar.rimM - bowl * scar.depthM + microPit;
        const blend = clamp(bowl + rimRing * 0.9, 0, 1);
        reliefM = reliefM * (1 - blend * 0.8) + scarRelief;
        if (normR < 1.15) {
          material = 'scar';
          roughness = 0.86;
          grip = 0.6;
          emissive = 0;
          featureKind = 'impact-scar';
        }
      }
    }
  }

  // 8. Rim-wall buttress roots along both outer edges (|u| >= 0.86 * halfWidthM).
  const uFrac = Math.abs(u) / halfW;
  if (uFrac >= HULL_RIM_ROOT_START_FRAC) {
    const rimT = smoothstep(HULL_RIM_ROOT_START_FRAC, 0.995, uFrac);
    const buttressPhase = floorMod(sNorm * hctx.primaryRibPeriodS, 1);
    const buttressRidge = 1 - smoothstep(0.08, 0.28, Math.min(buttressPhase, 1 - buttressPhase));
    const rootLift = rimT * (4.5 + rimT * 11.5 + buttressRidge * 5.2);
    reliefM += rootLift;
    if (rimT > 0.15) {
      material = 'rim-root';
      roughness = 0.5;
      grip = 0.92;
      emissive = 0;
      featureKind = 'rim-root';
    }
  }

  out.datumM = datumM;
  out.reliefM = reliefM;
  out.heightM = datumM - reliefM;
  out.normalS = 0;
  out.normalU = 0;
  out.normalH = -1;
  out.material = material;
  out.materialId = HULL_MATERIAL_IDS[material];
  out.roughness = roughness;
  out.grip = grip;
  out.emissive = emissive;
  out.featureKind = featureKind;
}
