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
  readonly ownedByLocal?: Uint8Array;
  readonly count: number;
  readonly ringKey: RingKey;
  readonly ts0: Int32Array | Float64Array;
  readonly s: Float64Array | Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly mat?: Uint8Array;
  readonly partKindId: Uint8Array | Uint16Array;
  readonly scaleX: Float32Array;
  readonly scaleY: Float32Array;
  readonly scaleZ: Float32Array;
  readonly enclosed: Uint8Array;
  readonly patina: Float32Array;
  readonly seed: Uint32Array;
  readonly preview?: Uint8Array | Uint16Array | Float32Array;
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
  send(
    snapshot: BuildingStateSnapshot | null,
    reducedMotion?: boolean,
    ownership?: Uint8Array,
  ): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const MAX_BUILDING_RING_KEY_CHARS = 256;

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors from render-worker bridge dispatch.
  }
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_BUILDING_RING_KEY_CHARS;
}

const takesBuildingBatch = (pass: RenderPass): pass is RenderPass & BuildingPassTaker =>
  pass !== null &&
  typeof pass === 'object' &&
  typeof (pass as Partial<BuildingPassTaker>).setBuildingBatch === 'function';

/** Type guard identifying private pre/post-init `building` `MessagePort` handoff messages. */
export function isBuildingRenderPortMessage(value: unknown): value is BuildingRenderPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (!Object.hasOwn(value, '__arcwardBuildingRenderPort') || !Object.hasOwn(value, 'port')) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardBuildingRenderPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

const MAX_RENDER_BATCH_PARTS = 4096;

function isSizedTypedArray(raw: unknown, minLen: number): boolean {
  return (
    ArrayBuffer.isView(raw) &&
    'length' in raw &&
    typeof (raw as { length: unknown }).length === 'number' &&
    (raw as { length: number }).length >= minLen
  );
}

function isValidBatchPayload(raw: unknown): raw is BuildingRenderBatchPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (!Object.hasOwn(raw, 'count')) return false;
  const b = raw as Record<string, unknown>;
  if (
    typeof b.count !== 'number' ||
    !Number.isInteger(b.count) ||
    b.count <= 0 ||
    b.count > MAX_RENDER_BATCH_PARTS
  ) {
    return false;
  }
  const n = b.count;
  return (
    Object.hasOwn(b, 'ts0') &&
    isSizedTypedArray(b.ts0, n) &&
    Object.hasOwn(b, 's') &&
    isSizedTypedArray(b.s, n) &&
    Object.hasOwn(b, 'u') &&
    isSizedTypedArray(b.u, n) &&
    Object.hasOwn(b, 'h') &&
    isSizedTypedArray(b.h, n) &&
    Object.hasOwn(b, 'yawRad') &&
    isSizedTypedArray(b.yawRad, n) &&
    Object.hasOwn(b, 'partKindId') &&
    isSizedTypedArray(b.partKindId, n) &&
    (!Object.hasOwn(b, 'mat') ||
      b.mat === undefined ||
      (b.mat instanceof Uint8Array && b.mat.length >= n)) &&
    Object.hasOwn(b, 'scaleX') &&
    isSizedTypedArray(b.scaleX, n) &&
    Object.hasOwn(b, 'scaleY') &&
    isSizedTypedArray(b.scaleY, n) &&
    Object.hasOwn(b, 'scaleZ') &&
    isSizedTypedArray(b.scaleZ, n) &&
    Object.hasOwn(b, 'enclosed') &&
    isSizedTypedArray(b.enclosed, n) &&
    Object.hasOwn(b, 'patina') &&
    isSizedTypedArray(b.patina, n) &&
    Object.hasOwn(b, 'seed') &&
    isSizedTypedArray(b.seed, n) &&
    (!Object.hasOwn(b, 'ownedByLocal') ||
      (b.ownedByLocal instanceof Uint8Array && b.ownedByLocal.length === n)) &&
    (!Object.hasOwn(b, 'preview') || b.preview === undefined || isSizedTypedArray(b.preview, n))
  );
}

