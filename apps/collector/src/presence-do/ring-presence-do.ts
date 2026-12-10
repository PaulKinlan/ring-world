// Phase-2 `RingPresenceDO`: ring-wide coarse sector heartbeat & constellation aggregator
// (`docs/design/37-mcp-webmcp-and-shared-worlds.md`, `docs/design/32-telemetry-privacy.md`).
//   - `POST   /heartbeat`                  -> upsert actor heartbeat (`TTL 180 s`, `'stealth'` default)
//   - `DELETE /heartbeat?authorId=<id>`    -> clean sign-off removal
//   - `GET    /constellations?hideAgents=1` -> sector constellations & active human/agent counts
//
// Privacy & safety guarantees:
//   1. Default visibility is `'stealth'` (zero public sector disclosure unless opted into `'public'`/`'rally'`).
//   2. `exactPos` is strictly stripped unless `visibility === 'rally'`.
//   3. Closed activity enum + mandatory `agent:` prefix discipline (zero free text, zero spoofing).
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { parseAuthorId, parseRingKey } from '../routes/world-validate.ts';
import {
  type DoStateLike,
  type ExactRallyPos,
  isPresenceActivity,
  isPresenceVisibility,
  MAX_SHARD_TEXT_BYTES,
  PRESENCE_HEARTBEAT_TTL_MS,
  type PresenceActivity,
  type PresenceVisibility,
  parseSectorKey,
  type RingConstellationsResponse,
  type RingPresenceHeartbeat,
  ringPresenceDoId,
  type SectorConstellation,
  validatePresenceAuthor,
} from './types.ts';

export { ringPresenceDoId };

const STORAGE_KEY_HEARTBEATS = 'v1:heartbeats';
const MAX_STORED_HEARTBEATS = 4_096;

export interface RingPresenceDoOptions {
  readonly ringKey?: string;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly limiter?: RateLimiter;
}

const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

type OptionalAlarmDeleteStorage = NonNullable<DoStateLike['storage']> & {
  deleteAlarm?: () => Promise<void>;
};

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  return res;
}

function noStoreMethodNotAllowed(allow: string): Response {
  const res = methodNotAllowed(allow);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  return res;
}

