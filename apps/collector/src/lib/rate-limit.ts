/**
 * A per-session token bucket. It lives in the isolate's memory, so on Cloudflare it
 * limits each session per isolate, which is enough to stop a runaway client loop;
 * a global limit would need the Rate Limiting binding or a Durable Object.
 */
export class RateLimiter {
  readonly #buckets = new Map<string, { tokens: number; at: number }>();
  readonly capacity: number;
  readonly refillPerSecond: number;
  readonly maxKeys: number;
  constructor(capacity: number, refillPerSecond: number, maxKeys = 10_000) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.maxKeys = maxKeys;
  }

  take(key: string, now: number): boolean {
    let b = this.#buckets.get(key);
    if (!b) {
      if (this.#buckets.size >= this.maxKeys) this.#evict(now);
      b = { tokens: this.capacity, at: now };
      this.#buckets.set(key, b);
    }
    b.tokens = Math.min(this.capacity, b.tokens + ((now - b.at) / 1000) * this.refillPerSecond);
    b.at = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  #evict(now: number): void {
    const full = this.capacity / this.refillPerSecond;
    for (const [k, b] of this.#buckets) {
      if ((now - b.at) / 1000 >= full) this.#buckets.delete(k);
    }
    if (this.#buckets.size >= this.maxKeys) this.#buckets.clear();
  }
}
