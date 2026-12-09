// Phase-2 `RegionShardDO`: Level-5 (`2,048 m`) Hibernating-WebSocket live presence shard
// (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
//
// Features:
//   - Cloudflare WebSocket Hibernation API (`acceptWebSocket`, `serializeAttachment`,
//     `deserializeAttachment`, `webSocketMessage`, `webSocketClose`, `webSocketError`).
//   - Exact 44-byte binary pose broadcast enforcing socket-authenticated `actorKind` (anti-spoof).
//   - MP3 3-tier interest management (`16` nearest @ `10 Hz`, `17..32` @ `2 Hz`, `>32` @ `0.5 Hz`).
//   - Per-client `hideAgents` human-sovereignty filter (live toggleable via JSON control message).
//   - Read-only neighbor-region subscriptions (rejects pose writes on read-only sockets).
//   - Velocity-envelope anti-cheat clamp (`clampPoseVelocityEnvelope`).
//   - Per-actor sliding 1-second rate buckets (`<= 20/s` ok, `21..40/s` warn+drop, `> 40/s` kick `1008`).
import { json, methodNotAllowed } from '../lib/body.ts';
import {
  clampPoseVelocityEnvelope,
  decodePosePacket,
  encodePosePacket,
  type InterestPeerCandidate,
  type PosePacket,
  selectInterestTiers,
} from './codec.ts';
import {
  type DoStateLike,
  type DoWebSocketLike,
  MAX_SHARD_ACTORS,
  MAX_SHARD_TEXT_BYTES,
  type PresenceActorKind,
  regionShardDoId,
  SHARD_RATE_KICK_PER_SEC,
  SHARD_RATE_WARN_PER_SEC,
  validatePresenceAuthor,
} from './types.ts';

export { regionShardDoId };

/** Serializable per-WebSocket session state persisted across DO hibernation. */
export interface ShardSocketAttachment {
  readonly entityId: number;
  readonly authorId: string;
  readonly actorKind: PresenceActorKind;
  readonly readOnly: boolean;
  hideAgents: boolean;
}

interface ActorRuntimeState {
  pose: PosePacket | null;
  lastPoseAtMs: number;
  /** Sliding 1-second message timestamps for exact `20/s` warn & `>40/s` kick enforcement. */
  msgTimestampsMs: number[];
  /** Per-target-entity last broadcast timestamp for MP3 interest cadence gating. */
  lastSentBySender: Map<number, number>;
}

export interface RegionShardDoOptions {
  readonly now?: () => number;
  /** Optional custom WebSocket pair factory for Node tests (defaults to `workerd` `WebSocketPair`). */
  readonly createSocketPair?: () => { client: unknown; server: DoWebSocketLike };
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

function isValidAttachment(raw: unknown): raw is ShardSocketAttachment {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const a = raw as Record<string, unknown>;
  return (
    typeof a.entityId === 'number' &&
    Number.isSafeInteger(a.entityId) &&
    a.entityId >= 1 &&
    a.entityId <= 0xffff &&
    typeof a.authorId === 'string' &&
    (a.actorKind === 'human' || a.actorKind === 'agent') &&
    typeof a.readOnly === 'boolean' &&
    typeof a.hideAgents === 'boolean'
  );
}

function safeSend(ws: DoWebSocketLike, payload: string | Uint8Array): void {
  try {
    ws.send(payload);
  } catch {
    // Isolate closed/broken socket send errors.
  }
}

/**
 * Durable Object owning one seam-free Level-5 (`2,048 m × 2,048 m`) shared-world shard
 * (`id = v1:<ringKey>:<wrappedRs>:<ru>`).
 */
export class RegionShardDO {
  readonly #state: DoStateLike;
  readonly #now: () => number;
  readonly #createSocketPair?: () => { client: unknown; server: DoWebSocketLike };

  #nextEntityId = 1;
  readonly #actors = new Map<number, ActorRuntimeState>();