/** Creates a main-thread sender streaming sliced `ArrayBuffer` transfers to the render worker. */
export function createBuildingRenderSender(port: MessagePort): BuildingRenderSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  const post = (payload: BuildingRenderPortPayload, transfer?: Transferable[]): void => {
    if (closed || !safePort) return;
    try {
      if (transfer && transfer.length > 0) {
        safePort.postMessage(payload, transfer);
      } else {
        safePort.postMessage(payload);
      }
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };

  return {
    send(
      snapshot: BuildingStateSnapshot | null,
      reducedMotion = false,
      ownership?: Uint8Array,
    ): void {
      const rk = isValidRingKey(snapshot?.ringKey) ? snapshot.ringKey : undefined;
      if (
        !snapshot ||
        typeof snapshot !== 'object' ||
        !snapshot.active ||
        typeof snapshot.count !== 'number' ||
        !Number.isFinite(snapshot.count) ||
        snapshot.count <= 0 ||
        !rk
      ) {
        post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
        return;
      }

      const src = snapshot.parts;
      if (
        !src ||
        typeof src !== 'object' ||
        typeof src.count !== 'number' ||
        !Number.isFinite(src.count) ||
        !ArrayBuffer.isView(src.ts0) ||
        !ArrayBuffer.isView(src.s) ||
        !ArrayBuffer.isView(src.u) ||
        !ArrayBuffer.isView(src.h) ||
        !ArrayBuffer.isView(src.yawRad) ||
        !ArrayBuffer.isView(src.partKindId) ||
        !ArrayBuffer.isView(src.scaleX) ||
        !ArrayBuffer.isView(src.scaleY) ||
        !ArrayBuffer.isView(src.scaleZ) ||
        !ArrayBuffer.isView(src.enclosed) ||
        !ArrayBuffer.isView(src.patina) ||
        !ArrayBuffer.isView(src.seed)
      ) {
        post({ type: 'clear', ringKey: rk });
        return;
      }
      const count = Math.min(
        MAX_RENDER_BATCH_PARTS,
        Math.floor(snapshot.count),
        Math.floor(src.count),
        src.ts0.length,
        src.s.length,
        src.u.length,
        src.h.length,
        src.yawRad.length,
        src.partKindId.length,
        src.scaleX.length,
        src.scaleY.length,
        src.scaleZ.length,
        src.enclosed.length,
        src.patina.length,
        src.seed.length,
      );
      if (count <= 0) {
        post({ type: 'clear', ringKey: rk });
        return;
      }

      // Copy only active [0, count) slices into standalone ArrayBuffers for zero-tail transfer.
      const ts0 = src.ts0.subarray(0, count).slice();
      const s = src.s.subarray(0, count).slice();
      const u = src.u.subarray(0, count).slice();
      const h = src.h.subarray(0, count).slice();
      const yawRad = src.yawRad.subarray(0, count).slice();
      const mat = src.mat?.slice(0, count);
      const partKindId = src.partKindId.subarray(0, count).slice();
      const scaleX = src.scaleX.subarray(0, count).slice();
      const scaleY = src.scaleY.subarray(0, count).slice();
      const scaleZ = src.scaleZ.subarray(0, count).slice();
      const enclosed = src.enclosed.subarray(0, count).slice();
      const patina = src.patina.subarray(0, count).slice();
      const seed = src.seed.subarray(0, count).slice();
      const srcPreview = (src as { readonly preview?: unknown }).preview;
      const preview =
        srcPreview instanceof Uint8Array && srcPreview.length >= count
          ? srcPreview.subarray(0, count).slice()
          : srcPreview instanceof Uint16Array && srcPreview.length >= count
            ? srcPreview.subarray(0, count).slice()
            : srcPreview instanceof Float32Array && srcPreview.length >= count
              ? srcPreview.subarray(0, count).slice()
              : undefined;

      const ownedByLocal =
        ownership instanceof Uint8Array && ownership.length >= count
          ? ownership.slice(0, count)
          : undefined;
      const batch: BuildingRenderBatchPayload = {
        ...(ownedByLocal ? { ownedByLocal } : {}),
        count,
        ringKey: rk,
        ts0,
        s,
        u,
        h,
        yawRad,
        partKindId,
        ...(mat ? { mat } : {}),
        scaleX,
        scaleY,
        scaleZ,
        enclosed,
        patina,
        seed,
        ...(preview ? { preview } : {}),
      };
      const transfer: Transferable[] = [
        ts0.buffer,
        s.buffer,
        u.buffer,
        h.buffer,
        yawRad.buffer,
        partKindId.buffer,
        ...(mat ? [mat.buffer] : []),
        scaleX.buffer,
        scaleY.buffer,
        scaleZ.buffer,
        enclosed.buffer,
        patina.buffer,
        seed.buffer,
        ...(preview ? [preview.buffer] : []),
        ...(ownedByLocal ? [ownedByLocal.buffer] : []),
      ];
      post(
        { type: 'setBatch', ringKey: rk, reducedMotion: Boolean(reducedMotion), batch },
        transfer,
      );
    },
    clear(rk?: RingKey): void {
      if (rk !== undefined && !isValidRingKey(rk)) return;
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    close(): void {
      if (closed) return;
      closed = true;
      try {
        safePort?.close?.();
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
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestState: {
    readonly ringKey: RingKey;
    readonly reducedMotion: boolean;
    readonly batch: BuildingRenderBatchPayload;
  } | null = null;
  let takers: BuildingPassTaker[] = [];

  const pushToTakers = (batch: BuildingRenderBatchPayload | null, reducedMotion = false): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setBuildingBatch(batch);
      } catch (err) {
        safeObsError(err, { kind: 'render.building.set' });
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
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, 'type')) {
      return;
    }
    if (data.type === 'clear') {
      const rk = Object.hasOwn(data, 'ringKey') ? data.ringKey : undefined;
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (rk === undefined || latestState?.ringKey === rk) {
        latestState = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushToTakers(null, false);
      }
      return;
    }
    if (
      data.type === 'setBatch' &&
      Object.hasOwn(data, 'ringKey') &&
      Object.hasOwn(data, 'batch') &&
      isValidRingKey(data.ringKey) &&
      isValidBatchPayload(data.batch)
    ) {
      const reduced = Object.hasOwn(data, 'reducedMotion') ? Boolean(data.reducedMotion) : false;
      latestState = { ringKey: data.ringKey, reducedMotion: reduced, batch: data.batch };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(data.batch, reduced);
      }
    }
  };

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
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
        // Ignore stale listener removal errors.
      }
      try {
        activePort.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore port attachment errors on closed or stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isBuildingRenderPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Isolate worker-scope registration failures.
  }

  return {
    onInit(init) {
      try {
        safeHooks.onInit?.(init);
      } catch (err) {
        safeObsError(err, { kind: 'render.building.onInit' });
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        latestState = null;
        pushToTakers(null, false);
      }
      try {
        safeHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.building.onRing' });
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesBuildingBatch) : [];
      replayActive();
      try {
        safeHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'render.building.onPasses' });
      }
    },
  };
}
