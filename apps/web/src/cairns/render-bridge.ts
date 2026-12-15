// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=signal-cairns` (#1696, #1868):
// Transfers a dedicated MessagePort into `apps/web/src/workers/render.ts` so the main-thread
// coordinator can stream active cairns & beacons directly into `SignalCairnsPass` without modifying
// `@arcward/core`'s MainToRender union or editing `apps/web/src/workers/render.ts`. Sanitizes all
// MessagePort payloads, replays the active batch on WebGPU recovery (`onPasses`), isolates ring
// switches (`onRing`), and syncs `prefers-reduced-motion` cleanly.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

/** Render-pass cairn kind expected by `@arcward/render`'s `SignalCairnsPass`. */
export type SignalCairnRenderKind = 'cairn' | 'beacon' | 'lap';

/** Structural mirror of `@arcward/render`'s `SignalCairnRenderInput`. */
export interface SignalCairnRenderInput {
  readonly ownedByLocal?: boolean;
  readonly id?: string;
  readonly kind: SignalCairnRenderKind;
  readonly pos: RingPos;
  /** Optional charge / ember strength `[0, 1]` (default `1`). */
  readonly charge?: number;
  /** Optional visual scale multiplier `[0.5, 2.5]` (default `1`). */
  readonly scale?: number;
  /** Deterministic weathering/seed hash in `[0, 1]`. */
  readonly patina?: number;
}

/** Maximum cairns/beacons accepted across the bridge (`64 trail + 16 beacon = 80` ring cap). */
export const SIGNAL_CAIRNS_MAX_BRIDGE_ITEMS = 128;
export const MAX_SIGNAL_CAIRNS_RING_KEY_CHARS = 256;

export interface SignalCairnsPortMessage {
  readonly __arcwardSignalCairnsPort: true;
  readonly port: MessagePort;
}

