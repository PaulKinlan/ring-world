// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=models` (#1116):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// coordinator can push packed camera-relative model instance buffers (`Float32Array`, 8 floats
// per instance) directly into `ModelPass.setInstances(packed, count)` without changing
// `@arcward/core`'s MainToRender message union. Replays the latest batch on device recovery
// (`onPasses`), isolates/clears instances across ring switches (`onRing`), and notifies any
// `CraftPass` (`setExternalModelTier`) so procedural 2D craft silhouettes yield to loaded 3D
// craft models under `?flags=models,craft` while keeping plumes and wakes active.
import type {
  CraftTier,
  ModelManifest,
  RenderPass,
  RingKey,
  RingSpec,
  WorkerScope,
} from '@arcward/core';
import { MODEL_INSTANCE_STRIDE } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import { CRAFT_MODEL_IDS } from './packer.ts';

export interface ModelsPortMessage {
  readonly __arcwardModelsPort: true;
  readonly port: MessagePort;
}

export type ModelsPortPayload =
  | {
      readonly type: 'setManifest';
      readonly manifest: ModelManifest;
      readonly baseUrl: string;
    }
  | {
      readonly type: 'setInstances';
      readonly ringKey: RingKey;
      readonly packed: Float32Array;
      readonly count: number;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

/** Pass interface matching `packages/render/src/models/pass.ts` (`ModelPass`). */
export interface ModelsPassTaker {
  setInstances(packed: Float32Array, count: number): void;
  setManifest?(manifest: ModelManifest, opts?: { readonly baseUrl?: string }): void;
}

/** Pass interface matching `packages/render/src/craft/pass.ts` (`CraftPass`). */
export interface CraftExternalModelPassTaker {
  setExternalModelTier(tier: CraftTier, active: boolean): void;
}

export interface ModelsSender {
  setManifest(manifest: ModelManifest, baseUrl: string): void;
  sendInstances(ringKey: RingKey, packed: Float32Array, count: number): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const EMPTY_PACKED = new Float32Array(0);
const EXTERNAL_CRAFT_TIERS: readonly CraftTier[] = ['flycycle', 'ship'];

const takesModels = (pass: RenderPass): pass is RenderPass & ModelsPassTaker =>
  typeof (pass as Partial<ModelsPassTaker>).setInstances === 'function';

const takesExternalCraftModel = (
  pass: RenderPass,
): pass is RenderPass & CraftExternalModelPassTaker =>
  typeof (pass as Partial<CraftExternalModelPassTaker>).setExternalModelTier === 'function';

function clampSafeCount(count: number, packedLength: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const capacity = Math.floor(packedLength / MODEL_INSTANCE_STRIDE);
  if (capacity <= 0) return 0;
  return Math.min(Math.floor(count), capacity);
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object') return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function manifestHasCraftTier(manifest: ModelManifest | null, tier: CraftTier): boolean {
  if (!manifest || !Array.isArray(manifest.models)) return false;
  const wantedId = CRAFT_MODEL_IDS[tier];
  if (!wantedId) return false;
  for (let i = 0; i < manifest.models.length; i++) {
    const entry = manifest.models[i];
    if (entry && entry.id === wantedId) return true;
  }
  return false;
}

/** Type guard for the private pre/post-init models MessagePort handoff message. */
export function isModelsPortMessage(value: unknown): value is ModelsPortMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardModelsPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createModelsSender(port: MessagePort): ModelsSender {
  let closed = false;
  const post = (payload: ModelsPortPayload, transfer?: Transferable[]): void => {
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
    setManifest(manifest: ModelManifest, baseUrl: string): void {
      post({ type: 'setManifest', manifest, baseUrl });
    },
    sendInstances(rk: RingKey, packed: Float32Array, count: number): void {
      if (!(packed instanceof Float32Array)) {
        post({ type: 'setInstances', ringKey: rk, packed: new Float32Array(0), count: 0 });
        return;
      }
      const safeCount = clampSafeCount(count, packed.length);
      if (safeCount === 0) {
        post({ type: 'setInstances', ringKey: rk, packed: new Float32Array(0), count: 0 });
        return;
      }
      // Copy strictly the active slice into an owned ArrayBuffer so the caller's scratch
      // buffer stays intact and transferable zero-copy across the MessagePort.
      const copy = packed.slice(0, safeCount * MODEL_INSTANCE_STRIDE);
      post({ type: 'setInstances', ringKey: rk, packed: copy, count: safeCount }, [copy.buffer]);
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
 * Composes a `?flags=models` `MessagePort` receiver onto `baseHooks` inside the render worker.
 * Inert with zero overhead when `?flags=models` is off (no port arrives, no pass accepts
 * `setInstances`).
 */
export function attachModelsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestManifest: { readonly manifest: ModelManifest; readonly baseUrl: string } | null = null;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly packed: Float32Array;
    readonly count: number;
  } | null = null;
  let takers: ModelsPassTaker[] = [];
  let craftTakers: CraftExternalModelPassTaker[] = [];

  const syncCraftExternalModelTiers = (): void => {
    if (craftTakers.length === 0) return;
    const manifest = takers.length > 0 && latestManifest !== null ? latestManifest.manifest : null;
    const modelsActive = manifest !== null;
    for (let t = 0; t < EXTERNAL_CRAFT_TIERS.length; t++) {
      const tier = EXTERNAL_CRAFT_TIERS[t];
      if (!tier) continue;
      const active = modelsActive && manifestHasCraftTier(manifest, tier);
      for (let i = 0; i < craftTakers.length; i++) {
        const taker = craftTakers[i];
        if (!taker) continue;
        try {
          taker.setExternalModelTier(tier, active);
        } catch (err) {
          obs.error(err, { kind: 'render.models.craftExternalTier', tier });
        }
      }
    }
  };

  const pushManifestToTakers = (manifest: ModelManifest, baseUrl: string): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setManifest !== 'function') continue;
      try {
        taker.setManifest(manifest, { baseUrl });
      } catch (err) {
        obs.error(err, { kind: 'render.models.manifest' });
      }
    }
  };

  const pushInstancesToTakers = (packed: Float32Array, count: number): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setInstances(packed, count);
      } catch (err) {
        obs.error(err, { kind: 'render.models.setInstances' });
      }
    }
  };

  const replayActive = (): void => {
    syncCraftExternalModelTiers();
    if (takers.length === 0) return;
    if (latestManifest !== null) {
      pushManifestToTakers(latestManifest.manifest, latestManifest.baseUrl);
    }
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushInstancesToTakers(latestBatch.packed, latestBatch.count);
    } else {
      pushInstancesToTakers(EMPTY_PACKED, 0);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev.data as Partial<ModelsPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (data.ringKey === undefined) {
        // Unscoped clear arrives on models teardown: reset both cached instances and manifest so
        // any CraftPass restores its procedural 2D craft silhouette.
        latestBatch = null;
        latestManifest = null;
        pushInstancesToTakers(EMPTY_PACKED, 0);
        syncCraftExternalModelTiers();
        return;
      }
      if (latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushInstancesToTakers(EMPTY_PACKED, 0);
      }
      return;
    }
    if (data.type === 'setManifest' && data.manifest && typeof data.baseUrl === 'string') {
      latestManifest = { manifest: data.manifest, baseUrl: data.baseUrl };
      pushManifestToTakers(data.manifest, data.baseUrl);
      syncCraftExternalModelTiers();
      return;
    }
    if (
      data.type === 'setInstances' &&
      typeof data.ringKey === 'string' &&
      data.packed instanceof Float32Array &&
      typeof data.count === 'number'
    ) {
      const safeCount = clampSafeCount(data.count, data.packed.length);
      latestBatch = { ringKey: data.ringKey, packed: data.packed, count: safeCount };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushInstancesToTakers(data.packed, safeCount);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore teardown listener removal errors on closed ports.
      }
      try {
        activePort.close();
      } catch {
        // Ignore close errors on already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    try {
      port.start?.();
    } catch {
      // Ignore start errors on non-standard ports.
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (!isModelsPortMessage(ev.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== null) {
        const changed = activeRingKey !== nextKey;
        activeRingKey = nextKey;
        if (changed) {
          replayActive();
        }
      }
      baseHooks.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      const nextKey = safeRingKey(ring);
      if (nextKey !== null) {
        activeRingKey = nextKey;
      }
      const safePasses = Array.isArray(passes) ? passes : [];
      takers = safePasses.filter(takesModels);
      craftTakers = safePasses.filter(takesExternalCraftModel);
      replayActive();
      baseHooks.onPasses?.(passes, ring);
    },
  };
}
