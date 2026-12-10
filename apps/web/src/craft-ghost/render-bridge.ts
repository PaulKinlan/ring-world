// Zero-`@arcward/core` render-worker MessagePort bridge for `?flags=craft-ghost`:
// Streams interpolated ghost poses & trailing wake nodes into CraftGhostPass without
// touching `@arcward/core` or `apps/web/src/workers/render.ts`.
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export type GhostDisplayMode = 'pb' | 'champion';

export interface GhostTrailNodeInput {
  readonly pos: RingPos;
  readonly age01?: number;
  readonly boostActive?: boolean;
}

export interface GhostRenderInput {
  readonly pos: RingPos;
  readonly yaw?: number;
  readonly pitch?: number;
  readonly roll?: number;
  readonly speedMps?: number;
  readonly boostActive?: boolean;
  readonly mode?: GhostDisplayMode;
  readonly trail?: readonly GhostTrailNodeInput[];
}

export const CRAFT_GHOST_MAX_TRAIL_ITEMS = 32;

export const CRAFT_GHOST_PORT_KEY = '__arcwardCraftGhostPort' as const;

export const MAX_CRAFT_GHOST_RING_KEY_CHARS = 256;

export interface CraftGhostPortMessage {
  readonly __arcwardCraftGhostPort: true;
  readonly port: MessagePort;
}

export type CraftGhostPortPayload =
  | {
      readonly type: 'setGhost';
      readonly ringKey: RingKey;
      readonly ghost: GhostRenderInput;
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

export interface CraftGhostPassTaker {
  setGhostPose(ghost: GhostRenderInput | null): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface CraftGhostSender {
  send(
    ringKey: RingKey,
    ghost: GhostRenderInput,
    opts?: { readonly active?: boolean; readonly reducedMotion?: boolean },
  ): void;
  setReducedMotion(reducedMotion: boolean): void;
  clear(ringKey?: RingKey): void;
  close(): void;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function isValidRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_CRAFT_GHOST_RING_KEY_CHARS;
}

/** Prototype-safe guard for render-worker MessagePort handoff envelopes. */
export function isCraftGhostPortMessage(raw: unknown): raw is CraftGhostPortMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (ownProp(raw, CRAFT_GHOST_PORT_KEY) !== true) return false;
  const port = ownProp<MessagePort>(raw, 'port');
  return Boolean(port && typeof port.addEventListener === 'function');
}

const takesCraftGhost = (pass: RenderPass): pass is RenderPass & CraftGhostPassTaker =>
  pass != null &&
  typeof pass === 'object' &&
  typeof (pass as Partial<CraftGhostPassTaker>).setGhostPose === 'function';

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ts0 = ownProp(raw, 'ts0');
  const s = ownProp(raw, 's');
  const u = ownProp(raw, 'u');
  const h = ownProp(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0: normZero(ts0), s: normZero(s), u: normZero(u), h: normZero(h) };
}

function clampFinite(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return normZero(Math.max(lo, Math.min(hi, v)));
}

export function sanitizeGhostRenderInput(raw: unknown): GhostRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pos = sanitizeRingPos(ownProp(raw, 'pos'));
  if (!pos) return null;

  const trail: GhostTrailNodeInput[] = [];
  const rawTrail = ownProp(raw, 'trail');
  if (Array.isArray(rawTrail)) {
    for (let i = 0; i < rawTrail.length && trail.length < CRAFT_GHOST_MAX_TRAIL_ITEMS; i++) {
      const n = rawTrail[i];
      if (!n || typeof n !== 'object' || Array.isArray(n)) continue;
      const nPos = sanitizeRingPos(ownProp(n, 'pos'));
      if (!nPos) continue;
      trail.push({
        pos: nPos,
        age01: clampFinite(ownProp(n, 'age01'), 0, 1, i / CRAFT_GHOST_MAX_TRAIL_ITEMS),
        boostActive: ownProp(n, 'boostActive') === true,
      });
    }
  }

  return {
    pos,
    yaw: clampFinite(ownProp(raw, 'yaw'), -10, 10, 0),
    pitch: clampFinite(ownProp(raw, 'pitch'), -1.6, 1.6, 0),
    roll: clampFinite(ownProp(raw, 'roll'), -1.6, 1.6, 0),
    speedMps: clampFinite(ownProp(raw, 'speedMps'), 0, 2500, 0),
    boostActive: ownProp(raw, 'boostActive') === true,
    mode: ownProp(raw, 'mode') === 'pb' ? 'pb' : 'champion',
    trail,
  };
}

