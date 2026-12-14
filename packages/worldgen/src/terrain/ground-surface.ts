// Pointwise capsule-bottom-hemisphere terrain surface sampler and uphill contact refiner for `ground.ts`.
import type { HeightSampler } from './ground-sweep-cache.ts';

const MIN_GRAD_EPS_M = 0.05;
const AIR_SKIP_MARGIN_M = 0.25;
const FWD_REFINE_MARGIN_M = 0.15;
const SLOPE_HORIZ_SQ_EPS = 1e-6;
const CURVATURE_REFINE_M = 0.0003;
const GOLDEN_PHI = 0.6180339887498949;
const OUTER_RIM_INSET_M = 1e-4;

export interface SurfaceSample {
  clearance: number;
  ns: number;
  nu: number;
  nh: number;
  underground: boolean;
}

function considerHemispherePoint(
  dx: number,
  dy: number,
  z: number,
  cH: number,
  radiusM: number,
  rSq: number,
  out: SurfaceSample,
): void {
  if (!Number.isFinite(z)) return;
  const d2 = dx * dx + dy * dy;
  if (d2 > rSq + 1e-12) return;
  if (z >= cH) {
    if (d2 <= 1e-12) return;
    const d = Math.sqrt(d2);
    const clr = d - radiusM;
    if (clr < out.clearance) {
      out.clearance = clr;
      out.ns = -dx / d;
      out.nu = -dy / d;
      out.nh = 0;
    }
    return;
  }
  const dz = cH - z;
  const dist = Math.sqrt(d2 + dz * dz);
  const clr = dist - radiusM;
  if (clr < out.clearance) {
    out.clearance = clr;
    const inv = dist > 1e-12 ? 1 / dist : 1;
    out.ns = -dx * inv;
    out.nu = -dy * inv;
    out.nh = dz * inv;
  }
}

function evalRadialClearance(
  sampleWrappedHeight: HeightSampler,
  ts0: number,
  s: number,
  u: number,
  cH: number,
  radiusM: number,
  rSq: number,
  upS: number,
  upU: number,
  d: number,
  out: SurfaceSample,
): number {
  const dx = d * upS;
  const dy = d * upU;
  const z = sampleWrappedHeight(ts0, s + dx, u + dy);
  considerHemispherePoint(dx, dy, z, cH, radiusM, rSq, out);
  if (z >= cH) return d - radiusM;
  const dz = cH - z;
  return Math.sqrt(d * d + dz * dz) - radiusM;
}

function evalHintClearance(
  dx: number,
  dy: number,
  d: number,
  z: number,
  cH: number,
  radiusM: number,
  rSq: number,
  out: SurfaceSample,
): number {
  considerHemispherePoint(dx, dy, z, cH, radiusM, rSq, out);
  if (z >= cH) return d - radiusM;
  const dz = cH - z;
  return Math.sqrt(d * d + dz * dz) - radiusM;
}

/**
 * Probes along `(upS, upU)` and refines the closest hemisphere/corner contact using golden-section
 * search so discontinuous convex lips roll smoothly without dropping between coarse samples.
 */
function refineUphillContact(
  sampleWrappedHeight: HeightSampler,
  ts0: number,
  s: number,
  u: number,
  h: number,
  g: number,
  cH: number,
  radiusM: number,
  rSq: number,
  upS: number,
  upU: number,
  dMax: number,
  out: SurfaceSample,
  zMidHint?: number,
  zOuterHint?: number,
): void {
  const step = dMax * 0.25;
  let winIdx = 0;
  let winClr = h - g;
  for (let i = 1; i <= 4; i++) {
    const d = step * i;
    let clr: number;
    if (i === 2 && zMidHint !== undefined) {
      clr = evalHintClearance(d * upS, d * upU, d, zMidHint, cH, radiusM, rSq, out);
    } else if (i === 4 && zOuterHint !== undefined) {
      clr = evalHintClearance(d * upS, d * upU, d, zOuterHint, cH, radiusM, rSq, out);
    } else {
      clr = evalRadialClearance(sampleWrappedHeight, ts0, s, u, cH, radiusM, rSq, upS, upU, d, out);
    }
    if (clr < winClr) {
      winClr = clr;
      winIdx = i;
    }
  }

  let lo = Math.max(0, winIdx - 1) * step;
  let hi = Math.min(4, winIdx + 1) * step;
  let x1 = hi - GOLDEN_PHI * (hi - lo);
  let x2 = lo + GOLDEN_PHI * (hi - lo);
  let f1 = evalRadialClearance(sampleWrappedHeight, ts0, s, u, cH, radiusM, rSq, upS, upU, x1, out);
  let f2 = evalRadialClearance(sampleWrappedHeight, ts0, s, u, cH, radiusM, rSq, upS, upU, x2, out);
  for (let it = 0; it < 8; it++) {
    if (f1 < f2) {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - GOLDEN_PHI * (hi - lo);
      f1 = evalRadialClearance(sampleWrappedHeight, ts0, s, u, cH, radiusM, rSq, upS, upU, x1, out);
    } else {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + GOLDEN_PHI * (hi - lo);
      f2 = evalRadialClearance(sampleWrappedHeight, ts0, s, u, cH, radiusM, rSq, upS, upU, x2, out);
    }
  }
}

