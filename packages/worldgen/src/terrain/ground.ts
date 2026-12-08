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
import { evalHeightNormalised, heightAt } from './layers.ts';

const ZERO_RADIUS_EPS_M = 0.05;
const INV_TWO_ZERO_EPS = 1 / (2 * ZERO_RADIUS_EPS_M);
const CONTACT_EPS_M = 1e-5;
const EMBED_EPS_M = 1e-4;
const BISECT_ITERS = 16;
const BISECT_TOL_M = 1e-5;
const MIN_LIFT_NH = 0.05;

// 8 rim directions on the capsule's lower-hemisphere footprint disk.
const SQRT1_2 = Math.SQRT1_2;
const RIM_DIRS_S: readonly number[] = [1, -1, 0, 0, SQRT1_2, SQRT1_2, -SQRT1_2, -SQRT1_2];
const RIM_DIRS_U: readonly number[] = [0, 0, 1, -1, SQRT1_2, -SQRT1_2, SQRT1_2, -SQRT1_2];
const RIM_FRAC = 0.85;
const RIM_DROP_FRAC = 1 - Math.sqrt(1 - RIM_FRAC * RIM_FRAC);
const PLANAR_ERR_M = 2e-4;
const PLANAR_CURV_M = 2e-3;
const REFINE_ITERS = 6;

interface SurfaceSample {
  /** Signed clearance along the contact normal (`>= 0` clear, `< 0` penetrating). */
  clearance: number;
  /** Minimum foot height `h` that clears the height field under the lower hemisphere. */
  minFootH: number;
  ns: number;
  nu: number;
  nh: number;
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
 * Signed clearance from a capsule (foot at `h`, lower hemisphere radius `radiusM`) to the
 * height field around `(ts0, s, u)`.
 *
 * Computes the lower-hemisphere support envelope:
 *   minFootH = max_{ox^2 + oy^2 <= r^2} ( g(s + ox, u + oy) - (r - sqrt(r^2 - ox^2 - oy^2)) )
 *
 * By the envelope theorem (and sphere-point contact geometry), the outward unit normal at the
 * maximizer `(ox, oy)` is `(-ox / r, -oy / r, sqrt(r^2 - d^2) / r)`, which equals the exact
 * normal of `minFootH(s, u)` on smooth slopes, concave creases, and convex bank lips alike.
 * On flat ground: `normal = (0, 0, 1)` and `clearance = h - heightAt(...)`.
 * On a planar slope: `minFootH = g + r * (1 / nh - 1)` and `clearance = (h + r - g) * nh - r`.
 */
function sampleSurface(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  radiusM: number,
  out: SurfaceSample,
): void {
  const g0 = evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES);
  if (radiusM <= 0) {
    const dhds =
      (heightAt(ctx, ts0, s + ZERO_RADIUS_EPS_M, u) -
        heightAt(ctx, ts0, s - ZERO_RADIUS_EPS_M, u)) *
      INV_TWO_ZERO_EPS;
    const dhdu =
      (heightAt(ctx, ts0, s, u + ZERO_RADIUS_EPS_M) -
        heightAt(ctx, ts0, s, u - ZERO_RADIUS_EPS_M)) *
      INV_TWO_ZERO_EPS;
    const invLen = 1 / Math.sqrt(dhds * dhds + dhdu * dhdu + 1);
    out.ns = -dhds * invLen;
    out.nu = -dhdu * invLen;
    out.nh = invLen;
    out.minFootH = g0;
    out.clearance = (h - g0) * invLen;
    return;
  }

  const r = radiusM;
  const r2 = r * r;
  const rimR = r * RIM_FRAC;
  const rimDrop = r * RIM_DROP_FRAC;

  let bestOx = 0;
  let bestOy = 0;
  let bestG = g0;
  let bestF = g0;