/** Auto-discovered by `apps/web/src/workers/render-bridges.ts`. */
export function attachCraftGhostRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let activeRingKey: RingKey | null = null;
  let latestReducedMotion = false;
  let latestBatch: {
    readonly ringKey: RingKey;
    readonly ghost: GhostRenderInput;
    readonly active: boolean;
  } | null = null;
  let takers: CraftGhostPassTaker[] = [];

  const pushToTakers = (
    ghost: GhostRenderInput | null,
    active: boolean,
    reducedMotion: boolean,
  ): void => {
    for (let i = 0; i < takers.length; i++) {
      const taker = takers[i];
      if (!taker) continue;
      try {
        taker.setReducedMotion?.(reducedMotion);
        taker.setActive?.(active);
        taker.setGhostPose(ghost);
      } catch (err) {
        try {
          obs.error(err, { kind: 'render.craft-ghost.set' });
        } catch {
          // Isolate telemetry failures.
        }
      }
    }
  };

  const replayActive = (): void => {
    if (takers.length === 0) return;
    if (latestBatch !== null && (activeRingKey === null || latestBatch.ringKey === activeRingKey)) {
      pushToTakers(latestBatch.ghost, latestBatch.active, latestReducedMotion);
    } else {
      pushToTakers(null, false, latestReducedMotion);
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const type = ownProp(data, 'type');
    if (type === 'clear') {
      const rk = ownProp(data, 'ringKey');
      const hasKey = isValidRingKey(rk);
      if (typeof rk === 'string' && !hasKey) return;
      if (!hasKey || latestBatch?.ringKey === rk) {
        latestBatch = null;
      }
      if (!hasKey || activeRingKey === null || rk === activeRingKey) {
        pushToTakers(null, false, latestReducedMotion);
      }
      return;
    }
    if (type === 'setReducedMotion') {
      const rm = ownProp(data, 'reducedMotion');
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
    const rk = ownProp(data, 'ringKey');
    if (type === 'setGhost' && isValidRingKey(rk)) {
      const cleanGhost = sanitizeGhostRenderInput(ownProp(data, 'ghost'));
      if (!cleanGhost) return;
      const cleanActive = ownProp(data, 'active') !== false;
      const rm = ownProp(data, 'reducedMotion');
      if (typeof rm === 'boolean') {
        latestReducedMotion = rm;
      }
      latestBatch = {
        ringKey: rk,
        ghost: cleanGhost,
        active: cleanActive,
      };
      if (activeRingKey === null || rk === activeRingKey) {
        pushToTakers(cleanGhost, cleanActive, latestReducedMotion);
      }
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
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
      if (isCraftGhostPortMessage(ev?.data)) {
        bindPort(ev.data.port);
      }
    });
  } catch {
    // Isolate partial/stubbed worker scopes.
  }

  const safeRingKey = (spec: RingSpec | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
    try {
      const k = ringKey(spec);
      return isValidRingKey(k) ? k : null;
    } catch {
      return null;
    }
  };

  const safeBase =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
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
              // Isolate chained hook errors.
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
        // Isolate chained hook errors.
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesCraftGhost) : [];
      replayActive();
      try {
        baseOnPasses?.(passes, spec);
      } catch {
        // Isolate chained hook errors.
      }
    },
  };
}

export function createCraftGhostSender(port: MessagePort | null | undefined): CraftGhostSender {
  const safePort =
    port && typeof port === 'object' && typeof port.postMessage === 'function' ? port : null;
  let closed = false;
  const post = (payload: CraftGhostPortPayload): void => {
    if (closed || !safePort) return;
    try {
      safePort.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, ghost, opts) {
      if (!isValidRingKey(key)) return;
      const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : undefined;
      post({
        type: 'setGhost',
        ringKey: key,
        ghost,
        ...(safeOpts?.active !== undefined ? { active: safeOpts.active } : {}),
        ...(safeOpts?.reducedMotion !== undefined ? { reducedMotion: safeOpts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post(isValidRingKey(key) ? { type: 'clear', ringKey: key } : { type: 'clear' });
    },
    close() {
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
