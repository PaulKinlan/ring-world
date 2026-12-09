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
    this.capacity = Number.isFinite(capacity) && capacity >= 0 ? capacity : 0;
    this.refillPerSecond =
      Number.isFinite(refillPerSecond) && refillPerSecond >= 0 ? refillPerSecond : 0;
    this.maxKeys = Number.isFinite(maxKeys) && maxKeys >= 1 ? Math.floor(maxKeys) : 1;
  }

  take(key: string, now: number): boolean {
    if (typeof key !== 'string' || this.capacity < 1) return false;
    const validNow = Number.isFinite(now);
    let b = this.#buckets.get(key);
    if (!b) {
      if (this.#buckets.size >= this.maxKeys) this.#evict(validNow ? now : Date.now());
      b = { tokens: this.capacity, at: validNow ? now : Date.now() };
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
    if (this.#buckets.size >= this.maxKeys) this.#buckets.clear();
  }
}