  // Evaluate 8 rim probes around the lower hemisphere; indices 0..3 are the cardinal (±s, ±u)
  // points reused below for the central gradient and curvature checks.
  let gPs = 0;
  let gMs = 0;
  let gPu = 0;
  let gMu = 0;
  for (let i = 0; i < 8; i++) {
    const ox = (RIM_DIRS_S[i] as number) * rimR;
    const oy = (RIM_DIRS_U[i] as number) * rimR;
    const gz = heightAt(ctx, ts0, s + ox, u + oy);
    if (i === 0) gPs = gz;
    else if (i === 1) gMs = gz;
    else if (i === 2) gPu = gz;
    else if (i === 3) gMu = gz;
    const fz = gz - rimDrop;
    if (fz > bestF) {
      bestF = fz;
      bestG = gz;
      bestOx = ox;
      bestOy = oy;
    }
  }

  const invTwoRim = 0.5 / rimR;
  const dhds = (gPs - gMs) * invTwoRim;
  const dhdu = (gPu - gMu) * invTwoRim;
  const grad2 = dhds * dhds + dhdu * dhdu;
  const curvS = gPs + gMs - 2 * g0;
  const curvU = gPu + gMu - 2 * g0;

  // Test the exact planar-slope contact point (oxP, oyP) = (r * dhds * nh0, r * dhdu * nh0).
  let isPlanar =
    Math.abs(curvS) < PLANAR_CURV_M &&
    Math.abs(curvU) < PLANAR_CURV_M &&
    bestOx === 0 &&
    bestOy === 0;
  if (grad2 > 1e-10) {
    const nh0 = 1 / Math.sqrt(grad2 + 1);
    const oxP = r * dhds * nh0;
    const oyP = r * dhdu * nh0;
    const gP = heightAt(ctx, ts0, s + oxP, u + oyP);
    const fP = gP - r * (1 - nh0);
    const fPlane = g0 + r * (1 / nh0 - 1);
    const planarMatch =
      Math.abs(fP - fPlane) < PLANAR_ERR_M &&
      Math.abs(curvS) < PLANAR_CURV_M &&
      Math.abs(curvU) < PLANAR_CURV_M;
    if (fP >= bestF - 1e-6) {
      bestF = fP;
      bestG = gP;
      bestOx = oxP;
      bestOy = oyP;
      isPlanar = planarMatch;
    } else {
      isPlanar = false;
    }
  }

  // On non-planar terrain (convex bank lips, concave creases, gullies, cliffs), refine the
  // maximizer on the disk with a shrinking 2D compass search aligned to the uphill/contour axes.
  if (!isPlanar) {
    let ax = 1;
    let ay = 0;
    if (grad2 > 1e-10) {
      const invGrad = 1 / Math.sqrt(grad2);
      ax = dhds * invGrad;
      ay = dhdu * invGrad;
    }
    let step = r * 0.25;
    for (let iter = 0; iter < REFINE_ITERS; iter++) {
      const baseOx = bestOx;
      const baseOy = bestOy;
      for (let d = 0; d < 4; d++) {
        let cx: number;
        let cy: number;
        if (d === 0) {
          cx = baseOx + step * ax;
          cy = baseOy + step * ay;
        } else if (d === 1) {
          cx = baseOx - step * ax;
          cy = baseOy - step * ay;
        } else if (d === 2) {
          cx = baseOx - step * ay;
          cy = baseOy + step * ax;
        } else {
          cx = baseOx + step * ay;
          cy = baseOy - step * ax;
        }
        let d2 = cx * cx + cy * cy;
        if (d2 > r2) {
          const scale = r / Math.sqrt(d2);
          cx *= scale;
          cy *= scale;
          d2 = r2;
        }
        const gz = heightAt(ctx, ts0, s + cx, u + cy);
        const fz = gz - (r - Math.sqrt(Math.max(0, r2 - d2)));
        if (fz > bestF) {
          bestF = fz;
          bestG = gz;
          bestOx = cx;
          bestOy = cy;
        }
      }
      step *= 0.5;
    }
  }

