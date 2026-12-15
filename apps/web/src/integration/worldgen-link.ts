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
//   It is asked for only once a pass that takes it exists, so a page without the sky
//   spends no worldgen time on it.
// - Inland water on the arch (decision 2026-12-08-overview-inland-water; perf fix #394):
//   once the bands are in, every province's river network is asked for at a priority below
//   every tile, four at a time, ordered lazily in O(1) outward from `getFocusS()` (avoiding
//   `ringContext()` calibration and a 46,746-element order array). Completed packed buffers
//   are folded straight into the overview grids via zero-copy `addPackedNetworkToOverview`
//   under a per-slice time budget (`INLAND_WATER_SLICE_BUDGET_MS`), and only bands intersecting
//   the dirty row bounds are re-uploaded at most every `INLAND_WATER_FLUSH_MS`.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type OverviewData,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderPass,
  type RingKey,
  type RingSpec,
  type TileData,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { type RenderWorkerHooks, renderGroves } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
// Type-only: every worldgen runtime value comes from `worldgen-lazy.ts` (#6538).
import type { GroveOverviewPatch, OverviewInlandWater, RingContext } from '@arcward/worldgen';
import {
  CraftPrefetchController,
  type CraftPrefetchRequest,
  type CraftPrefetchStats,
  computePredictiveFocusS,
} from '../craft/lookahead.ts';
import type { OverviewPlantsTinter } from '../overview-plants/tinter.ts';
import {
  applyArchGrovePatches,
  diffArchGrovePatches,
  indexArchGrovePatches,
} from '../seed-carrying/arch-groves.ts';
import { createLowQualitySceneryGate } from '../skeleton/scenery-defaults.ts';
import { createOpfsWorldgenCache, type OpfsWorldgenCache } from './opfs-tile-cache.ts';
import { createRingBiosphereSync } from './ring-biosphere.ts';
import {
  createWorldgenHeightSampler,
  type WorldgenHeightSampler,
} from './worldgen-height-sampler.ts';
import {
  lazyRenderWorldgen,
  type RenderWorldgen,
  renderOverviewRows,
  renderOverviewSize,
  type WorldgenSource,
} from './worldgen-lazy.ts';

export {
  createWorldgenHeightSampler,
  type WorldgenHeightSampler,
  type WorldgenHeightSamplerHandle,
} from './worldgen-height-sampler.ts';

/** Jobs each worldgen worker may hold at once (as in the terrain workbench). */
export const MAX_IN_FLIGHT_PER_WORKER = 2;
/** Overview bands run before any tile: the arch is the first thing a player looks at. */
export const OVERVIEW_PRIORITY = -1e9;
/** River networks for the arch's inland water run after every tile. */
export const INLAND_WATER_PRIORITY = 1e15;
/** Network jobs for the arch kept in the pool at once, so tiles are never queued behind many. */
export const INLAND_WATER_IN_FLIGHT = 4;
/** Least time between uploads of bands that inland water changed. */
export const INLAND_WATER_FLUSH_MS = 2000;
/** Render-worker CPU slice cap (ms) when draining bursts of arrived packed water networks. */
export const INLAND_WATER_SLICE_BUDGET_MS = 0.5;
/** Maximum completed rings retained in the render-worker overview LRU cache (#266). */
export const OVERVIEW_CACHE_MAX_RINGS = 2;
/** Maximum retries submitted for an individual rejected overview row band (#266). */
export const OVERVIEW_BAND_MAX_RETRIES = 1;

/** Default distance (m) before which TerrainPass suppresses M1 flat water when WaterPass is active. */
export const WATER_SUPPRESS_FLAT_BEFORE_M = 14_000;
/** Matching WaterPass far-fade end (m), aligned with terrain.wgsl's `suppressBefore * 1.15` crossfade (#1068). */
export const WATER_FAR_FADE_END_M = Math.round(WATER_SUPPRESS_FLAT_BEFORE_M * 1.15);
/**
 * Maximum terrain LOD level forwarded to WaterPass (`level 6` = 4096 m edge, covering the full
 * 14..16.1 km water far-fade range without missing level 5/6 coastal tiles inside the horizon).
 */
export const WATER_MAX_TILE_LEVEL = 6;
/** Bounded capacity for quadtree water-coverage tracking during long exploration sessions. */
export const WATER_COVERED_MAX = 4096;
/** Conservative floor on WaterPass's GPU tile cache capacity (low tier = 96 slots) so a wet tile
 * is never assumed to remain resident in VRAM after >= 96 newer wet tile uploads.
 */
export const WATER_CACHE_MIN_SLOTS = 96;
const DRY_WATER_SEQ = -1;

/** Priority for nearby province `genWaterNetwork` jobs feeding `WaterfallsPass` (#752). */
export const WATERFALLS_NETWORK_PRIORITY = 100;
/** Max concurrent nearby province `genWaterNetwork` jobs for `WaterfallsPass`. */
export const WATERFALLS_IN_FLIGHT = 4;
/** Nearest provinces around camera focus column streamed to `WaterfallsPass` (7 cols x 6 rows). */
export const WATERFALLS_PROVINCE_WINDOW = 42;
/** Max province feature entries retained in `WaterfallsPass` before LRU eviction. */
export const WATERFALLS_MAX_PROVINCES = 64;

// D8 flow directions matching `packages/worldgen/src/water/network/tree.ts` (`DOWN_DI`, `DOWN_DJ`).
const WATERFALL_DOWN_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const WATERFALL_DOWN_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const WATERFALL_PACKED_HEADER_BYTES = 64;
const WATERFALL_FEATURE_COUNT_OFFSET = 44;
const WATERFALL_PROVINCE_ID_OFFSET = 4;
const WATERFALL_KIND_RIM_CASCADE = 3;
const WATERFALL_KIND_DRY_CASCADE = 4;

interface CachedWaterfallFeature {
  readonly kind: number;
  readonly cell: number;
  readonly sRelM: number;
  readonly uRelM: number;
  readonly dropM: number;
  readonly dischargeM3s: number;
  readonly lipH: number | null;
  readonly flowDirS: number;
  readonly flowDirU: number;
  readonly hasFlowDir: boolean;
}

interface CachedWaterfallProvince {
  readonly provinceId: number;
  readonly originS: number;
  readonly originU: number;
  readonly cellM: number;
  readonly features: readonly CachedWaterfallFeature[];
}

interface CachedOverview {
  readonly width: number;
  readonly height: number;
  readonly bands: OverviewData[];
  inland: OverviewInlandWater | null;
  inlandComplete: boolean;
}

/** What the link needs from a job pool; JobPool<GenJob, GenResult> fits. */
export interface GenPool {
  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> };
  reprioritise(id: number, priority: number): void;
  cancel(id: number): void;
  broadcast(msg: GenBroadcast): void;
}

interface JobPoolTaker {
  setJobPool(pool: GenPool | null): void;
}
/** One RGB texel patch forwarded to overview takers via `patchOverview` (#5202). */
export interface OverviewTexelPatch {
  readonly x: number;
  readonly y: number;
  readonly rgb: readonly [number, number, number];
}

