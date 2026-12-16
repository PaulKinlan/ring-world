// Early spawn terrain-tile prefetch and inland-water boot defer gate (#6558, Refs #5374).
// Kept strictly free of `@arcward/worldgen` imports so `render-boot` preserves its zero-worldgen
// static closure (#6538).
import {
  type GenJob,
  type GenResult,
  type RenderPass,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_LEVELS,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyAt,
  tileKeyString,
  type ViewState,
} from '@arcward/core';

/**
 * Spawn terrain prefetch priority: directly behind `OVERVIEW_PRIORITY` (-1e9) and ahead of
 * `TerrainPass` streaming tiles (-10_000 and above) and `INLAND_WATER_PRIORITY` (1e15).
 */
export const SPAWN_PREFETCH_PRIORITY = -1e8;
/** Safety ceiling (ms) before deferred overview inland-water resumes if no terrain tile lands. */
export const INLAND_WATER_DEFER_TIMEOUT_MS = 5_000;
/** Flags that expect an early overview map before the first `onPasses` callback. */
export const EARLY_OVERVIEW_FLAGS = new Set([
  'atmo-hifi',
  'render-sky',
  'render-hifi',
  'overview-skirt',
]);
/** Flags that expect `TerrainPass` to mount on the initial Stage-1 `onPasses` callback. */
const EARLY_TERRAIN_FLAGS = new Set(['render-terrain']);

// Coarsest local fine tile first (256 m -> 128 m -> 64 m) so single-worker phones receive broad
// underfoot coverage before the distant fallback root tile.
const SPAWN_PREFETCH_FINE_LEVELS = [2, 1, 0] as const;

export interface TilePreloadTaker {
  preloadTile(data: TileData): boolean;
}

export const takesPreloadTile = (p: RenderPass): p is RenderPass & TilePreloadTaker =>
  // TreePass also exposes preloadTile, but accepts PlantTile rather than TileData.
  (p.name === 'terrain' || p.name === 'groundcover') &&
  typeof (p as Partial<TilePreloadTaker>).preloadTile === 'function';

interface PrefetchSubmitHandle {
  readonly id: number;
  readonly result: Promise<GenResult>;
}

interface PrefetchCancelPool {
  cancel(id: number): void;
}

type SubmitTileFn = (job: GenJob, priority: number) => PrefetchSubmitHandle;

interface InFlightPrefetch {
  readonly id: number;
  readonly promise: Promise<GenResult>;
  handedOut: boolean;
}

function maxRootLevelForCircumference(circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  for (let level = TILE_LEVELS - 1; level >= 0; level--) {
    const edge = tileEdgeM(level);
    if (circumferenceM >= edge && circumferenceM % edge === 0) return level;
  }
  return 0;
}

/**
 * Returns the deduplicated spawn nadir tile keys for `pos` on `spec`: fine tiles (`L2`, `L1`,
 * `L0`, clamped to `rootLevel`) ahead of the fallback root tile (`maxRootLevelForCircumference`).
 * Returns `[]` when coordinates or ring circumference are non-finite / below the base tile edge.
 */
export function planSpawnPrefetchKeys(spec: RingSpec, pos: RingPos): TileKey[] {
  const circumferenceM = spec.circumferenceM;
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM < tileEdgeM(0) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u)
  ) {
    return [];
  }
  const rootLevel = maxRootLevelForCircumference(circumferenceM);
  const seen = new Set<string>();
  const out: TileKey[] = [];
  const pushLevel = (level: number): void => {
    const key = tileKeyAt(pos, level, circumferenceM);
    const id = tileKeyString(key);
    if (seen.has(id)) return;
    seen.add(id);
    out.push(key);
  };
  for (const level of SPAWN_PREFETCH_FINE_LEVELS) {
    if (level <= rootLevel) pushLevel(level);
  }
  pushLevel(rootLevel);
  return out;
}

interface SpawnTilePrefetcher {
  readonly hasInFlight: boolean;
  noteView(view: ViewState): boolean;
  clearView(): void;
  maybeStart(submitRaw: SubmitTileFn, spec: RingSpec, ringKey: RingKey, pos: RingPos): boolean;
  maybeStartLast(submitRaw: SubmitTileFn, spec: RingSpec, ringKey: RingKey): boolean;
  matchInFlight(ringKey: RingKey, key: TileKey): PrefetchSubmitHandle | null;
  flushToPasses(takers: readonly TilePreloadTaker[], onFlushed?: (tile: TileData) => void): void;
  onNoTerrain(pool: PrefetchCancelPool | null): void;
  reset(pool: PrefetchCancelPool | null): void;
}

