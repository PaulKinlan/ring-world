// Main-thread <-> Render-worker MessagePort bridge for `?flags=warp-streaks` (Refs #736).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachRenderBridge`).
import type { RenderPass, RingKey, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const WARP_STREAKS_PORT_KEY = '__arcwardWarpStreaksPort';
export const WARP_STREAKS_MAX_SPEED_MPS = 50_000;
export const WARP_STREAKS_MAX_BOOST = 1.5;
export const MAX_WARP_STREAKS_RING_KEY_CHARS = 256;

export type WarpStreaksMoveMode = 'walk' | 'glide' | 'flycycle' | 'ship' | 'swim';

export interface WarpStreaksMotionInput {
  readonly speedMps: number;
  readonly boost: number;
  readonly underground?: boolean;
  readonly mode?: WarpStreaksMoveMode;
  readonly focusOffsetX?: number;
  readonly focusOffsetY?: number;
}

export const WARP_STREAKS_PACKED_STRIDE = 7;

const MODE_ORDER: readonly WarpStreaksMoveMode[] = ['walk', 'glide', 'flycycle', 'ship', 'swim'];
const MODE_TO_INDEX: Readonly<Record<WarpStreaksMoveMode, number>> = {
  walk: 0,
  glide: 1,
  flycycle: 2,
  ship: 3,
  swim: 4,
};

const VALID_MODES: ReadonlySet<string> = new Set(MODE_ORDER);

export interface WarpStreaksPortMessage {
  readonly __arcwardWarpStreaksPort: true;
  readonly port: MessagePort;
}

export type WarpStreaksPortPayload =
  | {
      readonly type: 'setWarpMotion';
      readonly ringKey: RingKey;
      readonly motion: WarpStreaksMotionInput;
      readonly enabled?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setWarpMotionPacked';
      readonly ringKey: RingKey;
      readonly data: Float32Array | Float64Array;
      readonly enabled?: boolean;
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

export interface WarpStreaksPassTaker extends RenderPass {
  setEnabled(enabled: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setMotionState(state: Readonly<WarpStreaksMotionInput> | null | undefined): void;
}

export interface WarpStreaksSender {
  send(
    key: RingKey,
    motion: WarpStreaksMotionInput,
    opts?: { readonly enabled?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesWarpStreaks(pass: RenderPass): pass is WarpStreaksPassTaker {
  const candidate = pass as Partial<WarpStreaksPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'warp-streaks' &&
    typeof candidate.setMotionState === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function ownProp<T>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

/** Sanitizes incoming motion telemetry before passing to `WarpStreaksPass.setMotionState`. */
export function sanitizeWarpStreaksMotion(raw: unknown): WarpStreaksMotionInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { speedMps: 0, boost: 0, underground: false };
  }
  const rec = raw as Record<string, unknown>;
  const rawMode = ownProp<unknown>(rec, 'mode');
  const mode: WarpStreaksMoveMode | undefined =
    typeof rawMode === 'string' && VALID_MODES.has(rawMode)
      ? (rawMode as WarpStreaksMoveMode)
      : undefined;
  const rawFocusX = ownProp<unknown>(rec, 'focusOffsetX');
  const rawFocusY = ownProp<unknown>(rec, 'focusOffsetY');
  return {
    speedMps: clampFinite(ownProp<unknown>(rec, 'speedMps'), 0, WARP_STREAKS_MAX_SPEED_MPS, 0),
    boost: clampFinite(ownProp<unknown>(rec, 'boost'), 0, WARP_STREAKS_MAX_BOOST, 0),
    underground: Boolean(ownProp<unknown>(rec, 'underground')),
    ...(mode ? { mode } : {}),
    ...(rawFocusX !== undefined ? { focusOffsetX: clampFinite(rawFocusX, -0.12, 0.12, 0) } : {}),
    ...(rawFocusY !== undefined ? { focusOffsetY: clampFinite(rawFocusY, -0.12, 0.12, 0) } : {}),
  };
}

/** Packs sanitized warp-streak motion telemetry into a transferable `Float32Array` (28 bytes). */
export function packWarpStreaksMotion(motion: WarpStreaksMotionInput): Float32Array {
  const out = new Float32Array(WARP_STREAKS_PACKED_STRIDE);
  out[0] = motion.speedMps;
  out[1] = motion.boost;
  out[2] = motion.underground ? 1 : 0;
  out[3] =
    motion.mode && Object.hasOwn(MODE_TO_INDEX, motion.mode) ? MODE_TO_INDEX[motion.mode] : -1;
  let flags = 0;
  if (motion.focusOffsetX !== undefined) flags |= 1;
  if (motion.focusOffsetY !== undefined) flags |= 2;
  out[4] = flags;
  out[5] = motion.focusOffsetX ?? 0;
  out[6] = motion.focusOffsetY ?? 0;
  return out;
}

/** Unpacks and validates a transferred `Float32Array`/`Float64Array` warp-streak payload. */
export function unpackWarpStreaksMotion(raw: unknown): WarpStreaksMotionInput | null {
  if (
    !(raw instanceof Float32Array || raw instanceof Float64Array) ||
    raw.length < WARP_STREAKS_PACKED_STRIDE
  ) {
    return null;
  }
  const modeIdx = Math.trunc(raw[3] ?? -1);
  const mode: WarpStreaksMoveMode | undefined =
    modeIdx >= 0 && modeIdx < MODE_ORDER.length ? MODE_ORDER[modeIdx] : undefined;
  const flags = Math.trunc(raw[4] ?? 0);
  return {
    speedMps: clampFinite(raw[0], 0, WARP_STREAKS_MAX_SPEED_MPS, 0),
    boost: clampFinite(raw[1], 0, WARP_STREAKS_MAX_BOOST, 0),
    underground: (raw[2] ?? 0) >= 0.5,
    ...(mode ? { mode } : {}),
    ...((flags & 1) !== 0 ? { focusOffsetX: clampFinite(raw[5], -0.12, 0.12, 0) } : {}),
    ...((flags & 2) !== 0 ? { focusOffsetY: clampFinite(raw[6], -0.12, 0.12, 0) } : {}),
  };
}

export function createWarpStreaksSender(port: MessagePort | null | undefined): WarpStreaksSender {
  let closed = false;
  const post = (payload: WarpStreaksPortPayload, transfer?: Transferable[]): void => {
    if (closed || !port) return;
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
    send(key, motion, opts) {
      if (
        typeof key !== 'string' ||
        key.length === 0 ||
        key.length > MAX_WARP_STREAKS_RING_KEY_CHARS
      ) {
        return;
      }
      const clean = sanitizeWarpStreaksMotion(motion);
      const data = packWarpStreaksMotion(clean);
      post(
        {
          type: 'setWarpMotionPacked',
          ringKey: key,
          data,
          ...(opts?.enabled !== undefined ? { enabled: opts.enabled } : {}),
          ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
        },
        [data.buffer],
      );
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post({ type: 'clear', ...(key ? { ringKey: key } : {}) });
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        port?.close();
      } catch {
        // Ignore already-closed ports.
      }
    },
  };
}

export function isWarpStreaksPortMessage(raw: unknown): raw is WarpStreaksPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  const port = ownProp<unknown>(rec, 'port');
  return (
    Object.hasOwn(rec, WARP_STREAKS_PORT_KEY) &&
    rec[WARP_STREAKS_PORT_KEY] === true &&
    Boolean(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

/**
 * Installs a dedicated MessagePort listener in the render worker for `?flags=warp-streaks`,
 * forwarding sanitized flight/craft velocity telemetry into `WarpStreaksPass`.
 */
export function attachWarpStreaksRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: WarpStreaksPassTaker[] = [];
  let activeRingKey: RingKey | null = null;
  let lastRingKey: RingKey | null = null;
  let lastMotion: WarpStreaksMotionInput = { speedMps: 0, boost: 0, underground: false };
  let lastEnabled = true;
  let lastReducedMotion = false;
  let attachedPort: MessagePort | null = null;

  const pushToPass = (): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(lastReducedMotion);
        if (!lastRingKey || (activeRingKey !== null && lastRingKey !== activeRingKey)) {
          taker.setEnabled(false);
          taker.setMotionState({ speedMps: 0, boost: 0, underground: false });
        } else {
          taker.setEnabled(lastEnabled);
          taker.setMotionState(lastMotion);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.warp_streaks.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const rec = raw as Record<string, unknown>;
    const msgType = ownProp<unknown>(rec, 'type');
    if (msgType === 'clear') {
      const targetKey = ownProp<unknown>(rec, 'ringKey');
      if (targetKey !== undefined && typeof targetKey !== 'string') return;
      if (typeof targetKey === 'string' && lastRingKey && targetKey !== lastRingKey) return;
      lastMotion = { speedMps: 0, boost: 0, underground: false };
      lastRingKey = null;
      lastEnabled = false;
      pushToPass();
      return;
    }
    if (msgType === 'setReducedMotion') {
      const nextRm = ownProp<unknown>(rec, 'reducedMotion');
      if (typeof nextRm === 'boolean') {
        lastReducedMotion = nextRm;
        for (const taker of takers) {
          try {
            taker.setReducedMotion?.(lastReducedMotion);
          } catch {
            // Isolate failing taker updates.
          }
        }
      }
      return;
    }
    if (msgType !== 'setWarpMotion' && msgType !== 'setWarpMotionPacked') return;
    const nextKey = ownProp<unknown>(rec, 'ringKey');
    if (
      typeof nextKey !== 'string' ||
      nextKey.length === 0 ||
      nextKey.length > MAX_WARP_STREAKS_RING_KEY_CHARS
    ) {
      return;
    }
    if (activeRingKey !== null && nextKey !== activeRingKey) return;
    if (msgType === 'setWarpMotionPacked') {
      const unpacked = unpackWarpStreaksMotion(ownProp<unknown>(rec, 'data'));
      if (!unpacked) return;
      lastMotion = unpacked;
    } else {
      lastMotion = sanitizeWarpStreaksMotion(ownProp<unknown>(rec, 'motion'));
    }
    lastRingKey = nextKey;
    const nextEnabled = ownProp<unknown>(rec, 'enabled');
    lastEnabled = typeof nextEnabled === 'boolean' ? nextEnabled : true;
    const nextRm = ownProp<unknown>(rec, 'reducedMotion');
    if (typeof nextRm === 'boolean') lastReducedMotion = nextRm;
    pushToPass();
  };

  const bindPort = (port: MessagePort): void => {
    if (attachedPort === port) return;
    if (attachedPort) {
      try {
        attachedPort.removeEventListener('message', onPortMessage);
        attachedPort.close?.();
      } catch {
        // Ignore teardown errors.
      }
    }
    attachedPort = port;
    try {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } catch {
      // Ignore closed/stubbed ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      if (isWarpStreaksPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Isolate non-standard worker scopes.
  }

  const safeHooks: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  const baseOnInit = typeof safeHooks.onInit === 'function' ? safeHooks.onInit : undefined;
  const baseOnRing = typeof safeHooks.onRing === 'function' ? safeHooks.onRing : undefined;
  const baseOnPasses = typeof safeHooks.onPasses === 'function' ? safeHooks.onPasses : undefined;

  return {
    ...safeHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesWarpStreaks) : [];
      for (const taker of takers) {
        try {
          taker.setRing?.(spec);
        } catch {
          // Isolate ring propagation errors.
        }
      }
      pushToPass();
      baseOnPasses?.(passes, spec);
    },
  };
}

export const attachRenderBridge = attachWarpStreaksRenderBridge;