  constructor(state: DoStateLike, opts: RegionShardDoOptions = {}) {
    this.#state = state;
    this.#now = opts.now ?? (() => Date.now());
    if (opts.createSocketPair) this.#createSocketPair = opts.createSocketPair;
  }

  /** Allocates the next unused `u16` entityId across currently attached sockets. */
  #allocateEntityId(): number | null {
    const used = new Set<number>();
    for (const ws of this.#state.getWebSockets()) {
      const att = this.#readAttachment(ws);
      if (att) used.add(att.entityId);
    }
    if (used.size >= MAX_SHARD_ACTORS) return null;
    for (let tries = 0; tries < 0xffff; tries++) {
      const candidate = this.#nextEntityId;
      this.#nextEntityId = candidate >= 0xffff ? 1 : candidate + 1;
      if (!used.has(candidate)) return candidate;
    }
    return null;
  }

  #readAttachment(ws: DoWebSocketLike): ShardSocketAttachment | null {
    try {
      const raw = ws.deserializeAttachment();
      return isValidAttachment(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  #actorState(entityId: number): ActorRuntimeState {
    let st = this.#actors.get(entityId);
    if (!st) {
      st = { pose: null, lastPoseAtMs: 0, msgTimestampsMs: [], lastSentBySender: new Map() };
      this.#actors.set(entityId, st);
    }
    return st;
  }

  /**
   * Handles HTTP upgrade (`Upgrade: websocket`) or `GET /status` diagnostic snapshot.
   * For Node unit tests without `WebSocketPair`, inject `opts.createSocketPair` or use `attachSocket()`.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/status') {
      if (request.method !== 'GET') return methodNotAllowed('GET');
      return noStoreJson(this.getStatus());
    }

    const upgrade = (request.headers.get('upgrade') ?? '').toLowerCase();
    if (upgrade !== 'websocket') {
      return noStoreJson({ error: 'expected WebSocket upgrade or /status' }, 426);
    }

    const author = validatePresenceAuthor(
      request.headers.get('x-arcward-author-id') ?? url.searchParams.get('authorId'),
      request.headers.get('x-arcward-actor-kind') ?? url.searchParams.get('actorKind') ?? 'human',
    );
    if (!author) {
      return noStoreJson(
        { error: 'invalid authorId or actorKind (agents must use agent:<provider>:<slug>)' },
        400,
      );
    }
    const hideAgents = url.searchParams.get('hideAgents') === '1';
    const readOnly = url.searchParams.get('readOnly') === '1';

    let client: unknown;
    let server: DoWebSocketLike;
    if (this.#createSocketPair) {
      const pair = this.#createSocketPair();
      client = pair.client;
      server = pair.server;
    } else {
      const PairCtor = (
        globalThis as unknown as { WebSocketPair?: new () => Record<number, unknown> }
      ).WebSocketPair;
      if (typeof PairCtor !== 'function') {
        return noStoreJson({ error: 'WebSocketPair unavailable in this runtime' }, 501);
      }
      const pair = new PairCtor();
      client = pair[0];
      server = pair[1] as DoWebSocketLike;
    }

    const attachment = this.attachSocket(server, {
      authorId: author.authorId,
      actorKind: author.actorKind,
      hideAgents,
      readOnly,
    });
    if (!attachment) {
      server.close(1013, 'shard capacity reached');
      return noStoreJson({ error: 'shard capacity reached' }, 503);
    }

    const ResInit = { status: 101, webSocket: client } as ResponseInit & { webSocket: unknown };
    return new Response(null, ResInit);
  }

  /** Registers a server WebSocket with hibernatable attachment metadata and sends welcome packet. */
  attachSocket(
    ws: DoWebSocketLike,
    opts: {
      readonly authorId: string;
      readonly actorKind: PresenceActorKind;
      readonly hideAgents?: boolean;
      readonly readOnly?: boolean;
    },
  ): ShardSocketAttachment | null {
    const entityId = this.#allocateEntityId();
    if (entityId === null) return null;
    const attachment: ShardSocketAttachment = {
      entityId,
      authorId: opts.authorId,
      actorKind: opts.actorKind,
      readOnly: Boolean(opts.readOnly),
      hideAgents: Boolean(opts.hideAgents),
    };
    this.#state.acceptWebSocket(ws, [opts.actorKind]);
    ws.serializeAttachment(attachment);
    this.#actorState(entityId);
    safeSend(
      ws,
      JSON.stringify({
        type: 'welcome',
        entityId,
        actorKind: attachment.actorKind,
        readOnly: attachment.readOnly,
        hideAgents: attachment.hideAgents,
      }),
    );
    return attachment;
  }

  /** Returns live shard occupancy snapshot (hibernation-safe via `getWebSockets()`). */
  getStatus(): {
    connected: number;
    humans: number;
    agents: number;
    readOnlySubscribers: number;
  } {
    let connected = 0;
    let humans = 0;
    let agents = 0;
    let readOnlySubscribers = 0;
    for (const ws of this.#state.getWebSockets()) {
      const att = this.#readAttachment(ws);
      if (!att) continue;
      connected += 1;
      if (att.readOnly) readOnlySubscribers += 1;
      if (att.actorKind === 'agent') agents += 1;
      else humans += 1;
    }
    return { connected, humans, agents, readOnlySubscribers };
  }

  /** Cloudflare Hibernation API message handler for binary 44-byte poses and JSON controls. */
  webSocketMessage(ws: DoWebSocketLike, message: string | ArrayBuffer | Uint8Array): void {
    const att = this.#readAttachment(ws);
    if (!att) {
      ws.close(1008, 'missing session attachment');
      return;
    }

    const nowMs = this.#now();
    const senderState = this.#actorState(att.entityId);
    const rateDecision = this.#recordAndCheckRate(senderState, nowMs);
    if (rateDecision === 'kick') {
      safeSend(
        ws,
        JSON.stringify({
          type: 'error',
          code: 'rate_limit_kicked',
          message: `exceeded ${SHARD_RATE_KICK_PER_SEC} msgs/s`,
        }),
      );
      ws.close(1008, 'rate limit exceeded');
      this.#cleanupActor(att.entityId, ws);
      return;
    }
    if (rateDecision === 'warn') {
      safeSend(
        ws,
        JSON.stringify({
          type: 'warn',
          code: 'rate_limit',
          message: `throttled above ${SHARD_RATE_WARN_PER_SEC} msgs/s`,
        }),
      );
      return;
    }

    if (typeof message === 'string') {
      this.#handleTextControl(ws, att, message);
      return;
    }

    // Binary 44-byte pose frame.
    if (att.readOnly) {
      safeSend(
        ws,
        JSON.stringify({
          type: 'warn',
          code: 'read_only',
          message: 'read-only neighbor subscription cannot publish pose frames',
        }),
      );
      return;
    }

    const decoded = decodePosePacket(message);
    if (!decoded) {
      safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_pose' }));
      return;
    }

    // Authoritative overwrite of `entityId` and `actorKind` prevents spoofing.
    const stamped: PosePacket = {
      ...decoded,
      entityId: att.entityId,
      actorKind: att.actorKind,
    };
    const dtS = senderState.lastPoseAtMs > 0 ? (nowMs - senderState.lastPoseAtMs) / 1000 : 0.1;
    const { packet: clampedPose, clamped } = clampPoseVelocityEnvelope(
      senderState.pose,
      stamped,
      dtS,
    );
    senderState.pose = clampedPose;
    senderState.lastPoseAtMs = nowMs;

    if (clamped) {
      safeSend(
        ws,
        JSON.stringify({
          type: 'warn',
          code: 'velocity_clamped',
          entityId: att.entityId,
        }),
      );
    }

    const encoded = encodePosePacket(clampedPose);
    this.#broadcastPose(att, encoded, nowMs);
  }

  /** Cloudflare Hibernation API close handler. */
  webSocketClose(ws: DoWebSocketLike): void {
    const att = this.#readAttachment(ws);
    if (!att) return;
    this.#cleanupActor(att.entityId, ws);
  }

  /** Cloudflare Hibernation API error handler. */
  webSocketError(ws: DoWebSocketLike): void {
    this.webSocketClose(ws);
  }

  #recordAndCheckRate(state: ActorRuntimeState, nowMs: number): 'ok' | 'warn' | 'kick' {
    const cutoff = nowMs - 1_000;
    const list = state.msgTimestampsMs;
    while (list.length > 0 && (list[0] ?? 0) <= cutoff) {
      list.shift();
    }
    list.push(nowMs);
    if (list.length > SHARD_RATE_KICK_PER_SEC) return 'kick';
    if (list.length > SHARD_RATE_WARN_PER_SEC) return 'warn';
    return 'ok';
  }

