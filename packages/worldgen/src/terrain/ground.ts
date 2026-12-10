// Ground terrain service seam (design 10 & 21): adapts RingContext to core's Ground
// interface so the player controller never reads worldgen directly.
import {
  type CapsuleHit,
  deltaPosS,
  floorMod,
  type Ground,
  normalisePos,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { evalHeightNormalised, ringV1HeightAt } from './layers.ts';

const MIN_GRAD_EPS_M = 0.05;
const CONTACT_EPS_M = 1e-5;
const EMBED_EPS_M = 1e-4;
const BISECT_ITERS = 20;
const WALKABLE_RESOLVE_NH = 0.5;
const SLOPE_HORIZ_SQ_EPS = 1e-6;
const CURVATURE_REFINE_M = 0.0003;
const GOLDEN_PHI = 0.6180339887498949;
const OUTER_RIM_INSET_M = 1e-4;

export type HeightSampler = (ts0: number, s: number, u: number) => number;

interface SurfaceSample {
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
): void {
  const step = dMax * 0.25;
  let winIdx = 0;
  let winClr = h - g;
  for (let i = 1; i <= 4; i++) {
    const clr = evalRadialClearance(
      sampleWrappedHeight,
      ts0,
      s,
      u,
      cH,
      radiusM,
      rSq,
      upS,
      upU,
      step * i,
      out,
    );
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

function posAtFraction(
  from: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
  tilesAround0: number,
): RingPos {
  const sOff = from.s + ds * t;
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  return {
    ts0: floorMod(from.ts0 + carry, tilesAround0),
    s,
    u: from.u + du * t,
    h: from.h + dh * t,
  };
}

/**
 * Signed 3D distance from the terrain height field to a capsule's bottom hemisphere
 * (foot at `(ts0, s, u, h)`, radius `radiusM`, sphere center at `h + radiusM`) and
 * cylindrical side wall above `h + radiusM`.
 *
 * Unlike a single center tangent plane `(h + r - g) * nh - r`, pointwise hemisphere
 * distance does not project convex downward bank faces backward over a flat top lip.
 */
function sampleSurface(
  sampleNormalisedHeight: HeightSampler,
  sampleWrappedHeight: HeightSampler,
  ts0: number,
  s: number,
  u: number,
  h: number,
  radiusM: number,
  fwdS: number,
  fwdU: number,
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

  const cH = h + radiusM;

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
  if (rOuter > 0 && (fwdS !== 0 || fwdU !== 0)) {
    const prevClr = out.clearance;
    const isDiagonal = Math.abs(fwdS) > 1e-4 && Math.abs(fwdU) > 1e-4;
    let zFwdOuter: number;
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
    const zFwdMid = sampleWrappedHeight(ts0, s + fwdS * midR, u + fwdU * midR);
    considerHemispherePoint(fwdS * midR, fwdU * midR, zFwdMid, cH, radiusM, rSq, out);
    const fwdFinite = Number.isFinite(zFwdMid) && Number.isFinite(zFwdOuter);
    const fwdCurv = fwdFinite ? Math.abs(zFwdMid - 0.5 * (g + zFwdOuter)) : 0;
    if (
      out.clearance < prevClr ||
      zFwdMid > g + CURVATURE_REFINE_M ||
      (gradSq <= SLOPE_HORIZ_SQ_EPS && zFwdOuter > g + CURVATURE_REFINE_M) ||
      ((zFwdMid > g || zFwdOuter > g) && fwdCurv > CURVATURE_REFINE_M)
    ) {
      fwdTriggered = true;
    }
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

  if (fwdTriggered) {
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
    );
  }
}

function scaledNorm3(a: number, b: number, c: number): number {
  const aa = Math.abs(a);
  const ab = Math.abs(b);
  const ac = Math.abs(c);
  const maxAbs = Math.max(aa, ab, ac);
  if (maxAbs === 0) return 0;
  const sa = aa / maxAbs;
  const sb = ab / maxAbs;
  const sc = ac / maxAbs;
  return maxAbs * Math.sqrt(sa * sa + sb * sb + sc * sc);
}

function isFinitePos(p: RingPos | null | undefined): p is RingPos {
  return (
    !!p &&
    typeof p === 'object' &&
    !Array.isArray(p) &&
    Number.isFinite(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h)
  );
}

function safeNormaliseGroundPos(p: RingPos, circumferenceM: number, tilesAround0: number): RingPos {
  const raw = p.ts0 * TILE_BASE_M + p.s;
  if (Number.isFinite(raw)) {
    const n = normalisePos(p, circumferenceM);
    if (isFinitePos(n)) return n;
  }
  const ts0 = floorMod(p.ts0, tilesAround0);
  const s = floorMod(p.s, circumferenceM);
  const n = normalisePos({ ts0, s, u: p.u, h: p.h }, circumferenceM);
  return isFinitePos(n) ? n : { ts0: 0, s: 0, u: p.u, h: p.h };
}

function clampU(u: number, uLimit: number): number {
  if (u > uLimit) return uLimit;
  if (u < -uLimit) return -uLimit;
  return u;
}

function resolvePenetration(
  f: RingPos,
  sample: SurfaceSample,
  circumferenceM: number,
  uLimit: number,
): RingPos {
  if (sample.underground || sample.nh >= WALKABLE_RESOLVE_NH) {
    return {
      ts0: f.ts0,
      s: f.s,
      u: clampU(f.u, uLimit),
      h: f.h - sample.clearance / Math.max(sample.nh, 0.05),
    };
  }
  const push = -sample.clearance;
  return normalisePos(
    {
      ts0: f.ts0,
      s: f.s + push * sample.ns,
      u: clampU(f.u + push * sample.nu, uLimit),
      h: f.h + push * sample.nh,
    },
    circumferenceM,
  );
}

function computeRimBounds(
  origin: RingPos,
  destU: number,
  du: number,
  uLimit: number,
): { blocked?: CapsuleHit; tMax: number; rimNormal?: readonly [number, number, number] } {
  if (origin.u > uLimit && du >= 0) {
    return {
      blocked: {
        pos: { ts0: origin.ts0, s: origin.s, u: uLimit, h: origin.h },
        hitNormal: [0, -1, 0],
      },
      tMax: 0,
    };
  }
  if (origin.u < -uLimit && du <= 0) {
    return {
      blocked: {
        pos: { ts0: origin.ts0, s: origin.s, u: -uLimit, h: origin.h },
        hitNormal: [0, 1, 0],
      },
      tMax: 0,
    };
  }
  if (destU > uLimit && du > 0) {
    return {
      tMax: Math.max(0, (uLimit - origin.u) / du),
      rimNormal: [0, -1, 0],
    };
  }
  if (destU < -uLimit && du < 0) {
    return {
      tMax: Math.max(0, (-uLimit - origin.u) / du),
      rimNormal: [0, 1, 0],
    };
  }
  return { tMax: 1 };
}

/**
 * Build a `Ground` service backed by explicit height samplers (used by `groundFor` and unit tests).
 */
export function groundFromHeight(
  circumferenceM: number,
  halfWidthM: number,
  sampleWrappedHeight: HeightSampler,
  sampleNormalisedHeight: HeightSampler = sampleWrappedHeight,
): Ground {
  const resolvedWrapped: HeightSampler =
    typeof sampleWrappedHeight === 'function' ? sampleWrappedHeight : () => 0;
  const resolvedNormalised: HeightSampler =
    typeof sampleNormalisedHeight === 'function' ? sampleNormalisedHeight : resolvedWrapped;
  const validDims =
    Number.isFinite(circumferenceM) &&
    circumferenceM > 0 &&
    Number.isFinite(halfWidthM) &&
    halfWidthM >= 0;
  const tilesAround0 = validDims ? Math.round(circumferenceM / TILE_BASE_M) : 0;
  const sample: SurfaceSample = { clearance: 0, ns: 0, nu: 0, nh: 1, underground: false };

  return {
    heightAt(ts0: number, s: number, u: number): number {
      return resolvedWrapped(ts0, s, u);
    },

    sweepCapsule(from: RingPos, to: RingPos, radiusM: number, _heightM: number): CapsuleHit {
      const r = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
      if (!isFinitePos(from)) {
        return { pos: { ts0: 0, s: 0, u: 0, h: 0 } };
      }
      if (!validDims || !(tilesAround0 > 0)) {
        return { pos: { ts0: from.ts0, s: from.s, u: from.u, h: from.h } };
      }
      const f = safeNormaliseGroundPos(from, circumferenceM, tilesAround0);
      if (!isFinitePos(to)) {
        return { pos: f };
      }
      const tPos = safeNormaliseGroundPos(to, circumferenceM, tilesAround0);
      const ds = deltaPosS(f, tPos, circumferenceM);
      const du = tPos.u - f.u;
      const dh = tPos.h - f.h;

      // Check rim wall bounds at u = ±(widthM / 2 - radiusM).
      const uLimit = Math.max(0, halfWidthM - r);
      if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) {
        if (f.u > uLimit) {
          return {
            pos: { ts0: f.ts0, s: f.s, u: uLimit, h: f.h },
            hitNormal: [0, -1, 0],
          };
        }
        if (f.u < -uLimit) {
          return {
            pos: { ts0: f.ts0, s: f.s, u: -uLimit, h: f.h },
            hitNormal: [0, 1, 0],
          };
        }
        return { pos: f };
      }
      const initialRim = computeRimBounds(f, tPos.u, du, uLimit);
      if (initialRim.blocked) return initialRim.blocked;
      let tMax = initialRim.tMax;
      let rimNormal = initialRim.rimNormal;

      const dist = scaledNorm3(ds, du, dh);
      const horizMax = Math.max(Math.abs(ds), Math.abs(du));
      let fwdS = 0;
      let fwdU = 0;
      if (horizMax > 0) {
        const hs = ds / horizMax;
        const hu = du / horizMax;
        const hUnit = Math.sqrt(hs * hs + hu * hu);
        if (horizMax * hUnit > 1e-6) {
          fwdS = hs / hUnit;
          fwdU = hu / hUnit;
        }
      }
      sampleSurface(
        resolvedNormalised,
        resolvedWrapped,
        f.ts0,
        f.s,
        f.u,
        f.h,
        r,
        fwdS,
        fwdU,
        sample,
      );
      const dot0 = ds * sample.ns + du * sample.nu + dh * sample.nh;

      if (dist === 0) {
        if (sample.clearance < -CONTACT_EPS_M) {
          const resolved = resolvePenetration(f, sample, circumferenceM, uLimit);
          return isFinitePos(resolved)
            ? { pos: resolved, hitNormal: [sample.ns, sample.nu, sample.nh] }
            : { pos: f };
        }
        return { pos: f };
      }

      let start = f;
      let target = tPos;
      // Resolve initial penetration before searching for a new contact so underground or
      // lip-skimming sweeps never stall at t = 0 with a negative initial clearance.
      if (sample.clearance < -EMBED_EPS_M) {
        const lifted = resolvePenetration(f, sample, circumferenceM, uLimit);
        if (!isFinitePos(lifted)) {
          return { pos: f };
        }
        if (dot0 <= 0) {
          return {
            pos: lifted,
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        start = lifted;
        target = normalisePos(
          { ts0: lifted.ts0, s: lifted.s + ds, u: lifted.u + du, h: lifted.h + dh },
          circumferenceM,
        );
      } else if (sample.clearance <= CONTACT_EPS_M && dot0 < -1e-6) {
        // Resting on the surface and pushing straight into it: block immediately.
        return {
          pos: f,
          hitNormal: [sample.ns, sample.nu, sample.nh],
        };
      } else if (sample.clearance < -CONTACT_EPS_M) {
        // Grazing negative clearance (-EMBED_EPS_M <= clearance < -CONTACT_EPS_M) moving
        // tangentially/outward: nudge start out to zero clearance so bisection stays well-bracketed.
        const nudged = resolvePenetration(f, sample, circumferenceM, uLimit);
        if (!isFinitePos(nudged)) {
          return { pos: f };
        }
        start = nudged;
        target = normalisePos(
          { ts0: start.ts0, s: start.s + ds, u: start.u + du, h: start.h + dh },
          circumferenceM,
        );
      }

      // If penetration recovery shifted `start.u` laterally, recompute rim-wall clamping
      // against the shifted sweep so the capsule can never overshoot ±uLimit (#641).
      if (start !== f) {
        if (!isFinitePos(target)) {
          return { pos: start };
        }
        const shiftedRim = computeRimBounds(start, start.u + du, du, uLimit);
        if (shiftedRim.blocked) return shiftedRim.blocked;
        tMax = shiftedRim.tMax;
        rimNormal = shiftedRim.rimNormal;
      }
      if (tMax === 0 && rimNormal) {
        return { pos: start, hitNormal: rimNormal };
      }

      // Step along [0, tMax] fine enough not to tunnel through slopes or local bumps.
      const stepLen = Math.max(0.1, r * 0.5);
      const travel = dist * tMax;
      const steps = Number.isFinite(travel)
        ? Math.max(1, Math.min(256, Math.ceil(travel / stepLen)))
        : 256;
      let tPrev = 0;

      for (let i = 1; i <= steps; i++) {
        const ti = (tMax * i) / steps;
        const p = posAtFraction(start, ds, du, dh, ti, tilesAround0);
        sampleSurface(
          resolvedNormalised,
          resolvedWrapped,
          p.ts0,
          p.s,
          p.u,
          p.h,
          r,
          fwdS,
          fwdU,
          sample,
        );
        if (sample.clearance < -CONTACT_EPS_M) {
          // Refine first contact inside [tPrev, ti] by bisection, keeping the normal from the
          // penetrating (`hi`) side so discontinuous vertical steps report their wall normal.
          let hitNs = sample.ns;
          let hitNu = sample.nu;
          let hitNh = sample.nh;
          let lo = tPrev;
          let hi = ti;
          for (let b = 0; b < BISECT_ITERS; b++) {
            const mid = (lo + hi) * 0.5;
            const pm = posAtFraction(start, ds, du, dh, mid, tilesAround0);
            sampleSurface(
              resolvedNormalised,
              resolvedWrapped,
              pm.ts0,
              pm.s,
              pm.u,
              pm.h,
              r,
              fwdS,
              fwdU,
              sample,
            );
            if (sample.clearance >= -1e-9) {
              lo = mid;
            } else {
              hi = mid;
              hitNs = sample.ns;
              hitNu = sample.nu;
              hitNh = sample.nh;
            }
          }
          const hitPos = posAtFraction(start, ds, du, dh, lo, tilesAround0);
          return {
            pos: hitPos,
            hitNormal: [hitNs, hitNu, hitNh],
          };
        }
        tPrev = ti;
      }

      if (rimNormal) {
        return {
          pos: posAtFraction(start, ds, du, dh, tMax, tilesAround0),
          hitNormal: rimNormal,
        };
      }
      return { pos: target };
    },
  };
}

/** Non-dispatching canonical `ring-v1` Ground service (used by `ringV1Generator`). */
export function ringV1GroundFor(ctx: RingContext): Ground {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    return groundFromHeight(0, 0, () => 0);
  }
  return groundFromHeight(
    ctx.spec.circumferenceM,
    ctx.halfWidthM,
    (ts0, s, u) => ringV1HeightAt(ctx, ts0, s, u),
    (ts0, s, u) => evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES),
  );
}

/**
 * Build a `Ground` service backed by `ctx`'s height field.
 * Dispatches to the active pluggable `WorldGenerator` when `ctx.spec` is non-default.
 *
 * Conventions (aligned with `player-controller`):
 * - `from.h` and `to.h` are the capsule's **foot (bottom)** height above the datum (m).
 * - `hitNormal` is a unit vector in local `(s, u, h)` order (`[0, 0, 1]` on flat ground,
 *   `[0, ±1, 0]` at the rim walls `u = ±widthM / 2`).
 */
export function groundFor(ctx: RingContext): Ground {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    return groundFromHeight(0, 0, () => 0);
  }
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom) return custom.groundFor(ctx);
  return ringV1GroundFor(ctx);
}
