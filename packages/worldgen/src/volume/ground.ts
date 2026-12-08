// Ground terrain service adapter backed by VolumeStore (docs/tasks/m2-digging-volume.md).
// Delegates untouched columns and swept capsule bounds straight to M1 `groundFor(ctx)`.
import {
  type CapsuleHit,
  deltaPosS,
  floorMod,
  type Ground,
  normalisePos,
  type RingPos,
} from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { groundFor } from '../terrain/ground.ts';
import { heightAt } from '../terrain/layers.ts';
import { sampleVolumeInto } from './field.ts';
import { baseFoundationHeightAt } from './foundation.ts';
import {
  chunksAround0,
  normaliseSU,
  VOLUME_BAND_M,
  VOLUME_CHUNK_SPAN_M,
  type VolumeSample,
  type VolumeStore,
} from './types.ts';

const GRAD_EPS_M = 0.2;
const SURFACE_SCAN_STEP_M = 0.5;
const SURFACE_BISECT_ITERS = 16;
const PUSH_ITERS = 6;
const MIN_SUBSTEP_M = 0.08;
const MAX_SWEEP_STEPS = 512;
const MAX_CAPSULE_PROBES = 16;
const MAX_OPEN_AIR_GRAD = 16;
const CONTACT_EPS_M = 1e-4;

const sScratch: VolumeSample = { densityM: 0, material: 0 };
const sTmp: VolumeSample = { densityM: 0, material: 0 };
const nScratch: [number, number, number] = [0, 0, 1];

