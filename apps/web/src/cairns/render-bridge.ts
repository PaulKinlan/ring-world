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
export type SignalCairnRenderKind = 'cairn' | 'beacon';

/** Structural mirror of `@arcward/render`'s `SignalCairnRenderInput`. */
export interface SignalCairnRenderInput {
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
  typeof (pass as Partial<SignalCairnsPassTaker>).setCairns === 'function';

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
}

/**
 * Validates and sanitizes a single incoming `SignalCairnRenderInput` payload across the
 * MessagePort boundary so NaNs, infinities, invalid kinds, or malformed positions are dropped.
 */
export function sanitizeSignalCairnItem(raw: unknown): SignalCairnRenderInput | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.kind !== 'cairn' && rec.kind !== 'beacon') return null;

  const posRaw = rec.pos as Partial<RingPos> | null | undefined;
  if (
    !posRaw ||
    typeof posRaw !== 'object' ||
    typeof posRaw.ts0 !== 'number' ||
    typeof posRaw.s !== 'number' ||
    typeof posRaw.u !== 'number' ||
    typeof posRaw.h !== 'number' ||
    !Number.isFinite(posRaw.ts0) ||
    !Number.isFinite(posRaw.s) ||
    !Number.isFinite(posRaw.u) ||
    !Number.isFinite(posRaw.h)
  ) {
    return null;
  }

  const id = typeof rec.id === 'string' && rec.id.length > 0 ? rec.id.slice(0, 64) : undefined;
  return {
    ...(id !== undefined ? { id } : {}),
    kind: rec.kind,
    pos: { ts0: posRaw.ts0, s: posRaw.s, u: posRaw.u, h: posRaw.h },
    charge: clampFinite(rec.charge, 0, 1, 1),
    scale: clampFinite(rec.scale, 0.5, 2.5, 1),
    patina: clampFinite(rec.patina, 0, 1, 0.5),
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
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardSignalCairnsPort !== true) return false;
  const port = rec.port;
  return (
    typeof port === 'object' &&
    port !== null &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/** Creates a main-thread sender wrapping the transferred `MessagePort` to the render worker. */
export function createSignalCairnsSender(port: MessagePort): SignalCairnsSender {
  let closed = false;
  const post = (payload: SignalCairnsPortPayload): void => {
    if (closed) return;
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
      opts?: SignalCairnsSenderOptions | null,
    ): void {
      const safeOpts = opts && typeof opts === 'object' ? opts : {};
      post({
        type: 'setCairns',
        ringKey: rk,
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
 * Composes a signal-cairns `MessagePort` receiver onto `baseHooks` inside the render worker
 * (`apps/web/src/workers/render.ts`). Inert with zero overhead when `?flags=signal-cairns`
 * is off (no port arrives, no pass accepts `setCairns`).
 */
export function attachSignalCairnsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks?: RenderWorkerHooks | null,
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks = baseHooks && typeof baseHooks === 'object' ? baseHooks : {};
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
        obs.error(err, { kind: 'render.signal-cairns.set' });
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
        obs.error(err, { kind: 'render.signal-cairns.reduced-motion' });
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

  const safeRingKey = (spec: RingSpec): RingKey | null => {
    try {
      return ringKey(spec);
    } catch {
      return null;
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<SignalCairnsPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'clear') {
      if (typeof data.ringKey !== 'string' || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (
        typeof data.ringKey !== 'string' ||
        activeRingKey === null ||
        data.ringKey === activeRingKey
      ) {
        pushToTakers([], true, latestReducedMotion);
      }
      return;
    }
    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
        pushReducedMotionToTakers(latestReducedMotion);
      }
      return;
    }
    if (
      data.type === 'setCairns' &&
      typeof data.ringKey === 'string' &&
      data.ringKey.length > 0 &&
      Array.isArray(data.items)
    ) {
      const cleanItems = sanitizeSignalCairnItems(data.items);
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        items: cleanItems,
        active: cleanActive,
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
        pushToTakers(cleanItems, cleanActive, latestReducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort === port) return;
    if (activePort) {
      const prev = activePort;
      activePort = null;
      try {
        prev.removeEventListener('message', onPortMessage);
      } catch {
        // Ignore port teardown errors.
      }
      try {
        prev.close();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    port.addEventListener('message', onPortMessage);
    port.start?.();
  };

  scope?.addEventListener('message', (ev: MessageEvent) => {
    if (!isSignalCairnsPortMessage(ev?.data)) return;
    bindPort(ev.data.port);
  });

  return {
    onInit(init) {
      safeBase.onInit?.(init);
    },
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      const changed = activeRingKey !== nextKey;
      activeRingKey = nextKey;
      if (changed) {
        replayActive();
      }
      safeBase.onRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      activeRingKey = safeRingKey(ring);
      takers = Array.isArray(passes) ? passes.filter(takesSignalCairns) : [];
      replayActive();
      safeBase.onPasses?.(passes, ring);
    },
  };
}
