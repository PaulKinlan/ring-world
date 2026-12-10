// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=digging`:
// Transfers padded density chunks, chunk removals, and debug seam-overlay toggles from
// `apps/web/src/digging/boot.ts` over a dedicated `MessagePort` directly into `DiggingPass`,
// auto-discovered via `apps/web/src/workers/render-bridges.ts` without touching `workers/render.ts`.
// Replays active chunks on WebGPU device recovery (`onPasses`) and resets on ring swap (`onRing`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

/** Maximum per-ring edited chunks cached in the bridge for `onPasses` replay. */
export const DIGGING_BRIDGE_MAX_CACHED_CHUNKS = 512;

export interface DiggingRenderPortMessage {
  readonly __arcwardDiggingRenderPort: true;
  readonly port: MessagePort;
}

export interface DiggingDensityChunkPayload {
  readonly key: string;
  readonly origin: RingPos;
  readonly size: number;
  readonly pad: number;
  readonly voxelSizeM: number;
  readonly positiveIsSolid: boolean;
  readonly foundationMaterialId?: number;
  readonly sdf: Int8Array | Float32Array;
  readonly material: Uint8Array;
}

export type DiggingRenderPortPayload =
  | {
      readonly type: 'syncChunks';
      readonly ringKey: RingKey;
      readonly upserts: readonly DiggingDensityChunkPayload[];
      readonly removals: readonly string[];
    }
  | {
      readonly type: 'setSeamOverlay';
      readonly ringKey?: RingKey;
      readonly enabled: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface DiggingDensityViewLike {
  readonly size: number;
  readonly pad?: number;
  readonly voxelSizeM?: number;
  readonly positiveIsSolid?: boolean;
  readonly foundationMaterialId?: number;
  readonly sdf: Int8Array | Float32Array;
  readonly material: Uint8Array;
}

export interface DiggingPassTaker {
  enqueueDensityChunk?(key: string, origin: RingPos, chunk: DiggingDensityViewLike): void;
  queueVolumeChunk?(key: string, origin: RingPos, chunk: DiggingDensityViewLike): void;
  removeChunk(key: string): boolean;
  setDebugSeamOverlay(enabled: boolean): void;
  clearChunks?(): void;
}

export interface DiggingRenderSender {
  syncChunks(
    ringKey: RingKey,
    upserts: readonly DiggingDensityChunkPayload[],
    removals?: readonly string[],
  ): void;
  setDebugSeamOverlay(enabled: boolean, ringKey?: RingKey): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesDiggingPass = (pass: RenderPass): pass is RenderPass & DiggingPassTaker => {
  const p = pass as Partial<DiggingPassTaker>;
  return (
    (typeof p.enqueueDensityChunk === 'function' || typeof p.queueVolumeChunk === 'function') &&
    typeof p.removeChunk === 'function' &&
    typeof p.setDebugSeamOverlay === 'function'
  );
};

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isFiniteOrigin(origin: unknown): origin is RingPos {
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return false;
  const o = origin as Record<string, unknown>;
  const ts0 = ownField(o, 'ts0');
  const s = ownField(o, 's');
  const u = ownField(o, 'u');
  const h = ownField(o, 'h');
  return (
    typeof ts0 === 'number' &&
    Number.isFinite(ts0) &&
    typeof s === 'number' &&
    Number.isFinite(s) &&
    typeof u === 'number' &&
    Number.isFinite(u) &&
    typeof h === 'number' &&
    Number.isFinite(h)
  );
}

function sanitizeChunkPayload(raw: unknown): DiggingDensityChunkPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const key = ownField(rec, 'key');
  if (typeof key !== 'string' || key.length === 0) return null;
  const origin = ownField(rec, 'origin');
  if (!isFiniteOrigin(origin)) return null;
  const size = ownField(rec, 'size');
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 3 || size > 66) {
    return null;
  }
  const pad = ownField(rec, 'pad');
  if (typeof pad !== 'number' || !Number.isInteger(pad) || pad < 1 || pad > 4) {
    return null;
  }
  const voxelSizeM = ownField(rec, 'voxelSizeM');
  if (typeof voxelSizeM !== 'number' || !Number.isFinite(voxelSizeM) || voxelSizeM <= 0) {
    return null;
  }
  const sdf = ownField(rec, 'sdf');
  const material = ownField(rec, 'material');
  if (!(sdf instanceof Int8Array || sdf instanceof Float32Array)) return null;
  if (!(material instanceof Uint8Array)) return null;
  const expected = size * size * size;
  if (sdf.length < expected || material.length < expected) return null;

  const rawFoundationId = ownField(rec, 'foundationMaterialId');
  const foundationId =
    typeof rawFoundationId === 'number' && Number.isInteger(rawFoundationId)
      ? rawFoundationId
      : undefined;

  return {
    key,
    origin: { ts0: origin.ts0, s: origin.s, u: origin.u, h: origin.h },
    size,
    pad,
    voxelSizeM,
    positiveIsSolid: ownField(rec, 'positiveIsSolid') !== false,
    ...(foundationId !== undefined ? { foundationMaterialId: foundationId } : {}),
    sdf,
    material,
  };
}

