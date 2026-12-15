// Pure-TS ALGO_TS_FIRST strip accumulation & albedo-blending hot loop for `applyOverviewPlants`
// (#6707, Refs #5376). Hoists row-invariant column LUTs, uses aligned Int32Array RGBA8 fast
// paths (zero unsigned HeapNumber boxing in V8), and reuses scratch buffers with 0-ULP parity.
import { floorMod } from '@arcward/core';
import { ECOLOGY_Q_MAX } from '../../ecology/index.ts';
import {
  OVERVIEW_PLANT_ALT_END_M,
  OVERVIEW_PLANT_ALT_START_M,
  OVERVIEW_PLANT_SHORE_HEIGHT_M,
  OVERVIEW_PLANT_SHORE_MIN,
} from './palette.ts';

const INV_255 = 1 / 255;
const INV_Q_MAX = 1 / ECOLOGY_Q_MAX;
const ALT_SPAN_M = OVERVIEW_PLANT_ALT_END_M - OVERVIEW_PLANT_ALT_START_M;
const ONE_MINUS_SHORE_MIN = 1 - OVERVIEW_PLANT_SHORE_MIN;
const ALPHA_MASK = 0xff00_0000 | 0;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

let scratchStripLen4 = 0;
let scratchStripA = new Float64Array(0);
let scratchStripB = new Float64Array(0);
let scratchStripBlend = new Float64Array(0);

let lutWidth = -1;
let lutCols = -1;
let lutO0 = new Int32Array(0);
let lutO1 = new Int32Array(0);
let lutTx = new Float64Array(0);

let lutOptBPairs = -1;
let lutOptBWidth = -1;
let lutOptBWindow = new Uint8Array(0);

function ensureColLut(width: number, cols: number): void {
  if (lutWidth === width && lutCols === cols) return;
  if (lutO0.length < width) {
    lutO0 = new Int32Array(width);
    lutO1 = new Int32Array(width);
    lutTx = new Float64Array(width);
  }
  for (let x = 0; x < width; x++) {
    const fx = ((x + 0.5) / width) * cols - 0.5;
    const c0Raw = fx < 0 ? -1 : fx | 0;
    const c0 = c0Raw < 0 ? cols - 1 : c0Raw;
    const c1 = c0 + 1 === cols ? 0 : c0 + 1;
    lutO0[x] = c0 * 4;
    lutO1[x] = c1 * 4;
    lutTx[x] = fx - c0Raw;
  }
  lutWidth = width;
  lutCols = cols;
}

/**
 * Pre-accumulates `[totalWeight, sumR, sumG, sumB]` for every column in one ecology row `r`
 * across active terrestrial/wall producer slots so bilinear interpolation across a wide
 * overview row needs only 4 scalar FMAs per texel instead of looping over all species.
 */
export function fillEcologyRowStrip(
  cur: Uint16Array,
  cols: number,
  rows: number,
  speciesCount: number,
  r: number,
  activeSlots: Uint16Array,
  activeGain: Float64Array,
  activeWR: Float64Array,
  activeWG: Float64Array,
  activeWB: Float64Array,
  activeCount: number,
  dst: Float64Array,
): void {
  const colStride = rows * speciesCount;
  let cellBase = r * speciesCount;
  let o = 0;
  for (let c = 0; c < cols; c++) {
    let wSum = 0;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let a = 0; a < activeCount; a++) {
      const q = cur[cellBase + (activeSlots[a] as number)] as number;
      if (q === 0) continue;
      const d = q * INV_Q_MAX;
      wSum += d * (activeGain[a] as number);
      rSum += d * (activeWR[a] as number);
      gSum += d * (activeWG[a] as number);
      bSum += d * (activeWB[a] as number);
    }
    dst[o] = wSum;
    dst[o + 1] = rSum;
    dst[o + 2] = gSum;
    dst[o + 3] = bSum;
    cellBase += colStride;
    o += 4;
  }
}

