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

const takesCraftGhost = (pass: RenderPass): pass is RenderPass & CraftGhostPassTaker =>
  typeof (pass as Partial<CraftGhostPassTaker>).setGhostPose === 'function';

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.ts0 !== 'number' ||
    !Number.isFinite(r.ts0) ||
    typeof r.s !== 'number' ||
    !Number.isFinite(r.s) ||
    typeof r.u !== 'number' ||
    !Number.isFinite(r.u) ||
    typeof r.h !== 'number' ||
    !Number.isFinite(r.h)
  ) {
    return null;
  }
  return { ts0: r.ts0, s: r.s, u: r.u, h: r.h };
}

function clampFinite(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

export function sanitizeGhostRenderInput(raw: unknown): GhostRenderInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const pos = sanitizeRingPos(r.pos);
  if (!pos) return null;

  const trail: GhostTrailNodeInput[] = [];
  if (Array.isArray(r.trail)) {
    for (let i = 0; i < r.trail.length && trail.length < CRAFT_GHOST_MAX_TRAIL_ITEMS; i++) {
      const n = r.trail[i] as Record<string, unknown> | null | undefined;
      if (!n || typeof n !== 'object' || Array.isArray(n)) continue;
      const nPos = sanitizeRingPos(n.pos);
      if (!nPos) continue;
      trail.push({
        pos: nPos,
        age01: clampFinite(n.age01, 0, 1, i / CRAFT_GHOST_MAX_TRAIL_ITEMS),
        boostActive: n.boostActive === true,
      });
    }
  }

  return {
    pos,
    yaw: clampFinite(r.yaw, -10, 10, 0),
    pitch: clampFinite(r.pitch, -1.6, 1.6, 0),
    roll: clampFinite(r.roll, -1.6, 1.6, 0),
    speedMps: clampFinite(r.speedMps, 0, 2500, 0),
    boostActive: r.boostActive === true,
    mode: r.mode === 'pb' ? 'pb' : 'champion',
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
        obs.error(err, { kind: 'render.craft-ghost.set' });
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
    const data = ev?.data as Partial<CraftGhostPortPayload> | null | undefined;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === 'clear') {
      if (typeof data.ringKey !== 'string' || latestBatch?.ringKey === data.ringKey) {
        latestBatch = null;
      }
      if (
        typeof data.ringKey !== 'string' ||
        activeRingKey === null ||
        data.ringKey === activeRingKey
      ) {
        pushToTakers(null, false, latestReducedMotion);
      }
      return;
    }
    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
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
    if (data.type === 'setGhost' && typeof data.ringKey === 'string' && data.ringKey.length > 0) {
      const cleanGhost = sanitizeGhostRenderInput(data.ghost);
      if (!cleanGhost) return;
      const cleanActive = data.active !== false;
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
      }
      latestBatch = {
        ringKey: data.ringKey,
        ghost: cleanGhost,
        active: cleanActive,
      };
      if (activeRingKey === null || data.ringKey === activeRingKey) {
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

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<CraftGhostPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      msg.__arcwardCraftGhostPort === true &&
      msg.port &&
      typeof msg.port.addEventListener === 'function'
    ) {
      bindPort(msg.port);
    }
  });

  const safeRingKey = (spec: RingSpec | undefined): RingKey | null => {
    if (!spec || typeof spec !== 'object') return null;
    try {
      const k = ringKey(spec);
      return typeof k === 'string' && k.length > 0 ? k : null;
    } catch {
      return null;
    }
  };

  const baseOnInit = baseHooks.onInit;
  const baseOnRing = baseHooks.onRing;
  const baseOnPasses = baseHooks.onPasses;

  return {
    ...baseHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
    onRing(spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      replayActive();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      activeRingKey = safeRingKey(spec);
      takers = Array.isArray(passes) ? passes.filter(takesCraftGhost) : [];
      replayActive();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createCraftGhostSender(port: MessagePort | null | undefined): CraftGhostSender {
  let closed = false;
  const post = (payload: CraftGhostPortPayload): void => {
    if (closed || !port) return;
    try {
      port.postMessage(payload);
    } catch {
      closed = true;
    }
  };
  return {
    send(key, ghost, opts) {
      post({
        type: 'setGhost',
        ringKey: key,
        ghost,
        ...(opts?.active !== undefined ? { active: opts.active } : {}),
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setReducedMotion(reducedMotion) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reducedMotion) });
    },
    clear(key) {
      post(key ? { type: 'clear', ringKey: key } : { type: 'clear' });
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
