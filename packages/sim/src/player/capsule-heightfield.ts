// Analytic height-field Ground stand-in with swept hemispherical-cap clearance probes.
import { type CapsuleHit, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import {
  type HeightFn,
  MAX_SWEEP_STEPS,
  MIN_STEP_SQ,
  MIN_WALKABLE_NORMAL_H,
  safeFinite,
  wrapOrSanitise,
} from './capsule-types.ts';
import { isFiniteRingPos, isValidCircumference, wrapPlayerDeltaS } from './geom.ts';

interface ClearanceSample {
  clearance: number;
  ns: number;
  nu: number;
  nh: number;
}

const RIM_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

function considerHemispherePoint(
  dx: number,
  dy: number,
  z: number,
  cH: number,
  radiusM: number,
  rSq: number,
  out: ClearanceSample,
): void {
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

/**
 * Analytic height-field `Ground` stand-in implementing `heightAt` and `sweepCapsule`
 * against an arbitrary height function, wrapping cleanly across `s = 0`.
 */
export function createHeightFieldGround(heightFn: HeightFn, circumferenceM: number): Ground {
  const hasRing = isValidCircumference(circumferenceM);
  const tiles = hasRing ? circumferenceM / TILE_BASE_M : 0;
  const samplePos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const clr0: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const clr1: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const clrMid: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const slopeScratch: ClearanceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };
  const resolvedStart: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let slopeDhds = 0;
  let slopeDhdu = 0;

  function evalHeight(ts0: number, s: number, u: number): number {
    if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return 0;
    if (s >= 0 && s < TILE_BASE_M) return safeFinite(heightFn(ts0, s, u), 0);
    const carry = Math.floor(s / TILE_BASE_M);
    let ns = s - carry * TILE_BASE_M;
    const validTiles = hasRing && Number.isFinite(tiles) && tiles > 0;
    const sumTs = ts0 + carry;
    let nt = validTiles
      ? Number.isFinite(sumTs)
        ? sumTs % tiles
        : ((ts0 % tiles) + (carry % tiles)) % tiles
      : sumTs;
    if (!Number.isFinite(nt) || !Number.isFinite(ns)) return 0;
    if (validTiles && nt < 0) nt += tiles;
    if (ns >= TILE_BASE_M) {
      ns = 0;
      nt = validTiles ? (nt + 1) % tiles : nt + 1;
    } else if (ns < 0) {
      ns = 0;
    }
    return safeFinite(heightFn(nt, ns, u), 0);
  }

  function surfaceNormalAt(
    ts0: number,
    s: number,
    u: number,
    out: ClearanceSample,
    eps = 0.05,
  ): void {
    const dhds = (evalHeight(ts0, s + eps, u) - evalHeight(ts0, s - eps, u)) / (2 * eps);
    const dhdu = (evalHeight(ts0, s, u + eps) - evalHeight(ts0, s, u - eps)) / (2 * eps);
    const inv = 1 / Math.hypot(dhds, dhdu, 1);
    out.ns = -dhds * inv;
    out.nu = -dhdu * inv;
    out.nh = inv;
    slopeDhds = dhds;
    slopeDhdu = dhdu;
  }

  function evalRadial(
    ts0: number,
    s: number,
    u: number,
    upS: number,
    upU: number,
    cH: number,
    radiusM: number,
    rSq: number,
    d: number,
    out: ClearanceSample,
  ): number {
    const dx = d * upS;
    const dy = d * upU;
    const z = evalHeight(ts0, s + dx, u + dy);
    considerHemispherePoint(dx, dy, z, cH, radiusM, rSq, out);
    if (z >= cH) return d - radiusM;
    const dz = cH - z;
    return Math.sqrt(d * d + dz * dz) - radiusM;
  }

  function evalClearance(
    ts0: number,
    s: number,
    u: number,
    footH: number,
    radiusM: number,
    out: ClearanceSample,
  ): void {
    const h0 = evalHeight(ts0, s, u);
    const cH = footH + radiusM;

    if (cH <= h0) {
      surfaceNormalAt(ts0, s, u, out);
      out.clearance = (cH - h0) * out.nh - radiusM;
      return;
    }

    out.clearance = footH - h0;
    out.ns = 0;
    out.nu = 0;
    out.nh = 1;
    if (radiusM <= 0) return;

    const rSq = radiusM * radiusM;

    const refineDirection = (upS: number, upU: number, dMax: number): void => {
      const step = dMax * 0.25;
      let winIdx = 0;
      let winClr = footH - h0;
      for (let i = 1; i <= 4; i++) {
        const clr = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, step * i, out);
        if (clr < winClr) {
          winClr = clr;
          winIdx = i;
        }
      }

      // Golden-section refine around the best bracket so C0 corners track to sub-millimetre precision.
      let lo = Math.max(0, winIdx - 1) * step;
      let hi = Math.min(4, winIdx + 1) * step;
      const phi = 0.6180339887498949;
      let x1 = hi - phi * (hi - lo);
      let x2 = lo + phi * (hi - lo);
      let f1 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x1, out);
      let f2 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x2, out);
      for (let g = 0; g < 8; g++) {
        if (f1 < f2) {
          hi = x2;
          x2 = x1;
          f2 = f1;
          x1 = hi - phi * (hi - lo);
          f1 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x1, out);
        } else {
          lo = x1;
          x1 = x2;
          f1 = f2;
          x2 = lo + phi * (hi - lo);
          f2 = evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, x2, out);
        }
      }
    };

    // Probe along local uphill gradient so tilted planes match exact tangent clearance
    // and convex corners roll smoothly without raising flat plateaus.
    surfaceNormalAt(ts0, s, u, slopeScratch);
    const dhds = slopeDhds;
    const dhdu = slopeDhdu;
    const gradSq = dhds * dhds + dhdu * dhdu;
    if (gradSq > 1e-6) {
      const gradLen = Math.sqrt(gradSq);
      const upS = dhds / gradLen;
      const upU = dhdu / gradLen;
      const dTan = radiusM * gradLen * slopeScratch.nh;
      const dMax = Math.min(radiusM * 0.99, Math.max(dTan + 0.08, radiusM * 0.65));
      evalRadial(ts0, s, u, upS, upU, cH, radiusM, rSq, dTan, out);
      refineDirection(upS, upU, dMax);
    }

    // Check 8 points on both inner (0.7*r) and outer (r - 1e-4) capsule footprint rims to catch
    // sharp creases and vertical walls entering from outside the inner probe ring.
    const r = radiusM * 0.7;
    const rOuter = Math.max(0, radiusM - 1e-4);
    let bestUphillOx = 0;
    let bestUphillOy = 0;
    let hasUphillRim = false;
    let outerDirS = 0;
    let outerDirU = 0;
    let outerMaxZ = h0;
    let outerTriggered = false;
    for (let i = 0; i < RIM_DIRS.length; i++) {
      const dir = RIM_DIRS[i] as readonly [number, number];
      const ox = dir[0] * r;
      const oy = dir[1] * r;
      const hr = evalHeight(ts0, s + ox, u + oy);
      const prevClr = out.clearance;
      considerHemispherePoint(ox, oy, hr, cH, radiusM, rSq, out);
      if (hr > h0 + 1e-4 && out.clearance <= prevClr) {
        bestUphillOx = ox;
        bestUphillOy = oy;
        hasUphillRim = true;
      }
      if (rOuter > r) {
        const odx = dir[0] * rOuter;
        const ody = dir[1] * rOuter;
        const ohr = evalHeight(ts0, s + odx, u + ody);
        const prevOuter = out.clearance;
        considerHemispherePoint(odx, ody, ohr, cH, radiusM, rSq, out);
        if ((out.clearance < prevOuter || (gradSq <= 1e-6 && ohr > h0 + 1e-4)) && ohr > outerMaxZ) {
          outerMaxZ = ohr;
          outerDirS = dir[0];
          outerDirU = dir[1];
          outerTriggered = true;
        }
      }
    }
    if (outerTriggered) {
      refineDirection(outerDirS, outerDirU, rOuter);
    }
    if (hasUphillRim) {
      // Sample the local uphill slope tangent at an uphill rim contact so concave folds
      // (such as flat ground meeting a 60-degree ramp) resolve against the steep ramp face.
      surfaceNormalAt(ts0, s + bestUphillOx, u + bestUphillOy, slopeScratch);
      const rds = slopeDhds;
      const rdu = slopeDhdu;
      const rGradSq = rds * rds + rdu * rdu;
      if (rGradSq > 1e-4) {
        const rLen = Math.sqrt(rGradSq);
        const rDTan = radiusM * rLen * slopeScratch.nh;
        const tx = (rds / rLen) * rDTan;
        const ty = (rdu / rLen) * rDTan;
        considerHemispherePoint(tx, ty, evalHeight(ts0, s + tx, u + ty), cH, radiusM, rSq, out);
      }
    }
  }

  function posAt(from: RingPos, ds: number, du: number, dh: number, t: number, out: RingPos): void {
    out.ts0 = from.ts0;
    out.s = from.s + ds * t;
    out.u = from.u + du * t;
    out.h = from.h + dh * t;
    wrapPos(out, circumferenceM);
  }

  return {
    heightAt(ts0: number, s: number, u: number): number {
      return evalHeight(ts0, s, u);
    },
    sweepCapsule(from: RingPos, to: RingPos, radiusM: number): CapsuleHit {
      if (
        !hasRing ||
        !isFiniteRingPos(from) ||
        !isFiniteRingPos(to) ||
        !Number.isFinite(radiusM) ||
        radiusM <= 0
      ) {
        return { pos: wrapOrSanitise(to, circumferenceM) };
      }
      const ds = wrapPlayerDeltaS(from, to, circumferenceM);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const dist = Math.hypot(ds, du, dh);

      if (!Number.isFinite(dist) || dist * dist < MIN_STEP_SQ) {
        const copy: RingPos = { ts0: to.ts0, s: to.s, u: to.u, h: to.h };
        return { pos: hasRing ? wrapPos(copy, circumferenceM) : copy };
      }

      evalClearance(from.ts0, from.s, from.u, from.h, radiusM, clr0);
      const gap0 = clr0.clearance;
      const dot0 = ds * clr0.ns + du * clr0.nu + dh * clr0.nh;

      // Already penetrating or touching and moving inward.
      if (gap0 <= 1e-6 && dot0 < -1e-6) {
        // Lift onto the surface only for walkable floor contacts; never lift onto a vertical wall/cliff.
        const resolvedH =
          clr0.nh >= MIN_WALKABLE_NORMAL_H
            ? Math.max(from.h, from.h - clr0.clearance / clr0.nh)
            : from.h;
        return {
          pos: wrapPos({ ts0: from.ts0, s: from.s, u: from.u, h: resolvedH }, circumferenceM),
          hitNormal: [clr0.ns, clr0.nu, clr0.nh],
        };
      }

      resolvedStart.ts0 = from.ts0;
      resolvedStart.s = from.s;
      resolvedStart.u = from.u;
      resolvedStart.h = from.h;
      if (gap0 < -1e-6) {
        if (clr0.nh >= MIN_WALKABLE_NORMAL_H) {
          resolvedStart.h = from.h - gap0 / clr0.nh;
        } else {
          const push = -gap0;
          resolvedStart.s += push * clr0.ns;
          resolvedStart.u += push * clr0.nu;
          resolvedStart.h += push * clr0.nh;
          wrapPos(resolvedStart, circumferenceM);
        }
      }

      // March along the sweep in steps at most half the capsule radius so fast motion never tunnels,
      // capped at MAX_SWEEP_STEPS so pathological giant sweeps cannot hang the worker thread.
      const maxStep = Math.max(0.15, radiusM * 0.5);
      const rawSteps = Math.ceil(dist / maxStep);
      const steps =
        Number.isFinite(rawSteps) && rawSteps > 0
          ? Math.min(MAX_SWEEP_STEPS, rawSteps)
          : MAX_SWEEP_STEPS;
      let prevT = 0;

      for (let i = 1; i <= steps; i++) {
        const curT = i / steps;
        posAt(resolvedStart, ds, du, dh, curT, samplePos);
        evalClearance(samplePos.ts0, samplePos.s, samplePos.u, samplePos.h, radiusM, clr1);

        if (clr1.clearance < -1e-6) {
          // Binary search [prevT, curT] to find the first contact point (~10 um precision).
          let lo = prevT;
          let hi = curT;
          for (let b = 0; b < 14; b++) {
            const mid = 0.5 * (lo + hi);
            posAt(resolvedStart, ds, du, dh, mid, samplePos);
            evalClearance(samplePos.ts0, samplePos.s, samplePos.u, samplePos.h, radiusM, clrMid);
            if (clrMid.clearance < 0) {
              hi = mid;
              clr1.clearance = clrMid.clearance;
              clr1.ns = clrMid.ns;
              clr1.nu = clrMid.nu;
              clr1.nh = clrMid.nh;
            } else {
              lo = mid;
            }
          }
          // `lo` is the furthest non-penetrating point along the swept segment [from, to].
          // Preserve its interpolated height directly so wall/cliff contacts never lift onto the obstacle.
          posAt(resolvedStart, ds, du, dh, lo, samplePos);
          return {
            pos: {
              ts0: samplePos.ts0,
              s: samplePos.s,
              u: samplePos.u,
              h: samplePos.h,
            },
            hitNormal: [clr1.ns, clr1.nu, clr1.nh],
          };
        }
        prevT = curT;
      }

      if (gap0 < -1e-6) {
        posAt(resolvedStart, ds, du, dh, 1, samplePos);
        return { pos: { ...samplePos } };
      }
      const copy: RingPos = { ts0: to.ts0, s: to.s, u: to.u, h: to.h };
      return { pos: hasRing ? wrapPos(copy, circumferenceM) : copy };
    },
  };
}
