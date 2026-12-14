// Terrain tile streaming over @arcward/transport's JobPool<GenJob, GenResult>.
//
// Responsibilities:
// - Requests missing tiles prioritized by screen size and distance (with hole-filling coarse
//   roots prioritized ahead of fine leaves when a region has no resident ancestor yet).
// - Reprioritises queued requests as the camera moves and cancels requests that leave view.
// - Uploads completed tiles within the frame's uploadBytesPerFrame budget.
// - Resolves every selected tile to itself or its nearest resident ancestor (exact sub-tile
//   UV bounds) so terrain never shows holes while finer tiles stream in.
// - Shaped with TileJobClient (per-kind queue seam) and optional TileStore (OPFS cache seam,
//   docs/design/24) so both slot in later without rewriting streaming logic.
import {
  type GenJob,
  type GenResult,
  parentKey,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyString,
  tilesMetric,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { CancelledError } from '@arcward/transport';
import { type CraftLookaheadVector, velocityBiasedTilePriority } from '../craft/lookahead.ts';
import { deltaAlong } from '../frame/view.ts';
import { TILE_UPLOAD_BYTES, type TileLayerPool, type TileSlot, UploadBudget } from './cache.ts';
import { maxTerrainLevelForCircumference, type SelectedTile } from './select.ts';

const PREFETCH_PRIORITY_BASE = 20_000;
const SURROUND_ROOT_PRIORITY_BASE = -2_000;
const PREFETCH_INFLIGHT_RATIO = 0.85;
const LATENCY_WINDOW = 128;

/** Structural subset of JobPool<GenJob, GenResult> (allows per-kind priority queues later). */
export interface TileJobClient {
  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> };
  reprioritise(id: number, priority: number): void;
  cancel(id: number): void;
}

/** Optional persistent/worker tile cache seam (OPFS cache slots in here in a follow-up task). */
export interface TileStore {
  get(ringKey: RingKey, key: TileKey): Promise<TileData | null>;
  put(ringKey: RingKey, data: TileData): void;
}

export interface TileStreamerOptions {
  /** Optional persistent cache checked before submitting a worker job. */
  store?: TileStore;
  /** Maximum simultaneous queued + in-flight requests to avoid flooding workers on fast turns. */
  maxOutstanding?: number;
}

/**
 * Optional craft velocity-predictive bias passed by `TerrainPass` when `?flags=craft` is active
 * (`#1101`). Omitted or `lookahead.active === false` preserves exact default radial streaming.
 */
export interface CraftTileBiasContext {
  readonly lookahead: Readonly<CraftLookaheadVector>;
  readonly viewPos: Pick<RingPos, 'ts0' | 's' | 'u'>;
}

function applyCraftTileBias(
  basePriority: number,
  key: TileKey,
  craftBias: CraftTileBiasContext | null | undefined,
  ring: RingSpec,
): number {
  if (!craftBias?.lookahead.active) return basePriority;
  const scale0 = 1 << key.level;
  const edgeM = tileEdgeM(key.level);
  const centerTs0 = key.ts * scale0 + (scale0 >> 1);
  const centerS = key.level === 0 ? TILE_BASE_M * 0.5 : 0;
  const dS = deltaAlong(
    craftBias.viewPos.ts0,
    craftBias.viewPos.s,
    centerTs0,
    centerS,
    ring.circumferenceM,
  );
  const dU = (key.tu + 0.5) * edgeM - craftBias.viewPos.u;
  return velocityBiasedTilePriority(basePriority, dS, dU, craftBias.lookahead);
}

export interface ResolvedDrawTile {
  selected: SelectedTile;
  residentLayer: number;
  residentLevel: number;
  uvOffsetS: number;
  uvOffsetU: number;
  uvScale: number;
  minH: number;
  maxH: number;
}

export interface TileStreamStats {
  requested: number;
  completed: number;
  cancelled: number;
  failed: number;
  uploaded: number;
  storeHits: number;
  inFlight: number;
  readyQueue: number;
  fallbackDraws: number;
  missingDraws: number;
  lastRequestToVisibleMs: number;
  totalRequestToVisibleMs: number;
  visibleSamples: number;
  staleDropped: number;
  prefetchRequested: number;
  prefetchHits: number;
  requestToVisibleP95Ms: number;
}

