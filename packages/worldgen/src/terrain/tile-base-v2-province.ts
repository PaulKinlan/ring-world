// Exact province bounding-box & 2x2 sub-cell active-site Voronoi blend for terrain v2
// (`tile-base-v2-ts.ts` and `wasm/v2-runtime.ts`, #5876, #6678).
import {
  actAmp,
  actRidge,
  actSx,
  actSy,
  actTerr,
  colDdx2,
  fillMultiCellProvinceV2,
  fillNineSitesV2,
  fillSubRectManyActiveV2,
  provD2,
  provSt,
  provSx,
  provSy,
  pushTerrEntry,
  type TileProvinceV2Info,
} from './tile-base-v2-talus-ts.ts';
import { V2_GRID_SAMPLES } from './v2.ts';

const G = V2_GRID_SAMPLES; // 71
const BLEND_W = 0.18;
const INV_BLEND_W = 1 / BLEND_W;

// Local aliases eliminate ESM live-binding getter lookups inside tight 71x71 loops.
const ddx2Buf = colDdx2;
const pSx = provSx;
const pSy = provSy;
const pD2 = provD2;
const pSt = provSt;
const aSx = actSx;
const aSy = actSy;
const aAmp = actAmp;
const aRidge = actRidge;
const aTerr = actTerr;
const pushTerr = pushTerrEntry;

function voronoiW(d2: number, d2Max: number, dMin: number, isBest: boolean): number {
  if (d2 >= d2Max) return 0;
  const diff = isBest ? 0 : Math.sqrt(d2) - dMin;
  if (diff >= BLEND_W) return 0;
  const t = 1 - diff * INV_BLEND_W;
  return t * t * (3 - 2 * t);
}

const colXP = new Float64Array(G);
const subIx = new Int32Array(4);
const subIy = new Int32Array(4);
const subR0 = new Int32Array(4);
const subR1 = new Int32Array(4);
const subC0 = new Int32Array(4);
const subC1 = new Int32Array(4);
const subUniform = new Uint8Array(4);
const subAmp = new Float64Array(4);
const subRidge = new Float64Array(4);
const subTerr = new Float64Array(4);

const tileProvResult: TileProvinceV2Info = {
  uniform: false,
  uniformAmp: 0,
  uniformRidgeW: 0,
  uniformTerraceStep: 0,
  anyRidge: false,
  hasTerrace: false,
  terraceCount: 0,
};

const bboxScratch = { uniform: false, bestSt: 0, maxReach: 0 };

function classifySubRectBBox(
  ix: number,
  iy: number,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  rowYP: Float64Array,
  provincePeriodS: number,
  pSeedH0: number,
  styleCount: number,
  provCdf: Float64Array,
): typeof bboxScratch {
  fillNineSitesV2(ix, iy, provincePeriodS, pSeedH0, styleCount, provCdf);
  const xMin = colXP[c0] as number;
  const xMax = colXP[c1 - 1] as number;
  const yMin = rowYP[r0] as number;
  const yMax = rowYP[r1 - 1] as number;
  const xc = 0.5 * (xMin + xMax);
  const yc = 0.5 * (yMin + yMax);
  let d2MinC = Number.POSITIVE_INFINITY;
  let d2SecC = Number.POSITIVE_INFINITY;
  let bestC = 0;
  for (let k = 0; k < 9; k++) {
    const ddx = xc - (pSx[k] as number);
    const ddy = yc - (pSy[k] as number);
    const d2 = ddx * ddx + ddy * ddy;
    pD2[k] = d2;
    if (d2 < d2MinC) {
      d2SecC = d2MinC;
      d2MinC = d2;
      bestC = k;
    } else if (d2 < d2SecC) {
      d2SecC = d2;
    }
  }
  const dMinC = Math.sqrt(d2MinC);
  const dSecC = Math.sqrt(d2SecC);
  const margin = BLEND_W + (xMax - xMin + (yMax - yMin)) + 1e-9;
  bboxScratch.bestSt = pSt[bestC] as number;
  bboxScratch.uniform = dSecC - dMinC > margin;
  bboxScratch.maxReach = bboxScratch.uniform ? -1 : dMinC + margin;
  return bboxScratch;
}

