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
  type ClimateSample,
  climateInto,
  createClimateSample,
  createSeasonForcing,
  deriveSeasonCycle,
  ECOLOGY_Q_MAX,
  type EcologyGrid,
  evalSeasonForcing,
  FAUNA_CELL_SIZE_M,
  type FaunaCatalog,
  type FaunaSpecies,
  generateFaunaCatalog,
  type HerdTile,
  placeFaunaCell,
  type RingContext,
  type SeasonCycle,
  type SeasonForcing,
} from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { copyPos } from '../core/world.ts';
import { getEcologyGrid } from '../ecology/state.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import { defaultGroundForRing, isFullRingSpec } from '../player/system.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { sharedRingContext } from '../water/state.ts';
import { getTerminatorWeatherState } from '../weather-terminator/state.ts';
import type { TerminatorWeatherPhase } from '../weather-terminator/types.ts';
import { faunaAtan2, faunaCos, faunaHypot2, faunaSin, faunaWrapAnglePi } from './det-trig.ts';
import { getFaunaHerdWasmKernel } from './herd-wasm/runtime.ts';
import {
  isFaunaPosInOptionBWindow,
  isFaunaRingSterile,
  isFaunaWindowStripS,
  resolveFaunaOptionBBandPairs,
} from './option-b.ts';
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
  FAUNA_BECKON_STANDOFF_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DEFAULT_BECKON_RADIUS_M,
  FAUNA_DEFAULT_SOOTHE_RADIUS_M,
  FAUNA_DESPAWN_RADIUS_M,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaBehaviorState,
  type FaunaCallKind,
  type FaunaCreatureBuffer,
  type FaunaSeasonQuarter,
  type FaunaStateSnapshot,
  type FaunaWeatherProvider,
  type FaunaWeatherSample,
  type NearbyFaunaHerd,
  SIM_FAUNA_FLAG,
} from './types.ts';

export { FAUNA_ACTIVE_RADIUS_M, FAUNA_BEHAVIOR_ID, FAUNA_MAX_CREATURES, SIM_FAUNA_FLAG };

const TWO_PI = 2 * Math.PI;
const TILES_PER_FAUNA_CELL = FAUNA_CELL_SIZE_M / TILE_BASE_M; // 8
const BEHAVIOR_BY_ID: readonly FaunaBehaviorState[] = [
  'graze',
  'roam',
  'flee',
  'curious',
  'roost',
  'swim',
  'glide',
  'burrow',
  'patrol',
];

function classifyFaunaSeasonQuarter(phase: number): FaunaSeasonQuarter {
  const p = Number.isFinite(phase) ? floorMod(phase, 1) : 0;
  if (p < 0.25) return 'spring-bloom';
  if (p < 0.5) return 'summer-peak';
  if (p < 0.75) return 'autumn-drift';
  return 'winter-refuge';
}

interface FaunaRuntime {
  lastRing: RingSpec | null;
  ctx: RingContext | null;
  catalog: FaunaCatalog | null;
  customGround: Ground | null;
  defaultGround: Ground | null;
  ecology: EcologyGrid | null;
  explicitEcology: boolean;
  seasonCycle: SeasonCycle | null;
  seasonForcing: SeasonForcing;
  lastSeasonPhase: number;
  loadedCenterCellS: number;
  loadedCenterCellU: number;
  loadedSeasonBucket: number;
  hasLoadedCells: boolean;
  lastPlayerPos: RingPos;
  hasLastPlayerPos: boolean;
  beckonOrigin: RingPos;
  hasBeckonOrigin: boolean;
  scatterCount: number;
  beckonCount: number;
  sootheCount: number;
  lastSunDotUp: number;
  lastLightClockS: number;
  hasLightSample: boolean;
  lightSample: ReturnType<typeof createLightSample>;
  weatherProvider: FaunaWeatherProvider | null;
  climateSample: ClimateSample;
  weatherSample: FaunaWeatherSample;
  hasClimateSample: boolean;
  weatherLinked: boolean;
  lastTerminatorPhase: TerminatorWeatherPhase;
  lastPenumbra: number;
  lastMistDensity: number;
  lastRainIntensity: number;
  lastStormIntensity: number;
  lastWindS: number;
  lastWindU: number;
  lastBiomeTempC: number;
  lastBiomeWetness: number;
  lastMigrationBiasRad: number;
  speciesEcoSlot: Int16Array;
  ecoSlotCatalog: FaunaCatalog | null;
  ecoSlotGrid: EcologyGrid | null;
  cachedRingSeedValue: unknown;
  cachedRingSeedU32: number;
  cachedRingSeedBaseBias: number;
  cachedRingSeedPhaseRad: number;
  tileCacheSeasonBucket: number;
  tileCacheValid: boolean;
  tileCachePrevCount: number;
  tileCachePrevCS: Int32Array;
  tileCachePrevCU: Int32Array;
  tileCachePrevTiles: (HerdTile | null)[];
  tileCacheNextCS: Int32Array;
  tileCacheNextCU: Int32Array;
  tileCacheNextTiles: (HerdTile | null)[];
  groundCache: FaunaGroundCache;
  herds: ActiveHerdBuffer;
  creatures: FaunaCreatureBuffer;
}

const runtimes = new WeakMap<World, FaunaRuntime>();
const tmpAnchorPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wrappedQueryPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const tmpEcoGrad = new Float64Array(2);

function hasValidLightConfig(light: RingSpec['light'] | undefined): boolean {
  if (!light) return false;
  if (light.kind === 'squares') return light.plates != null;
  if (light.kind === 'orbital') return light.orbit != null;
  if (light.kind === 'artificial') return light.artificial != null;
  return false;
}

