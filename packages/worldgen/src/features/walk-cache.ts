// Block-indexed walking-scale feature cache for `featuresNear()` (#6566).
// Groups `256 m` walking cells into `16 × 16` (`4,096 m × 4,096 m`) blocks with a 256-bit
// populated bitmask and a dense `Feature[]` of only non-null hits, plus a tiny exact-query
// LRU for repeated `(absPos, u, radiusM)` calls. Avoids per-cell `Map.delete`/`Map.set` LRU
// churn (~6,100 mutations/call at `r = 8,000 m`) and scanning ~88% null cells on ocean disks.
import { type Feature, floorMod, TILE_BASE_M } from '@arcward/core';
import { sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, seed32 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { shortestDeltaS, WALK_CELL_M } from './probe.ts';

const WALK_BLOCK_SHIFT = 4;
const WALK_BLOCK_SIZE = 1 << WALK_BLOCK_SHIFT; // 16 cells = 4,096 m
const WALK_BLOCK_CELLS = WALK_BLOCK_SIZE * WALK_BLOCK_SIZE; // 256
const WALK_BLOCK_WORDS = WALK_BLOCK_CELLS >>> 5; // 8 Uint32 words
/** Bounded block count: `128 × 256 = 32,768` walk cells (~537 km²), preventing `r >= 8 km` thrash. */
export const WALK_BLOCK_LIMIT = 128;
const QUERY_CACHE_LIMIT = 4;

interface WalkSeeds {
  readonly anchorSeed: number;
  readonly nameSeed: number;
}

interface WalkBlockEntry {
  readonly wx: number;
  readonly cy: number;
  readonly absS: number;
  readonly feature: Feature;
}

interface WalkBlock {
  /** 256-bit populated mask indexed by `(localY << 4) | localX` (2 rows per Uint32 word). */
  readonly populated: Uint32Array;
  /** Dense list of non-null features found inside this block (lazily sorted by score desc, id asc). */
  readonly entries: WalkBlockEntry[];
  count: number;
  complete: boolean;
  dirty: boolean;
  lastUsed: number;
}

interface QueryCacheEntry {
  readonly absPos: number;
  readonly u: number;
  readonly radiusM: number;
  readonly C: number;
  readonly widthM: number;
  readonly halfWidthM: number;
  readonly tilesAround0: number;
  readonly waterLevelM: number;
  readonly results: readonly Feature[];
}

export interface WalkCache {
  readonly seeds: WalkSeeds;
  readonly cellsAroundS: number;
  readonly blocksAroundS: number;
  readonly sectorCountS: number;
  readonly sectorSizeM: number;
  readonly blocks: Map<number | string, WalkBlock>;
  readonly queries: QueryCacheEntry[];
  tick: number;
}

const walkCaches = new WeakMap<RingContext, WalkCache>();

export function getWalkCache(ctx: RingContext): WalkCache {
  let entry = walkCaches.get(ctx);
  if (!entry) {
    const featSeed64 = deriveSeed(ctx.spec.seed, 'features', 'walking');
    const S = sectorSizeM(ctx.spec);
    if (!Number.isFinite(S) || S <= 0) {
      throw new RangeError(`featuresNear: sectorSizeM (${S}) must be finite and positive`);
    }
    const cellsAroundS = Math.max(1, Math.round(ctx.spec.circumferenceM / WALK_CELL_M));
    entry = {
      seeds: {
        anchorSeed: seed32(deriveSeed(featSeed64, 'anchor')),
        nameSeed: seed32(deriveSeed(featSeed64, 'name')),
      },
      cellsAroundS,
      blocksAroundS: Math.max(1, Math.ceil(cellsAroundS / WALK_BLOCK_SIZE)),
      sectorCountS: Math.max(1, Math.ceil(ctx.spec.circumferenceM / S)),
      sectorSizeM: S,
      blocks: new Map(),
      queries: [],
      tick: 0,
    };
    walkCaches.set(ctx, entry);
  }
  return entry;
}

function walkCacheKey(cache: WalkCache, wx: number, cy: number): number | string {
  // Exact packed positive safe integer up to |cy| < 1e6 even on great rings (3.75e9 cells/row).
  if (cy >= -1_000_000 && cy < 1_000_000 && cache.cellsAroundS <= 4_294_967_296) {
    return (cy + 1_000_000) * cache.cellsAroundS + wx;
  }
  return `${wx}:${cy}`;
}

function walkBlockKey(cache: WalkCache, bx: number, by: number): number | string {
  if (by >= -1_000_000 && by < 1_000_000 && cache.blocksAroundS <= 4_294_967_296) {
    return (by + 1_000_000) * cache.blocksAroundS + bx;
  }
  return `${bx}:${by}`;
}

const WALK_BLOCK_M = WALK_BLOCK_SIZE * WALK_CELL_M;

function compareBlockEntries(a: WalkBlockEntry, b: WalkBlockEntry): number {
  const ds = b.feature.score - a.feature.score;
  return ds !== 0 ? ds : a.feature.id - b.feature.id;
}

function getOrCreateWalkBlock(cache: WalkCache, bx: number, by: number, tick: number): WalkBlock {
  const key = walkBlockKey(cache, bx, by);
  let block = cache.blocks.get(key);
  if (block) {
    block.lastUsed = tick;
    return block;
  }
  if (cache.blocks.size >= WALK_BLOCK_LIMIT) {
    let oldestKey: number | string | undefined;
    let oldestTick = Number.POSITIVE_INFINITY;
    for (const [k, b] of cache.blocks) {
      if (b.lastUsed < oldestTick) {
        oldestTick = b.lastUsed;
        oldestKey = k;
      }
    }
    if (oldestKey !== undefined) cache.blocks.delete(oldestKey);
  }
  block = {
    populated: new Uint32Array(WALK_BLOCK_WORDS),
    entries: [],
    count: 0,
    complete: false,
    dirty: false,
    lastUsed: tick,
  };
  cache.blocks.set(key, block);
  return block;
}

function isWalkCellPopulated(block: WalkBlock, localX: number, localY: number): boolean {
  const idx = (localY << WALK_BLOCK_SHIFT) | localX;
  return (((block.populated[idx >>> 5] as number) >>> (idx & 31)) & 1) !== 0;
}

function recordWalkCell(
  block: WalkBlock,
  wx: number,
  cy: number,
  localX: number,
  localY: number,
  feature: Feature | null,
): void {
  const idx = (localY << WALK_BLOCK_SHIFT) | localX;
  const wordIdx = idx >>> 5;
  const bit = 1 << (idx & 31);
  const prev = block.populated[wordIdx] as number;
  if ((prev & bit) !== 0) return;
  block.populated[wordIdx] = prev | bit;
  block.count++;
  if (block.count === WALK_BLOCK_CELLS) block.complete = true;
  if (feature !== null) {
    block.entries.push({
      wx,
      cy,
      absS: feature.pos.ts0 * TILE_BASE_M + feature.pos.s,
      feature,
    });
    block.dirty = true;
  }
}

export function lookupQueryCache(
  cache: WalkCache,
  ctx: RingContext,
  absPos: number,
  u: number,
  radiusM: number,
): Feature[] | null {
  const s = ctx.spec;
  const queries = cache.queries;
  for (let i = queries.length - 1; i >= 0; i--) {
    const q = queries[i] as QueryCacheEntry;
    if (
      q.absPos === absPos &&
      q.u === u &&
      q.radiusM === radiusM &&
      q.C === s.circumferenceM &&
      q.widthM === s.widthM &&
      q.halfWidthM === ctx.halfWidthM &&
      q.tilesAround0 === ctx.tilesAround0 &&
      q.waterLevelM === ctx.waterLevelM
    ) {
      if (i !== queries.length - 1) {
        queries.splice(i, 1);
        queries.push(q);
      }
      return q.results.slice();
    }
  }
  return null;
}

export function storeQueryCache(
  cache: WalkCache,
  ctx: RingContext,
  absPos: number,
  u: number,
  radiusM: number,
  results: readonly Feature[],
): void {
  const queries = cache.queries;
  if (queries.length >= QUERY_CACHE_LIMIT) {
    queries.shift();
  }
  const s = ctx.spec;
  queries.push({
    absPos,
    u,
    radiusM,
    C: s.circumferenceM,
    widthM: s.widthM,
    halfWidthM: ctx.halfWidthM,
    tilesAround0: ctx.tilesAround0,
    waterLevelM: ctx.waterLevelM,
    results: results.slice(),
  });
}

function cellDistSq(absPos: number, u: number, cs: number, cy: number): number {
  const s0 = cs * WALK_CELL_M;
  const ds =
    absPos < s0 ? s0 - absPos : absPos > s0 + WALK_CELL_M ? absPos - (s0 + WALK_CELL_M) : 0;
  const u0 = cy * WALK_CELL_M;
  const du = u < u0 ? u0 - u : u > u0 + WALK_CELL_M ? u - (u0 + WALK_CELL_M) : 0;
  return ds * ds + du * du;
}

function emitBlockEntriesNoWrap(
  block: WalkBlock,
  baseCx: number,
  baseCy: number,
  minCs: number,
  maxCs: number,
  minCu: number,
  maxCu: number,
  absPos: number,
  u: number,
  rSq: number,
  C: number,
  out: Feature[],
): void {
  const entries = block.entries;
  const len = entries.length;
  if (len === 0) return;
  if (block.dirty) {
    if (len > 1) entries.sort(compareBlockEntries);
    block.dirty = false;
  }
  const bS0 = baseCx * WALK_CELL_M;
  const bU0 = baseCy * WALK_CELL_M;
  // +1 m slack absorbs Great-ring float64 ULP drift in `posToAbsS` when certifying interior blocks.
  const farS = Math.max(absPos - bS0, bS0 + WALK_BLOCK_M - absPos) + 1;
  const farU = Math.max(u - bU0, bU0 + WALK_BLOCK_M - u) + 1;
  if (
    farS * farS + farU * farU <= rSq &&
    baseCx >= minCs &&
    baseCx + WALK_BLOCK_SIZE - 1 <= maxCs &&
    baseCy >= minCu &&
    baseCy + WALK_BLOCK_SIZE - 1 <= maxCu
  ) {
    for (let i = 0; i < len; i++) out.push((entries[i] as WalkBlockEntry).feature);
    return;
  }
  const rSqEps = rSq + 1e-6;
  const halfC = C * 0.5;
  for (let i = 0; i < len; i++) {
    const e = entries[i] as WalkBlockEntry;
    if (e.cy < minCu || e.cy > maxCu || e.wx < minCs || e.wx > maxCs) continue;
    const s0 = e.wx * WALK_CELL_M;
    const dsCell =
      absPos < s0 ? s0 - absPos : absPos > s0 + WALK_CELL_M ? absPos - (s0 + WALK_CELL_M) : 0;
    const u0 = e.cy * WALK_CELL_M;
    const duCell = u < u0 ? u0 - u : u > u0 + WALK_CELL_M ? u - (u0 + WALK_CELL_M) : 0;
    if (dsCell * dsCell + duCell * duCell > rSq) continue;
    let ds = e.absS - absPos;
    if (ds > halfC) ds -= C;
    else if (ds < -halfC) ds += C;
    const du = e.feature.pos.u - u;
    if (ds * ds + du * du <= rSqEps) out.push(e.feature);
  }
}

/**
 * Populate and emit walk cells for non-wrapping, non-deduped disks.
 * Checks partial boundary blocks 16 cells at a time using the 256-bit `populated` row mask.
 */
export function scanWalkBlocksNoWrap(
  cache: WalkCache,
  tick: number,
  minCs: number,
  maxCs: number,
  minCu: number,
  maxCu: number,
  absPos: number,
  u: number,
  rSq: number,
  C: number,
  evalCell: (wx: number, cy: number) => Feature | null,
  out: Feature[],
): void {
  // Use Math.floor (not >> 4) so Great-ring cell indices > 2^31 stay exact.
  const minBx = Math.floor(minCs / WALK_BLOCK_SIZE);
  const maxBx = Math.floor(maxCs / WALK_BLOCK_SIZE);
  const minBy = Math.floor(minCu / WALK_BLOCK_SIZE);
  const maxBy = Math.floor(maxCu / WALK_BLOCK_SIZE);
  for (let by = minBy; by <= maxBy; by++) {
    const bU0 = by * WALK_BLOCK_M;
    const bU1 = bU0 + WALK_BLOCK_M;
    const bDu = u < bU0 ? bU0 - u : u > bU1 ? u - bU1 : 0;
    const bDuSq = bDu * bDu;
    if (bDuSq > rSq) continue;
    const baseCy = by * WALK_BLOCK_SIZE;
    const cyLo = Math.max(minCu, baseCy);
    const cyHi = Math.min(maxCu, baseCy + WALK_BLOCK_SIZE - 1);
    for (let bx = minBx; bx <= maxBx; bx++) {
      const bS0 = bx * WALK_BLOCK_M;
      const bS1 = bS0 + WALK_BLOCK_M;
      const bDs = absPos < bS0 ? bS0 - absPos : absPos > bS1 ? absPos - bS1 : 0;
      if (bDs * bDs + bDuSq > rSq) continue;
      const block = getOrCreateWalkBlock(cache, bx, by, tick);
      const baseCx = bx * WALK_BLOCK_SIZE;
      if (!block.complete) {
        const csLo = Math.max(minCs, baseCx);
        const csHi = Math.min(maxCs, baseCx + WALK_BLOCK_SIZE - 1);
        const populated = block.populated;
        for (let cy = cyLo; cy <= cyHi; cy++) {
          const u0 = cy * WALK_CELL_M;
          const du = u < u0 ? u0 - u : u > u0 + WALK_CELL_M ? u - (u0 + WALK_CELL_M) : 0;
          const duSq = du * du;
          if (duSq > rSq) continue;
          const remS = Math.sqrt(rSq - duSq);
          let hitLo = Math.max(csLo, Math.floor((absPos - remS) / WALK_CELL_M) - 1);
          let hitHi = Math.min(csHi, Math.floor((absPos + remS) / WALK_CELL_M) + 1);
          while (hitLo <= hitHi) {
            const s0 = hitLo * WALK_CELL_M;
            const ds =
              absPos < s0
                ? s0 - absPos
                : absPos > s0 + WALK_CELL_M
                  ? absPos - (s0 + WALK_CELL_M)
                  : 0;
            if (ds * ds + duSq <= rSq) break;
            hitLo++;
          }
          while (hitHi >= hitLo) {
            const s0 = hitHi * WALK_CELL_M;
            const ds =
              absPos < s0
                ? s0 - absPos
                : absPos > s0 + WALK_CELL_M
                  ? absPos - (s0 + WALK_CELL_M)
                  : 0;
            if (ds * ds + duSq <= rSq) break;
            hitHi--;
          }
          if (hitLo > hitHi) continue;
          const ly = cy - baseCy;
          const needMask = ((1 << (hitHi - hitLo + 1)) - 1) << (hitLo - baseCx);
          const haveMask = ((populated[ly >>> 1] as number) >>> ((ly & 1) << 4)) & 0xffff;
          let missing = needMask & ~haveMask;
          while (missing !== 0) {
            const lsb = missing & -missing;
            const lx = 31 - Math.clz32(lsb);
            missing ^= lsb;
            const wx = baseCx + lx;
            recordWalkCell(block, wx, cy, lx, ly, evalCell(wx, cy));
          }
        }
      }
      // Emit immediately before the next block fetch (safe even if a query spans >128 blocks).
      emitBlockEntriesNoWrap(
        block,
        baseCx,
        baseCy,
        minCs,
        maxCs,
        minCu,
        maxCu,
        absPos,
        u,
        rSq,
        C,
        out,
      );
    }
  }
}

/** Emit non-null features from a seam-wrapping or full-ring block inside the search disk. */
function emitBlockEntriesWrapped(
  cache: WalkCache,
  block: WalkBlock,
  minCs: number,
  maxCs: number,
  minCu: number,
  maxCu: number,
  absPos: number,
  u: number,
  rSq: number,
  C: number,
  fullRingWalk: boolean,
  seenWalkKeys: Set<number | string> | null,
  out: Feature[],
): void {
  const entries = block.entries;
  const cellsAround = cache.cellsAroundS;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as WalkBlockEntry;
    if (e.cy < minCu || e.cy > maxCu) continue;
    if (seenWalkKeys !== null && !seenWalkKeys.has(walkCacheKey(cache, e.wx, e.cy))) continue;
    if (!fullRingWalk && seenWalkKeys === null) {
      const csMatch =
        e.wx >= minCs && e.wx <= maxCs
          ? e.wx
          : e.wx - cellsAround >= minCs && e.wx - cellsAround <= maxCs
            ? e.wx - cellsAround
            : e.wx + cellsAround;
      if (csMatch < minCs || csMatch > maxCs) continue;
      if (cellDistSq(absPos, u, csMatch, e.cy) > rSq) continue;
    }
    const f = e.feature;
    const ds = shortestDeltaS(absPos, f.pos.ts0 * TILE_BASE_M + f.pos.s, C);
    const du = f.pos.u - u;
    if (ds * ds + du * du <= rSq + 1e-6) out.push(f);
  }
}