interface PendingRequest {
  /** JobPool id, or -1 while checking TileStore before worker submission. */
  id: number;
  key: TileKey;
  keyStr: string;
  ringKey: RingKey;
  priority: number;
  requestedAtMs: number;
  cancelled: boolean;
  isFallback: boolean;
  isPrefetch: boolean;
}

interface ReadyTile {
  data: TileData;
  keyStr: string;
  priority: number;
  requestedAtMs: number;
  isFallback: boolean;
  isPrefetch: boolean;
}

interface WantedEntry {
  key: TileKey;
  keyStr: string;
  priority: number;
  isSelectedLeaf: boolean;
  isFallback: boolean;
  isPrefetch: boolean;
}

/**
 * Directional center-of-view weight (`[0.05, 1.0]`) from `viewDot` cosine (`[-1, 1]`).
 * Center-of-view tiles (`viewDot = 1`) receive full weight (`1.0`); peripheral tiles
 * taper smoothly to `0.35` at 90 degrees and `0.05` behind the camera.
 */
export function viewDotWeight(viewDot = 1): number {
  const d = Number.isFinite(viewDot) ? Math.max(-1, Math.min(1, viewDot)) : 1;
  return d >= 0 ? 0.35 + 0.65 * d : Math.max(0.05, 0.35 + 0.3 * d);
}

/** Priority score `(screenPx * viewDotWeight) / max(1, distMeters)` (higher = more urgent). */
export function tileRequestScore(distanceM: number, screenPx: number, viewDot = 1): number {
  const safePx = Math.max(1, Number.isFinite(screenPx) ? screenPx : 1);
  const safeDist = Math.max(1, Number.isFinite(distanceM) ? distanceM : 1);
  return (safePx * viewDotWeight(viewDot)) / safeDist;
}

/**
 * Priority for a desired tile (lower runs first in JobPool): derived monotonically from
 * `1 / ((screenPx * viewDotWeight) / max(1, distMeters))` so closer, larger-SSE,
 * center-of-view tiles always run first while staying bounded above fallback roots.
 */
export function tileRequestPriority(distanceM: number, screenPx: number, viewDot = 1): number {
  const weight = viewDotWeight(viewDot);
  const safePx = Math.max(1, Number.isFinite(screenPx) ? screenPx : 1);
  const score = tileRequestScore(distanceM, safePx, viewDot);
  return 1 / Math.max(1e-6, score) - Math.min(100, safePx * weight * 0.01);
}

/** Priority for a hole-filling coarse root when no ancestor is resident yet (always runs first). */
function fallbackRootPriority(level: number, distanceM: number, viewDot = 1): number {
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  return -10_000 - level * 100 + safeDist * 1e-4 - viewDotWeight(viewDot) * 10;
}

export class TileStreamer {
  #pool: TileJobClient | null;
  readonly #store: TileStore | undefined;
  readonly #maxOutstanding: number;
  readonly #inFlight = new Map<string, PendingRequest>();
  readonly #ready = new Map<string, ReadyTile>();
  readonly #wanted = new Map<string, WantedEntry>();
  readonly #wantedList: WantedEntry[] = [];
  readonly #readyList: ReadyTile[] = [];
  readonly #draws: ResolvedDrawTile[] = [];
  readonly #exactLayers = new Set<number>();
  readonly #protectedRootLayers = new Set<number>();
  readonly #fallbackDeps = new Map<number, number>();
  readonly #missingFallbackLayer = new Map<string, number>();
  readonly #uploadBudget = new UploadBudget(0);
  readonly #failedUntil = new Map<string, number>();
  readonly #prefetchedKeys = new Set<string>();
  readonly #latSamples = new Float64Array(LATENCY_WINDOW);
  readonly #latSort = new Float64Array(LATENCY_WINDOW);
  #latHead = 0;
  #latCount = 0;
  #ringKey: RingKey = '';
  #epoch = 0;