/**
 * Signed 3D distance from the terrain height field to a capsule's bottom hemisphere
 * (foot at `(ts0, s, u, h)`, radius `radiusM`, sphere center at `h + radiusM`) and
 * cylindrical side wall above `h + radiusM`.
 *
 * Unlike a single center tangent plane `(h + r - g) * nh - r`, pointwise hemisphere
 * distance does not project convex downward bank faces backward over a flat top lip.
 */
export function sampleSurface(
  sampleNormalisedHeight: HeightSampler,
  sampleWrappedHeight: HeightSampler,
  ts0: number,
  s: number,
  u: number,
  h: number,
  radiusM: number,
  fwdS: number,
  fwdU: number,
  skipAirRefinement: boolean,
  out: SurfaceSample,
): void {
  const g = sampleNormalisedHeight(ts0, s, u);
  if (!Number.isFinite(g)) {
    out.clearance = Number.POSITIVE_INFINITY;
    out.ns = 0;
    out.nu = 0;
    out.nh = 1;
    out.underground = false;
    return;
  }
  const cH = h + radiusM;
  if (radiusM <= 0 && cH > g) {
    out.clearance = h - g;
    out.ns = 0;
    out.nu = 0;
    out.nh = 1;
    out.underground = false;
    return;
  }
  const rOuter = Math.max(0, radiusM - OUTER_RIM_INSET_M);
  const gradEps = radiusM > 0 ? Math.max(MIN_GRAD_EPS_M, rOuter) : 0.25;
  const invTwoEps = 1 / (2 * gradEps);

  const zPS = sampleWrappedHeight(ts0, s + gradEps, u);
  const zMS = sampleWrappedHeight(ts0, s - gradEps, u);
  const zPU = sampleWrappedHeight(ts0, s, u + gradEps);
  const zMU = sampleWrappedHeight(ts0, s, u - gradEps);
  const finiteCardinals =
    Number.isFinite(zPS) && Number.isFinite(zMS) && Number.isFinite(zPU) && Number.isFinite(zMU);
  const dhds = finiteCardinals ? (zPS - zMS) * invTwoEps : 0;
  const dhdu = finiteCardinals ? (zPU - zMU) * invTwoEps : 0;
  const rawGradSq = dhds * dhds + dhdu * dhdu;
  const gradSq = Number.isFinite(rawGradSq) ? rawGradSq : 0;

  // Deeply underground (sphere center itself at or below terrain directly underneath):
  // fall back to center tangent plane so vertical recovery pushes cleanly above ground.
  if (cH <= g) {
    const invLen = 1 / Math.sqrt(gradSq + 1);
    out.clearance = (cH - g) * invLen - radiusM;
    out.ns = -dhds * invLen;
    out.nu = -dhdu * invLen;
    out.nh = invLen;
    out.underground = true;
    return;
  }

  out.underground = false;
  out.clearance = h - g;
  out.ns = 0;
  out.nu = 0;
  out.nh = 1;

  if (radiusM <= 0) return;

  const rSq = radiusM * radiusM;
  if (gradEps <= radiusM) {
    considerHemispherePoint(gradEps, 0, zPS, cH, radiusM, rSq, out);
    considerHemispherePoint(-gradEps, 0, zMS, cH, radiusM, rSq, out);
    considerHemispherePoint(0, gradEps, zPU, cH, radiusM, rSq, out);
    considerHemispherePoint(0, -gradEps, zMU, cH, radiusM, rSq, out);
  }

  const curvS = finiteCardinals ? Math.abs(zPS + zMS - 2 * g) : 0;
  const curvU = finiteCardinals ? Math.abs(zPU + zMU - 2 * g) : 0;

  // Probe along the horizontal sweep direction (both mid-radius and outer rim) for ALL headings,
  // not only diagonals, so small bumps, crests, valleys, and walls inside (0, rOuter] cannot slip
  // between center and outer cardinal probes.
  let fwdTriggered = false;
  let zFwdOuter = 0;
  let zFwdMid = 0;
  let fwdCurv = 0;
  let fwdMinClr = Number.POSITIVE_INFINITY;
  if (rOuter > 0 && (fwdS !== 0 || fwdU !== 0)) {
    const prevClr = out.clearance;
    const isDiagonal = Math.abs(fwdS) > 1e-4 && Math.abs(fwdU) > 1e-4;
    if (isDiagonal) {
      const dx = fwdS * rOuter;
      const dy = fwdU * rOuter;
      zFwdOuter = sampleWrappedHeight(ts0, s + dx, u + dy);
      considerHemispherePoint(dx, dy, zFwdOuter, cH, radiusM, rSq, out);
    } else if (Math.abs(fwdS) >= Math.abs(fwdU)) {
      zFwdOuter = fwdS > 0 ? zPS : zMS;
    } else {
      zFwdOuter = fwdU > 0 ? zPU : zMU;
    }
    const midR = rOuter * 0.5;
    zFwdMid = sampleWrappedHeight(ts0, s + fwdS * midR, u + fwdU * midR);
    considerHemispherePoint(fwdS * midR, fwdU * midR, zFwdMid, cH, radiusM, rSq, out);
    const clrOuter = Number.isFinite(zFwdOuter)
      ? zFwdOuter >= cH
        ? rOuter - radiusM
        : Math.sqrt(rOuter * rOuter + (cH - zFwdOuter) * (cH - zFwdOuter)) - radiusM
      : Number.POSITIVE_INFINITY;
    const clrMid = Number.isFinite(zFwdMid)
      ? zFwdMid >= cH
        ? midR - radiusM
        : Math.sqrt(midR * midR + (cH - zFwdMid) * (cH - zFwdMid)) - radiusM
      : Number.POSITIVE_INFINITY;
    fwdMinClr = Math.min(h - g, clrOuter, clrMid);
    const fwdFinite = Number.isFinite(zFwdMid) && Number.isFinite(zFwdOuter);
    fwdCurv = fwdFinite ? Math.abs(zFwdMid - 0.5 * (g + zFwdOuter)) : 0;
    if (
      out.clearance < prevClr ||
      zFwdMid > g + CURVATURE_REFINE_M ||
      (gradSq <= SLOPE_HORIZ_SQ_EPS && zFwdOuter > g + CURVATURE_REFINE_M) ||
      ((zFwdMid > g || zFwdOuter > g) && fwdCurv > CURVATURE_REFINE_M)
    ) {
      fwdTriggered = true;
    }
  }

  if (
    skipAirRefinement &&
    out.clearance > AIR_SKIP_MARGIN_M + Math.max(curvS, curvU, fwdCurv) * 2
  ) {
    return;
  }

  // On non-flat terrain, evaluate the uphill planar tangent point; run corner refinement only
  // when local curvature or a steep uphill cardinal suggests a convex lip or concave crease.
  let wideUpS = 0;
  let wideUpU = 0;
  let hasWideUp = false;
  if (gradSq > SLOPE_HORIZ_SQ_EPS) {
    const gradLen = Math.sqrt(gradSq);
    const invLen = 1 / Math.sqrt(gradSq + 1);
    const upS = dhds / gradLen;
    const upU = dhdu / gradLen;
    wideUpS = upS;
    wideUpU = upU;
    hasWideUp = true;
    const dTan = radiusM * gradLen * invLen;
    const zTan = sampleWrappedHeight(ts0, s + dTan * upS, u + dTan * upU);
    considerHemispherePoint(dTan * upS, dTan * upU, zTan, cH, radiusM, rSq, out);

    const nonPlanarTan = Math.abs(zTan - (g + gradLen * dTan));
    if (
      skipAirRefinement &&
      out.clearance > AIR_SKIP_MARGIN_M + Math.max(curvS, curvU, fwdCurv, nonPlanarTan) * 2
    ) {
      return;
    }
    if (
      curvS > CURVATURE_REFINE_M ||
      curvU > CURVATURE_REFINE_M ||
      nonPlanarTan > CURVATURE_REFINE_M
    ) {
      const dMax = Math.min(
        rOuter > 0 ? rOuter : radiusM * 0.99,
        Math.max(dTan + 0.08, radiusM * 0.65),
      );
      refineUphillContact(
        sampleWrappedHeight,
        ts0,
        s,
        u,
        h,
        g,
        cH,
        radiusM,
        rSq,
        upS,
        upU,
        dMax,
        out,
      );
    }
  }

  // When horizontal sweeps cross a local ridge crest, valley crease, or bump,
  // the wide +-rOuter gradient can cancel out or invert sign. Probe a tight local gradient
  // at +-MIN_GRAD_EPS_M so the true local facet tangent contact is always found.
  if (
    (fwdS !== 0 || fwdU !== 0) &&
    rOuter > MIN_GRAD_EPS_M * 1.5 &&
    (curvS > CURVATURE_REFINE_M || curvU > CURVATURE_REFINE_M)
  ) {
    const fEps = MIN_GRAD_EPS_M;
    const fPS = sampleWrappedHeight(ts0, s + fEps, u);
    const fMS = sampleWrappedHeight(ts0, s - fEps, u);
    const fPU = sampleWrappedHeight(ts0, s, u + fEps);
    const fMU = sampleWrappedHeight(ts0, s, u - fEps);
    considerHemispherePoint(fEps, 0, fPS, cH, radiusM, rSq, out);
    considerHemispherePoint(-fEps, 0, fMS, cH, radiusM, rSq, out);
    considerHemispherePoint(0, fEps, fPU, cH, radiusM, rSq, out);
    considerHemispherePoint(0, -fEps, fMU, cH, radiusM, rSq, out);
    if (
      Number.isFinite(fPS) &&
      Number.isFinite(fMS) &&
      Number.isFinite(fPU) &&
      Number.isFinite(fMU)
    ) {
      const invTwoFine = 1 / (2 * fEps);
      const fDhds = (fPS - fMS) * invTwoFine;
      const fDhdu = (fPU - fMU) * invTwoFine;
      const fGradSq = fDhds * fDhds + fDhdu * fDhdu;
      if (Number.isFinite(fGradSq) && fGradSq > SLOPE_HORIZ_SQ_EPS) {
        const fGradLen = Math.sqrt(fGradSq);
        const fInvLen = 1 / Math.sqrt(fGradSq + 1);
        const fUpS = fDhds / fGradLen;
        const fUpU = fDhdu / fGradLen;
        const fDTan = radiusM * fGradLen * fInvLen;
        const zFineTan = sampleWrappedHeight(ts0, s + fDTan * fUpS, u + fDTan * fUpU);
        considerHemispherePoint(fDTan * fUpS, fDTan * fUpU, zFineTan, cH, radiusM, rSq, out);
        if (!hasWideUp || fUpS * wideUpS + fUpU * wideUpU < 0.85) {
          const dMax = Math.min(rOuter, Math.max(fDTan + 0.08, radiusM * 0.65));
          refineUphillContact(
            sampleWrappedHeight,
            ts0,
            s,
            u,
            h,
            g,
            cH,
            radiusM,
            rSq,
            fUpS,
            fUpU,
            dMax,
            out,
          );
        }
      }
    }
  }

  if (fwdTriggered && fwdMinClr <= out.clearance + Math.max(FWD_REFINE_MARGIN_M, fwdCurv * 2)) {
    refineUphillContact(
      sampleWrappedHeight,
      ts0,
      s,
      u,
      h,
      g,
      cH,
      radiusM,
      rSq,
      fwdS,
      fwdU,
      rOuter,
      out,
      zFwdMid,
      zFwdOuter,
    );
  }
}
