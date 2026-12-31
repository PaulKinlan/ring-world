// The render worker's link to the worldgen workers (task m1-integration, issue #148).
// `@arcward/render` may not import `@arcward/worldgen`, so the page does the wiring:
// the render worker entry passes these hooks to `startRenderWorker`.
//
// Runs inside the render worker (apps/web/src/workers/render.ts), NOT the browser UI thread:
// - `init` carries one job port per worldgen worker: they become one JobPool.
// - Every `setRing` is broadcast to the pool before any job for that ring is sent.
// - Passes that take a pool (`setJobPool`, the terrain pass) get it.
// - The sky pass (`uploadOverview`) gets the real overview map: `genOverview` jobs split
//   into row bands over the pool, kept per ring so a device recovery can upload them again.
// - Inland water on the arch and nearby waterfalls stream behind worker priorities without
//   blocking tile startup; see `worldgen-link/overview-inland.ts` and `worldgen-link/waterfalls.ts`.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  type GenJob,
  type GenResult,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderPass,
  type RingKey,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import {
  CraftPrefetchController,
  type CraftPrefetchRequest,
  computePredictiveFocusS,
} from '../craft/lookahead.ts';
import type { OverviewPlantsTinter } from '../overview-plants/tinter.ts';
import { createLowQualitySceneryGate } from '../skeleton/scenery-defaults.ts';
import { createRingBiosphereSync } from './ring-biosphere.ts';
import { createWorldgenHeightSampler } from './worldgen-height-sampler.ts';
import { lazyRenderWorldgen, type RenderWorldgen } from './worldgen-lazy.ts';
import { createOverviewInlandManager } from './worldgen-link/overview-inland.ts';
import {
  defaultOpfsCache,
  type GenPool,
  type GroundSamplerTaker,
  type HeightSamplerTaker,
  MAX_IN_FLIGHT_PER_WORKER,
  type OverviewTaker,
  type OverviewTexelPatch,
  providesResidentHeight,
  type RapidsTuningTarget,
  resolveTerrainTileSource,
  safePassInvoke,
  suppressesFlatWater,
  type TerrainTileSourceLike,
  takesGroundCoverTerrainSource,
  takesGroundSampler,
  takesHeightSampler,
  takesOverview,
  takesPool,
  takesRapidsTuning,
  takesWaterfalls,
  takesWaterTiles,
  WATER_FAR_FADE_END_M,
  WATER_SUPPRESS_FLAT_BEFORE_M,
  type WaterfallsFeatureTaker,
  type WaterTileTaker,
  type WorldgenLink,
  type WorldgenLinkOptions,
  ZERO_CRAFT_PREFETCH_STATS,
} from './worldgen-link/types.ts';
import { createWaterTileTracker } from './worldgen-link/water-tiles.ts';
import { createWaterfallsStreamer } from './worldgen-link/waterfalls.ts';
import {
  createBootTileCoordinator,
  EARLY_OVERVIEW_FLAGS,
  type TilePreloadTaker,
  takesPreloadTile,
} from './worldgen-prefetch.ts';

export {
  createWorldgenHeightSampler,
  type WorldgenHeightSampler,
  type WorldgenHeightSamplerHandle,
} from './worldgen-height-sampler.ts';
export {
  type GenPool,
  INLAND_WATER_FLUSH_MS,
  INLAND_WATER_IN_FLIGHT,
  INLAND_WATER_PRIORITY,
  INLAND_WATER_SLICE_BUDGET_MS,
  MAX_IN_FLIGHT_PER_WORKER,
  OVERVIEW_BAND_MAX_RETRIES,
  OVERVIEW_CACHE_MAX_RINGS,
  OVERVIEW_PRIORITY,
  type OverviewTexelPatch,
  WATER_CACHE_MIN_SLOTS,
  WATER_COVERED_MAX,
  WATER_FAR_FADE_END_M,
  WATER_MAX_TILE_LEVEL,
  WATER_SUPPRESS_FLAT_BEFORE_M,
  WATERFALLS_IN_FLIGHT,
  WATERFALLS_MAX_PROVINCES,
  WATERFALLS_NETWORK_PRIORITY,
  WATERFALLS_PROVINCE_WINDOW,
  type WorldgenLink,
  type WorldgenLinkOptions,
} from './worldgen-link/types.ts';
export {
  INLAND_WATER_DEFER_TIMEOUT_MS,
  planSpawnPrefetchKeys,
  SPAWN_PREFETCH_PRIORITY,
} from './worldgen-prefetch.ts';