  readonly stats: TileStreamStats = {
    requested: 0,
    completed: 0,
    cancelled: 0,
    failed: 0,
    uploaded: 0,
    storeHits: 0,
    inFlight: 0,
    readyQueue: 0,
    fallbackDraws: 0,
    missingDraws: 0,
    lastRequestToVisibleMs: 0,
    totalRequestToVisibleMs: 0,
    visibleSamples: 0,
    staleDropped: 0,
    prefetchRequested: 0,
    prefetchHits: 0,
    requestToVisibleP95Ms: 0,
  };

  constructor(pool: TileJobClient | null, opts: TileStreamerOptions = {}) {
    this.#pool = pool;
    this.#store = opts.store;
    const rawMax = opts.maxOutstanding;
    this.#maxOutstanding =
      rawMax !== undefined && Number.isFinite(rawMax) ? Math.max(4, Math.floor(rawMax)) : 96;
  }

  get pool(): TileJobClient | null {
    return this.#pool;
  }

  /** Attaches or swaps the underlying JobPool<GenJob, GenResult>. Cancels old requests. */
  setPool(pool: TileJobClient | null): void {
    if (pool === this.#pool) return;
    this.reset();
    this.#pool = pool;
  }

  /** Cancels all pending requests and clears queued completions (call on ring change or destroy). */
  reset(): void {
    this.#epoch++;
    for (const req of this.#inFlight.values()) {
      req.cancelled = true;
      if (req.id >= 0 && this.#pool) {
        this.#pool.cancel(req.id);
        this.stats.cancelled++;
      }
    }
    this.#inFlight.clear();
    this.#ready.clear();
    this.#failedUntil.clear();
    this.#prefetchedKeys.clear();
    this.stats.inFlight = 0;
    this.stats.readyQueue = 0;
  }

  /**
   * One frame of streaming:
   * 1. Touch resident tiles & ancestors so uploads cannot evict layers used this frame,
   *    and pre-seed velocity look-ahead tiles (without pinning LRU for prefetch-only entries).
   * 2. Identify missing tiles (+ coarse fallback roots for uncovered regions).
   * 3. Cancel requests that left the view; submit/reprioritise wanted tiles.
   * 4. Upload completed tiles into `cache` up to `uploadBytesPerFrame`, skipping stale/low-priority
   *    uploads when cache is under pressure.
   * 5. Resolve each selected tile to itself or its nearest resident parent.
   */
  update(
    selected: readonly SelectedTile[],
    cache: TileLayerPool,
    ring: RingSpec,
    ringKey: RingKey,
    frame: number,
    nowMs: number,
    uploadBytesPerFrame: number,
    onUpload?: (layer: number, data: TileData) => void,
    selectedCount: number = selected.length,
    prefetch?: readonly SelectedTile[],
    prefetchCount: number = prefetch?.length ?? 0,
    craftBias?: CraftTileBiasContext | null,
  ): readonly ResolvedDrawTile[] {
    if (this.#ringKey !== ringKey) {
      this.reset();
      this.#ringKey = ringKey;
    }

    const safeNowMs = Number.isFinite(nowMs) ? nowMs : performance.now();
    const safeSelectedCount = Number.isFinite(selectedCount)
      ? Math.min(selected.length, Math.max(0, Math.floor(selectedCount)))
      : selected.length;
    const safePrefetchCount = prefetch
      ? Number.isFinite(prefetchCount)
        ? Math.min(prefetch.length, Math.max(0, Math.floor(prefetchCount)))
        : prefetch.length
      : 0;

    const wanted = this.#wanted;
    wanted.clear();
    const exactLayers = this.#exactLayers;
    const protectedRootLayers = this.#protectedRootLayers;
    const fallbackDeps = this.#fallbackDeps;
    const missingFallbackLayer = this.#missingFallbackLayer;
    exactLayers.clear();
    protectedRootLayers.clear();
    fallbackDeps.clear();
    missingFallbackLayer.clear();

    const rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);

    // 1. Touch resident tiles & nearest resident ancestors; collect missing tiles and track
    //    fallback-only dependency counts so ready leaves can safely replace fallbacks once
    //    their dependents are covered (preventing cache-pinning deadlocks).
    for (let i = 0; i < safeSelectedCount; i++) {
      const sel = selected[i] as SelectedTile;
      const keyStr = tileKeyString(sel.key);
      const exact = cache.touchByString(keyStr, ringKey, frame);
      if (exact) {
        exactLayers.add(exact.layer);
        if (this.#prefetchedKeys.delete(keyStr)) {
          this.stats.prefetchHits++;
        }
        // Keep active quadrant's coarse root resident when pool has capacity so
        // rapid turns/motion never lose fallback coverage and trigger visible holes.
        if (cache.capacity >= 64 && sel.key.level < rootLevel) {
          // Keep the immediate parent L+1 warm (and prefetch if missing) whenever any corner
          // of the tile enters its morph band so octave transitions stay morphed without snapping (#1055, #6278).
          const needsMorphParent =
            sel.morph > 0 ||
            sel.distanceM + tileEdgeM(sel.key.level) * Math.SQRT2 >= sel.morphStart;
          if (cache.capacity >= 128 && cache.size < cache.capacity - 16 && needsMorphParent) {
            const pKey = parentKey(sel.key);
            const pKeyStr = tileKeyString(pKey);
            const pSlot = cache.touchByString(pKeyStr, ringKey, frame);
            if (pSlot) {
              protectedRootLayers.add(pSlot.layer);
            } else if (cache.size < cache.capacity - 24) {
              const pPrio = applyCraftTileBias(
                tileRequestPriority(sel.distanceM, sel.screenPx, sel.viewDot) + 50,
                pKey,
                craftBias,
                ring,
              );
              this.#recordWanted(pKey, pKeyStr, pPrio, false, false, true);
            }
          }
          let root: TileKey = sel.key;
          while (root.level < rootLevel) {
            root = parentKey(root);
          }
          const rootSlot = cache.touchByString(tileKeyString(root), ringKey, frame);
          if (rootSlot) protectedRootLayers.add(rootSlot.layer);
        }
        continue;
      }

      // Exact tile is missing: find nearest resident ancestor and pin it for this frame.
      const ancestor = this.#findResidentAncestor(sel.key, ringKey, cache, frame, rootLevel);
      if (ancestor) {
        missingFallbackLayer.set(keyStr, ancestor.layer);
        fallbackDeps.set(ancestor.layer, (fallbackDeps.get(ancestor.layer) ?? 0) + 1);
      }
      const prio = applyCraftTileBias(
        tileRequestPriority(sel.distanceM, sel.screenPx, sel.viewDot),
        sel.key,
        craftBias,
        ring,
      );
      this.#recordWanted(sel.key, keyStr, prio, true, false, false);

      // If NO ancestor is resident yet, also request the coarse root with hole-filling
      // urgency so a complete fallback covers the viewport within a few ms.
      if (!ancestor && sel.key.level < rootLevel) {
        let root: TileKey = sel.key;
        while (root.level < rootLevel) {
          root = parentKey(root);
        }
        const rootStr = tileKeyString(root);
        if (!cache.getByString(rootStr, ringKey)) {
          this.#recordWanted(
            root,
            rootStr,
            fallbackRootPriority(root.level, sel.distanceM, sel.viewDot),
            false,
            true,
            false,
          );
        }
      }
    }

