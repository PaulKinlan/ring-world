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

export interface TerrainDigCutoutRect {
  readonly key: string;
  readonly origin: RingPos;
  readonly spanM: number;
}

export interface TerrainCutoutPassTaker {
  setDigCutouts(rects: readonly TerrainDigCutoutRect[]): void;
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

const MAX_DIGGING_RING_KEY_CHARS = 256;
const MAX_DIGGING_CHUNK_KEY_CHARS = 256;

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors from render-worker bridge dispatch.
  }
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_DIGGING_RING_KEY_CHARS;
}

const takesDiggingPass = (pass: RenderPass): pass is RenderPass & DiggingPassTaker => {
  if (!pass || typeof pass !== 'object') return false;
  const p = pass as Partial<DiggingPassTaker>;
  return (
    (typeof p.enqueueDensityChunk === 'function' || typeof p.queueVolumeChunk === 'function') &&
    typeof p.removeChunk === 'function' &&
    typeof p.setDebugSeamOverlay === 'function'
  );
};

const takesTerrainCutoutPass = (pass: RenderPass): pass is RenderPass & TerrainCutoutPassTaker => {
  if (!pass || typeof pass !== 'object') return false;
  const p = pass as Partial<TerrainCutoutPassTaker>;
  return typeof p.setDigCutouts === 'function';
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
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_DIGGING_CHUNK_KEY_CHARS) {
    return null;
  }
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

export function hasSdfSurfaceCrossing(sdf: Int8Array | Float32Array): boolean {
  let mask = 0;
  for (let i = 0; i < sdf.length; i++) {
    mask |= (sdf[i] as number) >= 0 ? 1 : 2;
    if (mask === 3) return true;
  }
  return false;
}