function isFinitePos(pos: RingPos): boolean {
  return (
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function columnHasEdit(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  padM: number,
): { minH: number; maxH: number } | null {
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(padM)
  ) {
    return null;
  }
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const totalChunks = chunksAround0(ctx);
  const sAbs = norm.ts0 * 64 + norm.s;
  const csMin = Math.floor((sAbs - padM) / VOLUME_CHUNK_SPAN_M);
  const csMax = Math.floor((sAbs + padM) / VOLUME_CHUNK_SPAN_M);
  const cuMin = Math.floor((u - padM) / VOLUME_CHUNK_SPAN_M);
  const cuMax = Math.floor((u + padM) / VOLUME_CHUNK_SPAN_M);
  if (
    !Number.isSafeInteger(csMin) ||
    !Number.isSafeInteger(csMax + 1) ||
    !Number.isSafeInteger(cuMin) ||
    !Number.isSafeInteger(cuMax + 1)
  ) {
    return null;
  }
  let minCh = Number.POSITIVE_INFINITY;
  let maxCh = Number.NEGATIVE_INFINITY;
  for (let cu = cuMin; cu <= cuMax; cu++) {
    for (let csRaw = csMin; csRaw <= csMax; csRaw++) {
      const span = store.getColumnSpan(floorMod(csRaw, totalChunks), cu);
      if (span) {
        if (span.minCh < minCh) minCh = span.minCh;
        if (span.maxCh > maxCh) maxCh = span.maxCh;
      }
    }
  }
  if (minCh > maxCh) return null;
  return {
    minH: minCh * VOLUME_CHUNK_SPAN_M - padM,
    maxH: (maxCh + 1) * VOLUME_CHUNK_SPAN_M + padM,
  };
}

function aabbTouchesEdits(
  ctx: RingContext,
  store: VolumeStore,
  from: RingPos,
  dsTotal: number,
  toU: number,
  minH: number,
  maxH: number,
  padM: number,
): boolean {
  const totalChunks = chunksAround0(ctx);
  const s0 = from.ts0 * 64 + from.s;
  const sLo = Math.min(s0, s0 + dsTotal) - padM;
  const sHi = Math.max(s0, s0 + dsTotal) + padM;
  const csMin = Math.floor(sLo / VOLUME_CHUNK_SPAN_M);
  const csMax = Math.floor(sHi / VOLUME_CHUNK_SPAN_M);
  const cuMin = Math.floor((Math.min(from.u, toU) - padM) / VOLUME_CHUNK_SPAN_M);
  const cuMax = Math.floor((Math.max(from.u, toU) + padM) / VOLUME_CHUNK_SPAN_M);
  const chMin = Math.floor((minH - padM) / VOLUME_CHUNK_SPAN_M);
  const chMax = Math.floor((maxH + padM) / VOLUME_CHUNK_SPAN_M);
  if (
    !Number.isFinite(csMin) ||
    !Number.isFinite(csMax) ||
    !Number.isFinite(cuMin) ||
    !Number.isFinite(cuMax) ||
    !Number.isFinite(chMin) ||
    !Number.isFinite(chMax)
  ) {
    return false;
  }
  const sSpan = csMax - csMin + 1;
  const uSpan = cuMax - cuMin + 1;
  const sIter = Math.min(sSpan, totalChunks);
  const safeGridBounds =
    Number.isSafeInteger(csMin) &&
    Number.isSafeInteger(csMax) &&
    Number.isSafeInteger(csMin + sIter) &&
    Number.isSafeInteger(cuMin) &&
    Number.isSafeInteger(cuMax + 1);
  if (!safeGridBounds || sIter * uSpan > store.editedChunkCount) {
    const coversAllS =
      sSpan >= totalChunks || !Number.isSafeInteger(csMin) || !Number.isSafeInteger(csMax);
    const startCs = coversAllS ? 0 : floorMod(csMin, totalChunks);
    const endCs = coversAllS ? totalChunks - 1 : floorMod(csMax, totalChunks);
    const edited = store.listEditedChunks();
    for (let i = 0; i < edited.length; i++) {
      const k = edited[i];
      if (k === undefined) continue;
      if (k.cu < cuMin || k.cu > cuMax || k.ch < chMin || k.ch > chMax) continue;
      if (
        coversAllS ||
        (startCs <= endCs ? k.cs >= startCs && k.cs <= endCs : k.cs >= startCs || k.cs <= endCs)
      ) {
        return true;
      }
    }
    return false;
  }
  const csEnd = csMin + sIter - 1;
  for (let cu = cuMin; cu <= cuMax; cu++) {
    for (let csRaw = csMin; csRaw <= csEnd; csRaw++) {
      const span = store.getColumnSpan(floorMod(csRaw, totalChunks), cu);
      if (span && span.maxCh >= chMin && span.minCh <= chMax) return true;
    }
  }
  return false;
}

function densityAt(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
): number {
  return sampleVolumeInto(ctx, store, ts0, s, u, h, sTmp).densityM;
}

const PROBE_BISECT_ITERS = 10;

function gradAndNormalInto(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  out: [number, number, number],
): number {
  // Density is positive inside solid, so the negative gradient points from solid into open air.
  const gx = -(
    densityAt(ctx, store, ts0, s + GRAD_EPS_M, u, h) -
    densityAt(ctx, store, ts0, s - GRAD_EPS_M, u, h)
  );
  const gy = -(
    densityAt(ctx, store, ts0, s, u + GRAD_EPS_M, h) -
    densityAt(ctx, store, ts0, s, u - GRAD_EPS_M, h)
  );
  const gz = -(
    densityAt(ctx, store, ts0, s, u, h + GRAD_EPS_M) -
    densityAt(ctx, store, ts0, s, u, h - GRAD_EPS_M)
  );
  const len = Math.sqrt(gx * gx + gy * gy + gz * gz);
  if (len <= 1e-9) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 1;
    return 0;
  }
  const inv = 1 / len;
  out[0] = gx * inv;
  out[1] = gy * inv;
  out[2] = gz * inv;
  return len / (2 * GRAD_EPS_M);
}