interface OverviewTaker {
  uploadOverview(data: OverviewData): void;
  patchOverview?(patches: readonly OverviewTexelPatch[]): boolean;
}
interface WaterTileTaker {
  upsertTile(tile: TileData): boolean;
  removeTile?(key: { level: number; ts: number; tu: number }): boolean;
  setFarFade?(startM: number, endM: number): void;
}
interface FlatWaterSuppressor {
  setSuppressFlatWaterBeforeM(distanceM: number): void;
}
interface TerrainTileSourceLike {
  readonly heightView: unknown;
  readonly slopeView: unknown;
  readonly materialView: unknown;
  lookupSlot(key: { level: number; ts: number; tu: number }, ringKey: RingKey): unknown;
}
interface TerrainTileSourceProvider {
  readonly terrainTileSource?: TerrainTileSourceLike | null;
  getTerrainTileSource?(): TerrainTileSourceLike | null;
}
interface GroundCoverTerrainSourceTaker {
  setTerrainSource(source: TerrainTileSourceLike | null): void;
}
interface GroundSamplerTaker {
  setGroundSampler(sampler: WorldgenHeightSampler): void;
}
interface HeightSamplerTaker {
  setHeightSampler(sampler: WorldgenHeightSampler): void;
}
interface RapidsTuningTarget {
  setRapidsTuning(tuning: Record<string, unknown>): void;
}
interface WaterfallsFeatureTaker {
  upsertProvinceFeatures(opts: {
    readonly provinceId: number;
    readonly originS: number;
    readonly originU: number;
    readonly ringCircumferenceM: number;
    readonly halfWidthM: number;
    readonly cellM?: number;
    readonly features: readonly CachedWaterfallFeature[];
    readonly resolveLipH?: (
      ts0: number,
      s: number,
      u: number,
      feat: CachedWaterfallFeature,
    ) => number;
    readonly resolveFlowDir?: (
      ts0: number,
      s: number,
      u: number,
      feat: CachedWaterfallFeature,
    ) => readonly [number, number];
  }): number;
  removeProvinceFeatures?(provinceId: number): boolean;
  clearFeatures?(): void;
  connectWaterPass?(waterPass: RapidsTuningTarget | null): void;
}
const safePassInvoke = (fn: () => void, kind: string): void => {
  try {
    fn();
  } catch (err) {
    obs.error(err, { kind });
  }
};
const takesPool = (p: RenderPass): p is RenderPass & JobPoolTaker =>
  typeof (p as Partial<JobPoolTaker>).setJobPool === 'function';
const EARLY_OVERVIEW_FLAGS = new Set(['atmo-hifi', 'render-sky', 'render-hifi', 'overview-skirt']);
const takesOverview = (p: RenderPass): p is RenderPass & OverviewTaker =>
  typeof (p as Partial<OverviewTaker>).uploadOverview === 'function';
const takesWaterTiles = (p: RenderPass): p is RenderPass & WaterTileTaker =>
  typeof (p as Partial<WaterTileTaker>).upsertTile === 'function';
const suppressesFlatWater = (p: RenderPass): p is RenderPass & FlatWaterSuppressor =>
  typeof (p as Partial<FlatWaterSuppressor>).setSuppressFlatWaterBeforeM === 'function';
const takesRapidsTuning = (p: RenderPass): p is RenderPass & RapidsTuningTarget =>
  typeof (p as Partial<RapidsTuningTarget>).setRapidsTuning === 'function';
const takesWaterfalls = (p: RenderPass): p is RenderPass & WaterfallsFeatureTaker =>
  typeof (p as Partial<WaterfallsFeatureTaker>).upsertProvinceFeatures === 'function';
const isTerrainTileSource = (v: unknown): v is TerrainTileSourceLike =>
  v !== null &&
  typeof v === 'object' &&
  'heightView' in v &&
  'slopeView' in v &&
  'materialView' in v &&
  typeof (v as Partial<TerrainTileSourceLike>).lookupSlot === 'function';
const resolveTerrainTileSource = (p: RenderPass): TerrainTileSourceLike | null => {
  const prov = p as Partial<TerrainTileSourceProvider>;
  const candidate =
    typeof prov.getTerrainTileSource === 'function'
      ? prov.getTerrainTileSource()
      : prov.terrainTileSource;
  return isTerrainTileSource(candidate) ? candidate : null;
};
const takesGroundCoverTerrainSource = (
  p: RenderPass,
): p is RenderPass & GroundCoverTerrainSourceTaker =>
  typeof (p as Partial<GroundCoverTerrainSourceTaker>).setTerrainSource === 'function';
const takesGroundSampler = (p: RenderPass): p is RenderPass & GroundSamplerTaker =>
  typeof (p as Partial<GroundSamplerTaker>).setGroundSampler === 'function';
const takesHeightSampler = (p: RenderPass): p is RenderPass & HeightSamplerTaker =>
  typeof (p as Partial<HeightSamplerTaker>).setHeightSampler === 'function';
const providesResidentHeight = (p: RenderPass): boolean =>
  p.name === 'terrain' &&
  typeof (p as { sampleResidentHeight?: unknown }).sampleResidentHeight === 'function';

function extractPackedWaterfallProvince(
  unpackNetwork: RenderWorldgen['unpackNetwork'],
  buf: ArrayBuffer,
  fallbackProvinceId: number,
): CachedWaterfallProvince | null {
  if (buf.byteLength < WATERFALL_PACKED_HEADER_BYTES) return null;
  const view = new DataView(buf);
  const featureCount = view.getUint32(WATERFALL_FEATURE_COUNT_OFFSET, true);
  if (featureCount === 0) {
    return {
      provinceId: view.getUint32(WATERFALL_PROVINCE_ID_OFFSET, true),
      originS: 0,
      originU: 0,
      cellM: 0,
      features: [],
    };
  }
  const net = unpackNetwork(buf);
  const n = net.nx * net.ny;
  const features: CachedWaterfallFeature[] = new Array(net.features.length);
  for (let i = 0; i < net.features.length; i++) {
    const f = net.features[i];
    if (!f) continue;
    const c = f.cell;
    let lipH: number | null = null;
    let flowDirS = 0;
    let flowDirU = 0;
    let hasFlowDir = false;
    if (c >= 0 && c < n) {
      const dir = net.down[c] ?? 255;
      let downCell = -1;
      if (dir < 8) {
        const di = WATERFALL_DOWN_DI[dir] as number;
        const dj = WATERFALL_DOWN_DJ[dir] as number;
        flowDirS = di;
        flowDirU = dj;
        hasFlowDir = true;
        const cx = (c % net.nx) + di;
        const cy = Math.floor(c / net.nx) + dj;
        if (cx >= 0 && cx < net.nx && cy >= 0 && cy < net.ny) {
          downCell = cy * net.nx + cx;
        }
      }
      const isRim = f.kind === WATERFALL_KIND_RIM_CASCADE || f.kind === WATERFALL_KIND_DRY_CASCADE;
      const groundH = net.groundM[c] as number;
      if (isRim) {
        if (Number.isFinite(groundH)) lipH = groundH + f.dropM;
      } else {
        const downLevel = downCell >= 0 ? (net.levelM[downCell] as number) : Number.NaN;
        const cellLevel = net.levelM[c] as number;
        const footH = Number.isFinite(downLevel)
          ? downLevel
          : Number.isFinite(cellLevel)
            ? cellLevel
            : groundH;
        if (Number.isFinite(footH)) lipH = footH + f.dropM;
      }
    }
    features[i] = {
      kind: f.kind,
      cell: f.cell,
      sRelM: f.sRelM,
      uRelM: f.uRelM,
      dropM: f.dropM,
      dischargeM3s: f.dischargeM3s,
      lipH,
      flowDirS,
      flowDirU,
      hasFlowDir,
    };
  }
  return {
    provinceId: Number.isFinite(net.provinceId) ? net.provinceId : fallbackProvinceId,
    originS: net.originS,
    originU: net.originU,
    cellM: net.cellM,
    features,
  };
}

