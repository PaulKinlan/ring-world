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
import type { Env } from '../env.ts';
import { readLimited, TooLarge } from '../lib/body.ts';
import { REGION_CHANGE_PATH, type RegionChange, type RegionStore } from '../lib/region-notify.ts';
import {
  createSidekickSharedShardEndpoint,
  INTERNAL_AGENT_EDIT_PATH,
  type SidekickSharedEndpointOptions,
} from '../sidekick-do/shared/public.ts';
import {
  HEADLESS_AGENT_MAX_BODY_BYTES,
  HEADLESS_AGENT_MIN_INTERVAL_MS,
  HEADLESS_AGENT_TTL_MS,
  INTERNAL_AGENT_LEAVE_PATH,
  INTERNAL_AGENT_POSE_PATH,
  type PushAgentPoseResult,
  validateHeadlessAgentPoseInput,
} from './agent-bridge.ts';
import {
  clampPoseVelocityEnvelope,
  decodePosePacket,
  encodePosePacket,
  type InterestPeerCandidate,
  POSE_PACKET_VERSION,
  type PosePacket,
  selectInterestTiers,
} from './codec.ts';
import {
  isValidAttachment,
  isValidEntityId,
  isValidPersistedVirtualAgent,
  noStoreJson,
  noStoreMethodNotAllowed,
  parseBoolParam,
  type ShardSocketAttachment,
  safeClose,
  safeSend,
  utf8ByteLength,
  type VirtualAgentSession,
} from './shard-helpers.ts';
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
  validateTrustedAgentAuthor,
} from './types.ts';

export { regionShardDoId, type ShardSocketAttachment };

interface ActorRuntimeState {
  pose: PosePacket | null;
  lastPoseAtMs: number;
  /** Sliding 1-second message timestamps for exact `20/s` warn & `>40/s` kick enforcement. */
  msgTimestampsMs: number[];
  /** Per-target-entity last broadcast timestamp for MP3 interest cadence gating. */
  lastSentBySender: Map<number, number>;
}

export interface RegionShardDoOptions
  extends Partial<
    Pick<
      SidekickSharedEndpointOptions,
      'protectedZones' | 'burstLimiter' | 'hourlyLimiter' | 'compactionThreshold'
    >
  > {
  readonly now?: () => number;
  /** Optional custom WebSocket pair factory for Node tests (defaults to `workerd` `WebSocketPair`). */
  readonly createSocketPair?: () => { client: unknown; server: DoWebSocketLike };
  readonly env?: Partial<Env>;
  readonly sharedEditDb?: D1Database;
}

const VIRTUAL_AGENTS_STORAGE_KEY = 'presence:virtualAgents:v1';

interface PersistedVirtualAgentsSnapshot {
  readonly v: 1;
  readonly nextEntityId: number;
  readonly agents: readonly VirtualAgentSession[];
}

type OptionalAlarmDeleteStorage = NonNullable<DoStateLike['storage']> & {
  deleteAlarm?: () => Promise<void>;
};

type OptionalBlockConcurrencyState = DoStateLike & {
  blockConcurrencyWhile?: <T>(callback: () => Promise<T>) => Promise<T>;
};

/**
 * Durable Object owning one seam-free Level-5 (`2,048 m × 2,048 m`) shared-world shard
 * (`id = v1:<ringKey>:<wrappedRs>:<ru>`).
 */
export class RegionShardDO {
  readonly #state: DoStateLike;
  readonly #now: () => number;
  readonly #createSocketPair?: () => { client: unknown; server: DoWebSocketLike };
  readonly #sharedEditEndpoint?: ReturnType<typeof createSidekickSharedShardEndpoint>;

  #nextEntityId = 1;
  readonly #actors = new Map<number, ActorRuntimeState>();
  readonly #virtualAgents = new Map<string, VirtualAgentSession>();
  #hydrated = false;
  #hydratingPromise: Promise<void> | null = null;
  #dirtyWhileUnhydrated = false;
  readonly #removedWhileUnhydrated = new Set<string>();
  #persistChain: Promise<void> = Promise.resolve();
  #alarmArmed = false;
  #nextNoticeMs = 0;
  #pendingNotice?: Promise<void>;
  readonly #changes = new Map<RegionStore, number>();
  readonly #humanChanges = new Map<RegionStore, number>();

