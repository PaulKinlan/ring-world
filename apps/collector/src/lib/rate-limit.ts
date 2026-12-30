import { networkPrefix } from './client-network.ts';
import { stripControlChars } from './privacy.ts';

const ONE_HOUR_MS = 3_600_000;
const MAX_CLIENT_IP_LEN = 64;
const MAX_RATE_LIMIT_KEY_LEN = 128;

/** Sanitizes and bounds a rate-limit key so control characters or oversized inputs never reach bindings. */
export function sanitizeRateLimitKey(raw: string, fallback = 'anonymous'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = stripControlChars(raw).trim().slice(0, MAX_RATE_LIMIT_KEY_LEN);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Extracts the Cloudflare-verified client IP from `CF-Connecting-IP`. Caller-controlled
 * headers (`X-Forwarded-For`, `X-Arcward-Author-Id`) are ignored so rotated headers cannot
 * bypass per-IP rate limits when edge IP metadata is present.
 */
export function extractClientIp(request: Request): string | null {
  const raw = request.headers?.get('CF-Connecting-IP');
  if (typeof raw !== 'string') return null;
  if (raw.length > MAX_CLIENT_IP_LEN) return null;
  // Trim boundary controls without joining digits across malformed interior bytes.
  const ip = raw.replace(/^[\s\x7f]+|[\s\x7f]+$/g, '');
  return ip || null;
}

/** One bucket per IPv4 address or IPv6 /48, with a shared anonymous fallback. */
export function clientIpRateKey(request: Request): string {
  const ip = extractClientIp(request);
  const prefix = ip && networkPrefix(ip, 32);
  return prefix ? `ip:${prefix}` : 'ip:anonymous';
}

/** Evicts the least-recently-used key(s) from a Map until `map.size < maxKeys`. */
function evictOldestLru<V>(map: Map<string, V>, maxKeys: number): void {
  while (map.size >= maxKeys) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * A per-session token bucket in isolate memory. Used as a fast synchronous first filter
 * in front of the shared Workers Rate Limiting bindings (`wrangler.jsonc` `ratelimits`)
 * so saturated keys are rejected locally before crossing isolates (threat model 40, rule S2).
 */
export class RateLimiter {
  readonly #buckets = new Map<string, { tokens: number; at: number }>();
  readonly capacity: number;
  readonly refillPerSecond: number;
  readonly maxKeys: number;
  constructor(capacity: number, refillPerSecond: number, maxKeys = 10_000) {
    this.capacity = Number.isFinite(capacity) && capacity >= 0 ? capacity : 0;
    this.refillPerSecond =
      Number.isFinite(refillPerSecond) && refillPerSecond >= 0 ? refillPerSecond : 0;
    this.maxKeys = Number.isFinite(maxKeys) && maxKeys >= 1 ? Math.floor(maxKeys) : 1;
  }

  hasToken(key: string, now: number): boolean {
    if (typeof key !== 'string' || this.capacity < 1) return false;
    const b = this.#buckets.get(key);
    if (!b) return true;
    const safeNow = Number.isFinite(now) ? now : b.at;
    const elapsedS = Math.max(0, (safeNow - b.at) / 1000);
    return Math.min(this.capacity, b.tokens + elapsedS * this.refillPerSecond) >= 1;
  }

  take(key: string, now: number): boolean {
    if (typeof key !== 'string' || this.capacity < 1) return false;
    const validNow = Number.isFinite(now);
    let b = this.#buckets.get(key);
    if (!b) {
      if (this.#buckets.size >= this.maxKeys) this.#evict(validNow ? now : Date.now());
      b = { tokens: this.capacity, at: validNow ? now : Date.now() };
      this.#buckets.set(key, b);
    } else {
      // Promote active keys to MRU so inactive/oldest buckets are evicted first.
      this.#buckets.delete(key);
      this.#buckets.set(key, b);
    }
    const safeNow = validNow ? now : b.at;
    const elapsedS = Math.max(0, (safeNow - b.at) / 1000);
    b.tokens = Math.min(this.capacity, b.tokens + elapsedS * this.refillPerSecond);
    if (safeNow > b.at) b.at = safeNow;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  #evict(now: number): void {
    if (this.refillPerSecond > 0) {
      const full = this.capacity / this.refillPerSecond;
      for (const [k, b] of this.#buckets) {
        if ((now - b.at) / 1000 >= full) this.#buckets.delete(k);
      }
    }
    evictOldestLru(this.#buckets, this.maxKeys);
  }
}

export type HourlyActorKind = 'human' | 'agent';

/** Sliding 1-hour per-key quota limiter with LRU eviction when `maxKeys` is reached. */
export class HourlyQuotaLimiter {
  readonly #buckets = new Map<string, number[]>();
  readonly #humanLimit: number;
  readonly #agentLimit: number;
  readonly #maxKeys: number;

  constructor(humanLimit: number, agentLimit: number, maxKeys = 10_000) {
    this.#humanLimit =
      typeof humanLimit === 'number' && Number.isFinite(humanLimit)
        ? Math.max(1, Math.floor(humanLimit))
        : 1;
    this.#agentLimit =
      typeof agentLimit === 'number' && Number.isFinite(agentLimit)
        ? Math.max(1, Math.floor(agentLimit))
        : 1;
    this.#maxKeys =
      typeof maxKeys === 'number' && Number.isFinite(maxKeys)
        ? Math.max(1, Math.floor(maxKeys))
        : 10_000;
  }

  limitFor(kind: HourlyActorKind): number {
    return kind === 'agent' ? this.#agentLimit : this.#humanLimit;
  }

  allow(key: string, kind: HourlyActorKind, nowMs: number): boolean {
    if (typeof key !== 'string' || key.length === 0) return false;
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const limit = this.limitFor(kind);
    const cutoff = safeNow - ONE_HOUR_MS;
    let list = this.#buckets.get(key);
    if (!list) {
      if (this.#buckets.size >= this.#maxKeys) this.#evict(cutoff);
      list = [];
      this.#buckets.set(key, list);
    } else {
      // Promote active keys to MRU so oldest inactive buckets are evicted first.
      this.#buckets.delete(key);
      this.#buckets.set(key, list);
    }
    while (list.length > 0 && (list[0] ?? 0) <= cutoff) {
      list.shift();
    }
    if (list.length >= limit) return false;
    list.push(safeNow);
    return true;
  }

  remaining(key: string, kind: HourlyActorKind, nowMs: number): number {
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const limit = this.limitFor(kind);
    const list = this.#buckets.get(key);
    if (!list) return limit;
    const cutoff = safeNow - ONE_HOUR_MS;
    let active = 0;
    for (const ts of list) {
      if (ts > cutoff) active += 1;
    }
    return Math.max(0, limit - active);
  }

  #evict(cutoff: number): void {
    for (const [k, list] of this.#buckets.entries()) {
      while (list.length > 0 && (list[0] ?? 0) <= cutoff) list.shift();
      if (list.length === 0) this.#buckets.delete(k);
    }
    evictOldestLru(this.#buckets, this.#maxKeys);
  }
}

export interface DualQuotaBucket {
  canTake(): boolean;
  take(): boolean;
}

export interface DualRateLimitBinding {
  readonly binding?: RateLimit;
  readonly key: string;
}

export interface DualRateLimitOptions {
  readonly identityMemory?: DualQuotaBucket;
  readonly ipMemory?: DualQuotaBucket;
  readonly identityBinding?: DualRateLimitBinding;
  readonly ipBinding?: DualRateLimitBinding;
}

export interface DualRateLimitOutcome {
  readonly allowed: boolean;
  readonly source?: 'memory' | 'binding';
  readonly scope?: 'identity' | 'ip';
}

/** Adapts an isolate-scoped `RateLimiter` to a non-mutating + mutating `DualQuotaBucket`. */
export function tokenBucketQuota(
  limiter: RateLimiter,
  key: string,
  nowMs: number,
): DualQuotaBucket {
  const safeKey = sanitizeRateLimitKey(key);
  return {
    canTake: () => limiter.hasToken(safeKey, nowMs),
    take: () => limiter.take(safeKey, nowMs),
  };
}

/** Adapts a sliding 1-hour `HourlyQuotaLimiter` to a non-mutating + mutating `DualQuotaBucket`. */
export function hourlyQuota(
  limiter: HourlyQuotaLimiter,
  key: string,
  kind: HourlyActorKind,
  nowMs: number,
): DualQuotaBucket {
  const safeKey = sanitizeRateLimitKey(key);
  return {
    canTake: () => limiter.remaining(safeKey, kind, nowMs) >= 1,
    take: () => limiter.allow(safeKey, kind, nowMs),
  };
}

async function limitBinding(entry: DualRateLimitBinding | undefined): Promise<boolean> {
  const binding = entry?.binding;
  if (!binding || typeof binding.limit !== 'function') return true;
  const key = sanitizeRateLimitKey(entry.key);
  try {
    const outcome = await binding.limit({ key });
    return Boolean(outcome?.success);
  } catch (err) {
    console.warn(
      JSON.stringify({
        arcward: 'ratelimit-binding-error',
        key,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    // Keep serving behind the already-checked in-memory filter on transient binding failures.
    return true;
  }
}

/**
 * Enforces both per-identity and per-IP rate limits across two layers:
 * 1. Cheap synchronous isolate-memory filter (`ipMemory` pre-check so rotated-ID floods never
 *    consume identity quota, followed by `identityMemory` and `ipMemory` consumption).
 * 2. Distributed Workers Rate Limiting bindings (`identityBinding` and `ipBinding`), both
 *    always consulted when bound in `env`.
 */
export async function checkDualRateLimit(
  opts: DualRateLimitOptions,
): Promise<DualRateLimitOutcome> {
  if (opts.ipMemory && !opts.ipMemory.canTake()) {
    return { allowed: false, source: 'memory', scope: 'ip' };
  }
  if (opts.identityMemory && !opts.identityMemory.take()) {
    return { allowed: false, source: 'memory', scope: 'identity' };
  }
  if (opts.ipMemory && !opts.ipMemory.take()) {
    return { allowed: false, source: 'memory', scope: 'ip' };
  }

  const hasIdBinding = Boolean(opts.identityBinding?.binding);
  const hasIpBinding = Boolean(opts.ipBinding?.binding);
  if (hasIdBinding || hasIpBinding) {
    const [idAllowed, ipAllowed] = await Promise.all([
      limitBinding(opts.identityBinding),
      limitBinding(opts.ipBinding),
    ]);
    if (!ipAllowed) {
      return { allowed: false, source: 'binding', scope: 'ip' };
    }
    if (!idAllowed) {
      return { allowed: false, source: 'binding', scope: 'identity' };
    }
  }

  return { allowed: true };
}
