// Generation-scoped 16x4 associative CarveSet block cache and conservative per-block water/gully
// classification for `migrationJourneys` terrain probes.
import type { RingPos } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { type CarveSet, createCarveSet, gatherRegion } from '../water/carve/valley.ts';

const PROBE_MEMO_SIZE = 512;
const PROBE_MEMO_MASK = PROBE_MEMO_SIZE - 1;
const MEMO_NULL = 1;
const MEMO_HIT = 2;

const memoGen = new Int32Array(PROBE_MEMO_SIZE);
const memoState = new Uint8Array(PROBE_MEMO_SIZE);
const memoWrappedS = new Float64Array(PROBE_MEMO_SIZE);
const memoU = new Float64Array(PROBE_MEMO_SIZE);
const memoTs0 = new Float64Array(PROBE_MEMO_SIZE);
const memoS = new Float64Array(PROBE_MEMO_SIZE);
const memoH = new Float64Array(PROBE_MEMO_SIZE);

export function resetProbeMemo(): void {
  memoGen.fill(0);
}

export function probeMemoLookup(
  gen: number,
  mKeyS: number,
  mKeyU: number,
): { slot: number; hit: boolean; pos: RingPos | null } | null {
  const qs = Math.trunc(mKeyS * 16) | 0;
  const qu = Math.trunc(mKeyU * 16) | 0;
  const slot = ((Math.imul(qs, 0x9e37_79b1) ^ Math.imul(qu, 0x85eb_ca77)) >>> 0) & PROBE_MEMO_MASK;
  if (memoGen[slot] === gen && memoWrappedS[slot] === mKeyS && memoU[slot] === mKeyU) {
    const st = memoState[slot] as number;
    if (st === MEMO_NULL) return { slot, hit: true, pos: null };
    if (st === MEMO_HIT) {
      return {
        slot,
        hit: true,
        pos: {
          ts0: memoTs0[slot] as number,
          s: memoS[slot] as number,
          u: mKeyU,
          h: memoH[slot] as number,
        },
      };
    }
  }
  return { slot, hit: false, pos: null };
}

export function probeMemoSlotIndex(mKeyS: number, mKeyU: number): number {
  const qs = Math.trunc(mKeyS * 16) | 0;
  const qu = Math.trunc(mKeyU * 16) | 0;
  return ((Math.imul(qs, 0x9e37_79b1) ^ Math.imul(qu, 0x85eb_ca77)) >>> 0) & PROBE_MEMO_MASK;
}

export function probeMemoRead(slot: number, gen: number, mKeyS: number, mKeyU: number): number {
  if (memoGen[slot] === gen && memoWrappedS[slot] === mKeyS && memoU[slot] === mKeyU) {
    return memoState[slot] as number;
  }
  return 0;
}

export function probeMemoGetPos(slot: number, u: number): RingPos {
  return { ts0: memoTs0[slot] as number, s: memoS[slot] as number, u, h: memoH[slot] as number };
}

export function recordMemoNull(slot: number, gen: number, mKeyS: number, mKeyU: number): null {
  memoGen[slot] = gen;
  memoState[slot] = MEMO_NULL;
  memoWrappedS[slot] = mKeyS;
  memoU[slot] = mKeyU;
  return null;
}

export function recordMemoHit(
  slot: number,
  gen: number,
  mKeyS: number,
  mKeyU: number,
  ts0: number,
  ns: number,
  u: number,
  h: number,
): RingPos {
  memoGen[slot] = gen;
  memoState[slot] = MEMO_HIT;
  memoWrappedS[slot] = mKeyS;
  memoU[slot] = mKeyU;
  memoTs0[slot] = ts0;
  memoS[slot] = ns;
  memoH[slot] = h;
  return { ts0, s: ns, u, h };
}

const BLOCK_PAD_M = 1.0;
const BLOCK_COVER_SLACK_M = 0.5;
const CACHE_SETS = 16;
const CACHE_WAYS = 4;
const CACHE_SLOTS = CACHE_SETS * CACHE_WAYS;

export const CARVE_NONE = 0;
export const CARVE_GULLY_ONLY = 1;
export const CARVE_WATER = 2;