  constructor(state: DoStateLike, opts: RegionShardDoOptions | Env = {}) {
    const safeOpts =
      opts && typeof opts === 'object' && !Array.isArray(opts)
        ? (opts as Partial<RegionShardDoOptions>)
        : {};
    this.#state = state;
    this.#now = typeof safeOpts.now === 'function' ? safeOpts.now : () => Date.now();
    if (typeof safeOpts.createSocketPair === 'function') {
      this.#createSocketPair = safeOpts.createSocketPair;
    }
    const envObj =
      'OBS_DB' in safeOpts || 'WORLD_DB' in safeOpts || 'ENV' in safeOpts
        ? (safeOpts as Partial<Env>)
        : safeOpts.env;
    const sharedDb = safeOpts.sharedEditDb ?? envObj?.WORLD_DB ?? envObj?.OBS_DB;
    if (sharedDb && typeof sharedDb.prepare === 'function') {
      this.#sharedEditEndpoint = createSidekickSharedShardEndpoint({
        db: sharedDb,
        state: this.#state,
        now: this.#now,
        protectedZones: safeOpts.protectedZones,
        burstLimiter: safeOpts.burstLimiter,
        hourlyLimiter: safeOpts.hourlyLimiter,
        compactionThreshold: safeOpts.compactionThreshold,
        identityBinding: envObj?.RL_WORLD_WRITE_ID,
      });
    }
    const blockConcurrency = (this.#state as OptionalBlockConcurrencyState).blockConcurrencyWhile;
    if (typeof blockConcurrency === 'function') {
      void blockConcurrency.call(this.#state, () => this.#ensureHydrated());
    }
  }

  /** Allocates the next unused `u16` entityId across attached WebSockets and active virtual agents. */
  #allocateEntityId(): number | null {
    const used = new Set<number>();
    for (const ws of this.#state.getWebSockets()) {
      const att = this.#readAttachment(ws);
      if (att) used.add(att.entityId);
    }
    for (const agent of this.#virtualAgents.values()) {
      used.add(agent.entityId);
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

  #ensureHydrated(): Promise<void> {
    if (this.#hydrated) return Promise.resolve();
    if (!this.#hydratingPromise) {
      this.#hydratingPromise = this.#loadFromStorage().catch((err) => {
        this.#hydratingPromise = null;
        throw err;
      });
    }
    return this.#hydratingPromise;
  }

  async #loadFromStorage(): Promise<void> {
    const storage = this.#state.storage;
    if (!storage) {
      this.#hydrated = true;
      return;
    }
    const raw = await storage.get<unknown>(VIRTUAL_AGENTS_STORAGE_KEY);
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const snap = raw as Partial<PersistedVirtualAgentsSnapshot>;
      if (snap.v === 1) {
        if (!this.#dirtyWhileUnhydrated && isValidEntityId(snap.nextEntityId)) {
          this.#nextEntityId = snap.nextEntityId;
        }
        if (Array.isArray(snap.agents)) {
          for (const entry of snap.agents) {
            if (!isValidPersistedVirtualAgent(entry)) continue;
            if (this.#removedWhileUnhydrated.has(entry.authorId)) continue;
            const local = this.#virtualAgents.get(entry.authorId);
            if (!local || entry.lastPoseAtMs > local.lastPoseAtMs) {
              this.#virtualAgents.set(entry.authorId, entry);
            }
          }
        }
      }
    }
    this.#removedWhileUnhydrated.clear();
    this.#hydrated = true;
    if (this.#virtualAgents.size > 0) {
      this.#scheduleAgentExpiryAlarm();
    }
    if (this.#dirtyWhileUnhydrated) {
      this.#dirtyWhileUnhydrated = false;
      this.#enqueuePersist();
      await this.#flushPersist();
    }
  }

  #schedulePersistVirtualAgents(): void {
    this.#scheduleAgentExpiryAlarm();
    if (!this.#state.storage) return;
    if (!this.#hydrated) {
      this.#dirtyWhileUnhydrated = true;
      void this.#ensureHydrated();
      return;
    }
    this.#enqueuePersist();
  }

  #enqueuePersist(): void {
    const run = async (): Promise<void> => {
      const storage = this.#state.storage;
      if (!storage) return;
      const snapshot: PersistedVirtualAgentsSnapshot = {
        v: 1,
        nextEntityId: this.#nextEntityId,
        agents: Array.from(this.#virtualAgents.values()),
      };
      await storage.put(VIRTUAL_AGENTS_STORAGE_KEY, snapshot);
    };
    this.#persistChain = this.#persistChain.then(run, run);
  }

  async #flushPersist(): Promise<void> {
    await this.#persistChain;
  }

  /**
   * Handles HTTP upgrade (`Upgrade: websocket`), `GET /status`, `POST /internal/agent-pose`,
   * `POST /internal/agent-leave`, and `POST /internal/agent-edit`.
   * For Node unit tests without `WebSocketPair`, inject `opts.createSocketPair` or use `attachSocket()`.
   */
  async fetch(request: Request): Promise<Response> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return noStoreJson({ error: 'invalid url' }, 400);
    }
    if (url.pathname === REGION_CHANGE_PATH) {
      if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');
      // Only the Worker can reach this path. No agent hydration or storage I/O required.
      const change = (await request.json()) as RegionChange;
      if (
        !change ||
        !Number.isSafeInteger(change.rs) ||
        !Number.isSafeInteger(change.ru) ||
        !Number.isSafeInteger(change.seq) ||
        change.seq <= 0 ||
        typeof change.agent !== 'boolean' ||
        !['ops', 'edits', 'echo'].includes(change.store)
      ) {
        return noStoreJson({ error: 'invalid change' }, 400);
      }
      await this.#queueChange(change);
      return new Response(null, { status: 204 });
    }
    await this.#ensureHydrated();
    if (url.pathname === INTERNAL_AGENT_EDIT_PATH) {
      if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');
      return this.#sharedEditEndpoint
        ? this.#sharedEditEndpoint.handleFetch(request)
        : noStoreJson({ ok: false, code: 'shard_error', error: 'shared edit db unavailable' }, 503);
    }
    if (url.pathname === '/status') {
      if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
      const status = this.getStatus();
      await this.#flushPersist();
      return noStoreJson(status);
    }
    if (url.pathname === INTERNAL_AGENT_POSE_PATH) {
      if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');
      const res = await this.#handleInternalAgentPose(request);
      await this.#flushPersist();
      return res;
    }
    if (url.pathname === INTERNAL_AGENT_LEAVE_PATH) {
      if (request.method !== 'POST') return noStoreMethodNotAllowed('POST');
      const res = await this.#handleInternalAgentLeave(request);
      await this.#flushPersist();
      return res;
    }

    const upgrade = (request.headers.get('upgrade') ?? '').trim().toLowerCase();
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
    const hideAgents = parseBoolParam(url.searchParams.get('hideAgents'));
    const readOnly = parseBoolParam(url.searchParams.get('readOnly') ?? url.searchParams.get('ro'));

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
      safeClose(server, 1013, 'shard capacity reached');
      return noStoreJson({ error: 'shard capacity reached' }, 503);
    }
    await this.#flushPersist();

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
    this.#schedulePersistVirtualAgents();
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

  // Leading edge plus one trailing flush, shared by all writes during the cooldown.
  // The internal fetch stays open until delivery; no periodic timer or idle alarm.
  #queueChange({ rs, ru, store, seq, agent }: RegionChange): Promise<void> | void {
    this.#changes.set(store, Math.max(seq, this.#changes.get(store) ?? 0));
    if (!agent) this.#humanChanges.set(store, Math.max(seq, this.#humanChanges.get(store) ?? 0));
    if (this.#pendingNotice) return this.#pendingNotice;
    const flush = () => {
      this.#pendingNotice = undefined;
      this.#nextNoticeMs = this.#now() + 250;
      // seq is a hint, not a shared read cursor: each store has its own sequence.
      const encode = (changes: Map<RegionStore, number>) =>
        changes.size
          ? JSON.stringify({
              type: 'region_changed',
              rs,
              ru,
              stores: [...changes.keys()],
              seq: Math.max(...changes.values()),
            })
          : null;
      const all = encode(this.#changes);
      const humans = encode(this.#humanChanges);
      this.#changes.clear();
      this.#humanChanges.clear();
      for (const ws of this.#state.getWebSockets()) {
        const attachment = this.#readAttachment(ws);
        if (!attachment) continue;
        const notice = attachment.hideAgents ? humans : all;
        if (notice) safeSend(ws, notice);
      }
    };
    const delay = this.#nextNoticeMs - this.#now();
    if (delay <= 0) return flush();
    this.#pendingNotice = new Promise<void>((resolve) => setTimeout(resolve, delay)).then(flush);
    return this.#pendingNotice;
  }

  /** Returns live shard occupancy snapshot (hibernation-safe via `getWebSockets()` + active virtual agents). */
  getStatus(): {
    connected: number;
    humans: number;
    agents: number;
    readOnlySubscribers: number;
  } {
    this.sweepExpiredAgents(this.#now());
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
    agents += this.#virtualAgents.size;
    return { connected, humans, agents, readOnlySubscribers };
  }

  /** Returns the count of currently active non-expired headless virtual agents in this shard. */
  getVirtualAgentCount(): number {
    this.sweepExpiredAgents(this.#now());
    return this.#virtualAgents.size;
  }

  /**
   * Accepts a validated headless MCP agent pose, enforces `10 Hz` rate limiting + anti-spoofing,
   * encodes the exact 44-byte binary pose packet, broadcasts to all non-`hideAgents` viewers,
   * and arms the 15-second idle TTL expiry alarm.
   */
  pushAgentPose(rawInput: unknown): PushAgentPoseResult {
    const nowMs = this.#now();
    this.sweepExpiredAgents(nowMs);

    const checked = validateHeadlessAgentPoseInput(rawInput);
    if (!checked.ok) {
      return { ok: false, status: 400, code: 'invalid_input', error: checked.error };
    }
    const input = checked.value;

    const existing = this.#virtualAgents.get(input.authorId);
    if (existing) {
      const elapsedMs = nowMs - existing.lastPoseAtMs;
      if (elapsedMs < HEADLESS_AGENT_MIN_INTERVAL_MS) {
        return {
          ok: false,
          status: 429,
          code: 'rate_limited',
          error: 'headless agent pose rate limited (max 10 Hz)',
          retryAfterMs: Math.max(1, Math.ceil(HEADLESS_AGENT_MIN_INTERVAL_MS - elapsedMs)),
        };
      }
    }

    const entityId = existing ? existing.entityId : this.#allocateEntityId();
    if (entityId === null) {
      return { ok: false, status: 503, code: 'shard_full', error: 'shard capacity reached' };
    }

    const nextTick =
      input.simTick !== null ? input.simTick : existing ? (existing.simTick + 1) >>> 0 : 1;
    const candidate: PosePacket = {
      version: POSE_PACKET_VERSION,
      actorKind: 'agent',
      mode: input.mode,
      emote: input.emote,
      entityId,
      simTick: nextTick,
      sRegionM: input.sRegionM,
      uRegionM: input.uRegionM,
      h: input.h,
      yawRad: input.yawRad,
      pitchRad: input.pitchRad,
      vx: input.velS,
      vy: input.velU,
      vz: input.velH,
      rs: input.rs,
      ru: input.ru,
    };

    const dtS = existing ? Math.max(0.05, (nowMs - existing.lastPoseAtMs) / 1000) : 0.1;
    const { packet: clampedPose, clamped } = clampPoseVelocityEnvelope(
      existing?.pose ?? null,
      candidate,
      dtS,
    );

    let encoded: Uint8Array;
    try {
      encoded = encodePosePacket(clampedPose);
    } catch {
      return {
        ok: false,
        status: 400,
        code: 'invalid_input',
        error: 'pose coordinates or kinematics outside binary packet bounds',
      };
    }

    const expiresAtMs = nowMs + HEADLESS_AGENT_TTL_MS;
    if (existing) {
      existing.form = input.form;
      existing.pose = clampedPose;
      existing.lastPoseAtMs = nowMs;
      existing.expiresAtMs = expiresAtMs;
      existing.simTick = nextTick;
    } else {
      this.#virtualAgents.set(input.authorId, {
        entityId,
        authorId: input.authorId,
        form: input.form,
        pose: clampedPose,
        lastPoseAtMs: nowMs,
        expiresAtMs,
        simTick: nextTick,
      });
    }

    this.#schedulePersistVirtualAgents();
    const broadcastedTo = this.#broadcastPose({ entityId, actorKind: 'agent' }, encoded, nowMs);

    return {
      ok: true,
      entityId,
      authorId: input.authorId,
      form: input.form,
      mode: clampedPose.mode,
      rs: clampedPose.rs,
      ru: clampedPose.ru,
      broadcastedTo,
      clamped,
      expiresAtMs,
    };
  }

  /** Explicitly disconnects an active headless virtual agent and emits `peer_left`. */
  removeVirtualAgent(rawAuthorId: unknown): boolean {
    const valid = validateTrustedAgentAuthor(rawAuthorId);
    if (!valid) return false;
    const existing = this.#virtualAgents.get(valid.authorId);
    if (!existing) return false;
    if (!this.#hydrated) {
      this.#removedWhileUnhydrated.add(valid.authorId);
    }
    this.#virtualAgents.delete(valid.authorId);
    this.#broadcastVirtualAgentLeft(existing.entityId);
    this.#schedulePersistVirtualAgents();
    return true;
  }

  /**
   * Sweeps all headless virtual agents whose 15-second idle TTL has elapsed, broadcasting
   * `peer_left` cleanly to connected viewers so ghost avatars never linger.
   */
  sweepExpiredAgents(nowMs = this.#now()): number[] {
    const expiredEntityIds: number[] = [];
    for (const [authorId, session] of this.#virtualAgents.entries()) {
      if (nowMs >= session.expiresAtMs) {
        if (!this.#hydrated) {
          this.#removedWhileUnhydrated.add(authorId);
        }
        this.#virtualAgents.delete(authorId);
        expiredEntityIds.push(session.entityId);
      }
    }
    for (const entityId of expiredEntityIds) {
      this.#broadcastVirtualAgentLeft(entityId);
    }
    if (expiredEntityIds.length > 0) {
      this.#schedulePersistVirtualAgents();
    }
    return expiredEntityIds;
  }

  /** Cloudflare Durable Object alarm handler for automatic 15-second headless agent TTL expiry. */
  async alarm(): Promise<void> {
    await this.#ensureHydrated();
    this.sweepExpiredAgents(this.#now());
    await this.#flushPersist();
  }

  async #readInternalJson(
    request: Request,
  ): Promise<
    { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly res: Response }
  > {
    const bad = (error: string, status = 400) => ({
      ok: false as const,
      res: noStoreJson({ ok: false, code: 'invalid_input', error }, status),
    });
    const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') return bad('unsupported content type', 415);
    let text: string;
    try {
      text = await readLimited(request, HEADLESS_AGENT_MAX_BODY_BYTES);
    } catch (e) {
      return e instanceof TooLarge ? bad('body too large', 413) : bad('invalid body');
    }
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      return bad('body is not JSON');
    }
  }

  async #handleInternalAgentPose(request: Request): Promise<Response> {
    const parsed = await this.#readInternalJson(request);
    if (!parsed.ok) return parsed.res;
    const res = this.pushAgentPose(parsed.data);
    return noStoreJson(res, res.ok ? 200 : res.status);
  }

  async #handleInternalAgentLeave(request: Request): Promise<Response> {
    const parsed = await this.#readInternalJson(request);
    if (!parsed.ok) return parsed.res;
    const raw = parsed.data;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: 'body must be an object' },
        400,
      );
    }
    const valid = validateTrustedAgentAuthor((raw as Record<string, unknown>).authorId);
    if (!valid) {
      return noStoreJson(
        {
          ok: false,
          code: 'invalid_input',
          error: 'authorId must match agent:<provider>:<slug> or agent:p_<32 hex>:<slot>',
        },
        400,
      );
    }
    return noStoreJson(
      { ok: true, authorId: valid.authorId, removed: this.removeVirtualAgent(valid.authorId) },
      200,
    );
  }

  #scheduleAgentExpiryAlarm(): void {
    const storage = this.#state.storage as OptionalAlarmDeleteStorage | undefined;
    if (!storage) return;
    let earliest: number | null = null;
    for (const session of this.#virtualAgents.values()) {
      if (earliest === null || session.expiresAtMs < earliest) {
        earliest = session.expiresAtMs;
      }
    }
    if (earliest !== null) {
      if (typeof storage.setAlarm === 'function') {
        this.#alarmArmed = true;
        void storage.setAlarm(earliest);
      }
    } else if (this.#alarmArmed) {
      this.#alarmArmed = false;
      if (typeof storage.deleteAlarm === 'function') {
        void storage.deleteAlarm();
      }
    }
  }

  #broadcastVirtualAgentLeft(entityId: number): void {
    for (const st of this.#actors.values()) {
      st.lastSentBySender.delete(entityId);
    }
    const leftMsg = JSON.stringify({ type: 'peer_left', entityId });
    for (const ws of this.#state.getWebSockets()) {
      const peerAtt = this.#readAttachment(ws);
      if (peerAtt?.hideAgents) continue;
      safeSend(ws, leftMsg);
    }
  }

  /** Cloudflare Hibernation API message handler for binary 44-byte poses and JSON controls. */
  webSocketMessage(
    ws: DoWebSocketLike,
    message: string | ArrayBuffer | ArrayBufferView | unknown,
  ): void {
    const att = this.#readAttachment(ws);
    if (!att) {
      safeClose(ws, 1008, 'missing session attachment');
      return;
    }

    const nowMs = this.#now();
    this.sweepExpiredAgents(nowMs);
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
      safeClose(ws, 1008, 'rate limit exceeded');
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

    let encoded: Uint8Array;
    try {
      encoded = encodePosePacket(clampedPose);
    } catch {
      safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_pose' }));
      return;
    }
    this.#broadcastPose(att, encoded, nowMs);
  }

  /** Cloudflare Hibernation API close handler (echoes RFC 6455 close frame so clients close immediately). */
  webSocketClose(ws: DoWebSocketLike, code = 1000, reason = ''): void {
    const att = this.#readAttachment(ws);
    const echoCode = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
    safeClose(ws, echoCode, reason);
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
    if (raw.length > MAX_SHARD_TEXT_BYTES || utf8ByteLength(raw) > MAX_SHARD_TEXT_BYTES) {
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
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_control' }));
      return;
    }
    const msg = parsed as Record<string, unknown>;
    const msgType = Object.hasOwn(msg, 'type') ? msg.type : undefined;

    if (msgType === 'ping') {
      const rawTs = Object.hasOwn(msg, 'ts') ? msg.ts : undefined;
      safeSend(
        ws,
        JSON.stringify({
          type: 'pong',
          ts: typeof rawTs === 'number' && Number.isFinite(rawTs) ? rawTs : this.#now(),
        }),
      );
      return;
    }

    if (msgType === 'subscribe') {
      const rawRo = Object.hasOwn(msg, 'readOnly') ? msg.readOnly : undefined;
      const rawHide = Object.hasOwn(msg, 'hideAgents') ? msg.hideAgents : undefined;
      if (rawRo !== undefined && typeof rawRo !== 'boolean') {
        safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_control' }));
        return;
      }
      if (rawHide !== undefined && typeof rawHide !== 'boolean') {
        safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_control' }));
        return;
      }
      const wasHidden = att.hideAgents;
      if (typeof rawRo === 'boolean') att.readOnly = rawRo;
      if (typeof rawHide === 'boolean') att.hideAgents = rawHide;
      try {
        ws.serializeAttachment(att);
      } catch {
        return;
      }
      safeSend(
        ws,
        JSON.stringify({
          type: 'subscribe_ack',
          entityId: att.entityId,
          readOnly: att.readOnly,
          hideAgents: att.hideAgents,
        }),
      );
      if (typeof rawHide === 'boolean') {
        this.#syncHideAgentsTransition(ws, att, wasHidden);
      }
      return;
    }

    if (msgType === 'visibility') {
      const rawVis = Object.hasOwn(msg, 'visibility') ? msg.visibility : undefined;
      if (rawVis !== 'stealth' && rawVis !== 'public') {
        safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_control' }));
        return;
      }
      safeSend(ws, JSON.stringify({ type: 'visibility_ack', visibility: rawVis }));
      if (rawVis === 'stealth') {
        const st = this.#actors.get(att.entityId);
        if (st) st.pose = null;
        const leftMsg = JSON.stringify({ type: 'peer_left', entityId: att.entityId });
        for (const peerWs of this.#state.getWebSockets()) {
          if (peerWs !== ws) safeSend(peerWs, leftMsg);
        }
      }
      return;
    }

    if (
      msgType === 'set_hide_agents' &&
      Object.hasOwn(msg, 'hideAgents') &&
      typeof msg.hideAgents === 'boolean'
    ) {
      const wasHidden = att.hideAgents;
      att.hideAgents = msg.hideAgents;
      try {
        ws.serializeAttachment(att);
      } catch {
        return;
      }
      safeSend(ws, JSON.stringify({ type: 'hide_agents_ack', hideAgents: att.hideAgents }));
      this.#syncHideAgentsTransition(ws, att, wasHidden);
      return;
    }

    safeSend(ws, JSON.stringify({ type: 'warn', code: 'invalid_control' }));
  }

  #syncHideAgentsTransition(
    ws: DoWebSocketLike,
    att: ShardSocketAttachment,
    wasHidden: boolean,
  ): void {
    if (!wasHidden && att.hideAgents) {
      // Human sovereignty: immediately remove every visible AI agent avatar on this viewer.
      const agentIds = new Set<number>();
      for (const peerWs of this.#state.getWebSockets()) {
        const peerAtt = this.#readAttachment(peerWs);
        if (peerAtt && peerAtt.entityId !== att.entityId && peerAtt.actorKind === 'agent') {
          agentIds.add(peerAtt.entityId);
        }
      }
      for (const virtualAgent of this.#virtualAgents.values()) {
        agentIds.add(virtualAgent.entityId);
      }
      const viewerState = this.#actorState(att.entityId);
      for (const agentEntityId of agentIds) {
        viewerState.lastSentBySender.delete(agentEntityId);
        safeSend(ws, JSON.stringify({ type: 'peer_left', entityId: agentEntityId }));
      }
    } else if (wasHidden && !att.hideAgents) {
      // Clear stale throttle timestamps so agents reappear promptly when un-hidden.
      const viewerState = this.#actorState(att.entityId);
      for (const peerWs of this.#state.getWebSockets()) {
        const peerAtt = this.#readAttachment(peerWs);
        if (peerAtt && peerAtt.actorKind === 'agent') {
          viewerState.lastSentBySender.delete(peerAtt.entityId);
        }
      }
      for (const virtualAgent of this.#virtualAgents.values()) {
        viewerState.lastSentBySender.delete(virtualAgent.entityId);
      }
    }
  }

  #broadcastPose(
    senderAtt: Pick<ShardSocketAttachment, 'entityId' | 'actorKind'>,
    encoded: Uint8Array,
    nowMs: number,
  ): number {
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

    let delivered = 0;
    for (const recipient of activePeers) {
      if (recipient.att.entityId === senderAtt.entityId) continue;
      // Human sovereignty: hideAgents clients receive zero 'agent' pose packets.
      if (recipient.att.hideAgents && senderAtt.actorKind === 'agent') continue;

      // Compute MP3 interest tier for sender relative to this recipient (sockets + virtual agents).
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
      for (const virtualAgent of this.#virtualAgents.values()) {
        const distM = recipient.pose
          ? Math.hypot(
              virtualAgent.pose.sRegionM - recipient.pose.sRegionM,
              virtualAgent.pose.uRegionM - recipient.pose.uRegionM,
              virtualAgent.pose.h - recipient.pose.h,
            )
          : 0;
        candidates.push({
          entityId: virtualAgent.entityId,
          actorKind: 'agent',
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
      if (safeSend(recipient.ws, encoded)) {
        recipState.lastSentBySender.set(senderAtt.entityId, nowMs);
        delivered += 1;
      }
    }
    return delivered;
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
