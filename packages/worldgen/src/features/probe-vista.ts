// 1.7 m eye vista sightline scoring and stencil landform classification (`evalVistaEye17`, `analyseStencil`).
import type { FeatureKind } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import {
  baseHeightAtAbsTs,
  DIR4_COS,
  DIR4_SIN,
  DIR8_COS,
  DIR8_SIN,
  EYE_HEIGHT_M,
  type StandableProbe,
} from './probe-coords.ts';
import { resolveFeatureProfileForSpec } from './profiles.ts';
import { evalVistaEye17Wasm } from './wasm/runtime.ts';

/**
 * Pure-TS vista calculation matching `evalVistaEye17` bit-for-bit.
 */
export function evalVistaEye17Ts(
  ctx: RingContext,
  absS: number,
  u: number,
  h0: number,
  detailed: boolean,
): number {
  if (
    !ctx?.spec ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h0) ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0
  ) {
    return 0;
  }
  const eyeH = h0 + EYE_HEIGHT_M;
  const R = ctx.spec.radiusM;
  const rawInv2R = Number.isFinite(R) && R > 0 ? 0.5 / R : 0;
  const inv2R = Number.isFinite(rawInv2R) ? rawInv2R : 0;
  const cosList = detailed ? DIR8_COS : DIR4_COS;
  const sinList = detailed ? DIR8_SIN : DIR4_SIN;
  const dists = detailed ? [120, 480, 1800, 5200] : [140, 620];
  const octaveEnd = detailed ? 5 : 4;

  let openDirs = 0;
  let farDropScore = 0;
  let archClear = 0;

  for (let dIdx = 0; dIdx < cosList.length; dIdx++) {
    const cs = cosList[dIdx] as number;
    const cu = sinList[dIdx] as number;
    let maxSlopeAngle = -10;
    let minTerrainRel = 0;

    for (let k = 0; k < dists.length; k++) {
      const d = dists[k] as number;
      const su = u + cu * d;
      if (su < -ctx.halfWidthM || su > ctx.halfWidthM) continue;
      const sh = baseHeightAtAbsTs(ctx, absS + cs * d, su, octaveEnd);
      if (!Number.isFinite(sh)) continue;
      const archLift = d * d * (cs * cs) * inv2R;
      const tanAngle = (sh + archLift - eyeH) / d;
      if (tanAngle > maxSlopeAngle) maxSlopeAngle = tanAngle;
      const drop = (h0 - sh) / (15 + d * 0.08);
      if (drop > minTerrainRel) minTerrainRel = drop;
    }

    // Horizon is unobstructed if no nearby hill blocks above ~3 degrees (0.052 tan).
    const rayOpen = 1 - smoothstep(-0.02, 0.11, maxSlopeAngle);
    openDirs += rayOpen;
    farDropScore += clamp(minTerrainRel, 0, 1);

    // Along +-s (first or opposite arch axis), clear horizon keeps the arch sweeping down to ground.
    if (Math.abs(cs) > 0.7) {
      archClear = Math.max(archClear, rayOpen);
    }
  }

  const invCount = 1 / cosList.length;
  const horizonOpen = openDirs * invCount;
  const groundSweep = clamp(farDropScore * invCount * 0.75, 0, 1);
  return clamp(0.45 * horizonOpen + 0.35 * groundSweep + 0.2 * archClear, 0, 1);
}

/**
 * Compute what an eye at `h + 1.7 m` sees of both far ground and the overhead climbing arch.
 * Returns a `[0, 1]` score: exposed high overlooks and sweeping clear horizons score high;
 * enclosed pits and walled gullies score near 0.
 */
export function evalVistaEye17(
  ctx: RingContext,
  absS: number,
  u: number,
  h0: number,
  detailed: boolean,
): number {
  if (resolveNonDefaultGenerator(ctx.spec) === null) {
    const wasmVista = evalVistaEye17Wasm(ctx, absS, u, h0, detailed);
    if (wasmVista !== null) return wasmVista;
  }
  return evalVistaEye17Ts(ctx, absS, u, h0, detailed);
}

export interface StencilAnalysis {
  readonly kind: FeatureKind;
  readonly prominenceM: number;
  readonly reliefM: number;
  readonly vistaScore: number;
  readonly baseScore: number;
}

/**
 * Analyse 4-neighbour height stencil `(hE, hW, hN, hS)` at baseline span `spanM` around standable
 * height `h0` to classify its landform kind and pre-rarity notability score.
 */