function enqueueToTaker(taker: DiggingPassTaker, item: DiggingDensityChunkPayload): void {
  const fn = taker.enqueueDensityChunk ?? taker.queueVolumeChunk;
  if (!fn) return;
  fn.call(taker, item.key, item.origin, {
    size: item.size,
    pad: item.pad,
    voxelSizeM: item.voxelSizeM,
    positiveIsSolid: item.positiveIsSolid,
    ...(item.foundationMaterialId !== undefined
      ? { foundationMaterialId: item.foundationMaterialId }
      : {}),
    sdf: item.sdf,
    material: item.material,
  });
}

function isTransferableArrayBuffer(buf: ArrayBufferLike): buf is ArrayBuffer {
  return typeof ArrayBuffer !== 'undefined' && buf instanceof ArrayBuffer;
}

/** Type guard identifying private pre/post-init `digging` `MessagePort` handoff messages. */
export function isDiggingRenderPortMessage(value: unknown): value is DiggingRenderPortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardDiggingRenderPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender transferring cloned density chunk arrays to the render worker. */
export function createDiggingRenderSender(port: MessagePort): DiggingRenderSender {
  let closed = false;
  const post = (payload: DiggingRenderPortPayload, transfer?: Transferable[]): void => {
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
    syncChunks(
      rk: RingKey,
      upserts: readonly DiggingDensityChunkPayload[],
      removals: readonly string[] = [],
    ): void {
      if (closed || (upserts.length === 0 && removals.length === 0)) return;
      const clonedUpserts: DiggingDensityChunkPayload[] = [];
      const transfers = new Set<ArrayBuffer>();

      for (let i = 0; i < upserts.length; i++) {
        const u = upserts[i];
        if (!u) continue;
        // Clone arrays so caller scratch storage stays intact while transferring standalone buffers.
        const sdfCopy = u.sdf.slice();
        const matCopy = u.material.slice();
        if (isTransferableArrayBuffer(sdfCopy.buffer)) transfers.add(sdfCopy.buffer);
        if (isTransferableArrayBuffer(matCopy.buffer)) transfers.add(matCopy.buffer);
        clonedUpserts.push({
          key: u.key,
          origin: { ts0: u.origin.ts0, s: u.origin.s, u: u.origin.u, h: u.origin.h },
          size: u.size,
          pad: u.pad,
          voxelSizeM: u.voxelSizeM,
          positiveIsSolid: u.positiveIsSolid,
          ...(u.foundationMaterialId !== undefined
            ? { foundationMaterialId: u.foundationMaterialId }
            : {}),
          sdf: sdfCopy,
          material: matCopy,
        });
      }

      const cleanRemovals: string[] = [];
      for (let i = 0; i < removals.length; i++) {
        const key = removals[i];
        if (typeof key === 'string' && key.length > 0) cleanRemovals.push(key);
      }

      if (clonedUpserts.length === 0 && cleanRemovals.length === 0) return;
      post({ type: 'syncChunks', ringKey: rk, upserts: clonedUpserts, removals: cleanRemovals }, [
        ...transfers,
      ]);
    },
    setDebugSeamOverlay(enabled: boolean, rk?: RingKey): void {
      post(
        rk !== undefined
          ? { type: 'setSeamOverlay', ringKey: rk, enabled: Boolean(enabled) }
          : { type: 'setSeamOverlay', enabled: Boolean(enabled) },
      );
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
 * Composes a digging `MessagePort` receiver onto `baseHooks` inside the render worker
 * (auto-discovered via `apps/web/src/workers/render-bridges.ts`). Zero cost when inactive.
 */
export function attachDiggingRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let cachedRingKey: RingKey | null = null;
  const cachedChunks = new Map<string, DiggingDensityChunkPayload>();
  let debugSeamOverlay = false;
  let takers: DiggingPassTaker[] = [];

  const cacheChunk = (rk: RingKey, item: DiggingDensityChunkPayload): void => {
    if (cachedRingKey !== rk) {
      cachedChunks.clear();
      cachedRingKey = rk;
    }
    cachedChunks.delete(item.key);
    cachedChunks.set(item.key, item);
    while (cachedChunks.size > DIGGING_BRIDGE_MAX_CACHED_CHUNKS) {
      const oldest = cachedChunks.keys().next().value;
      if (oldest === undefined) break;
      cachedChunks.delete(oldest);
    }
  };

  const pushClearToTakers = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        if (typeof taker.clearChunks === 'function') {
          taker.clearChunks();
        } else {
          for (const key of cachedChunks.keys()) {
            taker.removeChunk(key);
          }
        }
      } catch (err) {
        obs.error(err, { kind: 'render.digging.clear' });
      }
    }
  };

  const pushSeamOverlayToTakers = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setDebugSeamOverlay(debugSeamOverlay);
      } catch (err) {
        obs.error(err, { kind: 'render.digging.seamOverlay' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    pushSeamOverlayToTakers();
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.clearChunks?.();
        if (cachedRingKey !== null && (activeRingKey === null || cachedRingKey === activeRingKey)) {
          for (const item of cachedChunks.values()) {
            enqueueToTaker(taker, item);
          }
        }
      } catch (err) {
        obs.error(err, { kind: 'render.digging.replay' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<DiggingRenderPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'clear') {
      if (data.ringKey === undefined || cachedRingKey === data.ringKey) {
        cachedChunks.clear();
      }
      if (data.ringKey === undefined || activeRingKey === null || data.ringKey === activeRingKey) {
        pushClearToTakers();
      }
      return;
    }

    if (data.type === 'setSeamOverlay') {
      if (
        typeof data.ringKey === 'string' &&
        activeRingKey !== null &&
        data.ringKey !== activeRingKey
      ) {
        return;
      }
      debugSeamOverlay = Boolean(data.enabled);
      pushSeamOverlayToTakers();
      return;
    }

    if (data.type === 'syncChunks' && typeof data.ringKey === 'string') {
      const rk = data.ringKey;
      if (activeRingKey !== null && rk !== activeRingKey) return;

      const rawRemovals = Array.isArray(data.removals) ? data.removals : [];
      const rawUpserts = Array.isArray(data.upserts) ? data.upserts : [];

      for (let i = 0; i < rawRemovals.length; i++) {
        const key = rawRemovals[i];
        if (typeof key !== 'string' || key.length === 0) continue;
        if (cachedRingKey === rk) cachedChunks.delete(key);
        for (let j = 0; j < takers.length; j++) {
          const taker = takers[j];
          if (!taker) continue;
          try {
            taker.removeChunk(key);
          } catch (err) {
            obs.error(err, { kind: 'render.digging.remove' });
          }
        }
      }

      for (let i = 0; i < rawUpserts.length; i++) {
        const clean = sanitizeChunkPayload(rawUpserts[i]);
        if (!clean) continue;
        cacheChunk(rk, clean);
        for (let j = 0; j < takers.length; j++) {
          const taker = takers[j];
          if (!taker) continue;
          try {
            enqueueToTaker(taker, clean);
          } catch (err) {
            obs.error(err, { kind: 'render.digging.enqueue' });
          }
        }
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      activePort.removeEventListener('message', onPortMessage);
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
    if (!isDiggingRenderPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = ringKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        pushClearToTakers();
        cachedChunks.clear();
        cachedRingKey = nextKey;
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = ringKey(ring);
      if (cachedRingKey !== null && cachedRingKey !== activeRingKey) {
        cachedChunks.clear();
      }
      takers = passes.filter(takesDiggingPass);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
