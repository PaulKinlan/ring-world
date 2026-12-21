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
  RingPos,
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

type BatchOrigin = RingPos & { worldCount: number };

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
      readonly origin?: BatchOrigin | undefined;
    }
  | {
      readonly type: 'setCraftAttitude';
      readonly ringKey: RingKey;
      readonly modelIndex: number;
      readonly pitchRad: number;
      readonly rollRad: number;
      readonly yawOffsetRad: number;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

/** Pass interface matching `packages/render/src/models/pass.ts` (`ModelPass`). */
export interface ModelsPassTaker {
  setInstances(packed: Float32Array, count: number, origin?: BatchOrigin): void;
  setCraftAttitude?(
    modelIndex: number,
    pitchRad: number,
    rollRad: number,
    yawOffsetRad?: number,
  ): void;
  setManifest?(
    manifest: ModelManifest,
    opts?: {
      readonly baseUrl?: string;
      readonly fetchBytes?: (
        file: string,
        entry: ModelManifest['models'][number],
      ) => Promise<ArrayBuffer>;
    },
  ): void;
}

/** Pass interface matching `packages/render/src/craft/pass.ts` (`CraftPass`). */
export interface CraftExternalModelPassTaker {
  setExternalModelTier(tier: CraftTier, active: boolean): void;
}

export interface ModelsSender {
  setManifest(manifest: ModelManifest, baseUrl: string): void;
  sendInstances(ringKey: RingKey, packed: Float32Array, count: number, origin?: BatchOrigin): void;
  sendCraftAttitude?(
    ringKey: RingKey,
    modelIndex: number,
    pitchRad: number,
    rollRad: number,
    yawOffsetRad?: number,
  ): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const EMPTY_PACKED = new Float32Array(0);
const EXTERNAL_CRAFT_TIERS: readonly CraftTier[] = ['flycycle', 'ship'];
export const MAX_MODELS_RING_KEY_CHARS = 256;

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_MODELS_RING_KEY_CHARS;
}

function safeObsError(err: unknown, fields: Record<string, unknown>): void {
  try {
    obs.error(err, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

const takesModels = (pass: RenderPass): pass is RenderPass & ModelsPassTaker =>
  pass != null &&
  typeof pass === 'object' &&
  typeof (pass as Partial<ModelsPassTaker>).setInstances === 'function';

const takesExternalCraftModel = (
  pass: RenderPass,
): pass is RenderPass & CraftExternalModelPassTaker =>
  pass != null &&
  typeof pass === 'object' &&
  typeof (pass as Partial<CraftExternalModelPassTaker>).setExternalModelTier === 'function';

function clampSafeCount(count: number, packedLength: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const capacity = Math.floor(packedLength / MODEL_INSTANCE_STRIDE);
  if (capacity <= 0) return 0;
  return Math.min(Math.floor(count), capacity);
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    const rk = ringKey(spec);
    return isValidRingKey(rk) ? rk : null;
  } catch {
    return null;
  }
}

function manifestHasCraftTier(manifest: ModelManifest | null, tier: CraftTier): boolean {
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    !Array.isArray(manifest.models) ||
    typeof tier !== 'string' ||
    !Object.hasOwn(CRAFT_MODEL_IDS, tier)
  ) {
    return false;
  }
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
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (ownProp(value, '__arcwardModelsPort') !== true) return false;
  const port = ownProp(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createModelsSender(port: MessagePort): ModelsSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = false;
  const post = (payload: ModelsPortPayload, transfer?: Transferable[]): void => {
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
    setManifest(manifest: ModelManifest, baseUrl: string): void {
      if (!manifest || typeof manifest !== 'object' || typeof baseUrl !== 'string') return;
      post({ type: 'setManifest', manifest, baseUrl });
    },
    sendInstances(rk: RingKey, packed: Float32Array, count: number, origin?: BatchOrigin): void {
      if (!isValidRingKey(rk)) return;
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
      post({ type: 'setInstances', ringKey: rk, packed: copy, count: safeCount, origin }, [
        copy.buffer,
      ]);
    },
    sendCraftAttitude(
      rk: RingKey,
      modelIndex: number,
      pitchRad: number,
      rollRad: number,
      yawOffsetRad = 0,
    ): void {
      if (!isValidRingKey(rk)) return;
      post({
        type: 'setCraftAttitude',
        ringKey: rk,
        modelIndex: Number.isInteger(modelIndex) ? modelIndex : -1,
        pitchRad: Number.isFinite(pitchRad) ? pitchRad : 0,
        rollRad: Number.isFinite(rollRad) ? rollRad : 0,
        yawOffsetRad: Number.isFinite(yawOffsetRad) ? yawOffsetRad : 0,
      });
    },
    clear(rk?: RingKey): void {
      post(isValidRingKey(rk) ? { type: 'clear', ringKey: rk } : { type: 'clear' });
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
    readonly origin: BatchOrigin | undefined;
  } | null = null;
  let latestCraftAttitude: {
    readonly ringKey: RingKey;
    readonly modelIndex: number;
    readonly pitchRad: number;
    readonly rollRad: number;
    readonly yawOffsetRad: number;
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
          safeObsError(err, { kind: 'render.models.craftExternalTier', tier });
        }
      }
    }
  };

  const pushManifestToTakers = (manifest: ModelManifest, baseUrl: string): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setManifest !== 'function') continue;
      try {
        taker.setManifest(manifest, {
          baseUrl,
          async fetchBytes(file, entry) {
            const load = async () => {
              const response = await fetch(`${baseUrl}${file}`);
              if (!response.ok) {
                void response.body?.cancel().catch(() => {});
                throw new Error(`model fetch ${response.status}: ${file}`);
              }
              return response.arrayBuffer();
            };
            // The pass latches its first request (#7166). Bound recovery to one
            // retry for the two player hulls, never a per-frame fetch loop.
            const tier = EXTERNAL_CRAFT_TIERS.find((t) => CRAFT_MODEL_IDS[t] === entry.id);
            if (!tier) return load();
            try {
              return await load();
            } catch (error) {
              if (latestManifest?.manifest !== manifest || !takers.includes(taker)) throw error;
              try {
                return await load();
              } catch (retryError) {
                if (latestManifest?.manifest === manifest && takers.includes(taker)) {
                  for (const fx of craftTakers) fx.setExternalModelTier(tier, false);
                }
                throw retryError;
              }
            }
          },
        });
      } catch (err) {
        safeObsError(err, { kind: 'render.models.manifest' });
      }
    }
  };

  const pushInstancesToTakers = (
    packed: Float32Array,
    count: number,
    origin?: BatchOrigin,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setInstances(packed, count, origin);
      } catch (err) {
        safeObsError(err, { kind: 'render.models.setInstances' });
      }
    }
  };

  const pushCraftAttitudeToTakers = (
    modelIndex: number,
    pitchRad: number,
    rollRad: number,
    yawOffsetRad: number,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setCraftAttitude !== 'function') continue;
      try {
        taker.setCraftAttitude(modelIndex, pitchRad, rollRad, yawOffsetRad);
      } catch (err) {
        safeObsError(err, { kind: 'render.models.setCraftAttitude' });
      }
    }
  };

  const replayActive = (): void => {
    syncCraftExternalModelTiers();
    if (takers.length === 0) return;
    if (latestManifest !== null) {
      pushManifestToTakers(latestManifest.manifest, latestManifest.baseUrl);
    }
    if (
      latestCraftAttitude !== null &&
      (activeRingKey === null || latestCraftAttitude.ringKey === activeRingKey)
    ) {
      pushCraftAttitudeToTakers(
        latestCraftAttitude.modelIndex,
        latestCraftAttitude.pitchRad,
        latestCraftAttitude.rollRad,
        latestCraftAttitude.yawOffsetRad,
      );
    } else {
      pushCraftAttitudeToTakers(-1, 0, 0, 0);
    }
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushInstancesToTakers(latestBatch.packed, latestBatch.count, latestBatch.origin);
    } else {
      pushInstancesToTakers(EMPTY_PACKED, 0);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const type = ownProp(data, 'type');
    if (type === 'clear') {
      const rk = ownProp(data, 'ringKey');
      if (rk === undefined) {
        // Unscoped clear arrives on models teardown: reset both cached instances and manifest so
        // any CraftPass restores its procedural 2D craft silhouette.
        latestBatch = null;
        latestCraftAttitude = null;
        latestManifest = null;
        pushCraftAttitudeToTakers(-1, 0, 0, 0);
        pushInstancesToTakers(EMPTY_PACKED, 0);
        syncCraftExternalModelTiers();
        return;
      }
      if (!isValidRingKey(rk)) return;
      if (latestBatch?.ringKey === rk) {
        latestBatch = null;
      }
      if (latestCraftAttitude?.ringKey === rk) {
        latestCraftAttitude = null;
      }
      if (activeRingKey === null || rk === activeRingKey) {
        pushCraftAttitudeToTakers(-1, 0, 0, 0);
        pushInstancesToTakers(EMPTY_PACKED, 0);
      }
      return;
    }
    if (type === 'setManifest') {
      const manifestVal = ownProp<ModelManifest>(data, 'manifest');
      const baseUrlVal = ownProp(data, 'baseUrl');
      if (
        manifestVal &&
        typeof manifestVal === 'object' &&
        !Array.isArray(manifestVal) &&
        Array.isArray(manifestVal.models) &&
        typeof baseUrlVal === 'string'
      ) {
        latestManifest = { manifest: manifestVal, baseUrl: baseUrlVal };
        pushManifestToTakers(manifestVal, baseUrlVal);
        syncCraftExternalModelTiers();
      }
      return;
    }
    if (type === 'setInstances') {
      const rk = ownProp(data, 'ringKey');
      const packed = ownProp(data, 'packed');
      const count = ownProp(data, 'count');
      if (isValidRingKey(rk) && packed instanceof Float32Array && typeof count === 'number') {
        const safeCount = clampSafeCount(count, packed.length);
        const raw = ownProp<BatchOrigin>(data, 'origin');
        const origin =
          raw &&
          Number.isSafeInteger(ownProp(raw, 'ts0')) &&
          Number.isFinite(ownProp(raw, 's')) &&
          Number.isFinite(ownProp(raw, 'u')) &&
          Number.isFinite(ownProp(raw, 'h')) &&
          Number.isInteger(ownProp(raw, 'worldCount')) &&
          raw.worldCount > 0 &&
          raw.worldCount <= safeCount
            ? raw
            : undefined;
        latestBatch = { ringKey: rk, packed, count: safeCount, origin };
        if (activeRingKey === null || rk === activeRingKey) {
          pushInstancesToTakers(packed, safeCount, origin);
        }
      }
      return;
    }
    if (type === 'setCraftAttitude') {
      const rk = ownProp(data, 'ringKey');
      const modelIndex = ownProp(data, 'modelIndex');
      const pitchRad = ownProp(data, 'pitchRad');
      const rollRad = ownProp(data, 'rollRad');
      const yawOffsetRad = ownProp(data, 'yawOffsetRad');
      if (
        isValidRingKey(rk) &&
        typeof modelIndex === 'number' &&
        typeof pitchRad === 'number' &&
        typeof rollRad === 'number'
      ) {
        const safeYo =
          typeof yawOffsetRad === 'number' && Number.isFinite(yawOffsetRad) ? yawOffsetRad : 0;
        latestCraftAttitude = {
          ringKey: rk,
          modelIndex,
          pitchRad,
          rollRad,
          yawOffsetRad: safeYo,
        };
        if (activeRingKey === null || rk === activeRingKey) {
          pushCraftAttitudeToTakers(modelIndex, pitchRad, rollRad, safeYo);
        }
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
        activePort.close?.();
      } catch {
        // Ignore close errors on already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore start/bind errors on non-standard ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isModelsPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Isolate partial worker scopes.
  }

  const safeBase =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};

  return {
    onInit(init) {
      try {
        safeBase.onInit?.(init);
      } catch {
        // Isolate chained hook errors.
      }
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
      try {
        safeBase.onRing?.(spec);
      } catch {
        // Isolate chained hook errors.
      }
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
      try {
        safeBase.onPasses?.(passes, ring);
      } catch {
        // Isolate chained hook errors.
      }
    },
  };
}
