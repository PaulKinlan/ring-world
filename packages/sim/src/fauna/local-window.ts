// Incremental 3x3 herd-cell window streaming & single-pass creature materialization/culling
// for `packages/sim/src/fauna/state.ts` (ALGO_TS_FIRST: eliminates cell-boundary wipes and duplicate deltaPosS calls).
import {
  floorMod,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import {
  type EcologyGrid,
  FAUNA_CELL_SIZE_M,
  type FaunaCatalog,
  type FaunaSpecies,
  type HerdTile,
  placeFaunaCell,
  type RingContext,
} from '@arcward/worldgen';
import {
  isFaunaRingSterile,
  isFaunaWindowStripS,
  resolveFaunaOptionBBandPairs,
} from './option-b.ts';
import {
  type FaunaGroundCache,
  resetSteeringGroundCache,
  writeNormalizedTileS,
} from './steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DESPAWN_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  type FaunaCreatureBuffer,
} from './types.ts';

const TWO_PI = 2 * Math.PI;
const TILES_PER_FAUNA_CELL = FAUNA_CELL_SIZE_M / TILE_BASE_M; // 8
/** 64 m (1 level-0 tile) boundary deadband preventing cell-reload thrashing on edge oscillation. */
export const FAUNA_WINDOW_HYSTERESIS_M = TILE_BASE_M;
const JUMP_RELOAD_DIST_SQ = FAUNA_CELL_SIZE_M * 0.5 * (FAUNA_CELL_SIZE_M * 0.5);
const ACTIVE_RADIUS_SQ = FAUNA_ACTIVE_RADIUS_M * FAUNA_ACTIVE_RADIUS_M;
const DESPAWN_RADIUS_SQ = FAUNA_DESPAWN_RADIUS_M * FAUNA_DESPAWN_RADIUS_M;

const targetCS = new Int32Array(9);
const targetCU = new Int32Array(9);
const targetAlreadyPresent = new Uint8Array(9);
const nextSlotComplete = new Uint8Array(9);
const remapHerdIdx = new Int16Array(FAUNA_MAX_ACTIVE_HERDS);

function toroidalDelta(fromCell: number, toCell: number, cellsAround: number): number {
  let d = toCell - fromCell;
  const half = cellsAround * 0.5;
  if (d > half) d -= cellsAround;
  else if (d < -half) d += cellsAround;
  return d;
}

