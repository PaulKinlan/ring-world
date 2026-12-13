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
const ACTIVE_RADIUS_SQ = FAUNA_ACTIVE_RADIUS_M * FAUNA_ACTIVE_RADIUS_M;
const DESPAWN_RADIUS_SQ = FAUNA_DESPAWN_RADIUS_M * FAUNA_DESPAWN_RADIUS_M;

const targetCS = new Int32Array(9);
const targetCU = new Int32Array(9);
const targetAlreadyPresent = new Uint8Array(9);
const remapHerdIdx = new Int16Array(FAUNA_MAX_ACTIVE_HERDS);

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

/** Per-world cell streaming state for incremental 3x3 fauna reloading. */
export interface FaunaWindowState {
  loadedCenterCellS: number;
  loadedCenterCellU: number;
  loadedSeasonBucket: number;
  hasLoadedCells: boolean;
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
  return {
    loadedCenterCellS: 0,
    loadedCenterCellU: 0,
    loadedSeasonBucket: -1,
    hasLoadedCells: false,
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
}

export function invalidateFaunaWindowTileCache(ws: FaunaWindowState): void {
  ws.tileCacheValid = false;
  ws.tileCachePrevCount = 0;
  ws.tileCacheSeasonBucket = -1;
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
  const canIncremental =
    ws.hasLoadedCells && seasonBucket === ws.loadedSeasonBucket && herds.count > 0;
  ws.loadedCenterCellS = centerCellS;
  ws.loadedCenterCellU = centerCellU;
  ws.loadedSeasonBucket = seasonBucket;
  ws.hasLoadedCells = true;

  let tIdx = 0;
  for (let du = -1; du <= 1; du++) {
    const cu = centerCellU + du;
    for (let ds = -1; ds <= 1; ds++) {
      targetCS[tIdx] = floorMod(centerCellS + ds, cellsAround);
      targetCU[tIdx] = cu;
      targetAlreadyPresent[tIdx] = 0;
      tIdx++;
    }
  }

  const originCS = ws.herdOriginCS;
  const originCU = ws.herdOriginCU;
  if (canIncremental) {
    let writeH = 0;
    const oldHCount = herds.count;
    for (let h = 0; h < oldHCount; h++) {
      const hcs = originCS[h] as number;
      const hcu = originCU[h] as number;
      let matchIdx = -1;
      for (let k = 0; k < 9; k++) {
        if (targetCS[k] === hcs && targetCU[k] === hcu) {
          matchIdx = k;
          targetAlreadyPresent[k] = 1;
          break;
        }
      }
      if (matchIdx < 0) {
        remapHerdIdx[h] = -1;
        continue;
      }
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
    if (alreadyInHerds || !tile || herds.count >= FAUNA_MAX_ACTIVE_HERDS) continue;

    const ts0Cell = tile.cellS * TILES_PER_FAUNA_CELL;
    for (let i = 0; i < tile.herdCount && herds.count < FAUNA_MAX_ACTIVE_HERDS; i++) {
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
  }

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
