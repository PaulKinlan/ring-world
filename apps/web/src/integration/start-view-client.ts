// Main-thread launcher for the bare-ring start-view search (#284, #370).
// Kept free of static `@arcward/worldgen` and `@arcward/sim` imports so browser boot runs
// both the uncarved probe and the final carved candidate check inside a short-lived worker
// without evaluating worldgen or building province water networks on the main thread.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { Place } from '../world.ts';
import { seedWorkerDetmath } from './detmath-seed.ts';
import type { StartView } from './start-view-search.ts';
import type { StartViewRequest, StartViewResponse } from './start-view-worker.ts';

export interface FindStartPlaceOptions {
  /** Cancels an in-flight search and terminates the worker immediately. */
  signal?: AbortSignal;
  /** Set `false` in tests to exercise the sliced main-thread fallback inside a browser. */
  worker?: boolean;
}

type WorkerOutcome = { ok: true; view: StartView; busyMs: number } | { ok: false; fallback: true };

function createAbortError(): Error {
  const err = new Error('Start view search aborted');
  err.name = 'AbortError';
  return err;
}

function runInWorker(spec: RingSpec, from: RingPos, signal?: AbortSignal): Promise<WorkerOutcome> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<WorkerOutcome>((resolve, reject) => {
    const setupStart = performance.now();
    let busyMs = 0;
    let worker: Worker;
    try {
      worker = new Worker(new URL('../workers/start-view.ts', import.meta.url), {
        type: 'module',
        name: 'start-view',
      });
    } catch {
      resolve({ ok: false, fallback: true });
      return;
    }
    let settled = false;
    const cleanup = () => {
      try {
        worker.removeEventListener('message', onMessage);
      } catch {
        // Ignore teardown errors.
      }
      try {
        worker.removeEventListener('error', onError);
      } catch {
        // Ignore teardown errors.
      }
      try {
        worker.removeEventListener('messageerror', onError);
      } catch {
        // Ignore teardown errors.
      }
      try {
        signal?.removeEventListener('abort', onAbort);
      } catch {
        // Ignore teardown errors.
      }
      try {
        worker.terminate();
      } catch {
        // Ignore teardown errors.
      }
    };
    const onMessage = (ev: MessageEvent<StartViewResponse>) => {
      if (settled) return;
      settled = true;
      const msgStart = performance.now();
      const data = ev?.data as unknown;
      cleanup();
      busyMs += performance.now() - msgStart;
      if (!data || typeof data !== 'object' || typeof (data as { ok?: unknown }).ok !== 'boolean') {
        resolve({ ok: false, fallback: true });
        return;
      }
      const res = data as StartViewResponse;
      if (res.ok) {
        if (!res.view?.pos || !Array.isArray(res.view.look)) {
          resolve({ ok: false, fallback: true });
          return;
        }
        resolve({ ok: true, view: res.view, busyMs });
      } else {
        reject(
          new Error(typeof res.message === 'string' ? res.message : 'Start view worker error'),
        );
      }
    };
    const onError = (ev: Event) => {
      if (settled) return;
      ev.preventDefault();
      settled = true;
      cleanup();
      resolve({ ok: false, fallback: true });
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError());
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    const req: StartViewRequest = { spec, from };
    seedWorkerDetmath(worker);
    try {
      worker.postMessage(req);
    } catch {
      settled = true;
      cleanup();
      resolve({ ok: false, fallback: true });
      return;
    }
    busyMs += performance.now() - setupStart;
  });
}

/**
 * The place for a link without a sector: the open start near the ring's default place, and
 * its view unless the link gave a `look=`. Runs off the main thread in a one-shot worker
 * whenever `Worker` is available, falling back to the sliced two-phase search otherwise.
 * A link with a sector keeps its exact place (do not call this).
 */
export async function findStartPlace(
  spec: RingSpec,
  place: Place,
  linkHasLook: boolean,
  opts: FindStartPlaceOptions | null = {},
): Promise<Place> {
  if (opts?.signal?.aborted) throw createAbortError();
  if (opts?.worker !== false && typeof Worker !== 'undefined') {
    const t0 = performance.now();
    const outcome = await runInWorker(spec, place.pos, opts?.signal);
    if (outcome.ok) {
      try {
        obs.event('boot.start-view', {
          ms: performance.now() - t0,
          busyMs: outcome.busyMs,
          slices: 1,
          offThread: true,
          horizonDeg: (outcome.view.horizonRad * 180) / Math.PI,
        });
      } catch {
        // Telemetry errors must never abort start-view discovery.
      }
      const out: Place = { ...place, pos: { ...outcome.view.pos, h: 0 } };
      if (!linkHasLook) out.look = outcome.view.look;
      return out;
    }
    if (opts?.signal?.aborted) throw createAbortError();
  }
  const { findStartPlaceOnMain } = await import('./start-view-search.ts');
  return findStartPlaceOnMain(spec, place, linkHasLook, opts?.signal);
}