    // 1b. Pre-seed motion-vector look-ahead tiles (2-4 s ahead) using read-only residency
    //     checks so current-frame LRU pinning is untouched and active tiles keep priority.
    //     Surrounding root-level horizon roots (only when cache.capacity >= 64) are kept touched
    //     and prioritized ahead of prefetch children so camera whips never expose empty holes.
    if (prefetch && safePrefetchCount > 0) {
      for (let i = 0; i < safePrefetchCount; i++) {
        const pf = prefetch[i] as SelectedTile;
        const pfStr = tileKeyString(pf.key);
        const isSurroundRoot = cache.capacity >= 64 && pf.key.level === rootLevel;
        const residentPf = isSurroundRoot
          ? cache.touchByString(pfStr, ringKey, frame)
          : cache.getByString(pfStr, ringKey);
        if (residentPf) {
          if (isSurroundRoot) protectedRootLayers.add(residentPf.layer);
          continue;
        }
        const existingWanted = wanted.get(pfStr);
        if (existingWanted) {
          if (!existingWanted.isFallback) {
            const p = existingWanted.priority;
            existingWanted.priority = Math.max(-200, p < 0 ? p * 1.15 : p * 0.85);
          }
          continue;
        }
        const pfBase = tileRequestPriority(pf.distanceM, pf.screenPx, pf.viewDot);
        const pfPrio = isSurroundRoot
          ? SURROUND_ROOT_PRIORITY_BASE + pfBase
          : PREFETCH_PRIORITY_BASE + applyCraftTileBias(pfBase, pf.key, craftBias, ring);
        this.#recordWanted(pf.key, pfStr, pfPrio, false, false, !isSurroundRoot);
      }
    }

