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
  generateFaunaCatalog,
  type RingContext,
  type SeasonCycle,
  type SeasonForcing,
} from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import { copyPos } from '../core/world.ts';
import { getEcologyGrid } from '../ecology/state.ts';
import { isFiniteRingPos } from '../player/geom.ts';
import { defaultGroundForRing, isFullRingSpec } from '../player/ring-ground.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { sharedRingContext } from '../water/state.ts';
import { getTerminatorWeatherState } from '../weather-terminator/store.ts';
import type { TerminatorWeatherPhase } from '../weather-terminator/types.ts';
import { faunaAtan2, faunaHypot2, faunaSinCos, faunaWrapAnglePi } from './det-trig.ts';
import { getFaunaHerdWasmKernel } from './herd-wasm/runtime.ts';
import {
  createFaunaWindowState,
  type FaunaMaterializeGuard,
  type FaunaWindowState,
  type FaunaWindowTarget,
  invalidateFaunaWindowTileCache,
  materializeAndCullWindow,
  reloadLocalHerdsWindow,
  resetFaunaWindowState,
  selectCenterCellWithHysteresis,
} from './local-window.ts';
import {
  isFaunaPosInOptionBWindow,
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
import { deltaPosSFast } from './steering-ts.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BECKON_STANDOFF_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_DEFAULT_BECKON_RADIUS_M,
  FAUNA_DEFAULT_SOOTHE_RADIUS_M,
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
import {
  createFaunaWasmResidency,
  type FaunaWasmResidency,
  flushFaunaCreaturesIfResident,
  flushFaunaHerdsIfResident,
  markFaunaCreaturesMutated,
  markFaunaHerdsMutated,
  resetFaunaWasmResidency,
} from './wasm-residency.ts';

export { FAUNA_ACTIVE_RADIUS_M, FAUNA_BEHAVIOR_ID, FAUNA_MAX_CREATURES, SIM_FAUNA_FLAG };

const TWO_PI = 2 * Math.PI;
const TILES_PER_FAUNA_CELL = FAUNA_CELL_SIZE_M / TILE_BASE_M; // 8
const nearbyHerdLiveCount = new Uint16Array(FAUNA_MAX_ACTIVE_HERDS);
const nearbyHerdAltSum = new Float64Array(FAUNA_MAX_ACTIVE_HERDS);
const nearbyHerdFirstBeh = new Int16Array(FAUNA_MAX_ACTIVE_HERDS);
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

const runtimes = new WeakMap<World, FaunaRuntime>();
const tmpAnchorPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const wrappedQueryPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const herdSteerSinCos = new Float64Array(2);
// Direct-mapped per-call ecology cell total-biomass cache for pure-TS `steerResidentHerdsSeasonalAndBeckonTs`.
const ECO_CELL_CACHE_MASK = 255;
const ecoCellCacheStamp = new Uint32Array(256);
const ecoCellCacheId = new Int32Array(256);
const ecoCellCacheTotalBio = new Float64Array(256);
const ecoCellCacheDmgMul = new Float64Array(256);
let ecoCellStampSeq = 0;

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
      matGuard: {
        valid: false,
        anchorTs0: 0,
        anchorS: 0,
        anchorU: 0,
        minMarginM: 0,
        accEntityDispM: 0,
        maxEntitySpeedMps: 45,
      },
      residency: createFaunaWasmResidency(true),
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
  invalidateFaunaWindowTileCache(rt.window);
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

function materializeAndCull(
  rt: FaunaRuntime,
  ring: RingSpec,
  playerPos: Readonly<RingPos>,
  movedCells: boolean,
  dtS: number,
): void {
  if (!rt.catalog) return;
  const guard = rt.matGuard;
  const totalTs0 = rt.ctx?.tilesAround0 ?? tilesAround(0, ring.circumferenceM);
  if (!movedCells && guard.valid) {
    guard.accEntityDispM += guard.maxEntitySpeedMps * dtS;
    const pDs = deltaPosSFast(
      guard.anchorTs0,
      guard.anchorS,
      playerPos.ts0,
      playerPos.s,
      ring.circumferenceM,
      ring.circumferenceM * 0.5,
      totalTs0,
      totalTs0 * 0.5,
    );
    const pDu = playerPos.u - guard.anchorU;
    const pDisp = pDs === 0 && pDu === 0 ? 0 : faunaHypot2(pDs, pDu);
    if (pDisp + guard.accEntityDispM < guard.minMarginM) {
      return;
    }
  }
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

/** True when `?flags=fauna` is active on `world`. */
export function faunaEnabled(world: { flags: ReadonlySet<string> }): boolean {
  return world.flags.has(SIM_FAUNA_FLAG);
}

/** Returns the active local fauna snapshot for `world`, or `null` when dormant or ringless. */
export function getFaunaState(world: World): FaunaStateSnapshot | null {
  if (!world.flags.has(SIM_FAUNA_FLAG) || !world.ring) return null;
  const rt = runtimes.get(world);
  if (!rt?.catalog || rt.lastRing !== world.ring) return null;
  flushFaunaCreaturesIfResident(rt.residency);
  flushFaunaHerdsIfResident(rt.residency);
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
  rt.matGuard.valid = false;
  resetFaunaWindowState(rt.window);
  resetSteeringGroundCache(rt.groundCache, rt.residency);
}

/** Attaches a live `EcologyGrid` so regional fauna placement reflects current ecological abundance. */
export function setFaunaEcologyProvider(world: World, ecology: EcologyGrid | null): void {
  const rt = getOrCreateRuntime(world);
  rt.ecology = ecology;
  rt.explicitEcology = ecology !== null;
  rt.ecoSlotGrid = null;
  rt.matGuard.valid = false;
  resetFaunaWindowState(rt.window);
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
  flushFaunaHerdsIfResident(rt.residency);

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
    markFaunaHerdsMutated(rt.residency);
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
  flushFaunaHerdsIfResident(rt.residency);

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
    flushFaunaCreaturesIfResident(rt.residency);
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
    markFaunaHerdsMutated(rt.residency);
    markFaunaCreaturesMutated(rt.residency, false);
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
  flushFaunaCreaturesIfResident(rt.residency);
  flushFaunaHerdsIfResident(rt.residency);
  if (!isFiniteRingPos(world.view.pos)) return [];

  const C = world.ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return [];
  const limit = Math.max(1, Math.min(32, Math.floor(Number.isFinite(maxResults) ? maxResults : 8)));
  wrapPosModRing(world.view.pos, C, wrappedQueryPos);

  const hCount = Math.min(rt.herds.count, FAUNA_MAX_ACTIVE_HERDS);
  nearbyHerdLiveCount.fill(0, 0, hCount);
  nearbyHerdAltSum.fill(0, 0, hCount);
  nearbyHerdFirstBeh.fill(-1, 0, hCount);
  const cCount = rt.creatures.count;
  const cHerdIdx = rt.creatures.herdIndex;
  const cH = rt.creatures.h;
  const cBeh = rt.creatures.behaviorId;
  for (let i = 0; i < cCount; i++) {
    const hi = cHerdIdx[i] as number;
    if (hi < 0 || hi >= hCount) continue;
    nearbyHerdLiveCount[hi] = (nearbyHerdLiveCount[hi] as number) + 1;
    nearbyHerdAltSum[hi] = (nearbyHerdAltSum[hi] as number) + (cH[i] as number);
    if ((nearbyHerdFirstBeh[hi] as number) < 0) {
      nearbyHerdFirstBeh[hi] = cBeh[i] as number;
    }
  }

  const items: NearbyFaunaHerd[] = [];
  for (let hIdx = 0; hIdx < hCount; hIdx++) {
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

    const liveCount = nearbyHerdLiveCount[hIdx] as number;
    const altSum = nearbyHerdAltSum[hIdx] as number;
    const behCode = nearbyHerdFirstBeh[hIdx] as number;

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

function syncSpeciesSeedAngles(rt: FaunaRuntime, ringSeedU32: number): Float64Array {
  const catalog = rt.catalog;
  if (!catalog) return rt.speciesSeedAngle;
  const spCount = catalog.species.length;
  if (rt.seedAngleCatalog === catalog && rt.seedAngleRingSeedU32 === ringSeedU32) {
    return rt.speciesSeedAngle;
  }
  if (rt.speciesSeedAngle.length < spCount) {
    rt.speciesSeedAngle = new Float64Array(Math.max(64, spCount));
  }
  const out = rt.speciesSeedAngle;
  for (let i = 0; i < spCount; i++) {
    const sp = catalog.species[i];
    if (!sp) {
      out[i] = 0;
      continue;
    }
    const spSeedHash = mixSeed(ringSeedU32, sp.nameSeed ^ (sp.id + 1));
    out[i] = (((spSeedHash & 0xffff) / 65_535) * 2 - 1) * 0.52;
  }
  rt.seedAngleCatalog = catalog;
  rt.seedAngleRingSeedU32 = ringSeedU32;
  return out;
}

function scoreEcologyCellCached(
  current: Uint16Array,
  damageQ16: Uint16Array,
  speciesCount: number,
  cell: number,
  ecoSlot: number,
  stamp: number,
): number {
  const slot = Math.imul(cell, 2654435761) & ECO_CELL_CACHE_MASK;
  let totalBio: number;
  let dmgMul: number;
  if (ecoCellCacheStamp[slot] === stamp && ecoCellCacheId[slot] === cell) {
    totalBio = ecoCellCacheTotalBio[slot] as number;
    dmgMul = ecoCellCacheDmgMul[slot] as number;
  } else {
    const base = cell * speciesCount;
    let totalBioQ16 = 0;
    for (let s = 0; s < speciesCount; s++) {
      totalBioQ16 += current[base + s] ?? 0;
    }
    totalBio = totalBioQ16 / ECOLOGY_Q_MAX;
    const dmg = (damageQ16[cell] ?? 0) / 65_535;
    dmgMul = 1 - 0.75 * dmg;
    ecoCellCacheStamp[slot] = stamp;
    ecoCellCacheId[slot] = cell;
    ecoCellCacheTotalBio[slot] = totalBio;
    ecoCellCacheDmgMul[slot] = dmgMul;
  }
  const hasGuild = ecoSlot >= 0 && ecoSlot < speciesCount;
  const score = hasGuild
    ? ((current[cell * speciesCount + ecoSlot] ?? 0) / ECOLOGY_Q_MAX) * 0.7 + totalBio * 0.3
    : totalBio;
  return score * dmgMul;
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
  flushFaunaHerdsIfResident(rt.residency);
  syncSpeciesEcoSlots(rt);

  const herds = rt.herds;
  const hCount = herds.count;
  if (hCount <= 0) return;

  const C = ring.circumferenceM;
  const halfC = C * 0.5;
  const tiles = C / TILE_BASE_M;
  const halfTiles = tiles * 0.5;
  const halfW = ctx.halfWidthM;
  const totalTs0 = ctx.tilesAround0;
  const safeHalfW = Number.isFinite(halfW) && halfW > 0 ? halfW : 1e6;
  const boundU = Math.max(8, safeHalfW - 16);
  const ringSeedU32 = syncRingSeedCache(rt, ring);
  const spSeedAngles = syncSpeciesSeedAngles(rt, ringSeedU32);

  const windMag = faunaHypot2(rt.lastWindS, rt.lastWindU);
  const hasWind = windMag > 0.25;
  const windDirS = hasWind ? rt.lastWindS / windMag : 0;
  const windDirU = hasWind ? rt.lastWindU / windMag : 0;
  const windWeight = hasWind ? Math.min(1, windMag / 10) : 0;
  const gliderWindS = hasWind ? windDirS * 0.85 * windWeight : 0;
  const gliderWindU = hasWind ? windDirU * 0.85 * windWeight : 0;
  const gliderWindMul = hasWind ? 1.0 + 0.25 * windWeight : 1.0;
  const stormActive = hasWind && (rt.lastStormIntensity > 0.35 || windMag > 8);
  const stormWeight = stormActive ? Math.max(rt.lastStormIntensity, windWeight) : 0;
  const stormPushS = stormActive ? windDirS * 0.55 * stormWeight : 0;
  const stormPushU = stormActive ? windDirU * 0.55 * stormWeight : 0;
  const stormMul = stormActive ? Math.max(0.45, 1.0 - 0.4 * stormWeight) : 1.0;
  const wetActive = rt.lastRainIntensity > 0.4 || rt.lastMistDensity > 0.4;
  const wetFactor = wetActive ? Math.max(rt.lastRainIntensity, rt.lastMistDensity) : 0;
  const burrowWetMul = wetActive ? Math.max(0.55, 1 - 0.35 * wetFactor) : 1.0;
  const gliderWetMul = wetActive ? Math.max(0.65, 1 - 0.3 * rt.lastMistDensity) : 1.0;

  const inTerminator =
    rt.lastPenumbra > 0.15 || Math.abs(rt.lastSunDotUp) < 0.32 || rt.lastTerminatorPhase !== 'none';
  const isNight = rt.lastSunDotUp < -0.05;
  const diurnalActMul = isNight ? 0.3 : inTerminator ? 1.05 : 1.1;
  const nocturnalActMul = isNight ? 1.38 : inTerminator ? 0.95 : 0.28;
  const crepuscularActMul = inTerminator ? 1.45 : isNight ? 0.55 : 0.45;
  const optBPairs = rt.lastRing === ring ? rt.cachedOptBPairs : resolveFaunaOptionBBandPairs(ring);
  const hasOptBWins = optBPairs > 0;
  const turnAlpha = Math.min(
    1,
    (0.25 + (rt.ecology ? 0.45 : 0) + (rt.weatherLinked ? 0.5 : 0)) * dtS,
  );
  const migBiasRad = rt.lastMigrationBiasRad;
  const lastBiomeTempC = rt.lastBiomeTempC;
  const lastBiomeWetness = rt.lastBiomeWetness;

  const eco = rt.ecology;
  const ecoCols = eco ? eco.layout.cols : 0;
  const ecoRows = eco ? eco.layout.rows : 0;
  const ecoSpCount = eco ? eco.layout.speciesCount : 0;
  const hasEco = eco !== null && ecoCols > 0 && ecoRows > 0 && ecoSpCount > 0;
  const ecoCurrent = eco ? eco.current : null;
  const ecoDmg = eco ? eco.damageQ16 : null;
  let ecoStamp = 0;
  if (hasEco) {
    ecoCellStampSeq = (ecoCellStampSeq + 1) >>> 0;
    if (ecoCellStampSeq === 0) {
      ecoCellCacheStamp.fill(0);
      ecoCellStampSeq = 1;
    }
    ecoStamp = ecoCellStampSeq;
  }

  const anchorTs0 = herds.anchorTs0;
  const anchorS = herds.anchorS;
  const anchorU = herds.anchorU;
  const headingRad = herds.headingRad;
  const fleeTimerS = herds.fleeTimerS;
  const beckonTimerS = herds.beckonTimerS;
  const speciesIdArr = herds.speciesId;
  const seedArr = herds.seed;
  const speciesList = catalog.species;
  const speciesEcoSlot = rt.speciesEcoSlot;
  const hasBeckonOrigin = rt.hasBeckonOrigin;
  const beckonOriginTs0 = rt.beckonOrigin.ts0;
  const beckonOriginS = rt.beckonOrigin.s;
  const beckonOriginU = rt.beckonOrigin.u;
  const ecoHalfW = Math.max(1, safeHalfW);

  for (let hIdx = 0; hIdx < hCount; hIdx++) {
    const spId = speciesIdArr[hIdx] as number;
    const sp = speciesList[spId];
    if (!sp) continue;

    const beckonT = beckonTimerS ? (beckonTimerS[hIdx] as number) : 0;
    if (beckonT > 0) {
      if (beckonTimerS) beckonTimerS[hIdx] = Math.max(0, beckonT - dtS);
      if (hasBeckonOrigin && (fleeTimerS[hIdx] as number) <= 0) {
        const hTs0 = anchorTs0[hIdx] as number;
        const hS = anchorS[hIdx] as number;
        const hU = anchorU[hIdx] as number;
        const ds = deltaPosSFast(
          hTs0,
          hS,
          beckonOriginTs0,
          beckonOriginS,
          C,
          halfC,
          tiles,
          halfTiles,
        );
        const du = beckonOriginU - hU;
        const dist = faunaHypot2(ds, du);
        if (dist > FAUNA_BECKON_STANDOFF_M + 0.5) {
          headingRad[hIdx] = faunaAtan2(du, ds);
          const stepM = Math.min(dist - FAUNA_BECKON_STANDOFF_M, sp.cruiseSpeedMps * 0.45 * dtS);
          const nextS = hS + (ds / dist) * stepM;
          const nextU = Math.max(-boundU, Math.min(boundU, hU + (du / dist) * stepM));
          const candAbsS = hTs0 * TILE_BASE_M + nextS;
          if (sp.bodyPlan === 'glider' || !hasOptBWins || !isFaunaWindowStripS(ring, candAbsS)) {
            writeNormalizedTileS(anchorTs0, anchorS, hIdx, hTs0, nextS, totalTs0);
            anchorU[hIdx] = nextU;
          }
        }
      }
      continue;
    }

    if ((fleeTimerS[hIdx] as number) > 0) continue;

    const curTs0 = anchorTs0[hIdx] as number;
    const curS = anchorS[hIdx] as number;
    const curU = anchorU[hIdx] as number;
    const curAbsS = curTs0 * TILE_BASE_M + curS;
    const uNorm = Math.max(-1, Math.min(1, curU / safeHalfW));

    // 1. Species seasonal peak + deterministic ring-seed & species azimuth corridor.
    const spSeedAngle = spSeedAngles[spId] as number;
    const herdMeander = ((((seedArr[hIdx] as number) & 0xff) / 255) * 2 - 1) * 0.22;
    const spPhaseAngle =
      (seasonPhase - sp.seasonPeak) * TWO_PI + migBiasRad + spSeedAngle + herdMeander;
    faunaSinCos(spPhaseAngle, herdSteerSinCos);
    let targetS = herdSteerSinCos[1] as number;
    let targetU = (herdSteerSinCos[0] as number) * 0.65 - uNorm * 0.45;

    // 2. Live EcologyGrid biomass/damage gradient seeking (cell-level deduplicated, 0-ULP).
    if (hasEco && ecoCurrent && ecoDmg) {
      const ecoSlot = speciesEcoSlot[spId] ?? -1;
      const rawSNorm = curAbsS / C;
      const sNorm =
        rawSNorm >= 0 && rawSNorm < 1 ? (rawSNorm === 0 ? 0 : rawSNorm) : floorMod(rawSNorm, 1);
      const uEcoNorm = Math.max(-1, Math.min(1, curU / ecoHalfW));
      const col = Math.max(0, Math.min(ecoCols - 1, Math.floor(sNorm * ecoCols)));
      const row = Math.max(0, Math.min(ecoRows - 1, Math.floor((uEcoNorm + 1) * 0.5 * ecoRows)));
      let rawS = 0;
      if (ecoCols > 1) {
        const cPlus = col + 1 >= ecoCols ? 0 : col + 1;
        const cMinus = col <= 0 ? ecoCols - 1 : col - 1;
        rawS =
          scoreEcologyCellCached(
            ecoCurrent,
            ecoDmg,
            ecoSpCount,
            cPlus * ecoRows + row,
            ecoSlot,
            ecoStamp,
          ) -
          scoreEcologyCellCached(
            ecoCurrent,
            ecoDmg,
            ecoSpCount,
            cMinus * ecoRows + row,
            ecoSlot,
            ecoStamp,
          );
      }
      const rPlus = row + 1 < ecoRows ? row + 1 : ecoRows - 1;
      const rMinus = row > 0 ? row - 1 : 0;
      const spanU = rPlus - rMinus;
      let rawU = 0;
      if (ecoRows > 1 && spanU > 0) {
        rawU =
          (scoreEcologyCellCached(
            ecoCurrent,
            ecoDmg,
            ecoSpCount,
            col * ecoRows + rPlus,
            ecoSlot,
            ecoStamp,
          ) -
            scoreEcologyCellCached(
              ecoCurrent,
              ecoDmg,
              ecoSpCount,
              col * ecoRows + rMinus,
              ecoSlot,
              ecoStamp,
            )) *
          (2 / spanU);
      }
      targetS += clampSigned(rawS) * 0.9;
      targetU += clampSigned(rawU) * 0.9;
    }

    // 3. Local biome thermal/moisture comfort + weather/terminator gusts.
    const tempDiff = lastBiomeTempC - sp.preferredTemp;
    if (tempDiff < -4) {
      targetU += -uNorm * Math.min(0.8, (-tempDiff - 4) * 0.08);
    }
    const plan = sp.bodyPlan;
    if (plan === 'burrower' || plan === 'shoaler') {
      if (lastBiomeWetness - sp.preferredMoisture < -0.25) targetU += -uNorm * 0.2;
    }

    let weatherSpeedMul: number;
    if (plan === 'glider') {
      targetS += gliderWindS;
      targetU += gliderWindU;
      weatherSpeedMul = gliderWindMul * gliderWetMul;
    } else {
      targetS -= stormPushS;
      targetU -= stormPushU;
      weatherSpeedMul = plan === 'burrower' ? stormMul * burrowWetMul : stormMul;
    }

    // 4. Shadow-square day-night terminator activity modulation.
    const act = sp.activityCycle;
    const activityMul =
      act === 'crepuscular'
        ? crepuscularActMul
        : act === 'diurnal'
          ? diurnalActMul
          : act === 'nocturnal'
            ? nocturnalActMul
            : 1.0;

    if (plan !== 'glider' && hasOptBWins) {
      const aheadAbsS = curAbsS + (targetS >= 0 ? 96 : -96);
      if (isFaunaWindowStripS(ring, aheadAbsS)) {
        targetS = -targetS;
      }
    }

    const rawCurH = headingRad[hIdx] as number;
    const curHeading = Number.isFinite(rawCurH) ? rawCurH : 0;
    const vecMag = faunaHypot2(targetS, targetU);
    const desiredHeading = vecMag > 1e-4 ? faunaAtan2(targetU, targetS) : curHeading;
    const delta = faunaWrapAnglePi(desiredHeading - curHeading);
    const nextHeading = faunaWrapAnglePi(curHeading + delta * turnAlpha);
    headingRad[hIdx] = nextHeading;

    // 5. Apply differential anchor speed modulation (keeps WASM `stepCreaturesInPlace` parity intact).
    const totalSpeedMul = Math.max(0.15, Math.min(1.65, activityMul * weatherSpeedMul));
    const extraStepM = (totalSpeedMul - 1) * sp.cruiseSpeedMps * 0.12 * dtS;
    if (Math.abs(extraStepM) > 1e-5) {
      faunaSinCos(nextHeading, herdSteerSinCos);
      const nextS = curS + (herdSteerSinCos[1] as number) * extraStepM;
      const nextU = Math.max(
        -boundU,
        Math.min(boundU, curU + (herdSteerSinCos[0] as number) * extraStepM),
      );
      const candAbsS = curTs0 * TILE_BASE_M + nextS;
      if (plan === 'glider' || !hasOptBWins || !isFaunaWindowStripS(ring, candAbsS)) {
        writeNormalizedTileS(anchorTs0, anchorS, hIdx, curTs0, nextS, totalTs0);
        anchorU[hIdx] = nextU;
      }
    }
  }
  markFaunaHerdsMutated(rt.residency);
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
  alsoAdvanceDtS?: number,
): boolean {
  const catalog = rt.catalog;
  const ctx = rt.ctx;
  if (!catalog || !ctx) return false;
  syncSpeciesEcoSlots(rt);

  const kernel = getFaunaHerdWasmKernel();
  if (kernel) {
    const safeHalfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1e6;
    const boundU = Math.max(8, safeHalfW - 16);
    const ringSeedU32 = syncRingSeedCache(rt, ring);
    const optBPairs =
      rt.lastRing === ring ? rt.cachedOptBPairs : resolveFaunaOptionBBandPairs(ring);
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
        alsoAdvanceDtS,
        ctx.halfWidthM,
        rt.residency,
      )
    ) {
      return alsoAdvanceDtS !== undefined;
    }
  }

  steerResidentHerdsSeasonalAndBeckonTs(rt, ring, seasonPhase, dtS);
  return false;
}

/** Internal test helper returning active herd state buffer for differential tests (not re-exported publicly). */
export function getFaunaHerdsBufferForTest(world: World): ActiveHerdBuffer | null {
  const rt = runtimes.get(world);
  if (!rt) return null;
  flushFaunaHerdsIfResident(rt.residency);
  return rt.herds;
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
  flushFaunaHerdsIfResident(rt.residency);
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
    resetFaunaWindowState(rt.window);
    rt.hasLastPlayerPos = false;
    rt.hasLightSample = false;
    rt.lastLightClockS = Number.NaN;
    rt.hasClimateSample = false;
    rt.ecoSlotCatalog = null;
    rt.ecoSlotGrid = null;
    rt.cachedRingSeedValue = undefined;
    rt.seedAngleCatalog = null;
    rt.seedAngleRingSeedU32 = Number.NaN;
    rt.cachedOptBPairs = resolveFaunaOptionBBandPairs(ring);
    rt.cachedCellsAround = rt.ctx
      ? Math.max(1, Math.round(rt.ctx.tilesAround0 / TILES_PER_FAUNA_CELL))
      : 1;
    let maxCruise = 0;
    for (let s = 0; s < rt.catalog.species.length; s++) {
      const spd = rt.catalog.species[s]?.cruiseSpeedMps ?? 0;
      if (Number.isFinite(spd) && spd > maxCruise) maxCruise = spd;
    }
    rt.matGuard.maxEntitySpeedMps = maxCruise * 4 + 35;
    rt.matGuard.valid = false;
    invalidateFaunaTileCache(rt);
    resetSteeringGroundCache(rt.groundCache, rt.residency);
    obs.event('sim.fauna.init', exportCatalogSummary(rt.catalog));
  }
  if (!rt.ctx) return;

  // Auto-sync live `?flags=ecology` grid when caller did not install a manual provider override.
  if (!rt.explicitEcology) {
    const liveEcology = getEcologyGrid(world);
    if (liveEcology !== rt.ecology) {
      rt.ecology = liveEcology;
      rt.ecoSlotGrid = null;
      rt.matGuard.valid = false;
      resetFaunaWasmResidency(rt.residency);
      resetFaunaWindowState(rt.window);
    }
  }

  const totalTs0 = rt.ctx.tilesAround0;
  const rawPosTs0 = world.view.pos.ts0;
  const rawPosS = world.view.pos.s;
  if (
    rawPosTs0 >= 0 &&
    rawPosTs0 < totalTs0 &&
    rawPosS >= 0 &&
    rawPosS < TILE_BASE_M &&
    Number.isFinite(world.view.pos.u) &&
    Number.isFinite(world.view.pos.h)
  ) {
    wrappedQueryPos.ts0 = rawPosTs0 === 0 ? 0 : rawPosTs0;
    wrappedQueryPos.s = rawPosS === 0 ? 0 : rawPosS;
    wrappedQueryPos.u = world.view.pos.u;
    wrappedQueryPos.h = world.view.pos.h;
  } else {
    wrapPosModRing(world.view.pos, C, wrappedQueryPos);
  }
  const pos = wrappedQueryPos;
  const cellsAround = rt.cachedCellsAround;
  const seasonPhase = seasonPhaseAt(rt, ring, world.clock.timeS);
  rt.lastSeasonPhase = seasonPhase;
  rt.lastMigrationBiasRad = ringSeedMigrationBias(rt, ring, seasonPhase);
  const seasonBucket = Math.floor(seasonPhase * 16);

  const windowTarget = selectCenterCellWithHysteresis(
    rt.window,
    ring,
    pos.ts0,
    pos.s,
    pos.u,
    totalTs0,
    cellsAround,
    seasonBucket,
    rt.windowTarget,
  );
  const movedCells = windowTarget.shouldReload;

  if (movedCells) {
    reloadLocalHerds(
      rt,
      ring,
      windowTarget.centerCellS,
      windowTarget.centerCellU,
      seasonBucket,
      cellsAround,
    );
  }

  let playerSpeed = 0;
  if (rt.hasLastPlayerPos) {
    if (
      pos.ts0 === rt.lastPlayerPos.ts0 &&
      pos.s === rt.lastPlayerPos.s &&
      pos.u === rt.lastPlayerPos.u
    ) {
      playerSpeed = 0;
    } else {
      const pDs = deltaPosSFast(
        rt.lastPlayerPos.ts0,
        rt.lastPlayerPos.s,
        pos.ts0,
        pos.s,
        C,
        C * 0.5,
        totalTs0,
        totalTs0 * 0.5,
      );
      const pDu = pos.u - rt.lastPlayerPos.u;
      const spd = faunaHypot2(pDs, pDu) / dtS;
      playerSpeed = Number.isFinite(spd) ? spd : 0;
      rt.lastPlayerPos.ts0 = pos.ts0;
      rt.lastPlayerPos.s = pos.s;
      rt.lastPlayerPos.u = pos.u;
      rt.lastPlayerPos.h = pos.h;
    }
  } else {
    copyPos(pos, rt.lastPlayerPos);
    rt.hasLastPlayerPos = true;
  }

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

  materializeAndCull(rt, ring, pos, movedCells, dtS);

  const herdsAdvanced = steerResidentHerdsSeasonalAndBeckon(
    rt,
    ring,
    seasonPhase,
    dtS,
    Math.min(dtS, 0.25),
  );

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
    herdsAdvanced,
    rt.residency,
  );
}
