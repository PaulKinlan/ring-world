// Waterfall reach detection, adjacent water probing, and shore/waterfall landmark scoring.
import { floorMod, WATER_KIND_IDS } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { groundAndWaterAt } from '../terrain/layers.ts';
import { type ProvinceCarve, SEG_DRY } from '../water/carve/prepare.ts';
import { emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';
import { WATERFALL_DROP_M, WATERFALL_SLOPE } from '../water/network/features.ts';
import { DIR4_COS, DIR4_SIN, makeNormPos, type StandableProbe } from './probe-coords.ts';
import { resolveFeatureProfileForSpec } from './profiles.ts';

export interface WaterfallCandidate {
  readonly absS: number;
  readonly u: number;
  readonly dropM: number;
  readonly dischargeM3s: number;
  readonly halfWidthM: number;
  readonly rimCascade: boolean;
}

function resolveCarveSegCap(p: ProvinceCarve): number {
  return Math.max(
    0,
    Math.min(
      Math.floor(p.count),
      p.flags.length,
      p.sa.length,
      p.sb.length,
      p.ax.length,
      p.ay.length,
      p.bx.length,
      p.by.length,
      p.ha.length,
      p.hb.length,
      p.da.length,
      p.db.length,
      p.va.length,
      p.vb.length,
    ),
  );
}

function buildWaterfallCandidateIfValid(
  p: ProvinceCarve,
  k: number,
  dropM: number,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
): WaterfallCandidate | null {
  const ax = p.ax[k] as number;
  const ay = p.ay[k] as number;
  const bx = p.bx[k] as number;
  const by = p.by[k] as number;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!Number.isFinite(len) || len <= 1e-6 || dropM / len < WATERFALL_SLOPE) return null;
  const midS = floorMod(p.originS + (ax + bx) * 0.5, circumferenceM);
  const midU = p.originU + (ay + by) * 0.5;
  if (
    !Number.isFinite(midS) ||
    !Number.isFinite(midU) ||
    midS < sMin ||
    midS >= sMax ||
    midU < uMin ||
    midU > uMax
  ) {
    return null;
  }
  const halfWidthM = ((p.ha[k] as number) + (p.hb[k] as number)) * 0.5;
  const avgDepth = ((p.da[k] as number) + (p.db[k] as number)) * 0.5;
  const avgSpeed = ((p.va[k] as number) + (p.vb[k] as number)) * 0.5;
  const dischargeM3s = 2 * halfWidthM * avgDepth * avgSpeed;
  if (!Number.isFinite(halfWidthM) || !Number.isFinite(dischargeM3s)) return null;
  return {
    absS: midS,
    u: midU,
    dropM,
    dischargeM3s,
    halfWidthM,
    rimCascade: false,
  };
}

/**
 * Collect wet river/stream waterfall reaches (`dropM >= WATERFALL_DROP_M`, `slope >= WATERFALL_SLOPE`)
 * from a prepared `ProvinceCarve` block whose midpoints lie inside `[sMin, sMax) x [uMin, uMax]`.
 */
export function collectBlockWaterfalls(
  p: ProvinceCarve,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: WaterfallCandidate[],
): void {
  if (
    !p ||
    !out ||
    !Number.isFinite(p.count) ||
    p.count <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(p.originS) ||
    !Number.isFinite(p.originU)
  ) {
    return;
  }
  const count = resolveCarveSegCap(p);
  if (count <= 0) return;
  for (let k = 0; k < count; k++) {
    if (((p.flags[k] as number) & SEG_DRY) !== 0) continue;
    const dropM = (p.sa[k] as number) - (p.sb[k] as number);
    if (!Number.isFinite(dropM) || dropM < WATERFALL_DROP_M) continue;
    const cand = buildWaterfallCandidateIfValid(
      p,
      k,
      dropM,
      circumferenceM,
      sMin,
      sMax,
      uMin,
      uMax,
    );
    if (cand !== null) out.push(cand);
  }
}

/**
 * Find the strongest wet waterfall segment inside a small walking-cell box `[sStart, sEnd) x [uMin, uMax]`
 * using `ProvinceCarve`'s O(1) CSR spatial buckets.
 */