/**
 * Prefetches spawn terrain tiles while Stage-1 GPU shaders compile, deduplicates in-flight jobs
 * against `TerrainPass` `genTile` requests, and flushes completed tiles into `preloadTile`.
 */
function createSpawnTilePrefetcher(opts: {
  readonly onTileReady: (tile: TileData) => void;
  readonly onSettled: () => void;
  readonly onPreloadError?: (err: unknown) => void;
}): SpawnTilePrefetcher {
  let gen = 0;
  let activeRingKey: RingKey | null = null;
  let kickedRingKey: RingKey | null = null;
  let terrainMounted = false;
  let hasLastView = false;
  const lastView: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const inFlight = new Map<string, InFlightPrefetch>();
  const completed = new Map<string, TileData>();
  let preloadTakers: readonly TilePreloadTaker[] = [];

  const preloadIntoTakers = (tile: TileData): void => {
    if (tile.ringKey !== activeRingKey) return;
    for (const taker of preloadTakers) {
      try {
        taker.preloadTile(tile);
      } catch (err) {
        opts.onPreloadError?.(err);
      }
    }
  };

  const cancelAll = (pool: PrefetchCancelPool | null): void => {
    gen++;
    if (pool) {
      for (const entry of inFlight.values()) pool.cancel(entry.id);
    }
    inFlight.clear();
    completed.clear();
  };

  const maybeStart = (
    submitRaw: SubmitTileFn,
    spec: RingSpec,
    ringKey: RingKey,
    pos: RingPos,
  ): boolean => {
    if (terrainMounted || kickedRingKey === ringKey) return false;
    const keys = planSpawnPrefetchKeys(spec, pos);
    if (keys.length === 0) return false;
    kickedRingKey = ringKey;
    activeRingKey = ringKey;
    const myGen = gen;
    let started = false;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!key) continue;
      const keyStr = tileKeyString(key);
      if (inFlight.has(keyStr) || completed.has(keyStr)) continue;
      let handle: PrefetchSubmitHandle;
      try {
        handle = submitRaw({ kind: 'genTile', ringKey, key }, SPAWN_PREFETCH_PRIORITY + i);
      } catch {
        continue;
      }
      const entry: InFlightPrefetch = {
        id: handle.id,
        promise: handle.result,
        handedOut: false,
      };
      inFlight.set(keyStr, entry);
      started = true;
      handle.result.then(
        (res) => {
          if (myGen !== gen || activeRingKey !== ringKey) return;
          if (inFlight.get(keyStr) === entry) inFlight.delete(keyStr);
          if (res.kind !== 'tile' || entry.handedOut) {
            opts.onSettled();
            return;
          }
          const tile = res.data;
          if (!tile || tile.ringKey !== ringKey) {
            opts.onSettled();
            return;
          }
          if (terrainMounted) {
            preloadIntoTakers(tile);
          } else {
            completed.set(keyStr, tile);
          }
          opts.onTileReady(tile);
          opts.onSettled();
        },
        () => {
          if (myGen !== gen || activeRingKey !== ringKey) return;
          if (inFlight.get(keyStr) === entry) inFlight.delete(keyStr);
          opts.onSettled();
        },
      );
    }
    return started;
  };

  return {
    get hasInFlight() {
      return inFlight.size > 0;
    },
    noteView(view) {
      if (!view || !(view.tick > 0)) return false;
      const { ts0, s, u } = view;
      if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return false;
      lastView.ts0 = ts0;
      lastView.s = s;
      lastView.u = u;
      hasLastView = true;
      return true;
    },
    clearView() {
      hasLastView = false;
    },
    maybeStart,
    maybeStartLast(submitRaw, spec, ringKey) {
      return hasLastView && maybeStart(submitRaw, spec, ringKey, lastView);
    },
    matchInFlight(ringKey, key) {
      if (ringKey !== activeRingKey || inFlight.size === 0) return null;
      const entry = inFlight.get(tileKeyString(key));
      if (!entry) return null;
      entry.handedOut = true;
      return { id: entry.id, result: entry.promise };
    },
    flushToPasses(takers, onFlushed) {
      terrainMounted = true;
      preloadTakers = takers;
      if (completed.size === 0) return;
      const ready = [...completed.values()];
      completed.clear();
      for (const tile of ready) {
        preloadIntoTakers(tile);
        onFlushed?.(tile);
      }
    },
    onNoTerrain(pool) {
      cancelAll(pool);
      activeRingKey = null;
      terrainMounted = false;
      preloadTakers = [];
    },
    reset(pool) {
      cancelAll(pool);
      activeRingKey = null;
      kickedRingKey = null;
      terrainMounted = false;
      preloadTakers = [];
    },
  };
}

