// Per-world WeakMap runtime state, 3×3 cell herd streaming, and `stepFauna` entrypoint
// (docs/tasks/sim-fauna.md). Strictly O(1) no-op unless `?flags=fauna` is active.
import {
  deltaPosS,
  floorMod,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { obs } from '@arcward/obs';
import {
  type EcologyGrid,
  FAUNA_CELL_SIZE_M,
  type FaunaCatalog,
  type FaunaSpecies,
  generateFaunaCatalog,
  type HerdTile,
  placeFaunaCell,
  type RingContext,
} from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { copyPos } from '../core/world.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { defaultGroundForRing, isFullRingSpec } from '../player/system.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  createFaunaGroundCache,
  type FaunaGroundCache,
  resetSteeringGroundCache,
  stepCreaturesInPlace,
  writeNormalizedTileS,
} from './steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DESPAWN_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
  type FaunaStateSnapshot,
  SIM_FAUNA_FLAG,
} from './types.ts';

export { FAUNA_ACTIVE_RADIUS_M, FAUNA_BEHAVIOR_ID, FAUNA_MAX_CREATURES, SIM_FAUNA_FLAG };

const TWO_PI = 2 * Math.PI;
const TILES_PER_FAUNA_CELL = FAUNA_CELL_SIZE_M / TILE_BASE_M; // 8

interface FaunaRuntime {
  lastRing: RingSpec | null;
  ctx: RingContext | null;
  catalog: FaunaCatalog | null;
  customGround: Ground | null;
  defaultGround: Ground | null;
  ecology: EcologyGrid | null;
  loadedCenterCellS: number;
  loadedCenterCellU: number;
  loadedSeasonBucket: number;
  hasLoadedCells: boolean;
  lastPlayerPos: RingPos;
  hasLastPlayerPos: boolean;
  scatterCount: number;
  lastSunDotUp: number;
  hasLightSample: boolean;
  lightSample: ReturnType<typeof createLightSample>;
  groundCache: FaunaGroundCache;
  herds: ActiveHerdBuffer;
  creatures: FaunaCreatureBuffer;
}

const runtimes = new WeakMap<World, FaunaRuntime>();
const tmpAnchorPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function createCreatureBuffer(): FaunaCreatureBuffer {
  return {
    capacity: FAUNA_MAX_CREATURES,
    count: 0,
    ts0: new Float64Array(FAUNA_MAX_CREATURES),
    s: new Float32Array(FAUNA_MAX_CREATURES),
    u: new Float64Array(FAUNA_MAX_CREATURES),
    h: new Float32Array(FAUNA_MAX_CREATURES),
    velS: new Float32Array(FAUNA_MAX_CREATURES),
    velU: new Float32Array(FAUNA_MAX_CREATURES),
    velH: new Float32Array(FAUNA_MAX_CREATURES),
    yawRad: new Float32Array(FAUNA_MAX_CREATURES),
    gaitPhase: new Float32Array(FAUNA_MAX_CREATURES),
    speciesId: new Uint16Array(FAUNA_MAX_CREATURES),
    behaviorId: new Uint8Array(FAUNA_MAX_CREATURES),
    herdIndex: new Uint16Array(FAUNA_MAX_CREATURES),
    seed: new Uint32Array(FAUNA_MAX_CREATURES),
  };
}

function createHerdBuffer(): ActiveHerdBuffer {
  return {
    count: 0,
    anchorTs0: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorU: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    baseH: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    headingRad: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    targetCount: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    speciesId: new Uint16Array(FAUNA_MAX_ACTIVE_HERDS),
    seed: new Uint32Array(FAUNA_MAX_ACTIVE_HERDS),
    materialized: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    fleeTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
  };
}