export function findCellWaterfall(
  p: ProvinceCarve,
  circumferenceM: number,
  sStart: number,
  sEnd: number,
  uMin: number,
  uMax: number,
): WaterfallCandidate | null {
  if (
    !p ||
    !Number.isFinite(p.count) ||
    p.count <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(p.cellM) ||
    p.cellM <= 0 ||
    !Number.isFinite(sStart) ||
    !Number.isFinite(sEnd) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(p.originS) ||
    !Number.isFinite(p.originU) ||
    !Number.isFinite(p.spanS) ||
    !p.bucketStart ||
    !p.bucketItems
  ) {
    return null;
  }
  const sMid = (sStart + sEnd) * 0.5;
  let rsMid = sMid - p.originS;
  if (rsMid > (p.spanS + circumferenceM) * 0.5) rsMid -= circumferenceM;
  else if (rsMid < (p.spanS - circumferenceM) * 0.5) rsMid += circumferenceM;
  const halfS = (sEnd - sStart) * 0.5;
  const cellM = p.cellM;
  const pad = p.bucketPad ?? 0;
  const bnx = p.nx + 2 * pad;
  const bny = p.ny + 2 * pad;
  if (!Number.isFinite(bnx) || !Number.isFinite(bny) || bnx <= 0 || bny <= 0) return null;
  const ci0 = Math.max(0, Math.floor((rsMid - halfS) / cellM) + pad);
  const ci1 = Math.min(bnx - 1, Math.floor((rsMid + halfS) / cellM) + pad);
  const cj0 = Math.max(0, Math.floor((uMin - p.originU) / cellM) + pad);
  const cj1 = Math.min(bny - 1, Math.floor((uMax - p.originU) / cellM) + pad);
  if (ci1 < ci0 || cj1 < cj0) return null;

  const segCap = resolveCarveSegCap(p);
  if (segCap <= 0) return null;
  const bucketStartLen = p.bucketStart.length;
  const bucketItemsLen = p.bucketItems.length;

  let best: WaterfallCandidate | null = null;
  let bestMetric = -1;
  for (let cj = cj0; cj <= cj1; cj++) {
    const rowOff = cj * bnx;
    for (let ci = ci0; ci <= ci1; ci++) {
      const bcell = rowOff + ci;
      if (bcell < 0 || bcell + 1 >= bucketStartLen) continue;
      const b0 = Math.max(0, p.bucketStart[bcell] as number);
      const b1 = Math.min(bucketItemsLen, p.bucketStart[bcell + 1] as number);
      for (let q = b0; q < b1; q++) {
        const k = p.bucketItems[q] as number;
        if (k < 0 || k >= segCap) continue;
        if (((p.flags[k] as number) & SEG_DRY) !== 0) continue;
        const dropM = (p.sa[k] as number) - (p.sb[k] as number);
        if (!Number.isFinite(dropM) || dropM < WATERFALL_DROP_M) continue;
        const cand = buildWaterfallCandidateIfValid(
          p,
          k,
          dropM,
          circumferenceM,
          sStart,
          sEnd,
          uMin,
          uMax,
        );
        if (cand === null) continue;
        const metric = dropM * (1 + cand.dischargeM3s * 0.05);
        if (Number.isFinite(metric) && metric > bestMetric) {
          bestMetric = metric;
          best = cand;
        }
      }
    }
  }
  return best;
}

const adjWaterScratch: WaterInfo = emptyWaterInfo();

/**
 * Probe 4 cardinal offsets at `spanM` around `(absS, u)` for open sea, lake, or river water.
 * Returns the adjacent water surface elevation in metres, or `NaN` when dry on all sides.
 */
