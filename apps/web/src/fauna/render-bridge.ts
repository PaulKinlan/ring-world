// Zero-`@arcward/core`-change MessagePort bridge for `?flags=fauna` (#1356):
// Transfers a private `MessagePort` into the render worker so active creature SoA batches can be
// sent directly to `FaunaPass.setFaunaBatch(...)`, replayed on `onPasses`, and cleared cleanly
// across ring swaps (`onRing`).
import type { RenderPass, Rgb, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { FaunaBodyPlan, MorphologyGenome } from '@arcward/worldgen';
import { hasNoModularFaunaInitFlag, NO_MODULAR_FAUNA_FLAG } from './modular-flag.ts';
import {
  batchHasGroundSlopes,
  createFaunaBatchPacker,
  FAUNA_BRIDGE_VERSION,
  FAUNA_BRIDGE_VERSION_V1,
  FAUNA_BRIDGE_VERSION_V2,
  FAUNA_MAX_GROUND_SLOPE,
  type FaunaBatchPacker,
  type FaunaBridgeVersion,
  faunaBridgeMinByteLength,
  faunaBridgeV2SlopeOffset,
  isValidFaunaRingKey,
  MAX_FAUNA_BATCH_COUNT,
  packFaunaBatchBuffer,
  unpackFaunaBatchBuffer,
} from './render-bridge-pack.ts';

export {
  createFaunaBatchPacker,
  FAUNA_BRIDGE_VERSION,
  FAUNA_BRIDGE_VERSION_V1,
  FAUNA_BRIDGE_VERSION_V2,
  FAUNA_MAX_GROUND_SLOPE,
  type FaunaBatchPacker,
  type FaunaBridgeVersion,
  faunaBridgeMinByteLength,
  faunaBridgeV2SlopeOffset,
  NO_MODULAR_FAUNA_FLAG,
  packFaunaBatchBuffer,
  unpackFaunaBatchBuffer,
};

export interface FaunaSpeciesRenderSpec {
  readonly id: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly morphology?: MorphologyGenome;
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
  /** Optional bounded local terrain gradient `dh/ds` (terrestrial plans only; `0` / omitted = flat fallback). */
  readonly groundSlopeS?: Float32Array;
  /** Optional bounded local terrain gradient `dh/du` (terrestrial plans only; `0` / omitted = flat fallback). */
  readonly groundSlopeU?: Float32Array;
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
      readonly type: 'setBatchPacked';
      /** Wire format version (`1` legacy 42 B/creature flat fallback, `2` sloped 50 B/creature). */
      readonly version?: FaunaBridgeVersion;
      readonly ringKey: RingKey;
      readonly count: number;
      readonly buffer: ArrayBuffer;
      readonly species?: readonly FaunaSpeciesRenderSpec[];
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    }
  | {
      readonly type: 'setModularEnabled';
      readonly enabled: boolean;
    };

export interface FaunaPassTaker {
  setFaunaBatch(batch: FaunaRenderBatch | null): void;
  setModularFaunaEnabled?(enabled: boolean): void;
}

export interface FaunaRenderSender {
  send(batch: FaunaRenderBatch): void;
  clear(ringKey?: RingKey): void;
  setModularEnabled?(enabled: boolean): void;
  close(): void;
}

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function safeObsError(err: unknown, context: Record<string, unknown>): void {
  try {
    obs.error(err, context);
  } catch {
    // Isolate telemetry errors from render-worker bridge dispatch.
  }
}

function isSizedTypedArray(raw: unknown, minLen: number): boolean {
  return (
    ArrayBuffer.isView(raw) &&
    'length' in raw &&
    typeof (raw as { length: unknown }).length === 'number' &&
    (raw as { length: number }).length >= minLen
  );
}

function isValidFaunaBatch(raw: unknown): raw is FaunaRenderBatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const b = raw as Record<string, unknown>;
  if (!isValidFaunaRingKey(ownField(b, 'ringKey'))) return false;
  const count = ownField(b, 'count');
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 0 ||
    count > MAX_FAUNA_BATCH_COUNT
  ) {
    return false;
  }
  const species = ownField(b, 'species');
  if (!Array.isArray(species)) return false;
  const slopeS = ownField(b, 'groundSlopeS');
  const slopeU = ownField(b, 'groundSlopeU');
  if (slopeS !== undefined || slopeU !== undefined) {
    if (!isSizedTypedArray(slopeS, count) || !isSizedTypedArray(slopeU, count)) {
      return false;
    }
  }
  return (
    isSizedTypedArray(ownField(b, 's'), count) &&
    isSizedTypedArray(ownField(b, 'u'), count) &&
    isSizedTypedArray(ownField(b, 'h'), count) &&
    isSizedTypedArray(ownField(b, 'yawRad'), count) &&
    isSizedTypedArray(ownField(b, 'speciesId'), count)
  );
}

const takesFaunaBatch = (pass: RenderPass): pass is RenderPass & FaunaPassTaker =>
  pass !== null &&
  typeof pass === 'object' &&
  typeof (pass as Partial<FaunaPassTaker>).setFaunaBatch === 'function';

