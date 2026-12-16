// Level-2 (256 m) plant tile selection, nearest-first streaming over JobPool<GenJob, GenResult>,
// fixed-capacity LRU slot pool, uploadBytesPerFrame budgeting, and compact 16-byte GPU packing.
import { type PlantTile, type RingKey, type TileKey, tilesMetric } from '@arcward/core';
import { obs } from '@arcward/obs';
import { CancelledError } from '@arcward/transport';
import { UploadBudget } from '../terrain/cache.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import {
  type PackedTileMeta,
  packPlantTile,
  packPlantTileTs,
  type UnpackedPlantInstance,
  unpackPlantInstance,
} from './residency-pack.ts';
import { PlantTilePool, type PlantTileSlot } from './residency-pool.ts';
import {
  createPlantSelectScratch,
  type PlantSelectParams,
  type PlantSelectScratch,
  type SelectedPlantTile,
  selectPlantTilesInto,
  selectPlantTilesTs,
} from './residency-select.ts';
import {
  FAILURE_RETRY_MS,
  isPlantSpanStrictlyInOneillLand,
  isPlantSpanStrictlyInOneillWindow,
  isTreePosInOneillWindow,
  MAX_INSTANCES_PER_TILE,
  MAX_PACKED_TREE_SCALE,
  PACKED_TREE_INSTANCE_BYTES,
  PACKED_TREE_INSTANCE_U32S,
  PLANT_TILE_EDGE_M,
  type PlantOneillWindowFilter,
  qualityTreeResidencyConfig,
  type TreeResidencyConfig,
  treeOneillBandPairCount,
} from './residency-shared.ts';

export {
  createPlantSelectScratch,
  isPlantSpanStrictlyInOneillLand,
  isPlantSpanStrictlyInOneillWindow,
  isTreePosInOneillWindow,
  MAX_INSTANCES_PER_TILE,
  MAX_PACKED_TREE_SCALE,
  PACKED_TREE_INSTANCE_BYTES,
  PACKED_TREE_INSTANCE_U32S,
  type PackedTileMeta,
  PLANT_TILE_EDGE_M,
  type PlantOneillWindowFilter,
  type PlantSelectParams,
  type PlantSelectScratch,
  PlantTilePool,
  type PlantTileSlot,
  packPlantTile,
  packPlantTileTs,
  qualityTreeResidencyConfig,
  type SelectedPlantTile,
  selectPlantTilesInto,
  selectPlantTilesTs,
  type TreeResidencyConfig,
  treeOneillBandPairCount,
  type UnpackedPlantInstance,
  unpackPlantInstance,
};

export interface PlantResidencyStats {
  requested: number;
  completed: number;
  cancelled: number;
  failed: number;
  uploaded: number;
  uploadedBytes: number;
  evictions: number;
  inFlight: number;
  readyQueue: number;
  missingTiles: number;
}

export interface ResidentPlantDraw {
  selected: SelectedPlantTile;
  slot: PlantTileSlot;
}

interface PendingPlantJob {
  id: number;
  key: TileKey;
  keyStr: string;
  ringKey: RingKey;
  priority: number;
  cancelled: boolean;
}

interface ReadyPlantTile {
  data: PlantTile;
  keyStr: string;
  priority: number;
  byteLength: number;
}

export interface PlantResidencyOptions {
  capacity?: number;
  maxOutstanding?: number;
}

/**
 * Streams level-2 `genPlants` tiles nearest-first into a fixed-capacity `PlantTilePool`,
 * throttling uploads to `uploadBytesPerFrame` and cancelling stale or out-of-range requests.
 */
export class PlantResidency {
  #pool: TileJobClient | null;
  #tilePool: PlantTilePool;
  #maxOutstanding: number;
  readonly #inFlight = new Map<string, PendingPlantJob>();
  readonly #ready = new Map<string, ReadyPlantTile>();
  readonly #wantedPriority = new Map<string, number>();
  readonly #readyList: ReadyPlantTile[] = [];
  readonly #draws: ResidentPlantDraw[] = [];
  readonly #uploadBudget = new UploadBudget(0);
  readonly #failedUntil = new Map<string, number>();
  /** Resident tiles whose content changed (planted groves): fetched again, drawn meanwhile. */
  readonly #stale = new Set<string>();
  #ringKey: RingKey = '';
  #epoch = 0;

