// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=building` (#1717):
// Transfers placed modular shelter batches from `apps/web/src/building/boot.ts` over a
// dedicated `MessagePort` directly into `BuildingPass.setBuildingBatch(...)` & `setReducedMotion(...)`,
// auto-discovered in `apps/web/src/workers/render-bridges.ts` without touching `workers/render.ts`.
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { BuildingStateSnapshot } from './types.ts';

/** Compact structured-cloned/transferred SoA batch matching `@arcward/render` `BuildingPartInstanceBufferLike`. */
export interface BuildingRenderBatchPayload {
  readonly count: number;
  readonly ringKey: RingKey;
  readonly ts0: Int32Array | Float64Array;
  readonly s: Float64Array | Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly partKindId: Uint8Array | Uint16Array;
  readonly scaleX: Float32Array;
  readonly scaleY: Float32Array;
  readonly scaleZ: Float32Array;
  readonly enclosed: Uint8Array;
  readonly patina: Float32Array;
  readonly seed: Uint32Array;
}

export interface BuildingRenderPortMessage {
  readonly __arcwardBuildingRenderPort: true;
  readonly port: MessagePort;
}

export type BuildingRenderPortPayload =
  | {
      readonly type: 'setBatch';
      readonly ringKey: RingKey;
      readonly reducedMotion: boolean;
      readonly batch: BuildingRenderBatchPayload;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface BuildingPassTaker {
  setBuildingBatch(batch: BuildingRenderBatchPayload | null): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface BuildingRenderSender {
  send(snapshot: BuildingStateSnapshot | null, reducedMotion?: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesBuildingBatch = (pass: RenderPass): pass is RenderPass & BuildingPassTaker =>
  typeof (pass as Partial<BuildingPassTaker>).setBuildingBatch === 'function';

/** Type guard identifying private pre/post-init `building` `MessagePort` handoff messages. */
export function isBuildingRenderPortMessage(value: unknown): value is BuildingRenderPortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardBuildingRenderPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender streaming sliced `ArrayBuffer` transfers to the render worker. */
export function createBuildingRenderSender(port: MessagePort): BuildingRenderSender {
  let closed = false;
  const post = (payload: BuildingRenderPortPayload, transfer?: Transferable[]): void => {
    if (closed) return;
    try {
      if (transfer && transfer.length > 0) {
        port.postMessage(payload, transfer);
      } else {
        port.postMessage(payload);
      }
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };

  return {
    send(snapshot: BuildingStateSnapshot | null, reducedMotion = false): void {
      if (!snapshot?.active || snapshot.count <= 0) {
        post(
          snapshot?.ringKey !== undefined
            ? { type: 'clear', ringKey: snapshot.ringKey }
            : { type: 'clear' },
        );
        return;
      }

      const src = snapshot.parts;
      if (!src || typeof src !== 'object') {
        post({ type: 'clear', ringKey: snapshot.ringKey });
        return;
      }
      const maxLen = Math.min(
        src.ts0?.length ?? 0,
        src.s?.length ?? 0,
        src.u?.length ?? 0,
        src.h?.length ?? 0,
        src.yawRad?.length ?? 0,
        src.partKindId?.length ?? 0,
        src.scaleX?.length ?? 0,
        src.scaleY?.length ?? 0,
        src.scaleZ?.length ?? 0,
        src.enclosed?.length ?? 0,
        src.patina?.length ?? 0,
        src.seed?.length ?? 0,
      );
      const rawCount = Math.min(snapshot.count, src.count, maxLen);
      const count = Number.isFinite(rawCount) ? Math.floor(rawCount) : 0;
      if (count <= 0) {
        post({ type: 'clear', ringKey: snapshot.ringKey });
        return;
      }

      // Copy only active [0, count) slices into standalone ArrayBuffers for zero-tail transfer.
      const ts0 = src.ts0.subarray(0, count).slice();
      const s = src.s.subarray(0, count).slice();
      const u = src.u.subarray(0, count).slice();
      const h = src.h.subarray(0, count).slice();
      const yawRad = src.yawRad.subarray(0, count).slice();
      const partKindId = src.partKindId.subarray(0, count).slice();
      const scaleX = src.scaleX.subarray(0, count).slice();
      const scaleY = src.scaleY.subarray(0, count).slice();
      const scaleZ = src.scaleZ.subarray(0, count).slice();
      const enclosed = src.enclosed.subarray(0, count).slice();
      const patina = src.patina.subarray(0, count).slice();
      const seed = src.seed.subarray(0, count).slice();

      const batch: BuildingRenderBatchPayload = {
        count,
        ringKey: snapshot.ringKey,
        ts0,
        s,
        u,
        h,
        yawRad,
        partKindId,
        scaleX,
        scaleY,
        scaleZ,
        enclosed,
        patina,
        seed,
      };
      const transfer: Transferable[] = [
        ts0.buffer,
        s.buffer,
        u.buffer,
        h.buffer,
        yawRad.buffer,
        partKindId.buffer,
        scaleX.buffer,
        scaleY.buffer,
        scaleZ.buffer,
        enclosed.buffer,
        patina.buffer,
        seed.buffer,
      ];
      post({ type: 'setBatch', ringKey: snapshot.ringKey, reducedMotion, batch }, transfer);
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
 * Composes a building-batch `MessagePort` receiver onto `baseHooks` inside the render worker
 * (auto-discovered via `apps/web/src/workers/render-bridges.ts`). Zero cost when inactive.
 */
export function attachBuildingRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks = baseHooks && typeof baseHooks === 'object' ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestState: {
    readonly ringKey: RingKey;
    readonly reducedMotion: boolean;
    readonly batch: BuildingRenderBatchPayload;
  } | null = null;
  let takers: BuildingPassTaker[] = [];

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  const pushToTakers = (batch: BuildingRenderBatchPayload | null, reducedMotion = false): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setBuildingBatch(batch);
      } catch (err) {
        obs.error(err, { kind: 'render.building.set' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestState !== null && (activeRingKey === null || latestState.ringKey === activeRingKey)) {
      pushToTakers(latestState.batch, latestState.reducedMotion);
    } else {
      pushToTakers(null, false);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<BuildingRenderPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined || latestState?.ringKey === data.ringKey) {
        latestState = null;
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(null, false);
      }
      return;
    }
    if (
      data.type === 'setBatch' &&
      typeof data.ringKey === 'string' &&
      data.batch &&
      typeof data.batch === 'object'
    ) {
      const reduced = Boolean(data.reducedMotion);
      latestState = { ringKey: data.ringKey, reducedMotion: reduced, batch: data.batch };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(data.batch, reduced);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      const prev = activePort;
      try {
        prev.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore broken port teardown.
      }
      try {
        prev.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore broken MessagePort implementations.
    }
  };

  if (scope && typeof scope.addEventListener === 'function') {
    scope.addEventListener('message', (ev: MessageEvent) => {
      if (!isBuildingRenderPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  }

  return {
    onInit(init) {
      safeBase.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        latestState = null;
        pushToTakers(null, false);
      }
      safeBase.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes)
        ? passes.filter((p) => Boolean(p) && takesBuildingBatch(p))
        : [];
      replayActive();
      safeBase.onPasses?.(passes, ring);
    },
  };
}