function wrapPosModRing(pos: Readonly<RingPos>, circumferenceM: number, out: RingPos): void {
  const tiles = tilesAround(0, circumferenceM);
  let ts0 = Number.isFinite(pos.ts0) && tiles > 0 ? floorMod(pos.ts0, tiles) : 0;
  let s = Number.isFinite(pos.s) ? pos.s : 0;
  if (s < 0 || s >= TILE_BASE_M) {
    const carry = Math.floor(s / TILE_BASE_M);
    s = floorMod(s, TILE_BASE_M);
    if (Number.isFinite(carry) && tiles > 0) ts0 = floorMod(ts0 + carry, tiles);
  }
  out.ts0 = Number.isFinite(ts0) ? ts0 : 0;
  out.s = Number.isFinite(s) ? s : 0;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
}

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
    beckonTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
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
      explicitEcology: false,
      seasonCycle: null,
      seasonForcing: createSeasonForcing(),
      lastSeasonPhase: 0,
      loadedCenterCellS: 0,
      loadedCenterCellU: 0,
      loadedSeasonBucket: -1,
      hasLoadedCells: false,
      lastPlayerPos: { ts0: 0, s: 0, u: 0, h: 0 },
      hasLastPlayerPos: false,
      beckonOrigin: { ts0: 0, s: 0, u: 0, h: 0 },
      hasBeckonOrigin: false,
      scatterCount: 0,
      beckonCount: 0,
      sootheCount: 0,
      lastSunDotUp: 1,
      lastLightClockS: Number.NaN,
      hasLightSample: false,
      lightSample: createLightSample(),
      weatherProvider: null,
      climateSample: createClimateSample(),
      weatherSample: {},
      hasClimateSample: false,
      weatherLinked: false,
      lastTerminatorPhase: 'none',
      lastPenumbra: 0,
      lastMistDensity: 0,
      lastRainIntensity: 0,
      lastStormIntensity: 0,
      lastWindS: 0,
      lastWindU: 0,
      lastBiomeTempC: 14,
      lastBiomeWetness: 0.45,
      lastMigrationBiasRad: 0,
      speciesEcoSlot: new Int16Array(64).fill(-1),
      ecoSlotCatalog: null,
      ecoSlotGrid: null,
      cachedRingSeedValue: undefined,
      cachedRingSeedU32: 1,
      cachedRingSeedBaseBias: 0,
      cachedRingSeedPhaseRad: 0,
      tileCacheSeasonBucket: -1,
      tileCacheValid: false,
      tileCachePrevCount: 0,
      tileCachePrevCS: new Int32Array(9),
      tileCachePrevCU: new Int32Array(9),
      tileCachePrevTiles: new Array<HerdTile | null>(9).fill(null),
      tileCacheNextCS: new Int32Array(9),
      tileCacheNextCU: new Int32Array(9),
      tileCacheNextTiles: new Array<HerdTile | null>(9).fill(null),
      groundCache: createFaunaGroundCache(),
      herds: createHerdBuffer(),
      creatures: createCreatureBuffer(),
    };
    runtimes.set(world, rt);
  }
  return rt;
}

function hashSeedU32(seed: unknown): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn);
    const hi = Number((seed >> 32n) & 0xffff_ffffn);
    let h = (Math.imul(lo ^ hi ^ 0x9e37_79b9, 1_597_334_677) + 1) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
    return (h ^ (h >>> 13)) >>> 0 || 1;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    let h = (Math.imul((seed >>> 0) ^ 0x9e37_79b9, 1_597_334_677) + 1) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
    return (h ^ (h >>> 13)) >>> 0 || 1;
  }
  return 1;
}

function mixSeed(seed: number, salt: number): number {
  let h = (Math.imul(seed ^ salt, 1_597_334_677) + 1) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2_246_822_519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0 || 1;
}

function invalidateFaunaTileCache(rt: FaunaRuntime): void {
  rt.tileCacheValid = false;
  rt.tileCachePrevCount = 0;
  rt.tileCacheSeasonBucket = -1;
}

function resetFaunaRuntime(rt: FaunaRuntime): void {
  rt.lastRing = null;
  rt.ctx = null;
  rt.catalog = null;
  rt.defaultGround = null;
  rt.seasonCycle = null;
  rt.lastSeasonPhase = 0;
  if (!rt.explicitEcology) rt.ecology = null;
  rt.creatures.count = 0;
  rt.herds.count = 0;
  rt.scatterCount = 0;
  rt.beckonCount = 0;
  rt.sootheCount = 0;
  rt.hasBeckonOrigin = false;
  rt.loadedSeasonBucket = -1;
  rt.hasLoadedCells = false;
  rt.hasLastPlayerPos = false;
  rt.hasLightSample = false;
  rt.lastLightClockS = Number.NaN;
  rt.hasClimateSample = false;
  rt.weatherLinked = false;
  rt.lastTerminatorPhase = 'none';
  rt.lastPenumbra = 0;
  rt.lastMistDensity = 0;
  rt.lastRainIntensity = 0;
  rt.lastStormIntensity = 0;
  rt.lastWindS = 0;
  rt.lastWindU = 0;
  rt.lastBiomeTempC = 14;
  rt.lastBiomeWetness = 0.45;
  rt.lastMigrationBiasRad = 0;
  rt.ecoSlotCatalog = null;
  rt.ecoSlotGrid = null;
  rt.cachedRingSeedValue = undefined;
  invalidateFaunaTileCache(rt);
  resetSteeringGroundCache(rt.groundCache);
}

