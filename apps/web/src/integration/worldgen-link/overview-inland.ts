import type { GenJob, OverviewData, RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { OverviewInlandWater } from '@arcward/worldgen';
import type { OverviewPlantsTinter } from '../../overview-plants/tinter.ts';
import type { OpfsWorldgenCache } from '../opfs-tile-cache.ts';
import {
  type RenderWorldgen,
  renderOverviewRows,
  renderOverviewSize,
  type WorldgenSource,
} from '../worldgen-lazy.ts';
import type { createBootTileCoordinator } from '../worldgen-prefetch.ts';
import { createOverviewUploader } from './overview-groves.ts';
import {
  type GenPool,
  INLAND_WATER_FLUSH_MS,
  INLAND_WATER_IN_FLIGHT,
  INLAND_WATER_PRIORITY,
  INLAND_WATER_SLICE_BUDGET_MS,
  OVERVIEW_BAND_MAX_RETRIES,
  OVERVIEW_CACHE_MAX_RINGS,
  OVERVIEW_PRIORITY,
  type OverviewTaker,
  type OverviewTexelPatch,
  removeId,
} from './types.ts';

interface CachedOverview {
  readonly width: number;
  readonly height: number;
  readonly bands: OverviewData[];
  inland: OverviewInlandWater | null;
  inlandComplete: boolean;
}

interface OverviewInlandHost {
  getPool(): GenPool | null;
  getWorkers(): number;
  getSpec(): RingSpec | null;
  getKey(): RingKey | null;
  getOverviewTakers(): readonly OverviewTaker[];
  readonly opfsCache: OpfsWorldgenCache | null;
  readonly wgSource: WorldgenSource;
  withWorldgen(fn: (wg: RenderWorldgen) => void): void;
  resolveFocusS(spec: RingSpec): number;
  readonly bootTile: ReturnType<typeof createBootTileCoordinator<GenPool>>;
  isOverviewPlantsEnabled(): boolean;
  getOverviewPlantsTinter(): OverviewPlantsTinter | null;
  ensureOverviewPlantsTinter(): void;
}

/** Coordinates overview row bands, OPFS/LRU caching, and inland river-network streaming. */
export function createOverviewInlandManager(host: OverviewInlandHost) {
  let bands: OverviewData[] = [];
  /** The ring the current overview jobs (or bands) are for. */
  let requested: RingKey | null = null;
  /** Bumped whenever active overview band jobs are cancelled or restarted. */
  let overviewGen = 0;
  let pending: number[] = [];
  const overviewCache = new Map<RingKey, CachedOverview>();

  const uploader = createOverviewUploader({
    getSpec: host.getSpec,
    getKey: host.getKey,
    getOverviewTakers: host.getOverviewTakers,
    getBands: () => bands,
    wgSource: host.wgSource,
    withWorldgen: host.withWorldgen,
    isOverviewPlantsEnabled: host.isOverviewPlantsEnabled,
    getOverviewPlantsTinter: host.getOverviewPlantsTinter,
    ensureOverviewPlantsTinter: host.ensureOverviewPlantsTinter,
  });

  let inland: OverviewInlandWater | null = null;
  let inlandComplete = false;
  let inlandSpec: RingSpec | null = null;
  let inlandKey: RingKey | null = null;
  let inlandStartCol = 0;
  let inlandTotal = 0;
  let inlandNext = 0;
  let checkpointCount = 0;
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

  const touchCache = (k: RingKey, entry: CachedOverview): void => {
    overviewCache.delete(k);
    overviewCache.set(k, entry);
    while (overviewCache.size > OVERVIEW_CACHE_MAX_RINGS) {
      const oldest = overviewCache.keys().next().value;
      if (oldest === undefined) break;
      overviewCache.delete(oldest);
    }
  };

  const applyDirtyInland = (upload: boolean): void => {
    if (!inland || inlandDirtyR1 <= inlandDirtyR0) return;
    dirtyWindow[0] = inlandDirtyR0;
    dirtyWindow[1] = inlandDirtyR1;
    inlandDirtyR0 = Number.POSITIVE_INFINITY;
    inlandDirtyR1 = -1;
    const wg = host.wgSource.now();
    if (!wg) return;
    for (const b of bands) {
      if (wg.applyInlandWater(inland, b, dirtyWindow)) {
        if (upload) {
          uploader.uploadOverviewBand(b, dirtyWindow);
        } else {
          // Pristine base band changed while suspended: drop stale tinted mirror so resume re-tints cleanly.
          uploader.dropTintedBand(b);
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

  let writesPending = 0;
  const checkpoint = (periodic = false): void => {
    const cache = host.opfsCache;
    const wg = host.wgSource.now();
    if (!cache || !wg || !inland || !inlandKey || inland.added.size === checkpointCount) return;
    // Skip intermediate snapshots during a slow write, but always queue completion and suspend.
    if ((periodic && writesPending > 0) || !cache.getStats().available) return;
    checkpointCount = inland.added.size;
    writesPending++;
    void cache
      .writeInland(inlandKey, inland.width, inland.height, wg.encodeInland(inland, inlandTotal))
      .finally(() => {
        writesPending--;
      });
  };

  const stopInland = (): void => {
    inlandGen++;
    host.bootTile.clearInlandDefer();
    const pool = host.getPool();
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
    checkpoint();
    checkpointCount = 0;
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
    checkpoint(true);
  };

  const drainInland = (): void => {
    inlandDrainTimer = null;
    const wg = host.wgSource.now();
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
      }
      if (touched || (host.opfsCache && inland.added.size !== checkpointCount)) {
        inlandTimer ??= setTimeout(flushInland, INLAND_WATER_FLUSH_MS);
      }
      if (!inlandComplete && inland.added.size >= inlandTotal) {
        inlandComplete = true;
        syncCachedInland();
        checkpoint();
        obs.event('worldgen.overview-inland-water', {
          provinces: inlandTotal,
          ms: Math.round(performance.now() - inlandT0),
        });
      }
    }
    pumpInland();
  };

  const pumpInland = (): void => {
    const wg = host.wgSource.now();
    const pool = host.getPool();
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
      const job = wg.overviewWaterJob(k, provinceId);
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
    const gen = inlandGen;
    if (
      host.bootTile.deferInlandIfNeeded(() => {
        if (gen === inlandGen && requested === k) startInland(s, k, width, height, cached);
      })
    ) {
      return;
    }
    const wg = host.wgSource.now();
    if (!wg) {
      // Inland water waits for worldgen (#6538); a newer ring or overview run supersedes it.
      host.withWorldgen(() => {
        if (gen === inlandGen && requested === k) startInland(s, k, width, height, cached);
      });
      return;
    }
    inlandTotal = wg.overviewProvinceCount(s);
    if (cached?.inlandComplete) {
      inlandComplete = true;
      return;
    }
    const begin = (bytes: ArrayBuffer | null): void => {
      if (gen !== inlandGen || requested !== k) return;
      inland = cached?.inland ?? wg.createOverviewInlandWaterForSpec(s, width, height);
      inlandSpec = s;
      inlandKey = k;
      inlandStartCol = wg.overviewStartColumn(s, host.resolveFocusS(s));
      inlandT0 = performance.now();
      if (cached) cached.inland = inland;
      if (bytes && wg.restoreInland(inland, inlandTotal, bytes)) {
        inlandDirtyR0 = 0;
        inlandDirtyR1 = height;
        applyDirtyInland(true);
      }
      checkpointCount = inland.added.size;
      if (inland.added.size >= inlandTotal) {
        inlandComplete = true;
        syncCachedInland();
        return;
      }
      pumpInland();
    };
    if (host.opfsCache && !cached?.inland) {
      void host.opfsCache.readInland(k, width, height).then(begin, () => begin(null));
    } else begin(null);
  };

  const cancelOverview = (): void => {
    overviewGen++;
    const pool = host.getPool();
    if (pool) for (const id of pending) pool.cancel(id);
    pending = [];
    stopInland();
    bands = [];
  };

  const stopOverview = (): void => {
    cancelOverview();
    requested = null;
  };

  const requestOverview = (s: RingSpec, k: RingKey): void => {
    const pool = host.getPool();
    if (!pool || requested === k) return;
    cancelOverview();
    requested = k;
    const [width, height] = renderOverviewSize(s);
    const cached = overviewCache.get(k);
    if (cached && cached.width === width && cached.height === height) {
      touchCache(k, cached);
      bands = cached.bands.slice();
      for (const b of bands) uploader.uploadOverviewBand(b);
      startInland(s, k, width, height, cached);
      host.bootTile.emitOverview(0, width, height, bands.length, true);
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
    const rows = renderOverviewRows(height, Math.max(1, host.getWorkers()));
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
        host.bootTile.emitOverview(elapsedMs, width, height, bands.length, allFromOpfs);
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
      const activePool = host.getPool();
      if (!activePool) return;
      const job: GenJob = { kind: 'genOverview', ringKey: k, width, height, rows: r };
      const { id, result } = activePool.submit(job, OVERVIEW_PRIORITY);
      pending.push(id);
      const onFailure = (e: unknown): void => {
        if (gen !== overviewGen || host.getKey() !== k) return;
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
        if (gen !== overviewGen || host.getKey() !== k) return;
        if (res.kind !== 'overview') {
          onFailure(new Error(`unexpected genOverview result kind: ${res.kind}`));
          return;
        }
        removeId(pending, id);
        bands.push(res.data);
        if (inland) host.wgSource.now()?.applyInlandWater(inland, res.data);
        uploader.uploadOverviewBand(res.data);
        if (host.opfsCache) {
          void host.opfsCache.writeOverviewBand(k, res.data);
        }
        finishBand();
      }, onFailure);
    };

    for (const r of rows) {
      if (host.opfsCache) {
        void host.opfsCache.readOverviewBand(k, width, height, r).then(
          (cachedBand) => {
            if (gen !== overviewGen || host.getKey() !== k) return;
            if (cachedBand) {
              opfsHits++;
              bands.push(cachedBand);
              if (inland) host.wgSource.now()?.applyInlandWater(inland, cachedBand);
              uploader.uploadOverviewBand(cachedBand);
              finishBand();
              return;
            }
            submitBand(r, 0);
          },
          () => {
            if (gen !== overviewGen || host.getKey() !== k) return;
            submitBand(r, 0);
          },
        );
      } else {
        submitBand(r, 0);
      }
    }
  };

  return {
    getOverviewBandsCount: () => bands.length,
    getOverviewCacheSize: () => overviewCache.size,
    getInlandWaterCounts: () => ({
      added: inlandComplete ? inlandTotal : (inland?.added.size ?? 0),
      total: inlandTotal,
    }),
    hasRequestedOverview: () => requested !== null,
    isRequestedRing: (k: RingKey) => requested === k,
    onRingChanged: uploader.onRingChanged,
    acceptWaterNetwork(ringKey: RingKey, provinceId: number, data: ArrayBuffer): void {
      // Share the already-generated province buffer with overview inland-water if active.
      if (inland && inlandKey === ringKey && !inland.added.has(provinceId)) {
        inlandQueue.push(data);
        inlandDrainTimer ??= setTimeout(drainInland, 0);
      }
    },
    requestOverview,
    stopOverview,
    safePatchOverview: (patches: readonly OverviewTexelPatch[]) =>
      uploader.safePatchOverview(patches),
    reuploadPlainBands: uploader.reuploadPlainBands,
    reuploadTintedBands: uploader.reuploadTintedBands,
  };
}
