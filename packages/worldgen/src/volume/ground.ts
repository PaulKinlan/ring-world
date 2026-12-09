// Ground terrain service adapter backed by VolumeStore (docs/tasks/m2-digging-volume.md).
// Delegates untouched columns and swept capsule bounds straight to M1 `groundFor(ctx)`.
import {
  type CapsuleHit,
  deltaPosS,
  floorMod,
  type Ground,
  normalisePos,
  type RingPos,
  TILE_QUADS,
} from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { groundFor } from '../terrain/ground.ts';
import { getColumnSlice } from './column-cache.ts';
import { sampleDensityAt } from './field.ts';
import { baseFoundationHeightAt } from './foundation.ts';
import {
  chunksAround0,
  normaliseSU,
  VOLUME_BAND_M,
  VOLUME_CHUNK_SPAN_M,
  VOLUME_CHUNK_VOXELS,
  type VolumeStore,
  voxelIndex,
  voxelsAround0,
} from './types.ts';
import {
  evalHeightFast,
  evalHeightNormalisedFast,
  getVolumeKernelRuntime,
  MAX_SCAN_HEIGHT_SPAN,
} from './wasm/index.ts';

const GRAD_EPS_M = 0.2;
const SURFACE_SCAN_STEP_M = 0.5;
const SURFACE_BISECT_ITERS = 16;
const PUSH_ITERS = 6;
const MIN_SUBSTEP_M = 0.08;
const MAX_SWEEP_STEPS = 512;
const MAX_CAPSULE_PROBES = 16;
const MAX_OPEN_AIR_GRAD = 16;
const CONTACT_EPS_M = 1e-4;
const INV_CHUNK_VOXELS = 1 / VOLUME_CHUNK_VOXELS; // 2^-4, exact

const nScratch: [number, number, number] = [0, 0, 1];