/** Creates the render-worker integration bridge wiring pools, overviews, water, and passes. */
export function linkWorldgen(opts: WorldgenLinkOptions = {}): WorldgenLink {
  const makePool =
    opts.makePool ??
    ((ports) =>
      new JobPool<GenJob, GenResult>(ports, {
        maxInFlightPerWorker: MAX_IN_FLIGHT_PER_WORKER,
        onError: (err) => obs.errorFrom(err, { kind: 'transport', channel: 'worldgen' }),
      }));
  const { getFocusS, getCraftTelemetry } = opts;
  const makeOverviewPlantsTinter = opts.createOverviewPlantsTinter;
  const opfsCache = opts.opfsCache === undefined ? defaultOpfsCache() : opts.opfsCache;
  const sceneryGate = createLowQualitySceneryGate();
  let overviewPlantsEnabled = Boolean(opts.overviewPlants);
  let overviewPlantsTinter: OverviewPlantsTinter | null = null;
  let overviewPlantsTinterPromise: Promise<OverviewPlantsTinter | null> | null = null;
  let craftEnabled = Boolean(opts.craftLookahead);
  let craftTelemetry: CraftTelemetry | null = null;
  let craftPrefetch: CraftPrefetchController | null = null;
  let pool: GenPool | null = null;
  let workers = 0;
  let spec: RingSpec | null = null;
  let key: RingKey | null = null;

  // Worldgen arrives lazily (#6538): `withWorldgen` runs work now or once it lands (starting
  // the load on first need, or a tick after the first pass list), each queued fn at most once.
  const wgSource = opts.worldgen ?? lazyRenderWorldgen;
  const wgWaiting = new Set<(wg: RenderWorldgen) => void>();
  let wgLoading = false;
  let wgKickScheduled = false;
  let wgKickTimer: ReturnType<typeof setTimeout> | null = null;
  const startWorldgenLoad = (): void => {
    if (wgLoading || wgSource.now()) return;
    wgLoading = true;
    wgSource.load().then(
      (wg) => {
        wgLoading = false;
        onWorldgenReady(wg);
      },
      (err: unknown) => {
        wgLoading = false;
        wgWaiting.clear();
        obs.error(err, { kind: 'worldgen.lazy-load' });
      },
    );
  };
  const withWorldgen = (fn: (wg: RenderWorldgen) => void): void => {
    const now = wgSource.now();
    if (now) {
      fn(now);
      return;
    }
    wgWaiting.add(fn);
    startWorldgenLoad();
  };

  const ringBiosphere = createRingBiosphereSync(wgSource);
  let overviewTakers: OverviewTaker[] = [];
  let wantsOverviewEarly = false;
  let waterTakers: WaterTileTaker[] = [];
  let waterfallsTakers: WaterfallsFeatureTaker[] = [];
  const heightSampler = createWorldgenHeightSampler(wgSource);

  const resolveFocusS = (targetSpec: RingSpec): number => {
    const rawFocusS = getFocusS ? getFocusS() : 0;
    const baseS = Number.isFinite(rawFocusS) ? rawFocusS : 0;
    if (!craftEnabled) return baseS;
    const telemetry = craftTelemetry ?? getCraftTelemetry?.() ?? null;
    return computePredictiveFocusS(baseS, telemetry, targetSpec.circumferenceM, craftEnabled);
  };

  const ensureOverviewPlantsTinter = (): void => {
    if (overviewPlantsTinter) return;
    if (makeOverviewPlantsTinter) {
      overviewPlantsTinter = makeOverviewPlantsTinter();
      return;
    }
    if (overviewPlantsTinterPromise) return;
    overviewPlantsTinterPromise = import('../overview-plants/tinter.ts')
      .then(({ createOverviewPlantsTinter }) => {
        const created = createOverviewPlantsTinter();
        overviewPlantsTinter = created;
        if (overviewPlantsEnabled && overviewTakers.length > 0 && spec) {
          overviewInland.reuploadTintedBands();
        }
        return created;
      })
      .catch((err: unknown) => {
        overviewPlantsTinterPromise = null;
        obs.error(err, { kind: 'worldgen.overview-plants' });
        return null;
      });
  };

  const waterTiles = createWaterTileTracker({
    getWaterTakers: () => waterTakers,
    getActiveKey: () => key,
  });

  const waterfalls = createWaterfallsStreamer({
    getPool: () => pool,
    getSpec: () => spec,
    getKey: () => key,
    getTakers: () => waterfallsTakers,
    resolveFocusS,
    wgSource,
    withWorldgen,
    onNetworkBuffer: (ringKeyValue, provinceId, data) => {
      overviewInland.acceptWaterNetwork(ringKeyValue, provinceId, data);
    },
  });

  const bootTile = createBootTileCoordinator<GenPool>({
    ...(opts.inlandDeferTimeoutMs !== undefined
      ? { inlandDeferTimeoutMs: opts.inlandDeferTimeoutMs }
      : {}),
    getPool: () => pool,
    hasExtraTileConsumers: () =>
      waterTakers.length > 0 ||
      waterfallsTakers.length > 0 ||
      (craftEnabled && craftPrefetch !== null),
    onTile: (tile) => {
      if (craftEnabled) craftPrefetch?.markResident(tile.ringKey, tile.key);
      if (waterfallsTakers.length > 0) waterfalls.syncFocus();
      waterTiles.handleTile(tile);
    },
    emit: (name, fields) => obs.event(name, fields),
    onPreloadError: (err) => obs.error(err, { kind: 'render.terrain.preload' }),
  });

  const overviewInland = createOverviewInlandManager({
    getPool: () => pool,
    getWorkers: () => workers,
    getSpec: () => spec,
    getKey: () => key,
    getOverviewTakers: () => overviewTakers,
    opfsCache,
    wgSource,
    withWorldgen,
    resolveFocusS,
    bootTile,
    isOverviewPlantsEnabled: () => overviewPlantsEnabled,
    getOverviewPlantsTinter: () => overviewPlantsTinter,
    ensureOverviewPlantsTinter,
  });

  const ensureRingGenerator = (wg: RenderWorldgen): void => {
    const s = spec;
    if (!s || !wg.needsWorldGeneratorLoad(s)) return;
    void wg
      .ensureGeneratorForSpec(s)
      .then(() => {
        if (spec === s) heightSampler.reset();
      })
      .catch(() => {
        // Keep canonical fallback sampler if lazy generator chunk fails.
      });
  };

  let mounted = new Set<RenderPass>();
  let terrainSource: TerrainTileSourceLike | null = null;
  let groundTakers: GroundSamplerTaker[] = [];
  let heightTakers: HeightSamplerTaker[] = [];
  /** Hands the real-terrain sampler to the current takers once worldgen can answer (#6538). */
  const wireSamplers = (): void => {
    if (!wgSource.now()) return;
    const ground = groundTakers;
    const height = heightTakers;
    groundTakers = [];
    heightTakers = [];
    for (const p of ground)
      safePassInvoke(() => p.setGroundSampler(heightSampler.sample), 'render.groundSampler');
    for (const p of height)
      safePassInvoke(() => p.setHeightSampler(heightSampler.sample), 'render.heightSampler');
  };

  const onWorldgenReady = (wg: RenderWorldgen): void => {
    ensureRingGenerator(wg);
    wireSamplers();
    const queued = [...wgWaiting];
    wgWaiting.clear();
    for (const fn of queued) fn(wg);
  };

  const setRing = (s: RingSpec): void => {
    mounted.clear();
    const prevKey = key;
    spec = s;
    key = ringKey(s);
    bootTile.onRing(prevKey, key);
    overviewInland.onRingChanged();
    heightSampler.reset();
    const wgNow = wgSource.now();
    // Without worldgen yet, `onWorldgenReady` loads this ring's generator when it lands.
    if (wgNow) ensureRingGenerator(wgNow);
    craftTelemetry = null;
    craftPrefetch?.reset(pool);
    waterTiles.clear();
    waterfalls.stop(true);
    ringBiosphere.setRing(s, key);
    ringBiosphere.sync();
    if (!pool) return;
    pool.broadcast({ v: PROTOCOL_VERSION, type: 'setRing', spec: s });
    if (waterfallsTakers.length > 0) waterfalls.syncFocus();
    if (overviewTakers.length > 0 || (!bootTile.passesObserved && wantsOverviewEarly)) {
      overviewInland.requestOverview(s, key);
    } else if (!overviewInland.isRequestedRing(key)) {
      overviewInland.stopOverview();
    }
    bootTile.kick(spec, key);
  };

  return {
    get pool() {
      return pool;
    },
    get overviewBands() {
      return overviewInland.getOverviewBandsCount();
    },
    get overviewCacheSize() {
      return overviewInland.getOverviewCacheSize();
    },
    get inlandWater() {
      return overviewInland.getInlandWaterCounts();
    },
    get overviewPlantsEnabled() {
      return overviewPlantsEnabled;
    },
    get craftLookaheadEnabled() {
      return craftEnabled;
    },
    get craftPrefetchStats() {
      return craftPrefetch ? craftPrefetch.stats : ZERO_CRAFT_PREFETCH_STATS;
    },
    setCraftLookaheadTelemetry(telemetry: CraftTelemetry | null) {
      craftTelemetry = telemetry;
      if (!craftEnabled || !telemetry || telemetry.tier === 'none') {
        craftPrefetch?.reset(pool);
        return;
      }
      if (waterfallsTakers.length > 0 && spec && pool) {
        waterfalls.syncFocus();
      }
    },
    syncCraftPrefetch(requests: readonly CraftPrefetchRequest[]) {
      if (!craftEnabled || !pool || !key) {
        craftPrefetch?.reset(pool);
        return 0;
      }
      craftPrefetch ??= new CraftPrefetchController();
      bootTile.syncHooks();
      return craftPrefetch.sync(pool, key, requests, true);
    },
    patchOverview(patches: readonly OverviewTexelPatch[]): boolean {
      return overviewInland.safePatchOverview(patches);
    },
    setOverviewPlantsEnabled(enabled: boolean) {
      const next = Boolean(enabled);
      if (next === overviewPlantsEnabled) return;
      overviewPlantsEnabled = next;
      if (!next) {
        overviewPlantsTinter?.clear();
        overviewInland.reuploadPlainBands();
        return;
      }
      try {
        ensureOverviewPlantsTinter();
      } catch (e) {
        obs.error(e, { kind: 'worldgen.overview-plants' });
      }
      if (overviewPlantsTinter) {
        overviewInland.reuploadTintedBands();
      }
    },
    onInit(init: RenderInit) {
      mounted.clear();
      sceneryGate.onInit(init);
      const flags = Array.isArray(init.flags) ? init.flags : [];
      wantsOverviewEarly = flags.some((f) => EARLY_OVERVIEW_FLAGS.has(f));
      bootTile.onInit(flags);
      ringBiosphere.setFlags(flags);
      craftEnabled = Boolean(opts.craftLookahead) || flags.includes(CRAFT_FLAG);
      if (!craftEnabled) {
        craftTelemetry = null;
        craftPrefetch?.reset(pool);
      }
      if (init.worldgen.length === 0) {
        ringBiosphere.sync();
        return;
      }
      craftPrefetch?.reset(pool);
      overviewInland.stopOverview();
      waterfalls.stop(false);
      workers = init.worldgen.length;
      pool = makePool(init.worldgen);
      bootTile.onPoolReady();
      if (spec) setRing(spec);
    },
    onRing(s: RingSpec) {
      setRing(s);
    },
    onView(view: ViewState) {
      bootTile.onView(view, spec, key);
    },
    onStop() {
      if (wgKickTimer !== null) clearTimeout(wgKickTimer);
      wgKickTimer = null;
      wgWaiting.clear();
      craftPrefetch?.reset(pool);
      overviewInland.stopOverview();
      waterfalls.stop(false);
      bootTile.onStop();
    },
    onPasses(passes: readonly RenderPass[]) {
      // Deferred batches can reorder passes. Only a strict identity superset is a mount;
      // replacements, removals and explicit reattachments get the full recovery replay.
      const next = new Set(passes);
      const incremental =
        mounted.size > 0 && next.size > mounted.size && [...mounted].every((p) => next.has(p));
      const added = incremental ? passes.filter((p) => !mounted.has(p)) : passes;
      const hadWater = waterTakers.length > 0;
      sceneryGate.onPasses(added);
      overviewTakers = [];
      waterTakers = [];
      waterfallsTakers = [];
      const rapidsTargets: RapidsTuningTarget[] = [];
      const preloadTakers: TilePreloadTaker[] = [];
      let nextHasTerrain = false;
      let sharedTerrainSource: TerrainTileSourceLike | null = null;
      if (!incremental || added.some(takesWaterTiles)) waterTiles.clear();
      for (const p of passes) {
        if (takesWaterTiles(p)) waterTakers.push(p);
        if (takesOverview(p)) overviewTakers.push(p);
        if (takesWaterfalls(p)) waterfallsTakers.push(p);
        if (takesRapidsTuning(p)) rapidsTargets.push(p);
        if (takesPool(p)) nextHasTerrain = true;
        if (takesPreloadTile(p)) preloadTakers.push(p);
        if (sharedTerrainSource === null) sharedTerrainSource = resolveTerrainTileSource(p);
      }
      if (waterfallsTakers.length === 0) waterfalls.cancelJobs();
      bootTile.onPasses(nextHasTerrain, preloadTakers);
      ringBiosphere.setPasses(passes);
      ringBiosphere.sync(added);
      for (const wt of added.filter(takesWaterTiles))
        safePassInvoke(
          () => wt.setFarFade?.(WATER_SUPPRESS_FLAT_BEFORE_M, WATER_FAR_FADE_END_M),
          'render.water.farFade',
        );
      const hasResidentTerrainSampler = passes.some(providesResidentHeight);
      const ground: GroundSamplerTaker[] = [];
      const height: HeightSamplerTaker[] = [];
      const hasWater = waterTakers.length > 0;
      const samplersPending = groundTakers.length > 0 || heightTakers.length > 0;
      for (const p of passes) {
        const fresh = !incremental || !mounted.has(p);
        if ((fresh || hadWater !== hasWater) && suppressesFlatWater(p))
          p.setSuppressFlatWaterBeforeM(hasWater ? WATER_SUPPRESS_FLAT_BEFORE_M : 0);
        if ((fresh || sharedTerrainSource !== terrainSource) && takesGroundCoverTerrainSource(p))
          safePassInvoke(
            () => p.setTerrainSource(sharedTerrainSource),
            'render.groundcover.terrainSource',
          );
        if (fresh && takesPool(p)) p.setJobPool(pool);
        // Pending samplers still need the full list when lazy worldgen lands.
        if (!fresh && !samplersPending) continue;
        // Preserve TerrainPass.sampleResidentHeight on HeroLandmarksPass (#3205) when mounted;
        // wire all other terrain-grounded passes (38+ live passes) to real @arcward/worldgen terrain.
        if (takesGroundSampler(p) && !(hasResidentTerrainSampler && p.name === 'hero-landmarks'))
          ground.push(p);
        if (takesHeightSampler(p)) height.push(p);
      }
      terrainSource = sharedTerrainSource;
      mounted = next;
      // Samplers go to passes only once worldgen can answer (#6538); until then passes keep
      // their own stand-in ground, exactly as before their first `onPasses`.
      groundTakers = ground;
      heightTakers = height;
      if (wgSource.now()) wireSamplers();
      else if (ground.length > 0 || height.length > 0) startWorldgenLoad();
      else if (!wgKickScheduled) {
        // Nothing needs worldgen yet: fetch it a tick after the first pass list, off Frame 1.
        wgKickScheduled = true;
        wgKickTimer = setTimeout(() => {
          wgKickTimer = null;
          startWorldgenLoad();
        }, 0);
      }
      const newWaterfalls = added.filter(takesWaterfalls);
      const newRapids = added.filter(takesRapidsTuning);
      for (const wf of waterfallsTakers) {
        const targets = newWaterfalls.some((p) => p === wf) ? rapidsTargets : newRapids;
        for (const rt of targets)
          safePassInvoke(() => wf.connectWaterPass?.(rt), 'render.waterfalls.connect');
      }
      if (newWaterfalls.length > 0 && spec) waterfalls.replayToTakers(spec, newWaterfalls);
      // Live updates still fan out to all takers; only new ones need the backlog.
      if (overviewTakers.length === 0) {
        if (overviewInland.hasRequestedOverview()) overviewInland.stopOverview();
        return;
      }
      overviewInland.reuploadTintedBands(added.filter(takesOverview));
      if (spec && key) overviewInland.requestOverview(spec, key);
      bootTile.flushInlandIfNoTerrain();
    },
  };
}
