// Main-thread <-> Render-worker MessagePort bridge for `?flags=explorer-avatars` (Phase 2 Render).
// Auto-discovered by `apps/web/src/workers/render-bridges.ts` (`attachExplorerAvatarsRenderBridge`).
import type { RenderPass, RingKey, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

export const EXPLORER_AVATARS_MAX_BRIDGE_COUNT = 64;

export type AvatarActorKind = 'human' | 'agent';
export type AvatarForm = 'explorer' | 'flycycle' | 'ship';

export interface AvatarBridgeItem {
  readonly id: string;
  readonly actorKind: AvatarActorKind;
  readonly form: AvatarForm;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad?: number;
  readonly velS?: number;
  readonly velU?: number;
  readonly velH?: number;
  readonly accentHue?: number;
}

export interface ExplorerAvatarsPortMessage {
  readonly __arcwardExplorerAvatarsPort: true;
  readonly port: MessagePort;
}

export type ExplorerAvatarsPortPayload =
  | {
      readonly type: 'setAvatars';
      readonly ringKey: RingKey;
      readonly avatars: readonly AvatarBridgeItem[];
      readonly active?: boolean;
      readonly hideAgents?: boolean;
      readonly reducedMotion?: boolean;
    }
  | {
      readonly type: 'setActive';
      readonly active: boolean;
    }
  | {
      readonly type: 'setHideAgents';
      readonly hideAgents: boolean;
    }
  | {
      readonly type: 'setReducedMotion';
      readonly reducedMotion: boolean;
    }
  | {
      readonly type: 'clear';
      readonly ringKey?: RingKey;
    };

export interface ExplorerAvatarsPassTaker extends RenderPass {
  setAvatars(avatars: readonly AvatarBridgeItem[]): void;
  clearAvatars?(): void;
  setActive?(active: boolean): void;
  setHideAgents?(hide: boolean): void;
  setReducedMotion?(reduced: boolean): void;
}

export interface ExplorerAvatarsSender {
  send(
    key: RingKey,
    avatars: readonly AvatarBridgeItem[],
    opts?: {
      readonly active?: boolean;
      readonly hideAgents?: boolean;
      readonly reducedMotion?: boolean;
    },
  ): void;
  setActive(active: boolean): void;
  setHideAgents(hide: boolean): void;
  setReducedMotion(reduced: boolean): void;
  clear(key?: RingKey): void;
  close(): void;
}

function takesExplorerAvatars(pass: RenderPass): pass is ExplorerAvatarsPassTaker {
  const candidate = pass as Partial<ExplorerAvatarsPassTaker> | null | undefined;
  return (
    !!candidate &&
    candidate.name === 'explorer-avatars' &&
    typeof candidate.setAvatars === 'function'
  );
}

function clampFinite(value: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<RingPos>;
  if (
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
}

function safeRingKey(spec: RingSpec): RingKey | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function sanitizeAvatarBridgeItem(raw: unknown): AvatarBridgeItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Partial<AvatarBridgeItem>;
  if (typeof item.id !== 'string') return null;
  const id = item.id.trim().slice(0, 64);
  if (id.length === 0 || id === '__proto__' || id === 'constructor' || id === 'prototype') {
    return null;
  }
  const pos = sanitizeRingPos(item.pos);
  if (!pos) return null;

  const actorKind: AvatarActorKind = item.actorKind === 'agent' ? 'agent' : 'human';
  const form: AvatarForm =
    item.form === 'flycycle' || item.form === 'ship' ? item.form : 'explorer';

  return {
    id,
    actorKind,
    form,
    pos,
    yawRad: clampFinite(item.yawRad, -1e6, 1e6, 0),
    pitchRad: clampFinite(item.pitchRad, -Math.PI * 0.49, Math.PI * 0.49, 0),
    velS: clampFinite(item.velS, -2e5, 2e5, 0),
    velU: clampFinite(item.velU, -2e5, 2e5, 0),
    velH: clampFinite(item.velH, -2e5, 2e5, 0),
    ...(item.accentHue !== undefined ? { accentHue: clampFinite(item.accentHue, 0, 1, 0.5) } : {}),
  };
}

export function sanitizeAvatarBridgeList(raw: unknown): AvatarBridgeItem[] {
  if (!Array.isArray(raw)) return [];
  const out: AvatarBridgeItem[] = [];
  const cap = Math.min(raw.length, EXPLORER_AVATARS_MAX_BRIDGE_COUNT);
  for (let i = 0; i < cap; i++) {
    const clean = sanitizeAvatarBridgeItem(raw[i]);
    if (clean) out.push(clean);
  }
  return out;
}

export function attachExplorerAvatarsRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let activePort: MessagePort | null = null;
  let currentRingKey: RingKey | null = null;
  let takers: ExplorerAvatarsPassTaker[] = [];
  let latestAvatars: AvatarBridgeItem[] = [];
  let latestRingKey: RingKey | null = null;
  let latestActive = true;
  let latestHideAgents = false;
  let latestReducedMotion = false;

  const pushToTakers = (): void => {
    const matching =
      latestAvatars.length > 0 && latestRingKey !== null && latestRingKey === currentRingKey;
    for (const taker of takers) {
      try {
        taker.setActive?.(latestActive);
        taker.setHideAgents?.(latestHideAgents);
        taker.setReducedMotion?.(latestReducedMotion);
        if (matching) {
          taker.setAvatars(latestAvatars);
        } else if (taker.clearAvatars) {
          taker.clearAvatars();
        } else {
          taker.setAvatars([]);
        }
      } catch (err) {
        obs.error(err, { kind: 'render.explorer-avatars.set' });
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data as Partial<ExplorerAvatarsPortPayload> | null | undefined;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'clear') {
      if (!data.ringKey || data.ringKey === latestRingKey || data.ringKey === currentRingKey) {
        latestAvatars = [];
        latestRingKey = null;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setActive') {
      if (typeof data.active === 'boolean') {
        latestActive = data.active;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setHideAgents') {
      if (typeof data.hideAgents === 'boolean') {
        latestHideAgents = data.hideAgents;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setReducedMotion') {
      if (typeof data.reducedMotion === 'boolean') {
        latestReducedMotion = data.reducedMotion;
        pushToTakers();
      }
      return;
    }

    if (data.type === 'setAvatars') {
      if (typeof data.ringKey !== 'string' || data.ringKey.length === 0) return;
      latestRingKey = data.ringKey;
      latestAvatars = sanitizeAvatarBridgeList(data.avatars);
      if (typeof data.active === 'boolean') latestActive = data.active;
      if (typeof data.hideAgents === 'boolean') latestHideAgents = data.hideAgents;
      if (typeof data.reducedMotion === 'boolean') latestReducedMotion = data.reducedMotion;
      pushToTakers();
    }
  };

  const bindPort = (port: MessagePort): void => {
    if (activePort && activePort !== port) {
      try {
        activePort.removeEventListener?.('message', onPortMessage);
        activePort.close?.();
      } catch {
        // Ignore already-closed ports.
      }
    }
    activePort = port;
    if (typeof port.addEventListener === 'function') {
      port.addEventListener('message', onPortMessage);
      port.start?.();
    } else {
      port.onmessage = onPortMessage;
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev?.data as Partial<ExplorerAvatarsPortMessage> | null | undefined;
    if (
      msg &&
      typeof msg === 'object' &&
      Object.hasOwn(msg, '__arcwardExplorerAvatarsPort') &&
      msg.__arcwardExplorerAvatarsPort === true &&
      msg.port
    ) {
      bindPort(msg.port);
    }
  });

  const baseOnInit = baseHooks.onInit;
  const baseOnRing = baseHooks.onRing;
  const baseOnPasses = baseHooks.onPasses;

  return {
    ...baseHooks,
    ...(baseOnInit ? { onInit: (init) => baseOnInit(init) } : {}),
    onRing(spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== currentRingKey) {
        currentRingKey = nextKey;
        if (latestRingKey !== currentRingKey) {
          latestAvatars = [];
          latestRingKey = null;
        }
      }
      pushToTakers();
      baseOnRing?.(spec);
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      const nextKey = safeRingKey(spec);
      if (nextKey !== null) currentRingKey = nextKey;
      takers = Array.isArray(passes) ? passes.filter(takesExplorerAvatars) : [];
      pushToTakers();
      baseOnPasses?.(passes, spec);
    },
  };
}

export function createExplorerAvatarsSender(
  port: Pick<MessagePort, 'postMessage' | 'close'>,
): ExplorerAvatarsSender {
  let closed = false;
  const post = (payload: ExplorerAvatarsPortPayload): void => {
    if (closed) return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore torn-down ports during teardown.
    }
  };
  return {
    send(key, avatars, opts) {
      post({
        type: 'setAvatars',
        ringKey: key,
        avatars,
        ...(opts?.active !== undefined ? { active: opts.active } : {}),
        ...(opts?.hideAgents !== undefined ? { hideAgents: opts.hideAgents } : {}),
        ...(opts?.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion } : {}),
      });
    },
    setActive(active) {
      post({ type: 'setActive', active: Boolean(active) });
    },
    setHideAgents(hide) {
      post({ type: 'setHideAgents', hideAgents: Boolean(hide) });
    },
    setReducedMotion(reduced) {
      post({ type: 'setReducedMotion', reducedMotion: Boolean(reduced) });
    },
    clear(key) {
      post(key ? { type: 'clear', ringKey: key } : { type: 'clear' });
    },
    close() {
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