function removeId(ids: number[], id: number): void {
  const idx = ids.indexOf(id);
  if (idx < 0) return;
  const last = ids.pop() as number;
  if (idx < ids.length) ids[idx] = last;
}

export interface WorldgenLink extends RenderWorkerHooks {
  /** The pool, once `init` has arrived with at least one worldgen port. */
  readonly pool: GenPool | null;
  /** Overview bands received for the current ring. */
  readonly overviewBands: number;
  /** Number of completed ring overviews currently held in the LRU cache. */
  readonly overviewCacheSize: number;
  /** Province networks added to the current ring's inland water, and how many there are. */
  readonly inlandWater: { added: number; total: number };
  /** Whether `?flags=overview-plants` biosphere tinting is active on overview uploads. */
  readonly overviewPlantsEnabled: boolean;
  /** Toggle `?flags=overview-plants` biosphere tinting on or off and refresh uploaded bands. */
  setOverviewPlantsEnabled(enabled: boolean): void;
  /** Whether `?flags=craft` velocity-predictive focus & corridor prefetch is active (#1101). */
  readonly craftLookaheadEnabled: boolean;
  /** Counters for worker-side craft forward-corridor prefetch (`#1101`). */
  readonly craftPrefetchStats: CraftPrefetchStats;
  /** Updates latest craft telemetry from render worker `setCraftState` messages (`#1101`). */
  setCraftLookaheadTelemetry(telemetry: CraftTelemetry | null): void;
  /** Synchronizes desired craft forward-corridor tile prefetch requests against the pool (`#1101`). */
  syncCraftPrefetch(requests: readonly CraftPrefetchRequest[]): number;
  /**
   * Patches individual overview RGB texels across every registered overview taker when every
   * taker supports `patchOverview` (#5202). Returns `true` only when all takers succeeded;
   * returns `false` when any taker lacks `patchOverview` or declines the patch so callers can
   * fall back to a full band upload.
   */
  patchOverview(patches: readonly OverviewTexelPatch[]): boolean;
}

export interface WorldgenLinkOptions {
  /** For tests: make the pool from the ports. */
  makePool?: (ports: MessagePort[]) => GenPool;
  /** Returns the current camera `s` coordinate (metres) to seed nearest-first arch fill order. */
  getFocusS?: () => number;
  /** Start with `?flags=overview-plants` enabled (default false: zero overhead). */
  overviewPlants?: boolean;
  /** For tests: inject a custom `OverviewPlantsTinter` factory. */
  createOverviewPlantsTinter?: () => OverviewPlantsTinter;
  /** Start with `?flags=craft` look-ahead enabled (or enable via `init.flags`). */
  craftLookahead?: boolean;
  /** Optional dynamic craft telemetry accessor (`#1101`). */
  getCraftTelemetry?: () => CraftTelemetry | null;
  /** Optional persistent OPFS overview/tile cache (`null` disables OPFS; defaults to auto-detect). */
  opfsCache?: OpfsWorldgenCache | null;
  /** For tests: where worldgen comes from (default: the shared lazy import, #6538). */
  worldgen?: WorldgenSource;
}

