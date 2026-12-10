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

const MAX_FAUNA_RING_KEY_CHARS = 256;
const MAX_FAUNA_BATCH_COUNT = 8_192;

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

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_FAUNA_RING_KEY_CHARS;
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
  if (!isValidRingKey(ownField(b, 'ringKey'))) return false;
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
  const post = (payload: FaunaPortPayload): void => {
    if (closed || !safePort) return;
    try {
      safePort.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(batch: FaunaRenderBatch): void {
      if (!isValidFaunaBatch(batch)) return;
      post({ type: 'setBatch', batch });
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
      ? Math.min(MAX_FAUNA_BATCH_COUNT, Math.floor(maxCapacity))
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
      const safeSpecies = Array.isArray(species) ? species : [];
      const requested =
        typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      const validSrc =
        src !== null &&
        typeof src === 'object' &&
        ArrayBuffer.isView(src.ts0) &&
        ArrayBuffer.isView(src.s) &&
        ArrayBuffer.isView(src.u) &&
        ArrayBuffer.isView(src.h) &&
        ArrayBuffer.isView(src.yawRad) &&
        ArrayBuffer.isView(src.velS) &&
        ArrayBuffer.isView(src.velU) &&
        ArrayBuffer.isView(src.gaitPhase) &&
        ArrayBuffer.isView(src.speciesId);
      const n = validSrc
        ? Math.min(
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
          )
        : 0;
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
            const sp = safeSpecies[speciesId[i] as number];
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
        species: safeSpecies,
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
  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
        safeObsError(err, { kind: 'render.fauna.setBatch' });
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
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const data = raw as Record<string, unknown>;
    const msgType = ownField(data, 'type');
    if (msgType === 'clear') {
      const rk = ownField(data, 'ringKey');
      if (rk !== undefined && !isValidRingKey(rk)) return;
      if (rk === undefined || latestBatch?.ringKey === rk) {
        latestBatch = null;
      }
      if (rk === undefined || activeRingKey === null || rk === activeRingKey) {
        pushToTakers(null);
      }
      return;
    }
    if (msgType === 'setBatch') {
      const batch = ownField(data, 'batch');
      if (!isValidFaunaBatch(batch)) return;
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