export interface CarveCacheSlot {
  gen: number;
  bi: number;
  bj: number;
  sMinCov: number;
  sMaxCov: number;
  uMinCov: number;
  uMaxCov: number;
  waterMask: number;
  readonly set: CarveSet;
}

const slots: Array<CarveCacheSlot | undefined> = new Array(CACHE_SLOTS);
const wayCursor = new Uint8Array(CACHE_SETS);
let nextGen = 1;

export function allocateCarveSessionGen(): number {
  const gen = nextGen++;
  if (nextGen >= 0x7fff_fff0) {
    for (let i = 0; i < CACHE_SLOTS; i++) {
      const slot = slots[i];
      if (slot) slot.gen = 0;
    }
    nextGen = 1;
  }
  return gen;
}

export function releaseCarveSessionSlots(gen: number): void {
  for (let i = 0; i < CACHE_SLOTS; i++) {
    const slot = slots[i];
    if (slot && slot.gen === gen) {
      slot.gen = 0;
      slot.set.ctx = null;
      slot.set.provinces.length = 0;
      slot.set.fineGrid = null;
      slot.set.fineGridBuf.blocks.length = 0;
    }
  }
}

/**
 * Classifies whether any province water segment, lake, or gully can touch `[sLo, sHi] x [uLo, uHi]`
 * inside `set` (matching `carveInSet` semantics conservatively and allocation-free).
 */
export function classifyBlockWater(
  set: CarveSet,
  C: number,
  sLo: number,
  sHi: number,
  uLo: number,
  uHi: number,
): number {
  const fg = set.fineGrid;
  if (fg !== null) {
    return fg.hasSegments || fg.hasLakes ? CARVE_WATER : CARVE_GULLY_ONLY;
  }
  const provinces = set.provinces;
  const np = provinces.length;
  if (np === 0) return CARVE_NONE;

  let hasGully = false;
  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi];
    if (!p) continue;
    let rsLo = sLo - p.originS;
    if (rsLo > (p.spanS + C) * 0.5) rsLo -= C;
    else if (rsLo < (p.spanS - C) * 0.5) rsLo += C;
    let rsHi = sHi - p.originS;
    if (rsHi > (p.spanS + C) * 0.5) rsHi -= C;
    else if (rsHi < (p.spanS - C) * 0.5) rsHi += C;
    if (rsHi < rsLo) return CARVE_WATER;

    const cM = p.cellM;
    const invCell = 1 / cM;
    const ruLo = uLo - p.originU;
    const ruHi = uHi - p.originU;
    const ciMin = Math.floor(rsLo * invCell);
    const ciMax = Math.floor(rsHi * invCell);
    const cjMin = Math.floor(ruLo * invCell);
    const cjMax = Math.floor(ruHi * invCell);

    if (p.count > 0) {
      const pad = p.bucketPad ?? 0;
      const bnx = p.nx + 2 * pad;
      const bny = p.ny + 2 * pad;
      const bciMin = Math.max(0, ciMin + pad);
      const bciMax = Math.min(bnx - 1, ciMax + pad);
      const bcjMin = Math.max(0, cjMin + pad);
      const bcjMax = Math.min(bny - 1, cjMax + pad);
      for (let bcj = bcjMin; bcj <= bcjMax; bcj++) {
        const row = bcj * bnx;
        for (let bci = bciMin; bci <= bciMax; bci++) {
          const bc = row + bci;
          if ((p.bucketStart[bc] as number) < (p.bucketStart[bc + 1] as number)) {
            return CARVE_WATER;
          }
        }
      }
    }

    if (p.lakeLevel.length > 0) {
      const i0Min = Math.floor(rsLo * invCell - 0.5);
      const i0Max = Math.floor(rsHi * invCell - 0.5);
      const j0Min = Math.floor(ruLo * invCell - 0.5);
      const j0Max = Math.floor(ruHi * invCell - 0.5);
      if (i0Max >= -1 && j0Max >= -1 && i0Min < p.nx && j0Min < p.ny) {
        if (i0Min < 0 || j0Min < 0 || i0Max >= p.nx || j0Max >= p.ny) {
          return CARVE_WATER;
        }
        for (let j0 = j0Min; j0 <= j0Max; j0++) {
          const row = j0 * p.nx;
          for (let i0 = i0Min; i0 <= i0Max; i0++) {
            if ((p.lakeNear[row + i0] as number) !== 0) return CARVE_WATER;
          }
        }
      }
    }

    if (!hasGully) {
      const gciMin = Math.max(0, ciMin);
      const gciMax = Math.min(p.nx - 1, ciMax);
      const gcjMin = Math.max(0, cjMin);
      const gcjMax = Math.min(p.ny - 1, cjMax);
      for (let cj = gcjMin; cj <= gcjMax && !hasGully; cj++) {
        const row = cj * p.nx;
        for (let ci = gciMin; ci <= gciMax; ci++) {
          if ((p.gullyDir[row + ci] as number) !== 255) {
            hasGully = true;
            break;
          }
        }
      }
    }
  }
  return hasGully ? CARVE_GULLY_ONLY : CARVE_NONE;
}