/** Populate and emit walk cells for seam-wrapping or full-ring disks. */
export function scanWalkBlocksWrapped(
  cache: WalkCache,
  tick: number,
  noWrap: boolean,
  fullRingWalk: boolean,
  needDedupe: boolean,
  minCs: number,
  maxCs: number,
  minCu: number,
  maxCu: number,
  absPos: number,
  u: number,
  rSq: number,
  C: number,
  evalCell: (wx: number, cy: number) => Feature | null,
  out: Feature[],
): void {
  const cellsAround = cache.cellsAroundS;
  const seenWalkKeys = needDedupe ? new Set<number | string>() : null;
  const touchedBlocks = new Set<WalkBlock>();
  for (let cy = minCu; cy <= maxCu; cy++) {
    const u0 = cy * WALK_CELL_M;
    const du = u < u0 ? u0 - u : u > u0 + WALK_CELL_M ? u - (u0 + WALK_CELL_M) : 0;
    const duSq = du * du;
    if (!fullRingWalk && duSq > rSq) continue;
    const by = Math.floor(cy / WALK_BLOCK_SIZE);
    const ly = cy - by * WALK_BLOCK_SIZE;
    let curBx = Number.NaN;
    let curBlock: WalkBlock | null = null;
    for (let cs = minCs; cs <= maxCs; cs++) {
      if (!fullRingWalk) {
        const s0 = cs * WALK_CELL_M;
        const ds =
          absPos < s0 ? s0 - absPos : absPos > s0 + WALK_CELL_M ? absPos - (s0 + WALK_CELL_M) : 0;
        if (ds * ds + duSq > rSq) continue;
      }
      const wx = noWrap ? cs : floorMod(cs, cellsAround);
      if (seenWalkKeys !== null) {
        const cellKey = walkCacheKey(cache, wx, cy);
        if (seenWalkKeys.has(cellKey)) continue;
        seenWalkKeys.add(cellKey);
      }
      const bx = Math.floor(wx / WALK_BLOCK_SIZE);
      if (bx !== curBx || curBlock === null) {
        curBx = bx;
        curBlock = getOrCreateWalkBlock(cache, bx, by, tick);
        touchedBlocks.add(curBlock);
      }
      const lx = wx - bx * WALK_BLOCK_SIZE;
      if (!curBlock.complete && !isWalkCellPopulated(curBlock, lx, ly)) {
        recordWalkCell(curBlock, wx, cy, lx, ly, evalCell(wx, cy));
      }
    }
  }
  for (const block of touchedBlocks) {
    emitBlockEntriesWrapped(
      cache,
      block,
      minCs,
      maxCs,
      minCu,
      maxCu,
      absPos,
      u,
      rSq,
      C,
      fullRingWalk,
      seenWalkKeys,
      out,
    );
  }
}

/** Test-only helper exposing bounded cache size for unit assertions. */
export function getWalkCacheBlockCountForTest(ctx: RingContext): number {
  return walkCaches.get(ctx)?.blocks.size ?? 0;
}
