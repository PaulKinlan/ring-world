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

function isValidStartView(value: unknown): value is StartView {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!Object.hasOwn(value, 'pos') || !Object.hasOwn(value, 'look')) return false;
  const candidate = value as { pos?: unknown; look?: unknown; horizonRad?: unknown };
  const pos = candidate.pos;
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as { ts0?: unknown; s?: unknown; u?: unknown; h?: unknown };
  if (
    typeof p.ts0 !== 'number' ||
    !Number.isFinite(p.ts0) ||
    typeof p.s !== 'number' ||
    !Number.isFinite(p.s) ||
    typeof p.u !== 'number' ||
    !Number.isFinite(p.u) ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.h)
  ) {
    return false;
  }
  const look = candidate.look;
  if (
    !Array.isArray(look) ||
    look.length < 2 ||
    typeof look[0] !== 'number' ||
    !Number.isFinite(look[0]) ||
    typeof look[1] !== 'number' ||
    !Number.isFinite(look[1])
  ) {
    return false;
  }
  return typeof candidate.horizonRad === 'number' && Number.isFinite(candidate.horizonRad);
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
      for (const step of [
        () => worker.removeEventListener('message', onMessage),
        () => worker.removeEventListener('error', onError),
        () => worker.removeEventListener('messageerror', onError),
        () => signal?.removeEventListener('abort', onAbort),
        () => worker.terminate(),
      ]) {
        try {
          step();
        } catch {
          // Ensure worker termination and listener removal run even if a prior cleanup throws.
        }
      }
    };
    const onMessage = (ev: MessageEvent<StartViewResponse>) => {
      if (settled) return;
      settled = true;
      const msgStart = performance.now();
      const data = ev?.data as unknown;
      cleanup();
      busyMs += performance.now() - msgStart;
      if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        !Object.hasOwn(data, 'ok') ||
        typeof (data as { ok?: unknown }).ok !== 'boolean'
      ) {
        resolve({ ok: false, fallback: true });
        return;
      }
      const res = data as { ok: boolean; view?: unknown; message?: unknown };
      if (res.ok) {
        if (!Object.hasOwn(res, 'view') || !isValidStartView(res.view)) {
          resolve({ ok: false, fallback: true });
          return;
        }
        resolve({ ok: true, view: res.view, busyMs });
      } else {
        const msg =
          Object.hasOwn(res, 'message') && typeof res.message === 'string' && res.message.length > 0
            ? res.message
            : 'Start view worker failed';
        reject(new Error(msg));
      }
    };
    const onError = (ev: Event) => {
      if (settled) return;
      try {
        ev?.preventDefault?.();
      } catch {
        // Ignore synthetic error events without preventDefault.
      }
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
    try {
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.addEventListener('messageerror', onError);
      signal?.addEventListener('abort', onAbort, { once: true });
      const req: StartViewRequest = { spec, from };
      seedWorkerDetmath(worker);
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
  opts: FindStartPlaceOptions = {},
): Promise<Place> {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : undefined;
  const signal = safeOpts?.signal;
  if (signal?.aborted) throw createAbortError();
  if (safeOpts?.worker !== false && typeof Worker !== 'undefined') {
    const t0 = performance.now();
    const fromPos = place?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const outcome = await runInWorker(spec, fromPos, signal);
    if (outcome.ok) {
      const horizonDeg = Number.isFinite(outcome.view.horizonRad)
        ? (outcome.view.horizonRad * 180) / Math.PI
        : 0;
      try {
        obs.event('boot.start-view', {
          ms: performance.now() - t0,
          busyMs: outcome.busyMs,
          slices: 1,
          offThread: true,
          horizonDeg,
        });
      } catch {
        // Never fail start-view resolution if observability throws.
      }
      const out: Place = { ...place, pos: { ...outcome.view.pos, h: 0 } };
      if (!linkHasLook) out.look = [outcome.view.look[0], outcome.view.look[1]];
      return out;
    }
    if (signal?.aborted) throw createAbortError();
  }
  const { findStartPlaceOnMain } = await import('./start-view-search.ts');
  return findStartPlaceOnMain(spec, place, linkHasLook, signal);
}