/** Register-only unrolled 2..4 active-site Voronoi blend (ascending `k` order, 0-ULP bit-exact). */
function fillSubRectSmallActive(
  actN: number,
  anyActTerr: boolean,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  rowYP: Float64Array,
  outAmp: Float64Array,
  outRidgeW: Float64Array,
  outStride: number,
  tCountInit: number,
): { anyRidge: boolean; tCount: number } {
  const sx0 = aSx[0] as number;
  const sy0 = aSy[0] as number;
  const a0 = aAmp[0] as number;
  const r0w = aRidge[0] as number;
  const tr0 = aTerr[0] as number;
  const sx1 = aSx[1] as number;
  const sy1 = aSy[1] as number;
  const a1 = aAmp[1] as number;
  const r1w = aRidge[1] as number;
  const tr1 = aTerr[1] as number;
  const has2 = actN > 2;
  const has3 = actN > 3;
  const sx2 = has2 ? (aSx[2] as number) : 0;
  const sy2 = has2 ? (aSy[2] as number) : 0;
  const a2 = has2 ? (aAmp[2] as number) : 0;
  const r2w = has2 ? (aRidge[2] as number) : 0;
  const tr2 = has2 ? (aTerr[2] as number) : 0;
  const sx3 = has3 ? (aSx[3] as number) : 0;
  const sy3 = has3 ? (aSy[3] as number) : 0;
  const a3 = has3 ? (aAmp[3] as number) : 0;
  const r3w = has3 ? (aRidge[3] as number) : 0;
  const tr3 = has3 ? (aTerr[3] as number) : 0;

  for (let col = c0; col < c1; col++) {
    const xP = colXP[col] as number;
    const b = col << 2;
    const dx0 = xP - sx0;
    const dx1 = xP - sx1;
    ddx2Buf[b] = dx0 * dx0;
    ddx2Buf[b + 1] = dx1 * dx1;
    if (has2) {
      const dx2 = xP - sx2;
      ddx2Buf[b + 2] = dx2 * dx2;
    }
    if (has3) {
      const dx3 = xP - sx3;
      ddx2Buf[b + 3] = dx3 * dx3;
    }
  }

  let anyRidge = false;
  let tCount = tCountInit;
  const padCol = outStride > G && c1 === G;
  const INF = Number.POSITIVE_INFINITY;

  for (let row = r0; row < r1; row++) {
    const yP = rowYP[row] as number;
    const dy0 = yP - sy0;
    const dy1 = yP - sy1;
    const dy02 = dy0 * dy0;
    const dy12 = dy1 * dy1;
    const dy2 = yP - sy2;
    const dy22 = has2 ? dy2 * dy2 : INF;
    const dy3 = yP - sy3;
    const dy32 = has3 ? dy3 * dy3 : INF;
    const rowOff = row * outStride;
    let lastAmp = 0;
    let lastRidge = 0;

    for (let col = c0; col < c1; col++) {
      const b = col << 2;
      const d20 = (ddx2Buf[b] as number) + dy02;
      const d21 = (ddx2Buf[b + 1] as number) + dy12;
      const d22 = has2 ? (ddx2Buf[b + 2] as number) + dy22 : INF;
      const d23 = has3 ? (ddx2Buf[b + 3] as number) + dy32 : INF;

      let d2Min = d20;
      let d2Sec = d21;
      let best = 0;
      if (d21 < d2Min) {
        d2Sec = d2Min;
        d2Min = d21;
        best = 1;
      }
      if (has2) {
        if (d22 < d2Min) {
          d2Sec = d2Min;
          d2Min = d22;
          best = 2;
        } else if (d22 < d2Sec) d2Sec = d22;
      }
      if (has3) {
        if (d23 < d2Min) {
          d2Sec = d2Min;
          d2Min = d23;
          best = 3;
        } else if (d23 < d2Sec) d2Sec = d23;
      }

      const dMin = Math.sqrt(d2Min);
      const dMax = dMin + BLEND_W;
      const d2Max = dMax * dMax;
      const idx = rowOff + col;
      let amp = 0;
      let ridgeW = 0;

      if (d2Sec >= d2Max) {
        amp = best === 0 ? a0 : best === 1 ? a1 : best === 2 ? a2 : a3;
        ridgeW = best === 0 ? r0w : best === 1 ? r1w : best === 2 ? r2w : r3w;
        if (anyActTerr) {
          const ts = best === 0 ? tr0 : best === 1 ? tr1 : best === 2 ? tr2 : tr3;
          if (ts > 0) tCount = pushTerr(idx, 1, ts, tCount);
        }
      } else {
        const w0 = voronoiW(d20, d2Max, dMin, best === 0);
        const w1 = voronoiW(d21, d2Max, dMin, best === 1);
        const w2 = has2 ? voronoiW(d22, d2Max, dMin, best === 2) : 0;
        const w3 = has3 ? voronoiW(d23, d2Max, dMin, best === 3) : 0;
        const invSumW = 1 / (w0 + w1 + w2 + w3);
        if (w0 > 0) {
          const nw = w0 * invSumW;
          amp += nw * a0;
          ridgeW += nw * r0w;
          if (anyActTerr && tr0 > 0) tCount = pushTerr(idx, nw, tr0, tCount);
        }
        if (w1 > 0) {
          const nw = w1 * invSumW;
          amp += nw * a1;
          ridgeW += nw * r1w;
          if (anyActTerr && tr1 > 0) tCount = pushTerr(idx, nw, tr1, tCount);
        }
        if (w2 > 0) {
          const nw = w2 * invSumW;
          amp += nw * a2;
          ridgeW += nw * r2w;
          if (anyActTerr && tr2 > 0) tCount = pushTerr(idx, nw, tr2, tCount);
        }
        if (w3 > 0) {
          const nw = w3 * invSumW;
          amp += nw * a3;
          ridgeW += nw * r3w;
          if (anyActTerr && tr3 > 0) tCount = pushTerr(idx, nw, tr3, tCount);
        }
      }
      outAmp[idx] = amp;
      outRidgeW[idx] = ridgeW;
      if (ridgeW > 0) anyRidge = true;
      lastAmp = amp;
      lastRidge = ridgeW;
    }
    if (padCol) {
      outAmp[rowOff + G] = lastAmp;
      outRidgeW[rowOff + G] = lastRidge;
    }
  }
  return { anyRidge, tCount };
}

