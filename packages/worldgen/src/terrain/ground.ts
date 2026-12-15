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
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { type SurfaceSample, sampleSurface } from './ground-surface.ts';
import {
  computeRimBoundsInto,
  createRingSweepSampler,
  createSweepProbeCache,
  type HeightSampler,
  type RimBoundsOut,
  type RingSweepSampler,
} from './ground-sweep-cache.ts';

export type { HeightSampler };

const CONTACT_EPS_M = 1e-5;
const EMBED_EPS_M = 1e-4;
const BISECT_ITERS = 20;
const BISECT_POS_TOL_M = 2e-5;
const WALKABLE_RESOLVE_NH = 0.5;

function posAtFractionInto(
  from: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
  tilesAround0: number,
  out: RingPos,
): void {
  const sOff = from.s + ds * t;
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  const rawTs = from.ts0 + carry;
  out.ts0 = rawTs >= 0 && rawTs < tilesAround0 ? rawTs : floorMod(rawTs, tilesAround0);
  out.s = s;
  out.u = from.u + du * t;
  out.h = from.h + dh * t;
}

function copyRingPos(p: RingPos): RingPos {
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
}

function assignRingPos(src: RingPos, dst: RingPos): void {
  dst.ts0 = src.ts0;
  dst.s = src.s;
  dst.u = src.u;
  dst.h = src.h;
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

function safeNormaliseGroundPosInto(
  p: RingPos,
  circumferenceM: number,
  tilesAround0: number,
  out: RingPos,
): void {
  if (
    p.ts0 >= 0 &&
    p.ts0 < tilesAround0 &&
    Number.isInteger(p.ts0) &&
    p.s >= 0 &&
    p.s < TILE_BASE_M
  ) {
    assignRingPos(p, out);
    return;
  }
  const raw = p.ts0 * TILE_BASE_M + p.s;
  if (Number.isFinite(raw)) {
    const n = normalisePos(p, circumferenceM);
    if (isFinitePos(n)) {
      assignRingPos(n, out);
      return;
    }
  }
  const ts0 = floorMod(p.ts0, tilesAround0);
  const s = floorMod(p.s, circumferenceM);
  const n = normalisePos({ ts0, s, u: p.u, h: p.h }, circumferenceM);
  if (isFinitePos(n)) {
    assignRingPos(n, out);
  } else {
    out.ts0 = 0;
    out.s = 0;
    out.u = p.u;
    out.h = p.h;
  }
}

function clampU(u: number, uLimit: number): number {
  if (u > uLimit) return uLimit;
  if (u < -uLimit) return -uLimit;
  return u;
}

function resolvePenetrationInto(
  f: RingPos,
  sample: SurfaceSample,
  circumferenceM: number,
  tilesAround0: number,
  uLimit: number,
  out: RingPos,
): void {
  if (sample.underground || sample.nh >= WALKABLE_RESOLVE_NH) {
    out.ts0 = f.ts0;
    out.s = f.s;
    out.u = clampU(f.u, uLimit);
    out.h = f.h - sample.clearance / Math.max(sample.nh, 0.05);
    return;
  }
  const push = -sample.clearance;
  const sOff = f.s + push * sample.ns;
  if (sOff >= 0 && sOff < TILE_BASE_M && f.ts0 >= 0 && f.ts0 < tilesAround0) {
    out.ts0 = f.ts0;
    out.s = sOff;
    out.u = clampU(f.u + push * sample.nu, uLimit);
    out.h = f.h + push * sample.nh;
    return;
  }
  const n = normalisePos(
    {
      ts0: f.ts0,
      s: sOff,
      u: clampU(f.u + push * sample.nu, uLimit),
      h: f.h + push * sample.nh,
    },
    circumferenceM,
  );
  assignRingPos(n, out);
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
  return groundFromHeightImpl(
    circumferenceM,
    halfWidthM,
    sampleWrappedHeight,
    sampleNormalisedHeight,
  );
}

function groundFromHeightImpl(
  circumferenceM: number,
  halfWidthM: number,
  sampleWrappedHeight: HeightSampler,
  sampleNormalisedHeight: HeightSampler = sampleWrappedHeight,
  sweepSampler?: RingSweepSampler,
  immutable = false,
): Ground {
  const resolvedWrapped: HeightSampler =
    typeof sampleWrappedHeight === 'function' ? sampleWrappedHeight : () => 0;
  const resolvedNormalised: HeightSampler =
    typeof sampleNormalisedHeight === 'function' ? sampleNormalisedHeight : resolvedWrapped;
  const probeCache = createSweepProbeCache(resolvedNormalised, resolvedWrapped);
  if (immutable) probeCache.beginSweep();
  const cachedNorm = probeCache.cachedNormalised;
  const cachedWrap = probeCache.cachedWrapped;
  const validDims =
    Number.isFinite(circumferenceM) &&
    circumferenceM > 0 &&
    Number.isFinite(halfWidthM) &&
    halfWidthM >= 0;
  const tilesAround0 = validDims ? Math.round(circumferenceM / TILE_BASE_M) : 0;
  const sample: SurfaceSample = { clearance: 0, ns: 0, nu: 0, nh: 1, underground: false };
  const scrFrom: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const scrTo: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const scrStart: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const scrTarget: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const scrProbe: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const scrRim: RimBoundsOut = { blocked: false, blockedU: 0, blockedSide: 0, tMax: 1, rimSide: 0 };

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
        return { pos: copyRingPos(from) };
      }
      safeNormaliseGroundPosInto(from, circumferenceM, tilesAround0, scrFrom);
      if (!isFinitePos(to)) {
        return { pos: copyRingPos(scrFrom) };
      }
      safeNormaliseGroundPosInto(to, circumferenceM, tilesAround0, scrTo);
      const ds = deltaPosS(scrFrom, scrTo, circumferenceM);
      const du = scrTo.u - scrFrom.u;
      const dh = scrTo.h - scrFrom.h;

      // Check rim wall bounds at u = ±(widthM / 2 - radiusM).
      const uLimit = Math.max(0, halfWidthM - r);
      if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) {
        if (scrFrom.u > uLimit) {
          return {
            pos: { ts0: scrFrom.ts0, s: scrFrom.s, u: uLimit, h: scrFrom.h },
            hitNormal: [0, -1, 0],
          };
        }
        if (scrFrom.u < -uLimit) {
          return {
            pos: { ts0: scrFrom.ts0, s: scrFrom.s, u: -uLimit, h: scrFrom.h },
            hitNormal: [0, 1, 0],
          };
        }
        return { pos: copyRingPos(scrFrom) };
      }
      computeRimBoundsInto(scrFrom.u, scrTo.u, du, uLimit, scrRim);
      if (scrRim.blocked) {
        return {
          pos: { ts0: scrFrom.ts0, s: scrFrom.s, u: scrRim.blockedU, h: scrFrom.h },
          hitNormal: [0, scrRim.blockedSide, 0],
        };
      }
      let tMax = scrRim.tMax;
      let rimSide = scrRim.rimSide;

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
      if (!immutable) probeCache.beginSweep();
      sweepSampler?.beginSweep(scrFrom, ds, du, r);
      const sampleAt = (p: RingPos, skipAirRefinement: boolean): void => {
        sampleSurface(
          cachedNorm,
          cachedWrap,
          p.ts0,
          p.s,
          p.u,
          p.h,
          r,
          fwdS,
          fwdU,
          skipAirRefinement,
          sample,
        );
      };
      try {
        sampleAt(scrFrom, false);
        const dot0 = ds * sample.ns + du * sample.nu + dh * sample.nh;

        if (dist === 0) {
          if (sample.clearance < -CONTACT_EPS_M) {
            resolvePenetrationInto(scrFrom, sample, circumferenceM, tilesAround0, uLimit, scrStart);
            return isFinitePos(scrStart)
              ? { pos: copyRingPos(scrStart), hitNormal: [sample.ns, sample.nu, sample.nh] }
              : { pos: copyRingPos(scrFrom) };
          }
          return { pos: copyRingPos(scrFrom) };
        }

        let shifted = false;
        let cStart = sample.clearance;
        // Resolve initial penetration before searching for a new contact so underground or
        // lip-skimming sweeps never stall at t = 0 with a negative initial clearance.
        if (sample.clearance < -EMBED_EPS_M) {
          resolvePenetrationInto(scrFrom, sample, circumferenceM, tilesAround0, uLimit, scrStart);
          if (!isFinitePos(scrStart)) {
            return { pos: copyRingPos(scrFrom) };
          }
          if (dot0 <= 0) {
            return {
              pos: copyRingPos(scrStart),
              hitNormal: [sample.ns, sample.nu, sample.nh],
            };
          }
          posAtFractionInto(scrStart, ds, du, dh, 1, tilesAround0, scrTarget);
          shifted = true;
          cStart = Number.NaN;
        } else if (sample.clearance <= CONTACT_EPS_M && dot0 < -1e-6) {
          // Resting on the surface and pushing straight into it: block immediately.
          return {
            pos: copyRingPos(scrFrom),
            hitNormal: [sample.ns, sample.nu, sample.nh],
          };
        } else if (sample.clearance < -CONTACT_EPS_M) {
          // Grazing negative clearance (-EMBED_EPS_M <= clearance < -CONTACT_EPS_M) moving
          // tangentially/outward: nudge start out to zero clearance so root-finding stays bracketed.
          resolvePenetrationInto(scrFrom, sample, circumferenceM, tilesAround0, uLimit, scrStart);
          if (!isFinitePos(scrStart)) {
            return { pos: copyRingPos(scrFrom) };
          }
          posAtFractionInto(scrStart, ds, du, dh, 1, tilesAround0, scrTarget);
          shifted = true;
          cStart = Number.NaN;
        } else {
          assignRingPos(scrFrom, scrStart);
          assignRingPos(scrTo, scrTarget);
        }

        // If penetration recovery shifted `start.u` laterally, recompute rim-wall clamping
        // against the shifted sweep so the capsule can never overshoot ±uLimit (#641).
        if (shifted) {
          if (!isFinitePos(scrTarget)) {
            return { pos: copyRingPos(scrStart) };
          }
          computeRimBoundsInto(scrStart.u, scrStart.u + du, du, uLimit, scrRim);
          if (scrRim.blocked) {
            return {
              pos: { ts0: scrStart.ts0, s: scrStart.s, u: scrRim.blockedU, h: scrStart.h },
              hitNormal: [0, scrRim.blockedSide, 0],
            };
          }
          tMax = scrRim.tMax;
          rimSide = scrRim.rimSide;
        }
        if (tMax === 0 && rimSide !== 0) {
          return { pos: copyRingPos(scrStart), hitNormal: [0, rimSide, 0] };
        }

        // Step along [0, tMax] fine enough not to tunnel through slopes or local bumps.
        const stepLen = Math.max(0.1, r * 0.5);
        const travel = dist * tMax;
        const steps = Number.isFinite(travel)
          ? Math.max(1, Math.min(256, Math.ceil(travel / stepLen)))
          : 256;
        let tPrev = 0;
        let cPrev = cStart;

        for (let i = 1; i <= steps; i++) {
          const ti = (tMax * i) / steps;
          posAtFractionInto(scrStart, ds, du, dh, ti, tilesAround0, scrProbe);
          sampleAt(scrProbe, true);
          if (sample.clearance < -CONTACT_EPS_M) {
            // Refine first contact inside [tPrev, ti] using Illinois secant + midpoint safeguard,
            // keeping the normal from the penetrating (`hi`) side for discontinuous step walls.
            let hitNs = sample.ns;
            let hitNu = sample.nu;
            let hitNh = sample.nh;
            let lo = tPrev;
            let hi = ti;
            let cLo = cPrev;
            let cHi = sample.clearance;
            if (!Number.isFinite(cLo)) {
              posAtFractionInto(scrStart, ds, du, dh, lo, tilesAround0, scrProbe);
              sampleAt(scrProbe, false);
              cLo = sample.clearance;
              if (cLo < -1e-9) {
                hi = lo;
                cHi = cLo;
                hitNs = sample.ns;
                hitNu = sample.nu;
                hitNh = sample.nh;
              }
            }
            const tolT = Number.isFinite(dist) && dist > 0 ? BISECT_POS_TOL_M / dist : 0;
            let side = 0;
            for (let b = 0; b < BISECT_ITERS; b++) {
              const dt = hi - lo;
              if (dt <= tolT) break;
              const useSecant =
                Number.isFinite(cLo) &&
                Number.isFinite(cHi) &&
                cLo > cHi + 1e-12 &&
                cLo >= -1e-9 &&
                cHi < -1e-9 &&
                (b & 3) !== 3;
              let mid = 0.5 * (lo + hi);
              if (useSecant) {
                const alpha = cLo / (cLo - cHi);
                if (alpha > 0.05 && alpha < 0.95) mid = lo + alpha * dt;
              }
              posAtFractionInto(scrStart, ds, du, dh, mid, tilesAround0, scrProbe);
              sampleAt(scrProbe, false);
              const cm = sample.clearance;
              if (cm >= -1e-9) {
                lo = mid;
                cLo = cm;
                if (side === -1 && Number.isFinite(cHi)) cHi *= 0.5;
                side = -1;
              } else {
                hi = mid;
                cHi = cm;
                hitNs = sample.ns;
                hitNu = sample.nu;
                hitNh = sample.nh;
                if (side === 1 && Number.isFinite(cLo)) cLo *= 0.5;
                side = 1;
              }
            }
            posAtFractionInto(scrStart, ds, du, dh, lo, tilesAround0, scrProbe);
            return {
              pos: copyRingPos(scrProbe),
              hitNormal: [hitNs, hitNu, hitNh],
            };
          }
          tPrev = ti;
          cPrev = sample.clearance;
        }

        if (rimSide !== 0) {
          posAtFractionInto(scrStart, ds, du, dh, tMax, tilesAround0, scrProbe);
          return {
            pos: copyRingPos(scrProbe),
            hitNormal: [0, rimSide, 0],
          };
        }
        return { pos: copyRingPos(scrTarget) };
      } finally {
        sweepSampler?.endSweep();
      }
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
  const sampler = createRingSweepSampler(ctx);
  return groundFromHeightImpl(
    ctx.spec.circumferenceM,
    ctx.halfWidthM,
    sampler.sampleWrapped,
    sampler.sampleNormalised,
    sampler,
    true,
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
