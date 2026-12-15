// Main-thread launcher for the bare-ring start-view search (#284, #370, #6371).
// Kept free of static `@arcward/worldgen`, `@arcward/sim`, `detmath-seed`, and ephemeral
// `workers/start-view` imports so bare `/` never stalls on the `boot-features` waterfall
// before dispatching the search onto `gen0`, while preserving the ephemeral worker and
// sliced main-thread fallbacks cleanly.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { createTrustedModuleWorker } from '../skeleton/trusted-types.ts';
import startViewWorkerUrl from '../workers/start-view.ts?worker&url';
import type { Place } from '../world.ts';
import type { StartView } from './start-view-search.ts';
import type {
  StartViewRequest,
  StartViewResponse,
  StartViewSidebandRequest,
  StartViewSidebandResponse,
} from './start-view-worker.ts';

export type StartViewWorkerHost = Pick<
  Worker,
  'addEventListener' | 'removeEventListener' | 'postMessage'
>;

export interface FindStartPlaceOptions {
  /** Cancels an in-flight search (terminates an ephemeral worker; leaves `workerHost` alive). */
  signal?: AbortSignal;
  /** Set `false` in tests to exercise the sliced main-thread fallback inside a browser. */
  worker?: boolean;
  /** Existing `worldgen` `gen0` worker hosting the start-view sideband handler (#6371). */
  workerHost?: StartViewWorkerHost;
}

type WorkerOutcome = { ok: true; view: StartView; busyMs: number } | { ok: false; fallback: true };

let nextHostRequestId = 1;

function createAbortError(): Error {
  const err = new Error('Start view search aborted');
  err.name = 'AbortError';
  return err;
}

function isStartViewSidebandResponse(data: unknown): data is StartViewSidebandResponse {
  if (!data || typeof data !== 'object') return false;
  const candidate = data as Partial<StartViewSidebandResponse>;
  return (
    candidate.__arcwardStartViewResult === true &&
    typeof candidate.id === 'number' &&
    typeof candidate.ok === 'boolean'
  );
}

function runInHostWorker(
  host: StartViewWorkerHost,
  spec: RingSpec,
  from: RingPos,
  signal?: AbortSignal,
): Promise<WorkerOutcome> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  const id = nextHostRequestId++;
  return new Promise<WorkerOutcome>((resolve, reject) => {
    const setupStart = performance.now();
    let busyMs = 0;
    let settled = false;
    const cleanup = () => {
      host.removeEventListener('message', onMessage);
      host.removeEventListener('error', onError);
      host.removeEventListener('messageerror', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onMessage = (ev: Event) => {
      if (settled) return;
      const data = (ev as MessageEvent<unknown>).data;
      if (!isStartViewSidebandResponse(data) || data.id !== id) return;
      settled = true;
      const msgStart = performance.now();
      cleanup();
      busyMs += performance.now() - msgStart;
      if (data.ok) resolve({ ok: true, view: data.view, busyMs });
      else reject(new Error(data.message));
    };
    const onError = () => {
      if (settled) return;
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
    host.addEventListener('message', onMessage);
    host.addEventListener('error', onError);
    host.addEventListener('messageerror', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    const req: StartViewSidebandRequest = {
      __arcwardStartView: true,
      id,
      spec,
      from,
    };
    try {
      host.postMessage(req);
    } catch {
      settled = true;
      cleanup();
      resolve({ ok: false, fallback: true });
      return;
    }
    busyMs += performance.now() - setupStart;
  });
}

async function runInWorker(
  spec: RingSpec,
  from: RingPos,
  signal?: AbortSignal,
): Promise<WorkerOutcome> {
  if (signal?.aborted) throw createAbortError();
  const { seedWorkerDetmath } = await import('./detmath-seed.ts');
  if (signal?.aborted) throw createAbortError();
  return new Promise<WorkerOutcome>((resolve, reject) => {
    const setupStart = performance.now();
    let busyMs = 0;
    let worker: Worker;
    try {
      worker = createTrustedModuleWorker(startViewWorkerUrl, 'start-view');
    } catch {
      resolve({ ok: false, fallback: true });
      return;
    }
    let settled = false;
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onError);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onMessage = (ev: MessageEvent<StartViewResponse>) => {
      if (settled) return;
      settled = true;
      const msgStart = performance.now();
      const data = ev.data as unknown;
      cleanup();
      busyMs += performance.now() - msgStart;
      if (!data || typeof data !== 'object' || typeof (data as { ok?: unknown }).ok !== 'boolean') {
        resolve({ ok: false, fallback: true });
        return;
      }
      const res = data as StartViewResponse;
      if (res.ok) resolve({ ok: true, view: res.view, busyMs });
      else reject(new Error(res.message));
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
 * its view unless the link gave a `look=`. Prefers an already-spawned `worldgen` `gen0` host
 * when provided (#6371), falling back to a one-shot worker when `Worker` is available and
 * finally to the sliced two-phase main-thread search.
 * A link with a sector keeps its exact place (do not call this).
 */
export async function findStartPlace(
  spec: RingSpec,
  place: Place,
  linkHasLook: boolean,
  opts: FindStartPlaceOptions = {},
): Promise<Place> {
  if (opts.signal?.aborted) throw createAbortError();
  if (opts.worker !== false && (opts.workerHost || typeof Worker !== 'undefined')) {
    const t0 = performance.now();
    let outcome: WorkerOutcome;
    if (opts.workerHost) {
      outcome = await runInHostWorker(opts.workerHost, spec, place.pos, opts.signal);
      if (!outcome.ok && !opts.signal?.aborted && typeof Worker !== 'undefined') {
        outcome = await runInWorker(spec, place.pos, opts.signal);
      }
    } else {
      outcome = await runInWorker(spec, place.pos, opts.signal);
    }
    if (outcome.ok) {
      obs.event('boot.start-view', {
        ms: performance.now() - t0,
        busyMs: outcome.busyMs,
        slices: 1,
        offThread: true,
        horizonDeg: (outcome.view.horizonRad * 180) / Math.PI,
      });
      const out: Place = { ...place, pos: { ...outcome.view.pos, h: 0 } };
      if (!linkHasLook) out.look = outcome.view.look;
      return out;
    }
    if (opts.signal?.aborted) throw createAbortError();
  }
  const { findStartPlaceOnMain } = await import('./start-view-search.ts');
  return findStartPlaceOnMain(spec, place, linkHasLook, opts.signal);
}
