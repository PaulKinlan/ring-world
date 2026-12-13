// Main-thread client for off-thread acoustic world probing (`Rank #4`).
// Keeps `@arcward/worldgen` 100% off the bare `/` browser main thread by delegating terrain,
// water, canopy, cliff-echo, and Builders' Hall queries to `world-probe.worker.ts` with
// single-flight backpressure, stationary deadband, and zero-allocation 14-Float64 decoding.
import { deltaPosS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { seedWorkerDetmath } from '../integration/detmath-seed.ts';
import { toTrustedScriptUrl } from '../skeleton/trusted-types.ts';
import type { WorldAcousticProbe } from './world-probe.ts';
import worldProbeWorkerUrl from './world-probe.worker.ts?worker&url';
import type { FallbackAcousticProber } from './world-probe-fallback.ts';
import {
  type AudioProbeWorkerRequest,
  type AudioProbeWorkerResponse,
  createMutableAcousticProbe,
  unpackAcousticProbeResult,
} from './world-probe-protocol.ts';

/** Skip redundant worker probe messages when player moved less than 0.5 m and turned < 0.05 rad. */
const PROBE_MOVE_DEADBAND_M = 0.5;
const PROBE_YAW_DEADBAND_RAD = 0.05;

export interface AudioWorldProbeSnapshot {
  readonly probe: WorldAcousticProbe | undefined;
  readonly hallResonance: number;
}

export interface AudioWorldProbeClient {
  readonly offThread: boolean;
  setRing(spec: RingSpec | undefined): void;
  requestProbe(
    spec: RingSpec,
    pos: RingPos,
    yawRad: number,
    airDensity: number,
    airThicknessM: number,
  ): void;
  getLatest(): AudioWorldProbeSnapshot;
  dispose(): void;
}

export interface CreateAudioWorldProbeClientOptions {
  /** Custom Worker factory for unit tests. Defaults to `new Worker(...)` when available. */
  readonly createWorker?: () => Worker;
  /** Disable Web Worker mode explicitly (for testing fallback). */
  readonly worker?: boolean;
}

function defaultCreateWorker(): Worker {
  return new Worker(toTrustedScriptUrl(worldProbeWorkerUrl) as unknown as string, {
    type: 'module',
    name: 'audio-world-probe',
  });
}

export function createAudioWorldProbeClient(
  opts: CreateAudioWorldProbeClientOptions = {},
): AudioWorldProbeClient {
  let disposed = false;
  let ringGen = 0;
  let seq = 0;
  let sentSpec: RingSpec | undefined;
  let inFlight = false;
  let hasLatestProbe = false;
  let latestHallResonance = 0;
  let hasLastRequested = false;
  const lastReqPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  let lastReqYaw = 0;
  const probeScratch = createMutableAcousticProbe();
  let fallbackProbe: WorldAcousticProbe | undefined;

  let worker: Worker | null = null;
  let fallback: FallbackAcousticProber | null = null;
  let fallbackLoading = false;

  const startFallback = () => {
    if (disposed || fallback || fallbackLoading) return;
    fallbackLoading = true;
    void import('./world-probe-fallback.ts')
      .then((m) => m.createFallbackAcousticProber())
      .then((prober) => {
        if (!disposed) fallback = prober;
      })
      .catch(() => {
        fallbackLoading = false;
      });
  };

  const onWorkerMessage = (ev: MessageEvent) => {
    if (disposed) return;
    const data = ev?.data as AudioProbeWorkerResponse | null | undefined;
    if (!data || typeof data !== 'object' || data.type !== 'result') return;
    if (data.ringGen !== ringGen) return;
    inFlight = false;
    if (data.hasProbe && data.packed instanceof ArrayBuffer) {
      latestHallResonance = unpackAcousticProbeResult(data.packed, probeScratch);
      hasLatestProbe = true;
    } else if (data.packed instanceof ArrayBuffer) {
      latestHallResonance = unpackAcousticProbeResult(data.packed, probeScratch);
      hasLatestProbe = false;
    }
  };

  const onWorkerError = () => {
    if (disposed) return;
    teardownWorker();
    startFallback();
  };

  const teardownWorker = () => {
    const cur = worker;
    worker = null;
    inFlight = false;
    if (!cur) return;
    try {
      cur.removeEventListener('message', onWorkerMessage);
    } catch {
      // Ignore detach errors.
    }
    try {
      cur.removeEventListener('error', onWorkerError);
    } catch {
      // Ignore detach errors.
    }
    try {
      cur.removeEventListener('messageerror', onWorkerError);
    } catch {
      // Ignore detach errors.
    }
    try {
      cur.terminate();
    } catch {
      // Ignore terminate errors.
    }
  };

  const canUseWorker =
    opts.worker !== false &&
    (typeof opts.createWorker === 'function' || typeof Worker === 'function');
  if (canUseWorker) {
    try {
      const factory =
        typeof opts.createWorker === 'function' ? opts.createWorker : defaultCreateWorker;
      worker = factory();
      worker.addEventListener('message', onWorkerMessage);
      worker.addEventListener('error', onWorkerError);
      worker.addEventListener('messageerror', onWorkerError);
      try {
        seedWorkerDetmath(worker);
      } catch {
        // Detmath seeding is best-effort for custom test workers.
      }
    } catch {
      teardownWorker();
      startFallback();
    }
  } else {
    startFallback();
  }

  const sendRingToWorker = (spec: RingSpec) => {
    if (!worker) return;
    sentSpec = spec;
    const msg: AudioProbeWorkerRequest = { type: 'ring', ringGen, spec };
    try {
      worker.postMessage(msg);
    } catch {
      teardownWorker();
      startFallback();
    }
  };

  const needsNewProbe = (spec: RingSpec, pos: RingPos, yawRad: number): boolean => {
    if (!hasLastRequested) return true;
    const dS =
      Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
        ? deltaPosS(lastReqPos, pos, spec.circumferenceM)
        : (pos.ts0 - lastReqPos.ts0) * TILE_BASE_M + (pos.s - lastReqPos.s);
    const dU = pos.u - lastReqPos.u;
    const dH = pos.h - lastReqPos.h;
    const dist = Number.isFinite(dS) ? Math.hypot(dS, dU, dH) : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(dist) || dist >= PROBE_MOVE_DEADBAND_M) return true;
    const dYaw = Math.abs(yawRad - lastReqYaw);
    return dYaw >= PROBE_YAW_DEADBAND_RAD;
  };

  return {
    get offThread(): boolean {
      return worker !== null;
    },

    setRing(spec: RingSpec | undefined): void {
      if (disposed) return;
      ringGen++;
      inFlight = false;
      hasLatestProbe = false;
      fallbackProbe = undefined;
      latestHallResonance = 0;
      hasLastRequested = false;
      sentSpec = undefined;
      fallback?.reset();
      if (spec && worker) {
        sendRingToWorker(spec);
      }
    },

    requestProbe(spec, pos, yawRad, airDensity, airThicknessM): void {
      if (disposed) return;
      if (worker) {
        if (sentSpec !== spec) {
          ringGen++;
          inFlight = false;
          hasLatestProbe = false;
          latestHallResonance = 0;
          hasLastRequested = false;
          sendRingToWorker(spec);
        }
        if (inFlight) return;
        if (hasLatestProbe && !needsNewProbe(spec, pos, yawRad)) return;
        inFlight = true;
        hasLastRequested = true;
        lastReqPos.ts0 = pos.ts0;
        lastReqPos.s = pos.s;
        lastReqPos.u = pos.u;
        lastReqPos.h = pos.h;
        lastReqYaw = yawRad;
        const msg: AudioProbeWorkerRequest = {
          type: 'probe',
          ringGen,
          seq: ++seq,
          ts0: pos.ts0,
          s: pos.s,
          u: pos.u,
          h: pos.h,
          yawRad,
          airDensity,
          airThicknessM,
        };
        try {
          worker.postMessage(msg);
        } catch {
          teardownWorker();
          startFallback();
        }
        return;
      }

      if (fallback) {
        const res = fallback.probe(spec, pos, yawRad, airDensity, airThicknessM);
        fallbackProbe = res.probe;
        latestHallResonance = res.hallResonance;
        hasLatestProbe = res.probe !== undefined;
      }
    },

    getLatest(): AudioWorldProbeSnapshot {
      return {
        probe: worker ? (hasLatestProbe ? probeScratch : undefined) : fallbackProbe,
        hallResonance: latestHallResonance,
      };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      teardownWorker();
      fallback?.reset();
      fallback = null;
      fallbackProbe = undefined;
      hasLatestProbe = false;
      latestHallResonance = 0;
    },
  };
}