  #handleTextControl(ws: DoWebSocketLike, att: ShardSocketAttachment, raw: string): void {
    if (raw.length > MAX_SHARD_TEXT_BYTES) {
      safeSend(ws, JSON.stringify({ type: 'warn', code: 'frame_too_large' }));
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_json' }));
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const msg = parsed as Record<string, unknown>;

    if (msg.type === 'ping') {
      safeSend(
        ws,
        JSON.stringify({
          type: 'pong',
          ts: typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : this.#now(),
        }),
      );
      return;
    }

    if (msg.type === 'set_hide_agents' && typeof msg.hideAgents === 'boolean') {
      att.hideAgents = msg.hideAgents;
      ws.serializeAttachment(att);
      safeSend(ws, JSON.stringify({ type: 'hide_agents_ack', hideAgents: att.hideAgents }));
    }
  }

  #broadcastPose(senderAtt: ShardSocketAttachment, encoded: Uint8Array, nowMs: number): void {
    const sockets = this.#state.getWebSockets();
    const activePeers: {
      ws: DoWebSocketLike;
      att: ShardSocketAttachment;
      pose: PosePacket | null;
    }[] = [];
    for (const peerWs of sockets) {
      const peerAtt = this.#readAttachment(peerWs);
      if (!peerAtt) continue;
      activePeers.push({
        ws: peerWs,
        att: peerAtt,
        pose: this.#actors.get(peerAtt.entityId)?.pose ?? null,
      });
    }

