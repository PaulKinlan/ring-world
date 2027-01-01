// Exact O(N) zero-allocation stamped toroidal 2D spatial-hash shelter evaluator
// (`packages/sim/src/building/shelter-grid.ts`, Design 70 ALGO_TS_FIRST / JS_WINS_REVERT, Refs #5376).
//
// Replaces the quadratic O(A*N) double loop in both `log.ts` and the retired `building-kernel.wasm`
// while preserving bit-exact `deltaPosS` geometry, Pass-0 beacon / Pass-1 roof-slate priority,
// tie-breaking, `#2216` corrupt-part isolation, and unbounded part counts (`N > 1,024`).
import { floorMod, TILE_BASE_M } from '@arcward/core';
import {
  BUILDING_SHELTER_RADIUS_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartRecord,
  type BuildingShelterEvaluation,
} from './types.ts';

const MAX_SAFE_RING_COORD = 1e15;
const MAX_SHELTER_DH_M = 6.5;
/** Spatial cell width (`16 m = 2 * BUILDING_SHELTER_RADIUS_M`), exact divisor of `TILE_BASE_M = 64 m`
 * with `8 m` float-rounding slack so every neighbor within `<= 8 m` lies strictly in the 3x3 cells. */
const CELL_M = 16.0;
const INV_CELL_M = 0.0625; // exact 2^-4
const CELLS_PER_TILE = TILE_BASE_M / CELL_M; // 4
const MAX_QUANTIZED_TILES = 1.125e14; // tiles * 4 <= 4.5e14 < 2^53

const HASH_SIZE = 2048;
const HASH_MASK = HASH_SIZE - 1;
const HASH_PRIME_S = 73856093;
const HASH_PRIME_U = 19349663;
const DIRECT_SCAN_THRESHOLD = 20;

const headStamp = new Uint32Array(HASH_SIZE);
const headIdx = new Int32Array(HASH_SIZE);
let curStamp = 1;

let scratchCap = 256;
let partNext = new Int32Array(scratchCap);
let partCellS = new Float64Array(scratchCap);
let partCellU = new Float64Array(scratchCap);
let partTs0 = new Float64Array(scratchCap);
let partS = new Float64Array(scratchCap);
let partU = new Float64Array(scratchCap);
let partH = new Float64Array(scratchCap);
// -1 invalid pos/null, 0 wallSupport, 1 roofCover, 2 shelter-beacon, 3 unknown-kind w/ finite pos
let partKindCode = new Int8Array(scratchCap);
let beaconIdx = new Int32Array(scratchCap);
let roofIdx = new Int32Array(scratchCap);

function ensureScratch(count: number): void {
  if (count <= scratchCap) return;
  let nextCap = scratchCap;
  while (nextCap < count) nextCap <<= 1;
  scratchCap = nextCap;
  partNext = new Int32Array(nextCap);
  partCellS = new Float64Array(nextCap);
  partCellU = new Float64Array(nextCap);
  partTs0 = new Float64Array(nextCap);
  partS = new Float64Array(nextCap);
  partU = new Float64Array(nextCap);
  partH = new Float64Array(nextCap);
  partKindCode = new Int8Array(nextCap);
  beaconIdx = new Int32Array(nextCap);
  roofIdx = new Int32Array(nextCap);
}

/** 0-ULP bit-exact mirror of `@arcward/core` `deltaPosS` with fast-paths skipping redundant `%`. */
function fastBuildingDeltaPosS(
  aTs0: number,
  aS: number,
  bTs0: number,
  bS: number,
  C: number,
  halfC: number,
  tiles: number,
  halfTiles: number,
): number {
  let dt = bTs0 - aTs0;
  if (dt === 0) {
    let d = bS - aS;
    if (d >= C || d <= -C) d = d % C;
    if (d > halfC) d -= C;
    else if (d <= -halfC) d += C;
    return d === 0 ? 0 : d;
  }
  if (dt >= tiles || dt <= -tiles) dt = dt % tiles;
  if (dt > halfTiles) dt -= tiles;
  else if (dt < -halfTiles) dt += tiles;
  let d = dt * TILE_BASE_M + (bS - aS);
  if (d >= C || d <= -C) d = d % C;
  if (d > halfC) d -= C;
  else if (d <= -halfC) d += C;
  return d === 0 ? 0 : d;
}

