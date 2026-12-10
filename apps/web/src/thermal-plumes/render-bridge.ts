// Main-thread <-> Render-worker MessagePort bridge for `?flags=thermal-plumes` (Refs #331, #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachThermalPlumesRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const THERMAL_PLUMES_MAX_BRIDGE_ITEMS = 12;
export const MAX_THERMAL_PLUMES_RING_KEY_CHARS = 256;

export type ThermalPlumeKind = 'spire' | 'cascade' | 'waterfall' | 'terminator';

export interface ThermalPlumeRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly peakLiftMps: number;
  readonly kind: ThermalPlumeKind;
  readonly phaseOffset?: number;
}

const VALID_KINDS: Readonly<Record<ThermalPlumeKind, true>> = {
  spire: true,
  cascade: true,
  waterfall: true,
  terminator: true,
};

export interface ThermalPlumesPortMessage {
  readonly __arcwardThermalPlumesPort: true;
  readonly port: MessagePort;
}

export const THERMAL_PLUME_PACKED_STRIDE = 10;

const KIND_ORDER: readonly ThermalPlumeKind[] = ['spire', 'cascade', 'waterfall', 'terminator'];
const KIND_TO_INDEX: Readonly<Record<ThermalPlumeKind, number>> = {
  spire: 0,
  cascade: 1,
  waterfall: 2,
  terminator: 3,
};

export type ThermalPlumesPortPayload =
  | {
      readonly type: 'setPlumes';
      readonly ringKey: RingKey;
      readonly plumes: readonly ThermalPlumeRenderInput[];
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setPlumesPacked';
      readonly ringKey: RingKey;
      readonly count: number;
      readonly data: Float64Array | Float32Array;
      readonly active?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface ThermalPlumesPassTaker extends RenderPass {
  setPlumes(plumes: readonly ThermalPlumeRenderInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface ThermalPlumesSender {
  send(
    key: RingKey,
    plumes: readonly ThermalPlumeRenderInput[],
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesThermalPlumes(pass: RenderPass): pass is ThermalPlumesPassTaker {
  const candidate = pass as Partial<ThermalPlumesPassTaker> | null | undefined;
  return (
    !!candidate && candidate.name === 'thermal-plumes' && typeof candidate.setPlumes === 'function'
  );
}

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_THERMAL_PLUMES_RING_KEY_CHARS) return null;
  return raw;
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return normalizeRingKey(ringKey(spec));
  } catch {
    return null;
  }
}

export function isThermalPlumesPortMessage(raw: unknown): raw is ThermalPlumesPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const port = own(raw, 'port');
  return (
    own(raw, '__arcwardThermalPlumesPort') === true &&
    Boolean(port) &&
    typeof (port as MessagePort).addEventListener === 'function'
  );
}

export function sanitizeThermalPlumeItem(raw: unknown): ThermalPlumeRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = own(raw, 'pos');
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const ts0 = own(p, 'ts0');
  const s = own(p, 's');
  const u = own(p, 'u');
  const h = own(p, 'h');
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  const kindRaw = own(raw, 'kind');
  const kind: ThermalPlumeKind =
    typeof kindRaw === 'string' && Object.hasOwn(VALID_KINDS, kindRaw)
      ? (kindRaw as ThermalPlumeKind)
      : 'spire';
  const phaseRaw = own(raw, 'phaseOffset');

  return {
    pos: {
      ts0: ts0 === 0 ? 0 : ts0,
      s: s === 0 ? 0 : s,
      u: u === 0 ? 0 : u,
      h: h === 0 ? 0 : h,
    },
    radiusM: clampFinite(own(raw, 'radiusM'), 4, 600, 28),
    heightM: clampFinite(own(raw, 'heightM'), 12, 2400, 160),
    peakLiftMps: clampFinite(own(raw, 'peakLiftMps'), 0, 20, 0),
    kind,
    ...(phaseRaw !== undefined ? { phaseOffset: clampFinite(phaseRaw, 0, 1, 0) } : {}),
  };
}

