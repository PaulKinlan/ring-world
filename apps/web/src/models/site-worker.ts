// Dedicated off-main-thread Web Worker for `@arcward/worldgen` `modelSitesFor` queries
// (`?flags=models`, Rank #7b). Keeps `ringContext` construction and 81-tile site sweeps
// completely off the browser UI thread.
import {
  type ModelSite,
  type ModelSites,
  type RingKey,
  type RingSpec,
  type TileKey,
  tileKeyString,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';

export type ModelSiteWorkerRequest =
  | { readonly type: 'setRing'; readonly spec: RingSpec }
  | {
      readonly type: 'queryTiles';
      readonly reqId: number;
      readonly ringKey: RingKey;
      readonly keys: readonly TileKey[];
    };

export interface ModelSiteWorkerTileResult {
  readonly id: string;
  readonly tile: ModelSites;
  readonly elapsedMs: number;
}

export interface ModelSiteWorkerResponse {
  readonly type: 'tiles';
  readonly reqId: number;
  readonly ringKey: RingKey;
  readonly tiles: readonly ModelSiteWorkerTileResult[];
}

export interface ModelSiteWorkerScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  postMessage(msg: ModelSiteWorkerResponse): void;
}

export interface ModelSiteWorldgenDeps {
  readonly ringContext: (spec: RingSpec) => unknown;
  readonly modelSitesFor: (ctx: never, key: TileKey) => ModelSites;
  readonly loneOutpostSitesFor?: (ctx: never, key: TileKey) => ModelSites;
  readonly needsWorldGeneratorLoad?: (spec: RingSpec) => boolean;
  readonly ensureGeneratorForSpec?: (spec: RingSpec) => Promise<unknown>;
}

/**
 * Pure handler factory for the model-sites worker (exported for deterministic Node unit tests).
 */
export function attachModelSiteWorker(
  scope: ModelSiteWorkerScope,
  deps: ModelSiteWorldgenDeps,
  nowMs: () => number = () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now(),
): void {
  let activeKey: RingKey | null = null;
  let activeCtx: unknown = null;
  let pendingGenLoad: Promise<void> | null = null;
  let activeRingSeq = 0;

  const handleQueryTiles = (
    msg: Partial<ModelSiteWorkerRequest> & { type: 'queryTiles' },
  ): void => {
    const reqId = typeof msg.reqId === 'number' ? msg.reqId : 0;
    const reqKey = typeof msg.ringKey === 'string' ? msg.ringKey : '';
    const keys = Array.isArray(msg.keys) ? msg.keys : [];
    if (!activeCtx || !activeKey || reqKey !== activeKey || keys.length === 0) {
      scope.postMessage({ type: 'tiles', reqId, ringKey: reqKey, tiles: [] });
      return;
    }
    const tiles: ModelSiteWorkerTileResult[] = [];
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!key) continue;
      const t0 = nowMs();
      try {
        const clusterTile = deps.modelSitesFor(activeCtx as never, key);
        const loneTile =
          typeof deps.loneOutpostSitesFor === 'function'
            ? deps.loneOutpostSitesFor(activeCtx as never, key)
            : null;
        let tile: ModelSites = clusterTile;
        if (loneTile && loneTile.sites.length > 0) {
          const merged: ModelSite[] =
            clusterTile.sites.length > 0
              ? [...clusterTile.sites, ...loneTile.sites]
              : [...loneTile.sites];
          tile = { key: clusterTile.key, sites: merged };
        }
        const elapsedMs = Math.max(0, nowMs() - t0);
        tiles.push({ id: tileKeyString(key), tile, elapsedMs });
      } catch {
        // Skip faulty individual tile queries so sibling tiles still deliver.
      }
    }
    scope.postMessage({ type: 'tiles', reqId, ringKey: activeKey, tiles });
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<ModelSiteWorkerRequest> | null | undefined;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

    if (msg.type === 'setRing') {
      const spec = msg.spec;
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return;
      try {
        const rk = ringKey(spec);
        if (rk === activeKey && activeCtx !== null) return;
        activeCtx = deps.ringContext(spec);
        activeKey = rk;
        activeRingSeq++;
        pendingGenLoad = null;
        if (
          typeof deps.needsWorldGeneratorLoad === 'function' &&
          typeof deps.ensureGeneratorForSpec === 'function' &&
          deps.needsWorldGeneratorLoad(spec)
        ) {
          const seq = activeRingSeq;
          const load = deps
            .ensureGeneratorForSpec(spec)
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
              if (activeRingSeq === seq && pendingGenLoad === load) {
                pendingGenLoad = null;
              }
            });
          pendingGenLoad = load;
        }
      } catch {
        activeCtx = null;
        activeKey = null;
        pendingGenLoad = null;
      }
      return;
    }

    if (msg.type === 'queryTiles') {
      if (pendingGenLoad) {
        const seq = activeRingSeq;
        void pendingGenLoad.then(() => {
          if (activeRingSeq === seq) {
            handleQueryTiles(msg as Partial<ModelSiteWorkerRequest> & { type: 'queryTiles' });
          }
        });
        return;
      }
      handleQueryTiles(msg as Partial<ModelSiteWorkerRequest> & { type: 'queryTiles' });
    }
  });
}

// Auto-bootstrap only when actually executing inside a DedicatedWorkerGlobalScope.
const isWorkerGlobal =
  typeof self !== 'undefined' &&
  typeof (self as unknown as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isWorkerGlobal) {
  bootstrapSeededWorker(async () => {
    // A short-lived study worker owns the whole clue search, not just its tile queries.
    if (self.name === 'lore-study') {
      const { attachStudySearch } = await import('../lore-decoder/study-search.ts');
      attachStudySearch();
      return;
    }
    const {
      ensureGeneratorForSpec,
      loneOutpostSitesFor,
      modelSitesFor,
      needsWorldGeneratorLoad,
      ringContext,
    } = await import('./site-worker-boot.ts');
    attachModelSiteWorker(self as unknown as ModelSiteWorkerScope, {
      ringContext,
      modelSitesFor: modelSitesFor as (ctx: never, key: TileKey) => ModelSites,
      loneOutpostSitesFor: loneOutpostSitesFor as (ctx: never, key: TileKey) => ModelSites,
      needsWorldGeneratorLoad,
      ensureGeneratorForSpec,
    });
  });
}
