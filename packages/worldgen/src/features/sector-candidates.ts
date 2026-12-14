// Coarse 8-neighbour landform candidate extraction and spatially diverse bucket selection
// for `sectorFeatures()` (task #6096). Zero per-call `.sort()` allocations; consumes WASM
// `v128` curvature buffers when active and falls back identically to pure TypeScript.
import type { FeatureKind } from '@arcward/core';
import { shortestDeltaS } from './probe.ts';
import type { SectorGridScanResult } from './wasm/runtime.ts';

export interface CoarseCandidate {
  readonly targetKind: FeatureKind;
  readonly absS: number;
  readonly u: number;
  readonly metric: number;
  /** For `'shore'` candidates: coordinates of the lowest adjacent submerged coarse cell. */
  readonly wetS?: number;
  readonly wetU?: number;
}

export interface SectorCandidatePools {
  readonly peak: CoarseCandidate[];
  readonly ridge: CoarseCandidate[];
  readonly canyon: CoarseCandidate[];
  readonly basin: CoarseCandidate[];
  readonly vista: CoarseCandidate[];
  readonly shore: CoarseCandidate[];
  readonly steep: CoarseCandidate[];
}

const SHORE_DIR_DS = [1, -1, 0, 0, 1, -1, 1, -1] as const;
const SHORE_DIR_DU = [0, 0, 1, -1, 1, 1, -1, -1] as const;

export function createCandidatePools(): SectorCandidatePools {
  return {
    peak: [],
    ridge: [],
    canyon: [],
    basin: [],
    vista: [],
    shore: [],
    steep: [],
  };
}

function insertDiverseList(
  list: CoarseCandidate[],
  cand: CoarseCandidate,
  capPerKind: number,
  minSepSq: number,
  circumferenceM: number,
): void {
  if (!Number.isFinite(cand.metric)) return;

  for (let k = 0; k < list.length; k++) {
    const existing = list[k] as CoarseCandidate;
    const ds = shortestDeltaS(existing.absS, cand.absS, circumferenceM);
    const du = cand.u - existing.u;
    if (ds * ds + du * du < minSepSq) {
      if (cand.metric > existing.metric) {
        list[k] = cand;
        let p = k;
        while (p > 0 && (list[p - 1] as CoarseCandidate).metric < cand.metric) {
          list[p] = list[p - 1] as CoarseCandidate;
          list[p - 1] = cand;
          p--;
        }
      }
      return;
    }
  }

  if (list.length < capPerKind) {
    let p = list.length;
    list.push(cand);
    while (p > 0 && (list[p - 1] as CoarseCandidate).metric < cand.metric) {
      list[p] = list[p - 1] as CoarseCandidate;
      list[p - 1] = cand;
      p--;
    }
  } else {
    let p = list.length - 1;
    if (cand.metric > (list[p] as CoarseCandidate).metric) {
      list[p] = cand;
      while (p > 0 && (list[p - 1] as CoarseCandidate).metric < cand.metric) {
        list[p] = list[p - 1] as CoarseCandidate;
        list[p - 1] = cand;
        p--;
      }
    }
  }
}