  readonly stats: PlantResidencyStats = {
    requested: 0,
    completed: 0,
    cancelled: 0,
    failed: 0,
    uploaded: 0,
    uploadedBytes: 0,
    evictions: 0,
    inFlight: 0,
    readyQueue: 0,
    missingTiles: 0,
  };

  constructor(pool: TileJobClient | null, opts: PlantResidencyOptions = {}) {
    this.#pool = pool;
    this.#tilePool = new PlantTilePool(opts.capacity ?? 192);
    this.#maxOutstanding = Math.max(4, opts.maxOutstanding ?? 48);
  }

  get pool(): PlantTilePool {
    return this.#tilePool;
  }

  get jobClient(): TileJobClient | null {
    return this.#pool;
  }

  setJobClient(pool: TileJobClient | null): void {
    if (pool === this.#pool) return;
    this.cancelPending();
    this.#pool = pool;
  }

  reconfigure(capacity: number, maxOutstanding: number): boolean {
    this.#maxOutstanding = Number.isFinite(maxOutstanding) ? Math.max(4, maxOutstanding) : 48;
    const nextCap = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
    if (nextCap === this.#tilePool.capacity) return false;
    this.reset();
    this.#tilePool = new PlantTilePool(nextCap);
    return true;
  }

  /** Cancels in-flight and queued uploads without clearing already-resident slots. */
  cancelPending(): void {
    this.#epoch++;
    for (const req of this.#inFlight.values()) {
      req.cancelled = true;
      if (this.#pool) this.#pool.cancel(req.id);
      this.stats.cancelled++;
    }
    this.#inFlight.clear();
    this.#ready.clear();
    this.#failedUntil.clear();
    this.stats.inFlight = 0;
    this.stats.readyQueue = 0;
  }

  /** Cancels all pending jobs and empties every resident slot (ring change or destroy). */
  reset(): void {
    this.cancelPending();
    this.#stale.clear();
    this.#tilePool.clear();
  }

  /**
   * Fetches the tiles `keyStrs` (`tileKeyString`) of ring `ringKey` again because what they
   * hold changed (planted groves, #5133). A resident tile keeps drawing its old plants until
   * the new ones upload into the same slot; requests already in flight are cancelled and sent
   * again; tiles not resident are untouched (they will be asked for fresh when wanted).
   */
  refreshTiles(ringKey: RingKey, keyStrs: Iterable<string>): void {
    if (ringKey !== this.#ringKey) return;
    for (const k of keyStrs) {
      const req = this.#inFlight.get(k);
      if (req) {
        req.cancelled = true;
        if (this.#pool) this.#pool.cancel(req.id);
        this.#inFlight.delete(k);
        this.stats.cancelled++;
      }
      this.#ready.delete(k);
      this.#failedUntil.delete(k);
      if (this.#tilePool.getByString(k, ringKey)) this.#stale.add(k);
    }
  }

  /**
   * Synchronously inserts a `PlantTile` into the LRU pool (for deterministic tests/workbenches).
   */
  preload(tile: PlantTile, meta: PackedTileMeta, frame: number): PlantTileSlot | null {
    if (this.#ringKey !== tile.ringKey) {
      this.reset();
      this.#ringKey = tile.ringKey;
    }
    return this.#tilePool.allocate(
      tile.key,
      tile.ringKey,
      meta.count,
      meta.minH,
      meta.maxH,
      meta.variantMaskLo,
      meta.variantMaskHi,
      frame,
    );
  }

  /**
   * One frame of residency maintenance. `selected[0..selectedCount-1]` must be sorted nearest-first.
   * `onUpload(slotIndex, tile)` packs and copies instance bytes to the GPU and returns `PackedTileMeta`.
   */
  update(
    selected: readonly SelectedPlantTile[],
    selectedCount: number,
    ringKey: RingKey,
    frame: number,
    nowMs: number,
    uploadBytesPerFrame: number,
    onUpload: (slotIndex: number, tile: PlantTile) => PackedTileMeta | undefined,
  ): readonly ResidentPlantDraw[] {
    if (this.#ringKey !== ringKey) {
      this.reset();
      this.#ringKey = ringKey;
    }

    const wantedPriority = this.#wantedPriority;
    wantedPriority.clear();

    // 1. Touch only in-view resident tiles (which already include the 512 m 360-deg near
    //    safety ring) so behind-camera distant tiles stay LRU-cached when slots are free but
    //    never pin out forward tiles at extended flying draw distances (> 3 km).
    for (let i = 0; i < selectedCount; i++) {
      const sel = selected[i] as SelectedPlantTile;
      if (!sel.inView) continue;
      const hit = this.#tilePool.touchByString(sel.keyStr, ringKey, frame);
      if (hit && (this.#stale.size === 0 || !this.#stale.has(sel.keyStr))) continue;
      // Yield to near/mid terrain refinement on the shared JobPool so ground directly under trees
      // finishes tessellating before distant level-2 plant tiles stream in.
      const prio = sel.minDistM + 2000;
      wantedPriority.set(sel.keyStr, prio);
    }

    // 2. Cancel in-flight requests for other rings or tiles that left the wanted set.
    for (const [k, req] of this.#inFlight) {
      if (req.ringKey !== ringKey || !wantedPriority.has(k)) {
        req.cancelled = true;
        if (this.#pool) this.#pool.cancel(req.id);
        this.#inFlight.delete(k);
        this.stats.cancelled++;
      }
    }

    for (const [k, item] of this.#ready) {
      const nextPrio = wantedPriority.get(k);
      if (item.data.ringKey !== ringKey || nextPrio === undefined) {
        this.#ready.delete(k);
      } else {
        item.priority = nextPrio;
      }
    }

    // 3. Upload completed tiles nearest-first within uploadBytesPerFrame.
    let uploadedThisFrame = 0;
    if (this.#ready.size > 0) {
      this.#readyList.length = 0;
      for (const item of this.#ready.values()) this.#readyList.push(item);
      this.#readyList.sort((a, b) => a.priority - b.priority);

      this.#uploadBudget.setLimit(uploadBytesPerFrame);
      this.#uploadBudget.beginFrame();

      for (let i = 0; i < this.#readyList.length; i++) {
        const item = this.#readyList[i] as ReadyPlantTile;
        // Empty tiles consume 0 upload bytes so clearing regions retire immediately.
        const cost = item.byteLength;
        if (cost > 0 && !this.#uploadBudget.canConsume(cost)) {
          // Ensure a single oversized tile larger than the frame cap can still land on an empty frame.
          if (this.#uploadBudget.usedBytes > 0) break;
        }
        const wasResident = this.#tilePool.getByString(item.keyStr, ringKey) !== null;
        const slot = this.#tilePool.allocate(
          item.data.key,
          item.data.ringKey,
          0,
          0,
          0,
          0,
          0,
          frame,
          item.keyStr,
        );
        if (!slot) break;
        if (!wasResident && nowMs > 0) slot.uploadedAtMs = nowMs;
        const meta = onUpload(slot.slot, item.data);
        if (meta) {
          slot.count = meta.count;
          slot.minH = meta.minH;
          slot.maxH = meta.maxH;
          slot.variantMaskLo = meta.variantMaskLo >>> 0;
          slot.variantMaskHi = meta.variantMaskHi >>> 0;
        } else {
          slot.count = Math.min(item.data.count, MAX_INSTANCES_PER_TILE);
        }
        if (cost > 0) this.#uploadBudget.tryConsume(cost);
        this.#ready.delete(item.keyStr);
        if (this.#stale.size > 0) this.#stale.delete(item.keyStr);
        wantedPriority.delete(item.keyStr);
        uploadedThisFrame++;
        this.stats.uploaded++;
        this.stats.uploadedBytes += cost;
      }
      this.#readyList.length = 0;
    }

    // 4. Submit missing visible tiles nearest-first (selected is already sorted by minDistM).
    if (this.#pool) {
      for (let i = 0; i < selectedCount; i++) {
        const sel = selected[i] as SelectedPlantTile;
        if (!sel.inView) continue;
        const prio = wantedPriority.get(sel.keyStr);
        if (prio === undefined) continue;
        if (this.#ready.has(sel.keyStr)) continue;

        const existing = this.#inFlight.get(sel.keyStr);
        if (existing) {
          if (Math.abs(existing.priority - prio) > 16) {
            existing.priority = prio;
            this.#pool.reprioritise(existing.id, prio);
          }
          continue;
        }

        if (this.#inFlight.size >= this.#maxOutstanding) {
          if (!this.#evictWorseInFlight(prio + 64)) break;
        }

        const retryAt = this.#failedUntil.get(sel.keyStr);
        if (retryAt !== undefined && nowMs < retryAt) continue;

        this.#submit(sel.key, sel.keyStr, ringKey, prio);
      }
    }

    // 5. Build resident visible draw list (reusing objects for zero steady-state GC).
    let drawCount = 0;
    let missing = 0;
    for (let i = 0; i < selectedCount; i++) {
      const sel = selected[i] as SelectedPlantTile;
      if (!sel.inView) continue;
      const slot = this.#tilePool.getByString(sel.keyStr, ringKey);
      if (!slot) {
        missing++;
        continue;
      }
      if (slot.count === 0) continue;
      let entry = this.#draws[drawCount];
      if (!entry) {
        entry = { selected: sel, slot };
        this.#draws[drawCount] = entry;
      } else {
        entry.selected = sel;
        entry.slot = slot;
      }
      drawCount++;
    }
    this.#draws.length = drawCount;

    this.stats.evictions = this.#tilePool.evictions;
    this.stats.inFlight = this.#inFlight.size;
    this.stats.readyQueue = this.#ready.size;
    this.stats.missingTiles = missing;

    if (uploadedThisFrame > 0) obs.count(tilesMetric('trees.uploaded'), uploadedThisFrame);
    obs.gauge(tilesMetric('trees.resident'), this.#tilePool.size);
    obs.gauge(tilesMetric('trees.queued'), this.#inFlight.size);

    return this.#draws;
  }

  #evictWorseInFlight(minPriority: number): boolean {
    let worst: PendingPlantJob | null = null;
    for (const req of this.#inFlight.values()) {
      if (req.priority > minPriority && (!worst || req.priority > worst.priority)) {
        worst = req;
      }
    }
    if (!worst) return false;
    worst.cancelled = true;
    if (this.#pool) this.#pool.cancel(worst.id);
    this.#inFlight.delete(worst.keyStr);
    this.stats.cancelled++;
    return true;
  }

  #submit(key: TileKey, keyStr: string, ringKey: RingKey, priority: number): void {
    const pool = this.#pool;
    if (!pool) return;
    const epoch = this.#epoch;
    const jobKey: TileKey = { level: key.level, ts: key.ts, tu: key.tu };
    const { id, result } = pool.submit({ kind: 'genPlants', ringKey, key: jobKey }, priority);
    const req: PendingPlantJob = {
      id,
      key: jobKey,
      keyStr,
      ringKey,
      priority,
      cancelled: false,
    };
    this.#inFlight.set(keyStr, req);
    this.stats.requested++;

    result.then(
      (res) => {
        if (req.cancelled || epoch !== this.#epoch) return;
        this.#inFlight.delete(keyStr);
        if (res.kind !== 'plants') return;
        this.stats.completed++;
        const clampedCount = Math.min(res.data.count, MAX_INSTANCES_PER_TILE);
        this.#ready.set(keyStr, {
          data: res.data,
          keyStr,
          priority: req.priority,
          byteLength: clampedCount * PACKED_TREE_INSTANCE_BYTES,
        });
      },
      (err) => {
        if (req.cancelled || epoch !== this.#epoch) return;
        this.#inFlight.delete(keyStr);
        if (err instanceof CancelledError) return;
        this.stats.failed++;
        this.#failedUntil.set(keyStr, performance.now() + FAILURE_RETRY_MS);
        obs.error(err, { kind: 'trees.tile', key: keyStr });
      },
    );
  }
}