function isFinitePos(pos: RingPos): boolean {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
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

const PROBE_BISECT_ITERS = 10;

function gradAndNormalInto(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  out: [number, number, number],
  knownGroundH?: number,
): number {
  // Density is positive inside solid, so the negative gradient points from solid into open air.
  const gx = -(
    sampleDensityAt(ctx, store, ts0, s + GRAD_EPS_M, u, h) -
    sampleDensityAt(ctx, store, ts0, s - GRAD_EPS_M, u, h)
  );
  const gy = -(
    sampleDensityAt(ctx, store, ts0, s, u + GRAD_EPS_M, h) -
    sampleDensityAt(ctx, store, ts0, s, u - GRAD_EPS_M, h)
  );
  const gz = -(
    sampleDensityAt(ctx, store, ts0, s, u, h + GRAD_EPS_M, knownGroundH) -
    sampleDensityAt(ctx, store, ts0, s, u, h - GRAD_EPS_M, knownGroundH)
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

const CARDINAL_DIRS: readonly (readonly [number, number, number])[] = [
  [0, 0, -1],
  [0, 0, 1],
  [-1, 0, 0],
  [1, 0, 0],
  [0, -1, 0],
  [0, 1, 0],
];

function bisectBoundaryContact(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  radiusM: number,
  dx: number,
  dy: number,
  dz: number,
  knownGroundH: number | undefined,
): number {
  let lo = 0;
  let hi = radiusM;
  for (let i = 0; i < PROBE_BISECT_ITERS; i++) {
    const mid = (lo + hi) * 0.5;
    if (
      sampleDensityAt(
        ctx,
        store,
        ts0,
        s + dx * mid,
        u + dy * mid,
        h + dz * mid,
        dx === 0 && dy === 0 ? knownGroundH : undefined,
      ) > 0
    ) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return radiusM - hi;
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
  knownGroundH?: number,
  noEditsAtH = false,
): number {
  const d = noEditsAtH
    ? (knownGroundH ?? evalHeightFast(ctx, ts0, s, u)) - h
    : sampleDensityAt(ctx, store, ts0, s, u, h, knownGroundH);
  if (noEditsAtH && d < -(radiusM * MAX_OPEN_AIR_GRAD + CONTACT_EPS_M)) {
    return 0;
  }
  const gradLen = gradAndNormalInto(ctx, store, ts0, s, u, h, outNormal, knownGroundH);
  const scale = Math.max(1, gradLen);
  if (d >= 0) {
    return d / scale + radiusM;
  }
  if (d + radiusM * scale > CONTACT_EPS_M) {
    const nx = outNormal[0];
    const ny = outNormal[1];
    const nz = outNormal[2];
    const verticalNormal = nx === 0 && ny === 0;
    // Confirm the sphere boundary facing straight down the gradient intersects solid so steep
    // non-Euclidean heightfield slopes resolve geometrically without triggering on steep air ramps.
    const dSurf = sampleDensityAt(
      ctx,
      store,
      ts0,
      s - nx * radiusM,
      u - ny * radiusM,
      h - nz * radiusM,
      verticalNormal ? knownGroundH : undefined,
    );
    if (dSurf > 0) {
      return bisectBoundaryContact(ctx, store, ts0, s, u, h, radiusM, -nx, -ny, -nz, knownGroundH);
    }
  }
  if (noEditsAtH) {
    return 0;
  }
  // Across an edited-to-untouched chunk border (e.g. floating fill or flatten slab well above
  // natural terrain), the centre sample can fall back to deep base heightfield air while the
  // sphere boundary still overlaps solid voxels inside the neighbouring edited chunk.
  let bestPen = 0;
  let bestDx = 0;
  let bestDy = 0;
  let bestDz = -1;
  for (let i = 0; i < CARDINAL_DIRS.length; i++) {
    const dir = CARDINAL_DIRS[i] as readonly [number, number, number];
    const dx = dir[0];
    const dy = dir[1];
    const dz = dir[2];
    const dAxis = sampleDensityAt(
      ctx,
      store,
      ts0,
      s + dx * radiusM,
      u + dy * radiusM,
      h + dz * radiusM,
      dx === 0 && dy === 0 ? knownGroundH : undefined,
    );
    if (dAxis > 0) {
      const pen = bisectBoundaryContact(
        ctx,
        store,
        ts0,
        s,
        u,
        h,
        radiusM,
        dx,
        dy,
        dz,
        knownGroundH,
      );
      if (pen > bestPen) {
        bestPen = pen;
        bestDx = dx;
        bestDy = dy;
        bestDz = dz;
      }
    }
  }
  if (bestPen > 0) {
    const hitDist = radiusM - bestPen;
    const hitGrad = gradAndNormalInto(
      ctx,
      store,
      ts0,
      s + bestDx * hitDist,
      u + bestDy * hitDist,
      h + bestDz * hitDist,
      outNormal,
      bestDx === 0 && bestDy === 0 ? knownGroundH : undefined,
    );
    if (hitGrad <= 1e-9) {
      outNormal[0] = -bestDx;
      outNormal[1] = -bestDy;
      outNormal[2] = -bestDz;
    }
  }
  return bestPen;
}

function bisectSurface(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  airHStart: number,
  solidHStart: number,
  baseH: number,
  foundH: number,
): number {
  let airH = airHStart;
  let solidH = solidHStart;
  for (let i = 0; i < SURFACE_BISECT_ITERS; i++) {
    const mid = (airH + solidH) * 0.5;
    if (sampleDensityAt(ctx, store, ts0, s, u, mid, baseH, foundH) >= 0) {
      solidH = mid;
    } else {
      airH = mid;
    }
  }
  return solidH;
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

      const norm = normaliseSU(tilesAround, ts0, s);
      const nTs0 = norm.ts0;
      const nS = norm.s;
      const baseH = evalHeightNormalisedFast(ctx, nTs0, nS, u);
      const foundH = baseFoundationHeightAt(ctx, nTs0, nS, u, baseH);
      const topH = Math.max(baseH + 1, range.maxH + 1);
      const botH = Math.max(foundH, range.minH - 1);

      const volRt = getVolumeKernelRuntime();
      if (volRt !== null) {
        const minVh = Math.floor(botH);
        const maxVh = Math.floor(topH) + 1;
        const lenH = maxVh - minVh + 1;
        if (lenH > 0 && lenH <= MAX_SCAN_HEIGHT_SPAN) {
          const totalVoxels = voxelsAround0(ctx);
          const sFloor = Math.floor(nS);
          const fs = nS - sFloor;
          const vs0 = nTs0 * TILE_QUADS + sFloor;
          const vs1 = vs0 + 1 >= totalVoxels ? 0 : vs0 + 1;
          const vu0 = Math.floor(u);
          const fu = u - vu0;
          const vu1 = vu0 + 1;
          const cs0 = Math.floor(vs0 / VOLUME_CHUNK_VOXELS);
          const cs1 = Math.floor(vs1 / VOLUME_CHUNK_VOXELS);
          const cu0 = Math.floor(vu0 / VOLUME_CHUNK_VOXELS);
          const cu1 = Math.floor(vu1 / VOLUME_CHUNK_VOXELS);
          const ls0 = vs0 - cs0 * VOLUME_CHUNK_VOXELS;
          const ls1 = vs1 - cs1 * VOLUME_CHUNK_VOXELS;
          const lu0 = vu0 - cu0 * VOLUME_CHUNK_VOXELS;
          const lu1 = vu1 - cu1 * VOLUME_CHUNK_VOXELS;
          if (
            ls0 >= 0 &&
            ls0 < VOLUME_CHUNK_VOXELS &&
            ls1 >= 0 &&
            ls1 < VOLUME_CHUNK_VOXELS &&
            lu0 >= 0 &&
            lu0 < VOLUME_CHUNK_VOXELS &&
            lu1 >= 0 &&
            lu1 < VOLUME_CHUNK_VOXELS &&
            Number.isSafeInteger(vu0) &&
            Number.isSafeInteger(vu1)
          ) {
            const row0 = lu0 * VOLUME_CHUNK_VOXELS;
            const row1 = lu1 * VOLUME_CHUNK_VOXELS;
            const s00 = getColumnSlice(ctx, cs0, cu0).ground;
            const s10 = cs1 === cs0 ? s00 : getColumnSlice(ctx, cs1, cu0).ground;
            const s01 = cu1 === cu0 ? s00 : getColumnSlice(ctx, cs0, cu1).ground;
            const s11 =
              cu1 === cu0 ? s10 : cs1 === cs0 ? s01 : getColumnSlice(ctx, cs1, cu1).ground;
            const g00 = s00[row0 + ls0] as number;
            const g10 = s10[row0 + ls1] as number;
            const g01 = s01[row1 + ls0] as number;
            const g11 = s11[row1 + ls1] as number;

            const scanQ = volRt.scanQ;
            scanQ.fill(-128, 0, lenH * 4);
            const chMin = Math.floor(minVh / VOLUME_CHUNK_VOXELS);
            const chMax = Math.floor(maxVh / VOLUME_CHUNK_VOXELS);
            const off00 = voxelIndex(ls0, lu0, 0);
            const off10 = voxelIndex(ls1, lu0, 0);
            const off01 = voxelIndex(ls0, lu1, 0);
            const off11 = voxelIndex(ls1, lu1, 0);
            const sliceStride = VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
            let hasMalformedSentinels = false;
            for (let ch = chMin; ch <= chMax; ch++) {
              const r00 = store.getRecord(cs0, cu0, ch);
              const r10 = cs1 === cs0 ? r00 : store.getRecord(cs1, cu0, ch);
              const r01 = cu1 === cu0 ? r00 : store.getRecord(cs0, cu1, ch);
              const r11 = cu1 === cu0 ? r10 : cs1 === cs0 ? r01 : store.getRecord(cs1, cu1, ch);
              if (
                r00 === undefined &&
                r10 === undefined &&
                r01 === undefined &&
                r11 === undefined
              ) {
                continue;
              }
              const vhStart = Math.max(minVh, ch * VOLUME_CHUNK_VOXELS);
              const vhEnd = Math.min(maxVh, ch * VOLUME_CHUNK_VOXELS + VOLUME_CHUNK_VOXELS - 1);
              for (let vh = vhStart; vh <= vhEnd; vh++) {
                const lhOff = (vh - ch * VOLUME_CHUNK_VOXELS) * sliceStride;
                const qOff = (vh - minVh) * 4;
                if (r00 !== undefined) {
                  const v = r00.sdf[lhOff + off00] as number;
                  if (v === -128) hasMalformedSentinels = true;
                  scanQ[qOff] = v;
                }
                if (r10 !== undefined) {
                  const v = r10.sdf[lhOff + off10] as number;
                  if (v === -128) hasMalformedSentinels = true;
                  scanQ[qOff + 1] = v;
                }
                if (r01 !== undefined) {
                  const v = r01.sdf[lhOff + off01] as number;
                  if (v === -128) hasMalformedSentinels = true;
                  scanQ[qOff + 2] = v;
                }
                if (r11 !== undefined) {
                  const v = r11.sdf[lhOff + off11] as number;
                  if (v === -128) hasMalformedSentinels = true;
                  scanQ[qOff + 3] = v;
                }
              }
            }
            if (!hasMalformedSentinels) {
              try {
                return volRt.exports.scanColumnSurface(
                  baseH,
                  foundH,
                  topH,
                  botH,
                  g00,
                  g10,
                  g01,
                  g11,
                  fs,
                  fu,
                  minVh,
                  lenH,
                );
              } catch {
                // Fall through cleanly to TS surface scan if WASM traps.
              }
            }
          }
        }
      }

      let prevH = topH;
      let prevD = sampleDensityAt(ctx, store, nTs0, nS, u, prevH, baseH, foundH);
      if (prevD >= 0) return baseH;

      for (let h = topH - SURFACE_SCAN_STEP_M; h >= botH; h -= SURFACE_SCAN_STEP_M) {
        const d = sampleDensityAt(ctx, store, nTs0, nS, u, h, baseH, foundH);
        if (d >= 0) {
          return bisectSurface(ctx, store, nTs0, nS, u, prevH, h, baseH, foundH);
        }
        prevH = h;
        prevD = d;
      }
      if (prevH > botH) {
        const dBot = sampleDensityAt(ctx, store, nTs0, nS, u, botH, baseH, foundH);
        if (dBot >= 0) {
          return bisectSurface(ctx, store, nTs0, nS, u, prevH, botH, baseH, foundH);
        }
        prevD = dBot;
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

      const totalChunks = chunksAround0(ctx);
      const probeMargin = r + GRAD_EPS_M;
      let cachedTs0 = -1;
      let cachedS = Number.NaN;
      let cachedU = Number.NaN;
      let cachedGroundH = 0;
      let cachedMinCh = Number.POSITIVE_INFINITY;
      let cachedMaxCh = Number.NEGATIVE_INFINITY;
      const openAirSkipD = -(r * MAX_OPEN_AIR_GRAD + CONTACT_EPS_M);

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
          if (curTs0 !== cachedTs0 || curS !== cachedS || curU !== cachedU) {
            cachedTs0 = curTs0;
            cachedS = curS;
            cachedU = curU;
            cachedGroundH = evalHeightNormalisedFast(ctx, curTs0, curS, curU);
            const sAbs = curTs0 * TILE_QUADS + curS;
            const csMin = Math.floor(Math.floor(sAbs - probeMargin) * INV_CHUNK_VOXELS);
            const csMax = Math.floor((Math.floor(sAbs + probeMargin) + 1) * INV_CHUNK_VOXELS);
            const cuMin = Math.floor(Math.floor(curU - probeMargin) * INV_CHUNK_VOXELS);
            const cuMax = Math.floor((Math.floor(curU + probeMargin) + 1) * INV_CHUNK_VOXELS);
            let minCh = Number.POSITIVE_INFINITY;
            let maxCh = Number.NEGATIVE_INFINITY;
            const safePadBounds =
              Number.isSafeInteger(csMin) &&
              Number.isSafeInteger(csMax + 1) &&
              Number.isSafeInteger(cuMin) &&
              Number.isSafeInteger(cuMax + 1) &&
              (csMax - csMin + 1) * (cuMax - cuMin + 1) <= 64;
            if (!safePadBounds) {
              // Huge radius fallback: stay conservative without scanning unbounded columns.
              minCh = Number.NEGATIVE_INFINITY;
              maxCh = Number.POSITIVE_INFINITY;
            } else {
              for (let cu = cuMin; cu <= cuMax; cu++) {
                for (let csRaw = csMin; csRaw <= csMax; csRaw++) {
                  const span = store.getColumnSpan(floorMod(csRaw, totalChunks), cu);
                  if (span !== undefined) {
                    if (span.minCh < minCh) minCh = span.minCh;
                    if (span.maxCh > maxCh) maxCh = span.maxCh;
                  }
                }
              }
            }
            cachedMinCh = minCh;
            cachedMaxCh = maxCh;
          }

          const colHasEdits = cachedMinCh <= cachedMaxCh;
          const lowestPh = curH + r;
          if (cachedGroundH - lowestPh < openAirSkipD) {
            if (
              !colHasEdits ||
              Math.floor(Math.floor(lowestPh - probeMargin) * INV_CHUNK_VOXELS) > cachedMaxCh
            ) {
              break;
            }
          }

          let worstPen = 0;
          let worstNx = 0;
          let worstNy = 0;
          let worstNz = 1;
          for (let p = 0; p < probeCount; p++) {
            const frac = probeCount === 1 ? 0 : p / (probeCount - 1);
            const ph = lowestPh + frac * axisSpan;
            let noEditsAtPh = !colHasEdits;
            if (!noEditsAtPh) {
              const chLo = Math.floor(Math.floor(ph - probeMargin) * INV_CHUNK_VOXELS);
              const chHi = Math.floor((Math.floor(ph + probeMargin) + 1) * INV_CHUNK_VOXELS);
              noEditsAtPh = chHi < cachedMinCh || chLo > cachedMaxCh;
            }
            if (noEditsAtPh && cachedGroundH - ph < openAirSkipD) {
              continue;
            }
            const pen = spherePenetrationInto(
              ctx,
              store,
              curTs0,
              curS,
              curU,
              ph,
              r,
              nScratch,
              cachedGroundH,
              noEditsAtPh,
            );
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
