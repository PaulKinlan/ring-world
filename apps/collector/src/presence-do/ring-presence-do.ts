// Phase-2 `RingPresenceDO`: ring-wide coarse sector heartbeat & constellation aggregator
// (`docs/design/37-mcp-webmcp-and-shared-worlds.md`, `docs/design/32-telemetry-privacy.md`).
//   - `GET    /ws`                          -> Hibernating WebSocket (`hello`/`heartbeat`/`ping`/`visibility`/`set_hide_agents`)
//   - `POST   /heartbeat`                   -> upsert actor heartbeat (`TTL 180 s`, `'stealth'` default)
//   - `DELETE /heartbeat?authorId=<id>`     -> clean sign-off removal
//   - `GET    /constellations?hideAgents=1` -> sector constellations & active human/agent counts
//
// Privacy & safety guarantees:
//   1. Default visibility is `'stealth'` (zero public sector disclosure unless opted into `'public'`/`'rally'`).
//   2. `exactPos` is strictly stripped unless `visibility === 'rally'`.
//   3. Closed activity enum + mandatory `agent:` prefix discipline (zero free text, zero spoofing).
import type { Env } from '../env.ts';
import { readLimited, TooLarge } from '../lib/body.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { parseAuthorId, parseRingKey } from '../routes/world-validate.ts';
import {
  acquireWsPair,
  buildConstellationsSnapshot,
  isValidPresenceAttachment,
  parseExactRallyPos,
  parsePresenceWsControl,
  type RingPresenceSocketAttachment,
  safePresenceClose,
  safePresenceSend,
  sanitizeStoredHeartbeat,
} from './ring-presence-ws.ts';
import { noStoreJson, noStoreMethodNotAllowed, parseBoolParam } from './shard-helpers.ts';
import {
  type DoStateLike,
  type DoWebSocketLike,
  type ExactRallyPos,
  isPresenceActivity,
  isPresenceVisibility,
  MAX_SHARD_TEXT_BYTES,
  PRESENCE_HEARTBEAT_TTL_MS,
  type PresenceVisibility,
  parseSectorKey,
  type RingConstellationsResponse,
  type RingPresenceHeartbeat,
  ringPresenceDoId,
  validatePresenceAuthor,
} from './types.ts';

export { type RingPresenceSocketAttachment, ringPresenceDoId };

const STORAGE_KEY_HEARTBEATS = 'v1:heartbeats';
const MAX_STORED_HEARTBEATS = 4_096;

export interface RingPresenceDoOptions {
  readonly ringKey?: string;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly limiter?: RateLimiter;
  /** Optional custom WebSocket pair factory for Node tests (defaults to `workerd` `WebSocketPair`). */
  readonly createSocketPair?: () => { client: unknown; server: DoWebSocketLike };
}

type OptionalAlarmDeleteStorage = NonNullable<DoStateLike['storage']> & {
  deleteAlarm?: () => Promise<void>;
};

type OptionalBlockConcurrencyState = DoStateLike & {
  blockConcurrencyWhile?: <T>(callback: () => Promise<T>) => Promise<T>;
};

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/**
 * Durable Object aggregating coarse 30–60 s sector heartbeats for one canonical ring
 * (`id = v1:<ringKey>:presence`). Zero cost for unvisited rings.
 */
export class RingPresenceDO {
  readonly #state: DoStateLike;
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #limiter: RateLimiter;
  readonly #createSocketPair?: () => { client: unknown; server: DoWebSocketLike };

  #ringKey: string;
  #loaded = false;
  #loadingPromise: Promise<void> | null = null;
  readonly #heartbeats = new Map<string, RingPresenceHeartbeat>();

