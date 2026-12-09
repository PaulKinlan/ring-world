// Render-worker living-arch tinter and zero-`@arcward/core` control bridge for
// `?flags=overview-plants` (follow-up integration for `worldgen-overview-plants`, #593 / #1181).
//
// Lazily builds a bounded LRU cache of per-ring `TreeOfLife` + `EcologyGrid` +
// `OverviewPlantPalette` tables on first use when enabled, and applies non-destructive
// linear canopy tinting over base `OverviewData` bands while preserving oceans, inland
// water (`A === 255`), treeline cutoffs, and incremental `dirtyRows` updates.
// Strictly inert (zero allocations, zero CPU) when `?flags=overview-plants` is off.
import type { OverviewData, RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  applyOverviewPlants,
  buildOverviewPlantPalette,
  createEcologyGrid,
  createOverviewPlantSample,
  type EcologyGrid,
  generateTreeOfLife,
  type OverviewPlantPalette,
  type OverviewPlantSample,
  ringContext,
} from '@arcward/worldgen';

/** Compact arch-scale ecology grid cell budget for fast render-worker tinting (< 40 ms warmup). */
export const OVERVIEW_PLANTS_ECOLOGY_MAX_CELLS = 1024;
/** Ecology warmup steps before first arch tint so biomass settles into biome/climate equilibrium. */
export const OVERVIEW_PLANTS_WARMUP_STEPS = 4;
/** Maximum rings retained in the render-worker plant-palette LRU cache (matches OVERVIEW_CACHE_MAX_RINGS). */
export const OVERVIEW_PLANTS_CACHE_MAX_RINGS = 2;

export interface OverviewPlantsControlMessage {
  readonly __arcwardOverviewPlants: true;
  readonly enabled: boolean;
}

/** Type guard for the private render-worker toggle sent by `apps/web/src/flags/overview-plants.ts`. */
export function isOverviewPlantsControlMessage(
  value: unknown,
): value is OverviewPlantsControlMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return rec.__arcwardOverviewPlants === true && typeof rec.enabled === 'boolean';
}

export interface OverviewPlantsTintResult {
  readonly band: OverviewData;
  readonly changed: boolean;
}

export interface OverviewPlantsTinter {
  tintBand(
    spec: RingSpec,
    base: Readonly<OverviewData>,
    target?: OverviewData,
    dirtyRows?: readonly [number, number],
  ): OverviewPlantsTintResult;
  clear(): void;
}

export interface OverviewPlantsTinterOptions {
  readonly maxCells?: number;
  readonly warmupSteps?: number;
  readonly maxRings?: number;
}

interface CachedRingBio {
  readonly waterLevelM: number;
  readonly grid: EcologyGrid;
  readonly palette: OverviewPlantPalette;
  readonly densityScratch: Float32Array;
  readonly sampleScratch: OverviewPlantSample;
}

function canReuseTarget(
  base: Readonly<OverviewData>,
  target: OverviewData | undefined,
): target is OverviewData {
  return (
    target !== undefined &&
    target !== base &&
    target.albedo !== base.albedo &&
    target.ringKey === base.ringKey &&
    target.width === base.width &&
    target.height === base.height &&
    target.rows[0] === base.rows[0] &&
    target.rows[1] === base.rows[1] &&
    target.albedo.length === base.albedo.length
  );
}

/**
 * Creates a bounded, non-destructive `OverviewData` biosphere tinter for the render worker.
 * Never mutates `base.albedo` or `base.heights`.
 */
export function createOverviewPlantsTinter(
  opts: OverviewPlantsTinterOptions = {},
): OverviewPlantsTinter {
  const maxCells = opts.maxCells ?? OVERVIEW_PLANTS_ECOLOGY_MAX_CELLS;
  const warmupSteps = opts.warmupSteps ?? OVERVIEW_PLANTS_WARMUP_STEPS;
  const maxRings = opts.maxRings ?? OVERVIEW_PLANTS_CACHE_MAX_RINGS;
  const cache = new Map<RingKey, CachedRingBio>();

  const getOrBuild = (spec: RingSpec, key: RingKey): CachedRingBio => {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const t0 = performance.now();
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells, warmupSteps });
    const palette = buildOverviewPlantPalette(tree, grid);
    const entry: CachedRingBio = {
      waterLevelM: ctx.waterLevelM,
      grid,
      palette,
      densityScratch: new Float32Array(grid.layout.speciesCount),
      sampleScratch: createOverviewPlantSample(),
    };
    cache.set(key, entry);
    while (cache.size > maxRings) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    obs.event('worldgen.overview-plants.prep', {
      ms: Math.round(performance.now() - t0),
      cells: grid.layout.cellCount,
      species: grid.layout.speciesCount,
    });
    return entry;
  };

  return {
    tintBand(
      spec: RingSpec,
      base: Readonly<OverviewData>,
      target?: OverviewData,
      dirtyRows?: readonly [number, number],
    ): OverviewPlantsTintResult {
      const key = ringKey(spec);
      if (base.ringKey !== key) {
        return { band: base as OverviewData, changed: false };
      }
      const entry = getOrBuild(spec, key);
      const reused = canReuseTarget(base, target);
      const out: OverviewData = reused
        ? target
        : {
            ringKey: base.ringKey,
            width: base.width,
            height: base.height,
            rows: [base.rows[0], base.rows[1]],
            albedo: base.albedo.slice(),
            heights: base.heights,
          };
      // Only restrict to `dirtyRows` when updating an already-tinted target band; freshly
      // allocated targets must tint all rows so untouched rows are never left bare.
      const changed = applyOverviewPlants(
        base,
        out,
        entry.grid,
        entry.palette,
        entry.waterLevelM,
        reused && dirtyRows
          ? {
              dirtyRows,
              densityScratch: entry.densityScratch,
              sampleScratch: entry.sampleScratch,
            }
          : {
              densityScratch: entry.densityScratch,
              sampleScratch: entry.sampleScratch,
            },
      );
      return { band: out, changed };
    },
    clear(): void {
      cache.clear();
    },
  };
}

export interface OverviewPlantsToggleTarget {
  setOverviewPlantsEnabled(enabled: boolean): void;
}

export interface OverviewPlantsMessageScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: 'message', listener: (ev: MessageEvent) => void): void;
}

/**
 * Listens on the render-worker `scope` for `{ __arcwardOverviewPlants: true, enabled }`
 * control messages from `apps/web/src/flags/overview-plants.ts` and forwards them to
 * `worldgenHooks.setOverviewPlantsEnabled`. Inert when the flag is off.
 */
export function attachOverviewPlantsRenderBridge(
  scope: OverviewPlantsMessageScope,
  target: OverviewPlantsToggleTarget,
): () => void {
  const onMessage = (ev: MessageEvent): void => {
    if (!isOverviewPlantsControlMessage(ev.data)) return;
    target.setOverviewPlantsEnabled(ev.data.enabled);
  };
  scope.addEventListener('message', onMessage);
  return () => {
    scope.removeEventListener?.('message', onMessage);
  };
}