    // 2. Cancel in-flight jobs that left the view or belong to a different ring.
    for (const [k, req] of this.#inFlight) {
      if (req.ringKey !== ringKey || !wanted.has(k)) {
        req.cancelled = true;
        if (req.id >= 0 && this.#pool) {
          this.#pool.cancel(req.id);
        }
        this.#inFlight.delete(k);
        this.stats.cancelled++;
      }
    }

    // Drop stale ready tiles that are no longer wanted (saves UploadBudget and cache churn).
    for (const [k, item] of this.#ready) {
      if (item.data.ringKey !== ringKey || !wanted.has(k)) {
        this.#ready.delete(k);
        this.stats.staleDropped++;
      } else {
        const w = wanted.get(k);
        if (w) {
          item.priority = w.priority;
          item.isFallback = w.isFallback;
          item.isPrefetch = w.isPrefetch;
        }
      }
    }

    // 3. Upload completed tiles within uploadBytesPerFrame, active visible before prefetch.
    let uploadedThisFrame = 0;
    let uploadedVisibleThisFrame = 0;
    if (this.#ready.size > 0) {
      this.#readyList.length = 0;
      let activeReadyRemaining = 0;
      for (const item of this.#ready.values()) {
        this.#readyList.push(item);
        if (!item.isPrefetch) activeReadyRemaining++;
      }
      this.#readyList.sort((a, b) => a.priority - b.priority);

      this.#uploadBudget.setLimit(uploadBytesPerFrame);
      this.#uploadBudget.beginFrame();
      let cacheUnderPressure = false;

      for (let i = 0; i < this.#readyList.length; i++) {
        const item = this.#readyList[i] as ReadyTile;
        if (!item.isPrefetch) activeReadyRemaining--;
        if (item.isPrefetch && (cacheUnderPressure || activeReadyRemaining > 0)) {
          if (cacheUnderPressure) {
            this.#ready.delete(item.keyStr);
            this.stats.staleDropped++;
          }
          continue;
        }
        if (item.isPrefetch && cache.capacity <= safeSelectedCount) {
          this.#ready.delete(item.keyStr);
          this.stats.staleDropped++;
          continue;
        }
        if (!this.#uploadBudget.canConsume(TILE_UPLOAD_BYTES)) break;

        const fbLayer = missingFallbackLayer.get(item.keyStr);
        let slot = cache.allocate(item.data, frame);
        if (
          !slot &&
          !item.isPrefetch &&
          fbLayer !== undefined &&
          !exactLayers.has(fbLayer) &&
          !protectedRootLayers.has(fbLayer)
        ) {
          // If this tile is the last remaining draw depending on a fallback-only ancestor,
          // unpin that fallback so the exact leaf can replace it in place.
          if ((fallbackDeps.get(fbLayer) ?? 0) <= 1) {
            cache.unpinLayer(fbLayer, frame);
            slot = cache.allocate(item.data, frame);
          }
        }
        if (!slot) {
          if (!item.isPrefetch) {
            cacheUnderPressure = true;
          } else {
            this.#ready.delete(item.keyStr);
            this.stats.staleDropped++;
          }
          continue;
        }
        this.#uploadBudget.tryConsume(TILE_UPLOAD_BYTES);
        onUpload?.(slot.layer, item.data);
        const w = wanted.get(item.keyStr);
        if (w?.isSelectedLeaf) exactLayers.add(slot.layer);
        if (cache.capacity >= 64 && item.data.key.level === rootLevel) {
          protectedRootLayers.add(slot.layer);
        }
        if (fbLayer !== undefined) {
          const remaining = (fallbackDeps.get(fbLayer) ?? 1) - 1;
          fallbackDeps.set(fbLayer, remaining);
          missingFallbackLayer.delete(item.keyStr);
          if (remaining <= 0 && !exactLayers.has(fbLayer) && !protectedRootLayers.has(fbLayer)) {
            cache.unpinLayer(fbLayer, frame);
          }
        }
        this.#ready.delete(item.keyStr);
        wanted.delete(item.keyStr);
        uploadedThisFrame++;
        this.stats.uploaded++;
        if (item.isPrefetch) {
          this.#prefetchedKeys.add(item.keyStr);
        } else {
          this.#prefetchedKeys.delete(item.keyStr);
          uploadedVisibleThisFrame++;
          const dt = Math.max(0, safeNowMs - item.requestedAtMs);
          this.stats.lastRequestToVisibleMs = dt;
          this.stats.totalRequestToVisibleMs += dt;
          this.stats.visibleSamples++;
          this.#recordLatency(dt);
        }
      }
      this.#readyList.length = 0;
    }

    // 4. Submit missing wanted tiles (or reprioritise queued ones) up to maxOutstanding.
    if (wanted.size > 0 && (this.#pool || this.#store)) {
      this.#wantedList.length = 0;
      for (const entry of wanted.values()) this.#wantedList.push(entry);
      this.#wantedList.sort((a, b) => a.priority - b.priority);

      const prefetchCap = Math.max(4, Math.floor(this.#maxOutstanding * PREFETCH_INFLIGHT_RATIO));
      for (let i = 0; i < this.#wantedList.length; i++) {
        const entry = this.#wantedList[i] as WantedEntry;
        if (this.#ready.has(entry.keyStr)) continue;

        const existing = this.#inFlight.get(entry.keyStr);
        if (existing) {
          existing.isFallback = entry.isFallback;
          existing.isPrefetch = entry.isPrefetch;
          if (
            existing.id >= 0 &&
            this.#pool &&
            Math.abs(existing.priority - entry.priority) > 0.5
          ) {
            existing.priority = entry.priority;
            this.#pool.reprioritise(existing.id, entry.priority);
          }
          continue;
        }

        if (entry.isPrefetch && this.#inFlight.size >= prefetchCap) continue;

        if (this.#inFlight.size >= this.#maxOutstanding) {
          const displaced = this.#evictLowestPriorityInFlight(entry);
          if (!displaced) {
            if (!entry.isFallback) break;
            continue;
          }
        }
        const retryAt = this.#failedUntil.get(entry.keyStr);
        if (retryAt !== undefined && safeNowMs < retryAt) continue;

        this.#requestTile(entry, ringKey, safeNowMs);
      }
      this.#wantedList.length = 0;
    }

    if (uploadedVisibleThisFrame > 0) {
      this.#updateLatencyP95();
    }

    // 5. Resolve draw list: exact resident tile or nearest resident parent (zero holes!).
    let drawCount = 0;
    let fallbackDraws = 0;
    let missingDraws = 0;

    for (let i = 0; i < safeSelectedCount; i++) {
      const sel = selected[i] as SelectedTile;
      const exact = cache.touch(sel.key, ringKey, frame);
      if (exact) {
        this.#setDraw(drawCount++, sel, exact, 0, 0, 1);
        continue;
      }
      const ancestor = this.#findResidentAncestor(sel.key, ringKey, cache, frame, rootLevel);
      if (ancestor) {
        const deltaLevel = ancestor.level - sel.key.level;
        const div = 1 << deltaLevel;
        const uvScale = 1 / div;
        const subS = sel.key.ts - ancestor.ts * div;
        const subU = sel.key.tu - ancestor.tu * div;
        this.#setDraw(drawCount++, sel, ancestor, subS * uvScale, subU * uvScale, uvScale);
        fallbackDraws++;
      } else {
        missingDraws++;
      }
    }
    this.#draws.length = drawCount;

    this.stats.inFlight = this.#inFlight.size;
    this.stats.readyQueue = this.#ready.size;
    this.stats.fallbackDraws = fallbackDraws;
    this.stats.missingDraws = missingDraws;

    if (uploadedThisFrame > 0) obs.count(tilesMetric('uploaded'), uploadedThisFrame);
    obs.gauge(tilesMetric('resident'), cache.size);
    obs.gauge(tilesMetric('queued'), this.#inFlight.size);

    return this.#draws;
  }

  #recordWanted(
    key: TileKey,
    keyStr: string,
    priority: number,
    isSelectedLeaf: boolean,
    isFallback: boolean,
    isPrefetch: boolean,
  ): void {
    const prev = this.#wanted.get(keyStr);
    if (!prev) {
      this.#wanted.set(keyStr, {
        key: { level: key.level, ts: key.ts, tu: key.tu },
        keyStr,
        priority,
        isSelectedLeaf,
        isFallback,
        isPrefetch,
      });
    } else {
      if (priority < prev.priority) prev.priority = priority;
      if (isSelectedLeaf) prev.isSelectedLeaf = true;
      if (isFallback) prev.isFallback = true;
      if (!isPrefetch) prev.isPrefetch = false;
    }
  }

  #findResidentAncestor(
    key: TileKey,
    ringKey: RingKey,
    cache: TileLayerPool,
    frame: number,
    rootLevel: number,
  ): TileSlot | null {
    let cur = key;
    while (cur.level < rootLevel) {
      cur = parentKey(cur);
      const hit = cache.touch(cur, ringKey, frame);
      if (hit) return hit;
    }
    return null;
  }

  #recordLatency(dt: number): void {
    this.#latSamples[this.#latHead] = dt;
    this.#latHead = (this.#latHead + 1) % LATENCY_WINDOW;
    if (this.#latCount < LATENCY_WINDOW) this.#latCount++;
  }

  #updateLatencyP95(): void {
    const n = this.#latCount;
    if (n <= 0) {
      this.stats.requestToVisibleP95Ms = 0;
      return;
    }
    for (let i = 0; i < n; i++) {
      this.#latSort[i] = this.#latSamples[i] as number;
    }
    const view = this.#latSort.subarray(0, n);
    view.sort();
    const idx = Math.min(n - 1, Math.floor((n - 1) * 0.95));
    this.stats.requestToVisibleP95Ms = view[idx] ?? 0;
  }

  #evictLowestPriorityInFlight(entry: WantedEntry): boolean {
    if (entry.isPrefetch) return false;
    let worst: PendingRequest | null = null;
    for (const req of this.#inFlight.values()) {
      if (entry.isFallback) {
        if (req.isFallback && req.priority <= entry.priority) continue;
        if (
          !worst ||
          (!req.isFallback && worst.isFallback) ||
          (req.isFallback === worst.isFallback && req.priority > worst.priority)
        ) {
          worst = req;
        }
      } else {
        if (req.isFallback) continue;
        if (!req.isPrefetch && req.priority <= entry.priority + 0.5) continue;
        if (
          !worst ||
          (req.isPrefetch && !worst.isPrefetch) ||
          (req.isPrefetch === worst.isPrefetch && req.priority > worst.priority)
        ) {
          worst = req;
        }
      }
    }
    if (!worst) return false;
    worst.cancelled = true;
    if (worst.id >= 0 && this.#pool) {
      this.#pool.cancel(worst.id);
    }
    this.#inFlight.delete(worst.keyStr);
    this.stats.cancelled++;
    return true;
  }