  constructor(state: DoStateLike, opts: RingPresenceDoOptions | Env = {}) {
    const safeOpts =
      opts && typeof opts === 'object' && !Array.isArray(opts)
        ? (opts as Partial<RingPresenceDoOptions>)
        : {};
    this.#state = state;
    this.#ringKey =
      typeof safeOpts.ringKey === 'string' ? (parseRingKey(safeOpts.ringKey) ?? '') : '';
    this.#ttlMs =
      typeof safeOpts.ttlMs === 'number' && Number.isFinite(safeOpts.ttlMs) && safeOpts.ttlMs > 0
        ? safeOpts.ttlMs
        : PRESENCE_HEARTBEAT_TTL_MS;
    this.#now = typeof safeOpts.now === 'function' ? safeOpts.now : () => Date.now();
    // Heartbeats arrive every 30-60s; allow 6 burst + 0.2/s per author.
    this.#limiter =
      safeOpts.limiter instanceof RateLimiter ? safeOpts.limiter : new RateLimiter(6, 0.2);
    if (typeof safeOpts.createSocketPair === 'function') {
      this.#createSocketPair = safeOpts.createSocketPair;
    }
    const blockConcurrency = (this.#state as OptionalBlockConcurrencyState).blockConcurrencyWhile;
    if (typeof blockConcurrency === 'function') {
      void blockConcurrency.call(this.#state, () => this.#ensureLoaded());
    }
  }

  async fetch(request: Request): Promise<Response> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return noStoreJson({ error: 'invalid url' }, 400);
    }
    await this.#ensureLoaded();
    const headerRing = parseRingKey(
      request.headers.get('x-arcward-ring-key') ?? url.searchParams.get('ringKey') ?? '',
    );
    if (headerRing && !this.#ringKey) this.#ringKey = headerRing;

    const upgrade = (request.headers.get('upgrade') ?? '').trim().toLowerCase();
    if (url.pathname === '/ws' || (url.pathname === '/' && upgrade === 'websocket')) {
      if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
      if (upgrade !== 'websocket') {
        return noStoreJson({ error: 'expected WebSocket upgrade' }, 426);
      }
      return this.#handleWsUpgrade(request, url);
    }

    if (url.pathname === '/heartbeat') {
      if (request.method === 'POST') return this.#handleHeartbeatPost(request);
      if (request.method === 'DELETE') return this.#handleHeartbeatDelete(url);
      return noStoreMethodNotAllowed('POST, DELETE');
    }

    if (url.pathname === '/constellations') {
      if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
      const hideAgents = parseBoolParam(url.searchParams.get('hideAgents'));
      return noStoreJson(await this.getConstellations(hideAgents));
    }

    return noStoreJson({ error: 'not found' }, 404);
  }

  /** Hibernating WebSocket message handler matching `apps/web/src/live-presence/client.ts`. */
  async webSocketMessage(ws: DoWebSocketLike, message: unknown): Promise<void> {
    await this.#ensureLoaded();
    const att = this.#readAttachment(ws);
    if (!att) {
      safePresenceClose(ws, 1008, 'missing session attachment');
      return;
    }
    const ctrl = parsePresenceWsControl(message);
    if (!ctrl.ok) {
      safePresenceSend(ws, JSON.stringify({ type: 'warn', code: ctrl.code }));
      return;
    }
    const rawNow = this.#now();
    const nowMs = Number.isFinite(rawNow) ? rawNow : Date.now();

    if (ctrl.type === 'ping') {
      safePresenceSend(ws, JSON.stringify({ type: 'pong', ts: ctrl.ts ?? nowMs }));
      return;
    }
    if (ctrl.type === 'set_hide_agents') {
      att.hideAgents = ctrl.hideAgents;
      try {
        ws.serializeAttachment(att);
      } catch {
        return;
      }
      safePresenceSend(ws, JSON.stringify({ type: 'hide_agents_ack', hideAgents: att.hideAgents }));
      this.#sendSummary(ws, att, nowMs);
      return;
    }
    if (ctrl.type === 'hello') {
      att.visibility = ctrl.visibility;
      if (ctrl.hideAgents !== null) att.hideAgents = ctrl.hideAgents;
      try {
        ws.serializeAttachment(att);
      } catch {
        return;
      }
      this.#upsertRecord(
        {
          authorId: att.authorId,
          actorKind: att.actorKind,
          visibility: att.visibility,
          sectorKey: att.visibility === 'stealth' ? 'stealth' : 'sector:0',
          activity: 'exploring',
          updatedAtMs: nowMs,
        },
        nowMs,
      );
      await this.#persist();
      await this.#scheduleNextAlarm();
      safePresenceSend(
        ws,
        JSON.stringify({
          type: 'hello_ack',
          authorId: att.authorId,
          visibility: att.visibility,
          hideAgents: att.hideAgents,
        }),
      );
      this.#broadcastSummary(nowMs);
      return;
    }
    if (ctrl.type === 'visibility') {
      att.visibility = ctrl.visibility;
      try {
        ws.serializeAttachment(att);
      } catch {
        return;
      }
      const prev = this.#heartbeats.get(att.authorId);
      this.#upsertRecord(
        {
          authorId: att.authorId,
          actorKind: att.actorKind,
          visibility: ctrl.visibility,
          sectorKey: ctrl.visibility === 'stealth' ? 'stealth' : (prev?.sectorKey ?? 'sector:0'),
          activity: prev?.activity ?? 'exploring',
          updatedAtMs: nowMs,
        },
        nowMs,
      );
      await this.#persist();
      await this.#scheduleNextAlarm();
      safePresenceSend(ws, JSON.stringify({ type: 'visibility_ack', visibility: att.visibility }));
      this.#broadcastSummary(nowMs);
      return;
    }
    // `heartbeat`
    if (!this.#limiter.take(att.authorId, nowMs)) {
      safePresenceSend(ws, JSON.stringify({ type: 'warn', code: 'rate_limit' }));
      return;
    }
    att.visibility = ctrl.visibility;
    try {
      ws.serializeAttachment(att);
    } catch {
      return;
    }
    this.#upsertRecord(
      {
        authorId: att.authorId,
        actorKind: att.actorKind,
        visibility: ctrl.visibility,
        sectorKey: ctrl.sectorKey,
        activity: ctrl.activity,
        updatedAtMs: nowMs,
      },
      nowMs,
    );
    await this.#persist();
    await this.#scheduleNextAlarm();
    const ackTs = ctrl.ts ?? nowMs;
    safePresenceSend(ws, JSON.stringify({ type: 'heartbeat_ack', ts: ackTs }));
    this.#broadcastSummary(nowMs, ws, ctrl.ts);
  }

  /** Hibernating WebSocket close handler removing the departed session's heartbeat cleanly. */
  async webSocketClose(ws: DoWebSocketLike, code = 1000, reason = ''): Promise<void> {
    await this.#ensureLoaded();
    const att = this.#readAttachment(ws);
    const echoCode = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
    safePresenceClose(ws, echoCode, reason);
    if (!att) return;
    const stillOpen = this.#getSockets().some(
      (other) => other !== ws && this.#readAttachment(other)?.authorId === att.authorId,
    );
    if (!stillOpen && this.#heartbeats.delete(att.authorId)) {
      await this.#persist();
      await this.#scheduleNextAlarm();
      this.#broadcastSummary(this.#now(), undefined, null, ws);
    }
  }

  /** Hibernating WebSocket error handler. */
  async webSocketError(ws: DoWebSocketLike): Promise<void> {
    await this.webSocketClose(ws);
  }

  /** Alarm handler pruning expired heartbeats (`TTL 180 s`) so idle DOs clear cleanly. */
  async alarm(): Promise<void> {
    await this.#ensureLoaded();
    const removed = this.#pruneExpired(this.#now());
    if (removed > 0) await this.#persist();
    await this.#scheduleNextAlarm();
  }

  /** Returns active ring-wide counts and sector constellations honoring `hideAgents`. */
  async getConstellations(hideAgents = false): Promise<RingConstellationsResponse> {
    await this.#ensureLoaded();
    const nowMs = this.#now();
    if (this.#pruneExpired(nowMs) > 0) {
      await this.#persist();
    }
    return buildConstellationsSnapshot(this.#ringKey, this.#heartbeats.values(), hideAgents);
  }

  async #handleHeartbeatPost(request: Request): Promise<Response> {
    const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') {
      return noStoreJson({ error: 'unsupported content type' }, 415);
    }
    let rawBody: string;
    try {
      rawBody = await readLimited(request, MAX_SHARD_TEXT_BYTES);
    } catch (err) {
      if (err instanceof TooLarge) return noStoreJson({ error: 'body too large' }, 413);
      return noStoreJson({ error: 'invalid body' }, 400);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return noStoreJson({ error: 'invalid JSON' }, 400);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return noStoreJson({ error: 'heartbeat must be an object' }, 400);
    }
    const body = parsed as Record<string, unknown>;
    const authorId = own(body, 'authorId');
    const author = validatePresenceAuthor(authorId, own(body, 'actorKind'), {
      allowServerMintedAgent: request.headers.get('x-arcward-author-id') === authorId,
    });
    if (!author) {
      return noStoreJson(
        { error: 'invalid authorId or actorKind (agents must use agent:<provider>:<slug>)' },
        400,
      );
    }
    const rawNow = this.#now();
    const nowMs = Number.isFinite(rawNow) ? rawNow : Date.now();
    if (!this.#limiter.take(author.authorId, nowMs)) {
      return noStoreJson({ error: 'heartbeat rate limit exceeded' }, 429);
    }

    const sectorKey = parseSectorKey(own(body, 'sectorKey'));
    if (!sectorKey) {
      return noStoreJson({ error: 'sectorKey must be a valid sector slug' }, 400);
    }
    const rawVisibility = own(body, 'visibility');
    if (rawVisibility !== undefined && !isPresenceVisibility(rawVisibility)) {
      return noStoreJson({ error: 'visibility must be stealth, public, or rally' }, 400);
    }
    const visibility: PresenceVisibility = rawVisibility === undefined ? 'stealth' : rawVisibility;
    const rawActivity = own(body, 'activity');
    if (!isPresenceActivity(rawActivity)) {
      return noStoreJson({ error: 'activity must be a closed PresenceActivity enum' }, 400);
    }

    // Strict privacy: exactPos is honored ONLY when visibility === 'rally'.
    let exactPos: ExactRallyPos | undefined;
    const rawExactPos = own(body, 'exactPos');
    if (visibility === 'rally' && rawExactPos !== undefined) {
      const validPos = parseExactRallyPos(rawExactPos);
      if (!validPos) {
        return noStoreJson({ error: 'exactPos must have integer ts0 and finite s, u, h' }, 400);
      }
      exactPos = validPos;
    }

    const rawRingKey = own(body, 'ringKey');
    if (typeof rawRingKey === 'string') {
      const rk = parseRingKey(rawRingKey);
      if (rk && !this.#ringKey) this.#ringKey = rk;
    }

    const record: RingPresenceHeartbeat = {
      authorId: author.authorId,
      actorKind: author.actorKind,
      visibility,
      sectorKey,
      activity: rawActivity,
      ...(exactPos ? { exactPos } : {}),
      updatedAtMs: nowMs,
    };
    this.#upsertRecord(record, nowMs);
    await this.#persist();
    await this.#scheduleNextAlarm();

    return noStoreJson({
      ok: true,
      ttlMs: this.#ttlMs,
      visibility: record.visibility,
      exactPosStored: Boolean(record.exactPos),
    });
  }

  async #handleWsUpgrade(request: Request, url: URL): Promise<Response> {
    const author = validatePresenceAuthor(
      request.headers.get('x-arcward-author-id') ?? url.searchParams.get('authorId'),
      request.headers.get('x-arcward-actor-kind') ?? url.searchParams.get('actorKind') ?? 'human',
      { allowServerMintedAgent: request.headers.has('x-arcward-author-id') },
    );
    if (!author) {
      return noStoreJson(
        { error: 'invalid authorId or actorKind (agents must use agent:<provider>:<slug>)' },
        400,
      );
    }
    const pair = acquireWsPair(this.#createSocketPair);
    if (!pair) {
      return noStoreJson({ error: 'WebSocketPair unavailable in this runtime' }, 501);
    }
    const attachment: RingPresenceSocketAttachment = {
      authorId: author.authorId,
      actorKind: author.actorKind,
      visibility: 'stealth',
      hideAgents: parseBoolParam(url.searchParams.get('hideAgents')),
    };
    this.#state.acceptWebSocket(pair.server, [author.actorKind]);
    pair.server.serializeAttachment(attachment);
    const nowMs = this.#now();
    this.#upsertRecord(
      {
        authorId: author.authorId,
        actorKind: author.actorKind,
        visibility: 'stealth',
        sectorKey: 'stealth',
        activity: 'exploring',
        updatedAtMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
      },
      Number.isFinite(nowMs) ? nowMs : Date.now(),
    );
    await this.#persist();
    await this.#scheduleNextAlarm();
    this.#sendSummary(pair.server, attachment, nowMs);

    const init = { status: 101, webSocket: pair.client } as ResponseInit & { webSocket: unknown };
    return new Response(null, init);
  }

  #upsertRecord(record: RingPresenceHeartbeat, nowMs: number): void {
    this.#pruneExpired(nowMs);
    if (!this.#heartbeats.has(record.authorId) && this.#heartbeats.size >= MAX_STORED_HEARTBEATS) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [k, v] of this.#heartbeats.entries()) {
        if (v.updatedAtMs < oldestAt) {
          oldestAt = v.updatedAtMs;
          oldestKey = k;
        }
      }
      if (oldestKey) this.#heartbeats.delete(oldestKey);
    }
    this.#heartbeats.set(record.authorId, record);
  }

  #getSockets(): DoWebSocketLike[] {
    return typeof this.#state.getWebSockets === 'function' ? this.#state.getWebSockets() : [];
  }

  #readAttachment(ws: DoWebSocketLike): RingPresenceSocketAttachment | null {
    try {
      const raw = ws.deserializeAttachment();
      return isValidPresenceAttachment(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  #countActive(nowMs: number): { humanCount: number; agentCount: number } {
    this.#pruneExpired(nowMs);
    let humanCount = 0;
    let agentCount = 0;
    for (const hb of this.#heartbeats.values()) {
      if (hb.actorKind === 'agent') agentCount += 1;
      else humanCount += 1;
    }
    return { humanCount, agentCount };
  }

  #sendSummary(
    ws: DoWebSocketLike,
    att: RingPresenceSocketAttachment,
    nowMs: number,
    ts?: number | null,
  ): void {
    const counts = this.#countActive(nowMs);
    safePresenceSend(
      ws,
      JSON.stringify({
        type: 'summary',
        humanCount: counts.humanCount,
        agentCount: att.hideAgents ? 0 : counts.agentCount,
        ...(typeof ts === 'number' && Number.isFinite(ts) ? { ts } : {}),
      }),
    );
  }

  #broadcastSummary(
    nowMs: number,
    senderWs?: DoWebSocketLike,
    senderTs: number | null = null,
    excludeWs?: DoWebSocketLike,
  ): void {
    const counts = this.#countActive(nowMs);
    for (const peerWs of this.#getSockets()) {
      if (peerWs === excludeWs) continue;
      const att = this.#readAttachment(peerWs);
      if (!att) continue;
      const includeTs =
        peerWs === senderWs && typeof senderTs === 'number' && Number.isFinite(senderTs);
      safePresenceSend(
        peerWs,
        JSON.stringify({
          type: 'summary',
          humanCount: counts.humanCount,
          agentCount: att.hideAgents ? 0 : counts.agentCount,
          ...(includeTs ? { ts: senderTs } : {}),
        }),
      );
    }
  }

  async #handleHeartbeatDelete(url: URL): Promise<Response> {
    const rawAuthorId = url.searchParams.get('authorId');
    if (rawAuthorId === null || rawAuthorId.trim() === '') {
      return noStoreJson({ error: 'authorId query param required' }, 400);
    }
    const authorId = parseAuthorId(rawAuthorId);
    if (!authorId) {
      return noStoreJson({ error: 'invalid authorId query param' }, 400);
    }
    const existed = this.#heartbeats.delete(authorId);
    if (existed) {
      await this.#persist();
      await this.#scheduleNextAlarm();
    }
    return noStoreJson({ ok: true, removed: existed });
  }

  #pruneExpired(nowMs: number): number {
    let removed = 0;
    const cutoff = nowMs - this.#ttlMs;
    for (const [k, hb] of this.#heartbeats.entries()) {
      if (!Number.isFinite(hb.updatedAtMs) || hb.updatedAtMs <= cutoff) {
        this.#heartbeats.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  async #ensureLoaded(): Promise<void> {
    if (this.#loaded) return;
    if (!this.#loadingPromise) {
      this.#loadingPromise = (async () => {
        const stored = await this.#state.storage?.get<unknown[]>(STORAGE_KEY_HEARTBEATS);
        if (Array.isArray(stored)) {
          for (const rawHb of stored) {
            const clean = sanitizeStoredHeartbeat(rawHb);
            if (clean) {
              this.#heartbeats.set(clean.authorId, clean);
            }
          }
        }
        this.#loaded = true;
      })().catch((err) => {
        this.#loadingPromise = null;
        throw err;
      });
    }
    await this.#loadingPromise;
  }

  async #persist(): Promise<void> {
    if (!this.#state.storage) return;
    await this.#state.storage.put(STORAGE_KEY_HEARTBEATS, [...this.#heartbeats.values()]);
  }

  async #scheduleNextAlarm(): Promise<void> {
    const storage = this.#state.storage as OptionalAlarmDeleteStorage | undefined;
    if (!storage) return;
    if (this.#heartbeats.size === 0) {
      if (typeof storage.deleteAlarm === 'function') {
        await storage.deleteAlarm();
      }
      return;
    }
    if (typeof storage.setAlarm !== 'function') return;
    let earliestExpiry = Number.POSITIVE_INFINITY;
    for (const hb of this.#heartbeats.values()) {
      const exp = hb.updatedAtMs + this.#ttlMs;
      if (exp < earliestExpiry) earliestExpiry = exp;
    }
    if (Number.isFinite(earliestExpiry)) {
      await storage.setAlarm(earliestExpiry);
    }
  }
}