export function lookupOrGatherCarveSlot(
  ctx: RingContext,
  C: number,
  blockM: number,
  gen: number,
  lastSlot: CarveCacheSlot | null,
  absNormS: number,
  u: number,
): CarveCacheSlot {
  if (
    lastSlot !== null &&
    absNormS >= lastSlot.sMinCov &&
    absNormS <= lastSlot.sMaxCov &&
    u >= lastSlot.uMinCov &&
    u <= lastSlot.uMaxCov
  ) {
    return lastSlot;
  }
  const bi = Math.floor(absNormS / blockM);
  const bj = Math.floor(u / blockM);
  const setIdx = ((Math.imul(bi, 73_856_093) ^ Math.imul(bj, 19_349_663)) >>> 0) & (CACHE_SETS - 1);
  const baseIdx = setIdx * CACHE_WAYS;

  let freeSlotIdx = -1;
  for (let w = 0; w < CACHE_WAYS; w++) {
    const slot = slots[baseIdx + w];
    if (!slot) {
      freeSlotIdx = baseIdx + w;
      break;
    }
    if (slot.gen === gen && slot.bi === bi && slot.bj === bj) {
      return slot;
    }
    if (slot.gen !== gen && freeSlotIdx < 0) {
      freeSlotIdx = baseIdx + w;
    }
  }

  let pickIdx = freeSlotIdx;
  if (pickIdx < 0) {
    const nextWay = ((wayCursor[setIdx] as number) + 1) & (CACHE_WAYS - 1);
    wayCursor[setIdx] = nextWay;
    pickIdx = baseIdx + nextWay;
  }
  let slot = slots[pickIdx];
  if (!slot) {
    slot = {
      gen: 0,
      bi: 0,
      bj: 0,
      sMinCov: 0,
      sMaxCov: 0,
      uMinCov: 0,
      uMaxCov: 0,
      waterMask: CARVE_WATER,
      set: createCarveSet(),
    };
    slots[pickIdx] = slot;
  }

  const s0 = bi * blockM;
  const s1 = s0 + blockM;
  const u0 = bj * blockM;
  const u1 = u0 + blockM;
  slot.gen = 0;
  gatherRegion(
    ctx,
    s0 + blockM * 0.5,
    blockM * 0.5 + BLOCK_PAD_M,
    u0 - BLOCK_PAD_M,
    u1 + BLOCK_PAD_M,
    slot.set,
  );
  slot.gen = gen;
  slot.bi = bi;
  slot.bj = bj;
  slot.sMinCov = s0 - BLOCK_COVER_SLACK_M;
  slot.sMaxCov = s1 + BLOCK_COVER_SLACK_M;
  slot.uMinCov = u0 - BLOCK_COVER_SLACK_M;
  slot.uMaxCov = u1 + BLOCK_COVER_SLACK_M;
  slot.waterMask = classifyBlockWater(
    slot.set,
    C,
    s0 - BLOCK_PAD_M,
    s1 + BLOCK_PAD_M,
    u0 - BLOCK_PAD_M,
    u1 + BLOCK_PAD_M,
  );
  return slot;
}