/** Type guard identifying private pre/post-init `digging` `MessagePort` handoff messages. */
export function isDiggingRenderPortMessage(value: unknown): value is DiggingRenderPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (ownField(rec, '__arcwardDiggingRenderPort') !== true) return false;
  const port = ownField(rec, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender transferring cloned density chunk arrays to the render worker. */
export function createDiggingRenderSender(port: MessagePort): DiggingRenderSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  const post = (payload: DiggingRenderPortPayload, transfer?: Transferable[]): void => {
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
    syncChunks(
      rk: RingKey,
      upserts: readonly DiggingDensityChunkPayload[],
      removals: readonly string[] = [],
    ): void {
      if (closed || !isValidRingKey(rk)) return;
      const safeUpserts = Array.isArray(upserts) ? upserts : [];
      const safeRemovals = Array.isArray(removals) ? removals : [];
      if (safeUpserts.length === 0 && safeRemovals.length === 0) return;
      const clonedUpserts: DiggingDensityChunkPayload[] = [];
      const transfers = new Set<ArrayBuffer>();

      for (let i = 0; i < safeUpserts.length; i++) {
        const clean = sanitizeChunkPayload(safeUpserts[i]);
        if (!clean) continue;
        // Clone arrays so caller scratch storage stays intact while transferring standalone buffers.
        const sdfCopy = clean.sdf.slice();
        const matCopy = clean.material.slice();
        if (isTransferableArrayBuffer(sdfCopy.buffer)) transfers.add(sdfCopy.buffer);
        if (isTransferableArrayBuffer(matCopy.buffer)) transfers.add(matCopy.buffer);
        clonedUpserts.push({
          key: clean.key,
          origin: clean.origin,
          size: clean.size,
          pad: clean.pad,
          voxelSizeM: clean.voxelSizeM,
          positiveIsSolid: clean.positiveIsSolid,
          ...(clean.foundationMaterialId !== undefined
            ? { foundationMaterialId: clean.foundationMaterialId }
            : {}),
          sdf: sdfCopy,
          material: matCopy,
        });
      }

      const cleanRemovals: string[] = [];
      for (let i = 0; i < safeRemovals.length; i++) {
        const key = safeRemovals[i];
        if (
          typeof key === 'string' &&
          key.length > 0 &&
          key.length <= MAX_DIGGING_CHUNK_KEY_CHARS
        ) {
          cleanRemovals.push(key);
        }
      }

      if (clonedUpserts.length === 0 && cleanRemovals.length === 0) return;
      post({ type: 'syncChunks', ringKey: rk, upserts: clonedUpserts, removals: cleanRemovals }, [
        ...transfers,
      ]);
    },
    setDebugSeamOverlay(enabled: boolean, rk?: RingKey): void {
      if (rk !== undefined && !isValidRingKey(rk)) return;
      post(
        rk !== undefined
          ? { type: 'setSeamOverlay', ringKey: rk, enabled: Boolean(enabled) }
          : { type: 'setSeamOverlay', enabled: Boolean(enabled) },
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
 * Composes a digging `MessagePort` receiver onto `baseHooks` inside the render worker
 * (auto-discovered via `apps/web/src/workers/render-bridges.ts`). Zero cost when inactive.
 */
export function attachDiggingRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let cachedRingKey: RingKey | null = null;
  const cachedChunks = new Map<string, DiggingDensityChunkPayload>();
  let debugSeamOverlay = false;
  let takers: DiggingPassTaker[] = [];
  let terrainTakers: TerrainCutoutPassTaker[] = [];

  const safeRingKey = (spec: RingSpec | null | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  const collectActiveCutoutRects = (): TerrainDigCutoutRect[] => {
    if (
      cachedRingKey === null ||
      (activeRingKey !== null && cachedRingKey !== activeRingKey) ||
      cachedChunks.size === 0
    ) {
      return [];
    }
    const rects: TerrainDigCutoutRect[] = [];
    const seenFootprints = new Set<string>();
    for (const item of cachedChunks.values()) {
      if (!hasSdfSurfaceCrossing(item.sdf)) continue;
      const spanM = (item.size - 2 * (item.pad ?? 1)) * (item.voxelSizeM ?? 1);
      if (!Number.isFinite(spanM) || spanM <= 0) continue;
      const footprintId = `${item.origin.ts0}:${item.origin.s}:${item.origin.u}:${item.origin.h}:${spanM}`;
      if (seenFootprints.has(footprintId)) continue;
      seenFootprints.add(footprintId);
      rects.push({ key: item.key, origin: { ...item.origin }, spanM });
    }
    return rects;
  };

  const pushCutoutsToTerrainTakers = (overrideRects?: readonly TerrainDigCutoutRect[]): void => {
    if (terrainTakers.length === 0) return;
    const rects = overrideRects ?? collectActiveCutoutRects();
    for (let i = 0; i < terrainTakers.length; i++) {
      const taker = terrainTakers[i];
      if (!taker) continue;
      try {
        taker.setDigCutouts(rects);
      } catch (err) {
        safeObsError(err, { kind: 'render.digging.cutouts' });
      }
    }
  };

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
        safeObsError(err, { kind: 'render.digging.clear' });
      }
    }
    pushCutoutsToTerrainTakers([]);
  };

  const pushSeamOverlayToTakers = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setDebugSeamOverlay(debugSeamOverlay);
      } catch (err) {
        safeObsError(err, { kind: 'render.digging.seamOverlay' });
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length > 0) {
      pushSeamOverlayToTakers();
      for (let i = 0; i < takers.length; i++) {
        const taker = takers[i];
        if (!taker) continue;
        try {
          taker.clearChunks?.();
          if (
            cachedRingKey !== null &&
            (activeRingKey === null || cachedRingKey === activeRingKey)
          ) {
            for (const item of cachedChunks.values()) {
              enqueueToTaker(taker, item);
            }
          }
        } catch (err) {
          safeObsError(err, { kind: 'render.digging.replay' });
        }
      }
    }
    pushCutoutsToTerrainTakers();
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const data = raw as Record<string, unknown>;
    const msgType = ownField(data, 'type');

    if (msgType === 'clear') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (rk === undefined || cachedRingKey === rk) {
        cachedChunks.clear();
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushClearToTakers();
      }
      return;
    }

    if (msgType === 'setSeamOverlay') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (typeof rk === 'string' && activeRingKey !== null && rk !== activeRingKey) {
        return;
      }
      debugSeamOverlay = Boolean(ownField(data, 'enabled'));
      pushSeamOverlayToTakers();
      return;
    }

    if (msgType === 'syncChunks') {
      const rk = ownField(data, 'ringKey');
      if (!isValidRingKey(rk)) return;
      if (activeRingKey !== null && rk !== activeRingKey) return;

      const rawRemovalsVal = ownField(data, 'removals');
      const rawUpsertsVal = ownField(data, 'upserts');
      const rawRemovals = Array.isArray(rawRemovalsVal) ? rawRemovalsVal : [];
      const rawUpserts = Array.isArray(rawUpsertsVal) ? rawUpsertsVal : [];

      for (let i = 0; i < rawRemovals.length; i++) {
        const key = rawRemovals[i];
        if (
          typeof key !== 'string' ||
          key.length === 0 ||
          key.length > MAX_DIGGING_CHUNK_KEY_CHARS
        ) {
          continue;
        }
        if (cachedRingKey === rk) cachedChunks.delete(key);
        for (let j = 0; j < takers.length; j++) {
          const taker = takers[j];
          if (!taker) continue;
          try {
            taker.removeChunk(key);
          } catch (err) {
            safeObsError(err, { kind: 'render.digging.remove' });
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
            safeObsError(err, { kind: 'render.digging.enqueue' });
          }
        }
      }

      pushCutoutsToTerrainTakers();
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
      if (!isDiggingRenderPortMessage(ev?.data)) return;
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
        safeObsError(err, { kind: 'render.digging.onInit' });
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const prevActive = activeRingKey;
      activeRingKey = nextKey;
      if (prevActive !== null && prevActive !== nextKey) {
        pushClearToTakers();
        cachedChunks.clear();
        cachedRingKey = nextKey;
      } else if (cachedRingKey !== null && nextKey !== null && cachedRingKey !== nextKey) {
        pushClearToTakers();
        cachedChunks.clear();
        cachedRingKey = nextKey;
      }
      try {
        safeHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.digging.onRing' });
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      if (cachedRingKey !== null && cachedRingKey !== activeRingKey) {
        cachedChunks.clear();
      }
      takers = Array.isArray(passes) ? passes.filter(takesDiggingPass) : [];
      terrainTakers = Array.isArray(passes) ? passes.filter(takesTerrainCutoutPass) : [];
      replayActive();
      try {
        safeHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'render.digging.onPasses' });
      }
    },
  };
}
