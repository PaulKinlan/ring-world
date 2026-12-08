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

const NORMAL_EPS_M = 0.5;
const INV_TWO_EPS = 1 / (2 * NORMAL_EPS_M);
const CONTACT_EPS_M = 1e-5;
const EMBED_EPS_M = 1e-4;
const BISECT_ITERS = 20;

interface SurfaceSample {
  clearance: number;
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
 * Signed clearance from a capsule's bottom hemisphere (foot at `h`, radius `radiusM`)
 * to the local tangent plane of the height field at `(ts0, s, u)`.
 * On flat ground: `normal = (0, 0, 1)` and `clearance = h - heightAt(...)`.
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
  const g = evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES);
  const dhds =
    (heightAt(ctx, ts0, s + NORMAL_EPS_M, u) - heightAt(ctx, ts0, s - NORMAL_EPS_M, u)) *
    INV_TWO_EPS;
  const dhdu =
    (heightAt(ctx, ts0, s, u + NORMAL_EPS_M) - heightAt(ctx, ts0, s, u - NORMAL_EPS_M)) *
    INV_TWO_EPS;
  const invLen = 1 / Math.sqrt(dhds * dhds + dhdu * dhdu + 1);
  const ns = -dhds * invLen;
  const nu = -dhdu * invLen;
  const nh = invLen;
  out.clearance = (h + radiusM - g) * nh - radiusM;
  out.ns = ns;
  out.nu = nu;
  out.nh = nh;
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
  const sample: SurfaceSample = { clearance: 0, ns: 0, nu: 0, nh: 1 };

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
          const liftedH = f.h - sample.clearance / sample.nh;
          return {
            pos: { ts0: f.ts0, s: f.s, u: f.u, h: liftedH },
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        }
        return { pos: f };
      }

      let start = f;
      let target = tPos;
      // Resolve initial penetration regardless of movement direction before searching for a
      // new contact, so upward sweeps from underground never stay stuck inside the surface.
      if (sample.clearance < -EMBED_EPS_M) {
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
          // Refine first contact inside [tPrev, ti] by bisection.
          let lo = tPrev;
          let hi = ti;
          for (let b = 0; b < BISECT_ITERS; b++) {
            const mid = (lo + hi) * 0.5;
            const pm = posAtFraction(start, ds, du, dh, mid, tilesAround0);
            sampleSurface(ctx, pm.ts0, pm.s, pm.u, pm.h, r, sample);
            if (sample.clearance >= 0) lo = mid;
            else hi = mid;
          }
          const hitPos = posAtFraction(start, ds, du, dh, lo, tilesAround0);
          sampleSurface(ctx, hitPos.ts0, hitPos.s, hitPos.u, hitPos.h, r, sample);
          return {
            pos: hitPos,
            hitNormal: [sample.ns, sample.nu, sample.nh],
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