function evalCellCandidates(
  pools: SectorCandidatePools,
  wl: number,
  heights: Float64Array,
  xs: Float64Array,
  ys: Float64Array,
  nx: number,
  ix: number,
  iy: number,
  h0: number,
  minNeigh: number,
  wallMax: number,
  lamMin: number,
  lamMax: number,
  minSepSq: number,
  circumferenceM: number,
): void {
  const rowOff = iy * nx;
  const hE = heights[rowOff + ix + 1] as number;
  const hW = heights[rowOff + ix - 1] as number;
  const hN = heights[rowOff + nx + ix] as number;
  const hS = heights[rowOff - nx + ix] as number;
  const absS = xs[ix] as number;
  const u = ys[iy] as number;
  const hMean = (hE + hW + hN + hS) * 0.25;
  const capPerKind = 4;

  if (h0 > -5 && h0 >= Math.max(hE, hW, hN, hS)) {
    const prom = h0 - minNeigh;
    insertDiverseList(
      pools.peak,
      { targetKind: 'peak', absS, u, metric: h0 * 0.35 + prom * 1.4 },
      capPerKind,
      minSepSq,
      circumferenceM,
    );
  }

  if (h0 > -10 && lamMin < 0 && Math.abs(lamMax) <= Math.abs(lamMin) * 0.65) {
    const ridgeMetric = (h0 - hMean) * 0.8 + -lamMin * 0.45 + Math.max(0, h0) * 0.08;
    insertDiverseList(
      pools.ridge,
      { targetKind: 'ridge', absS, u, metric: ridgeMetric },
      capPerKind,
      minSepSq,
      circumferenceM,
    );
  }

  const gorgeDrop = Math.max(Math.min(hE, hW) - h0, Math.min(hN, hS) - h0);
  if (h0 > -25 && lamMax > 0 && gorgeDrop > 4) {
    const canyonMetric = gorgeDrop * 1.3 + (wallMax - h0) * 0.4 + lamMax * 0.25;
    insertDiverseList(
      pools.canyon,
      { targetKind: 'canyon', absS, u, metric: canyonMetric },
      capPerKind,
      minSepSq,
      circumferenceM,
    );
  }

  if (h0 > -15 && h0 <= Math.min(hE, hW, hN, hS) + 12 && hMean - h0 > 4) {
    const basinMetric = (hMean - h0) * 1.25 + Math.max(0, lamMin) * 0.3;
    insertDiverseList(
      pools.basin,
      { targetKind: 'basin', absS, u, metric: basinMetric },
      capPerKind,
      minSepSq,
      circumferenceM,
    );
  }

  if (h0 > 5 && h0 - minNeigh > 8) {
    const vistaMetric = (h0 - minNeigh) * 0.9 + Math.max(0, h0 - hMean) * 0.5;
    insertDiverseList(
      pools.vista,
      { targetKind: 'vista', absS, u, metric: vistaMetric },
      capPerKind,
      minSepSq,
      circumferenceM,
    );
  }

  if (h0 > wl - 8 && minNeigh <= wl) {
    let wetCount = 0;
    let wetH = Number.POSITIVE_INFINITY;
    let wetIx = ix;
    let wetIy = iy;
    for (let d = 0; d < 8; d++) {
      const nix = ix + (SHORE_DIR_DS[d] as number);
      const niy = iy + (SHORE_DIR_DU[d] as number);
      const nh = heights[niy * nx + nix] as number;
      if (nh <= wl) {
        wetCount++;
        if (nh < wetH) {
          wetH = nh;
          wetIx = nix;
          wetIy = niy;
        }
      }
    }
    const headlandRelief = Math.min(220, Math.max(0, h0 - wl));
    const shoreMetric = wetCount * 18 + headlandRelief * 0.65 + Math.max(0, h0 - minNeigh) * 0.25;
    insertDiverseList(
      pools.shore,
      {
        targetKind: 'shore',
        absS,
        u,
        metric: shoreMetric,
        wetS: xs[wetIx] as number,
        wetU: ys[wetIy] as number,
      },
      capPerKind,
      minSepSq,
      circumferenceM,
    );
  }

  if (h0 > wl + 20) {
    const slopeDrop = Math.max(Math.abs(hE - hW), Math.abs(hN - hS));
    if (slopeDrop > 45) {
      insertDiverseList(
        pools.steep,
        { targetKind: 'waterfall', absS, u, metric: slopeDrop + h0 * 0.15 },
        3,
        minSepSq,
        circumferenceM,
      );
    }
  }
}

export function collectSectorCandidates(
  pools: SectorCandidatePools,
  wasmScan: SectorGridScanResult | null,
  wl: number,
  heights: Float64Array,
  xs: Float64Array,
  ys: Float64Array,
  colMask: Uint8Array,
  nx: number,
  ny: number,
  minSepSq: number,
  circumferenceM: number,
): void {
  pools.peak.length = 0;
  pools.ridge.length = 0;
  pools.canyon.length = 0;
  pools.basin.length = 0;
  pools.vista.length = 0;
  pools.shore.length = 0;
  pools.steep.length = 0;

  if (wasmScan !== null) {
    const curv = wasmScan.curv;
    const active = wasmScan.active;
    for (let iy = 1; iy < ny - 1; iy++) {
      const rowOff = iy * nx;
      for (let ix = 1; ix < nx - 1; ix++) {
        const idx = rowOff + ix;
        if ((active[idx] ?? 0) === 0) continue;
        const cOff = idx << 2;
        evalCellCandidates(
          pools,
          wl,
          heights,
          xs,
          ys,
          nx,
          ix,
          iy,
          heights[idx] as number,
          curv[cOff] as number,
          curv[cOff + 1] as number,
          curv[cOff + 2] as number,
          curv[cOff + 3] as number,
          minSepSq,
          circumferenceM,
        );
      }
    }
    return;
  }

  const wlLow = wl - 45;
  for (let iy = 1; iy < ny - 1; iy++) {
    const rowOff = iy * nx;
    for (let ix = 1; ix < nx - 1; ix++) {
      if ((colMask[ix] ?? 0) !== 0) continue;
      const idx = rowOff + ix;
      const h0 = heights[idx] as number;
      if (h0 <= wlLow) continue;

      const hE = heights[idx + 1] as number;
      const hW = heights[idx - 1] as number;
      const hN = heights[idx + nx] as number;
      const hS = heights[idx - nx] as number;
      const hNE = heights[idx + nx + 1] as number;
      const hNW = heights[idx + nx - 1] as number;
      const hSE = heights[idx - nx + 1] as number;
      const hSW = heights[idx - nx - 1] as number;

      const wallMax = Math.max(hE, hW, hN, hS, hNE, hNW, hSE, hSW);
      const minNeigh = Math.min(hE, hW, hN, hS, hNE, hNW, hSE, hSW);
      const kS = hE - 2 * h0 + hW;
      const kU = hN - 2 * h0 + hS;
      const kSU = 0.25 * (hNE - hNW - hSE + hSW);
      const trace = kS + kU;
      const diff = kS - kU;
      const disc = Math.sqrt(diff * diff + 4 * kSU * kSU);
      evalCellCandidates(
        pools,
        wl,
        heights,
        xs,
        ys,
        nx,
        ix,
        iy,
        h0,
        minNeigh,
        wallMax,
        0.5 * (trace - disc),
        0.5 * (trace + disc),
        minSepSq,
        circumferenceM,
      );
    }
  }
}