export function analyseStencil(
  ctx: RingContext,
  probe: StandableProbe,
  hE: number,
  hW: number,
  hN: number,
  hS: number,
  hNE: number,
  hNW: number,
  hSE: number,
  hSW: number,
  spanM: number,
  refReliefM: number,
  detailedVista: boolean,
): StencilAnalysis {
  const h0 = Number.isFinite(probe?.pos?.h) ? probe.pos.h : 0;
  const sE = Number.isFinite(hE) ? hE : h0;
  const sW = Number.isFinite(hW) ? hW : h0;
  const sN = Number.isFinite(hN) ? hN : h0;
  const sS = Number.isFinite(hS) ? hS : h0;
  const sNE = Number.isFinite(hNE) ? hNE : h0;
  const sNW = Number.isFinite(hNW) ? hNW : h0;
  const sSE = Number.isFinite(hSE) ? hSE : h0;
  const sSW = Number.isFinite(hSW) ? hSW : h0;
  const safeSpanM = Number.isFinite(spanM) && spanM > 0 ? spanM : 1;
  const safeRefReliefM = Number.isFinite(refReliefM) && refReliefM >= 0 ? refReliefM : 0;
  const safeMaxAmpM = Number.isFinite(probe?.maxAmpM) && probe.maxAmpM >= 0 ? probe.maxAmpM : 0;
  const safeSlope = Number.isFinite(probe?.slope) && probe.slope >= 0 ? probe.slope : 0;
  const safeRidgeWeight = Number.isFinite(probe?.ridgeWeight) ? probe.ridgeWeight : 0;

  const hMean = (sE + sW + sN + sS) * 0.25;
  const hMax = Math.max(h0, sE, sW, sN, sS, sNE, sNW, sSE, sSW);
  const hMin = Math.min(h0, sE, sW, sN, sS, sNE, sNW, sSE, sSW);
  const reliefM = hMax - hMin;

  // Discrete Hessian eigenvalues across s, u and diagonals.
  const kS = sE - 2 * h0 + sW;
  const kU = sN - 2 * h0 + sS;
  const kSU = 0.25 * (sNE - sNW - sSE + sSW);
  const trace = kS + kU;
  const diff = kS - kU;
  const disc = Math.sqrt(diff * diff + 4 * kSU * kSU);
  const lamMin = 0.5 * (trace - disc); // Most convex (ridge/peak negative)
  const lamMax = 0.5 * (trace + disc); // Most concave (canyon/basin positive)

  const vistaScore = evalVistaEye17(ctx, probe.absS, probe.pos.u, h0, detailedVista);

  const prom = h0 - hMean;
  const absLamMin = Math.abs(lamMin);
  const absLamMax = Math.abs(lamMax);

  let kind: FeatureKind;
  let shapeSignal = 0;

  if (h0 >= sE && h0 >= sW && h0 >= sN && h0 >= sS && lamMin < -1.5 && lamMax < -0.5) {
    kind = 'peak';
    shapeSignal = (h0 - Math.min(sE, sW, sN, sS)) / (safeRefReliefM + 10);
  } else if (
    lamMax > 4 &&
    lamMax > absLamMin * 1.45 &&
    Math.max(sE + sW - 2 * h0, sN + sS - 2 * h0) > 6
  ) {
    // Elongated steep-walled incision / trough where the floor itself stays dry & standable.
    kind = 'canyon';
    shapeSignal = (hMax - h0) / (safeRefReliefM + 12);
  } else if (h0 <= Math.min(sE, sW, sN, sS) + 2 && lamMin > 0.5 && hMean - h0 > 3) {
    kind = 'basin';
    shapeSignal = (hMean - h0) / (safeRefReliefM + 10);
  } else if (lamMin < -2 && absLamMin > absLamMax * 1.35 && prom > -2) {
    kind = 'ridge';
    shapeSignal = (prom + absLamMin * 0.35) / (safeRefReliefM + 10);
  } else if (vistaScore >= 0.45 && prom >= -3) {
    kind = 'vista';
    shapeSignal = vistaScore;
  } else if (prom >= 1.5) {
    kind = absLamMin > absLamMax * 1.25 ? 'ridge' : 'peak';
    shapeSignal = prom / (safeRefReliefM + 8);
  } else if (prom <= -2.5) {
    kind = absLamMax > absLamMin * 1.4 ? 'canyon' : 'basin';
    shapeSignal = -prom / (safeRefReliefM + 8);
  } else {
    kind = 'vista';
    shapeSignal = Math.max(0.25, vistaScore);
  }

  // Prominence [0, 1] scaled against local province terrain relief.
  const relScale = Math.max(12, Math.min(safeRefReliefM, safeMaxAmpM * 0.45 + 18));
  const prominenceMag = Math.max(Math.abs(prom), reliefM * 0.25);
  const promNorm = prominenceMag / (prominenceMag + relScale);

  const ids = ctx.materialIds;
  let matContrast = 0.2;
  if (probe.matId === ids.snow) matContrast = 0.9;
  else if (probe.matId === ids.rock) matContrast = 0.72;
  else if (probe.matId === ids.sand) matContrast = 0.55;
  else matContrast = 0.3 + clamp(safeSlope * 0.65, 0, 0.45);
  const reliefContrast = reliefM / (reliefM + Math.max(20, safeSpanM * 0.22));
  const contrastNorm = clamp(0.55 * reliefContrast + 0.45 * matContrast, 0, 1);

  let rarity = 0.45;
  if (kind === 'canyon' || kind === 'basin') {
    rarity = safeRidgeWeight > 0.45 ? 0.85 : 0.65;
  } else if (kind === 'ridge' || kind === 'peak') {
    rarity = safeRidgeWeight < 0.25 ? 0.85 : 0.48;
  } else if (kind === 'vista') {
    rarity = 0.5 + 0.4 * vistaScore;
  }

  const safeShapeSignal = Number.isFinite(shapeSignal) ? clamp(shapeSignal, 0, 1) : 0;
  const combined =
    0.38 * (Number.isFinite(promNorm) ? promNorm : 0) +
    0.24 * (Number.isFinite(contrastNorm) ? contrastNorm : 0) +
    0.2 * safeShapeSignal +
    0.18 * rarity;
  const featureProfile = resolveFeatureProfileForSpec(ctx.spec);
  const kindBias = featureProfile ? (featureProfile.kindBias[kind] ?? 0) : 0;
  const baseScore = featureProfile
    ? clamp(0.12 + 0.86 * combined + kindBias, 0.12, 0.98)
    : clamp(0.12 + 0.86 * combined, 0.12, 0.98);

  return {
    kind,
    prominenceM: Number.isFinite(prominenceMag) ? prominenceMag : 0,
    reliefM: Number.isFinite(reliefM) ? reliefM : 0,
    vistaScore,
    baseScore,
  };
}