function fillSubRectActiveSites(
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  maxReach: number,
  rowYP: Float64Array,
  styleAmp: Float64Array,
  styleRidge: Float64Array,
  styleTerrace: Float64Array,
  outAmp: Float64Array,
  outRidgeW: Float64Array,
  outStride: number,
  tCountInit: number,
): { anyRidge: boolean; tCount: number } {
  let actN = 0;
  let anyActTerr = false;
  for (let k = 0; k < 9; k++) {
    if (Math.sqrt(pD2[k] as number) <= maxReach) {
      const st = pSt[k] as number;
      aSx[actN] = pSx[k] as number;
      aSy[actN] = pSy[k] as number;
      aAmp[actN] = styleAmp[st] as number;
      aRidge[actN] = styleRidge[st] as number;
      const ts = styleTerrace[st] as number;
      aTerr[actN] = ts;
      if (ts > 0) anyActTerr = true;
      actN++;
    }
  }
  if (actN >= 2 && actN <= 4) {
    return fillSubRectSmallActive(
      actN,
      anyActTerr,
      r0,
      r1,
      c0,
      c1,
      rowYP,
      outAmp,
      outRidgeW,
      outStride,
      tCountInit,
    );
  }
  return fillSubRectManyActiveV2(
    actN,
    anyActTerr,
    r0,
    r1,
    c0,
    c1,
    colXP,
    rowYP,
    outAmp,
    outRidgeW,
    outStride,
    tCountInit,
  );
}

function setProvResult(
  uniform: boolean,
  amp: number,
  ridgeW: number,
  tStep: number,
  anyRidge: boolean,
  hasTerrace: boolean,
  terraceCount: number,
): TileProvinceV2Info {
  tileProvResult.uniform = uniform;
  tileProvResult.uniformAmp = amp;
  tileProvResult.uniformRidgeW = ridgeW;
  tileProvResult.uniformTerraceStep = tStep;
  tileProvResult.anyRidge = anyRidge;
  tileProvResult.hasTerrace = hasTerrace;
  tileProvResult.terraceCount = terraceCount;
  return tileProvResult;
}

