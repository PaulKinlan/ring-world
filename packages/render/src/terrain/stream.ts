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
  type RingSpec,
  TILE_LEVELS,
  type TileData,
  type TileKey,
  tileKeyString,
  tilesMetric,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { CancelledError } from '@arcward/transport';
import { TILE_UPLOAD_BYTES, type TileLayerPool, type TileSlot, UploadBudget } from './cache.ts';
import type { SelectedTile } from './select.ts';

const MAX_LEVEL = TILE_LEVELS - 1;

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
}

interface ReadyTile {
  data: TileData;
  keyStr: string;
  priority: number;
  requestedAtMs: number;
}

interface WantedEntry {
  key: TileKey;
  keyStr: string;
  priority: number;
  isSelectedLeaf: boolean;
}

function canonicalSpecValue(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString(16).padStart(16, '0');
  if (Array.isArray(v)) return v.map(canonicalSpecValue);
  if (typeof v === 'object' && v !== null) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      out[k] = canonicalSpecValue((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

/**
 * Deterministic fallback ring key when @arcward/ringspec's ringKey isn't supplied yet
 * (workaround for issue #149 until @arcward/ringspec or FrameContext provides ringKey).
 * Covers every generation-affecting RingSpec field (all fields except display `name`),
 * mirroring packages/ringspec/src/key.ts so changing rimWallHeightM, oceanFraction, etc.
 * always invalidates resident tiles and cancels stale requests.
 */
export function fallbackRingKey(ring: RingSpec): RingKey {
  const { name: _name, ...built } = ring;
  return JSON.stringify(canonicalSpecValue(built));
}

/** Priority for a desired tile (lower runs first in JobPool): closer & larger on screen wins. */
export function tileRequestPriority(distanceM: number, screenPx: number): number {
  const safePx = Math.max(1, screenPx);
  return distanceM / safePx - safePx * 0.01;
}

/** Priority for a hole-filling coarse root when no ancestor is resident yet (always runs first). */
function fallbackRootPriority(level: number, distanceM: number): number {
  return -10_000 - level * 100 + distanceM * 1e-4;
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
  readonly #fallbackDeps = new Map<number, number>();
  readonly #missingFallbackLayer = new Map<string, number>();
  readonly #uploadBudget = new UploadBudget(0);
  readonly #failedUntil = new Map<string, number>();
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
  };

  constructor(pool: TileJobClient | null, opts: TileStreamerOptions = {}) {
    this.#pool = pool;
    this.#store = opts.store;
    this.#maxOutstanding = Math.max(4, opts.maxOutstanding ?? 96);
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
    this.stats.inFlight = 0;
    this.stats.readyQueue = 0;
  }

  /**
   * One frame of streaming:
   * 1. Touch resident tiles & ancestors so uploads cannot evict layers used this frame.
   * 2. Identify missing tiles (+ coarse fallback roots for uncovered regions).
   * 3. Cancel requests that left the view; submit/reprioritise wanted tiles.
   * 4. Upload completed tiles into `cache` up to `uploadBytesPerFrame`.
   * 5. Resolve each selected tile to itself or its nearest resident parent.
   */
  update(
    selected: readonly SelectedTile[],
    cache: TileLayerPool,
    _ring: RingSpec,
    ringKey: RingKey,
    frame: number,
    nowMs: number,
    uploadBytesPerFrame: number,
    onUpload?: (layer: number, data: TileData) => void,
    selectedCount: number = selected.length,
  ): readonly ResolvedDrawTile[] {
    if (this.#ringKey !== ringKey) {
      this.reset();
      this.#ringKey = ringKey;
    }

    const wanted = this.#wanted;
    wanted.clear();
    const exactLayers = this.#exactLayers;
    const fallbackDeps = this.#fallbackDeps;
    const missingFallbackLayer = this.#missingFallbackLayer;
    exactLayers.clear();
    fallbackDeps.clear();
    missingFallbackLayer.clear();

    // 1. Touch resident tiles & nearest resident ancestors; collect missing tiles and track
    //    fallback-only dependency counts so ready leaves can safely replace fallbacks once
    //    their dependents are covered (preventing cache-pinning deadlocks).
    for (let i = 0; i < selectedCount; i++) {
      const sel = selected[i] as SelectedTile;
      const keyStr = tileKeyString(sel.key);
      const exact = cache.touchByString(keyStr, ringKey, frame);
      if (exact) {
        exactLayers.add(exact.layer);
        continue;
      }

      // Exact tile is missing: find nearest resident ancestor and pin it for this frame.
      const ancestor = this.#findResidentAncestor(sel.key, ringKey, cache, frame);
      if (ancestor) {
        missingFallbackLayer.set(keyStr, ancestor.layer);
        fallbackDeps.set(ancestor.layer, (fallbackDeps.get(ancestor.layer) ?? 0) + 1);
      }
      const prio = tileRequestPriority(sel.distanceM, sel.screenPx);
      this.#recordWanted(sel.key, keyStr, prio, true);

      // If NO ancestor is resident yet, also request the coarse root with hole-filling
      // urgency so a complete fallback covers the viewport within a few ms.
      if (!ancestor && sel.key.level < MAX_LEVEL) {
        let root: TileKey = sel.key;
        while (root.level < MAX_LEVEL) {
          root = parentKey(root);
        }
        const rootStr = tileKeyString(root);
        if (!cache.getByString(rootStr, ringKey)) {
          this.#recordWanted(root, rootStr, fallbackRootPriority(root.level, sel.distanceM), false);
        }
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

    // Drop stale ready tiles that are no longer wanted.
    for (const [k, item] of this.#ready) {
      if (item.data.ringKey !== ringKey || !wanted.has(k)) {
        this.#ready.delete(k);
      } else {
        const w = wanted.get(k);
        if (w) item.priority = w.priority;
      }
    }

    // 3. Upload completed tiles within uploadBytesPerFrame, most urgent first.
    let uploadedThisFrame = 0;
    if (this.#ready.size > 0) {
      this.#readyList.length = 0;
      for (const item of this.#ready.values()) this.#readyList.push(item);
      this.#readyList.sort((a, b) => a.priority - b.priority);

      this.#uploadBudget.setLimit(uploadBytesPerFrame);
      this.#uploadBudget.beginFrame();

      for (let i = 0; i < this.#readyList.length; i++) {
        const item = this.#readyList[i] as ReadyTile;
        if (!this.#uploadBudget.canConsume(TILE_UPLOAD_BYTES)) break;
        const fbLayer = missingFallbackLayer.get(item.keyStr);
        let slot = cache.allocate(item.data, frame);
        if (!slot && fbLayer !== undefined && !exactLayers.has(fbLayer)) {
          // If this tile is the last remaining draw depending on a fallback-only ancestor,
          // unpin that fallback so the exact leaf can replace it in place.
          if ((fallbackDeps.get(fbLayer) ?? 0) <= 1) {
            cache.unpinLayer(fbLayer, frame);
            slot = cache.allocate(item.data, frame);
          }
        }
        if (!slot) continue;
        this.#uploadBudget.tryConsume(TILE_UPLOAD_BYTES);
        onUpload?.(slot.layer, item.data);
        const w = wanted.get(item.keyStr);
        if (w?.isSelectedLeaf) exactLayers.add(slot.layer);
        if (fbLayer !== undefined) {
          const remaining = (fallbackDeps.get(fbLayer) ?? 1) - 1;
          fallbackDeps.set(fbLayer, remaining);
          missingFallbackLayer.delete(item.keyStr);
          if (remaining <= 0 && !exactLayers.has(fbLayer)) {
            cache.unpinLayer(fbLayer, frame);
          }
        }
        this.#ready.delete(item.keyStr);
        wanted.delete(item.keyStr);
        uploadedThisFrame++;
        this.stats.uploaded++;
        const dt = Math.max(0, nowMs - item.requestedAtMs);
        this.stats.lastRequestToVisibleMs = dt;
        this.stats.totalRequestToVisibleMs += dt;
        this.stats.visibleSamples++;
      }
      this.#readyList.length = 0;
    }

    // 4. Submit missing wanted tiles (or reprioritise queued ones) up to maxOutstanding.
    if (wanted.size > 0 && (this.#pool || this.#store)) {
      this.#wantedList.length = 0;
      for (const entry of wanted.values()) this.#wantedList.push(entry);
      this.#wantedList.sort((a, b) => a.priority - b.priority);

      for (let i = 0; i < this.#wantedList.length; i++) {
        const entry = this.#wantedList[i] as WantedEntry;
        if (this.#ready.has(entry.keyStr)) continue;

        const existing = this.#inFlight.get(entry.keyStr);
        if (existing) {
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

        if (this.#inFlight.size >= this.#maxOutstanding) {
          // Always allow hole-filling coarse roots or significantly higher-priority tiles
          // to displace the lowest-priority queued job so sudden altitude drops never stall.
          const displaced = this.#evictLowestPriorityInFlight(
            entry.priority < -1000 ? Number.NEGATIVE_INFINITY : entry.priority + 10,
          );
          if (!displaced && entry.priority >= -1000) break;
        }
        const retryAt = this.#failedUntil.get(entry.keyStr);
        if (retryAt !== undefined && nowMs < retryAt) continue;

        this.#requestTile(entry, ringKey, nowMs);
      }
      this.#wantedList.length = 0;
    }

    // 5. Resolve draw list: exact resident tile or nearest resident parent (zero holes!).
    let drawCount = 0;
    let fallbackDraws = 0;
    let missingDraws = 0;

    for (let i = 0; i < selectedCount; i++) {
      const sel = selected[i] as SelectedTile;
      const exact = cache.touch(sel.key, ringKey, frame);
      if (exact) {
        this.#setDraw(drawCount++, sel, exact, 0, 0, 1);
        continue;
      }
      const ancestor = this.#findResidentAncestor(sel.key, ringKey, cache, frame);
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
    obs.count(tilesMetric('resident'), cache.size);
    obs.count(tilesMetric('queued'), this.#inFlight.size);

    return this.#draws;
  }

  #recordWanted(key: TileKey, keyStr: string, priority: number, isSelectedLeaf: boolean): void {
    const prev = this.#wanted.get(keyStr);
    if (!prev) {
      this.#wanted.set(keyStr, {
        key: { level: key.level, ts: key.ts, tu: key.tu },
        keyStr,
        priority,
        isSelectedLeaf,
      });
    } else {
      if (priority < prev.priority) prev.priority = priority;
      if (isSelectedLeaf) prev.isSelectedLeaf = true;
    }
  }

  #findResidentAncestor(
    key: TileKey,
    ringKey: RingKey,
    cache: TileLayerPool,
    frame: number,
  ): TileSlot | null {
    let cur = key;
    while (cur.level < MAX_LEVEL) {
      cur = parentKey(cur);
      const hit = cache.touch(cur, ringKey, frame);
      if (hit) return hit;
    }
    return null;
  }

  #evictLowestPriorityInFlight(minPriorityToEvict: number): boolean {
    let worst: PendingRequest | null = null;
    for (const req of this.#inFlight.values()) {
      if (req.priority > minPriorityToEvict && (!worst || req.priority > worst.priority)) {
        worst = req;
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
    };
    this.#inFlight.set(entry.keyStr, req);
    this.stats.requested++;

    const submitToPool = (): void => {
      if (req.cancelled || epoch !== this.#epoch) return;
      if (!this.#pool) {
        this.#inFlight.delete(entry.keyStr);
        return;
      }
      const { id, result } = this.#pool.submit(
        { kind: 'genTile', ringKey, key: entry.key },
        req.priority,
      );
      req.id = id;
      result.then(
        (res) => {
          if (req.cancelled || epoch !== this.#epoch) return;
          this.#inFlight.delete(entry.keyStr);
          if (res.kind !== 'tile') return;
          this.stats.completed++;
          this.#store?.put(ringKey, res.data);
          this.#ready.set(entry.keyStr, {
            data: res.data,
            keyStr: entry.keyStr,
            priority: req.priority,
            requestedAtMs: req.requestedAtMs,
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
