import type {
  CraftTelemetry,
  GenBroadcast,
  GenJob,
  GenResult,
  OverviewData,
  RenderPass,
  RingKey,
  TileData,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import type { CraftPrefetchRequest, CraftPrefetchStats } from '../../craft/lookahead.ts';
import type { OverviewPlantsTinter } from '../../overview-plants/tinter.ts';
import { createOpfsWorldgenCache, type OpfsWorldgenCache } from '../opfs-tile-cache.ts';
import type { WorldgenHeightSampler } from '../worldgen-height-sampler.ts';
import type { WorldgenSource } from '../worldgen-lazy.ts';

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
export const DRY_WATER_SEQ = -1;

/** Priority for nearby province `genWaterNetwork` jobs feeding `WaterfallsPass` (#752). */
export const WATERFALLS_NETWORK_PRIORITY = 100;
/** Max concurrent nearby province `genWaterNetwork` jobs for `WaterfallsPass`. */
export const WATERFALLS_IN_FLIGHT = 4;
/** Nearest provinces around camera focus column streamed to `WaterfallsPass` (7 cols x 6 rows). */
export const WATERFALLS_PROVINCE_WINDOW = 42;
/** Max province feature entries retained in `WaterfallsPass` before LRU eviction. */
export const WATERFALLS_MAX_PROVINCES = 64;

export const WATERFALL_KIND_RIM_CASCADE = 3;
export const WATERFALL_KIND_DRY_CASCADE = 4;

export interface CachedWaterfallFeature {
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

export interface CachedWaterfallProvince {
  readonly provinceId: number;
  readonly originS: number;
  readonly originU: number;
  readonly cellM: number;
  readonly features: readonly CachedWaterfallFeature[];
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

export interface OverviewTaker {
  uploadOverview(data: OverviewData): void;
  patchOverview?(patches: readonly OverviewTexelPatch[]): boolean;
}

export interface WaterTileTaker {
  upsertTile(tile: TileData): boolean;
  removeTile?(key: { level: number; ts: number; tu: number }): boolean;
  setFarFade?(startM: number, endM: number): void;
}

interface FlatWaterSuppressor {
  setSuppressFlatWaterBeforeM(distanceM: number): void;
}

export interface TerrainTileSourceLike {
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

export interface GroundSamplerTaker {
  setGroundSampler(sampler: WorldgenHeightSampler): void;
}

export interface HeightSamplerTaker {
  setHeightSampler(sampler: WorldgenHeightSampler): void;
}

export interface RapidsTuningTarget {
  setRapidsTuning(tuning: Record<string, unknown>): void;
}

export interface WaterfallsFeatureTaker {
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
  /** Override the bounded safety timeout (ms) before deferred inland water starts (#6558). */
  inlandDeferTimeoutMs?: number;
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

export const ZERO_CRAFT_PREFETCH_STATS: CraftPrefetchStats = {
  submitted: 0,
  completed: 0,
  cancelled: 0,
  inFlight: 0,
};

/** Invokes a render pass method while isolating pass errors into structured telemetry. */
export const safePassInvoke = (fn: () => void, kind: string): void => {
  try {
    fn();
  } catch (err) {
    obs.error(err, { kind });
  }
};

export const takesPool = (p: RenderPass): p is RenderPass & JobPoolTaker =>
  typeof (p as Partial<JobPoolTaker>).setJobPool === 'function';

export const takesOverview = (p: RenderPass): p is RenderPass & OverviewTaker =>
  typeof (p as Partial<OverviewTaker>).uploadOverview === 'function';

export const takesWaterTiles = (p: RenderPass): p is RenderPass & WaterTileTaker =>
  typeof (p as Partial<WaterTileTaker>).upsertTile === 'function';

export const suppressesFlatWater = (p: RenderPass): p is RenderPass & FlatWaterSuppressor =>
  typeof (p as Partial<FlatWaterSuppressor>).setSuppressFlatWaterBeforeM === 'function';

export const takesRapidsTuning = (p: RenderPass): p is RenderPass & RapidsTuningTarget =>
  typeof (p as Partial<RapidsTuningTarget>).setRapidsTuning === 'function';

export const takesWaterfalls = (p: RenderPass): p is RenderPass & WaterfallsFeatureTaker =>
  typeof (p as Partial<WaterfallsFeatureTaker>).upsertProvinceFeatures === 'function';

const isTerrainTileSource = (v: unknown): v is TerrainTileSourceLike =>
  v !== null &&
  typeof v === 'object' &&
  'heightView' in v &&
  'slopeView' in v &&
  'materialView' in v &&
  typeof (v as Partial<TerrainTileSourceLike>).lookupSlot === 'function';

/** Resolves a valid shared `TerrainTileSourceLike` provider exposed by a pass, if any. */
export const resolveTerrainTileSource = (p: RenderPass): TerrainTileSourceLike | null => {
  const prov = p as Partial<TerrainTileSourceProvider>;
  const candidate =
    typeof prov.getTerrainTileSource === 'function'
      ? prov.getTerrainTileSource()
      : prov.terrainTileSource;
  return isTerrainTileSource(candidate) ? candidate : null;
};

export const takesGroundCoverTerrainSource = (
  p: RenderPass,
): p is RenderPass & GroundCoverTerrainSourceTaker =>
  typeof (p as Partial<GroundCoverTerrainSourceTaker>).setTerrainSource === 'function';

export const takesGroundSampler = (p: RenderPass): p is RenderPass & GroundSamplerTaker =>
  typeof (p as Partial<GroundSamplerTaker>).setGroundSampler === 'function';

export const takesHeightSampler = (p: RenderPass): p is RenderPass & HeightSamplerTaker =>
  typeof (p as Partial<HeightSamplerTaker>).setHeightSampler === 'function';

export const providesResidentHeight = (p: RenderPass): boolean =>
  p.name === 'terrain' &&
  typeof (p as { sampleResidentHeight?: unknown }).sampleResidentHeight === 'function';

/** Removes an id from a dense array in O(1) via swap-pop. */
export function removeId(ids: number[], id: number): void {
  const idx = ids.indexOf(id);
  if (idx < 0) return;
  const last = ids.pop() as number;
  if (idx < ids.length) ids[idx] = last;
}

/** Auto-detects the browser OPFS worldgen cache if `navigator.storage.getDirectory` is exposed. */
export function defaultOpfsCache(): OpfsWorldgenCache | null {
  try {
    const storage = globalThis.navigator?.storage as { getDirectory?: unknown } | undefined;
    if (typeof storage?.getDirectory === 'function') return createOpfsWorldgenCache();
  } catch {
    // Ignore restricted navigator.storage access.
  }
  return null;
}
