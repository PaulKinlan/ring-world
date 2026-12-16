// Per-world WeakMap runtime state, scratch positions, lifecycle reset, and 3x3 cell window helpers.
import type { Ground, RingPos, RingSpec } from '@arcward/core';
import { floorMod, TILE_BASE_M, tilesAround } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import {
  type ClimateSample,
  createClimateSample,
  createSeasonForcing,
  type EcologyGrid,
  evalSeasonForcing,
  FAUNA_CELL_SIZE_M,
  type FaunaCatalog,
  type RingContext,
  type SeasonCycle,
  type SeasonForcing,
} from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import type { TerminatorWeatherPhase } from '../weather-terminator/types.ts';
import {
  createFaunaWindowState,
  type FaunaMaterializeGuard,
  type FaunaWindowState,
  type FaunaWindowTarget,
  invalidateFaunaWindowTileCache,
  materializeAndCullWindow,
  reloadLocalHerdsWindow,
  resetFaunaWindowState,
} from './local-window.ts';
import {
  canSkipMaterializeGuard,
  createCreatureBuffer,
  createFaunaMaterializeGuard,
  createHerdBuffer,
} from './materialize.ts';
import {
  createFaunaGroundCache,
  type FaunaGroundCache,
  resetSteeringGroundCache,
} from './steering.ts';
import type {
  ActiveHerdBuffer,
  FaunaCreatureBuffer,
  FaunaWeatherProvider,
  FaunaWeatherSample,
} from './types.ts';
import {
  createFaunaWasmResidency,
  type FaunaWasmResidency,
  flushFaunaCreaturesIfResident,
  flushFaunaHerdsIfResident,
} from './wasm-residency.ts';

export const TWO_PI = 2 * Math.PI;
export const TILES_PER_FAUNA_CELL = FAUNA_CELL_SIZE_M / TILE_BASE_M; // 8

export interface FaunaRuntime {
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
  cachedCellsAround: number;
  cachedOptBPairs: number;
  speciesSeedAngle: Float64Array;
  seedAngleCatalog: FaunaCatalog | null;
  seedAngleRingSeedU32: number;
  window: FaunaWindowState;
  windowTarget: FaunaWindowTarget;
  matGuard: FaunaMaterializeGuard;
  residency: FaunaWasmResidency;
  groundCache: FaunaGroundCache;
  herds: ActiveHerdBuffer;
  creatures: FaunaCreatureBuffer;
}

export const runtimes = new WeakMap<World, FaunaRuntime>();
export const tmpAnchorPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
export const wrappedQueryPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Returns or lazily allocates the per-world `FaunaRuntime` record. */
export function getOrCreateRuntime(world: World): FaunaRuntime {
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
      cachedCellsAround: 1,
      cachedOptBPairs: 0,
      speciesSeedAngle: new Float64Array(64),
      seedAngleCatalog: null,
      seedAngleRingSeedU32: Number.NaN,
      window: createFaunaWindowState(),
      windowTarget: { centerCellS: 0, centerCellU: 0, shouldReload: false },
      matGuard: createFaunaMaterializeGuard(),
      residency: createFaunaWasmResidency(true),
      groundCache: createFaunaGroundCache(),
      herds: createHerdBuffer(),
      creatures: createCreatureBuffer(),
    };
    runtimes.set(world, rt);
  }
  return rt;
}

/** Invalidates the per-runtime sampled tile ground height cache. */
export function invalidateFaunaTileCache(rt: FaunaRuntime): void {
  invalidateFaunaWindowTileCache(rt.window);
}

/** Resets transient simulation buffers when fauna becomes disabled or detached. */
export function resetFaunaRuntime(rt: FaunaRuntime): void {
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
  resetFaunaWindowState(rt.window);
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
  rt.seedAngleCatalog = null;
  rt.seedAngleRingSeedU32 = Number.NaN;
  rt.cachedCellsAround = 1;
  rt.cachedOptBPairs = 0;
  rt.matGuard.valid = false;
  invalidateFaunaTileCache(rt);
  resetSteeringGroundCache(rt.groundCache, rt.residency);
}

/** Evaluates normalized seasonal phase in `[0, 1)` for `ring` at `timeS`. */
export function seasonPhaseAt(rt: FaunaRuntime, ring: RingSpec, timeS: number): number {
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

/** Streams herds for the active 3x3 cell neighborhood around `(centerCellS, centerCellU)`. */
export function reloadLocalHerds(
  rt: FaunaRuntime,
  ring: RingSpec,
  centerCellS: number,
  centerCellU: number,
  seasonBucket: number,
  cellsAround: number,
): void {
  if (!rt.ctx || !rt.catalog) return;
  rt.hasLightSample = false;
  rt.matGuard.valid = false;
  reloadLocalHerdsWindow(
    rt.window,
    rt.ctx,
    rt.catalog,
    rt.ecology,
    rt.herds,
    rt.creatures,
    rt.groundCache,
    ring,
    centerCellS,
    centerCellU,
    seasonBucket,
    cellsAround,
    rt.residency,
  );
}

/** Materializes active creatures near `playerPos` and culls distant herds when guard permits. */
export function materializeAndCull(
  rt: FaunaRuntime,
  ring: RingSpec,
  playerPos: Readonly<RingPos>,
  movedCells: boolean,
  dtS: number,
): void {
  if (!rt.catalog) return;
  const guard = rt.matGuard;
  const totalTs0 = rt.ctx?.tilesAround0 ?? tilesAround(0, ring.circumferenceM);
  if (canSkipMaterializeGuard(guard, ring, playerPos, totalTs0, movedCells, dtS)) return;
  flushFaunaCreaturesIfResident(rt.residency);
  flushFaunaHerdsIfResident(rt.residency);
  materializeAndCullWindow(
    rt.catalog,
    rt.herds,
    rt.creatures,
    rt.groundCache,
    rt.customGround ?? rt.defaultGround,
    rt.ctx?.waterLevelM ?? 0,
    ring,
    playerPos,
    totalTs0,
    rt.cachedOptBPairs,
    rt.residency,
    guard,
  );
}