function spherePenetrationInto(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  radiusM: number,
  outNormal: [number, number, number],
): number {
  const d = sampleVolumeInto(ctx, store, ts0, s, u, h, sScratch).densityM;
  if (d < -(radiusM * MAX_OPEN_AIR_GRAD + CONTACT_EPS_M)) {
    return 0;
  }
  const gradLen = gradAndNormalInto(ctx, store, ts0, s, u, h, outNormal);
  const scale = Math.max(1, gradLen);
  if (d >= 0) {
    return d / scale + radiusM;
  }
  if (d + radiusM * scale <= CONTACT_EPS_M) {
    return 0;
  }
  const nx = outNormal[0];
  const ny = outNormal[1];
  const nz = outNormal[2];
  // Confirm the sphere boundary facing straight down the gradient intersects solid so steep
  // non-Euclidean heightfield slopes resolve geometrically without triggering on steep air ramps.
  const dSurf = densityAt(ctx, store, ts0, s - nx * radiusM, u - ny * radiusM, h - nz * radiusM);
  if (dSurf <= 0) {
    return 0;
  }
  let lo = 0;
  let hi = radiusM;
  for (let i = 0; i < PROBE_BISECT_ITERS; i++) {
    const mid = (lo + hi) * 0.5;
    if (densityAt(ctx, store, ts0, s - nx * mid, u - ny * mid, h - nz * mid) > 0) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return radiusM - hi;
}

/**
 * Wraps the existing `Ground` service seam with sparse volume queries from `store`. Untouched
 * columns and capsule sweeps outside edited chunk AABBs delegate verbatim to `base ?? groundFor(ctx)`.
 * Inside edited regions, vertical capsule sweeps move under overhangs and inside shafts without
 * snapping upward to an untouched roof height field.
 */
export function groundWithVolume(ctx: RingContext, store: VolumeStore, base?: Ground): Ground {
  const fallback = base ?? groundFor(ctx);
  const tilesAround = ctx.tilesAround0;

  return {
    heightAt(ts0: number, s: number, u: number): number {
      if (store.editedChunkCount === 0) return fallback.heightAt(ts0, s, u);
      const range = columnHasEdit(ctx, store, ts0, s, u, 1);
      if (!range) return fallback.heightAt(ts0, s, u);

      const baseH = heightAt(ctx, ts0, s, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, s, u, baseH);
      const topH = Math.max(baseH + 1, range.maxH + 1);
      const botH = Math.max(foundH, range.minH - 1);

      let prevH = topH;
      let prevD = sampleVolumeInto(ctx, store, ts0, s, u, prevH, sScratch).densityM;
      if (prevD >= 0) return baseH;

      for (let h = topH - SURFACE_SCAN_STEP_M; h >= botH; h -= SURFACE_SCAN_STEP_M) {
        const d = sampleVolumeInto(ctx, store, ts0, s, u, h, sScratch).densityM;
        if (d >= 0) {
          let airH = prevH;
          let solidH = h;
          for (let i = 0; i < SURFACE_BISECT_ITERS; i++) {
            const mid = (airH + solidH) * 0.5;
            if (sampleVolumeInto(ctx, store, ts0, s, u, mid, sScratch).densityM >= 0) {
              solidH = mid;
            } else {
              airH = mid;
            }
          }
          return solidH;
        }
        prevH = h;
        prevD = d;
      }
      if (prevD < 0 && botH > foundH && baseH < botH) return baseH;
      return foundH;
    },

    sweepCapsule(from: RingPos, to: RingPos, radiusM: number, heightM: number): CapsuleHit {
      const circ = ctx.spec.circumferenceM;
      if (
        !isFinitePos(from) ||
        !isFinitePos(to) ||
        !Number.isFinite(radiusM) ||
        !Number.isFinite(heightM)
      ) {
        return {
          pos: isFinitePos(from) ? normalisePos(from, circ) : { ts0: 0, s: 0, u: 0, h: 0 },
        };
      }
      if (store.editedChunkCount === 0) {
        return fallback.sweepCapsule(from, to, radiusM, heightM);
      }
      const nFrom = normalisePos(from, circ);
      const nTo = normalisePos(to, circ);
      const dsTotal = deltaPosS(nFrom, nTo, circ);
      const duTotal = nTo.u - nFrom.u;
      const dhTotal = nTo.h - nFrom.h;
      const r = Math.max(0.05, radiusM);
      const uLimit = Math.max(0, ctx.halfWidthM - Math.max(radiusM, 0));
      let tMax = 1;
      let rimNormal: readonly [number, number, number] | undefined;
      if (nFrom.u > uLimit && duTotal >= 0) {
        return {
          pos: { ts0: nFrom.ts0, s: nFrom.s, u: uLimit, h: nFrom.h },
          hitNormal: [0, -1, 0],
        };
      }
      if (nFrom.u < -uLimit && duTotal <= 0) {
        return {
          pos: { ts0: nFrom.ts0, s: nFrom.s, u: -uLimit, h: nFrom.h },
          hitNormal: [0, 1, 0],
        };
      }
      if (nTo.u > uLimit && duTotal > 0) {
        tMax = Math.max(0, (uLimit - nFrom.u) / duTotal);
        rimNormal = [0, -1, 0];
      } else if (nTo.u < -uLimit && duTotal < 0) {
        tMax = Math.max(0, (-uLimit - nFrom.u) / duTotal);
        rimNormal = [0, 1, 0];
      }

      const dsMove = dsTotal * tMax;
      const duMove = duTotal * tMax;
      const dhMove = dhTotal * tMax;
      const totalH = Math.max(2 * r, heightM);
      const minH = Math.min(nFrom.h, nFrom.h + dhMove);
      const maxH = Math.max(nFrom.h, nFrom.h + dhMove) + totalH;
      if (
        !aabbTouchesEdits(
          ctx,
          store,
          nFrom,
          dsMove,
          nFrom.u + duMove,
          minH,
          maxH,
          r + VOLUME_BAND_M,
        )
      ) {
        return fallback.sweepCapsule(from, to, radiusM, heightM);
      }

      if (!Number.isFinite(dsMove) || !Number.isFinite(duMove) || !Number.isFinite(dhMove)) {
        return { pos: nFrom };
      }
      const maxDelta = Math.max(Math.abs(dsMove), Math.abs(duMove), Math.abs(dhMove));
      let travel = 0;
      if (maxDelta > 0) {
        const sNorm = dsMove / maxDelta;
        const uNorm = duMove / maxDelta;
        const hNorm = dhMove / maxDelta;
        travel = maxDelta * Math.sqrt(sNorm * sNorm + uNorm * uNorm + hNorm * hNorm);
      }
      if (!Number.isFinite(travel)) {
        return { pos: nFrom };
      }
      const maxStep = Math.max(MIN_SUBSTEP_M, r * 0.4);
      const rawSteps = Math.ceil(travel / maxStep);
      const steps =
        !Number.isFinite(rawSteps) || rawSteps > MAX_SWEEP_STEPS
          ? MAX_SWEEP_STEPS
          : Math.max(1, rawSteps);
      const invSteps = 1 / steps;
      const axisSpan = totalH - 2 * r;
      const rawProbes = axisSpan <= 1e-4 ? 1 : Math.ceil(axisSpan / r) + 1;
      const probeCount =
        !Number.isFinite(rawProbes) || rawProbes > MAX_CAPSULE_PROBES
          ? MAX_CAPSULE_PROBES
          : Math.max(axisSpan <= 1e-4 ? 1 : 2, rawProbes);

      let curTs0 = nFrom.ts0;
      let curS = nFrom.s;
      let curU = nFrom.u;
      let curH = nFrom.h;
      let hit = false;
      let hitNx = 0;
      let hitNy = 0;
      let hitNz = 1;

      const stepDs = dsMove * invSteps;
      const stepDu = duMove * invSteps;
      const stepDh = dhMove * invSteps;

      for (let st = 0; st < steps; st++) {
        const moved = normaliseSU(tilesAround, curTs0, curS + stepDs);
        curTs0 = moved.ts0;
        curS = moved.s;
        curU += stepDu;
        curH += stepDh;

        for (let iter = 0; iter < PUSH_ITERS; iter++) {
          let worstPen = 0;
          let worstNx = 0;
          let worstNy = 0;
          let worstNz = 1;
          for (let p = 0; p < probeCount; p++) {
            const frac = probeCount === 1 ? 0 : p / (probeCount - 1);
            const ph = curH + r + frac * axisSpan;
            const pen = spherePenetrationInto(ctx, store, curTs0, curS, curU, ph, r, nScratch);
            if (pen > worstPen) {
              worstPen = pen;
              worstNx = nScratch[0];
              worstNy = nScratch[1];
              worstNz = nScratch[2];
            }
          }
          if (worstPen <= CONTACT_EPS_M) break;
          const push = worstPen + CONTACT_EPS_M;
          const pushed = normaliseSU(tilesAround, curTs0, curS + worstNx * push);
          curTs0 = pushed.ts0;
          curS = pushed.s;
          curU += worstNy * push;
          curH += worstNz * push;
          hit = true;
          hitNx = worstNx;
          hitNy = worstNy;
          hitNz = worstNz;
          if (curU > uLimit) {
            curU = uLimit;
            hitNx = 0;
            hitNy = -1;
            hitNz = 0;
          } else if (curU < -uLimit) {
            curU = -uLimit;
            hitNx = 0;
            hitNy = 1;
            hitNz = 0;
          }
        }
      }

      if (curU > uLimit) {
        curU = uLimit;
        hit = true;
        hitNx = 0;
        hitNy = -1;
        hitNz = 0;
      } else if (curU < -uLimit) {
        curU = -uLimit;
        hit = true;
        hitNx = 0;
        hitNy = 1;
        hitNz = 0;
      } else if (!hit && rimNormal !== undefined) {
        curU = rimNormal[1] < 0 ? uLimit : -uLimit;
        hit = true;
        hitNx = rimNormal[0];
        hitNy = rimNormal[1];
        hitNz = rimNormal[2];
      }

      const pos: RingPos = { ts0: curTs0, s: curS, u: curU, h: curH };
      return hit ? { pos, hitNormal: [hitNx, hitNy, hitNz] } : { pos };
    },
  };
}