/** Pure-TS overview plant-cover row-band blending with hoisted column LUTs and zero-alloc scratch. */
export function applyOverviewPlantsBandTs(
  cur: Uint16Array,
  cols: number,
  rows: number,
  speciesCount: number,
  activeSlots: Uint16Array,
  activeGain: Float64Array,
  activeWR: Float64Array,
  activeWG: Float64Array,
  activeWB: Float64Array,
  activeCount: number,
  baseHeights: Float32Array,
  baseAlbedo: Uint8Array,
  targetAlbedo: Uint8Array,
  width: number,
  height: number,
  r0: number,
  yStart: number,
  yEnd: number,
  waterLevelM: number,
  maxBlend: number,
  halfSat: number,
  optionBBandPairs: number,
): boolean {
  const len4 = cols * 4;
  if (scratchStripLen4 < len4) {
    scratchStripLen4 = len4;
    scratchStripA = new Float64Array(len4);
    scratchStripB = new Float64Array(len4);
    scratchStripBlend = new Float64Array(len4);
  }
  let bufA = scratchStripA;
  let bufB = scratchStripB;
  const rowBlend = scratchStripBlend;
  let cachedRowA = -1;
  let cachedRowB = -1;

  ensureColLut(width, cols);
  const colO0 = lutO0;
  const colO1 = lutO1;
  const colTx = lutTx;

  let optBMask: Uint8Array | null = null;
  if (optionBBandPairs > 0) {
    if (lutOptBWidth !== width || lutOptBPairs !== optionBBandPairs) {
      if (lutOptBWindow.length < width) lutOptBWindow = new Uint8Array(width);
      const invW = 1 / width;
      for (let x = 0; x < width; x++) {
        lutOptBWindow[x] = floorMod((x + 0.5) * invW * optionBBandPairs, 1) >= 0.5 ? 1 : 0;
      }
      lutOptBWidth = width;
      lutOptBPairs = optionBBandPairs;
    }
    optBMask = lutOptBWindow;
  }

  const useI32 =
    IS_LITTLE_ENDIAN &&
    (baseAlbedo.byteOffset & 3) === 0 &&
    (targetAlbedo.byteOffset & 3) === 0 &&
    (baseAlbedo.byteLength & 3) === 0 &&
    (targetAlbedo.byteLength & 3) === 0;
  const baseI32 = useI32
    ? new Int32Array(baseAlbedo.buffer, baseAlbedo.byteOffset, baseAlbedo.byteLength >>> 2)
    : null;
  const targetI32 = useI32
    ? new Int32Array(targetAlbedo.buffer, targetAlbedo.byteOffset, targetAlbedo.byteLength >>> 2)
    : null;

  let changed = false;

  for (let y = yStart; y < yEnd; y++) {
    const uNorm = ((y + 0.5) / height) * 2 - 1;
    const uClamp = uNorm < -1 ? -1 : Math.min(uNorm, 1);
    const fy = (uClamp + 1) * 0.5 * rows - 0.5;
    let er0: number;
    let er1: number;
    let ty: number;
    if (fy <= 0) {
      er0 = 0;
      er1 = 0;
      ty = 0;
    } else if (fy >= rows - 1) {
      er0 = rows - 1;
      er1 = rows - 1;
      ty = 0;
    } else {
      er0 = Math.floor(fy);
      er1 = er0 + 1;
      ty = fy - er0;
    }

    if (er0 !== cachedRowA) {
      if (er0 === cachedRowB) {
        const tmp = bufA;
        bufA = bufB;
        bufB = tmp;
        cachedRowB = cachedRowA;
        cachedRowA = er0;
      } else {
        fillEcologyRowStrip(
          cur,
          cols,
          rows,
          speciesCount,
          er0,
          activeSlots,
          activeGain,
          activeWR,
          activeWG,
          activeWB,
          activeCount,
          bufA,
        );
        cachedRowA = er0;
      }
    }
    if (er1 !== er0 && er1 !== cachedRowB) {
      fillEcologyRowStrip(
        cur,
        cols,
        rows,
        speciesCount,
        er1,
        activeSlots,
        activeGain,
        activeWR,
        activeWG,
        activeWB,
        activeCount,
        bufB,
      );
      cachedRowB = er1;
    }

    let strip: Float64Array;
    if (er1 === er0 || ty === 0) {
      strip = bufA;
    } else {
      const oneMinusTy = 1 - ty;
      for (let k = 0; k < len4; k++) {
        rowBlend[k] = (bufA[k] as number) * oneMinusTy + (bufB[k] as number) * ty;
      }
      strip = rowBlend;
    }

    const rowBaseIdx = (y - r0) * width;
    if (baseI32 !== null && targetI32 !== null) {
      for (let x = 0; x < width; x++) {
        const idx = rowBaseIdx + x;
        const rgba = baseI32[idx] as number;
        let nRgba = rgba;
        if ((rgba & ALPHA_MASK) !== ALPHA_MASK && (optBMask === null || optBMask[x] === 0)) {
          const h = baseHeights[idx] as number;
          if (h > waterLevelM) {
            const haw = h - waterLevelM;
            let altFactor = 1;
            if (haw > OVERVIEW_PLANT_ALT_START_M) {
              if (haw >= OVERVIEW_PLANT_ALT_END_M) {
                altFactor = 0;
              } else {
                const t = (haw - OVERVIEW_PLANT_ALT_START_M) / ALT_SPAN_M;
                const tc = t < 0 ? 0 : Math.min(t, 1);
                altFactor = 1 - tc * tc * (3 - 2 * tc);
              }
            }
            if (altFactor > 0) {
              const o0 = colO0[x] as number;
              const o1 = colO1[x] as number;
              const tx = colTx[x] as number;
              const oneMinusTx = 1 - tx;
              const totalWeight = (strip[o0] as number) * oneMinusTx + (strip[o1] as number) * tx;
              if (totalWeight > 0) {
                let shoreFactor = 1;
                if (haw < OVERVIEW_PLANT_SHORE_HEIGHT_M) {
                  const t = haw / OVERVIEW_PLANT_SHORE_HEIGHT_M;
                  const tc = t < 0 ? 0 : Math.min(t, 1);
                  shoreFactor =
                    OVERVIEW_PLANT_SHORE_MIN + ONE_MINUS_SHORE_MIN * (tc * tc * (3 - 2 * tc));
                }
                const effBio = totalWeight * altFactor * shoreFactor;
                const rawCov = maxBlend * (effBio / (effBio + halfSat));
                const cov = rawCov < 0 ? 0 : Math.min(rawCov, maxBlend);
                if (cov > 0) {
                  const invWeight = 1 / totalWeight;
                  const srRaw =
                    ((strip[o0 + 1] as number) * oneMinusTx + (strip[o1 + 1] as number) * tx) *
                    invWeight;
                  const sgRaw =
                    ((strip[o0 + 2] as number) * oneMinusTx + (strip[o1 + 2] as number) * tx) *
                    invWeight;
                  const sbRaw =
                    ((strip[o0 + 3] as number) * oneMinusTx + (strip[o1 + 3] as number) * tx) *
                    invWeight;
                  const sr = srRaw < 0 || !Number.isFinite(srRaw) ? 0 : Math.min(srRaw, 1);
                  const sg = sgRaw < 0 || !Number.isFinite(sgRaw) ? 0 : Math.min(sgRaw, 1);
                  const sb = sbRaw < 0 || !Number.isFinite(sbRaw) ? 0 : Math.min(sbRaw, 1);
                  const aR = (rgba & 255) * INV_255;
                  const aG = ((rgba >>> 8) & 255) * INV_255;
                  const aB = ((rgba >>> 16) & 255) * INV_255;
                  const dR = sr - aR;
                  const dG = sg - aG;
                  const dB = sb - aB;
                  let vR: number;
                  let vG: number;
                  let vB: number;
                  if (cov < 0.5) {
                    vR = aR + dR * cov;
                    vG = aG + dG * cov;
                    vB = aB + dB * cov;
                  } else {
                    const oneMinusCov = 1 - cov;
                    vR = sr - dR * oneMinusCov;
                    vG = sg - dG * oneMinusCov;
                    vB = sb - dB * oneMinusCov;
                  }
                  const nR = Math.round((vR < 0 ? 0 : Math.min(vR, 1)) * 255);
                  const nG = Math.round((vG < 0 ? 0 : Math.min(vG, 1)) * 255);
                  const nB = Math.round((vB < 0 ? 0 : Math.min(vB, 1)) * 255);
                  nRgba = nR | (nG << 8) | (nB << 16) | (rgba & ALPHA_MASK);
                }
              }
            }
          }
        }
        if (targetI32[idx] !== nRgba) {
          targetI32[idx] = nRgba;
          changed = true;
        }
      }
    } else {
      for (let x = 0; x < width; x++) {
        const idx = rowBaseIdx + x;
        const o = idx * 4;
        const bA = baseAlbedo[o + 3] as number;
        let nR = baseAlbedo[o] as number;
        let nG = baseAlbedo[o + 1] as number;
        let nB = baseAlbedo[o + 2] as number;
        if (bA !== 255 && (optBMask === null || optBMask[x] === 0)) {
          const h = baseHeights[idx] as number;
          if (h > waterLevelM) {
            const haw = h - waterLevelM;
            let altFactor = 1;
            if (haw > OVERVIEW_PLANT_ALT_START_M) {
              if (haw >= OVERVIEW_PLANT_ALT_END_M) {
                altFactor = 0;
              } else {
                const t = (haw - OVERVIEW_PLANT_ALT_START_M) / ALT_SPAN_M;
                const tc = t < 0 ? 0 : Math.min(t, 1);
                altFactor = 1 - tc * tc * (3 - 2 * tc);
              }
            }
            if (altFactor > 0) {
              const o0 = colO0[x] as number;
              const o1 = colO1[x] as number;
              const tx = colTx[x] as number;
              const oneMinusTx = 1 - tx;
              const totalWeight = (strip[o0] as number) * oneMinusTx + (strip[o1] as number) * tx;
              if (totalWeight > 0) {
                let shoreFactor = 1;
                if (haw < OVERVIEW_PLANT_SHORE_HEIGHT_M) {
                  const t = haw / OVERVIEW_PLANT_SHORE_HEIGHT_M;
                  const tc = t < 0 ? 0 : Math.min(t, 1);
                  shoreFactor =
                    OVERVIEW_PLANT_SHORE_MIN + ONE_MINUS_SHORE_MIN * (tc * tc * (3 - 2 * tc));
                }
                const effBio = totalWeight * altFactor * shoreFactor;
                const rawCov = maxBlend * (effBio / (effBio + halfSat));
                const cov = rawCov < 0 ? 0 : Math.min(rawCov, maxBlend);
                if (cov > 0) {
                  const invWeight = 1 / totalWeight;
                  const srRaw =
                    ((strip[o0 + 1] as number) * oneMinusTx + (strip[o1 + 1] as number) * tx) *
                    invWeight;
                  const sgRaw =
                    ((strip[o0 + 2] as number) * oneMinusTx + (strip[o1 + 2] as number) * tx) *
                    invWeight;
                  const sbRaw =
                    ((strip[o0 + 3] as number) * oneMinusTx + (strip[o1 + 3] as number) * tx) *
                    invWeight;
                  const sr = srRaw < 0 || !Number.isFinite(srRaw) ? 0 : Math.min(srRaw, 1);
                  const sg = sgRaw < 0 || !Number.isFinite(sgRaw) ? 0 : Math.min(sgRaw, 1);
                  const sb = sbRaw < 0 || !Number.isFinite(sbRaw) ? 0 : Math.min(sbRaw, 1);
                  const aR = nR * INV_255;
                  const aG = nG * INV_255;
                  const aB = nB * INV_255;
                  const dR = sr - aR;
                  const dG = sg - aG;
                  const dB = sb - aB;
                  let vR: number;
                  let vG: number;
                  let vB: number;
                  if (cov < 0.5) {
                    vR = aR + dR * cov;
                    vG = aG + dG * cov;
                    vB = aB + dB * cov;
                  } else {
                    const oneMinusCov = 1 - cov;
                    vR = sr - dR * oneMinusCov;
                    vG = sg - dG * oneMinusCov;
                    vB = sb - dB * oneMinusCov;
                  }
                  nR = Math.round((vR < 0 ? 0 : Math.min(vR, 1)) * 255);
                  nG = Math.round((vG < 0 ? 0 : Math.min(vG, 1)) * 255);
                  nB = Math.round((vB < 0 ? 0 : Math.min(vB, 1)) * 255);
                }
              }
            }
          }
        }
        if (
          targetAlbedo[o] !== nR ||
          targetAlbedo[o + 1] !== nG ||
          targetAlbedo[o + 2] !== nB ||
          targetAlbedo[o + 3] !== bA
        ) {
          targetAlbedo[o] = nR;
          targetAlbedo[o + 1] = nG;
          targetAlbedo[o + 2] = nB;
          targetAlbedo[o + 3] = bA;
          changed = true;
        }
      }
    }
  }

  return changed;
}