export function sanitizeThermalPlumeItems(raw: unknown): readonly ThermalPlumeRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: ThermalPlumeRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < THERMAL_PLUMES_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeThermalPlumeItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

/** Packs sanitized thermal plumes into a contiguous transferable typed array (stride 10). */
export function packThermalPlumes(plumes: readonly ThermalPlumeRenderInput[]): Float64Array {
  const n = Math.min(THERMAL_PLUMES_MAX_BRIDGE_ITEMS, plumes.length);
  const out = new Float64Array(n * THERMAL_PLUME_PACKED_STRIDE);
  for (let i = 0; i < n; i++) {
    const item = plumes[i];
    if (!item) continue;
    const base = i * THERMAL_PLUME_PACKED_STRIDE;
    out[base] = item.pos.ts0;
    out[base + 1] = item.pos.s;
    out[base + 2] = item.pos.u;
    out[base + 3] = item.pos.h;
    out[base + 4] = item.radiusM;
    out[base + 5] = item.heightM;
    out[base + 6] = item.peakLiftMps;
    out[base + 7] = Object.hasOwn(KIND_TO_INDEX, item.kind) ? KIND_TO_INDEX[item.kind] : 0;
    out[base + 8] = item.phaseOffset !== undefined ? 1 : 0;
    out[base + 9] = item.phaseOffset ?? 0;
  }
  return out;
}