function classifyPartKind(kind: unknown): number {
  if (kind === 'stone-wall' || kind === 'timber-beam' || kind === 'alloy-strut') return 0;
  if (kind === 'roof-slate') return 1;
  if (kind === 'shelter-beacon') return 2;
  return 3;
}

function isSafeCoord(v: unknown): v is number {
  return typeof v === 'number' && v >= -MAX_SAFE_RING_COORD && v <= MAX_SAFE_RING_COORD;
}

function countBits4(mask: number): number {
  return (mask & 1) + ((mask >>> 1) & 1) + ((mask >>> 2) & 1) + ((mask >>> 3) & 1);
}

function evaluateDirectScan(
  parts: readonly BuildingPartRecord[],
  count: number,
  beaconCount: number,
  roofCountTotal: number,
  C: number,
  halfC: number,
  tiles: number,
  halfTiles: number,
  rMax: number,
  rMaxSq: number,
  bufEnc: Uint8Array | null,
  bufCap: number,
  out: BuildingShelterEvaluation,
): BuildingShelterEvaluation {
  const pTs0 = partTs0;
  const pS = partS;
  const pU = partU;
  const pH = partH;
  const pKc = partKindCode;
  const bIdx = beaconIdx;
  const rIdx = roofIdx;

  let bestWalls = 0;
  let bestRoofs = 0;
  let winIdx = -1;

  for (let pass = 0; pass < 2 && winIdx < 0; pass++) {
    const aArr = pass === 0 ? bIdx : rIdx;
    const aCount = pass === 0 ? beaconCount : roofCountTotal;
    for (let ai = 0; ai < aCount; ai++) {
      const a = aArr[ai] as number;
      const aTs0 = pTs0[a] as number;
      const aS = pS[a] as number;
      const aU = pU[a] as number;
      const aH = pH[a] as number;

      let wallCount = 0;
      let roofCount = 0;
      let quadMask = 0;
      for (let i = 0; i < count; i++) {
        const kc = pKc[i] as number;
        if (kc < 0 || kc > 1) continue;
        const dh = (pH[i] as number) - aH;
        if (dh > MAX_SHELTER_DH_M || dh < -MAX_SHELTER_DH_M) continue;
        const du = (pU[i] as number) - aU;
        if (du > rMax || du < -rMax) continue;
        const ds = fastBuildingDeltaPosS(
          aTs0,
          aS,
          pTs0[i] as number,
          pS[i] as number,
          C,
          halfC,
          tiles,
          halfTiles,
        );
        if (!Number.isFinite(ds) || ds * ds + du * du > rMaxSq) continue;
        if (kc === 1) {
          roofCount++;
        } else {
          wallCount++;
          const ads = ds < 0 ? -ds : ds;
          const adu = du < 0 ? -du : du;
          if (ads >= adu) quadMask |= ds >= 0 ? 1 : 2;
          else quadMask |= du >= 0 ? 4 : 8;
        }
      }

      if (wallCount >= 3 && countBits4(quadMask) >= 3 && roofCount >= 1) {
        winIdx = a;
        out.wallCount = wallCount;
        out.roofCount = roofCount;
        break;
      }
      if (wallCount + roofCount > bestWalls + bestRoofs) {
        bestWalls = wallCount;
        bestRoofs = roofCount;
      }
    }
  }

  if (winIdx < 0) {
    out.wallCount = bestWalls;
    out.roofCount = bestRoofs;
    return out;
  }

  const wTs0 = pTs0[winIdx] as number;
  const wS = pS[winIdx] as number;
  const wU = pU[winIdx] as number;
  const wH = pH[winIdx] as number;
  out.sheltered = true;
  out.shelterCenter = { ts0: wTs0, s: wS, u: wU, h: wH };

  for (let i = 0; i < count; i++) {
    if ((pKc[i] as number) < 0) continue;
    const dh = (pH[i] as number) - wH;
    if (dh > MAX_SHELTER_DH_M || dh < -MAX_SHELTER_DH_M) continue;
    const du = (pU[i] as number) - wU;
    if (du > rMax || du < -rMax) continue;
    const ds = fastBuildingDeltaPosS(
      wTs0,
      wS,
      pTs0[i] as number,
      pS[i] as number,
      C,
      halfC,
      tiles,
      halfTiles,
    );
    if (Number.isFinite(ds) && ds * ds + du * du <= rMaxSq) {
      (parts[i] as BuildingPartRecord).enclosed = true;
      if (bufEnc && i < bufCap) bufEnc[i] = 1;
    }
  }
  return out;
}