  const d2 = bestOx * bestOx + bestOy * bestOy;
  const dist = Math.sqrt(d2);
  out.minFootH = bestF;

  // Cylindrical side-wall contact: the capsule centre is above ground, and terrain at a
  // nonzero horizontal offset rises above the lower hemisphere's equator (h + r).
  if (g0 <= h + r && bestG > h + r && dist > 1e-6) {
    const invD = 1 / dist;
    out.ns = -bestOx * invD;
    out.nu = -bestOy * invD;
    out.nh = 0;
    out.clearance = dist - r;
    return;
  }

  const invR = 1 / r;
  const nh = Math.sqrt(Math.max(0, r2 - d2)) * invR;
  if (nh < MIN_LIFT_NH && g0 > h + r) {
    // Capsule centre is buried underground near a steep rim: use straight-up recovery normal.
    out.ns = 0;
    out.nu = 0;
    out.nh = 1;
    out.clearance = h - bestF;
    return;
  }
  out.ns = -bestOx * invR;
  out.nu = -bestOy * invR;
  out.nh = nh;
  out.clearance = nh > 0 ? (h - bestF) * nh : h - bestF;
}

/**
 * Build a `Ground` service backed by `ctx`'s height field.
 *
 * Conventions (aligned with `player-controller`):
 * - `from.h` and `to.h` are the capsule's **foot (bottom)** height above the datum (m).
 * - `hitNormal` is a unit vector in local `(s, u, h)` order (`[0, 0, 1]` on flat ground,
 *   `[0, ±1, 0]` at the rim walls `u = ±widthM / 2`).
 */