/** Classifies 71x71 province weights bit-for-bit identically to per-sample Voronoi evaluation. */
export function fillTileProvinceV2(
  colSNorm: Float64Array,
  rowYP: Float64Array,
  provincePeriodS: number,
  pSeedH0: number,
  styleCount: number,
  provCdf: Float64Array,
  styleAmp: Float64Array,
  styleRidge: Float64Array,
  styleTerrace: Float64Array,
  outAmp: Float64Array,
  outRidgeW: Float64Array,
  outStride: number,
): TileProvinceV2Info {
  let xMin = Number.POSITIVE_INFINITY;
  let xMax = Number.NEGATIVE_INFINITY;
  let xMonotonic = true;
  let prevX = -Number.POSITIVE_INFINITY;
  for (let col = 0; col < G; col++) {
    let xP = (colSNorm[col] as number) * provincePeriodS;
    if (xP >= provincePeriodS) xP = 0;
    colXP[col] = xP;
    if (xP < prevX) xMonotonic = false;
    prevX = xP;
    if (xP < xMin) xMin = xP;
    if (xP > xMax) xMax = xP;
  }
  const yMin = rowYP[0] as number;
  const yMax = rowYP[G - 1] as number;
  const ix0 = Math.floor(xMin) | 0;
  const ix1 = Math.floor(xMax) | 0;
  const iy0 = Math.floor(yMin) | 0;
  const iy1 = Math.floor(yMax) | 0;

  if (xMonotonic && ix1 - ix0 <= 1 && iy1 - iy0 <= 1 && yMin <= yMax) {
    let xSplit = G;
    if (ix0 !== ix1) {
      for (let col = 1; col < G; col++) {
        if ((Math.floor(colXP[col] as number) | 0) !== ix0) {
          xSplit = col;
          break;
        }
      }
    }
    let ySplit = G;
    if (iy0 !== iy1) {
      for (let row = 1; row < G; row++) {
        if ((Math.floor(rowYP[row] as number) | 0) !== iy0) {
          ySplit = row;
          break;
        }
      }
    }
    let nSub = 0;
    for (let yr = 0; yr < 2; yr++) {
      const r0 = yr === 0 ? 0 : ySplit;
      const r1 = yr === 0 ? ySplit : G;
      if (r0 >= r1) continue;
      for (let xc = 0; xc < 2; xc++) {
        const c0 = xc === 0 ? 0 : xSplit;
        const c1 = xc === 0 ? xSplit : G;
        if (c0 >= c1) continue;
        subIx[nSub] = xc === 0 ? ix0 : ix1;
        subIy[nSub] = yr === 0 ? iy0 : iy1;
        subR0[nSub] = r0;
        subR1[nSub] = r1;
        subC0[nSub] = c0;
        subC1[nSub] = c1;
        nSub++;
      }
    }
    let allUniformSame = true;
    for (let s = 0; s < nSub; s++) {
      const res = classifySubRectBBox(
        subIx[s] as number,
        subIy[s] as number,
        subR0[s] as number,
        subR1[s] as number,
        subC0[s] as number,
        subC1[s] as number,
        rowYP,
        provincePeriodS,
        pSeedH0,
        styleCount,
        provCdf,
      );
      subUniform[s] = res.uniform ? 1 : 0;
      if (res.uniform) {
        subAmp[s] = styleAmp[res.bestSt] as number;
        subRidge[s] = styleRidge[res.bestSt] as number;
        subTerr[s] = styleTerrace[res.bestSt] as number;
        if (
          s > 0 &&
          (subAmp[s] !== subAmp[0] || subRidge[s] !== subRidge[0] || subTerr[s] !== subTerr[0])
        ) {
          allUniformSame = false;
        }
      } else {
        subAmp[s] = res.maxReach;
        allUniformSame = false;
      }
    }
    if (allUniformSame) {
      const a = subAmp[0] as number;
      const r = subRidge[0] as number;
      const t = subTerr[0] as number;
      return setProvResult(true, a, r, t, r > 0, t > 0, 0);
    }

    let anyRidge = false;
    let tCount = 0;
    const padCol = outStride > G;
    for (let s = 0; s < nSub; s++) {
      const r0 = subR0[s] as number;
      const r1 = subR1[s] as number;
      const c0 = subC0[s] as number;
      const c1 = subC1[s] as number;
      if (subUniform[s] === 1) {
        const amp = subAmp[s] as number;
        const ridgeW = subRidge[s] as number;
        const tStep = subTerr[s] as number;
        if (ridgeW > 0) anyRidge = true;
        const padThis = padCol && c1 === G;
        for (let row = r0; row < r1; row++) {
          const rowOff = row * outStride;
          for (let col = c0; col < c1; col++) {
            outAmp[rowOff + col] = amp;
            outRidgeW[rowOff + col] = ridgeW;
            if (tStep > 0) tCount = pushTerr(rowOff + col, 1, tStep, tCount);
          }
          if (padThis) {
            outAmp[rowOff + G] = amp;
            outRidgeW[rowOff + G] = ridgeW;
          }
        }
      } else {
        const maxReach =
          nSub === 1
            ? (subAmp[0] as number)
            : classifySubRectBBox(
                subIx[s] as number,
                subIy[s] as number,
                r0,
                r1,
                c0,
                c1,
                rowYP,
                provincePeriodS,
                pSeedH0,
                styleCount,
                provCdf,
              ).maxReach;
        const f = fillSubRectActiveSites(
          r0,
          r1,
          c0,
          c1,
          maxReach,
          rowYP,
          styleAmp,
          styleRidge,
          styleTerrace,
          outAmp,
          outRidgeW,
          outStride,
          tCount,
        );
        if (f.anyRidge) anyRidge = true;
        tCount = f.tCount;
      }
    }
    return setProvResult(false, 0, 0, 0, anyRidge, tCount > 0, tCount);
  }

  const fb = fillMultiCellProvinceV2(
    colXP,
    rowYP,
    provincePeriodS,
    pSeedH0,
    styleCount,
    provCdf,
    styleAmp,
    styleRidge,
    styleTerrace,
    outAmp,
    outRidgeW,
    outStride,
  );
  return setProvResult(false, 0, 0, 0, fb.anyRidge, fb.tCount > 0, fb.tCount);
}
