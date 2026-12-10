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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function unzero(v: number): number {
  return v === 0 ? 0 : v;
}

function takesExplorerAvatars(pass: RenderPass): pass is ExplorerAvatarsPassTaker {
  const candidate = pass as Partial<ExplorerAvatarsPassTaker> | null | undefined;
  return (
    !!candidate &&
    typeof candidate === 'object' &&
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
  if (!isPlainObject(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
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
  return { ts0: unzero(ts0), s: unzero(s), u: unzero(u), h: unzero(h) };
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

export function sanitizeAvatarBridgeItem(raw: unknown): AvatarBridgeItem | null {
  if (!isPlainObject(raw)) return null;
  const rawId = own(raw, 'id');
  if (typeof rawId !== 'string') return null;
  const id = rawId.trim().slice(0, 64);
  if (id.length === 0 || id === '__proto__' || id === 'constructor' || id === 'prototype') {
    return null;
  }
  const pos = sanitizeRingPos(own(raw, 'pos'));
  if (!pos) return null;

  const rawActorKind = own(raw, 'actorKind');
  const rawForm = own(raw, 'form');
  const actorKind: AvatarActorKind = rawActorKind === 'agent' ? 'agent' : 'human';
  const form: AvatarForm = rawForm === 'flycycle' || rawForm === 'ship' ? rawForm : 'explorer';
  const rawAccentHue = own(raw, 'accentHue');

  return {
    id,
    actorKind,
    form,
    pos,
    yawRad: clampFinite(own(raw, 'yawRad'), -1e6, 1e6, 0),
    pitchRad: clampFinite(own(raw, 'pitchRad'), -Math.PI * 0.49, Math.PI * 0.49, 0),
    velS: clampFinite(own(raw, 'velS'), -2e5, 2e5, 0),
    velU: clampFinite(own(raw, 'velU'), -2e5, 2e5, 0),
    velH: clampFinite(own(raw, 'velH'), -2e5, 2e5, 0),
    ...(rawAccentHue !== undefined ? { accentHue: clampFinite(rawAccentHue, 0, 1, 0.5) } : {}),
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
  const safeBaseHooks: RenderWorkerHooks = isPlainObject(baseHooks)
    ? (baseHooks as RenderWorkerHooks)
    : {};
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
        try {
          obs.error(err, { kind: 'render.explorer-avatars.set' });
        } catch {
          // Ignore telemetry errors.
        }
      }
    }
  };

  const onPortMessage = (ev: MessageEvent): void => {
    const data = ev?.data;
    if (!isPlainObject(data)) return;
    const msgType = own(data, 'type');

    if (msgType === 'clear') {
      const rawRingKey = own(data, 'ringKey');
      const key = typeof rawRingKey === 'string' && rawRingKey.length > 0 ? rawRingKey : undefined;
      if (!key || key === latestRingKey || key === currentRingKey) {
        latestAvatars = [];
        latestRingKey = null;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setActive') {
      const rawActive = own(data, 'active');
      if (typeof rawActive === 'boolean') {
        latestActive = rawActive;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setHideAgents') {
      const rawHide = own(data, 'hideAgents');
      if (typeof rawHide === 'boolean') {
        latestHideAgents = rawHide;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setReducedMotion') {
      const rawReduced = own(data, 'reducedMotion');
      if (typeof rawReduced === 'boolean') {
        latestReducedMotion = rawReduced;
        pushToTakers();
      }
      return;
    }

    if (msgType === 'setAvatars') {
      const rawRingKey = own(data, 'ringKey');
      if (typeof rawRingKey !== 'string' || rawRingKey.length === 0 || rawRingKey.length > 256) {
        return;
      }
      latestRingKey = rawRingKey;
      latestAvatars = sanitizeAvatarBridgeList(own(data, 'avatars'));
      const rawActive = own(data, 'active');
      const rawHide = own(data, 'hideAgents');
      const rawReduced = own(data, 'reducedMotion');
      if (typeof rawActive === 'boolean') latestActive = rawActive;
      if (typeof rawHide === 'boolean') latestHideAgents = rawHide;
      if (typeof rawReduced === 'boolean') latestReducedMotion = rawReduced;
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
    try {
      if (typeof port.addEventListener === 'function') {
        port.addEventListener('message', onPortMessage);
        port.start?.();
      } else {
        port.onmessage = onPortMessage;
      }
    } catch {
      // Ignore bind errors on torn-down ports.
    }
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      const msg = ev?.data;
      if (!isPlainObject(msg) || own(msg, '__arcwardExplorerAvatarsPort') !== true) return;
      const port = own(msg, 'port');
      if (port && typeof port === 'object') {
        bindPort(port as MessagePort);
      }
    });
  } catch {
    // Ignore scope registration errors in minimal test harnesses.
  }

  const baseOnInit = safeBaseHooks.onInit;
  const baseOnRing = safeBaseHooks.onRing;
  const baseOnPasses = safeBaseHooks.onPasses;

  return {
    ...safeBaseHooks,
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
    if (closed || !port || typeof port.postMessage !== 'function') return;
    try {
      port.postMessage(payload);
    } catch {
      // Ignore torn-down ports during teardown.
    }
  };
  return {
    send(key, avatars, opts) {
      if (typeof key !== 'string' || key.length === 0) return;
      const safeOpts = isPlainObject(opts) ? opts : undefined;
      const active = safeOpts ? own(safeOpts, 'active') : undefined;
      const hideAgents = safeOpts ? own(safeOpts, 'hideAgents') : undefined;
      const reducedMotion = safeOpts ? own(safeOpts, 'reducedMotion') : undefined;
      post({
        type: 'setAvatars',
        ringKey: key,
        avatars: Array.isArray(avatars) ? avatars : [],
        ...(typeof active === 'boolean' ? { active } : {}),
        ...(typeof hideAgents === 'boolean' ? { hideAgents } : {}),
        ...(typeof reducedMotion === 'boolean' ? { reducedMotion } : {}),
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
      post(
        typeof key === 'string' && key.length > 0
          ? { type: 'clear', ringKey: key }
          : { type: 'clear' },
      );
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
