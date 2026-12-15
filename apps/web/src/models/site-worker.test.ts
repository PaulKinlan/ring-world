import {
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  type ModelSites,
  type RingSpec,
  type TileKey,
  tilesAround,
} from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  loneOutpostSitesFor,
  modelSitesFor,
  type RingContext,
  ringContext,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachModels } from './boot.ts';
import {
  attachModelSiteWorker,
  type ModelSiteWorkerRequest,
  type ModelSiteWorkerResponse,
  type ModelSiteWorkerScope,
} from './site-worker.ts';

function makeInProcessSiteWorker() {
  const hostTarget = new EventTarget();
  const workerTarget = new EventTarget();
  let terminated = false;
  let queryBatches = 0;

  const workerScope: ModelSiteWorkerScope = {
    addEventListener(type, listener) {
      workerTarget.addEventListener(type, listener as EventListener);
    },
    postMessage(msg: ModelSiteWorkerResponse) {
      if (terminated) return;
      queueMicrotask(() => {
        if (terminated) return;
        hostTarget.dispatchEvent(new MessageEvent('message', { data: msg }));
      });
    },
  };

  attachModelSiteWorker(workerScope, {
    ringContext,
    modelSitesFor: modelSitesFor as (ctx: never, key: TileKey) => ModelSites,
    loneOutpostSitesFor: loneOutpostSitesFor as (ctx: never, key: TileKey) => ModelSites,
  });

  const worker = {
    addEventListener: hostTarget.addEventListener.bind(hostTarget),
    removeEventListener: hostTarget.removeEventListener.bind(hostTarget),
    postMessage(msg: ModelSiteWorkerRequest) {
      if (terminated) return;
      if (msg.type === 'queryTiles') queryBatches++;
      queueMicrotask(() => {
        if (terminated) return;
        workerTarget.dispatchEvent(new MessageEvent('message', { data: msg }));
      });
    },
    terminate() {
      terminated = true;
    },
  } as unknown as Worker;

  return {
    worker,
    isTerminated: () => terminated,
    getQueryBatches: () => queryBatches,
  };
}

describe('models/site-worker off-main-thread modelSitesFor', () => {
  it('offloads modelSitesFor tile queries to site-worker and terminates cleanly on stop()', async () => {
    const { spec } = ringSpecFromName('models-worker-small', presets.small);
    const rk = ringKey(spec);
    const fakeWorker = makeInProcessSiteWorker();
    const sentInstances: Array<{ ringKey: string; count: number }> = [];

    const manifest: ModelManifest = {
      version: MODEL_MANIFEST_VERSION,
      models: [
        {
          id: 'ruin/plinth-1',
          kind: 'ruin',
          file: 'ruin/plinth-1/plinth-1.dd1ddf4e.glb',
          bytes: 1024,
          vertexCount: 96,
          lods: [{ firstIndex: 0, indexCount: 360, maxDistanceM: 80 }],
          boundsM: { min: [-2, 0, -2], max: [2, 6, 2], radius: 4 },
          materials: ['stone'],
        },
      ],
    };

    const fakeApp = {
      spec: spec as RingSpec,
      address: { ring: 'models-worker-small', overrides: {}, flags: ['models'] },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 128, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 128, u: 0, h: 10 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      sim: undefined,
    } as unknown as App;

    const ctrl = attachModels(fakeApp, {
      createSiteWorker: () => fakeWorker.worker,
      fetchManifest: async () => manifest,
      renderSender: {
        setManifest() {},
        sendInstances(sentRk, _packed, count) {
          sentInstances.push({ ringKey: sentRk, count });
        },
        clear() {},
        close() {},
      },
      radiusM: 256,
    });

    await ctrl.ready;
    for (let i = 0; i < 12; i++) await Promise.resolve();

    // Tiles were queried off-thread via the worker and ingested into the cache.
    expect(fakeWorker.getQueryBatches()).toBe(1);
    expect(ctrl.getStats().ringKey).toBe(rk);
    expect(ctrl.getStats().cachedTiles).toBeGreaterThan(0);

    // Repeat refresh at same position hits the resident cache with ZERO extra worker queries!
    ctrl.refresh();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(fakeWorker.getQueryBatches()).toBe(1);
    expect(sentInstances.length).toBeGreaterThan(0);

    ctrl.stop();
    expect(fakeWorker.isTerminated()).toBe(true);
  });

  it('merges loneOutpostSitesFor with modelSitesFor inside attachModelSiteWorker queries', async () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.tuned);
    const rk = ringKey(spec);
    const ctx = ringContext(spec);

    // Find a level-2 (256 m) tile that has 0 cluster sites and 1 lone outpost.
    const n2 = tilesAround(2, spec.circumferenceM);
    let loneKey: TileKey | null = null;
    for (let i = 0; i < 400 && !loneKey; i++) {
      const ts = Math.floor(((i * 0.6180339887) % 1) * n2);
      const tu = (i % 7) - 3;
      const k: TileKey = { level: 2, ts, tu };
      if (
        modelSitesFor(ctx, k).sites.length === 0 &&
        loneOutpostSitesFor(ctx, k).sites.length > 0
      ) {
        loneKey = k;
      }
    }
    expect(loneKey).not.toBeNull();
    if (!loneKey) return;

    const listeners: Array<(ev: MessageEvent) => void> = [];
    const posted: ModelSiteWorkerResponse[] = [];
    const scope: ModelSiteWorkerScope = {
      addEventListener(_type, listener) {
        listeners.push(listener);
      },
      postMessage(msg) {
        posted.push(msg);
      },
    };
    attachModelSiteWorker(scope, {
      ringContext: (s) => ringContext(s) as RingContext,
      modelSitesFor: modelSitesFor as (ctx: never, key: TileKey) => ModelSites,
      loneOutpostSitesFor: loneOutpostSitesFor as (ctx: never, key: TileKey) => ModelSites,
    });
    const emit = (data: ModelSiteWorkerRequest) => {
      for (const l of listeners) l(new MessageEvent('message', { data }));
    };

    emit({ type: 'setRing', spec });
    emit({ type: 'queryTiles', reqId: 7, ringKey: rk, keys: [loneKey] });

    expect(posted).toHaveLength(1);
    const tile = posted[0]?.tiles[0]?.tile;
    expect(tile?.sites.length).toBe(1);
    const kind = tile?.sites[0]?.modelKind;
    expect(kind === 'ruin' || kind === 'station').toBe(true);
  });
});
