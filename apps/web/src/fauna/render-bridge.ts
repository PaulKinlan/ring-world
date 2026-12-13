// Zero-`@arcward/core`-change MessagePort bridge for `?flags=fauna` (#1356):
// Transfers a private `MessagePort` into the render worker so active creature SoA batches can be
// sent directly to `FaunaPass.setFaunaBatch(...)`, replayed on `onPasses`, and cleared cleanly
// across ring swaps (`onRing`).
import type { RenderPass, Rgb, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { FaunaBodyPlan, MorphologyGenome } from '@arcward/worldgen';
import {
  clampSNormToOptionBLand,
  isLandBoundBodyPlan,
  isOneillOptionBFaunaWindow,
  normalizeRingPosSNorm,
  optionBFaunaWindowPairCount,
  sNormToTileCoords,
} from './calls.ts';

/** Flag opt-out disabling procedural modular `MorphologyGenome` spline-kit fauna meshes (#5675, #5744). */
export const NO_MODULAR_FAUNA_FLAG = 'no-modular-fauna';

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

/**
 * Packs a validated `FaunaRenderBatch`'s 9 SoA typed arrays into a single 8-byte-aligned
 * contiguous `ArrayBuffer` for zero-copy `MessagePort` transfer (`[buffer]`).
 */
export function packFaunaBatchBuffer(batch: FaunaRenderBatch): ArrayBuffer {
  const n = Math.min(MAX_FAUNA_BATCH_COUNT, Math.max(0, Math.floor(batch.count)));
  const byteLength = (n * 42 + 7) & ~7;
  const buffer = new ArrayBuffer(byteLength);
  if (n === 0) return buffer;
  const ts0Out = new Float64Array(buffer, 0, n);
  const uOut = new Float64Array(buffer, n * 8, n);
  const sOut = new Float32Array(buffer, n * 16, n);
  const hOut = new Float32Array(buffer, n * 20, n);
  const yawOut = new Float32Array(buffer, n * 24, n);
  const velSOut = new Float32Array(buffer, n * 28, n);
  const velUOut = new Float32Array(buffer, n * 32, n);
  const gaitOut = new Float32Array(buffer, n * 36, n);
  const speciesIdOut = new Uint16Array(buffer, n * 40, n);

  if (batch.ts0 && batch.ts0.length >= n) {
    for (let i = 0; i < n; i++) ts0Out[i] = batch.ts0[i] ?? 0;
  }
  for (let i = 0; i < n; i++) {
    uOut[i] = batch.u[i] ?? 0;
    sOut[i] = batch.s[i] ?? 0;
    hOut[i] = batch.h[i] ?? 0;
    yawOut[i] = batch.yawRad[i] ?? 0;
    speciesIdOut[i] = batch.speciesId[i] ?? 0;
  }
  if (batch.velS && batch.velS.length >= n) velSOut.set(batch.velS.subarray(0, n));
  if (batch.velU && batch.velU.length >= n) velUOut.set(batch.velU.subarray(0, n));
  if (batch.gaitPhase && batch.gaitPhase.length >= n) gaitOut.set(batch.gaitPhase.subarray(0, n));
  return buffer;
}

/** Reconstructs zero-copy SoA typed-array views over a transferred packed `ArrayBuffer`. */
export function unpackFaunaBatchBuffer(
  rk: RingKey,
  count: number,
  buffer: ArrayBuffer,
  species: readonly FaunaSpeciesRenderSpec[],
): FaunaRenderBatch | null {
  if (!isValidRingKey(rk)) return null;
  if (!Number.isInteger(count) || count < 0 || count > MAX_FAUNA_BATCH_COUNT) return null;
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < count * 42) return null;
  if (!Array.isArray(species)) return null;
  return {
    ringKey: rk,
    count,
    ts0: new Float64Array(buffer, 0, count),
    u: new Float64Array(buffer, count * 8, count),
    s: new Float32Array(buffer, count * 16, count),
    h: new Float32Array(buffer, count * 20, count),
    yawRad: new Float32Array(buffer, count * 24, count),
    velS: new Float32Array(buffer, count * 28, count),
    velU: new Float32Array(buffer, count * 32, count),
    gaitPhase: new Float32Array(buffer, count * 36, count),
    speciesId: new Uint16Array(buffer, count * 40, count),
    species,
  };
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
      const buffer = packFaunaBatchBuffer(batch);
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
          ringKey: batch.ringKey,
          count: batch.count,
          buffer,
          ...(speciesChanged ? { species: batch.species } : {}),
        },
        [buffer],
      );
    },
    clear(rk?: RingKey): void {
      if (rk !== undefined && !isValidRingKey(rk)) return;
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
  let modularEnabled: boolean | null = null;
  const cachedSpeciesByRing = new Map<RingKey, readonly FaunaSpeciesRenderSpec[]>();
  let takers: FaunaPassTaker[] = [];

  const pushModularEnabledToTakers = (enabled: boolean): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker || typeof taker.setModularFaunaEnabled !== 'function') continue;
      try {
        taker.setModularFaunaEnabled(enabled);
      } catch (err) {
        safeObsError(err, { kind: 'render.fauna.setModularEnabled' });
      }
    }
  };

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
      if (rk !== undefined && !isValidRingKey(rk)) return;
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
      if (!isValidRingKey(rk) || typeof count !== 'number' || !(buffer instanceof ArrayBuffer)) {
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
      const batch = unpackFaunaBatchBuffer(rk, count, buffer, species);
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
      if (
        modularEnabled === null &&
        init &&
        typeof init === 'object' &&
        Array.isArray((init as { readonly flags?: unknown }).flags) &&
        (init as { readonly flags: readonly unknown[] }).flags.includes(NO_MODULAR_FAUNA_FLAG)
      ) {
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
