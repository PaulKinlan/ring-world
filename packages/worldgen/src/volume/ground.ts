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
const CONTACT_EPS_M = 1e-4;

const sScratch: VolumeSample = { densityM: 0, material: 0 };
const sTmp: VolumeSample = { densityM: 0, material: 0 };
const nScratch: [number, number, number] = [0, 0, 1];

function columnHasEdit(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  padM: number,
): { minH: number; maxH: number } | null {
  const norm = normaliseSU(ctx.tilesAround0, ts0, s);
  const totalChunks = chunksAround0(ctx);
  const sAbs = norm.ts0 * 64 + norm.s;
  const csMin = Math.floor((sAbs - padM) / VOLUME_CHUNK_SPAN_M);
  const csMax = Math.floor((sAbs + padM) / VOLUME_CHUNK_SPAN_M);
  const cuMin = Math.floor((u - padM) / VOLUME_CHUNK_SPAN_M);
  const cuMax = Math.floor((u + padM) / VOLUME_CHUNK_SPAN_M);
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
  for (let cu = cuMin; cu <= cuMax; cu++) {
    for (let csRaw = csMin; csRaw <= csMax; csRaw++) {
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

function outwardNormalInto(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  out: [number, number, number],
): void {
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
    return;
  }
  const inv = 1 / len;
  out[0] = gx * inv;
  out[1] = gy * inv;
  out[2] = gz * inv;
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
      if (store.editedChunkCount === 0) {
        return fallback.sweepCapsule(from, to, radiusM, heightM);
      }
      const nFrom = normalisePos(from, tilesAround);
      const nTo = normalisePos(to, tilesAround);
      const dsTotal = deltaPosS(nFrom, nTo, ctx.spec.circumferenceM);
      const duTotal = nTo.u - nFrom.u;
      const dhTotal = nTo.h - nFrom.h;
      const r = Math.max(0.05, radiusM);
      const totalH = Math.max(2 * r, heightM);
      const minH = Math.min(nFrom.h, nTo.h);
      const maxH = Math.max(nFrom.h, nTo.h) + totalH;
      if (!aabbTouchesEdits(ctx, store, nFrom, dsTotal, nTo.u, minH, maxH, r + VOLUME_BAND_M)) {
        return fallback.sweepCapsule(from, to, radiusM, heightM);
      }

      const travel = Math.sqrt(dsTotal * dsTotal + duTotal * duTotal + dhTotal * dhTotal);
      const maxStep = Math.max(MIN_SUBSTEP_M, r * 0.4);
      const steps = Math.max(1, Math.ceil(travel / maxStep));
      const invSteps = 1 / steps;
      const axisSpan = totalH - 2 * r;
      const probeCount = axisSpan <= 1e-4 ? 1 : Math.max(2, Math.ceil(axisSpan / r) + 1);

      let curTs0 = nFrom.ts0;
      let curS = nFrom.s;
      let curU = nFrom.u;
      let curH = nFrom.h;
      let hit = false;
      let hitNx = 0;
      let hitNy = 0;
      let hitNz = 1;

      const stepDs = dsTotal * invSteps;
      const stepDu = duTotal * invSteps;
      const stepDh = dhTotal * invSteps;

      for (let st = 0; st < steps; st++) {
        const moved = normaliseSU(tilesAround, curTs0, curS + stepDs);
        curTs0 = moved.ts0;
        curS = moved.s;
        curU += stepDu;
        curH += stepDh;

        for (let iter = 0; iter < PUSH_ITERS; iter++) {
          let worstPen = 0;
          let worstProbeH = curH + r;
          for (let p = 0; p < probeCount; p++) {
            const frac = probeCount === 1 ? 0 : p / (probeCount - 1);
            const ph = curH + r + frac * axisSpan;
            const d = sampleVolumeInto(ctx, store, curTs0, curS, curU, ph, sScratch).densityM;
            const pen = d + r;
            if (pen > worstPen) {
              worstPen = pen;
              worstProbeH = ph;
            }
          }
          if (worstPen <= CONTACT_EPS_M) break;
          outwardNormalInto(ctx, store, curTs0, curS, curU, worstProbeH, nScratch);
          const push = worstPen + CONTACT_EPS_M;
          const pushed = normaliseSU(tilesAround, curTs0, curS + nScratch[0] * push);
          curTs0 = pushed.ts0;
          curS = pushed.s;
          curU += nScratch[1] * push;
          curH += nScratch[2] * push;
          hit = true;
          hitNx = nScratch[0];
          hitNy = nScratch[1];
          hitNz = nScratch[2];
        }
      }

      const pos: RingPos = { ts0: curTs0, s: curS, u: curU, h: curH };
      return hit ? { pos, hitNormal: [hitNx, hitNy, hitNz] } : { pos };
    },
  };
}