/** Unpacks and validates a transferred `Float64Array`/`Float32Array` thermal-plumes payload. */
export function unpackThermalPlumes(raw: unknown, countRaw?: unknown): ThermalPlumeRenderInput[] {
  if (!(raw instanceof Float64Array || raw instanceof Float32Array)) return [];
  const maxByLen = Math.floor(raw.length / THERMAL_PLUME_PACKED_STRIDE);
  const requested =
    typeof countRaw === 'number' && Number.isInteger(countRaw) && countRaw >= 0
      ? Math.min(countRaw, maxByLen)
      : maxByLen;
  const n = Math.min(THERMAL_PLUMES_MAX_BRIDGE_ITEMS, requested);
  const out: ThermalPlumeRenderInput[] = [];
  for (let i = 0; i < n; i++) {
    const base = i * THERMAL_PLUME_PACKED_STRIDE;
    const ts0 = raw[base];
    const s = raw[base + 1];
    const u = raw[base + 2];
    const h = raw[base + 3];
    if (
      ts0 === undefined ||
      s === undefined ||
      u === undefined ||
      h === undefined ||
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    const kindIdx = Math.trunc(raw[base + 7] ?? 0);
    const kind: ThermalPlumeKind = KIND_ORDER[kindIdx] ?? 'spire';
    const hasPhase = (raw[base + 8] ?? 0) >= 0.5;
    out.push({
      pos: {
        ts0: ts0 === 0 ? 0 : ts0,
        s: s === 0 ? 0 : s,
        u: u === 0 ? 0 : u,
        h: h === 0 ? 0 : h,
      },
      radiusM: clampFinite(raw[base + 4], 4, 600, 28),
      heightM: clampFinite(raw[base + 5], 12, 2400, 160),
      peakLiftMps: clampFinite(raw[base + 6], 0, 20, 0),
      kind,
      ...(hasPhase ? { phaseOffset: clampFinite(raw[base + 9], 0, 1, 0) } : {}),
    });
  }
  return out;
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachThermalPlumesRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly plumes: readonly ThermalPlumeRenderInput[];
    readonly active: boolean;
  } | null = null;
  let takers: ThermalPlumesPassTaker[] = [];

  const pushToTakers = (
    plumes: readonly ThermalPlumeRenderInput[],
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setPlumes(plumes);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.thermal-plumes.set' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.plumes, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers([], false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const msgType = own(data, 'type');
    if (msgType === 'clear') {
      const rawKey = own(data, 'ringKey');
      let clearKey: RingKey | null = null;
      if (rawKey !== undefined) {
        clearKey = normalizeRingKey(rawKey);
        if (!clearKey) return;
      }
      if (clearKey === null || latestBatch?.ringKey === clearKey) {
        latestBatch = null;
      }
      if (clearKey === null || activeRingKey === null || clearKey === activeRingKey) {
        pushToTakers([], false, latestReducedMotion);
      }
      return;
    }
    if (msgType === 'setReducedMotion') {
      const rm = own(data, 'reducedMotion');
      if (typeof rm === 'boolean') {
        latestReducedMotion = rm;
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(latestReducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }
    const cleanKey = normalizeRingKey(own(data, 'ringKey'));
    if (msgType === 'setPlumesPacked' && cleanKey) {
      const rawData = own(data, 'data');
      if (!(rawData instanceof Float64Array || rawData instanceof Float32Array)) return;
      const cleanPlumes = unpackThermalPlumes(rawData, own(data, 'count'));
      const cleanActive = own(data, 'active') !== false;
      const rm = own(data, 'reducedMotion');
      if (typeof rm === 'boolean') {
        latestReducedMotion = rm;
      }
      if (activeRingKey !== null && cleanKey !== activeRingKey) return;
      latestBatch = {
        ringKey: cleanKey,
        plumes: cleanPlumes,
        active: cleanActive,
      };
      pushToTakers(cleanPlumes, cleanActive, latestReducedMotion);
      return;
    }
    const plumesRaw = own(data, 'plumes');
    if (msgType === 'setPlumes' && cleanKey && Array.isArray(plumesRaw)) {
      const cleanPlumes = sanitizeThermalPlumeItems(plumesRaw);
      const cleanActive = own(data, 'active') !== false;
      const rm = own(data, 'reducedMotion');
      if (typeof rm === 'boolean') {
        latestReducedMotion = rm;
      }
      if (activeRingKey !== null && cleanKey !== activeRingKey) return;
      latestBatch = {
        ringKey: cleanKey,
        plumes: cleanPlumes,
        active: cleanActive,
      };
      pushToTakers(cleanPlumes, cleanActive, latestReducedMotion);
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore teardown errors.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isThermalPlumesPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  const baseOnInit = safeBase.onInit;
  const baseOnRing = safeBase.onRing;
  const baseOnPasses = safeBase.onPasses;

  return {
    ...safeBase,
    ...(baseOnInit
      ? {
          onInit: (init) => {
            try {
              baseOnInit(init);
            } catch {
              // Isolate downstream hook errors.
            }
          },
        }
      : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      replayActive();
      try {
        baseOnRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesThermalPlumes) : [];
      replayActive();
      try {
        baseOnPasses?.(passes, spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}

export function createThermalPlumesSender(
  port: MessagePort | null | undefined,
): ThermalPlumesSender {
  let closed = false;
  const post = (payload: ThermalPlumesPortPayload, transfer?: Transferable[]): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      if (transfer && transfer.length > 0) {
        port.postMessage(payload, transfer);
      } else {
        port.postMessage(payload);
      }
    } catch {
      closed = true;
    }
  };
  return {
    send(key, plumes, opts) {
      const cleanKey = normalizeRingKey(key);
      if (!cleanKey) return;
      const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : undefined;
      const clean = sanitizeThermalPlumeItems(plumes);
      const data = packThermalPlumes(clean);
      post(
        {
          type: 'setPlumesPacked',
          ringKey: cleanKey,
          count: clean.length,
          data,
          active: safeOpts?.active ?? true,
          ...(typeof safeOpts?.reducedMotion === 'boolean'
            ? { reducedMotion: safeOpts.reducedMotion }
            : {}),
        },
        [data.buffer],
      );
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
    },
    clear(key) {
      const cleanKey = normalizeRingKey(key);
      post({ type: 'clear', ...(cleanKey ? { ringKey: cleanKey } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}