function getOrCreateRuntime(world: World): FaunaRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      lastRing: null,
      ctx: null,
      catalog: null,
      customGround: null,
      defaultGround: null,
      ecology: null,
      loadedCenterCellS: 0,
      loadedCenterCellU: 0,
      loadedSeasonBucket: -1,
      hasLoadedCells: false,
      lastPlayerPos: { ts0: 0, s: 0, u: 0, h: 0 },
      hasLastPlayerPos: false,
      scatterCount: 0,
      lastSunDotUp: 1,
      hasLightSample: false,
      lightSample: createLightSample(),
      groundCache: createFaunaGroundCache(),
      herds: createHerdBuffer(),
      creatures: createCreatureBuffer(),
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function mixSeed(seed: number, salt: number): number {
  let h = (Math.imul(seed ^ salt, 1_597_334_677) + 1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0 || 1;
}

function resetFaunaRuntime(rt: FaunaRuntime): void {
  rt.lastRing = null;
  rt.ctx = null;
  rt.catalog = null;
  rt.defaultGround = null;
  rt.creatures.count = 0;
  rt.herds.count = 0;
  rt.scatterCount = 0;
  rt.loadedSeasonBucket = -1;
  rt.hasLoadedCells = false;
  rt.hasLastPlayerPos = false;
  rt.hasLightSample = false;
  resetSteeringGroundCache(rt.groundCache);
}

function hasFaunaFlag(world: { flags?: ReadonlySet<string> } | null | undefined): boolean {
  return Boolean(
    world && typeof world.flags?.has === 'function' && world.flags.has(SIM_FAUNA_FLAG),
  );
}

function safeGroundHeightAt(ground: Ground, ts0: number, s: number, u: number): number {
  try {
    return ground.heightAt(ts0, s, u);
  } catch {
    return Number.NaN;
  }
}

function wrappedAbsSM(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const modTs0 = floorMod(pos.ts0, tiles);
  const modS = floorMod(pos.s / TILE_BASE_M, tiles);
  const combined = modTs0 + modS;
  const wrapped = Number.isFinite(combined) ? floorMod(combined, tiles) * TILE_BASE_M : 0;
  return Number.isFinite(wrapped) ? wrapped : 0;
}

function seasonPhaseAt(ring: RingSpec, timeS: number): number {
  const safeT = Number.isFinite(timeS) ? timeS : 0;
  let periodS = 604_800;
  const light = ring?.light;
  if (light?.kind === 'orbital') {
    const raw = (light.orbit?.dayLengthS ?? 0) * 12;
    periodS = Number.isFinite(raw) && raw > 86_400 ? raw : 86_400;
  } else if (light?.kind === 'squares') {
    const raw = (light.plates?.periodS ?? 0) * 8;
    periodS = Number.isFinite(raw) && raw > 86_400 ? raw : 86_400;
  }
  const phase = floorMod(safeT / periodS, 1);
  return Number.isFinite(phase) ? phase : 0;
}

function reloadLocalHerds(
  rt: FaunaRuntime,
  ring: RingSpec,
  centerCellS: number,
  centerCellU: number,
  seasonBucket: number,
  cellsAround: number,
): void {
  const ctx = rt.ctx;
  const catalog = rt.catalog;
  if (!ctx || !catalog) return;

  rt.loadedCenterCellS = centerCellS;
  rt.loadedCenterCellU = centerCellU;
  rt.loadedSeasonBucket = seasonBucket;
  rt.hasLoadedCells = true;
  rt.hasLightSample = false;
  rt.herds.count = 0;
  rt.creatures.count = 0;
  resetSteeringGroundCache(rt.groundCache);

  const seasonPhase = seasonBucket / 16;
  const herds = rt.herds;
  const totalTs0 = tilesAround(0, ring.circumferenceM);

  for (let du = -1; du <= 1; du++) {
    const cu = centerCellU + du;
    for (let ds = -1; ds <= 1; ds++) {
      if (herds.count >= FAUNA_MAX_ACTIVE_HERDS) break;
      const cs = floorMod(centerCellS + ds, cellsAround);
      let tile: HerdTile;
      try {
        tile = placeFaunaCell(ctx, catalog, cs, cu, seasonPhase, rt.ecology ?? undefined);
      } catch {
        continue;
      }
      if (!tile || !Number.isFinite(tile.herdCount)) continue;
      const ts0Cell = tile.cellS * TILES_PER_FAUNA_CELL;
      for (let i = 0; i < tile.herdCount && herds.count < FAUNA_MAX_ACTIVE_HERDS; i++) {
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
        herds.speciesId[idx] = tile.speciesId[i] as number;
        herds.seed[idx] = tile.seed[i] as number;
        herds.materialized[idx] = 0;
        herds.fleeTimerS[idx] = 0;
      }
    }
  }
}

function materializeAndCull(rt: FaunaRuntime, ring: RingSpec, playerPos: Readonly<RingPos>): void {
  const catalog = rt.catalog;
  if (!catalog) return;

  const C = ring.circumferenceM;
  const totalTs0 = tilesAround(0, C);
  const herds = rt.herds;
  const buf = rt.creatures;
  const activeGround = rt.customGround ?? rt.defaultGround;
  const waterLevelM = rt.ctx?.waterLevelM ?? 0;

  // 1. Cull creatures that drifted beyond FAUNA_DESPAWN_RADIUS_M using swap-with-last.
  let i = 0;
  while (i < buf.count) {
    tmpAnchorPos.ts0 = buf.ts0[i] as number;
    tmpAnchorPos.s = buf.s[i] as number;
    tmpAnchorPos.u = buf.u[i] as number;
    const ds = deltaPosS(playerPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - playerPos.u;
    if (
      Number.isFinite(ds) &&
      Number.isFinite(du) &&
      Math.hypot(ds, du) <= FAUNA_DESPAWN_RADIUS_M
    ) {
      i++;
      continue;
    }
    const last = --buf.count;
    if (i !== last) {
      buf.ts0[i] = buf.ts0[last] as number;
      buf.s[i] = buf.s[last] as number;
      buf.u[i] = buf.u[last] as number;
      buf.h[i] = buf.h[last] as number;
      buf.velS[i] = buf.velS[last] as number;
      buf.velU[i] = buf.velU[last] as number;
      buf.velH[i] = buf.velH[last] as number;
      buf.yawRad[i] = buf.yawRad[last] as number;
      buf.gaitPhase[i] = buf.gaitPhase[last] as number;
      buf.speciesId[i] = buf.speciesId[last] as number;
      buf.behaviorId[i] = buf.behaviorId[last] as number;
      buf.herdIndex[i] = buf.herdIndex[last] as number;
      buf.seed[i] = buf.seed[last] as number;
      rt.groundCache.groundH[i] = rt.groundCache.groundH[last] as number;
      rt.groundCache.lastSampleS[i] = rt.groundCache.lastSampleS[last] as number;
      rt.groundCache.lastSampleU[i] = rt.groundCache.lastSampleU[last] as number;
      rt.groundCache.hasGround[i] = rt.groundCache.hasGround[last] as number;
    }
    rt.groundCache.hasGround[last] = 0;
  }

  // Re-evaluate materialized flags strictly from remaining active creatures or outer bounds.
  for (let hIdx = 0; hIdx < herds.count; hIdx++) {
    if (herds.materialized[hIdx]) {
      tmpAnchorPos.ts0 = herds.anchorTs0[hIdx] as number;
      tmpAnchorPos.s = herds.anchorS[hIdx] as number;
      tmpAnchorPos.u = herds.anchorU[hIdx] as number;
      const ds = deltaPosS(playerPos, tmpAnchorPos, C);
      const du = tmpAnchorPos.u - playerPos.u;
      if (
        !Number.isFinite(ds) ||
        !Number.isFinite(du) ||
        Math.hypot(ds, du) > FAUNA_DESPAWN_RADIUS_M
      ) {
        herds.materialized[hIdx] = 0;
      }
    }
  }

  // 2. Spawn unmaterialized herds inside FAUNA_ACTIVE_RADIUS_M while pool has capacity.
  for (let hIdx = 0; hIdx < herds.count && buf.count < buf.capacity; hIdx++) {
    if (herds.materialized[hIdx]) continue;
    tmpAnchorPos.ts0 = herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = herds.anchorU[hIdx] as number;
    const ds = deltaPosS(playerPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - playerPos.u;
    if (
      !Number.isFinite(ds) ||
      !Number.isFinite(du) ||
      Math.hypot(ds, du) > FAUNA_ACTIVE_RADIUS_M
    ) {
      continue;
    }

    herds.materialized[hIdx] = 1;
    const spId = herds.speciesId[hIdx] as number;
    const sp = catalog.species[spId] as FaunaSpecies | undefined;
    if (!sp) continue;

    const targetN = herds.targetCount[hIdx] as number;
    const baseSeed = herds.seed[hIdx] as number;
    const rawHeading = herds.headingRad[hIdx] as number;
    const heading = Number.isFinite(rawHeading) ? rawHeading : 0;
    const rawBaseH = herds.baseH[hIdx] as number;
    const baseH = Number.isFinite(rawBaseH) ? rawBaseH : waterLevelM;
    const safeBodyLen = Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0 ? sp.bodyLengthM : 1;
    const safeCruise =
      Number.isFinite(sp.cruiseSpeedMps) && sp.cruiseSpeedMps >= 0 ? sp.cruiseSpeedMps : 0;
    const spreadM = Math.max(4, safeBodyLen * 2.5);

    for (let m = 0; m < targetN && buf.count < buf.capacity; m++) {
      const slot = buf.count++;
      const cSeed = mixSeed(baseSeed, m + 1);
      const ang = ((cSeed & 0xffff) / 65536) * TWO_PI;
      const rad = (((cSeed >>> 16) & 0xffff) / 65536) * spreadM;
      const rawS = (herds.anchorS[hIdx] as number) + Math.cos(ang) * rad;
      writeNormalizedTileS(buf.ts0, buf.s, slot, herds.anchorTs0[hIdx] as number, rawS, totalTs0);
      const ts0 = buf.ts0[slot] as number;
      const normS = buf.s[slot] as number;
      const cU = (herds.anchorU[hIdx] as number) + Math.sin(ang) * rad;
      let spawnH = baseH;
      if (activeGround) {
        const gh = safeGroundHeightAt(activeGround, ts0, normS, cU);
        if (Number.isFinite(gh)) {
          if (sp.bodyPlan === 'glider') spawnH = Math.max(gh, waterLevelM) + 22;
          else if (sp.bodyPlan === 'shoaler') spawnH = Math.min(gh + 1, waterLevelM - 0.1);
          else spawnH = Math.max(gh, waterLevelM);
        }
      }

      buf.u[slot] = Number.isFinite(cU) ? cU : 0;
      buf.h[slot] = Number.isFinite(spawnH) ? spawnH : 0;
      rt.groundCache.hasGround[slot] = 0;
      buf.velS[slot] = Math.cos(heading) * safeCruise;
      buf.velU[slot] = Math.sin(heading) * safeCruise;
      buf.velH[slot] = 0;
      buf.yawRad[slot] = heading;
      buf.gaitPhase[slot] = ((cSeed & 0xff) / 256) * TWO_PI;
      buf.speciesId[slot] = spId;
      buf.behaviorId[slot] =
        sp.bodyPlan === 'shoaler'
          ? FAUNA_BEHAVIOR_ID.swim
          : sp.bodyPlan === 'glider'
            ? FAUNA_BEHAVIOR_ID.glide
            : sp.bodyPlan === 'construct'
              ? FAUNA_BEHAVIOR_ID.patrol
              : FAUNA_BEHAVIOR_ID.roam;
      buf.herdIndex[slot] = hIdx;
      buf.seed[slot] = cSeed;
    }
  }
}

/** True when `?flags=fauna` is active on `world`. */
export function faunaEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return hasFaunaFlag(world);
}

/** Returns the active local fauna snapshot for `world`, or `null` when dormant or ringless. */
export function getFaunaState(world: World): FaunaStateSnapshot | null {
  if (!hasFaunaFlag(world) || !world.ring) return null;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return null;
  return {
    active: true,
    ringKey: rt.catalog.ringKey,
    activeRadiusM: FAUNA_ACTIVE_RADIUS_M,
    speciesCount: rt.catalog.species.length,
    activeHerdCount: rt.herds.count,
    creatureCount: rt.creatures.count,
    scatterCount: rt.scatterCount,
    sunDotUp: rt.lastSunDotUp,
    catalog: rt.catalog,
    creatures: rt.creatures,
  };
}

/** Attaches a custom terrain `Ground` source (or `null` to restore `@arcward/worldgen` ground). */
export function setFaunaGroundProvider(world: World, ground: Ground | null): void {
  if (!world || typeof world !== 'object') return;
  const rt = getOrCreateRuntime(world);
  rt.customGround = ground ?? null;
  rt.hasLoadedCells = false;
  resetSteeringGroundCache(rt.groundCache);
}

/** Attaches a live `EcologyGrid` so regional fauna placement reflects current ecological abundance. */
export function setFaunaEcologyProvider(world: World, ecology: EcologyGrid | null): void {
  if (!world || typeof world !== 'object') return;
  const rt = getOrCreateRuntime(world);
  rt.ecology = ecology ?? null;
  rt.hasLoadedCells = false;
}

/**
 * Triggers a non-combat scatter/flee impulse for herds within `radiusM` of `originPos`.
 * Returns the number of herds startled.
 */
export function triggerFaunaScatter(
  world: World,
  originPos: Readonly<RingPos>,
  radiusM = 80,
): number {
  if (!hasFaunaFlag(world) || !world.ring) return 0;
  if (!originPos || !isFiniteRingPos(originPos) || !Number.isFinite(radiusM) || radiusM <= 0) {
    return 0;
  }
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return 0;

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  let startled = 0;
  for (let hIdx = 0; hIdx < rt.herds.count; hIdx++) {
    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(originPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - originPos.u;
    if (Number.isFinite(ds) && Number.isFinite(du) && Math.hypot(ds, du) <= radiusM) {
      rt.herds.fleeTimerS[hIdx] = 6.0;
      startled++;
    }
  }
  if (startled > 0) {
    rt.scatterCount += startled;
    obs.event('sim.fauna.scatter', { herds: startled });
  }
  return startled;
}

export { exportCatalogSummary };

function exportCatalogSummary(catalog: FaunaCatalog): { speciesCount: number } {
  return { speciesCount: Array.isArray(catalog?.species) ? catalog.species.length : 0 };
}

/**
 * Steps local `< 400 m` fauna simulation for `world`.
 * Completely inert (`O(1)`, zero allocations) when `?flags=fauna` is absent or `world.ring` is null.
 */
export function stepFauna(world: World, dtS: number): void {
  if (!world || typeof world !== 'object') return;
  if (!hasFaunaFlag(world)) {
    const existing = runtimes.get(world);
    if (existing && (existing.lastRing !== null || existing.catalog !== null)) {
      resetFaunaRuntime(existing);
    }
    return;
  }
  const ring = world.ring;
  if (!ring) {
    const existing = runtimes.get(world);
    if (existing && (existing.lastRing !== null || existing.catalog !== null)) {
      resetFaunaRuntime(existing);
    }
    return;
  }
  if (!Number.isFinite(dtS) || dtS <= 0 || dtS > 1.0) return;

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    const existing = runtimes.get(world);
    if (existing && (existing.lastRing !== null || existing.catalog !== null)) {
      resetFaunaRuntime(existing);
    }
    return;
  }
  const pos = world.view?.pos;
  if (!pos || !isFiniteRingPos(pos)) return;

  const rt = getOrCreateRuntime(world);
  if (rt.lastRing !== ring || !rt.catalog) {
    try {
      rt.lastRing = ring;
      rt.ctx = isFullRingSpec(ring) ? sharedRingContext(ring) : null;
      rt.catalog = generateFaunaCatalog(ring);
      rt.defaultGround = defaultGroundForRing(ring);
      rt.creatures.count = 0;
      rt.herds.count = 0;
      rt.scatterCount = 0;
      rt.loadedSeasonBucket = -1;
      rt.hasLoadedCells = false;
      rt.hasLastPlayerPos = false;
      rt.hasLightSample = false;
      resetSteeringGroundCache(rt.groundCache);
      obs.event('sim.fauna.init', exportCatalogSummary(rt.catalog));
    } catch {
      resetFaunaRuntime(rt);
      return;
    }
  }
  if (!rt.ctx) return;

  const cellsAround = Math.max(1, Math.round(rt.ctx.tilesAround0 / TILES_PER_FAUNA_CELL));
  const rawCellS = Math.floor(pos.ts0 / TILES_PER_FAUNA_CELL);
  const cellS = Number.isFinite(rawCellS) ? floorMod(rawCellS, cellsAround) : 0;
  const rawCellU = Math.floor(pos.u / FAUNA_CELL_SIZE_M);
  const cellU = Number.isFinite(rawCellU) ? rawCellU : 0;
  const clockS = world.clock?.timeS;
  const seasonBucket = Math.floor(seasonPhaseAt(ring, Number.isFinite(clockS) ? clockS : 0) * 16);

  const movedCells =
    !rt.hasLoadedCells ||
    cellS !== rt.loadedCenterCellS ||
    cellU !== rt.loadedCenterCellU ||
    seasonBucket !== rt.loadedSeasonBucket;

  if (movedCells) {
    reloadLocalHerds(rt, ring, cellS, cellU, seasonBucket, cellsAround);
  }

  let playerSpeed = 0;
  if (rt.hasLastPlayerPos) {
    const pDs = deltaPosS(rt.lastPlayerPos, pos, C);
    const pDu = pos.u - rt.lastPlayerPos.u;
    const spd = Math.hypot(pDs, pDu) / dtS;
    playerSpeed = Number.isFinite(spd) ? spd : 0;
  }
  copyPos(pos, rt.lastPlayerPos);
  rt.hasLastPlayerPos = true;

  const tick = Number.isFinite(world.tick) ? Math.trunc(world.tick) : 0;
  if (!rt.hasLightSample || (tick & 7) === 0) {
    const absS = wrappedAbsSM(pos, C);
    const tS = Number.isFinite(clockS) ? clockS : 0;
    try {
      lightAtInto(ring, absS, pos.u, tS, rt.lightSample, getArtificialRepairedMask(world));
      const rawDot = rt.lightSample.sunDirLocal[2];
      const vis = rt.lightSample.sunVisible;
      if (Number.isFinite(rawDot) && Number.isFinite(vis)) {
        rt.lastSunDotUp =
          rawDot < 0 ? rawDot : vis >= 0.05 ? rawDot * vis : rawDot * vis - (1 - vis / 0.05);
      } else {
        rt.lastSunDotUp = 1;
      }
    } catch {
      rt.lastSunDotUp = 1;
    }
    rt.hasLightSample = true;
  }

  materializeAndCull(rt, ring, pos);

  stepCreaturesInPlace(
    rt.creatures,
    rt.herds,
    rt.catalog,
    pos,
    playerSpeed,
    rt.lastSunDotUp,
    rt.ctx.waterLevelM,
    rt.ctx.halfWidthM,
    C,
    rt.ctx.tilesAround0,
    tick,
    dtS,
    rt.customGround ?? rt.defaultGround,
    rt.groundCache,
  );
}