export function groundFor(ctx: RingContext): Ground {
  const c = ctx.spec.circumferenceM;
  const tilesAround0 = ctx.tilesAround0;
  const halfW = ctx.halfWidthM;
  const sample: SurfaceSample = { clearance: 0, minFootH: 0, ns: 0, nu: 0, nh: 1 };

  return {
    heightAt(ts0: number, s: number, u: number): number {
      return heightAt(ctx, ts0, s, u);
    },

    sweepCapsule(from: RingPos, to: RingPos, radiusM: number, _heightM: number): CapsuleHit {
      const r = Math.max(radiusM, 0);
      const f = normalisePos(from, c);
      const tPos = normalisePos(to, c);
      const ds = deltaPosS(f, tPos, c);
      const du = tPos.u - f.u;
      const dh = tPos.h - f.h;

      // Check rim wall bounds at u = ±(widthM / 2 - radiusM).
      const uLimit = Math.max(0, halfW - r);
      let tMax = 1;
      let rimNormal: readonly [number, number, number] | undefined;
      if (f.u > uLimit && du >= 0) {
        return {
          pos: { ts0: f.ts0, s: f.s, u: uLimit, h: f.h },
          hitNormal: [0, -1, 0],
        };
      }
      if (f.u < -uLimit && du <= 0) {
        return {
          pos: { ts0: f.ts0, s: f.s, u: -uLimit, h: f.h },
          hitNormal: [0, 1, 0],
        };
      }
      if (tPos.u > uLimit && du > 0) {
        tMax = Math.max(0, (uLimit - f.u) / du);
        rimNormal = [0, -1, 0];
      } else if (tPos.u < -uLimit && du < 0) {
        tMax = Math.max(0, (-uLimit - f.u) / du);
        rimNormal = [0, 1, 0];
      }

      const dist = Math.sqrt(ds * ds + du * du + dh * dh);
      sampleSurface(ctx, f.ts0, f.s, f.u, f.h, r, sample);
      const dot0 = ds * sample.ns + du * sample.nu + dh * sample.nh;

      if (dist === 0) {
        if (sample.clearance < -CONTACT_EPS_M) {
          if (sample.nh >= MIN_LIFT_NH) {
            const liftedH = f.h - sample.clearance / sample.nh;
            return {
              pos: { ts0: f.ts0, s: f.s, u: f.u, h: liftedH },
              hitNormal: [sample.ns, sample.nu, sample.nh],
            };
          }
          return {
            pos: f,
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        return { pos: f };
      }

      // Pure vertical sweep: horizontal position (ts0, s, u) is constant, so minFootH is fixed
      // and the contact height can be solved in one sampleSurface call instead of bisecting.
      if (ds === 0 && du === 0 && !rimNormal) {
        const minH = sample.minFootH;
        if (dh > 0) {
          if (sample.clearance < -EMBED_EPS_M && sample.nh >= MIN_LIFT_NH) {
            return {
              pos: { ts0: f.ts0, s: f.s, u: f.u, h: minH + dh },
            };
          }
          return { pos: tPos };
        }
        if (sample.nh < MIN_LIFT_NH && sample.clearance < -EMBED_EPS_M) {
          return {
            pos: f,
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        if (f.h < minH - EMBED_EPS_M) {
          return {
            pos: { ts0: f.ts0, s: f.s, u: f.u, h: minH },
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        if (f.h <= minH + CONTACT_EPS_M) {
          return {
            pos: f,
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        if (tPos.h < minH - CONTACT_EPS_M) {
          // Re-sample normal at contact height `minH` if initial sample was a side-wall hit.
          if (sample.nh < MIN_LIFT_NH) {
            sampleSurface(ctx, f.ts0, f.s, f.u, minH, r, sample);
          }
          return {
            pos: { ts0: f.ts0, s: f.s, u: f.u, h: minH },
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        return { pos: tPos };
      }

      let start = f;
      let target = tPos;
      // Resolve initial penetration regardless of movement direction before searching for a
      // new contact, so upward sweeps from underground never stay stuck inside the surface.
      if (sample.clearance < -EMBED_EPS_M) {
        if (sample.nh >= MIN_LIFT_NH) {
          const lift = -sample.clearance / sample.nh;
          const lifted: RingPos = { ts0: f.ts0, s: f.s, u: f.u, h: f.h + lift };
          if (dot0 <= 0) {
            return {
              pos: lifted,
              hitNormal: [sample.ns, sample.nu, sample.nh],
            };
          }
          start = lifted;
          target = normalisePos(
            { ts0: lifted.ts0, s: lifted.s + ds, u: lifted.u + du, h: lifted.h + dh },
            c,
          );
        } else if (dot0 <= 0) {
          // Embedded against a vertical wall and pushing into it: block without lifting onto it.
          return {
            pos: f,
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
      } else if (sample.clearance <= CONTACT_EPS_M && dot0 < -1e-6) {
        // Resting on the surface and pushing straight into it: block immediately.
        return {
          pos: f,
          hitNormal: [sample.ns, sample.nu, sample.nh],
        };
      }

      // Step along [0, tMax] fine enough not to tunnel through slopes or local bumps.
      const stepLen = Math.max(0.1, r * 0.5);
      const steps = Math.max(1, Math.min(256, Math.ceil((dist * tMax) / stepLen)));
      let tPrev = 0;

      for (let i = 1; i <= steps; i++) {
        const ti = (tMax * i) / steps;
        const p = posAtFraction(start, ds, du, dh, ti, tilesAround0);
        sampleSurface(ctx, p.ts0, p.s, p.u, p.h, r, sample);
        if (sample.clearance < -CONTACT_EPS_M) {
          // Refine first contact inside [tPrev, ti] by bisection, keeping the penetrating
          // contact normal at `hi` so sharp ramps and vertical walls report their own normal.
          let lo = tPrev;
          let hi = ti;
          let hitNs = sample.ns;
          let hitNu = sample.nu;
          let hitNh = sample.nh;
          for (let b = 0; b < BISECT_ITERS && dist * (hi - lo) > BISECT_TOL_M; b++) {
            const mid = (lo + hi) * 0.5;
            const pm = posAtFraction(start, ds, du, dh, mid, tilesAround0);
            sampleSurface(ctx, pm.ts0, pm.s, pm.u, pm.h, r, sample);
            if (sample.clearance >= 0) {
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