interface InlandDeferGate {
  readonly bypassed: boolean;
  defer(run: () => void): void;
  flush(markBypassed: boolean): void;
  clear(): void;
  reset(): void;
}

/**
 * Holds a single pending `startInland` launch until the first terrain tile lands (or sky-only
 * `onPasses` / bounded safety timeout).
 */
function createInlandDeferGate(timeoutMs?: number): InlandDeferGate {
  const delayMs =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
      ? timeoutMs
      : INLAND_WATER_DEFER_TIMEOUT_MS;
  let bypassed = false;
  let pending: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = (markBypassed: boolean): void => {
    clearTimer();
    if (markBypassed) bypassed = true;
    const run = pending;
    pending = null;
    run?.();
  };

  return {
    get bypassed() {
      return bypassed;
    },
    defer(run) {
      clearTimer();
      pending = run;
      timer = setTimeout(() => {
        timer = null;
        flush(true);
      }, delayMs);
    },
    flush,
    clear() {
      clearTimer();
      pending = null;
    },
    reset() {
      clearTimer();
      pending = null;
      bypassed = false;
    },
  };
}

interface BootReadyTracker {
  readonly terrainEmitted: boolean;
  setInitMs(ms: number): void;
  emitOverview(
    overviewMs: number,
    width: number,
    height: number,
    bands: number,
    cached: boolean,
  ): void;
  emitTerrain(level: number): boolean;
}

/** Tracks one-shot `boot.overview_ready_ms` and `boot.terrain_ready_ms` telemetry events. */
function createBootReadyTracker(
  emit: (name: string, fields: Record<string, number | boolean>) => void,
): BootReadyTracker {
  let initMs = 0;
  let overviewEmitted = false;
  let terrainEmitted = false;
  return {
    get terrainEmitted() {
      return terrainEmitted;
    },
    setInitMs(ms) {
      initMs = ms;
    },
    emitOverview(overviewMs, width, height, bands, cached) {
      if (overviewEmitted) return;
      overviewEmitted = true;
      emit('boot.overview_ready_ms', {
        ms: Math.round(performance.now()),
        overviewMs: Math.round(overviewMs),
        width,
        height,
        bands,
        cached,
      });
    },
    emitTerrain(level) {
      if (terrainEmitted) return false;
      terrainEmitted = true;
      const nowMs = performance.now();
      emit('boot.terrain_ready_ms', {
        ms: Math.round(nowMs),
        sinceInitMs: Math.round(nowMs - initMs),
        level,
      });
      return true;
    },
  };
}

interface HookableGenPool extends PrefetchCancelPool {
  submit(job: GenJob, priority: number): PrefetchSubmitHandle;
}

/**
 * Intercepts `pool.submit` only while tile-completion hooks or spawn-prefetch deduplication are
 * needed, cleanly restoring the original own/prototype descriptor on detach.
 */
function createTileSubmitBridge<P extends HookableGenPool>(opts: {
  readonly matchInFlight: (ringKey: RingKey, key: TileKey) => PrefetchSubmitHandle | null;
  readonly isNeeded: () => boolean;
  readonly onTile: (tile: TileData | undefined, level: number) => void;
}) {
  let hooked: P | null = null;
  let origSubmit: HookableGenPool['submit'] | null = null;
  let restore: (() => void) | null = null;
  const detach = (): void => {
    restore?.();
    restore = null;
    origSubmit = null;
    hooked = null;
  };
  return {
    detach,
    sync(target: P | null): void {
      if (!target || !opts.isNeeded()) {
        detach();
        return;
      }
      if (hooked === target) return;
      detach();
      const hasOwn = Object.hasOwn(target, 'submit');
      const raw = target.submit;
      hooked = target;
      origSubmit = raw;
      restore = () => {
        if (hasOwn) target.submit = raw;
        else delete (target as Partial<HookableGenPool>).submit;
      };
      target.submit = (job, priority) => {
        const matched = job.kind === 'genTile' ? opts.matchInFlight(job.ringKey, job.key) : null;
        const handle = matched ?? raw.call(target, job, priority);
        if (job.kind === 'genTile' && opts.isNeeded()) {
          const level = job.key.level;
          handle.result.then(
            (res) => {
              if (res.kind === 'tile') opts.onTile(res.data, level);
            },
            () => {
              // Caller handles tile job rejection; do not report a duplicate unhandled rejection.
            },
          );
        }
        return handle;
      };
    },
    submitRaw(target: P, job: GenJob, priority: number): PrefetchSubmitHandle {
      return origSubmit ? origSubmit.call(target, job, priority) : target.submit(job, priority);
    },
  };
}