export type SignalCairnsPortPayload =
  | {
      readonly type: 'setCairns';
      readonly ringKey: RingKey;
      readonly items: readonly SignalCairnRenderInput[];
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

export interface SignalCairnsPassTaker {
  setCairns(cairns: readonly SignalCairnRenderInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface SignalCairnsSenderOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export interface SignalCairnsSender {
  send(
    ringKey: RingKey,
    items: readonly SignalCairnRenderInput[],
    opts?: SignalCairnsSenderOptions,
  ): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

const takesSignalCairns = (pass: RenderPass): pass is RenderPass & SignalCairnsPassTaker =>
  !!pass &&
  typeof pass === 'object' &&
  typeof (pass as Partial<SignalCairnsPassTaker>).setCairns === 'function';

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function normalizeRingKey(raw: unknown): RingKey | '' {
  if (typeof raw !== 'string') return '';
  if (raw.length === 0 || raw.length > MAX_SIGNAL_CAIRNS_RING_KEY_CHARS) return '';
  return raw;
}

function zeroNorm(value: number): number {
  return value === 0 ? 0 : value;
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return zeroNorm(Math.max(lo, Math.min(hi, value)));
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | '' {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return normalizeRingKey(ringKey(spec));
  } catch {
    return '';
  }
}

/**
 * Validates and sanitizes a single incoming `SignalCairnRenderInput` payload across the
 * MessagePort boundary so NaNs, infinities, arrays, invalid kinds, or malformed positions are dropped.
 */
export function sanitizeSignalCairnItem(raw: unknown): SignalCairnRenderInput | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const kind = Object.hasOwn(rec, 'kind') ? rec.kind : undefined;
  if (kind !== 'cairn' && kind !== 'beacon' && kind !== 'lap') return null;

  const posRaw = Object.hasOwn(rec, 'pos') ? rec.pos : undefined;
  if (!posRaw || typeof posRaw !== 'object' || Array.isArray(posRaw)) {
    return null;
  }
  const pr = posRaw as Record<string, unknown>;
  const ts0 = Object.hasOwn(pr, 'ts0') ? pr.ts0 : undefined;
  const s = Object.hasOwn(pr, 's') ? pr.s : undefined;
  const u = Object.hasOwn(pr, 'u') ? pr.u : undefined;
  const h = Object.hasOwn(pr, 'h') ? pr.h : undefined;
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

  const rawId = Object.hasOwn(rec, 'id') ? rec.id : undefined;
  const id = typeof rawId === 'string' && rawId.length > 0 ? rawId.slice(0, 64) : undefined;
  return {
    ...(Object.hasOwn(rec, 'ownedByLocal') && rec.ownedByLocal === true
      ? { ownedByLocal: true }
      : {}),
    ...(id !== undefined ? { id } : {}),
    kind,
    pos: {
      ts0: zeroNorm(ts0),
      s: zeroNorm(s),
      u: zeroNorm(u),
      h: zeroNorm(h),
    },
    charge: clampFinite(Object.hasOwn(rec, 'charge') ? rec.charge : undefined, 0, 1, 1),
    scale: clampFinite(Object.hasOwn(rec, 'scale') ? rec.scale : undefined, 0.5, 2.5, 1),
    patina: clampFinite(Object.hasOwn(rec, 'patina') ? rec.patina : undefined, 0, 1, 0.5),
  };
}

/** Sanitizes an arbitrary incoming array of cairn items and enforces the ring batch cap. */
export function sanitizeSignalCairnItems(raw: unknown): SignalCairnRenderInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: SignalCairnRenderInput[] = [];
  for (let i = 0; i < raw.length && out.length < SIGNAL_CAIRNS_MAX_BRIDGE_ITEMS; i++) {
    const clean = sanitizeSignalCairnItem(raw[i]);
    if (clean !== null) out.push(clean);
  }
  return out;
}

/** Type guard for the private pre/post-init signal-cairns MessagePort handoff message. */
export function isSignalCairnsPortMessage(value: unknown): value is SignalCairnsPortMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, '__arcwardSignalCairnsPort') || rec.__arcwardSignalCairnsPort !== true) {
    return false;
  }
  const port = Object.hasOwn(rec, 'port') ? rec.port : undefined;
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createSignalCairnsSender(port: MessagePort | null | undefined): SignalCairnsSender {
  let closed = false;
  const post = (payload: SignalCairnsPortPayload): void => {
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore postMessage failures after worker teardown or port closure.
    }
  };
  return {
    send(
      rk: RingKey,
      items: readonly SignalCairnRenderInput[],
      opts: SignalCairnsSenderOptions | null | undefined = {},
    ): void {
      const cleanKey = normalizeRingKey(rk);
      if (!cleanKey) return;
      const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
      post({
        type: 'setCairns',
        ringKey: cleanKey,
        items: sanitizeSignalCairnItems(items),
        ...(safeOpts.active !== undefined ? { active: Boolean(safeOpts.active) } : {}),
        ...(safeOpts.reducedMotion !== undefined
          ? { reducedMotion: Boolean(safeOpts.reducedMotion) }
          : {}),
      });
    },
    setReducedMotion(reducedMotion: boolean): void {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(rk?: RingKey): void {
      const cleanKey = rk === undefined ? '' : normalizeRingKey(rk);
      post(cleanKey ? { type: 'clear', ringKey: cleanKey } : { type: 'clear' });
    },
    close(): void {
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

/**
 * Composes a signal-cairns `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=signal-cairns`
 * is off (no port arrives, no pass accepts `setCairns`).
 */
export function attachSignalCairnsRenderBridge(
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
    readonly items: readonly SignalCairnRenderInput[];
    readonly active: boolean;
  } | null = null;
  let takers: SignalCairnsPassTaker[] = [];

  const pushToTakers = (
    items: readonly SignalCairnRenderInput[],
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setCairns(items);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.signal-cairns.set' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const pushReducedMotionToTakers = (reducedMotion: boolean): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.signal-cairns.reduced-motion' });
        } catch {
          // Isolate telemetry failures inside bridge callbacks.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.items, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers([], true, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const msgType = own(data, 'type');
    if (msgType === 'clear') {
      const rawKey = own(data, 'ringKey');
      if (rawKey !== undefined) {
        const cleanKey = normalizeRingKey(rawKey);
        if (!cleanKey) return;
        if (latestBatch?.ringKey === cleanKey) {
          latestBatch = null;
        }
        if (activeRingKey === null || cleanKey === activeRingKey) {
          pushToTakers([], true, latestReducedMotion);
        }
        return;
      }
      latestBatch = null;
      pushToTakers([], true, latestReducedMotion);
      return;
    }
    if (msgType === 'setReducedMotion') {
      const rm = own(data, 'reducedMotion');
      if (typeof rm === 'boolean') {
        latestReducedMotion = rm;
        pushReducedMotionToTakers(latestReducedMotion);
      }
      return;
    }
    if (msgType === 'setCairns') {
      const cleanKey = normalizeRingKey(own(data, 'ringKey'));
      const rawItems = own(data, 'items');
      if (!cleanKey || !Array.isArray(rawItems)) return;
      const cleanItems = sanitizeSignalCairnItems(rawItems);
      const cleanActive = own(data, 'active') !== false;
      const rm = own(data, 'reducedMotion');
      if (typeof rm === 'boolean') {
        latestReducedMotion = rm;
      }
      latestBatch = {
        ringKey: cleanKey,
        items: cleanItems,
        active: cleanActive,
      };
      if (activeRingKey === null || cleanKey === activeRingKey) {
        pushToTakers(cleanItems, cleanActive, latestReducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      try {
        activePort.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore torn-down ports.
      }
      try {
        activePort.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      activePort = null;
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (!isSignalCairnsPortMessage(ev?.data)) return;
      bindPort(ev.data.port);
    });
  } catch {
    // Ignore malformed or read-only worker scopes.
  }

  return {
    onInit(init) {
      try {
        safeBase.onInit?.(init);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (!nextKey) {
        activeRingKey = null;
        latestBatch = null;
        pushToTakers([], true, latestReducedMotion);
        try {
          safeBase.onRing?.(spec);
        } catch {
          // Isolate downstream hook errors.
        }
        return;
      }
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      try {
        safeBase.onRing?.(spec);
      } catch {
        // Isolate downstream hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      const nextKey = safeRingKey(ring);
      activeRingKey = nextKey || null;
      takers = Array.isArray(passes) ? passes.filter(takesSignalCairns) : [];
      if (!nextKey) {
        pushToTakers([], true, latestReducedMotion);
      } else {
        replayActive();
      }
      try {
        safeBase.onPasses?.(passes, ring);
      } catch {
        // Isolate downstream hook errors.
      }
    },
  };
}