function parseBoolParam(raw: string | null): boolean {
  const v = (raw ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function parseExactRallyPos(raw: unknown): ExactRallyPos | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const ts0 = own(p, 'ts0');
  const s = own(p, 's');
  const u = own(p, 'u');
  const h = own(p, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isSafeInteger(ts0) ||
    ts0 < INT32_MIN ||
    ts0 > INT32_MAX ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    Math.abs(s) > 1e6 ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    Math.abs(u) > 1e10 ||
    typeof h !== 'number' ||
    !Number.isFinite(h) ||
    h < -20_000 ||
    h > 500_000
  ) {
    return null;
  }
  return {
    ts0: normZero(ts0),
    s: normZero(s),
    u: normZero(u),
    h: normZero(h),
  };
}

function sanitizeStoredHeartbeat(raw: unknown): RingPresenceHeartbeat | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const author = validatePresenceAuthor(r.authorId, r.actorKind);
  if (!author) return null;
  const sectorKey = parseSectorKey(r.sectorKey);
  if (!sectorKey) return null;
  if (!isPresenceVisibility(r.visibility)) return null;
  if (!isPresenceActivity(r.activity)) return null;
  if (typeof r.updatedAtMs !== 'number' || !Number.isFinite(r.updatedAtMs)) return null;
  const exactPos =
    r.visibility === 'rally' && r.exactPos !== undefined
      ? (parseExactRallyPos(r.exactPos) ?? undefined)
      : undefined;
  return {
    authorId: author.authorId,
    actorKind: author.actorKind,
    visibility: r.visibility,
    sectorKey,
    activity: r.activity,
    ...(exactPos ? { exactPos } : {}),
    updatedAtMs: r.updatedAtMs,
  };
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

  #ringKey: string;
  #loaded = false;
  #loadingPromise: Promise<void> | null = null;
  readonly #heartbeats = new Map<string, RingPresenceHeartbeat>();

  constructor(state: DoStateLike, opts: RingPresenceDoOptions = {}) {
    const safeOpts: RingPresenceDoOptions =
      opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
    this.#state = state;
    this.#ringKey = safeOpts.ringKey ? (parseRingKey(safeOpts.ringKey) ?? '') : '';
    this.#ttlMs =
      typeof safeOpts.ttlMs === 'number' && Number.isFinite(safeOpts.ttlMs) && safeOpts.ttlMs > 0
        ? safeOpts.ttlMs
        : PRESENCE_HEARTBEAT_TTL_MS;
    this.#now = safeOpts.now ?? (() => Date.now());
    // Heartbeats arrive every 30-60s; allow 6 burst + 0.2/s per author.
    this.#limiter = safeOpts.limiter ?? new RateLimiter(6, 0.2);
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

    let totalHumans = 0;
    let totalAgents = 0;

    interface SectorAccum {
      humanCount: number;
      agentCount: number;
      activityCounts: Map<PresenceActivity, number>;
      rallyPoints: SectorConstellation['rallyPoints'][number][];
    }
    const sectors = new Map<string, SectorAccum>();

    for (const hb of this.#heartbeats.values()) {
      if (hb.actorKind === 'agent') {
        totalAgents += 1;
        if (hideAgents) continue;
      } else {
        totalHumans += 1;
      }
      // Privacy default: 'stealth' actors are never disclosed in sector constellations.
      if (hb.visibility === 'stealth') continue;

      let acc = sectors.get(hb.sectorKey);
      if (!acc) {
        acc = { humanCount: 0, agentCount: 0, activityCounts: new Map(), rallyPoints: [] };
        sectors.set(hb.sectorKey, acc);
      }
      if (hb.actorKind === 'agent') acc.agentCount += 1;
      else acc.humanCount += 1;
      acc.activityCounts.set(hb.activity, (acc.activityCounts.get(hb.activity) ?? 0) + 1);
      if (hb.visibility === 'rally' && hb.exactPos) {
        acc.rallyPoints.push({
          authorId: hb.authorId,
          actorKind: hb.actorKind,
          activity: hb.activity,
          pos: hb.exactPos,
        });
      }
    }

    const sectorList: SectorConstellation[] = [];
    for (const [sectorKey, acc] of sectors.entries()) {
      let primaryActivity: PresenceActivity = 'exploring';
      let bestCount = -1;
      for (const [act, count] of acc.activityCounts.entries()) {
        if (count > bestCount || (count === bestCount && act < primaryActivity)) {
          primaryActivity = act;
          bestCount = count;
        }
      }
      acc.rallyPoints.sort((a, b) => a.authorId.localeCompare(b.authorId));
      sectorList.push({
        sectorKey,
        humanCount: acc.humanCount,
        agentCount: acc.agentCount,
        primaryActivity,
        rallyPoints: acc.rallyPoints,
      });
    }
    sectorList.sort(
      (a, b) =>
        b.humanCount + b.agentCount - (a.humanCount + a.agentCount) ||
        a.sectorKey.localeCompare(b.sectorKey),
    );

    return {
      ringKey: this.#ringKey,
      totalHumans,
      totalAgents: hideAgents ? 0 : totalAgents,
      visibleClusters: sectorList.length,
      hideAgents,
      sectors: sectorList,
    };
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
    const author = validatePresenceAuthor(own(body, 'authorId'), own(body, 'actorKind'));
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

    this.#pruneExpired(nowMs);
    if (!this.#heartbeats.has(author.authorId) && this.#heartbeats.size >= MAX_STORED_HEARTBEATS) {
      // Evict oldest heartbeat when full.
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

    const record: RingPresenceHeartbeat = {
      authorId: author.authorId,
      actorKind: author.actorKind,
      visibility,
      sectorKey,
      activity: rawActivity,
      ...(exactPos ? { exactPos } : {}),
      updatedAtMs: nowMs,
    };
    this.#heartbeats.set(author.authorId, record);
    await this.#persist();
    await this.#scheduleNextAlarm();

    return noStoreJson({
      ok: true,
      ttlMs: this.#ttlMs,
      visibility: record.visibility,
      exactPosStored: Boolean(record.exactPos),
    });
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