export function probeAdjacentWaterM(
  ctx: RingContext,
  absS: number,
  u: number,
  spanM: number,
): number {
  if (
    !ctx ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(spanM) ||
    spanM < 0 ||
    !Number.isFinite(ctx.halfWidthM)
  ) {
    return Number.NaN;
  }
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  for (let dIdx = 0; dIdx < DIR4_COS.length; dIdx++) {
    const nu = u + (DIR4_SIN[dIdx] as number) * spanM;
    if (Math.abs(nu) > ctx.halfWidthM) continue;
    const np = makeNormPos(ctx, absS + (DIR4_COS[dIdx] as number) * spanM, nu, 0);
    if (customGen !== null) {
      const nh = customGen.heightAt(ctx, np.ts0, np.s, np.u);
      if (!Number.isFinite(nh)) continue;
      if (nh <= ctx.waterLevelM) return ctx.waterLevelM;
      if (customGen.materialAt(ctx, np.ts0, np.s, np.u, nh) === ctx.materialIds.water) {
        return ctx.waterLevelM;
      }
      continue;
    }
    const nh = groundAndWaterAt(ctx, np.ts0, np.s, np.u, adjWaterScratch);
    if (!Number.isFinite(nh)) continue;
    if (nh <= ctx.waterLevelM) return ctx.waterLevelM;
    const wk = adjWaterScratch.kind;
    if (
      (wk === WATER_KIND_IDS.sea || wk === WATER_KIND_IDS.lake || wk === WATER_KIND_IDS.river) &&
      Number.isFinite(adjWaterScratch.surfaceM) &&
      adjWaterScratch.surfaceM > nh + 0.05
    ) {
      return adjWaterScratch.surfaceM;
    }
  }
  return Number.NaN;
}

/** Deterministic notability score in `[0.24, 0.95]` for coastal/headland/lakeside `'shore'` landmarks. */
export function scoreShoreFeature(
  ctx: RingContext,
  probe: StandableProbe,
  reliefM: number,
  vistaScore: number,
  wetCount: number,
  waterSurfaceM: number,
): number {
  const safeH = Number.isFinite(probe?.pos?.h) ? probe.pos.h : 0;
  const safeWater = Number.isFinite(waterSurfaceM) ? waterSurfaceM : 0;
  const heightAboveWater = Math.max(0, safeH - safeWater);
  const headlandScore = heightAboveWater / (heightAboveWater + 38);
  const safeWet = Number.isFinite(wetCount) ? wetCount : 0;
  const exposureScore = clamp(safeWet / 5, 0.2, 1);
  const safeRelief = Number.isFinite(reliefM) && reliefM >= 0 ? reliefM : 0;
  const reliefScore = safeRelief / (safeRelief + 45);
  const safeVista = Number.isFinite(vistaScore) ? clamp(vistaScore, 0, 1) : 0;
  const ids = ctx.materialIds;
  let matScore = 0.55;
  if (probe.matId === ids.rock) matScore = 0.86;
  else if (probe.matId === ids.sand) matScore = 0.8;
  else if (probe.matId === ids.snow) matScore = 0.84;
  const combined =
    0.34 * safeVista +
    0.26 * exposureScore +
    0.22 * headlandScore +
    0.1 * reliefScore +
    0.08 * matScore;
  const featureProfile = resolveFeatureProfileForSpec(ctx.spec);
  const shoreBias = featureProfile ? (featureProfile.kindBias.shore ?? 0) : 0;
  return featureProfile
    ? clamp(0.24 + 0.71 * combined + shoreBias, 0.24, 0.95)
    : clamp(0.24 + 0.71 * combined, 0.24, 0.95);
}

/** Deterministic notability score in `[0.42, 0.98]` for steep river drops and flowing rim cascades. */
export function scoreWaterfallFeature(
  dropM: number,
  dischargeM3s: number,
  vistaScore: number,
  rimCascade: boolean,
): number {
  const safeDrop = Number.isFinite(dropM) && dropM >= 0 ? dropM : 0;
  const safeFlow = Number.isFinite(dischargeM3s) && dischargeM3s >= 0 ? dischargeM3s : 0;
  const safeVista = Number.isFinite(vistaScore) ? clamp(vistaScore, 0, 1) : 0;
  const dropScore = safeDrop / (safeDrop + 45);
  const flowScore = safeFlow / (safeFlow + 60);
  const rimBonus = rimCascade ? 0.14 : 0;
  const combined = 0.44 * dropScore + 0.28 * flowScore + 0.28 * safeVista + rimBonus;
  return clamp(0.42 + 0.56 * clamp(combined, 0, 1), 0.42, 0.98);
}
