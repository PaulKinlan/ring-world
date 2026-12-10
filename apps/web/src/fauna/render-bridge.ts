// Zero-`@arcward/core`-change MessagePort bridge for `?flags=fauna` (#1356):
// Transfers a private `MessagePort` into the render worker so active creature SoA batches can be
// sent directly to `FaunaPass.setFaunaBatch(...)`, replayed on `onPasses`, and cleared cleanly
// across ring swaps (`onRing`).
import type { RenderPass, Rgb, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { FaunaBodyPlan } from '@arcward/worldgen';
import {
  clampSNormToOptionBLand,
  isLandBoundBodyPlan,
  isOneillOptionBFaunaWindow,
  normalizeRingPosSNorm,
  optionBFaunaWindowPairCount,
  sNormToTileCoords,
} from './calls.ts';

export interface FaunaSpeciesRenderSpec {
  readonly id: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly bodyLengthM: number;
  readonly shoulderHeightM: number;
  readonly cruiseSpeedMps: number;
  readonly baseRgb: Rgb;
  readonly accentRgb: Rgb;
}

export interface FaunaRenderBatch {
  readonly ringKey: RingKey;
  readonly count: number;
  readonly ts0?: Float64Array | Int32Array;
  readonly s: Float64Array | Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly pitchRad?: Float32Array;
  readonly speedMps?: Float32Array;
  readonly velS?: Float32Array;
  readonly velU?: Float32Array;
  readonly phaseOffset?: Float32Array;
  readonly gaitPhase?: Float32Array;
  readonly speciesId: Uint16Array;
  readonly species: readonly FaunaSpeciesRenderSpec[];
}

export const FAUNA_PORT_FLAG = '__arcwardFaunaPort';

export interface FaunaPortMessage {
  readonly __arcwardFaunaPort: true;
  readonly port: MessagePort;
}

export type FaunaPortPayload =
  | {
      readonly type: 'setBatch';
      readonly batch: FaunaRenderBatch;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface FaunaPassTaker {
  setFaunaBatch(batch: FaunaRenderBatch | null): void;
}

export interface FaunaRenderSender {
  send(batch: FaunaRenderBatch): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesFaunaBatch = (pass: RenderPass): pass is RenderPass & FaunaPassTaker =>
  typeof (pass as Partial<FaunaPassTaker>).setFaunaBatch === 'function';

/** Type guard for the private pre/post-init fauna MessagePort handoff message. */
export function isFaunaPortMessage(value: unknown): value is FaunaPortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardFaunaPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createFaunaRenderSender(port: MessagePort): FaunaRenderSender {
  let closed = false;
  const post = (payload: FaunaPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(batch: FaunaRenderBatch): void {
      post({ type: 'setBatch', batch });
    },
    clear(rk?: RingKey): void {
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        port.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

/**
 * Reusable zero-allocation packer copying active creatures (`0..count-1`) into standalone
 * sliced arrays safe to post across `MessagePort`.
 */
export interface FaunaBatchPacker {
  pack(
    rk: RingKey,
    count: number,
    src: {
      readonly ts0: Float64Array;
      readonly s: Float32Array;
      readonly u: Float64Array;
      readonly h: Float32Array;
      readonly yawRad: Float32Array;
      readonly velS: Float32Array;
      readonly velU: Float32Array;
      readonly gaitPhase: Float32Array;
      readonly speciesId: Uint16Array;
    },
    species: readonly FaunaSpeciesRenderSpec[],
    spec?: RingSpec | null,
  ): FaunaRenderBatch;
}

export function createFaunaBatchPacker(maxCapacity: number): FaunaBatchPacker {
  const cap =
    typeof maxCapacity === 'number' && Number.isFinite(maxCapacity) && maxCapacity > 0
      ? Math.floor(maxCapacity)
      : 0;
  const ts0 = new Float64Array(cap);
  const s = new Float32Array(cap);
  const u = new Float64Array(cap);
  const h = new Float32Array(cap);
  const yawRad = new Float32Array(cap);
  const velS = new Float32Array(cap);
  const velU = new Float32Array(cap);
  const gaitPhase = new Float32Array(cap);
  const speciesId = new Uint16Array(cap);
  const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  return {
    pack(rk, count, src, species, spec): FaunaRenderBatch {
      const requested =
        typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      const n = Math.min(
        requested,
        cap,
        src.ts0.length,
        src.s.length,
        src.u.length,
        src.h.length,
        src.yawRad.length,
        src.velS.length,
        src.velU.length,
        src.gaitPhase.length,
        src.speciesId.length,
      );
      if (n > 0) {
        ts0.set(src.ts0.subarray(0, n));
        s.set(src.s.subarray(0, n));
        u.set(src.u.subarray(0, n));
        h.set(src.h.subarray(0, n));
        yawRad.set(src.yawRad.subarray(0, n));
        velS.set(src.velS.subarray(0, n));
        velU.set(src.velU.subarray(0, n));
        gaitPhase.set(src.gaitPhase.subarray(0, n));
        speciesId.set(src.speciesId.subarray(0, n));
        if (spec && optionBFaunaWindowPairCount(spec) > 0) {
          for (let i = 0; i < n; i++) {
            const sp = species[speciesId[i] as number];
            if (!sp || !isLandBoundBodyPlan(sp.bodyPlan)) continue;
            tmpPos.ts0 = ts0[i] as number;
            tmpPos.s = s[i] as number;
            const sNorm = normalizeRingPosSNorm(spec, tmpPos);
            if (isOneillOptionBFaunaWindow(spec, sNorm)) {
              const landSNorm = clampSNormToOptionBLand(spec, sNorm);
              sNormToTileCoords(spec, landSNorm, ts0, s, i);
            }
          }
        }
      }
      return {
        ringKey: rk,
        count: n,
        ts0: ts0.subarray(0, n),
        s: s.subarray(0, n),
        u: u.subarray(0, n),
        h: h.subarray(0, n),
        yawRad: yawRad.subarray(0, n),
        velS: velS.subarray(0, n),
        velU: velU.subarray(0, n),
        gaitPhase: gaitPhase.subarray(0, n),
        speciesId: speciesId.subarray(0, n),
        species,
      };
    },
  };
}

/**
 * Composes a fauna `MessagePort` receiver onto `baseHooks` inside the render worker.
 * Strictly inert with zero overhead when `?flags=fauna` is off.
 */
export function attachFaunaRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestBatch: FaunaRenderBatch | null = null;
  let takers: FaunaPassTaker[] = [];

  const pushToTakers = (batch: FaunaRenderBatch | null): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setFaunaBatch(batch);
      } catch (err) {
        obs.error(err, { kind: 'render.fauna.setBatch' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<FaunaPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (data.type === 'setBatch' && data.batch && typeof data.batch.ringKey === 'string') {
      latestBatch = data.batch;
      if (activeRingKey === null || data.batch.ringKey === activeRingKey) {
        pushToTakers(data.batch);
      }
    }
  };

  const safeRingKey = (spec: RingSpec): RingKey | null => {
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore teardown errors on prior port.
      }
      try {
        activePort.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    port.start?.();
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isFaunaPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = passes.filter(takesFaunaBatch);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