    for (const recipient of activePeers) {
      if (recipient.att.entityId === senderAtt.entityId) continue;
      // Human sovereignty: hideAgents clients receive zero 'agent' pose packets.
      if (recipient.att.hideAgents && senderAtt.actorKind === 'agent') continue;

      // Compute MP3 interest tier for sender relative to this recipient.
      const candidates: InterestPeerCandidate[] = [];
      for (const other of activePeers) {
        if (other.att.entityId === recipient.att.entityId) continue;
        if (!other.pose) continue;
        const distM = recipient.pose
          ? Math.hypot(
              other.pose.sRegionM - recipient.pose.sRegionM,
              other.pose.uRegionM - recipient.pose.uRegionM,
              other.pose.h - recipient.pose.h,
            )
          : 0;
        candidates.push({
          entityId: other.att.entityId,
          actorKind: other.att.actorKind,
          distM,
        });
      }
      const tiers = selectInterestTiers(candidates, recipient.att.hideAgents);
      const selection = tiers.get(senderAtt.entityId);
      if (!selection) continue;

      const recipState = this.#actorState(recipient.att.entityId);
      const lastSent = recipState.lastSentBySender.get(senderAtt.entityId);
      if (lastSent !== undefined && nowMs - lastSent < selection.minIntervalMs) {
        continue;
      }
      recipState.lastSentBySender.set(senderAtt.entityId, nowMs);
      safeSend(recipient.ws, encoded);
    }
  }

  #cleanupActor(entityId: number, closingWs: DoWebSocketLike): void {
    this.#actors.delete(entityId);
    for (const st of this.#actors.values()) {
      st.lastSentBySender.delete(entityId);
    }
    const leftMsg = JSON.stringify({ type: 'peer_left', entityId });
    for (const ws of this.#state.getWebSockets()) {
      if (ws === closingWs) continue;
      safeSend(ws, leftMsg);
    }
  }
}
