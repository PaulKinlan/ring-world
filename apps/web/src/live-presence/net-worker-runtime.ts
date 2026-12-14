// Dedicated multiplayer Web Worker runtime (`apps/web/src/workers/net.ts`):
// Runs all multiplayer networking & remote avatar interpolation completely off the main thread:
//   1. Live-presence WebSockets (RingPresenceDO + active & border RegionShardDOs) & 44 B binary PosePacket codec
//   2. WebAvatarInterpolator + direct `net -> render` packed Float32Array Transferable / SharedArrayBuffer seqlock
//   3. Shared-world HTTP polling & JSON op-log sync (`SharedWorldSyncClient`)
//   4. Shared-edits HTTP polling, JSON parsing & optimistic delta sync (`SharedEditsClient`)
import type { RingKey } from '@arcward/core';
import { WebAvatarInterpolator } from '../avatars/interpolator.ts';
import {
  type AvatarBridgeItem,
  createExplorerAvatarsSender,
  type ExplorerAvatarsSender,
} from '../avatars/render-bridge.ts';
import { createSharedEditsClient, type SharedEditsClient } from '../shared-edits/client.ts';
import { createSharedWorldSyncClient, type SharedWorldSyncClient } from '../shared-world/client.ts';
import {
  createLivePresenceClient,
  type ExplorerAvatarsPayload,
  type LivePresenceClient,
} from './client.ts';
import type { NetWorkerInMessage, NetWorkerOutMessage } from './net-protocol.ts';
import type { WebSocketFactory } from './wire.ts';

export interface NetWorkerScopeLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: 'message', listener: (ev: MessageEvent) => void): void;
  start?(): void;
}

export interface NetWorkerRuntimeDeps {
  readonly createSocket?: WebSocketFactory;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: () => number;
  readonly nowS?: () => number;
}

interface AvatarWorkerSession {
  readonly id: number;
  readonly interpolator: WebAvatarInterpolator;
  readonly sender: ExplorerAvatarsSender;
  ringKey: RingKey | null;
  circumferenceM: number;
  visible: boolean;
  hideAgents: boolean;
  reducedMotion: boolean;
  hidden: boolean;
  lastWasEmpty: boolean;
  timer: ReturnType<typeof setInterval> | null;
}

interface VirtualEnv {
  hidden: boolean;
  online: boolean;
  readonly doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  readonly win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly nav: Pick<Navigator, 'onLine'>;
  setHidden(hidden: boolean): void;
  setOnline(online: boolean): void;
}

function createVirtualEnv(initialOnline = true): VirtualEnv {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const env: VirtualEnv = {
    hidden: false,
    online: initialOnline,
    doc: {
      get visibilityState(): DocumentVisibilityState {
        return env.hidden ? 'hidden' : 'visible';
      },
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== 'function') return;
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn as (ev: Event) => void);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== 'function') return;
        docListeners.get(type)?.delete(fn as (ev: Event) => void);
      },
    },
    win: {
      addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== 'function') return;
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn as (ev: Event) => void);
      },
      removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
        if (typeof fn !== 'function') return;
        winListeners.get(type)?.delete(fn as (ev: Event) => void);
      },
    },
    nav: {
      get onLine(): boolean {
        return env.online;
      },
    },
    setHidden(nextHidden: boolean) {
      if (env.hidden === nextHidden) return;
      env.hidden = nextHidden;
      const ev = { type: 'visibilitychange' } as Event;
      for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) {
        try {
          fn(ev);
        } catch {
          // Isolate listener errors.
        }
      }
    },
    setOnline(nextOnline: boolean) {
      if (env.online === nextOnline) return;
      env.online = nextOnline;
      const type = nextOnline ? 'online' : 'offline';
      const ev = { type } as Event;
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        try {
          fn(ev);
        } catch {
          // Isolate listener errors.
        }
      }
    },
  };
  return env;
}

function mapPresenceActorsToBridgeItems(payload: ExplorerAvatarsPayload): AvatarBridgeItem[] {
  const out = new Array<AvatarBridgeItem>(payload.actors.length);
  for (let i = 0; i < payload.actors.length; i++) {
    const a = payload.actors[i];
    if (!a) continue;
    out[i] = {
      id: `${a.actorKind}:${a.entityId}`,
      actorKind: a.actorKind,
      form: a.mode === 'flycycle' || a.mode === 'ship' ? a.mode : 'explorer',
      pos: a.pos,
      yawRad: a.yaw,
      pitchRad: a.pitch,
      velS: a.vx,
      velU: a.vy,
      velH: a.vz,
    };
  }
  return out;
}