/**
 * Exact O(N) zero-allocation enclosed-shelter solver using a stamped 16 m toroidal 2D spatial hash
 * with exact cell-key collision filtering and direct-scan fallback for tiny rings or `N <= 20`.
 */
export function evaluateEnclosedShelterGrid(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
  buf: BuildingPartInstanceBuffer | null,
  out: BuildingShelterEvaluation,
): BuildingShelterEvaluation {
  const count = parts.length;
  out.sheltered = false;
  out.shelterCenter = null;
  out.radiusM = BUILDING_SHELTER_RADIUS_M;
  out.wallCount = 0;
  out.roofCount = 0;
  const bufEnc = buf ? buf.enclosed : null;
  const bufCap = buf ? buf.capacity : 0;
  if (bufEnc && count > 0) {
    bufEnc.fill(0, 0, Math.min(count, bufCap));
  }
  if (count === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    for (let i = 0; i < count; i++) {
      const p = parts[i];
      if (p) p.enclosed = false;
    }
    return out;
  }

  // Only beacons and slate roofs can anchor a shelter. Without either, clearing
  // the previous result is sufficient; no spatial hash or scratch growth is needed.
  let hasAnchor = false;
  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.kind === 'shelter-beacon' || p.kind === 'roof-slate') {
      hasAnchor = true;
      break;
    }
    p.enclosed = false;
  }
  if (!hasAnchor) return out;

  ensureScratch(count);
  const rMax = BUILDING_SHELTER_RADIUS_M;
  const rMaxSq = rMax * rMax;
  const tiles = circumferenceM / TILE_BASE_M;
  const halfTiles = tiles * 0.5;
  const halfC = circumferenceM * 0.5;
  const isQuantized64 = Number.isInteger(tiles) && tiles > 0 && tiles <= MAX_QUANTIZED_TILES;
  const cellsAround = isQuantized64 ? tiles * CELLS_PER_TILE : Math.floor(circumferenceM / CELL_M);
  const useHash =
    count > DIRECT_SCAN_THRESHOLD &&
    circumferenceM <= MAX_SAFE_RING_COORD &&
    Number.isFinite(cellsAround) &&
    cellsAround >= 3 &&
    cellsAround <= MAX_SAFE_RING_COORD;
  const invCellM = isQuantized64 ? INV_CELL_M : cellsAround / circumferenceM;

  let stamp = 0;
  if (useHash) {
    curStamp = (curStamp + 1) >>> 0;
    if (curStamp === 0) {
      headStamp.fill(0);
      curStamp = 1;
    }
    stamp = curStamp;
  }

  const pNext = partNext;
  const pCs = partCellS;
  const pCu = partCellU;
  const pTs0 = partTs0;
  const pS = partS;
  const pU = partU;
  const pH = partH;
  const pKc = partKindCode;
  const bIdx = beaconIdx;
  const rIdx = roofIdx;

  let beaconCount = 0;
  let roofAnchorCount = 0;

  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (!p) {
      pKc[i] = -1;
      continue;
    }
    p.enclosed = false;
    const pos = p.pos;
    if (!pos || typeof pos !== 'object') {
      pKc[i] = -1;
      continue;
    }
    const ts0 = pos.ts0;
    const s = pos.s;
    const u = pos.u;
    const h = pos.h;
    if (!isSafeCoord(ts0) || !isSafeCoord(s) || !isSafeCoord(u) || !isSafeCoord(h)) {
      pKc[i] = -1;
      continue;
    }
    const kc = classifyPartKind(p.kind);
    pKc[i] = kc;
    pTs0[i] = ts0;
    pS[i] = s;
    pU[i] = u;
    pH[i] = h;
    if (kc === 2) bIdx[beaconCount++] = i;
    else if (kc === 1) rIdx[roofAnchorCount++] = i;

    if (useHash) {
      let cs: number;
      if (isQuantized64) {
        if (ts0 >= 0 && ts0 < tiles && Number.isInteger(ts0) && s >= 0 && s < TILE_BASE_M) {
          cs = ts0 * CELLS_PER_TILE + ((s * INV_CELL_M) | 0);
        } else {
          const ts0Floor = Math.floor(ts0);
          const sTot = (ts0 - ts0Floor) * TILE_BASE_M + s;
          let carry = Math.floor(sTot / TILE_BASE_M);
          let ns = sTot - carry * TILE_BASE_M;
          if (ns >= TILE_BASE_M) {
            ns = 0;
            carry += 1;
          } else if (ns < 0) {
            ns = 0;
          }
          const nt = floorMod(ts0Floor + carry, tiles);
          const sub = (ns * INV_CELL_M) | 0;
          cs = nt * CELLS_PER_TILE + Math.min(sub, 3);
        }
      } else {
        const absPos = floorMod(floorMod(ts0, tiles) * TILE_BASE_M + s, circumferenceM);
        const raw = Math.floor(absPos * invCellM);
        cs = raw >= cellsAround ? cellsAround - 1 : Math.max(raw, 0);
      }
      const cu = Math.floor(u * INV_CELL_M);
      pCs[i] = cs;
      pCu[i] = cu;
      const slot = (Math.imul(cs | 0, HASH_PRIME_S) ^ Math.imul(cu | 0, HASH_PRIME_U)) & HASH_MASK;
      pNext[i] = headStamp[slot] === stamp ? (headIdx[slot] as number) : -1;
      headStamp[slot] = stamp;
      headIdx[slot] = i;
    }
  }

  if (beaconCount === 0 && roofAnchorCount === 0) return out;

  if (!useHash) {
    return evaluateDirectScan(
      parts,
      count,
      beaconCount,
      roofAnchorCount,
      circumferenceM,
      halfC,
      tiles,
      halfTiles,
      rMax,
      rMaxSq,
      bufEnc,
      bufCap,
      out,
    );
  }

  let bestWalls = 0;
  let bestRoofs = 0;
  let winIdx = -1;

  for (let pass = 0; pass < 2 && winIdx < 0; pass++) {
    const aArr = pass === 0 ? bIdx : rIdx;
    const aCount = pass === 0 ? beaconCount : roofAnchorCount;
    for (let ai = 0; ai < aCount; ai++) {
      const a = aArr[ai] as number;
      const aTs0 = pTs0[a] as number;
      const aS = pS[a] as number;
      const aU = pU[a] as number;
      const aH = pH[a] as number;
      const aCs = pCs[a] as number;
      const aCu = pCu[a] as number;

      let wallCount = 0;
      let roofCount = 0;
      let quadMask = 0;

      let csM = aCs - 1;
      if (csM < 0) csM += cellsAround;
      let csP = aCs + 1;
      if (csP >= cellsAround) csP -= cellsAround;
      const hs0 = Math.imul(csM | 0, HASH_PRIME_S);
      const hs1 = Math.imul(aCs | 0, HASH_PRIME_S);
      const hs2 = Math.imul(csP | 0, HASH_PRIME_S);

      for (let duCell = -1; duCell <= 1; duCell++) {
        const nCu = aCu + duCell;
        const hu = Math.imul(nCu | 0, HASH_PRIME_U);
        for (let dsStep = 0; dsStep < 3; dsStep++) {
          const nCs = dsStep === 0 ? csM : dsStep === 1 ? aCs : csP;
          const slot = ((dsStep === 0 ? hs0 : dsStep === 1 ? hs1 : hs2) ^ hu) & HASH_MASK;
          if (headStamp[slot] !== stamp) continue;
          let idx = headIdx[slot] as number;
          while (idx >= 0) {
            if (pCs[idx] === nCs && pCu[idx] === nCu) {
              const kc = pKc[idx] as number;
              if (kc <= 1) {
                const dh = (pH[idx] as number) - aH;
                if (dh <= MAX_SHELTER_DH_M && dh >= -MAX_SHELTER_DH_M) {
                  const du = (pU[idx] as number) - aU;
                  if (du <= rMax && du >= -rMax) {
                    const ds = fastBuildingDeltaPosS(
                      aTs0,
                      aS,
                      pTs0[idx] as number,
                      pS[idx] as number,
                      circumferenceM,
                      halfC,
                      tiles,
                      halfTiles,
                    );
                    if (Number.isFinite(ds) && ds * ds + du * du <= rMaxSq) {
                      if (kc === 1) {
                        roofCount++;
                      } else {
                        wallCount++;
                        const ads = ds < 0 ? -ds : ds;
                        const adu = du < 0 ? -du : du;
                        if (ads >= adu) quadMask |= ds >= 0 ? 1 : 2;
                        else quadMask |= du >= 0 ? 4 : 8;
                      }
                    }
                  }
                }
              }
            }
            idx = pNext[idx] as number;
          }
        }
      }

      if (wallCount >= 3 && countBits4(quadMask) >= 3 && roofCount >= 1) {
        winIdx = a;
        out.wallCount = wallCount;
        out.roofCount = roofCount;
        break;
      }
      if (wallCount + roofCount > bestWalls + bestRoofs) {
        bestWalls = wallCount;
        bestRoofs = roofCount;
      }
    }
  }

  if (winIdx < 0) {
    out.wallCount = bestWalls;
    out.roofCount = bestRoofs;
    return out;
  }

  const wTs0 = pTs0[winIdx] as number;
  const wS = pS[winIdx] as number;
  const wU = pU[winIdx] as number;
  const wH = pH[winIdx] as number;
  out.sheltered = true;
  out.shelterCenter = { ts0: wTs0, s: wS, u: wU, h: wH };

  const wCs = pCs[winIdx] as number;
  const wCu = pCu[winIdx] as number;
  let csM = wCs - 1;
  if (csM < 0) csM += cellsAround;
  let csP = wCs + 1;
  if (csP >= cellsAround) csP -= cellsAround;
  const hs0 = Math.imul(csM | 0, HASH_PRIME_S);
  const hs1 = Math.imul(wCs | 0, HASH_PRIME_S);
  const hs2 = Math.imul(csP | 0, HASH_PRIME_S);

  for (let duCell = -1; duCell <= 1; duCell++) {
    const nCu = wCu + duCell;
    const hu = Math.imul(nCu | 0, HASH_PRIME_U);
    for (let dsStep = 0; dsStep < 3; dsStep++) {
      const nCs = dsStep === 0 ? csM : dsStep === 1 ? wCs : csP;
      const slot = ((dsStep === 0 ? hs0 : dsStep === 1 ? hs1 : hs2) ^ hu) & HASH_MASK;
      if (headStamp[slot] !== stamp) continue;
      let idx = headIdx[slot] as number;
      while (idx >= 0) {
        if (pCs[idx] === nCs && pCu[idx] === nCu) {
          const dh = (pH[idx] as number) - wH;
          if (dh <= MAX_SHELTER_DH_M && dh >= -MAX_SHELTER_DH_M) {
            const du = (pU[idx] as number) - wU;
            if (du <= rMax && du >= -rMax) {
              const ds = fastBuildingDeltaPosS(
                wTs0,
                wS,
                pTs0[idx] as number,
                pS[idx] as number,
                circumferenceM,
                halfC,
                tiles,
                halfTiles,
              );
              if (Number.isFinite(ds) && ds * ds + du * du <= rMaxSq) {
                (parts[idx] as BuildingPartRecord).enclosed = true;
                if (bufEnc && idx < bufCap) bufEnc[idx] = 1;
              }
            }
          }
        }
        idx = pNext[idx] as number;
      }
    }
  }
  return out;
}
