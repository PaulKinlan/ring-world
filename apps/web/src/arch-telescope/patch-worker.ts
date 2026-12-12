// Dedicated off-main-thread Web Worker for `@arcward/worldgen` `telescopeView` queries
// (`?flags=arch-telescope`, #5147). Keeps 256×256 (far) or 128×128 (close) terrain & cloud picture
// generation completely off the browser UI thread with zero-copy ArrayBuffer transfers.
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { RingContext, TelescopePlace, TelescopeView } from '@arcward/worldgen';
import { bootstrapSeededWorker } from '../integration/detmath-seed.ts';
import type { TelescopeFeatureReading, TelescopeSighting } from './model.ts';

export type TelescopePatchWorkerRequest =
  | { readonly type: 'setRing'; readonly spec: RingSpec }
  | {
      readonly type: 'generate';
      readonly reqId: number;
      readonly ringKey: string;
      readonly patchKey: string;
      readonly centre: TelescopePlace;
      readonly widthM: number;
      readonly timeS: number;
    };

export type TelescopePatchWorkerResponse =
  | {
      readonly type: 'patch';
      readonly reqId: number;
      readonly ringKey: string;
      readonly patchKey: string;
      readonly patch: TelescopeView;
      readonly elapsedMs: number;
      /** Nearest landmark computed off-thread alongside the patch when available (#5193). */
      readonly feature?: TelescopeFeatureReading | null;
    }
  | {
      readonly type: 'error';
      readonly reqId: number;
      readonly ringKey: string;
      readonly patchKey: string;
      readonly error: string;
    };

export interface TelescopePatchWorkerScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  postMessage(msg: TelescopePatchWorkerResponse, transfer?: Transferable[]): void;
}

export interface TelescopePatchWorkerDeps {
  readonly ringContext: (spec: RingSpec) => RingContext;
  readonly telescopeView: (
    ctx: RingContext,
    centre: TelescopePlace,
    widthM: number,
    timeS: number,
  ) => TelescopeView;
  readonly nearestFeature?: (
    spec: RingSpec,
    ctx: RingContext,
    sighting: TelescopeSighting,
    fieldM: number,
  ) => TelescopeFeatureReading | null;
  readonly needsWorldGeneratorLoad?: (spec: RingSpec) => boolean;
  readonly ensureGeneratorForSpec?: (spec: RingSpec) => Promise<unknown>;
}