/**
 * Starts the dedicated multiplayer `net` Web Worker message loop on `scope` (defaults to `self`).
 * Returns a `dispose()` cleanup handle for deterministic unit tests over `MessageChannel`.
 */
export function startNetWorker(
  scope: NetWorkerScopeLike = self as unknown as NetWorkerScopeLike,
  deps: NetWorkerRuntimeDeps = {},
): () => void {
  const nowMs = typeof deps.nowMs === 'function' ? deps.nowMs : () => Date.now();
  const nowS = typeof deps.nowS === 'function' ? deps.nowS : () => nowMs() / 1000;

  const lpClients = new Map<number, LivePresenceClient>();
  const avSessions = new Map<number, AvatarWorkerSession>();
  const swClients = new Map<number, { client: SharedWorldSyncClient; env: VirtualEnv }>();
  const seClients = new Map<number, { client: SharedEditsClient; env: VirtualEnv }>();
  let disposed = false;

  const post = (msg: NetWorkerOutMessage): void => {
    if (disposed) return;
    try {
      scope.postMessage(msg);
    } catch {
      // Ignore post errors during shutdown.
    }
  };

  const emitAvStatus = (session: AvatarWorkerSession, renderedCount: number): void => {
    post({
      type: 'av:status',
      id: session.id,
      visible: session.visible,
      hideAgents: session.hideAgents,
      trackedCount: session.interpolator.size,
      renderedCount,
      transportMode: session.sender.transportMode ?? 'transferable',
    });
  };

  const flushAvSession = (session: AvatarWorkerSession, tS?: number): void => {
    if (disposed || !session.ringKey || session.circumferenceM <= 0) return;
    const t = typeof tS === 'number' && Number.isFinite(tS) ? tS : nowS();
    const sampled = session.interpolator.sample(
      t,
      { circumferenceM: session.circumferenceM },
      { hideAgents: session.hideAgents },
    );
    if (sampled.length === 0) {
      if (!session.lastWasEmpty) {
        session.lastWasEmpty = true;
        session.sender.clear(session.ringKey);
        emitAvStatus(session, 0);
      }
      return;
    }
    session.lastWasEmpty = false;
    session.sender.send(session.ringKey, sampled, {
      active: session.visible,
      hideAgents: session.hideAgents,
      reducedMotion: session.reducedMotion,
    });
    emitAvStatus(session, sampled.length);
  };

  const feedLivePresenceDirectlyToAvatars = (payload: ExplorerAvatarsPayload): boolean => {
    if (avSessions.size === 0) return false;
    let fedAny = false;
    const t = nowS();
    const bridgeItems = payload.actors.length > 0 ? mapPresenceActorsToBridgeItems(payload) : null;
    for (const session of avSessions.values()) {
      if (session.ringKey !== payload.ringKey) continue;
      fedAny = true;
      if (payload.hideAgents !== session.hideAgents) {
        session.hideAgents = payload.hideAgents;
        session.sender.setHideAgents(session.hideAgents);
      }
      if (!bridgeItems || bridgeItems.length === 0) {
        session.interpolator.clear();
        session.lastWasEmpty = true;
        session.sender.clear(session.ringKey);
        emitAvStatus(session, 0);
      } else {
        session.interpolator.ingest(bridgeItems, t, { circumferenceM: session.circumferenceM });
        flushAvSession(session, t);
      }
    }
    return fedAny;
  };

  const stopAvSession = (id: number): void => {
    const session = avSessions.get(id);
    if (!session) return;
    avSessions.delete(id);
    if (session.timer !== null) {
      clearInterval(session.timer);
      session.timer = null;
    }
    session.interpolator.clear();
    try {
      session.sender.clear(session.ringKey ?? undefined);
      session.sender.close();
    } catch {
      // Ignore already-closed ports.
    }
  };

  const collectSwCursors = (_client: SharedWorldSyncClient): (readonly [string, number])[] => [];

  const onMessage = (ev: MessageEvent): void => {
    if (disposed) return;
    const raw = ev?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const msg = raw as NetWorkerInMessage;

    switch (msg.type) {
      // ─── Live Presence ─────────────────────────────────────────────────────
      case 'lp:init': {
        lpClients.get(msg.id)?.stop();
        const client = createLivePresenceClient({
          ...msg.config,
          useWorker: false,
          ...(deps.createSocket ? { createSocket: deps.createSocket } : {}),
          ...(deps.nowMs ? { nowMs: deps.nowMs } : {}),
          onAvatarsChange: (payload) => {
            const fedDirectToRender = feedLivePresenceDirectlyToAvatars(payload);
            post({
              type: 'lp:actors',
              id: msg.id,
              ringKey: payload.ringKey,
              hideAgents: payload.hideAgents,
              actors: payload.actors,
              fedDirectToRender,
            });
          },
          onStatusChange: (status) => post({ type: 'lp:status', id: msg.id, status }),
          onShardEvent: (event) => post({ type: 'lp:shard', id: msg.id, event }),
          onSocketError: (rec) => post({ type: 'lp:wsError', id: msg.id, ...rec }),
        });
        lpClients.set(msg.id, client);
        post({ type: 'lp:status', id: msg.id, status: client.status() });
        break;
      }
      case 'lp:tick': {
        lpClients.get(msg.id)?.tick(msg.sample);
        break;
      }
      case 'lp:setVisibility': {
        lpClients.get(msg.id)?.setVisibility(msg.visibility);
        break;
      }
      case 'lp:setHideAgents': {
        lpClients.get(msg.id)?.setHideAgents(msg.hide);
        break;
      }
      case 'lp:setRing': {
        lpClients.get(msg.id)?.setRing(msg.ringKey, msg.circumferenceM);
        break;
      }
      case 'lp:wakeup': {
        lpClients.get(msg.id)?.handleWakeup();
        break;
      }
      case 'lp:offline': {
        lpClients.get(msg.id)?.handleOffline();
        break;
      }
      case 'lp:stop': {
        const c = lpClients.get(msg.id);
        if (c) {
          lpClients.delete(msg.id);
          c.stop();
        }
        break;
      }

      // ─── Avatars (Direct net -> render packed Float32Array / SAB) ──────────
      case 'av:attach': {
        stopAvSession(msg.id);
        const sender = createExplorerAvatarsSender(msg.port, { useSab: msg.useSab });
        const tickMs = Math.max(30, Math.min(3_600_000, Math.floor(msg.tickMs || 60)));
        const session: AvatarWorkerSession = {
          id: msg.id,
          interpolator: new WebAvatarInterpolator(),
          sender,
          ringKey: msg.ringKey,
          circumferenceM: msg.circumferenceM,
          visible: msg.visible,
          hideAgents: msg.hideAgents,
          reducedMotion: msg.reducedMotion,
          hidden: false,
          lastWasEmpty: true,
          timer: null,
        };
        session.timer = setInterval(() => {
          if (disposed || session.hidden) return;
          if (session.interpolator.size > 0) flushAvSession(session);
        }, tickMs);
        avSessions.set(msg.id, session);
        // Seed immediately if any active live-presence session already holds actors on this ring.
        for (const lp of lpClients.values()) {
          const st = lp.status();
          const actors = lp.actors();
          if (st.ringKey === msg.ringKey && actors.length > 0) {
            feedLivePresenceDirectlyToAvatars({
              ringKey: st.ringKey,
              hideAgents: st.hideAgents,
              actors,
            });
          }
        }
        emitAvStatus(session, 0);
        break;
      }
      case 'av:setRing': {
        const session = avSessions.get(msg.id);
        if (!session) break;
        session.ringKey = msg.ringKey;
        session.circumferenceM = msg.circumferenceM;
        session.interpolator.clear();
        session.lastWasEmpty = true;
        session.sender.clear();
        emitAvStatus(session, 0);
        break;
      }
      case 'av:setState': {
        const session = avSessions.get(msg.id);
        if (!session) break;
        if (typeof msg.visible === 'boolean') {
          session.visible = msg.visible;
          session.sender.setActive(session.visible);
        }
        if (typeof msg.hideAgents === 'boolean') {
          session.hideAgents = msg.hideAgents;
          session.sender.setHideAgents(session.hideAgents);
        }
        if (typeof msg.reducedMotion === 'boolean') {
          session.reducedMotion = msg.reducedMotion;
          session.sender.setReducedMotion(session.reducedMotion);
        }
        flushAvSession(session);
        break;
      }
      case 'av:ingest': {
        const session = avSessions.get(msg.id);
        if (!session || session.circumferenceM <= 0) break;
        const t = typeof msg.nowS === 'number' && Number.isFinite(msg.nowS) ? msg.nowS : nowS();
        session.interpolator.ingest(msg.avatars, t, { circumferenceM: session.circumferenceM });
        flushAvSession(session, t);
        break;
      }
      case 'av:flush': {
        const session = avSessions.get(msg.id);
        if (session) flushAvSession(session, msg.nowS);
        break;
      }
      case 'av:clear': {
        const session = avSessions.get(msg.id);
        if (!session) break;
        session.interpolator.clear();
        session.lastWasEmpty = true;
        session.sender.clear(session.ringKey ?? undefined);
        emitAvStatus(session, 0);
        break;
      }
      case 'av:visibility': {
        const session = avSessions.get(msg.id);
        if (!session) break;
        session.hidden = msg.hidden;
        if (!session.hidden && session.interpolator.size > 0) flushAvSession(session);
        break;
      }
      case 'av:detach': {
        stopAvSession(msg.id);
        break;
      }

      // ─── Shared World HTTP Sync ────────────────────────────────────────────
      case 'sw:init': {
        const prev = swClients.get(msg.id);
        if (prev) prev.client.stop();
        const env = createVirtualEnv(msg.config.online ?? true);
        const client = createSharedWorldSyncClient({
          ...msg.config,
          useWorker: false,
          doc: env.doc,
          win: env.win,
          nav: env.nav,
          ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
          ...(deps.nowMs ? { now: deps.nowMs } : {}),
          onOpAck: (ack) => {
            post({
              type: 'sw:ack',
              id: msg.id,
              ringKey: ack.ringKey,
              op: ack.op,
              duplicate: ack.duplicate,
            });
          },
          onOpRejected: (rej) => {
            post({
              type: 'sw:rejected',
              id: msg.id,
              op: rej.op,
              status: rej.status,
              reason: rej.reason,
              kind: rej.kind,
            });
          },
          onRegionHandoff: (event) => {
            post({ type: 'sw:handoff', id: msg.id, event });
          },
          onStatusChange: (status) => {
            post({
              type: 'sw:status',
              id: msg.id,
              status,
              cursors: collectSwCursors(client),
            });
          },
        });
        client.onRemoteOp((op) => {
          post({ type: 'sw:op', id: msg.id, op });
        });
        swClients.set(msg.id, { client, env });
        post({
          type: 'sw:status',
          id: msg.id,
          status: client.status(),
          cursors: collectSwCursors(client),
        });
        break;
      }
      case 'sw:start': {
        swClients.get(msg.id)?.client.start();
        break;
      }
      case 'sw:stop': {
        const entry = swClients.get(msg.id);
        if (entry) {
          swClients.delete(msg.id);
          entry.client.stop();
        }
        break;
      }
      case 'sw:setRing': {
        swClients
          .get(msg.id)
          ?.client.setRing(msg.ringKey, msg.circumferenceM, msg.sharedMode, msg.meta);
        break;
      }
      case 'sw:setPosition': {
        swClients.get(msg.id)?.client.setPosition(msg.pos);
        break;
      }
      case 'sw:setHideAgents': {
        swClients.get(msg.id)?.client.setHideAgents(msg.hide);
        break;
      }
      case 'sw:enqueueOp': {
        swClients.get(msg.id)?.client.enqueueOp(msg.op);
        break;
      }
      case 'sw:syncNow': {
        const entry = swClients.get(msg.id);
        if (!entry) {
          post({ type: 'sw:reply', id: msg.id, reqId: msg.reqId, result: { sent: 0, applied: 0 } });
          break;
        }
        if (msg.pos) entry.client.setPosition(msg.pos);
        void entry.client.syncNow().then((result) => {
          post({ type: 'sw:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'sw:flushQueue': {
        const entry = swClients.get(msg.id);
        if (!entry) {
          post({
            type: 'sw:reply',
            id: msg.id,
            reqId: msg.reqId,
            result: { sent: 0, failed: 0, remaining: 0 },
          });
          break;
        }
        void entry.client.flushQueue().then((result) => {
          post({ type: 'sw:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'sw:pullRegion': {
        const entry = swClients.get(msg.id);
        if (!entry) {
          post({
            type: 'sw:reply',
            id: msg.id,
            reqId: msg.reqId,
            result: { applied: 0, nextSeq: 0 },
          });
          break;
        }
        void entry.client.pullRegion(msg.rs, msg.ru, msg.kindFilter).then((result) => {
          post({ type: 'sw:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'sw:visibility': {
        swClients.get(msg.id)?.env.setHidden(msg.hidden);
        break;
      }
      case 'sw:online': {
        swClients.get(msg.id)?.env.setOnline(msg.online);
        break;
      }

      // ─── Shared Edits HTTP Sync ────────────────────────────────────────────
      case 'se:init': {
        const prev = seClients.get(msg.id);
        if (prev) prev.client.stop();
        const env = createVirtualEnv(msg.config.online ?? true);
        const client = createSharedEditsClient({
          ...msg.config,
          useWorker: false,
          doc: env.doc,
          win: env.win,
          nav: env.nav,
          ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
          ...(deps.nowMs ? { now: deps.nowMs } : {}),
          onStatusChange: (status) => {
            post({
              type: 'se:status',
              id: msg.id,
              status,
              activeOps: client.activeOps(),
            });
          },
          onDelta: (detail) => {
            post({
              type: 'se:delta',
              id: msg.id,
              detail,
              activeOps: client.activeOps(),
            });
          },
        });
        seClients.set(msg.id, { client, env });
        post({
          type: 'se:status',
          id: msg.id,
          status: client.status(),
          activeOps: client.activeOps(),
        });
        break;
      }
      case 'se:start':
        seClients.get(msg.id)?.client.start();
        break;
      case 'se:stop': {
        const entry = seClients.get(msg.id);
        if (entry) {
          seClients.delete(msg.id);
          entry.client.stop();
        }
        break;
      }
      case 'se:setRing':
        seClients
          .get(msg.id)
          ?.client.setRing(
            msg.ringKey,
            msg.circumferenceM,
            msg.sharedMode,
            msg.meta,
            msg.ringSpecHeader,
          );
        break;
      case 'se:setPosition':
        seClients.get(msg.id)?.client.setPosition(msg.pos);
        break;
      case 'se:setHideAgents':
        seClients.get(msg.id)?.client.setHideAgents(msg.hide);
        break;
      case 'se:submitOp':
        seClients.get(msg.id)?.client.submitEdit({
          ...msg.input,
          clientOpId: msg.clientOpId,
        });
        break;
      case 'se:undoLast':
        if (msg.pendingOnly) seClients.get(msg.id)?.client.undoPendingLocalOp();
        else seClients.get(msg.id)?.client.undoLastLocalOp();
        break;
      case 'se:rollbackAuthor': {
        const entry = seClients.get(msg.id);
        if (!entry) {
          post({
            type: 'se:reply',
            id: msg.id,
            reqId: msg.reqId,
            result: { removedLocal: 0, serverSynced: false },
          });
          break;
        }
        void entry.client.rollbackAuthorEdits(msg.authorId).then((result) => {
          post({ type: 'se:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'se:syncNow': {
        const entry = seClients.get(msg.id);
        if (!entry) {
          post({
            type: 'se:reply',
            id: msg.id,
            reqId: msg.reqId,
            result: { sent: 0, applied: 0, rolledBack: 0 },
          });
          break;
        }
        if (msg.pos) entry.client.setPosition(msg.pos);
        void entry.client.syncNow().then((result) => {
          post({ type: 'se:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'se:flushQueue': {
        const entry = seClients.get(msg.id);
        if (!entry) {
          post({
            type: 'se:reply',
            id: msg.id,
            reqId: msg.reqId,
            result: { sent: 0, rolledBack: 0, retried: 0, remaining: 0 },
          });
          break;
        }
        void entry.client.flushQueue().then((result) => {
          post({ type: 'se:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'se:pullChunk': {
        const entry = seClients.get(msg.id);
        if (!entry) {
          post({
            type: 'se:reply',
            id: msg.id,
            reqId: msg.reqId,
            result: { applied: 0, nextSeq: 0 },
          });
          break;
        }
        void entry.client.pullChunk(msg.coord).then((result) => {
          post({ type: 'se:reply', id: msg.id, reqId: msg.reqId, result });
        });
        break;
      }
      case 'se:visibility':
        seClients.get(msg.id)?.env.setHidden(msg.hidden);
        break;
      case 'se:online':
        seClients.get(msg.id)?.env.setOnline(msg.online);
        break;
    }
  };

  scope.addEventListener('message', onMessage);
  scope.start?.();

  return () => {
    if (disposed) return;
    disposed = true;
    try {
      scope.removeEventListener?.('message', onMessage);
    } catch {
      // Ignore teardown errors.
    }
    for (const c of lpClients.values()) c.stop();
    lpClients.clear();
    for (const id of [...avSessions.keys()]) stopAvSession(id);
    for (const e of swClients.values()) e.client.stop();
    swClients.clear();
    for (const e of seClients.values()) e.client.stop();
    seClients.clear();
  };
}
