// Bounded LRU tile cache for deterministic worldgen model sites (`#1116`).
// Queries nearby tiles around the camera, caches `ModelSites` per ring + tile key,
// and reports per-tile generation timings to `obs.hist('modelSitesMs', ...)` for the perf HUD.
import {
  type ModelSite,
  type ModelSites,
  type RingPos,
  type RingSpec,
  type TileKey,
  tileEdgeM,
  tileKeyAt,
  tileKeyString,
  wrapTs,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { type RingContext, ringContext } from '@arcward/worldgen';
import { MODELS_DRAW_DISTANCE_M } from './packer.ts';

/** Canonical tile LOD level for worldgen model sites (matches `@arcward/worldgen` `MODEL_SITE_TILE_LEVEL`). */
export const DEFAULT_MODEL_SITE_TILE_LEVEL = 2;

/** Function matching `worldgen-model-sites` (`modelSitesFor(ctx, key)`). */
export type ModelSiteQueryFn = (ctx: RingContext, key: TileKey) => ModelSites;

export interface ModelSiteTileCacheOptions {
  /** Tile LOD level for site queries (default `2` = 256 m tiles). */
  readonly tileLevel?: number;
  /** Maximum resident tiles in the LRU cache (default `128`). */
  readonly maxTiles?: number;
  /** Radius in metres around the camera whose overlapping tiles are queried. */
  readonly radiusM?: number;
  /** Injectable high-resolution clock for unit tests (`ms`). */
  readonly nowMs?: () => number;
}

const DEFAULT_MAX_TILES = 128;
export const MAX_MODEL_SITE_TILES = 1024;
export const MAX_MODEL_SITE_RADIUS_M = 8192;
const MAX_TILE_LEVEL = 8;

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function sanitizeTileLevel(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MODEL_SITE_TILE_LEVEL;
  return Math.max(0, Math.min(MAX_TILE_LEVEL, Math.floor(value)));
}

function sanitizeMaxTiles(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_TILES;
  return Math.max(1, Math.min(MAX_MODEL_SITE_TILES, Math.floor(value)));
}

function sanitizeRadiusM(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MODELS_DRAW_DISTANCE_M;
  return Math.max(64, Math.min(MAX_MODEL_SITE_RADIUS_M, value));
}

function isFiniteCamera(camera: RingPos | null | undefined): camera is RingPos {
  return (
    camera != null &&
    typeof camera === 'object' &&
    !Array.isArray(camera) &&
    Number.isFinite(camera.ts0) &&
    Number.isFinite(camera.s) &&
    Number.isFinite(camera.u) &&
    Number.isFinite(camera.h)
  );
}

function safeObsError(err: unknown, fields: Record<string, unknown>): void {
  try {
    obs.error(err, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

/**
 * Bounded LRU cache of `ModelSites` tiles around the camera.
 * Keeps `sitesScratch` reused across queries so steady-state frame collection avoids allocations.
 */
export class ModelSiteTileCache {
  #query: ModelSiteQueryFn | null;
  readonly #tileLevel: number;
  readonly #maxTiles: number;
  readonly #radiusM: number;
  readonly #nowMs: () => number;

  #activeRingKey = '';
  #activeSpec: RingSpec | null = null;
  #activeCtx: RingContext | null = null;
  readonly #tiles = new Map<string, ModelSites>();
  readonly #sitesScratch: ModelSite[] = [];
  readonly #visited = new Set<string>();

  constructor(query?: ModelSiteQueryFn | null, opts: ModelSiteTileCacheOptions = {}) {
    const safeOpts: ModelSiteTileCacheOptions =
      opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    this.#query = typeof query === 'function' ? query : null;
    this.#tileLevel = sanitizeTileLevel(safeOpts.tileLevel);
    this.#maxTiles = sanitizeMaxTiles(safeOpts.maxTiles);
    this.#radiusM = sanitizeRadiusM(safeOpts.radiusM);
    this.#nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : defaultNowMs;
  }

  /** Attaches or replaces the synchronous fallback query function. */
  setQuery(query: ModelSiteQueryFn | null): void {
    this.#query = typeof query === 'function' ? query : null;
  }

  /** Number of currently cached tiles for the active ring. */
  get cachedTileCount(): number {
    return this.#tiles.size;
  }

  /** Clears all cached tiles and releases the cached `RingContext`. */
  clear(): void {
    this.#tiles.clear();
    this.#sitesScratch.length = 0;
    this.#activeRingKey = '';
    this.#activeSpec = null;
    this.#activeCtx = null;
  }

  /**
   * Non-blocking cache probe for off-main-thread worker mode: returns all resident cached sites
   * around `camera` plus the list of uncached `TileKey`s to compute in a worker, without ever
   * building a `RingContext` or invoking `@arcward/worldgen` on the caller thread.
   */
  collectCachedAndMissing(
    spec: RingSpec,
    camera: RingPos,
  ): { readonly sites: readonly ModelSite[]; readonly missing: TileKey[] } {
    if (
      !spec ||
      typeof spec !== 'object' ||
      Array.isArray(spec) ||
      !Number.isFinite(spec.circumferenceM) ||
      spec.circumferenceM <= 0 ||
      !Number.isFinite(spec.widthM) ||
      spec.widthM <= 0 ||
      !isFiniteCamera(camera)
    ) {
      this.#sitesScratch.length = 0;
      return { sites: this.#sitesScratch, missing: [] };
    }
    let rk: string;
    try {
      rk = ringKey(spec);
    } catch (err) {
      safeObsError(err, { kind: 'models.ringKey' });
      this.#sitesScratch.length = 0;
      return { sites: this.#sitesScratch, missing: [] };
    }
    if (this.#activeRingKey !== rk) {
      this.#tiles.clear();
      this.#activeRingKey = rk;
      this.#activeSpec = spec;
      this.#activeCtx = null;
    }

    const level = this.#tileLevel;
    const edgeM = tileEdgeM(level);
    const center = tileKeyAt(camera, level, spec.circumferenceM);
    const tileRadius = Math.max(1, Math.ceil(this.#radiusM / edgeM));
    const halfWidthM = spec.widthM * 0.5;
    const minTu = Math.floor(-halfWidthM / edgeM);
    const maxTu = Math.floor((halfWidthM - 1e-6) / edgeM);

    this.#sitesScratch.length = 0;
    this.#visited.clear();
    const missing: TileKey[] = [];

    for (let du = -tileRadius; du <= tileRadius; du++) {
      const tu = center.tu + du;
      if (tu < minTu || tu > maxTu) continue;
      for (let ds = -tileRadius; ds <= tileRadius; ds++) {
        const ts = wrapTs(center.ts + ds, level, spec.circumferenceM);
        const key: TileKey = { level, ts, tu };
        const id = tileKeyString(key);
        if (this.#visited.has(id)) continue;
        this.#visited.add(id);

        const hit = this.#tiles.get(id);
        if (hit) {
          this.#tiles.delete(id);
          this.#tiles.set(id, hit);
          if (Array.isArray(hit.sites)) {
            for (let i = 0; i < hit.sites.length; i++) {
              const site = hit.sites[i];
              if (site) this.#sitesScratch.push(site);
            }
          }
        } else {
          missing.push(key);
        }
      }
    }

    return { sites: this.#sitesScratch, missing };
  }

  /** Ingests worker-computed tiles for `expectedRingKey` into the bounded LRU cache. */
  ingestTiles(
    expectedRingKey: string,
    results: readonly {
      readonly id: string;
      readonly tile: ModelSites;
      readonly elapsedMs?: number;
    }[],
  ): number {
    if (!expectedRingKey || expectedRingKey !== this.#activeRingKey || !Array.isArray(results)) {
      return 0;
    }
    let added = 0;
    for (let i = 0; i < results.length; i++) {
      const entry = results[i];
      if (!entry || typeof entry.id !== 'string' || !entry.tile) continue;
      if (typeof entry.elapsedMs === 'number' && Number.isFinite(entry.elapsedMs)) {
        try {
          obs.hist('modelSitesMs').add(Math.max(0, entry.elapsedMs));
        } catch {
          // Isolate telemetry failures.
        }
      }
      this.#tiles.delete(entry.id);
      this.#tiles.set(entry.id, entry.tile);
      added++;
      while (this.#tiles.size > this.#maxTiles) {
        const oldest = this.#tiles.keys().next().value;
        if (oldest === undefined) break;
        this.#tiles.delete(oldest);
      }
    }
    return added;
  }

  /**
   * Ensures all tiles overlapping `radiusM` around `camera` are cached for `spec` and returns
   * a reused array containing their `ModelSite`s (do not retain across calls).
   */
  collectNear(spec: RingSpec, camera: RingPos): readonly ModelSite[] {
    if (
      typeof this.#query !== 'function' ||
      !spec ||
      typeof spec !== 'object' ||
      Array.isArray(spec) ||
      !Number.isFinite(spec.circumferenceM) ||
      spec.circumferenceM <= 0 ||
      !Number.isFinite(spec.widthM) ||
      spec.widthM <= 0 ||
      !isFiniteCamera(camera)
    ) {
      this.#sitesScratch.length = 0;
      return this.#sitesScratch;
    }
    const ctx = this.#ensureContext(spec);
    if (!ctx) {
      this.#sitesScratch.length = 0;
      return this.#sitesScratch;
    }

    const level = this.#tileLevel;
    const edgeM = tileEdgeM(level);
    const center = tileKeyAt(camera, level, spec.circumferenceM);
    const tileRadius = Math.max(1, Math.ceil(this.#radiusM / edgeM));
    const halfWidthM = spec.widthM * 0.5;
    const minTu = Math.floor(-halfWidthM / edgeM);
    const maxTu = Math.floor((halfWidthM - 1e-6) / edgeM);

    this.#sitesScratch.length = 0;
    this.#visited.clear();

    for (let du = -tileRadius; du <= tileRadius; du++) {
      const tu = center.tu + du;
      if (tu < minTu || tu > maxTu) continue;
      for (let ds = -tileRadius; ds <= tileRadius; ds++) {
        const ts = wrapTs(center.ts + ds, level, spec.circumferenceM);
        const key: TileKey = { level, ts, tu };
        const id = tileKeyString(key);
        if (this.#visited.has(id)) continue;
        this.#visited.add(id);

        const tile = this.#getOrGenerate(ctx, key, id);
        if (!tile || !Array.isArray(tile.sites)) continue;
        for (let i = 0; i < tile.sites.length; i++) {
          const site = tile.sites[i];
          if (site) this.#sitesScratch.push(site);
        }
      }
    }

    return this.#sitesScratch;
  }

  #safeNowMs(): number {
    try {
      const v = this.#nowMs();
      return Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  }

  #ensureContext(spec: RingSpec): RingContext | null {
    let rk: string;
    try {
      rk = ringKey(spec);
    } catch (err) {
      safeObsError(err, { kind: 'models.ringKey' });
      return null;
    }
    if (this.#activeSpec === spec && this.#activeRingKey === rk && this.#activeCtx) {
      return this.#activeCtx;
    }
    this.#tiles.clear();
    this.#activeSpec = spec;
    this.#activeRingKey = rk;
    try {
      this.#activeCtx = ringContext(spec);
    } catch (err) {
      this.#activeCtx = null;
      safeObsError(err, { kind: 'models.ringContext' });
    }
    return this.#activeCtx;
  }

  #getOrGenerate(ctx: RingContext, key: TileKey, id: string): ModelSites | null {
    const hit = this.#tiles.get(id);
    if (hit) {
      // Refresh LRU recency.
      this.#tiles.delete(id);
      this.#tiles.set(id, hit);
      return hit;
    }

    if (!this.#query) return null;
    const t0 = this.#safeNowMs();
    let generated: ModelSites;
    try {
      generated = this.#query(ctx, key);
    } catch (err) {
      safeObsError(err, { kind: 'models.tileQuery', tile: id });
      return null;
    }
    const elapsedMs = Math.max(0, this.#safeNowMs() - t0);
    try {
      obs.hist('modelSitesMs').add(elapsedMs);
    } catch {
      // Isolate telemetry failures.
    }

    this.#tiles.set(id, generated);
    while (this.#tiles.size > this.#maxTiles) {
      const oldest = this.#tiles.keys().next().value;
      if (oldest === undefined) break;
      this.#tiles.delete(oldest);
    }
    return generated;
  }
}