/** Coordinates spawn terrain prefetch, inland-water boot deferring, boot-ready telemetry, and `pool.submit` interception. */
export function createBootTileCoordinator<P extends HookableGenPool>(opts: {
  readonly inlandDeferTimeoutMs?: number;
  readonly getPool: () => P | null;
  readonly hasExtraTileConsumers: () => boolean;
  readonly onTile: (tile: TileData) => void;
  readonly emit: (name: string, fields: Record<string, number | boolean>) => void;
  readonly onPreloadError?: (err: unknown) => void;
}) {
  let wantsTerrainEarly = false;
  let passesObserved = false;
  let hasTerrainTaker = false;
  const bootReady = createBootReadyTracker(opts.emit);
  const inlandDefer = createInlandDeferGate(opts.inlandDeferTimeoutMs);
  const syncHooks = (): void => tileHook.sync(opts.getPool());
  const onTile = (tile: TileData | undefined, level: number): void => {
    if (bootReady.emitTerrain(level)) {
      syncHooks();
      inlandDefer.flush(false);
    }
    if (tile) opts.onTile(tile);
  };
  const prefetch = createSpawnTilePrefetcher({
    onTileReady: (tile) => onTile(tile, tile.key.level),
    onSettled: syncHooks,
    ...(opts.onPreloadError ? { onPreloadError: opts.onPreloadError } : {}),
  });
  const tileHook = createTileSubmitBridge<P>({
    matchInFlight: (rk, tk) => prefetch.matchInFlight(rk, tk),
    isNeeded: () =>
      !bootReady.terrainEmitted || prefetch.hasInFlight || opts.hasExtraTileConsumers(),
    onTile,
  });
  const kick = (spec: RingSpec | null, key: RingKey | null): void => {
    const target = opts.getPool();
    if (!wantsTerrainEarly || passesObserved || hasTerrainTaker || !spec || !key || !target) return;
    if (prefetch.maybeStartLast((j, p) => tileHook.submitRaw(target, j, p), spec, key)) syncHooks();
  };
  return {
    get passesObserved() {
      return passesObserved;
    },
    emitOverview: bootReady.emitOverview,
    syncHooks,
    clearInlandDefer: inlandDefer.clear,
    deferInlandIfNeeded(run: () => void): boolean {
      if (
        bootReady.terrainEmitted ||
        inlandDefer.bypassed ||
        (!hasTerrainTaker && (passesObserved || !wantsTerrainEarly))
      ) {
        return false;
      }
      inlandDefer.defer(run);
      return true;
    },
    onInit(flags: readonly string[]): void {
      wantsTerrainEarly = flags.some((f) => EARLY_TERRAIN_FLAGS.has(f));
      passesObserved = false;
      hasTerrainTaker = false;
      prefetch.clearView();
      prefetch.reset(opts.getPool());
      inlandDefer.reset();
    },
    onPoolReady(): void {
      bootReady.setInitMs(performance.now());
      tileHook.detach();
      syncHooks();
    },
    onRing(prevKey: RingKey | null, nextKey: RingKey): void {
      if (prevKey === nextKey) return;
      if (prevKey !== null) prefetch.clearView();
      prefetch.reset(opts.getPool());
      inlandDefer.reset();
    },
    kick,
    onView(view: ViewState, spec: RingSpec | null, key: RingKey | null): void {
      if (wantsTerrainEarly && !passesObserved && !hasTerrainTaker && prefetch.noteView(view)) {
        kick(spec, key);
      }
    },
    onPasses(hasTerrain: boolean, preloadTakers: readonly TilePreloadTaker[]): void {
      passesObserved = true;
      hasTerrainTaker = hasTerrain;
      if (hasTerrain) prefetch.flushToPasses(preloadTakers, (tile) => onTile(tile, tile.key.level));
      else prefetch.onNoTerrain(opts.getPool());
      syncHooks();
    },
    flushInlandIfNoTerrain(): void {
      if (!hasTerrainTaker) inlandDefer.flush(false);
    },
    onStop(): void {
      hasTerrainTaker = false;
      prefetch.clearView();
      prefetch.reset(opts.getPool());
      inlandDefer.reset();
      tileHook.detach();
    },
  };
}
