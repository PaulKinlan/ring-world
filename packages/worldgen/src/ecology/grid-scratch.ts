// Reusable module-level scratch buffers and per-column seasonal suitability evaluator.
import { ECOLOGY_MAX_SPECIES, ECOLOGY_Q_MAX } from './layout.ts';
import { createSeasonForcing } from './season.ts';

export const scratchSeason = createSeasonForcing();
export const scratchMigrated = new Int32Array(ECOLOGY_MAX_SPECIES);
export const scratchDynSuit = new Int32Array(ECOLOGY_MAX_SPECIES);
export const scratchGain = new Int32Array(ECOLOGY_MAX_SPECIES);
export const scratchLoss = new Int32Array(ECOLOGY_MAX_SPECIES);
export const scratchMigRate = new Uint16Array(ECOLOGY_MAX_SPECIES);
export const scratchEffGrowth = new Uint16Array(ECOLOGY_MAX_SPECIES);
export const scratchBaseMort = new Uint16Array(ECOLOGY_MAX_SPECIES);
let scratchLinkIntake = new Uint16Array(ECOLOGY_MAX_SPECIES * 4);
export let scratchColW = new Uint16Array(0);
export let scratchColC = new Uint16Array(0);
export let scratchColE = new Uint16Array(0);

export function ensureLinkIntakeScratch(linkCount: number): Uint16Array {
  if (scratchLinkIntake.length < linkCount) {
    scratchLinkIntake = new Uint16Array(linkCount);
  }
  return scratchLinkIntake;
}

export function ensureColScratch(len: number): void {
  if (scratchColC.length < len) {
    scratchColW = new Uint16Array(len);
    scratchColC = new Uint16Array(len);
    scratchColE = new Uint16Array(len);
  }
}

export function fillColDynSuit(
  col: number,
  rows: number,
  speciesCount: number,
  suitArr: Uint16Array,
  tempArr: Int16Array,
  optTemp: Int16Array,
  invTol: Uint16Array,
  seasonTempDelta: number,
  wetBlend: number,
  hasTempShift: boolean,
  hasWetShift: boolean,
  out: Uint16Array,
): void {
  const colOff = col * rows;
  if (!hasTempShift && !hasWetShift) {
    const start = colOff * speciesCount;
    const len = rows * speciesCount;
    for (let i = 0; i < len; i++) {
      out[i] = suitArr[start + i] as number;
    }
    return;
  }
  const wetHalf = wetBlend >>> 1;
  const wetWide = wetBlend > 65_535;
  for (let row = 0; row < rows; row++) {
    const cell = colOff + row;
    const tC = tempArr[cell] as number;
    const srcBase = cell * speciesCount;
    const dstBase = row * speciesCount;
    for (let sp = 0; sp < speciesCount; sp++) {
      let suit = suitArr[srcBase + sp] as number;
      if (suit === 0) {
        out[dstBase + sp] = 0;
        continue;
      }
      if (hasTempShift) {
        const optT = optTemp[sp] as number;
        const dBaseRaw = tC - optT;
        const dBase = dBaseRaw < 0 ? -dBaseRaw : dBaseRaw;
        const dNowRaw = tC + seasonTempDelta - optT;
        const dNow = dNowRaw < 0 ? -dNowRaw : dNowRaw;
        const delta = dBase - dNow;
        if (delta !== 0) {
          const mag = delta < 0 ? -delta : delta;
          const tol = invTol[sp] as number;
          // Saturate cleanly before Math.imul wraps uint32 modulo 2^32 for huge finite temp deltas.
          const shift =
            mag >= 131_072 || mag * tol >= 131_072
              ? ECOLOGY_Q_MAX
              : (Math.imul(mag, tol) >>> 0) >>> 1;
          suit = delta > 0 ? suit + shift : suit - shift;
        }
      }
      if (suit <= 0) {
        out[dstBase + sp] = 0;
        continue;
      }
      if (suit > ECOLOGY_Q_MAX) suit = ECOLOGY_Q_MAX;
      if (hasWetShift) {
        suit = wetWide
          ? (Math.imul(suit, wetHalf) >>> 0) >>> 15
          : (Math.imul(suit, wetBlend) >>> 0) >>> 16;
        if (suit > ECOLOGY_Q_MAX) suit = ECOLOGY_Q_MAX;
      }
      out[dstBase + sp] = suit;
    }
  }
}