function seasonPhaseAt(rt: FaunaRuntime, ring: RingSpec, timeS: number): number {
  const safeT = Number.isFinite(timeS) ? timeS : 0;
  if (rt.seasonCycle) {
    evalSeasonForcing(rt.seasonCycle, safeT, 1, rt.seasonForcing);
    return (rt.seasonForcing.phaseQ16 & 0xffff) / 65_536;
  }
  let periodS = 604_800;
  if (ring.light?.kind === 'orbital' && ring.light.orbit) {
    const raw = ring.light.orbit.dayLengthS * 12;
    periodS = Number.isFinite(raw) && raw > 86_400 ? raw : 86_400;
  } else if (ring.light?.kind === 'squares' && ring.light.plates) {
    const raw = ring.light.plates.periodS * 8;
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
  const sterile = isFaunaRingSterile(ring);
  const canCacheTiles = rt.ecology === null;
  const usePrevCache =
    canCacheTiles && rt.tileCacheValid && rt.tileCacheSeasonBucket === seasonBucket;
  const prevCount = usePrevCache ? rt.tileCachePrevCount : 0;
  const prevCS = rt.tileCachePrevCS;
  const prevCU = rt.tileCachePrevCU;
  const prevTiles = rt.tileCachePrevTiles;
  const nextCS = rt.tileCacheNextCS;
  const nextCU = rt.tileCacheNextCU;
  const nextTiles = rt.tileCacheNextTiles;
  let nextCount = 0;

  for (let du = -1; du <= 1; du++) {
    const cu = centerCellU + du;
    for (let ds = -1; ds <= 1; ds++) {
      if (herds.count >= FAUNA_MAX_ACTIVE_HERDS) break;
      const cs = floorMod(centerCellS + ds, cellsAround);
      let tile: HerdTile | null = null;
      if (usePrevCache) {
        for (let c = 0; c < prevCount; c++) {
          if (prevCS[c] === cs && prevCU[c] === cu) {
            tile = prevTiles[c] ?? null;
            break;
          }
        }
      }
      if (!tile) {
        tile = placeFaunaCell(ctx, catalog, cs, cu, seasonPhase, rt.ecology ?? undefined);
      }
      if (canCacheTiles && nextCount < 9) {
        nextCS[nextCount] = cs;
        nextCU[nextCount] = cu;
        nextTiles[nextCount] = tile;
        nextCount++;
      }
      const ts0Cell = tile.cellS * TILES_PER_FAUNA_CELL;
      for (let i = 0; i < tile.herdCount && herds.count < FAUNA_MAX_ACTIVE_HERDS; i++) {
        const spId = tile.speciesId[i] as number;
        const sp = catalog.species[spId];
        // Airless vacuum rings and wrecked hulks cannot sustain biological surface wildlife
        // (autonomous Builder 'construct' patrol drones remain permitted).
        if (sterile && sp && sp.bodyPlan !== 'construct') continue;
        // Never spawn ground- or water-bound herds onto recessed O'Neill Option B glass strips
        // (only aerial 'glider' flocks fly cleanly over sky-window apertures).
        if (sp && sp.bodyPlan !== 'glider') {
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
      }
    }
  }

  if (canCacheTiles) {
    rt.tileCachePrevCS = nextCS;
    rt.tileCachePrevCU = nextCU;
    rt.tileCachePrevTiles = nextTiles;
    rt.tileCacheNextCS = prevCS;
    rt.tileCacheNextCU = prevCU;
    rt.tileCacheNextTiles = prevTiles;
    rt.tileCachePrevCount = nextCount;
    rt.tileCacheSeasonBucket = seasonBucket;
    rt.tileCacheValid = true;
  } else {
    invalidateFaunaTileCache(rt);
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
    if (ds * ds + du * du <= FAUNA_DESPAWN_RADIUS_M * FAUNA_DESPAWN_RADIUS_M) {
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
      if (ds * ds + du * du > FAUNA_DESPAWN_RADIUS_M * FAUNA_DESPAWN_RADIUS_M) {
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
    if (ds * ds + du * du > FAUNA_ACTIVE_RADIUS_M * FAUNA_ACTIVE_RADIUS_M) continue;

    herds.materialized[hIdx] = 1;
    const spId = herds.speciesId[hIdx] as number;
    const sp = catalog.species[spId] as FaunaSpecies | undefined;
    if (!sp) continue;

    const targetN = herds.targetCount[hIdx] as number;
    const baseSeed = herds.seed[hIdx] as number;
    const heading = herds.headingRad[hIdx] as number;
    const baseH = herds.baseH[hIdx] as number;
    const spreadM = Math.max(4, sp.bodyLengthM * 2.5);

    const checkCreatureGlass = sp.bodyPlan !== 'glider' && resolveFaunaOptionBBandPairs(ring) > 0;
    const anchorTs0 = herds.anchorTs0[hIdx] as number;
    const anchorS = herds.anchorS[hIdx] as number;

    for (let m = 0; m < targetN && buf.count < buf.capacity; m++) {
      const slot = buf.count++;
      const cSeed = mixSeed(baseSeed, m + 1);
      const ang = ((cSeed & 0xffff) / 65536) * TWO_PI;
      const rad = (((cSeed >>> 16) & 0xffff) / 65536) * spreadM;
      let rawS = anchorS + Math.cos(ang) * rad;
      if (checkCreatureGlass && isFaunaWindowStripS(ring, anchorTs0 * TILE_BASE_M + rawS)) {
        rawS = anchorS;
      }
      writeNormalizedTileS(buf.ts0, buf.s, slot, anchorTs0, rawS, totalTs0);
      const ts0 = buf.ts0[slot] as number;
      const normS = buf.s[slot] as number;
      const cU = (herds.anchorU[hIdx] as number) + Math.sin(ang) * rad;
      let spawnH = baseH;
      if (activeGround) {
        const gh = activeGround.heightAt(ts0, normS, cU);
        if (Number.isFinite(gh)) {
          if (sp.bodyPlan === 'glider') spawnH = Math.max(gh, waterLevelM) + 22;
          else if (sp.bodyPlan === 'shoaler') spawnH = Math.min(gh + 1, waterLevelM - 0.1);
          else spawnH = Math.max(gh, waterLevelM);
        }
      }

      buf.u[slot] = cU;
      buf.h[slot] = spawnH;
      rt.groundCache.hasGround[slot] = 0;
      buf.velS[slot] = Math.cos(heading) * sp.cruiseSpeedMps;
      buf.velU[slot] = Math.sin(heading) * sp.cruiseSpeedMps;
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
  return world.flags.has(SIM_FAUNA_FLAG);
}

/** Returns the active local fauna snapshot for `world`, or `null` when dormant or ringless. */
export function getFaunaState(world: World): FaunaStateSnapshot | null {
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return null;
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
    beckonCount: rt.beckonCount,
    sootheCount: rt.sootheCount,
    seasonPhase: rt.lastSeasonPhase,
    seasonQuarter: classifyFaunaSeasonQuarter(rt.lastSeasonPhase),
    ecologyLinked: rt.ecology !== null,
    weatherLinked: rt.weatherLinked,
    terminatorPhase: rt.lastTerminatorPhase,
    migrationBiasRad: rt.lastMigrationBiasRad,
    sunDotUp: rt.lastSunDotUp,
    catalog: rt.catalog,
    creatures: rt.creatures,
  };
}

/** Attaches a custom terrain `Ground` source (or `null` to restore `@arcward/worldgen` ground). */
export function setFaunaGroundProvider(world: World, ground: Ground | null): void {
  const rt = getOrCreateRuntime(world);
  rt.customGround = ground;
  rt.hasLoadedCells = false;
  resetSteeringGroundCache(rt.groundCache);
}

/** Attaches a live `EcologyGrid` so regional fauna placement reflects current ecological abundance. */
export function setFaunaEcologyProvider(world: World, ecology: EcologyGrid | null): void {
  const rt = getOrCreateRuntime(world);
  rt.ecology = ecology;
  rt.explicitEcology = ecology !== null;
  rt.ecoSlotGrid = null;
  rt.hasLoadedCells = false;
  invalidateFaunaTileCache(rt);
}

/** Attaches a custom local microclimate/weather provider (or `null` to use `@arcward/worldgen` + `weather-terminator`). */
export function setFaunaWeatherProvider(world: World, provider: FaunaWeatherProvider | null): void {
  const rt = getOrCreateRuntime(world);
  rt.weatherProvider = provider;
  rt.hasClimateSample = false;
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
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return 0;
  if (!isFiniteRingPos(originPos) || !Number.isFinite(radiusM) || radiusM <= 0) return 0;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return 0;

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  wrapPosModRing(originPos, C, wrappedQueryPos);
  const rSq = radiusM * radiusM;
  let startled = 0;
  for (let hIdx = 0; hIdx < rt.herds.count; hIdx++) {
    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(wrappedQueryPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - wrappedQueryPos.u;
    if (Number.isFinite(ds) && Number.isFinite(du) && ds * ds + du * du <= rSq) {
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

/**
 * Triggers a non-combat wildlife call at `originPos`:
 * - `'beckon'`: calms and gently draws nearby herds/flocks toward a respectful 12 m standoff ring
 *   for serene observation & photography (never colliding or pulling terrestrial herds onto glass).
 * - `'soothe'`: immediately quiets startled fleeing herds back to peaceful cruising behavior.
 * - `'scatter'`: startles herds within `radiusM` (delegates to `triggerFaunaScatter`).
 * Returns the number of affected herds.
 */
export function triggerFaunaCall(
  world: World,
  originPos: Readonly<RingPos>,
  kind: FaunaCallKind,
  radiusM?: number,
): number {
  if (kind === 'scatter') {
    return triggerFaunaScatter(world, originPos, radiusM ?? 80);
  }
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return 0;
  const effRadius =
    radiusM ?? (kind === 'beckon' ? FAUNA_DEFAULT_BECKON_RADIUS_M : FAUNA_DEFAULT_SOOTHE_RADIUS_M);
  if (!isFiniteRingPos(originPos) || !Number.isFinite(effRadius) || effRadius <= 0) return 0;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return 0;

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  wrapPosModRing(originPos, C, wrappedQueryPos);
  const rSq = effRadius * effRadius;
  let affected = 0;

  for (let hIdx = 0; hIdx < rt.herds.count; hIdx++) {
    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(wrappedQueryPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - wrappedQueryPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || ds * ds + du * du > rSq) continue;

    if (kind === 'soothe') {
      if ((rt.herds.fleeTimerS[hIdx] as number) > 0) {
        rt.herds.fleeTimerS[hIdx] = 0;
        affected++;
      }
    } else {
      // 'beckon'
      const sp = rt.catalog.species[rt.herds.speciesId[hIdx] as number];
      // Do not beckon ground- or water-bound herds into an O'Neill Option B glass window strip.
      if (sp && sp.bodyPlan !== 'glider') {
        if (isFaunaPosInOptionBWindow(world.ring, wrappedQueryPos)) continue;
      }
      rt.herds.fleeTimerS[hIdx] = 0;
      if (rt.herds.beckonTimerS) rt.herds.beckonTimerS[hIdx] = 10.0;
      affected++;
    }
  }

  if (affected > 0) {
    if (kind === 'beckon') {
      copyPos(wrappedQueryPos, rt.beckonOrigin);
      rt.hasBeckonOrigin = true;
      rt.beckonCount += affected;
      // Gently transition materialized creatures of beckoned herds out of flee into curious.
      for (let i = 0; i < rt.creatures.count; i++) {
        const hIdx = rt.creatures.herdIndex[i] as number;
        if (hIdx >= 0 && hIdx < rt.herds.count && (rt.herds.beckonTimerS?.[hIdx] ?? 0) > 0) {
          if (rt.creatures.behaviorId[i] === FAUNA_BEHAVIOR_ID.flee) {
            rt.creatures.behaviorId[i] = FAUNA_BEHAVIOR_ID.curious;
          }
        }
      }
    } else {
      rt.sootheCount += affected;
      // Damp fleeing burst velocities back toward calm cruise speeds.
      for (let i = 0; i < rt.creatures.count; i++) {
        const hIdx = rt.creatures.herdIndex[i] as number;
        if (hIdx >= 0 && hIdx < rt.herds.count && (rt.herds.fleeTimerS[hIdx] as number) <= 0) {
          if (rt.creatures.behaviorId[i] === FAUNA_BEHAVIOR_ID.flee) {
            const sp = rt.catalog.species[rt.creatures.speciesId[i] as number];
            const cap = (sp?.cruiseSpeedMps ?? 2) * 0.75;
            const vs = rt.creatures.velS[i] as number;
            const vu = rt.creatures.velU[i] as number;
            const mag = Math.hypot(vs, vu);
            if (mag > cap && mag > 1e-4) {
              const s = cap / mag;
              rt.creatures.velS[i] = vs * s;
              rt.creatures.velU[i] = vu * s;
            }
            rt.creatures.behaviorId[i] = FAUNA_BEHAVIOR_ID.roam;
          }
        }
      }
    }
    obs.event('sim.fauna.call', { kind, herds: affected });
  }
  return affected;
}

/**
 * Queries the nearest resident local herds/flocks around `world.view.pos` sorted ascending by
 * wrap-safe distance, for HUD field guides, Expedition Journal logs, Photo Studio & MCP observers.
 */
export function queryNearbyFauna(world: World, maxResults = 8): readonly NearbyFaunaHerd[] {
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return [];
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring || rt.herds.count <= 0) return [];
  if (!isFiniteRingPos(world.view.pos)) return [];

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return [];
  const limit = Math.max(1, Math.min(32, Math.floor(Number.isFinite(maxResults) ? maxResults : 8)));
  wrapPosModRing(world.view.pos, C, wrappedQueryPos);

  const items: NearbyFaunaHerd[] = [];
  for (let hIdx = 0; hIdx < rt.herds.count; hIdx++) {
    const spId = rt.herds.speciesId[hIdx] as number;
    const sp = rt.catalog.species[spId];
    if (!sp) continue;

    tmpAnchorPos.ts0 = rt.herds.anchorTs0[hIdx] as number;
    tmpAnchorPos.s = rt.herds.anchorS[hIdx] as number;
    tmpAnchorPos.u = rt.herds.anchorU[hIdx] as number;
    const ds = deltaPosS(wrappedQueryPos, tmpAnchorPos, C);
    const du = tmpAnchorPos.u - wrappedQueryPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    const distM = Math.hypot(ds, du);
    if (distM > FAUNA_ACTIVE_RADIUS_M) continue;

    let liveCount = 0;
    let altSum = 0;
    let behCode = -1;
    for (let i = 0; i < rt.creatures.count; i++) {
      if ((rt.creatures.herdIndex[i] as number) !== hIdx) continue;
      liveCount++;
      altSum += rt.creatures.h[i] as number;
      if (behCode < 0) behCode = rt.creatures.behaviorId[i] as number;
    }

    const dominantBehavior: FaunaBehaviorState =
      behCode >= 0 && behCode < BEHAVIOR_BY_ID.length
        ? (BEHAVIOR_BY_ID[behCode] ?? 'roam')
        : (rt.herds.fleeTimerS[hIdx] as number) > 0
          ? 'flee'
          : (rt.herds.beckonTimerS?.[hIdx] ?? 0) > 0
            ? 'curious'
            : sp.bodyPlan === 'shoaler'
              ? 'swim'
              : sp.bodyPlan === 'glider'
                ? 'glide'
                : sp.bodyPlan === 'construct'
                  ? 'patrol'
                  : 'roam';

    items.push({
      herdIndex: hIdx,
      speciesId: spId,
      speciesKey: sp.speciesKey,
      bodyPlan: sp.bodyPlan,
      surface: sp.surface,
      distanceM: distM,
      bearingRad: Math.atan2(du, ds),
      altitudeM: liveCount > 0 ? altSum / liveCount : (rt.herds.baseH[hIdx] as number),
      headingRad: rt.herds.headingRad[hIdx] as number,
      creatureCount: liveCount > 0 ? liveCount : (rt.herds.targetCount[hIdx] as number),
      dominantBehavior,
      startled: (rt.herds.fleeTimerS[hIdx] as number) > 0,
      beckoned: (rt.herds.beckonTimerS?.[hIdx] ?? 0) > 0,
    });
  }

  items.sort((a, b) => a.distanceM - b.distanceM || a.herdIndex - b.herdIndex);
  return items.length > limit ? items.slice(0, limit) : items;
}

function clampUnit(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

function clampSigned(v: number): number {
  return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
}

function syncRingSeedCache(rt: FaunaRuntime, ring: RingSpec): number {
  if (rt.cachedRingSeedValue !== ring.seed) {
    rt.cachedRingSeedValue = ring.seed;
    const seedU32 = hashSeedU32(ring.seed);
    rt.cachedRingSeedU32 = seedU32;
    const baseUnit = (seedU32 & 0xffff) / 65_535;
    const phaseUnit = ((seedU32 >>> 16) & 0xffff) / 65_535;
    rt.cachedRingSeedBaseBias = (baseUnit * 2 - 1) * 0.42;
    rt.cachedRingSeedPhaseRad = phaseUnit * TWO_PI;
  }
  return rt.cachedRingSeedU32;
}

function ringSeedMigrationBias(rt: FaunaRuntime, ring: RingSpec, seasonPhase: number): number {
  syncRingSeedCache(rt, ring);
  return (
    rt.cachedRingSeedBaseBias + Math.sin(seasonPhase * TWO_PI + rt.cachedRingSeedPhaseRad) * 0.13
  );
}

function syncSpeciesEcoSlots(rt: FaunaRuntime): void {
  const eco = rt.ecology;
  const catalog = rt.catalog;
  if (!eco || !catalog) return;
  if (rt.ecoSlotGrid === eco && rt.ecoSlotCatalog === catalog) return;
  const spCount = catalog.species.length;
  if (rt.speciesEcoSlot.length < spCount) {
    rt.speciesEcoSlot = new Int16Array(Math.max(64, spCount));
  }
  const foodSpecies = eco.foodWeb.species;
  for (let i = 0; i < spCount; i++) {
    const sp = catalog.species[i];
    let matched = -1;
    if (sp?.ecologySpeciesId) {
      for (let j = 0; j < foodSpecies.length; j++) {
        if (foodSpecies[j]?.id === sp.ecologySpeciesId) {
          matched = j;
          break;
        }
      }
    }
    rt.speciesEcoSlot[i] = matched;
  }
  rt.ecoSlotGrid = eco;
  rt.ecoSlotCatalog = catalog;
}

function scoreEcologyCell(grid: EcologyGrid, col: number, row: number, ecoSlot: number): number {
  const { cols, rows, speciesCount } = grid.layout;
  if (cols <= 0 || rows <= 0 || speciesCount <= 0) return 0;
  const c = floorMod(col, cols);
  const r = Math.max(0, Math.min(rows - 1, row));
  const cell = c * rows + r;
  const base = cell * speciesCount;
  let totalBio = 0;
  for (let s = 0; s < speciesCount; s++) {
    totalBio += (grid.current[base + s] ?? 0) / ECOLOGY_Q_MAX;
  }
  const guildBio =
    ecoSlot >= 0 && ecoSlot < speciesCount
      ? (grid.current[base + ecoSlot] ?? 0) / ECOLOGY_Q_MAX
      : totalBio;
  const score = ecoSlot >= 0 ? guildBio * 0.7 + totalBio * 0.3 : totalBio;
  const dmg = (grid.damageQ16[cell] ?? 0) / 65_535;
  return score * (1 - 0.75 * dmg);
}

function sampleEcologyGradientInto(
  grid: EcologyGrid,
  ecoSlot: number,
  absSM: number,
  uM: number,
  circumferenceM: number,
  halfWidthM: number,
  outGrad: Float64Array,
): void {
  const { cols, rows, speciesCount } = grid.layout;
  if (cols <= 0 || rows <= 0 || speciesCount <= 0) {
    outGrad[0] = 0;
    outGrad[1] = 0;
    return;
  }
  const sNorm = floorMod(absSM / circumferenceM, 1);
  const uNorm = Math.max(-1, Math.min(1, uM / Math.max(1, halfWidthM)));
  const col = Math.max(0, Math.min(cols - 1, Math.floor(sNorm * cols)));
  const row = Math.max(0, Math.min(rows - 1, Math.floor((uNorm + 1) * 0.5 * rows)));
  const rawS =
    cols > 1
      ? scoreEcologyCell(grid, col + 1, row, ecoSlot) -
        scoreEcologyCell(grid, col - 1, row, ecoSlot)
      : 0;
  const rPlus = Math.min(rows - 1, row + 1);
  const rMinus = Math.max(0, row - 1);
  const spanU = rPlus - rMinus;
  const rawU =
    rows > 1 && spanU > 0
      ? (scoreEcologyCell(grid, col, rPlus, ecoSlot) -
          scoreEcologyCell(grid, col, rMinus, ecoSlot)) *
        (2 / spanU)
      : 0;
  outGrad[0] = clampSigned(rawS);
  outGrad[1] = clampSigned(rawU);
}

function resetWeatherScratch(sample: FaunaWeatherSample): void {
  sample.tempC = undefined;
  sample.wetness = undefined;
  sample.rainIntensity = undefined;
  sample.stormIntensity = undefined;
  sample.windS = undefined;
  sample.windU = undefined;
  sample.terminatorPhase = undefined;
  sample.penumbra = undefined;
  sample.mistDensity = undefined;
  sample.gustS = undefined;
  sample.gustU = undefined;
  sample.gustMps = undefined;
}

function syncClimateAndWeather(
  world: World,
  rt: FaunaRuntime,
  ring: RingSpec,
  pos: Readonly<RingPos>,
  movedCells: boolean,
): void {
  const C = ring.circumferenceM;
  if (!rt.hasClimateSample || movedCells || (world.tick & 15) === 0) {
    if (isFullRingSpec(ring) && rt.ctx) {
      try {
        const sNorm = floorMod((pos.ts0 * TILE_BASE_M + pos.s) / C, 1);
        const uNorm = Math.max(-1, Math.min(1, pos.u / Math.max(1, rt.ctx.halfWidthM)));
        climateInto(rt.ctx, sNorm, uNorm, rt.climateSample);
      } catch {
        rt.climateSample.tempC = 14;
        rt.climateSample.wetness = 0.45;
        rt.climateSample.rainMm = 900;
      }
    } else {
      rt.climateSample.tempC = 14;
      rt.climateSample.wetness = 0.45;
      rt.climateSample.rainMm = 900;
    }
    rt.hasClimateSample = true;
  }

  const seasonTempDelta = rt.seasonCycle ? rt.seasonForcing.tempDeltaC * 0.1 : 0;
  const seasonWetScale = rt.seasonCycle ? rt.seasonForcing.wetnessScaleQ16 / 65_536 : 1;
  const baseTemp = Number.isFinite(rt.climateSample.tempC) ? rt.climateSample.tempC : 14;
  const baseWet = Number.isFinite(rt.climateSample.wetness) ? rt.climateSample.wetness : 0.45;
  let biomeTempC = baseTemp + seasonTempDelta;
  let biomeWetness = clampUnit(baseWet * seasonWetScale);

  if (rt.weatherProvider) {
    resetWeatherScratch(rt.weatherSample);
    try {
      rt.weatherProvider(world, pos, rt.weatherSample);
    } catch {
      resetWeatherScratch(rt.weatherSample);
    }
    const ws = rt.weatherSample;
    rt.weatherLinked = true;
    if (Number.isFinite(ws.tempC)) biomeTempC = ws.tempC as number;
    if (Number.isFinite(ws.wetness)) biomeWetness = clampUnit(ws.wetness as number);
    const windS = Number.isFinite(ws.windS)
      ? (ws.windS as number)
      : Number.isFinite(ws.gustS)
        ? (ws.gustS as number)
        : 0;
    const windU = Number.isFinite(ws.windU)
      ? (ws.windU as number)
      : Number.isFinite(ws.gustU)
        ? (ws.gustU as number)
        : 0;
    const gustMps = Number.isFinite(ws.gustMps)
      ? Math.max(0, ws.gustMps as number)
      : Math.hypot(windS, windU);
    rt.lastWindS = windS;
    rt.lastWindU = windU;
    rt.lastTerminatorPhase = ws.terminatorPhase ?? 'none';
    rt.lastPenumbra = clampUnit(ws.penumbra ?? (rt.lastTerminatorPhase !== 'none' ? 0.6 : 0));
    rt.lastMistDensity = clampUnit(ws.mistDensity ?? 0);
    rt.lastRainIntensity = clampUnit(ws.rainIntensity ?? rt.lastMistDensity * 0.5);
    rt.lastStormIntensity = Number.isFinite(ws.stormIntensity)
      ? clampUnit(ws.stormIntensity as number)
      : clampUnit(gustMps / 18);
  } else {
    const term = getTerminatorWeatherState(world);
    if (term) {
      rt.weatherLinked = true;
      rt.lastTerminatorPhase = term.phase;
      rt.lastPenumbra = clampUnit(term.penumbra);
      rt.lastMistDensity = clampUnit(term.mistDensity);
      rt.lastWindS = Number.isFinite(term.gustS) ? term.gustS : 0;
      rt.lastWindU = Number.isFinite(term.gustU) ? term.gustU : 0;
      const gustMps = Number.isFinite(term.gustMps) ? Math.max(0, term.gustMps) : 0;
      rt.lastStormIntensity = clampUnit(gustMps / 18);
      rt.lastRainIntensity = clampUnit(rt.lastMistDensity * 0.6);
    } else {
      rt.weatherLinked = false;
      rt.lastTerminatorPhase = 'none';
      rt.lastPenumbra = 0;
      rt.lastMistDensity = 0;
      rt.lastRainIntensity = 0;
      rt.lastStormIntensity = 0;
      rt.lastWindS = 0;
      rt.lastWindU = 0;
    }
  }

  rt.lastBiomeTempC = Number.isFinite(biomeTempC) ? biomeTempC : 14;
  rt.lastBiomeWetness = clampUnit(biomeWetness);
}

/**
 * Pure-TS reference path for herd seasonal/ecology/weather/beckon steering (`0-ULP` parity
 * with `packages/sim/src/fauna/herd-wasm/herd-kernel.wat:steerHerds`).
 */
export function steerResidentHerdsSeasonalAndBeckonTs(
  rt: FaunaRuntime,
  ring: RingSpec,
  seasonPhase: number,
  dtS: number,
): void {
  const catalog = rt.catalog;
  const ctx = rt.ctx;
  if (!catalog || !ctx) return;
  syncSpeciesEcoSlots(rt);

  const herds = rt.herds;
  const C = ring.circumferenceM;
  const halfW = ctx.halfWidthM;
  const totalTs0 = ctx.tilesAround0;
  const safeHalfW = Number.isFinite(halfW) && halfW > 0 ? halfW : 1e6;
  const boundU = Math.max(8, safeHalfW - 16);
  const ringSeedU32 = syncRingSeedCache(rt, ring);
  const windMag = faunaHypot2(rt.lastWindS, rt.lastWindU);
  const hasWind = windMag > 0.25;
  const windDirS = hasWind ? rt.lastWindS / windMag : 0;
  const windDirU = hasWind ? rt.lastWindU / windMag : 0;
  const inTerminator =
    rt.lastPenumbra > 0.15 || Math.abs(rt.lastSunDotUp) < 0.32 || rt.lastTerminatorPhase !== 'none';
  const isNight = rt.lastSunDotUp < -0.05;
  const hasOptBWins = resolveFaunaOptionBBandPairs(ring) > 0;

  for (let hIdx = 0; hIdx < herds.count; hIdx++) {
    const spId = herds.speciesId[hIdx] as number;
    const sp = catalog.species[spId];
    if (!sp) continue;

    const beckonT = herds.beckonTimerS?.[hIdx] ?? 0;
    if (beckonT > 0) {
      if (herds.beckonTimerS) herds.beckonTimerS[hIdx] = Math.max(0, beckonT - dtS);
      if (rt.hasBeckonOrigin && (herds.fleeTimerS[hIdx] as number) <= 0) {
        tmpAnchorPos.ts0 = herds.anchorTs0[hIdx] as number;
        tmpAnchorPos.s = herds.anchorS[hIdx] as number;
        tmpAnchorPos.u = herds.anchorU[hIdx] as number;
        const ds = deltaPosS(tmpAnchorPos, rt.beckonOrigin, C);
        const du = rt.beckonOrigin.u - tmpAnchorPos.u;
        const dist = faunaHypot2(ds, du);
        if (dist > FAUNA_BECKON_STANDOFF_M + 0.5) {
          const desiredH = faunaAtan2(du, ds);
          herds.headingRad[hIdx] = desiredH;
          const stepM = Math.min(dist - FAUNA_BECKON_STANDOFF_M, sp.cruiseSpeedMps * 0.45 * dtS);
          const nextS = (herds.anchorS[hIdx] as number) + (ds / dist) * stepM;
          const nextU = Math.max(-boundU, Math.min(boundU, tmpAnchorPos.u + (du / dist) * stepM));
          const candAbsS = (herds.anchorTs0[hIdx] as number) * TILE_BASE_M + nextS;
          if (sp.bodyPlan === 'glider' || !isFaunaWindowStripS(ring, candAbsS)) {
            writeNormalizedTileS(
              herds.anchorTs0,
              herds.anchorS,
              hIdx,
              herds.anchorTs0[hIdx] as number,
              nextS,
              totalTs0,
            );
            herds.anchorU[hIdx] = nextU;
          }
        }
      }
      continue;
    }

    if ((herds.fleeTimerS[hIdx] as number) > 0) continue;

    const curU = herds.anchorU[hIdx] as number;
    const curAbsS =
      (herds.anchorTs0[hIdx] as number) * TILE_BASE_M + (herds.anchorS[hIdx] as number);
    const uNorm = Math.max(-1, Math.min(1, curU / safeHalfW));

    // 1. Species seasonal peak + deterministic ring-seed & species azimuth corridor.
    const spSeedHash = mixSeed(ringSeedU32, sp.nameSeed ^ (sp.id + 1));
    const spSeedAngle = (((spSeedHash & 0xffff) / 65_535) * 2 - 1) * 0.52;
    const herdMeander = ((((herds.seed[hIdx] as number) & 0xff) / 255) * 2 - 1) * 0.22;
    const spPhaseAngle =
      (seasonPhase - sp.seasonPeak) * TWO_PI + rt.lastMigrationBiasRad + spSeedAngle + herdMeander;
    let targetS = faunaCos(spPhaseAngle);
    let targetU = faunaSin(spPhaseAngle) * 0.65 - uNorm * 0.45;

    // 2. Live EcologyGrid biomass/damage gradient seeking.
    if (rt.ecology) {
      const ecoSlot = rt.speciesEcoSlot[spId] ?? -1;
      sampleEcologyGradientInto(rt.ecology, ecoSlot, curAbsS, curU, C, safeHalfW, tmpEcoGrad);
      targetS += (tmpEcoGrad[0] as number) * 0.9;
      targetU += (tmpEcoGrad[1] as number) * 0.9;
    }

    // 3. Local biome thermal/moisture comfort + weather/terminator gusts.
    const tempDiff = rt.lastBiomeTempC - sp.preferredTemp;
    if (tempDiff < -4) {
      targetU += -uNorm * Math.min(0.8, (-tempDiff - 4) * 0.08);
    }
    const moistDiff = rt.lastBiomeWetness - sp.preferredMoisture;
    if (sp.bodyPlan === 'burrower' || sp.bodyPlan === 'shoaler') {
      if (moistDiff < -0.25) targetU += -uNorm * 0.2;
    }

    let weatherSpeedMul = 1.0;
    if (hasWind) {
      const windWeight = Math.min(1, windMag / 10);
      if (sp.bodyPlan === 'glider') {
        targetS += windDirS * 0.85 * windWeight;
        targetU += windDirU * 0.85 * windWeight;
        weatherSpeedMul = 1.0 + 0.25 * windWeight;
      } else if (rt.lastStormIntensity > 0.35 || windMag > 8) {
        const stormWeight = Math.max(rt.lastStormIntensity, windWeight);
        targetS -= windDirS * 0.55 * stormWeight;
        targetU -= windDirU * 0.55 * stormWeight;
        weatherSpeedMul = Math.max(0.45, 1.0 - 0.4 * stormWeight);
      }
    }
    if (rt.lastRainIntensity > 0.4 || rt.lastMistDensity > 0.4) {
      const wetFactor = Math.max(rt.lastRainIntensity, rt.lastMistDensity);
      if (sp.bodyPlan === 'burrower') {
        weatherSpeedMul *= Math.max(0.55, 1 - 0.35 * wetFactor);
      } else if (sp.bodyPlan === 'glider') {
        weatherSpeedMul *= Math.max(0.65, 1 - 0.3 * rt.lastMistDensity);
      }
    }

    // 4. Shadow-square day-night terminator activity modulation.
    let activityMul = 1.0;
    if (sp.activityCycle === 'crepuscular') {
      activityMul = inTerminator ? 1.45 : isNight ? 0.55 : 0.45;
    } else if (sp.activityCycle === 'diurnal') {
      activityMul = isNight ? 0.3 : inTerminator ? 1.05 : 1.1;
    } else if (sp.activityCycle === 'nocturnal') {
      activityMul = isNight ? 1.38 : inTerminator ? 0.95 : 0.28;
    }

    if (sp.bodyPlan !== 'glider' && hasOptBWins) {
      const aheadAbsS = curAbsS + (targetS >= 0 ? 96 : -96);
      if (isFaunaWindowStripS(ring, aheadAbsS)) {
        targetS = -targetS;
      }
    }

    const curHeading = Number.isFinite(herds.headingRad[hIdx] as number)
      ? (herds.headingRad[hIdx] as number)
      : 0;
    const vecMag = faunaHypot2(targetS, targetU);
    const desiredHeading = vecMag > 1e-4 ? faunaAtan2(targetU, targetS) : curHeading;
    const turnRate = 0.25 + (rt.ecology ? 0.45 : 0) + (rt.weatherLinked ? 0.5 : 0);
    const delta = faunaWrapAnglePi(desiredHeading - curHeading);
    const nextHeading = faunaWrapAnglePi(curHeading + delta * Math.min(1, turnRate * dtS));
    herds.headingRad[hIdx] = nextHeading;

    // 5. Apply differential anchor speed modulation (keeps WASM `stepCreaturesInPlace` parity intact).
    const totalSpeedMul = Math.max(0.15, Math.min(1.65, activityMul * weatherSpeedMul));
    const extraStepM = (totalSpeedMul - 1) * sp.cruiseSpeedMps * 0.12 * dtS;
    if (Math.abs(extraStepM) > 1e-5) {
      const nextS = (herds.anchorS[hIdx] as number) + faunaCos(nextHeading) * extraStepM;
      const nextU = Math.max(-boundU, Math.min(boundU, curU + faunaSin(nextHeading) * extraStepM));
      const candAbsS = (herds.anchorTs0[hIdx] as number) * TILE_BASE_M + nextS;
      if (sp.bodyPlan === 'glider' || !isFaunaWindowStripS(ring, candAbsS)) {
        writeNormalizedTileS(
          herds.anchorTs0,
          herds.anchorS,
          hIdx,
          herds.anchorTs0[hIdx] as number,
          nextS,
          totalTs0,
        );
        herds.anchorU[hIdx] = nextU;
      }
    }
  }
}

/**
 * Aligns calm resident herds with deterministic seasonal, ecological, and microclimate routes and
 * gently steers beckoned herds toward the safe 12 m observation ring, respecting rim walls and
 * O'Neill Option B recessed glass window strips.
 */
function steerResidentHerdsSeasonalAndBeckon(
  rt: FaunaRuntime,
  ring: RingSpec,
  seasonPhase: number,
  dtS: number,
): void {
  const catalog = rt.catalog;
  const ctx = rt.ctx;
  if (!catalog || !ctx) return;
  syncSpeciesEcoSlots(rt);

  const kernel = getFaunaHerdWasmKernel();
  if (kernel) {
    const safeHalfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1e6;
    const boundU = Math.max(8, safeHalfW - 16);
    const ringSeedU32 = syncRingSeedCache(rt, ring);
    const optBPairs = resolveFaunaOptionBBandPairs(ring);
    if (
      kernel.steerHerds(
        rt.herds,
        catalog,
        ringSeedU32,
        ring.circumferenceM,
        safeHalfW,
        ctx.tilesAround0,
        boundU,
        seasonPhase,
        rt.lastMigrationBiasRad,
        dtS,
        optBPairs,
        rt.lastWindS,
        rt.lastWindU,
        rt.lastStormIntensity,
        rt.lastRainIntensity,
        rt.lastMistDensity,
        rt.lastPenumbra,
        rt.lastSunDotUp,
        rt.lastTerminatorPhase,
        rt.lastBiomeTempC,
        rt.lastBiomeWetness,
        rt.weatherLinked,
        rt.ecology,
        rt.speciesEcoSlot,
        rt.hasBeckonOrigin,
        rt.beckonOrigin.ts0,
        rt.beckonOrigin.s,
        rt.beckonOrigin.u,
      )
    ) {
      return;
    }
  }

  steerResidentHerdsSeasonalAndBeckonTs(rt, ring, seasonPhase, dtS);
}

/** Internal test helper returning active herd state buffer for differential tests (not re-exported publicly). */
export function getFaunaHerdsBufferForTest(world: World): ActiveHerdBuffer | null {
  return runtimes.get(world)?.herds ?? null;
}

/** Internal test helper exercising WASM vs pure-TS herd steering directly on an initialized world. */
export function steerFaunaHerdsForTest(
  world: World,
  dtS: number,
  seasonPhase: number,
  useWasm: boolean,
): boolean {
  const rt = runtimes.get(world);
  const ring = world.ring;
  if (!rt || !ring) return false;
  if (useWasm) {
    steerResidentHerdsSeasonalAndBeckon(rt, ring, seasonPhase, dtS);
  } else {
    steerResidentHerdsSeasonalAndBeckonTs(rt, ring, seasonPhase, dtS);
  }
  return true;
}

export { exportCatalogSummary };

function exportCatalogSummary(catalog: FaunaCatalog): { speciesCount: number } {
  return { speciesCount: catalog.species.length };
}

/**
 * Steps local `< 400 m` fauna simulation for `world`.
 * Completely inert (`O(1)`, zero allocations) when `?flags=fauna` is absent or `world.ring` is null.
 */
export function stepFauna(world: World, dtS: number): void {
  if (!world.flags.has(SIM_FAUNA_FLAG)) {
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
  if (!isFiniteRingPos(world.view.pos)) return;

  const rt = getOrCreateRuntime(world);
  if (rt.lastRing !== ring || !rt.catalog) {
    rt.lastRing = ring;
    rt.ctx = isFullRingSpec(ring) ? sharedRingContext(ring) : null;
    rt.catalog = generateFaunaCatalog(ring);
    rt.defaultGround = defaultGroundForRing(ring);
    rt.seasonCycle =
      hasValidLightConfig(ring.light) && typeof ring.seed === 'bigint'
        ? deriveSeasonCycle(ring)
        : null;
    rt.lastSeasonPhase = 0;
    if (!rt.explicitEcology) {
      rt.ecology = getEcologyGrid(world);
    }
    rt.creatures.count = 0;
    rt.herds.count = 0;
    rt.scatterCount = 0;
    rt.beckonCount = 0;
    rt.sootheCount = 0;
    rt.hasBeckonOrigin = false;
    rt.loadedSeasonBucket = -1;
    rt.hasLoadedCells = false;
    rt.hasLastPlayerPos = false;
    rt.hasLightSample = false;
    rt.lastLightClockS = Number.NaN;
    rt.hasClimateSample = false;
    rt.ecoSlotCatalog = null;
    rt.ecoSlotGrid = null;
    rt.cachedRingSeedValue = undefined;
    invalidateFaunaTileCache(rt);
    resetSteeringGroundCache(rt.groundCache);
    obs.event('sim.fauna.init', exportCatalogSummary(rt.catalog));
  }
  if (!rt.ctx) return;

  // Auto-sync live `?flags=ecology` grid when caller did not install a manual provider override.
  if (!rt.explicitEcology) {
    const liveEcology = getEcologyGrid(world);
    if (liveEcology !== rt.ecology) {
      rt.ecology = liveEcology;
      rt.ecoSlotGrid = null;
      rt.hasLoadedCells = false;
      invalidateFaunaTileCache(rt);
    }
  }

  wrapPosModRing(world.view.pos, C, wrappedQueryPos);
  const pos = wrappedQueryPos;
  const cellS = floorMod(
    Math.floor(pos.ts0 / TILES_PER_FAUNA_CELL),
    Math.max(1, Math.round(rt.ctx.tilesAround0 / TILES_PER_FAUNA_CELL)),
  );
  const cellU = Math.floor(pos.u / FAUNA_CELL_SIZE_M);
  const seasonPhase = seasonPhaseAt(rt, ring, world.clock.timeS);
  rt.lastSeasonPhase = seasonPhase;
  rt.lastMigrationBiasRad = ringSeedMigrationBias(rt, ring, seasonPhase);
  const seasonBucket = Math.floor(seasonPhase * 16);
  const cellsAround = Math.max(1, Math.round(rt.ctx.tilesAround0 / TILES_PER_FAUNA_CELL));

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
    const spd = faunaHypot2(pDs, pDu) / dtS;
    playerSpeed = Number.isFinite(spd) ? spd : 0;
  }
  copyPos(pos, rt.lastPlayerPos);
  rt.hasLastPlayerPos = true;

  const tS = Number.isFinite(world.clock.timeS) ? world.clock.timeS : 0;
  const timeJumped = !Number.isFinite(rt.lastLightClockS) || Math.abs(tS - rt.lastLightClockS) > 30;
  if (!rt.hasLightSample || movedCells || timeJumped || (world.tick & 7) === 0) {
    if (hasValidLightConfig(ring.light)) {
      const rawAbsS = pos.ts0 * TILE_BASE_M + pos.s;
      const absS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, C) : 0;
      const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 0;
      const safeU = halfW > 0 ? Math.max(-halfW, Math.min(halfW, pos.u)) : 0;
      try {
        lightAtInto(ring, absS, safeU, tS, rt.lightSample, getArtificialRepairedMask(world));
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
    } else {
      rt.lastSunDotUp = 1;
    }
    rt.lastLightClockS = tS;
    rt.hasLightSample = true;
  }

  syncClimateAndWeather(world, rt, ring, pos, movedCells);

  materializeAndCull(rt, ring, pos);

  steerResidentHerdsSeasonalAndBeckon(rt, ring, seasonPhase, dtS);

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
    world.tick,
    dtS,
    rt.customGround ?? rt.defaultGround,
    rt.groundCache,
  );
}