/** Collects standalone `ArrayBuffer`s backing a `TelescopeView` for zero-copy `postMessage`. */
export function collectPatchTransferBuffers(patch: {
  readonly heights: ArrayBufferView;
  readonly cover: ArrayBufferView;
  readonly water?: ArrayBufferView;
  readonly cloud: ArrayBufferView;
  readonly albedo: ArrayBufferView;
}): Transferable[] {
  const unique = new Set<ArrayBuffer>();
  const views: ArrayBufferView[] = [patch.heights, patch.cover, patch.cloud, patch.albedo];
  if (patch.water) views.push(patch.water);
  for (let i = 0; i < views.length; i++) {
    const view = views[i];
    if (
      view &&
      view.buffer instanceof ArrayBuffer &&
      view.byteOffset === 0 &&
      view.byteLength === view.buffer.byteLength
    ) {
      unique.add(view.buffer);
    }
  }
  return [...unique];
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Pure handler factory for the telescope-patch worker (exported for deterministic Node unit tests).
 */
export function attachTelescopePatchWorker(
  scope: TelescopePatchWorkerScope,
  deps: TelescopePatchWorkerDeps,
  nowMs: () => number = defaultNowMs,
): void {
  let activeKey: string | null = null;
  let activeSpec: RingSpec | null = null;
  let activeCtx: RingContext | null = null;
  let pendingGenLoad: Promise<void> | null = null;
  let activeRingSeq = 0;
  let latestGenerateReqId = 0;

  const runGenerate = (
    msg: Partial<TelescopePatchWorkerRequest> & { readonly type: 'generate' },
  ): void => {
    const reqId = typeof msg.reqId === 'number' ? msg.reqId : 0;
    const reqKey = typeof msg.ringKey === 'string' ? msg.ringKey : '';
    const patchKey = typeof msg.patchKey === 'string' ? msg.patchKey : '';
    if (reqId !== latestGenerateReqId) {
      // Superseded while waiting on async generator load; drop silently so newer aim goes straight through.
      return;
    }
    if (!activeCtx || !activeSpec || !activeKey || reqKey !== activeKey || !msg.centre) {
      scope.postMessage({
        type: 'error',
        reqId,
        ringKey: reqKey,
        patchKey,
        error: 'telescope worker ring context not ready',
      });
      return;
    }
    const t0 = nowMs();
    try {
      const widthM = typeof msg.widthM === 'number' && Number.isFinite(msg.widthM) ? msg.widthM : 1;
      const data = deps.telescopeView(
        activeCtx,
        msg.centre,
        widthM,
        typeof msg.timeS === 'number' && Number.isFinite(msg.timeS) ? msg.timeS : 0,
      );
      let feature: TelescopeFeatureReading | null | undefined;
      if (typeof deps.nearestFeature === 'function') {
        const pos: RingPos = { ts0: msg.centre.ts0, s: msg.centre.s, u: msg.centre.u, h: 0 };
        const aS = absS(pos);
        const sighting: TelescopeSighting = {
          pos,
          absS: aS,
          distanceM: widthM,
          sNorm: activeSpec.circumferenceM > 0 ? aS / activeSpec.circumferenceM : 0,
          uNorm: activeSpec.widthM > 0 ? pos.u / (activeSpec.widthM * 0.5) : 0,
        };
        try {
          feature = deps.nearestFeature(activeSpec, activeCtx, sighting, widthM);
        } catch {
          feature = null;
        }
      }
      const elapsedMs = Math.max(0, nowMs() - t0);
      const transfer = collectPatchTransferBuffers(data);
      scope.postMessage(
        {
          type: 'patch',
          reqId,
          ringKey: activeKey,
          patchKey,
          patch: data,
          elapsedMs,
          ...(feature !== undefined ? { feature } : {}),
        },
        transfer,
      );
    } catch (err) {
      scope.postMessage({
        type: 'error',
        reqId,
        ringKey: reqKey,
        patchKey,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<TelescopePatchWorkerRequest> | null | undefined;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;

    if (msg.type === 'setRing') {
      const spec = msg.spec;
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return;
      try {
        const rk = ringKey(spec);
        if (rk === activeKey && activeCtx !== null) return;
        activeCtx = deps.ringContext(spec);
        activeSpec = spec;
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
        activeSpec = null;
        activeKey = null;
        pendingGenLoad = null;
      }
      return;
    }

    if (msg.type === 'generate') {
      const reqId = typeof msg.reqId === 'number' ? msg.reqId : 0;
      if (reqId > latestGenerateReqId) latestGenerateReqId = reqId;
      if (pendingGenLoad) {
        const seq = activeRingSeq;
        void pendingGenLoad.then(() => {
          if (activeRingSeq === seq) {
            runGenerate(msg as Partial<TelescopePatchWorkerRequest> & { type: 'generate' });
          }
        });
        return;
      }
      runGenerate(msg as Partial<TelescopePatchWorkerRequest> & { type: 'generate' });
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
    const {
      ensureGeneratorForSpec,
      nearestTelescopeFeature,
      needsWorldGeneratorLoad,
      ringContext,
      telescopeView,
    } = await import('./patch-worker-boot.ts');
    attachTelescopePatchWorker(self as unknown as TelescopePatchWorkerScope, {
      ringContext,
      telescopeView,
      nearestFeature: nearestTelescopeFeature,
      needsWorldGeneratorLoad,
      ensureGeneratorForSpec,
    });
  });
}