/** Type guard for the private pre/post-init fauna MessagePort handoff message. */
export function isFaunaPortMessage(value: unknown): value is FaunaPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (ownField(rec, '__arcwardFaunaPort') !== true) return false;
  const port = ownField(rec, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createFaunaRenderSender(port: MessagePort): FaunaRenderSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = !safePort;
  let lastSpeciesRingKey: RingKey | null = null;
  let lastSpeciesRef: readonly FaunaSpeciesRenderSpec[] | null = null;
  let lastSpeciesLen = -1;
  const post = (payload: FaunaPortPayload, transfer?: Transferable[]): void => {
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
    send(batch: FaunaRenderBatch): void {
      if (!isValidFaunaBatch(batch)) return;
      const version: FaunaBridgeVersion = batchHasGroundSlopes(batch)
        ? FAUNA_BRIDGE_VERSION_V2
        : FAUNA_BRIDGE_VERSION_V1;
      const buffer = packFaunaBatchBuffer(batch, version);
      const speciesChanged =
        lastSpeciesRingKey !== batch.ringKey ||
        lastSpeciesRef !== batch.species ||
        lastSpeciesLen !== batch.species.length;
      if (speciesChanged) {
        lastSpeciesRingKey = batch.ringKey;
        lastSpeciesRef = batch.species;
        lastSpeciesLen = batch.species.length;
      }
      post(
        {
          type: 'setBatchPacked',
          version,
          ringKey: batch.ringKey,
          count: batch.count,
          buffer,
          ...(speciesChanged ? { species: batch.species } : {}),
        },
        [buffer],
      );
    },
    clear(rk?: RingKey): void {
      if (rk !== undefined && !isValidFaunaRingKey(rk)) return;
      if (rk === undefined || rk === lastSpeciesRingKey) {
        lastSpeciesRingKey = null;
        lastSpeciesRef = null;
        lastSpeciesLen = -1;
      }
      post(rk !== undefined ? { type: 'clear', ringKey: rk } : { type: 'clear' });
    },
    setModularEnabled(enabled: boolean): void {
      if (typeof enabled !== 'boolean') return;
      post({ type: 'setModularEnabled', enabled });
    },
    close(): void {
      if (closed) return;
      closed = true;
      lastSpeciesRingKey = null;
      lastSpeciesRef = null;
      lastSpeciesLen = -1;
      try {
        safePort?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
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
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestBatch: FaunaRenderBatch | null = null;
  let modularEnabled: boolean | null = null;
  const cachedSpeciesByRing = new Map<RingKey, readonly FaunaSpeciesRenderSpec[]>();
  let takers: FaunaPassTaker[] = [];

  const notifyTakers = (errorKind: string, fn: (taker: FaunaPassTaker) => void): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        fn(taker);
      } catch (err) {
        safeObsError(err, { kind: errorKind });
      }
    }
  };

  const pushModularEnabledToTakers = (enabled: boolean): void =>
    notifyTakers('render.fauna.setModularEnabled', (t) => t.setModularFaunaEnabled?.(enabled));

  const pushToTakers = (batch: FaunaRenderBatch | null): void =>
    notifyTakers('render.fauna.setBatch', (t) => t.setFaunaBatch(batch));

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (modularEnabled !== null) {
      pushModularEnabledToTakers(modularEnabled);
    }
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch);
    } else {
      pushToTakers(null);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const data = raw as Record<string, unknown>;
    const msgType = ownField(data, 'type');
    if (msgType === 'setModularEnabled') {
      const enabled = ownField(data, 'enabled');
      if (typeof enabled !== 'boolean') return;
      modularEnabled = enabled;
      pushModularEnabledToTakers(enabled);
      return;
    }
    if (msgType === 'clear') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidFaunaRingKey(rk)) return;
      if (rk === undefined) {
        cachedSpeciesByRing.clear();
      } else {
        cachedSpeciesByRing.delete(rk);
      }
      if (rk === undefined || latestBatch?.ringKey === rk) {
        latestBatch = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (msgType === 'setBatchPacked') {
      const rk = ownField(data, 'ringKey');
      const count = ownField(data, 'count');
      const buffer = ownField(data, 'buffer');
      const incomingSpecies = ownField(data, 'species');
      const version = ownField(data, 'version');
      if (
        !isValidFaunaRingKey(rk) ||
        typeof count !== 'number' ||
        !(buffer instanceof ArrayBuffer)
      ) {
        return;
      }
      let species: readonly FaunaSpeciesRenderSpec[] | undefined;
      if (Array.isArray(incomingSpecies)) {
        species = incomingSpecies as readonly FaunaSpeciesRenderSpec[];
        cachedSpeciesByRing.set(rk, species);
      } else {
        species = cachedSpeciesByRing.get(rk);
      }
      if (!species) return;
      const batch = unpackFaunaBatchBuffer(rk, count, buffer, species, version);
      if (!batch) return;
      latestBatch = batch;
      if (activeRingKey === null || batch.ringKey === activeRingKey) {
        pushToTakers(batch);
      }
      return;
    }
    if (msgType === 'setBatch') {
      const batch = ownField(data, 'batch');
      if (!isValidFaunaBatch(batch)) return;
      cachedSpeciesByRing.set(batch.ringKey, batch.species);
      latestBatch = batch;
      if (activeRingKey === null || batch.ringKey === activeRingKey) {
        pushToTakers(batch);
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
        // Ignore teardown errors on prior port.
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
      if (!isFaunaPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Isolate worker-scope registration failures.
  }

  return {
    onInit(init) {
      if (modularEnabled === null && hasNoModularFaunaInitFlag(init)) {
        modularEnabled = false;
        pushModularEnabledToTakers(false);
      }
      try {
        safeHooks.onInit?.(init);
      } catch (err) {
        safeObsError(err, { kind: 'render.fauna.onInit' });
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      try {
        safeHooks.onRing?.(spec);
      } catch (err) {
        safeObsError(err, { kind: 'render.fauna.onRing' });
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesFaunaBatch) : [];
      replayActive();
      try {
        safeHooks.onPasses?.(passes, ring);
      } catch (err) {
        safeObsError(err, { kind: 'render.fauna.onPasses' });
      }
    },
  };
}