function mixSeedLocal(seed: number, salt: number): number {
  let h = (Math.imul(seed ^ salt, 1_597_334_677) + 1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0 || 1;
}

/** Fast toroidal `s` delta assuming normalized `ts0 in [0, totalTs0)` and finite `s`. */
function fastDeltaPosS(
  pTs0: number,
  pS: number,
  qTs0: number,
  qS: number,
  halfTiles: number,
  totalTs0: number,
): number {
  let dt = qTs0 - pTs0;
  if (dt > halfTiles) dt -= totalTs0;
  else if (dt < -halfTiles) dt += totalTs0;
  return dt * TILE_BASE_M + (qS - pS);
}

function swapWithLastCreature(
  buf: FaunaCreatureBuffer,
  cache: FaunaGroundCache,
  dst: number,
  last: number,
): void {
  if (dst !== last) {
    buf.ts0[dst] = buf.ts0[last] as number;
    buf.s[dst] = buf.s[last] as number;
    buf.u[dst] = buf.u[last] as number;
    buf.h[dst] = buf.h[last] as number;
    buf.velS[dst] = buf.velS[last] as number;
    buf.velU[dst] = buf.velU[last] as number;
    buf.velH[dst] = buf.velH[last] as number;
    buf.yawRad[dst] = buf.yawRad[last] as number;
    buf.gaitPhase[dst] = buf.gaitPhase[last] as number;
    buf.speciesId[dst] = buf.speciesId[last] as number;
    buf.behaviorId[dst] = buf.behaviorId[last] as number;
    buf.herdIndex[dst] = buf.herdIndex[last] as number;
    buf.seed[dst] = buf.seed[last] as number;
    cache.groundH[dst] = cache.groundH[last] as number;
    cache.lastSampleS[dst] = cache.lastSampleS[last] as number;
    cache.lastSampleU[dst] = cache.lastSampleU[last] as number;
    cache.hasGround[dst] = cache.hasGround[last] as number;
  }
  cache.hasGround[last] = 0;
}

/** Per-world cell streaming state for incremental 3x3 fauna reloading & boundary hysteresis. */
export interface FaunaWindowState {
  loadedCenterCellS: number;
  loadedCenterCellU: number;
  loadedSeasonBucket: number;
  loadedCellsAround: number;
  loadedRingRef: RingSpec | null;
  hasLoadedCells: boolean;
  loadedSlotComplete: Uint8Array;
  hasPrevViewPos: boolean;
  prevViewTs0: number;
  prevViewS: number;
  prevViewU: number;
  tileCacheSeasonBucket: number;
  tileCacheValid: boolean;
  tileCachePrevCount: number;
  tileCachePrevCS: Int32Array;
  tileCachePrevCU: Int32Array;
  tileCachePrevTiles: (HerdTile | null)[];
  tileCacheNextCS: Int32Array;
  tileCacheNextCU: Int32Array;
  tileCacheNextTiles: (HerdTile | null)[];
  herdOriginCS: Int32Array;
  herdOriginCU: Int32Array;
}

export function createFaunaWindowState(): FaunaWindowState {
  const ws: FaunaWindowState = {
    loadedCenterCellS: 0,
    loadedCenterCellU: 0,
    loadedSeasonBucket: -1,
    loadedCellsAround: 0,
    loadedRingRef: null,
    hasLoadedCells: false,
    loadedSlotComplete: new Uint8Array(9),
    hasPrevViewPos: false,
    prevViewTs0: 0,
    prevViewS: 0,
    prevViewU: 0,
    tileCacheSeasonBucket: -1,
    tileCacheValid: false,
    tileCachePrevCount: 0,
    tileCachePrevCS: new Int32Array(9),
    tileCachePrevCU: new Int32Array(9),
    tileCachePrevTiles: new Array<HerdTile | null>(9).fill(null),
    tileCacheNextCS: new Int32Array(9),
    tileCacheNextCU: new Int32Array(9),
    tileCacheNextTiles: new Array<HerdTile | null>(9).fill(null),
    herdOriginCS: new Int32Array(FAUNA_MAX_ACTIVE_HERDS),
    herdOriginCU: new Int32Array(FAUNA_MAX_ACTIVE_HERDS),
  };
  return ws;
}

export function invalidateFaunaWindowTileCache(ws: FaunaWindowState): void {
  ws.tileCacheValid = false;
  ws.tileCachePrevCount = 0;
  ws.tileCacheSeasonBucket = -1;
}

/** Resets all cell-window hysteresis and incremental slot caches cleanly on ring/provider swaps. */
export function resetFaunaWindowState(ws: FaunaWindowState): void {
  ws.loadedCenterCellS = ws.loadedCenterCellU = ws.loadedCellsAround = 0;
  ws.loadedSeasonBucket = -1;
  ws.loadedRingRef = null;
  ws.hasLoadedCells = ws.hasPrevViewPos = false;
  ws.prevViewTs0 = ws.prevViewS = ws.prevViewU = 0;
  ws.loadedSlotComplete.fill(0);
  invalidateFaunaWindowTileCache(ws);
}

/**
 * Resolves whether the local 3×3 herd window should shift, applying a 64 m outer hysteresis
 * deadband around the loaded center cell while reloading immediately on jumps >= 256 m or ring swaps.
 */
export function selectCenterCellWithHysteresis(
  ws: FaunaWindowState,
  ring: RingSpec,
  posTs0: number,
  posS: number,
  posU: number,
  totalTs0: number,
  cellsAround: number,
  seasonBucket: number,
): { readonly centerCellS: number; readonly centerCellU: number; readonly shouldReload: boolean } {
  const rawS = Math.floor(posTs0 / TILES_PER_FAUNA_CELL);
  const cellS = rawS >= 0 && rawS < cellsAround ? rawS : floorMod(rawS, cellsAround);
  const cellU = Math.floor(posU / FAUNA_CELL_SIZE_M);
  const halfTiles = totalTs0 * 0.5;
  const ds = ws.hasPrevViewPos
    ? fastDeltaPosS(ws.prevViewTs0, ws.prevViewS, posTs0, posS, halfTiles, totalTs0)
    : 0;
  const du = ws.hasPrevViewPos ? posU - ws.prevViewU : 0;
  const stepSq = ds * ds + du * du;
  ws.hasPrevViewPos = true;
  ws.prevViewTs0 = posTs0;
  ws.prevViewS = posS;
  ws.prevViewU = posU;

  if (
    !ws.hasLoadedCells ||
    ws.loadedRingRef !== ring ||
    ws.loadedCellsAround !== cellsAround ||
    seasonBucket !== ws.loadedSeasonBucket
  ) {
    return { centerCellS: cellS, centerCellU: cellU, shouldReload: true };
  }
  if (cellS === ws.loadedCenterCellS && cellU === ws.loadedCenterCellU) {
    return { centerCellS: cellS, centerCellU: cellU, shouldReload: false };
  }
  const dCellS = toroidalDelta(ws.loadedCenterCellS, cellS, cellsAround);
  if (
    Math.abs(dCellS) > 1 ||
    Math.abs(cellU - ws.loadedCenterCellU) > 1 ||
    stepSq >= JUMP_RELOAD_DIST_SQ
  ) {
    return { centerCellS: cellS, centerCellU: cellU, shouldReload: true };
  }
  const relS = fastDeltaPosS(
    ws.loadedCenterCellS * TILES_PER_FAUNA_CELL,
    0,
    posTs0,
    posS,
    halfTiles,
    totalTs0,
  );
  const relU = posU - ws.loadedCenterCellU * FAUNA_CELL_SIZE_M;
  const outS =
    relS < -FAUNA_WINDOW_HYSTERESIS_M || relS >= FAUNA_CELL_SIZE_M + FAUNA_WINDOW_HYSTERESIS_M;
  const outU =
    relU < -FAUNA_WINDOW_HYSTERESIS_M || relU >= FAUNA_CELL_SIZE_M + FAUNA_WINDOW_HYSTERESIS_M;
  if (!outS && !outU) {
    return {
      centerCellS: ws.loadedCenterCellS,
      centerCellU: ws.loadedCenterCellU,
      shouldReload: false,
    };
  }
  return {
    centerCellS: outS ? cellS : ws.loadedCenterCellS,
    centerCellU: outU ? cellU : ws.loadedCenterCellU,
    shouldReload: true,
  };
}

export function reloadLocalHerdsWindow(
  ws: FaunaWindowState,
  ctx: RingContext,
  catalog: FaunaCatalog,
  ecology: EcologyGrid | null,
  herds: ActiveHerdBuffer,
  creatures: FaunaCreatureBuffer,
  groundCache: FaunaGroundCache,
  ring: RingSpec,
  centerCellS: number,
  centerCellU: number,
  seasonBucket: number,
  cellsAround: number,
): void {
  const oldCenterS = ws.loadedCenterCellS;
  const oldCenterU = ws.loadedCenterCellU;
  const canIncremental =
    ws.hasLoadedCells &&
    ws.loadedRingRef === ring &&
    ws.loadedCellsAround === cellsAround &&
    seasonBucket === ws.loadedSeasonBucket;
  ws.loadedCenterCellS = centerCellS;
  ws.loadedCenterCellU = centerCellU;
  ws.loadedSeasonBucket = seasonBucket;
  ws.loadedCellsAround = cellsAround;
  ws.loadedRingRef = ring;
  ws.hasLoadedCells = true;

  const stepS = canIncremental ? toroidalDelta(oldCenterS, centerCellS, cellsAround) : 0;
  const stepU = canIncremental ? centerCellU - oldCenterU : 0;
  const prevSlots = ws.loadedSlotComplete;

  let tIdx = 0;
  for (let du = -1; du <= 1; du++) {
    const cu = centerCellU + du;
    const prevDu = du + stepU;
    for (let ds = -1; ds <= 1; ds++) {
      const csRaw = centerCellS + ds;
      targetCS[tIdx] = csRaw >= 0 && csRaw < cellsAround ? csRaw : floorMod(csRaw, cellsAround);
      targetCU[tIdx] = cu;
      const prevDs = ds + stepS;
      const reusedComplete =
        canIncremental &&
        prevDs >= -1 &&
        prevDs <= 1 &&
        prevDu >= -1 &&
        prevDu <= 1 &&
        prevSlots[(prevDu + 1) * 3 + (prevDs + 1)] === 1
          ? 1
          : 0;
      targetAlreadyPresent[tIdx] = reusedComplete;
      nextSlotComplete[tIdx] = reusedComplete;
      tIdx++;
    }
  }

  const originCS = ws.herdOriginCS;
  const originCU = ws.herdOriginCU;
  if (canIncremental && herds.count > 0) {
    let writeH = 0;
    const oldHCount = herds.count;
    for (let h = 0; h < oldHCount; h++) {
      const hcs = originCS[h] as number;
      const hcu = originCU[h] as number;
      const dcs = toroidalDelta(centerCellS, hcs, cellsAround);
      const dcu = hcu - centerCellU;
      if (dcs < -1 || dcs > 1 || dcu < -1 || dcu > 1) {
        remapHerdIdx[h] = -1;
        continue;
      }
      const matchIdx = (dcu + 1) * 3 + (dcs + 1);
      targetAlreadyPresent[matchIdx] = 1;
      nextSlotComplete[matchIdx] = 1;
      remapHerdIdx[h] = writeH;
      if (writeH !== h) {
        herds.anchorTs0[writeH] = herds.anchorTs0[h] as number;
        herds.anchorS[writeH] = herds.anchorS[h] as number;
        herds.anchorU[writeH] = herds.anchorU[h] as number;
        herds.baseH[writeH] = herds.baseH[h] as number;
        herds.headingRad[writeH] = herds.headingRad[h] as number;
        herds.targetCount[writeH] = herds.targetCount[h] as number;
        herds.speciesId[writeH] = herds.speciesId[h] as number;
        herds.seed[writeH] = herds.seed[h] as number;
        herds.materialized[writeH] = herds.materialized[h] as number;
        herds.fleeTimerS[writeH] = herds.fleeTimerS[h] as number;
        if (herds.beckonTimerS) herds.beckonTimerS[writeH] = herds.beckonTimerS[h] as number;
        originCS[writeH] = hcs;
        originCU[writeH] = hcu;
      }
      writeH++;
    }
    herds.count = writeH;

    let ci = 0;
    while (ci < creatures.count) {
      const oldHi = creatures.herdIndex[ci] as number;
      const newHi = oldHi < oldHCount ? (remapHerdIdx[oldHi] ?? -1) : -1;
      if (newHi < 0) {
        const last = --creatures.count;
        swapWithLastCreature(creatures, groundCache, ci, last);
      } else {
        creatures.herdIndex[ci] = newHi;
        ci++;
      }
    }
  } else {
    herds.count = 0;
    creatures.count = 0;
    resetSteeringGroundCache(groundCache);
  }

  const seasonPhase = seasonBucket / 16;
  const totalTs0 = tilesAround(0, ring.circumferenceM);
  const sterile = isFaunaRingSterile(ring);
  const hasOptBWins = resolveFaunaOptionBBandPairs(ring) > 0;
  const canCacheTiles = ecology === null;
  const usePrevCache =
    canCacheTiles && ws.tileCacheValid && ws.tileCacheSeasonBucket === seasonBucket;
  const prevCount = usePrevCache ? ws.tileCachePrevCount : 0;
  const prevCS = ws.tileCachePrevCS;
  const prevCU = ws.tileCachePrevCU;
  const prevTiles = ws.tileCachePrevTiles;
  const nextCS = ws.tileCacheNextCS;
  const nextCU = ws.tileCacheNextCU;
  const nextTiles = ws.tileCacheNextTiles;
  let nextCount = 0;

  for (let k = 0; k < 9; k++) {
    const cs = targetCS[k] as number;
    const cu = targetCU[k] as number;
    let tile: HerdTile | null = null;
    if (usePrevCache) {
      for (let c = 0; c < prevCount; c++) {
        if (prevCS[c] === cs && prevCU[c] === cu) {
          tile = prevTiles[c] ?? null;
          break;
        }
      }
    }
    const alreadyInHerds = targetAlreadyPresent[k] === 1;
    if (!tile && (!alreadyInHerds || canCacheTiles)) {
      tile = placeFaunaCell(ctx, catalog, cs, cu, seasonPhase, ecology ?? undefined);
    }
    if (canCacheTiles && nextCount < 9) {
      nextCS[nextCount] = cs;
      nextCU[nextCount] = cu;
      nextTiles[nextCount] = tile;
      nextCount++;
    }
    if (alreadyInHerds) continue;
    if (!tile) {
      nextSlotComplete[k] = 1;
      continue;
    }
    if (herds.count >= FAUNA_MAX_ACTIVE_HERDS) {
      nextSlotComplete[k] = 0;
      continue;
    }

    const ts0Cell = tile.cellS * TILES_PER_FAUNA_CELL;
    let i = 0;
    for (; i < tile.herdCount && herds.count < FAUNA_MAX_ACTIVE_HERDS; i++) {
      const spId = tile.speciesId[i] as number;
      const sp = catalog.species[spId];
      if (sterile && sp && sp.bodyPlan !== 'construct') continue;
      if (hasOptBWins && sp && sp.bodyPlan !== 'glider') {
        const anchorAbsS = ts0Cell * TILE_BASE_M + (tile.s[i] as number);
        if (isFaunaWindowStripS(ring, anchorAbsS)) continue;
      }
      const idx = herds.count++;
      writeNormalizedTileS(
        herds.anchorTs0,
        herds.anchorS,
        idx,
        ts0Cell,
        tile.s[i] as number,
        totalTs0,
      );
      herds.anchorU[idx] = tile.u[i] as number;
      herds.baseH[idx] = tile.h[i] as number;
      herds.headingRad[idx] = tile.headingRad[i] as number;
      herds.targetCount[idx] = tile.count[i] as number;
      herds.speciesId[idx] = spId;
      herds.seed[idx] = tile.seed[i] as number;
      herds.materialized[idx] = 0;
      herds.fleeTimerS[idx] = 0;
      if (herds.beckonTimerS) herds.beckonTimerS[idx] = 0;
      originCS[idx] = cs;
      originCU[idx] = cu;
    }
    nextSlotComplete[k] = i >= tile.herdCount ? 1 : 0;
  }

  ws.loadedSlotComplete.set(nextSlotComplete);

  if (canCacheTiles) {
    ws.tileCachePrevCS = nextCS;
    ws.tileCachePrevCU = nextCU;
    ws.tileCachePrevTiles = nextTiles;
    ws.tileCacheNextCS = prevCS;
    ws.tileCacheNextCU = prevCU;
    ws.tileCacheNextTiles = prevTiles;
    ws.tileCachePrevCount = nextCount;
    ws.tileCacheSeasonBucket = seasonBucket;
    ws.tileCacheValid = true;
  } else {
    invalidateFaunaWindowTileCache(ws);
  }
}

export function materializeAndCullWindow(
  catalog: FaunaCatalog,
  herds: ActiveHerdBuffer,
  buf: FaunaCreatureBuffer,
  groundCache: FaunaGroundCache,
  activeGround: Ground | null,
  waterLevelM: number,
  ring: RingSpec,
  playerPos: Readonly<RingPos>,
  cachedTotalTs0?: number,
  cachedOptBPairs?: number,
): void {
  const totalTs0 =
    cachedTotalTs0 !== undefined && cachedTotalTs0 > 0
      ? cachedTotalTs0
      : tilesAround(0, ring.circumferenceM);
  const halfTiles = totalTs0 * 0.5;
  const pTs0 = playerPos.ts0;
  const pS = playerPos.s;
  const pU = playerPos.u;

  let i = 0;
  const bufTs0 = buf.ts0;
  const bufS = buf.s;
  const bufU = buf.u;
  while (i < buf.count) {
    const ds = fastDeltaPosS(pTs0, pS, bufTs0[i] as number, bufS[i] as number, halfTiles, totalTs0);
    const du = (bufU[i] as number) - pU;
    if (ds * ds + du * du <= DESPAWN_RADIUS_SQ) {
      i++;
      continue;
    }
    const last = --buf.count;
    swapWithLastCreature(buf, groundCache, i, last);
  }

  const optBActive =
    (cachedOptBPairs !== undefined ? cachedOptBPairs : resolveFaunaOptionBBandPairs(ring)) > 0;
  const hCount = herds.count;
  const hAnchorTs0 = herds.anchorTs0;
  const hAnchorS = herds.anchorS;
  const hAnchorU = herds.anchorU;
  const hMat = herds.materialized;
  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const ds = fastDeltaPosS(
      pTs0,
      pS,
      hAnchorTs0[hIdx] as number,
      hAnchorS[hIdx] as number,
      halfTiles,
      totalTs0,
    );
    const du = (hAnchorU[hIdx] as number) - pU;
    const distSq = ds * ds + du * du;

    if (hMat[hIdx]) {
      if (distSq > DESPAWN_RADIUS_SQ) {
        hMat[hIdx] = 0;
      }
      continue;
    }
    if (buf.count >= buf.capacity || distSq > ACTIVE_RADIUS_SQ) continue;

    hMat[hIdx] = 1;
    const spId = herds.speciesId[hIdx] as number;
    const sp = catalog.species[spId] as FaunaSpecies | undefined;
    if (!sp) continue;

    const targetN = herds.targetCount[hIdx] as number;
    const baseSeed = herds.seed[hIdx] as number;
    const heading = herds.headingRad[hIdx] as number;
    const baseH = herds.baseH[hIdx] as number;
    const spreadM = Math.max(4, sp.bodyLengthM * 2.5);
    const checkCreatureGlass = optBActive && sp.bodyPlan !== 'glider';
    const anchorTs0 = herds.anchorTs0[hIdx] as number;
    const anchorS = herds.anchorS[hIdx] as number;
    const anchorU = herds.anchorU[hIdx] as number;
    const initBehavior =
      sp.bodyPlan === 'shoaler'
        ? FAUNA_BEHAVIOR_ID.swim
        : sp.bodyPlan === 'glider'
          ? FAUNA_BEHAVIOR_ID.glide
          : sp.bodyPlan === 'construct'
            ? FAUNA_BEHAVIOR_ID.patrol
            : FAUNA_BEHAVIOR_ID.roam;
    const vx = Math.cos(heading) * sp.cruiseSpeedMps;
    const vz = Math.sin(heading) * sp.cruiseSpeedMps;

    for (let m = 0; m < targetN && buf.count < buf.capacity; m++) {
      const slot = buf.count++;
      const cSeed = mixSeedLocal(baseSeed, m + 1);
      const ang = ((cSeed & 0xffff) / 65536) * TWO_PI;
      const rad = (((cSeed >>> 16) & 0xffff) / 65536) * spreadM;
      let rawS = anchorS + Math.cos(ang) * rad;
      if (checkCreatureGlass && isFaunaWindowStripS(ring, anchorTs0 * TILE_BASE_M + rawS)) {
        rawS = anchorS;
      }
      writeNormalizedTileS(buf.ts0, buf.s, slot, anchorTs0, rawS, totalTs0);
      const ts0 = buf.ts0[slot] as number;
      const normS = buf.s[slot] as number;
      const cU = anchorU + Math.sin(ang) * rad;
      let spawnH = baseH;
      let cachedGround = 0;
      if (activeGround) {
        const gh = activeGround.heightAt(ts0, normS, cU);
        if (Number.isFinite(gh)) {
          if (sp.bodyPlan === 'glider') spawnH = Math.max(gh, waterLevelM) + 22;
          else if (sp.bodyPlan === 'shoaler') spawnH = Math.min(gh + 1, waterLevelM - 0.1);
          else spawnH = Math.max(gh, waterLevelM);
          groundCache.groundH[slot] = gh;
          groundCache.lastSampleS[slot] = normS;
          groundCache.lastSampleU[slot] = cU;
          cachedGround = 1;
        }
      }
      buf.u[slot] = cU;
      buf.h[slot] = spawnH;
      groundCache.hasGround[slot] = cachedGround;
      buf.velS[slot] = vx;
      buf.velU[slot] = vz;
      buf.velH[slot] = 0;
      buf.yawRad[slot] = heading;
      buf.gaitPhase[slot] = ((cSeed & 0xff) / 256) * TWO_PI;
      buf.speciesId[slot] = spId;
      buf.behaviorId[slot] = initBehavior;
      buf.herdIndex[slot] = hIdx;
      buf.seed[slot] = cSeed;
    }
  }
}