function defaultOpfsCache(): OpfsWorldgenCache | null {
  try {
    const storage = globalThis.navigator?.storage as { getDirectory?: unknown } | undefined;
    if (typeof storage?.getDirectory === 'function') return createOpfsWorldgenCache();
  } catch {
    // Ignore restricted navigator.storage access.
  }
  return null;
}
const ZERO_CRAFT_PREFETCH_STATS: CraftPrefetchStats = {
  submitted: 0,
  completed: 0,
  cancelled: 0,
  inFlight: 0,
};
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
  const tintedOverviewBands = new WeakMap<OverviewData, OverviewData>();
  let craftEnabled = Boolean(opts.craftLookahead);
  let craftTelemetry: CraftTelemetry | null = null;
  let craftPrefetch: CraftPrefetchController | null = null;
  let pool: GenPool | null = null;
  let workers = 0;
  let spec: RingSpec | null = null;
  let key: RingKey | null = null;
  let bands: OverviewData[] = [];
  /** The ring the current overview jobs (or bands) are for. */
  let requested: RingKey | null = null;
  /** Bumped whenever active overview band jobs are cancelled or restarted. */
  let overviewGen = 0;
  let pending: number[] = [];
  const overviewCache = new Map<RingKey, CachedOverview>();
  // Worldgen arrives lazily (#6538): `withWorldgen` runs work now or once it lands (starting
  // the load on first need, or a tick after the first pass list), each queued fn at most once.
  const wgSource = opts.worldgen ?? lazyRenderWorldgen;
  const wgWaiting = new Set<(wg: RenderWorldgen) => void>();
  let wgLoading = false;
  let wgKickScheduled = false;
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
  let passesObserved = false;
  let waterTakers: WaterTileTaker[] = [];
  let waterfallsTakers: WaterfallsFeatureTaker[] = [];
  const heightSampler = createWorldgenHeightSampler(wgSource);
  const waterCovered = new Map<string, number>();
  const waterResident = new Set<string>();
  let wetUploadSeq = 0;
  let hookedPool: GenPool | null = null;
  let restorePoolSubmit: (() => void) | null = null;

  const waterfallsLoaded = new Map<number, CachedWaterfallProvince>();
  const waterfallsPending = new Map<number, number>();
  let waterfallsQueue: number[] = [];
  let waterfallsFocusCol = -1;
  let waterfallsGen = 0;

  const waterKeyStr = (level: number, ts: number, tu: number): string => `${level}:${ts}:${tu}`;

  const isWaterCoveredFresh = (kStr: string): boolean => {
    const seq = waterCovered.get(kStr);
    if (seq === undefined) return false;
    if (seq === DRY_WATER_SEQ) return true;
    return wetUploadSeq - seq < WATER_CACHE_MIN_SLOTS;
  };

  const markWaterCovered = (kStr: string, seq: number): void => {
    waterCovered.delete(kStr);
    waterCovered.set(kStr, seq);
    while (waterCovered.size > WATER_COVERED_MAX) {
      const oldest = waterCovered.keys().next().value;
      if (oldest === undefined) break;
      waterCovered.delete(oldest);
      waterResident.delete(oldest);
    }
  };

  const markWaterResident = (kStr: string): void => {
    waterResident.delete(kStr);
    waterResident.add(kStr);
    while (waterResident.size > WATER_COVERED_MAX) {
      const oldest = waterResident.values().next().value;
      if (oldest === undefined) break;
      waterResident.delete(oldest);
    }
  };

  const clearWaterTracking = (): void => {
    waterCovered.clear();
    waterResident.clear();
    wetUploadSeq = 0;
  };

  const pushWaterfallProvinceToTakers = (
    targetSpec: RingSpec,
    entry: CachedWaterfallProvince,
    takers: readonly WaterfallsFeatureTaker[],
  ): void => {
    if (entry.features.length === 0 || takers.length === 0) return;
    const opts = {
      provinceId: entry.provinceId,
      originS: entry.originS,
      originU: entry.originU,
      ringCircumferenceM: targetSpec.circumferenceM,
      halfWidthM: targetSpec.widthM * 0.5,
      cellM: entry.cellM,
      features: entry.features,
      resolveLipH: (_ts0: number, _s: number, _u: number, feat: CachedWaterfallFeature): number => {
        if (feat.lipH !== null && Number.isFinite(feat.lipH)) return feat.lipH;
        const isRim =
          feat.kind === WATERFALL_KIND_RIM_CASCADE || feat.kind === WATERFALL_KIND_DRY_CASCADE;
        return isRim ? 2600 + feat.dropM : Math.max(feat.dropM + 2, feat.dropM * 1.1);
      },
      resolveFlowDir: (
        _ts0: number,
        _s: number,
        u: number,
        feat: CachedWaterfallFeature,
      ): readonly [number, number] => {
        if (feat.hasFlowDir) return [feat.flowDirS, feat.flowDirU];
        const signU = u === 0 ? 1 : -Math.sign(u);
        return [0.85, signU * 0.52];
      },
    };
    for (const wf of takers) {
      try {
        wf.upsertProvinceFeatures(opts);
      } catch (err) {
        obs.error(err, { kind: 'render.waterfalls.upsert' });
      }
    }
  };

  const cacheWaterfallProvince = (targetSpec: RingSpec, entry: CachedWaterfallProvince): void => {
    waterfallsLoaded.delete(entry.provinceId);
    waterfallsLoaded.set(entry.provinceId, entry);
    pushWaterfallProvinceToTakers(targetSpec, entry, waterfallsTakers);
    while (waterfallsLoaded.size > WATERFALLS_MAX_PROVINCES) {
      const oldest = waterfallsLoaded.keys().next().value;
      if (oldest === undefined) break;
      waterfallsLoaded.delete(oldest);
      for (const wf of waterfallsTakers) {
        try {
          wf.removeProvinceFeatures?.(oldest);
        } catch (err) {
          obs.error(err, { kind: 'render.waterfalls.remove' });
        }
      }
    }
  };

  const cancelWaterfallsJobs = (): void => {
    waterfallsGen++;
    if (pool) {
      for (const id of waterfallsPending.values()) pool.cancel(id);
    }
    waterfallsPending.clear();
    waterfallsQueue = [];
    waterfallsFocusCol = -1;
  };

  const stopWaterfalls = (clearTakers: boolean): void => {
    cancelWaterfallsJobs();
    waterfallsLoaded.clear();
    if (clearTakers) {
      for (const wf of waterfallsTakers) {
        try {
          wf.clearFeatures?.();
        } catch (err) {
          obs.error(err, { kind: 'render.waterfalls.clear' });
        }
      }
    }
  };

  const pumpWaterfalls = (): void => {
    if (!pool || !spec || !key || waterfallsTakers.length === 0) return;
    const gen = waterfallsGen;
    const k = key;
    const activeSpec = spec;
    while (waterfallsPending.size < WATERFALLS_IN_FLIGHT && waterfallsQueue.length > 0) {
      const provinceId = waterfallsQueue.shift() as number;
      if (waterfallsLoaded.has(provinceId) || waterfallsPending.has(provinceId)) continue;
      const job: GenJob = { kind: 'genWaterNetwork', ringKey: k, provinceId };
      const { id, result } = pool.submit(job, WATERFALLS_NETWORK_PRIORITY);
      waterfallsPending.set(provinceId, id);
      result.then(
        (res) => {
          if (gen !== waterfallsGen || key !== k) return;
          waterfallsPending.delete(provinceId);
          if (res.kind !== 'waterNetwork') {
            obs.error(new Error(`unexpected genWaterNetwork result kind: ${res.kind}`), {
              kind: 'render.waterfalls.network',
            });
            pumpWaterfalls();
            return;
          }
          try {
            const wg = wgSource.now();
            const parsed = wg
              ? extractPackedWaterfallProvince(wg.unpackNetwork, res.data, provinceId)
              : null;
            if (parsed) cacheWaterfallProvince(activeSpec, parsed);
          } catch (err) {
            obs.error(err, { kind: 'render.waterfalls.unpack' });
          }
          // Share the already-generated province buffer with overview inland-water if active.
          if (inland && inlandKey === k && !inland.added.has(provinceId)) {
            inlandQueue.push(res.data);
            inlandDrainTimer ??= setTimeout(drainInland, 0);
          }
          pumpWaterfalls();
        },
        (err) => {
          if (gen !== waterfallsGen) return;
          waterfallsPending.delete(provinceId);
          obs.error(err, { kind: 'render.waterfalls.network' });
          pumpWaterfalls();
        },
      );
    }
  };

  const resolveFocusS = (targetSpec: RingSpec): number => {
    const rawFocusS = getFocusS ? getFocusS() : 0;
    const baseS = Number.isFinite(rawFocusS) ? rawFocusS : 0;
    if (!craftEnabled) return baseS;
    const telemetry = craftTelemetry ?? getCraftTelemetry?.() ?? null;
    return computePredictiveFocusS(baseS, telemetry, targetSpec.circumferenceM, craftEnabled);
  };

  const syncWaterfallsFocus = (): void => {
    if (!pool || !spec || !key || waterfallsTakers.length === 0) return;
    const wg = wgSource.now();
    if (!wg) {
      withWorldgen(syncWaterfallsFocus);
      return;
    }
    const focusS = resolveFocusS(spec);
    const startCol = wg.overviewStartColumn(spec, focusS);
    if (startCol === waterfallsFocusCol) return;
    waterfallsFocusCol = startCol;
    const total = wg.overviewProvinceCount(spec);
    const windowCount = Math.min(total, WATERFALLS_PROVINCE_WINDOW);
    const nextQueue: number[] = [];
    for (let i = 0; i < windowCount; i++) {
      const provinceId = wg.overviewProvinceAt(spec, startCol, i);
      const existing = waterfallsLoaded.get(provinceId);
      if (existing) {
        // Refresh LRU position so currently nearby provinces stay resident.
        waterfallsLoaded.delete(provinceId);
        waterfallsLoaded.set(provinceId, existing);
        continue;
      }
      if (!waterfallsPending.has(provinceId)) {
        nextQueue.push(provinceId);
      }
    }
    waterfallsQueue = nextQueue;
    pumpWaterfalls();
  };

  const coveredChildrenMinSeq = (level: number, ts: number, tu: number): number | null => {
    if (level <= 0) return null;
    const cl = level - 1;
    const cs = ts * 2;
    const cu = tu * 2;
    let minWetSeq = Number.POSITIVE_INFINITY;
    const keys = [
      waterKeyStr(cl, cs, cu),
      waterKeyStr(cl, cs + 1, cu),
      waterKeyStr(cl, cs, cu + 1),
      waterKeyStr(cl, cs + 1, cu + 1),
    ];
    for (const ck of keys) {
      if (!isWaterCoveredFresh(ck)) return null;
      const seq = waterCovered.get(ck) as number;
      if (seq !== DRY_WATER_SEQ && seq < minWetSeq) minWetSeq = seq;
    }
    return Number.isFinite(minWetSeq) ? minWetSeq : DRY_WATER_SEQ;
  };

  const hasAllChildrenCovered = (level: number, ts: number, tu: number): boolean =>
    coveredChildrenMinSeq(level, ts, tu) !== null;

  const pruneCoveredWaterAncestors = (level: number, ts: number, tu: number): void => {
    let curLevel = level;
    let curTs = ts;
    let curTu = tu;
    while (curLevel < WATER_MAX_TILE_LEVEL) {
      const pLevel = curLevel + 1;
      const pTs = Math.floor(curTs / 2);
      const pTu = Math.floor(curTu / 2);
      const parentSeq = coveredChildrenMinSeq(pLevel, pTs, pTu);
      if (parentSeq === null) break;
      const pKey = waterKeyStr(pLevel, pTs, pTu);
      markWaterCovered(pKey, parentSeq);
      if (waterResident.delete(pKey)) {
        const parentTileKey = { level: pLevel, ts: pTs, tu: pTu };
        for (const wt of waterTakers) {
          try {
            wt.removeTile?.(parentTileKey);
          } catch (err) {
            obs.error(err, { kind: 'render.water.remove' });
          }
        }
      }
      curLevel = pLevel;
      curTs = pTs;
      curTu = pTu;
    }
  };
  let inland: OverviewInlandWater | null = null;
  let inlandComplete = false;
  let inlandSpec: RingSpec | null = null;
  let inlandKey: RingKey | null = null;
  let inlandStartCol = 0;
  let inlandTotal = 0;
  let inlandNext = 0;
  let inlandPending: number[] = [];
  let inlandQueue: ArrayBuffer[] = [];
  let inlandDrainTimer: ReturnType<typeof setTimeout> | null = null;
  let inlandDirtyR0 = Number.POSITIVE_INFINITY;
  let inlandDirtyR1 = -1;
  let inlandTimer: ReturnType<typeof setTimeout> | null = null;
  let inlandT0 = 0;
  /** Bumped on every start and stop, so answers for an older run are dropped. */
  let inlandGen = 0;
  const dirtyWindow: [number, number] = [0, 0];
  let bootInitMs = 0;
  let bootOverviewEmitted = false;
  let bootTerrainEmitted = false;

  const emitBootOverviewReady = (
    overviewMs: number,
    width: number,
    height: number,
    bandCount: number,
    cached: boolean,
  ): void => {
    if (bootOverviewEmitted) return;
    bootOverviewEmitted = true;
    obs.event('boot.overview_ready_ms', {
      ms: Math.round(performance.now()),
      overviewMs: Math.round(overviewMs),
      width,
      height,
      bands: bandCount,
      cached,
    });
  };

  const detachTileHooks = (): void => {
    restorePoolSubmit?.();
    restorePoolSubmit = null;
    hookedPool = null;
  };

  const syncTileHooks = (): void => {
    const target = pool;
    const needed =
      !bootTerrainEmitted ||
      waterTakers.length > 0 ||
      waterfallsTakers.length > 0 ||
      (craftEnabled && craftPrefetch !== null);
    if (!target || !needed) {
      detachTileHooks();
      return;
    }
    if (hookedPool === target) return;
    detachTileHooks();
    const hasOwnSubmit = Object.hasOwn(target, 'submit');
    const origSubmit = target.submit;
    const restore = (): void => {
      if (hasOwnSubmit) {
        target.submit = origSubmit;
      } else {
        delete (target as Partial<GenPool>).submit;
      }
    };
    hookedPool = target;
    restorePoolSubmit = restore;
    target.submit = (job, priority) => {
      const handle = origSubmit.call(target, job, priority);
      if (
        job.kind === 'genTile' &&
        (!bootTerrainEmitted ||
          waterTakers.length > 0 ||
          waterfallsTakers.length > 0 ||
          (craftEnabled && craftPrefetch !== null))
      ) {
        const level = job.key.level;
        handle.result.then(
          (res) => {
            if (res.kind !== 'tile') return;
            if (!bootTerrainEmitted) {
              bootTerrainEmitted = true;
              if (
                waterTakers.length === 0 &&
                waterfallsTakers.length === 0 &&
                (!craftEnabled || craftPrefetch === null)
              ) {
                detachTileHooks();
              }
              const nowMs = performance.now();
              obs.event('boot.terrain_ready_ms', {
                ms: Math.round(nowMs),
                sinceInitMs: Math.round(nowMs - bootInitMs),
                level,
              });
            }
            if (craftEnabled && res.data) {
              craftPrefetch?.markResident(res.data.ringKey, res.data.key);
            }
            if (waterfallsTakers.length > 0) syncWaterfallsFocus();
            const tile = res.data;
            if (
              waterTakers.length > 0 &&
              tile &&
              tile.key.level >= 0 &&
              tile.key.level <= WATER_MAX_TILE_LEVEL &&
              (key === null || tile.ringKey === key)
            ) {
              const { level: tl, ts, tu } = tile.key;
              const kStr = waterKeyStr(tl, ts, tu);
              if (!tile.waterSurface) {
                markWaterCovered(kStr, DRY_WATER_SEQ);
                pruneCoveredWaterAncestors(tl, ts, tu);
              } else if (!hasAllChildrenCovered(tl, ts, tu)) {
                let anyUploaded = false;
                for (const wt of waterTakers) {
                  try {
                    if (wt.upsertTile(tile)) anyUploaded = true;
                  } catch (err) {
                    obs.error(err, { kind: 'render.water.upsert' });
                  }
                }
                if (anyUploaded) {
                  wetUploadSeq++;
                  markWaterCovered(kStr, wetUploadSeq);
                  markWaterResident(kStr);
                  pruneCoveredWaterAncestors(tl, ts, tu);
                }
              }
            }
          },
          () => {
            // Caller handles tile job rejection; do not report a duplicate unhandled rejection.
          },
        );
      }
      return handle;
    };
  };

  const touchCache = (k: RingKey, entry: CachedOverview): void => {
    overviewCache.delete(k);
    overviewCache.set(k, entry);
    while (overviewCache.size > OVERVIEW_CACHE_MAX_RINGS) {
      const oldest = overviewCache.keys().next().value;
      if (oldest === undefined) break;
      overviewCache.delete(oldest);
    }
  };

  // Planted groves on the arch (#5133, decision 2026-12-11-groves-mark-the-arch). Each band's
  // currently applied grove texels (including `before` RGB) are tracked so grove updates patch
  // only the changed/removed texels via `safePatchOverview` (#5202, #5279) instead of rebuilding
  // and re-uploading whole bands; falls back to full-band upload only when a taker declines.
  const grovePatchesByBand = new WeakMap<OverviewData, Map<number, GroveOverviewPatch>>();
  let groveCtx: RingContext | null = null;
  let groveCtxKey: RingKey | null = null;
  const archGroves = (band: OverviewData): OverviewData => {
    if (!spec || !key || band.ringKey !== key) return band;
    const plantings = renderGroves.plantings(key);
    if (plantings.length === 0) {
      grovePatchesByBand.delete(band);
      return band;
    }
    const wg = wgSource.now();
    if (!wg) {
      // Upload the plain band now; groves are patched in once worldgen lands (#6538).
      withWorldgen(syncGroves);
      return band;
    }
    try {
      if (groveCtxKey !== key || !groveCtx) {
        groveCtx = wg.ringContext(spec);
        groveCtxKey = key;
      }
      const patches = wg.groveOverviewPatches(groveCtx, band, plantings, renderGroves.timeS(key));
      const indexed = indexArchGrovePatches(band.width, patches);
      if (indexed) grovePatchesByBand.set(band, indexed);
      else grovePatchesByBand.delete(band);
      return applyArchGrovePatches(band, patches);
    } catch (e) {
      obs.error(e, { kind: 'worldgen.overview-groves' });
      return band;
    }
  };
  const syncGroves = (): void => {
    if (!key || overviewTakers.length === 0 || !spec || bands.length === 0) return;
    const plantings = renderGroves.plantings(key);
    const timeS = renderGroves.timeS(key);
    const wg = wgSource.now();
    if (!wg) {
      withWorldgen(syncGroves);
      return;
    }
    try {
      if (plantings.length > 0 && (groveCtxKey !== key || !groveCtx)) {
        groveCtx = wg.ringContext(spec);
        groveCtxKey = key;
      }
      const deltaPatches: OverviewTexelPatch[] = [];
      const changedBands: {
        shown: OverviewData;
        nextPatches: readonly GroveOverviewPatch[];
        nextMap: Map<number, GroveOverviewPatch> | null;
      }[] = [];
      for (const b of bands) {
        const shown = (overviewPlantsEnabled && tintedOverviewBands.get(b)) || b;
        if (shown.ringKey !== key) continue;
        const prev = grovePatchesByBand.get(shown);
        const nextPatches =
          plantings.length > 0 && groveCtx
            ? wg.groveOverviewPatches(groveCtx, shown, plantings, timeS)
            : [];
        const { delta, nextMap } = diffArchGrovePatches(shown.width, prev, nextPatches);
        if (delta.length === 0) continue;
        for (let i = 0; i < delta.length; i++) {
          const p = delta[i];
          if (p) deltaPatches.push(p);
        }
        changedBands.push({ shown, nextPatches, nextMap });
      }
      if (deltaPatches.length === 0) return;
      if (safePatchOverview(deltaPatches)) {
        for (const entry of changedBands) {
          if (entry.nextMap) grovePatchesByBand.set(entry.shown, entry.nextMap);
          else grovePatchesByBand.delete(entry.shown);
        }
        return;
      }
      for (const entry of changedBands) {
        if (entry.nextMap) grovePatchesByBand.set(entry.shown, entry.nextMap);
        else grovePatchesByBand.delete(entry.shown);
        uploadRaw(applyArchGrovePatches(entry.shown, entry.nextPatches));
      }
    } catch (e) {
      obs.error(e, { kind: 'worldgen.overview-groves' });
    }
  };
  renderGroves.subscribe((change) => {
    if (change.ringKey === key) syncGroves();
  });

  const safeUploadOverview = (band: OverviewData): void => uploadRaw(archGroves(band));

  const uploadRaw = (band: OverviewData): void => {
    for (const t of overviewTakers) {
      try {
        t.uploadOverview(band);
      } catch (e) {
        obs.error(e, { kind: 'worldgen.overview' });
      }
    }
  };

  const safePatchOverview = (patches: readonly OverviewTexelPatch[]): boolean => {
    if (overviewTakers.length === 0) return false;
    for (let i = 0; i < overviewTakers.length; i++) {
      if (typeof overviewTakers[i]?.patchOverview !== 'function') return false;
    }
    let allOk = true;
    for (let i = 0; i < overviewTakers.length; i++) {
      const t = overviewTakers[i];
      if (!t?.patchOverview) return false;
      try {
        if (!t.patchOverview(patches)) allOk = false;
      } catch (e) {
        allOk = false;
        obs.error(e, { kind: 'worldgen.overview-patch' });
      }
    }
    return allOk;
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
          for (const b of bands) uploadOverviewBand(b);
        }
        return created;
      })
      .catch((err: unknown) => {
        overviewPlantsTinterPromise = null;
        obs.error(err, { kind: 'worldgen.overview-plants' });
        return null;
      });
  };

  const uploadOverviewBand = (
    baseBand: OverviewData,
    dirtyRows?: readonly [number, number],
  ): void => {
    if (!overviewPlantsEnabled || !spec) {
      safeUploadOverview(baseBand);
      return;
    }
    try {
      ensureOverviewPlantsTinter();
      if (!overviewPlantsTinter) {
        safeUploadOverview(baseBand);
        return;
      }
      const existing = tintedOverviewBands.get(baseBand);
      const { band: tinted } = overviewPlantsTinter.tintBand(spec, baseBand, existing, dirtyRows);
      if (tinted !== baseBand) {
        tintedOverviewBands.set(baseBand, tinted);
      }
      safeUploadOverview(tinted);
    } catch (e) {
      obs.error(e, { kind: 'worldgen.overview-plants' });
      safeUploadOverview(baseBand);
    }
  };

  const applyDirtyInland = (upload: boolean): void => {
    if (!inland || inlandDirtyR1 <= inlandDirtyR0) return;
    dirtyWindow[0] = inlandDirtyR0;
    dirtyWindow[1] = inlandDirtyR1;
    inlandDirtyR0 = Number.POSITIVE_INFINITY;
    inlandDirtyR1 = -1;
    const wg = wgSource.now();
    if (!wg) return;
    for (const b of bands) {
      if (wg.applyInlandWater(inland, b, dirtyWindow)) {
        if (upload) {
          uploadOverviewBand(b, dirtyWindow);
        } else {
          // Pristine base band changed while suspended: drop stale tinted mirror so resume re-tints cleanly.
          tintedOverviewBands.delete(b);
        }
      }
    }
  };

  const syncCachedInland = (): void => {
    if (!inlandKey || !inland) return;
    const entry = overviewCache.get(inlandKey);
    if (!entry) return;
    if (inland.added.size >= inlandTotal && inlandDirtyR1 <= inlandDirtyR0) {
      entry.inland = null;
      entry.inlandComplete = true;
    } else {
      entry.inland = inland;
      entry.inlandComplete = false;
    }
  };

  const stopInland = (): void => {
    inlandGen++;
    if (pool) for (const id of inlandPending) pool.cancel(id);
    inlandPending = [];
    inlandQueue = [];
    if (inlandDrainTimer !== null) clearTimeout(inlandDrainTimer);
    inlandDrainTimer = null;
    if (inlandTimer !== null) clearTimeout(inlandTimer);
    inlandTimer = null;
    // Stamp any already-folded rows into the ring's bands before suspending them in the cache.
    applyDirtyInland(false);
    syncCachedInland();
    inland = null;
    inlandComplete = false;
    inlandSpec = null;
    inlandKey = null;
    inlandStartCol = 0;
    inlandTotal = 0;
    inlandNext = 0;
    inlandDirtyR0 = Number.POSITIVE_INFINITY;
    inlandDirtyR1 = -1;
  };

  const flushInland = (): void => {
    inlandTimer = null;
    applyDirtyInland(true);
    syncCachedInland();
  };

  const drainInland = (): void => {
    inlandDrainTimer = null;
    const wg = wgSource.now();
    if (!wg || !inland || !inlandSpec || !inlandKey) return;
    const t0 = performance.now();
    let processed = 0;
    while (inlandQueue.length > 0) {
      if (processed > 0 && performance.now() - t0 >= INLAND_WATER_SLICE_BUDGET_MS) {
        inlandDrainTimer = setTimeout(drainInland, 0);
        return;
      }
      const buf = inlandQueue.shift() as ArrayBuffer;
      let touched: [number, number] | null = null;
      try {
        touched = wg.addPackedNetworkToOverview(inlandSpec, inland, buf);
      } catch (e) {
        obs.error(e, { kind: 'worldgen.overview-inland-water' });
      }
      processed++;
      if (touched) {
        if (touched[0] < inlandDirtyR0) inlandDirtyR0 = touched[0];
        if (touched[1] > inlandDirtyR1) inlandDirtyR1 = touched[1];
        inlandTimer ??= setTimeout(flushInland, INLAND_WATER_FLUSH_MS);
      }
      if (!inlandComplete && inland.added.size >= inlandTotal) {
        inlandComplete = true;
        syncCachedInland();
        obs.event('worldgen.overview-inland-water', {
          provinces: inlandTotal,
          ms: Math.round(performance.now() - inlandT0),
        });
      }
    }
    pumpInland();
  };

  const pumpInland = (): void => {
    const wg = wgSource.now();
    if (!wg || !pool || !inland || !inlandSpec || !inlandKey) return;
    const gen = inlandGen;
    const k = inlandKey;
    while (
      inlandPending.length + inlandQueue.length < INLAND_WATER_IN_FLIGHT &&
      inlandNext < inlandTotal
    ) {
      const provinceId = wg.overviewProvinceAt(inlandSpec, inlandStartCol, inlandNext);
      const priority = INLAND_WATER_PRIORITY + inlandNext;
      inlandNext++;
      if (inland.added.has(provinceId)) continue;
      const job: GenJob = { kind: 'genWaterNetwork', ringKey: k, provinceId };
      const { id, result } = pool.submit(job, priority);
      inlandPending.push(id);
      result.then(
        (res) => {
          if (gen !== inlandGen || !inland) return;
          removeId(inlandPending, id);
          if (res.kind !== 'waterNetwork') {
            obs.error(new Error(`unexpected genWaterNetwork result kind: ${res.kind}`), {
              kind: 'worldgen.overview-inland-water',
            });
            pumpInland();
            return;
          }
          inlandQueue.push(res.data);
          inlandDrainTimer ??= setTimeout(drainInland, 0);
        },
        (e) => {
          if (gen !== inlandGen) return;
          removeId(inlandPending, id);
          obs.error(e, { kind: 'worldgen.overview-inland-water' });
          pumpInland();
        },
      );
    }
  };

  const startInland = (
    s: RingSpec,
    k: RingKey,
    width: number,
    height: number,
    cached?: CachedOverview,
  ): void => {
    stopInland();
    const wg = wgSource.now();
    if (!wg) {
      // Inland water waits for worldgen (#6538); a newer ring or overview run supersedes it.
      const gen = inlandGen;
      withWorldgen(() => {
        if (gen === inlandGen && requested === k) startInland(s, k, width, height, cached);
      });
      return;
    }
    inlandTotal = wg.overviewProvinceCount(s);
    if (cached?.inlandComplete) {
      inlandComplete = true;
      return;
    }
    const focusS = resolveFocusS(s);
    inland = cached?.inland ?? wg.createOverviewInlandWaterForSpec(s, width, height);
    inlandComplete = false;
    inlandSpec = s;
    inlandKey = k;
    inlandStartCol = wg.overviewStartColumn(s, focusS);
    inlandT0 = performance.now();
    if (cached) cached.inland = inland;
    if (inland.added.size >= inlandTotal) {
      inlandComplete = true;
      syncCachedInland();
      return;
    }
    pumpInland();
  };

  const cancelOverview = (): void => {
    overviewGen++;
    if (pool) for (const id of pending) pool.cancel(id);
    pending = [];
    bands = [];
    stopInland();
  };
  const stopOverview = (): void => {
    cancelOverview();
    requested = null;
  };

  const requestOverview = (s: RingSpec, k: RingKey): void => {
    if (!pool || requested === k) return;
    cancelOverview();
    requested = k;
    const [width, height] = renderOverviewSize(s);
    const cached = overviewCache.get(k);
    if (cached && cached.width === width && cached.height === height) {
      touchCache(k, cached);
      bands = cached.bands.slice();
      for (const b of bands) uploadOverviewBand(b);
      startInland(s, k, width, height, cached);
      emitBootOverviewReady(0, width, height, bands.length, true);
      obs.event('worldgen.overview', {
        ms: 0,
        width,
        height,
        bands: bands.length,
        cached: true,
        retried: 0,
      });
      return;
    }
    const gen = overviewGen;
    const t0 = performance.now();
    const rows = renderOverviewRows(height, Math.max(1, workers));
    let left = rows.length;
    let failed = 0;
    let retried = 0;
    let opfsHits = 0;

    const finishBand = (): void => {
      if (--left !== 0) return;
      pending = [];
      let entry: CachedOverview | undefined;
      if (failed === 0) {
        entry = {
          width,
          height,
          bands: bands.slice(),
          inland: null,
          inlandComplete: false,
        };
        touchCache(k, entry);
      }
      const elapsedMs = performance.now() - t0;
      const allFromOpfs = opfsHits === rows.length && failed === 0;
      if (bands.length > 0) {
        startInland(s, k, width, height, entry);
        emitBootOverviewReady(elapsedMs, width, height, bands.length, allFromOpfs);
      }
      obs.event('worldgen.overview', {
        ms: Math.round(elapsedMs),
        width,
        height,
        bands: bands.length,
        ...(failed > 0 ? { failed } : {}),
        ...(opfsHits > 0 ? { opfsHits } : {}),
        cached: allFromOpfs,
        retried,
      });
    };

    const submitBand = (r: [number, number], attempt: number): void => {
      if (!pool) return;
      const job: GenJob = { kind: 'genOverview', ringKey: k, width, height, rows: r };
      const { id, result } = pool.submit(job, OVERVIEW_PRIORITY);
      pending.push(id);
      const onFailure = (e: unknown): void => {
        if (gen !== overviewGen || key !== k) return;
        removeId(pending, id);
        if (attempt < OVERVIEW_BAND_MAX_RETRIES) {
          retried++;
          submitBand(r, attempt + 1);
          return;
        }
        failed++;
        obs.error(e, { kind: 'worldgen.overview' });
        finishBand();
      };
      result.then((res) => {
        if (gen !== overviewGen || key !== k) return;
        if (res.kind !== 'overview') {
          onFailure(new Error(`unexpected genOverview result kind: ${res.kind}`));
          return;
        }
        removeId(pending, id);
        bands.push(res.data);
        if (inland) wgSource.now()?.applyInlandWater(inland, res.data);
        uploadOverviewBand(res.data);
        if (opfsCache) {
          void opfsCache.writeOverviewBand(k, res.data);
        }
        finishBand();
      }, onFailure);
    };

    for (const r of rows) {
      if (opfsCache) {
        void opfsCache.readOverviewBand(k, width, height, r).then(
          (cachedBand) => {
            if (gen !== overviewGen || key !== k) return;
            if (cachedBand) {
              opfsHits++;
              bands.push(cachedBand);
              if (inland) wgSource.now()?.applyInlandWater(inland, cachedBand);
              uploadOverviewBand(cachedBand);
              finishBand();
              return;
            }
            submitBand(r, 0);
          },
          () => {
            if (gen !== overviewGen || key !== k) return;
            submitBand(r, 0);
          },
        );
      } else {
        submitBand(r, 0);
      }
    }
  };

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
    spec = s;
    key = ringKey(s);
    groveCtx = null;
    groveCtxKey = null;
    heightSampler.reset();
    const wgNow = wgSource.now();
    // Without worldgen yet, `onWorldgenReady` loads this ring's generator when it lands.
    if (wgNow) ensureRingGenerator(wgNow);
    craftTelemetry = null;
    craftPrefetch?.reset(pool);
    clearWaterTracking();
    stopWaterfalls(true);
    ringBiosphere.setRing(s, key);
    ringBiosphere.sync();
    if (!pool) return;
    pool.broadcast({ v: PROTOCOL_VERSION, type: 'setRing', spec: s });
    if (waterfallsTakers.length > 0) syncWaterfallsFocus();
    if (overviewTakers.length > 0 || (!passesObserved && wantsOverviewEarly)) {
      requestOverview(s, key);
    } else if (requested !== key) stopOverview();
  };

  return {
    get pool() {
      return pool;
    },
    get overviewBands() {
      return bands.length;
    },
    get overviewCacheSize() {
      return overviewCache.size;
    },
    get inlandWater() {
      return {
        added: inlandComplete ? inlandTotal : (inland?.added.size ?? 0),
        total: inlandTotal,
      };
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
        syncWaterfallsFocus();
      }
    },
    syncCraftPrefetch(requests: readonly CraftPrefetchRequest[]) {
      if (!craftEnabled || !pool || !key) {
        craftPrefetch?.reset(pool);
        return 0;
      }
      craftPrefetch ??= new CraftPrefetchController();
      syncTileHooks();
      return craftPrefetch.sync(pool, key, requests, true);
    },
    patchOverview(patches: readonly OverviewTexelPatch[]): boolean {
      return safePatchOverview(patches);
    },
    setOverviewPlantsEnabled(enabled: boolean) {
      const next = Boolean(enabled);
      if (next === overviewPlantsEnabled) return;
      overviewPlantsEnabled = next;
      if (!next) {
        overviewPlantsTinter?.clear();
        if (overviewTakers.length > 0) {
          for (const b of bands) safeUploadOverview(b);
        }
        return;
      }
      try {
        ensureOverviewPlantsTinter();
      } catch (e) {
        obs.error(e, { kind: 'worldgen.overview-plants' });
      }
      if (overviewPlantsTinter && overviewTakers.length > 0 && spec) {
        for (const b of bands) uploadOverviewBand(b);
      }
    },
    onInit(init: RenderInit) {
      sceneryGate.onInit(init);
      const flags = Array.isArray(init.flags) ? init.flags : [];
      wantsOverviewEarly = flags.some((f) => EARLY_OVERVIEW_FLAGS.has(f));
      passesObserved = false;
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
      stopOverview();
      stopWaterfalls(false);
      workers = init.worldgen.length;
      bootInitMs = performance.now();
      detachTileHooks();
      pool = makePool(init.worldgen);
      syncTileHooks();
      if (spec) setRing(spec);
    },
    onRing(s: RingSpec) {
      setRing(s);
    },
    onPasses(passes: readonly RenderPass[]) {
      passesObserved = true;
      sceneryGate.onPasses(passes);
      overviewTakers = [];
      waterTakers = [];
      waterfallsTakers = [];
      const rapidsTargets: RapidsTuningTarget[] = [];
      let sharedTerrainSource: TerrainTileSourceLike | null = null;
      clearWaterTracking();
      for (const p of passes) {
        if (takesWaterTiles(p)) waterTakers.push(p);
        if (takesOverview(p)) overviewTakers.push(p);
        if (takesWaterfalls(p)) waterfallsTakers.push(p);
        if (takesRapidsTuning(p)) rapidsTargets.push(p);
        if (sharedTerrainSource === null) sharedTerrainSource = resolveTerrainTileSource(p);
      }
      if (waterfallsTakers.length === 0) cancelWaterfallsJobs();
      syncTileHooks();
      ringBiosphere.setPasses(passes);
      ringBiosphere.sync();
      for (const wt of waterTakers)
        safePassInvoke(
          () => wt.setFarFade?.(WATER_SUPPRESS_FLAT_BEFORE_M, WATER_FAR_FADE_END_M),
          'render.water.farFade',
        );
      const hasResidentTerrainSampler = passes.some(providesResidentHeight);
      const ground: GroundSamplerTaker[] = [];
      const height: HeightSamplerTaker[] = [];
      for (const p of passes) {
        if (suppressesFlatWater(p))
          p.setSuppressFlatWaterBeforeM(waterTakers.length > 0 ? WATER_SUPPRESS_FLAT_BEFORE_M : 0);
        if (takesGroundCoverTerrainSource(p))
          safePassInvoke(
            () => p.setTerrainSource(sharedTerrainSource),
            'render.groundcover.terrainSource',
          );
        // Preserve TerrainPass.sampleResidentHeight on HeroLandmarksPass (#3205) when mounted;
        // wire all other terrain-grounded passes (38+ live passes) to real @arcward/worldgen terrain.
        if (takesGroundSampler(p) && !(hasResidentTerrainSampler && p.name === 'hero-landmarks'))
          ground.push(p);
        if (takesHeightSampler(p)) height.push(p);
        if (takesPool(p)) p.setJobPool(pool);
      }
      // Samplers go to passes only once worldgen can answer (#6538); until then passes keep
      // their own stand-in ground, exactly as before their first `onPasses`.
      groundTakers = ground;
      heightTakers = height;
      if (wgSource.now()) wireSamplers();
      else if (ground.length > 0 || height.length > 0) startWorldgenLoad();
      else if (!wgKickScheduled) {
        // Nothing needs worldgen yet: fetch it a tick after the first pass list, off Frame 1.
        wgKickScheduled = true;
        setTimeout(startWorldgenLoad, 0);
      }
      for (const wf of waterfallsTakers) {
        for (const rt of rapidsTargets)
          safePassInvoke(() => wf.connectWaterPass?.(rt), 'render.waterfalls.connect');
      }
      if (waterfallsTakers.length > 0 && spec) {
        for (const entry of waterfallsLoaded.values())
          pushWaterfallProvinceToTakers(spec, entry, waterfallsTakers);
        waterfallsFocusCol = -1;
        syncWaterfallsFocus();
      }
      // A new set of passes (first ring, or after a device recovery) starts with the
      // stand-in map: give every overview consumer every band that has already arrived.
      if (overviewTakers.length === 0) {
        if (requested !== null) stopOverview();
        return;
      }
      for (const b of bands) uploadOverviewBand(b);
      if (spec && key) requestOverview(spec, key);
    },
  };
}