  #requestTile(entry: WantedEntry, ringKey: RingKey, nowMs: number): void {
    const epoch = this.#epoch;
    const req: PendingRequest = {
      id: -1,
      key: entry.key,
      keyStr: entry.keyStr,
      ringKey,
      priority: entry.priority,
      requestedAtMs: nowMs,
      cancelled: false,
      isFallback: entry.isFallback,
      isPrefetch: entry.isPrefetch,
    };
    this.#inFlight.set(entry.keyStr, req);
    this.stats.requested++;
    if (entry.isPrefetch) this.stats.prefetchRequested++;

    const submitToPool = (): void => {
      if (req.cancelled || epoch !== this.#epoch) return;
      if (!this.#pool) {
        this.#inFlight.delete(entry.keyStr);
        return;
      }
      let submitted: { id: number; result: Promise<GenResult> };
      try {
        submitted = this.#pool.submit({ kind: 'genTile', ringKey, key: entry.key }, req.priority);
      } catch (err) {
        this.#inFlight.delete(entry.keyStr);
        this.stats.inFlight = this.#inFlight.size;
        this.stats.failed++;
        this.#failedUntil.set(entry.keyStr, performance.now() + 2000);
        obs.error(err, { kind: 'terrain.tile', key: entry.keyStr });
        return;
      }
      const { id, result } = submitted;
      req.id = id;
      result.then(
        (res) => {
          if (req.cancelled || epoch !== this.#epoch) return;
          this.#inFlight.delete(entry.keyStr);
          if (res.kind !== 'tile') return;
          this.stats.completed++;
          try {
            this.#store?.put(ringKey, res.data);
          } catch {
            // Best-effort persistent cache must not drop completed tile uploads.
          }
          this.#ready.set(entry.keyStr, {
            data: res.data,
            keyStr: entry.keyStr,
            priority: req.priority,
            requestedAtMs: req.requestedAtMs,
            isFallback: req.isFallback,
            isPrefetch: req.isPrefetch,
          });
        },
        (err) => {
          if (req.cancelled || epoch !== this.#epoch) return;
          this.#inFlight.delete(entry.keyStr);
          if (err instanceof CancelledError) return;
          this.stats.failed++;
          this.#failedUntil.set(entry.keyStr, performance.now() + 2000);
          obs.error(err, { kind: 'terrain.tile', key: entry.keyStr });
        },
      );
    };

    if (this.#store) {
      this.#store.get(ringKey, entry.key).then(
        (cached) => {
          if (req.cancelled || epoch !== this.#epoch) return;
          if (cached) {
            this.#inFlight.delete(entry.keyStr);
            this.stats.storeHits++;
            this.stats.completed++;
            this.#ready.set(entry.keyStr, {
              data: cached,
              keyStr: entry.keyStr,
              priority: req.priority,
              requestedAtMs: req.requestedAtMs,
              isFallback: req.isFallback,
              isPrefetch: req.isPrefetch,
            });
            return;
          }
          submitToPool();
        },
        () => submitToPool(),
      );
    } else {
      submitToPool();
    }
  }

  #setDraw(
    index: number,
    selected: SelectedTile,
    slot: TileSlot,
    uvOffsetS: number,
    uvOffsetU: number,
    uvScale: number,
  ): void {
    let d = this.#draws[index];
    if (!d) {
      d = {
        selected,
        residentLayer: slot.layer,
        residentLevel: slot.level,
        uvOffsetS,
        uvOffsetU,
        uvScale,
        minH: slot.minH,
        maxH: slot.maxH,
      };
      this.#draws[index] = d;
    } else {
      d.selected = selected;
      d.residentLayer = slot.layer;
      d.residentLevel = slot.level;
      d.uvOffsetS = uvOffsetS;
      d.uvOffsetU = uvOffsetU;
      d.uvScale = uvScale;
      d.minH = slot.minH;
      d.maxH = slot.maxH;
    }
  }
}
