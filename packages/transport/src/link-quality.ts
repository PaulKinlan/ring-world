// Deterministic multiplayer connection quality telemetry (EWMA RTT, jitter, sliding packet loss)
// and seeded capped exponential reconnect backoff (`@arcward/transport`).
// Zero `Math.random`, zero `Date.now`, fixed ring buffers (zero per-sample allocations).

export type LinkHealthState = 'excellent' | 'good' | 'degraded' | 'offline';

export interface LinkQualitySnapshot {
  readonly state: LinkHealthState;
  readonly rttMs: number;
  readonly jitterMs: number;
  readonly minRttMs: number;
  readonly maxRttMs: number;
  readonly packetLossPct: number;
  readonly sampleCount: number;
  readonly windowSamples: number;
  readonly consecutiveTimeouts: number;
}

export interface LinkQualityOptions {
  /** Fixed sliding ring-buffer capacity for RTT and delivery outcomes (4..256, default 32). */
  readonly windowSize?: number;
  /** EWMA smoothing factor for RTT (0.05..0.8, default 0.2). */
  readonly alpha?: number;
  /** Consecutive ping timeouts before classifying link as `'offline'` (default 3). */
  readonly offlineTimeoutThreshold?: number;
  /** Initial connected flag (default true). */
  readonly connected?: boolean;
}

export interface ReconnectBackoffConfig {
  /** Initial reconnect delay in milliseconds (default 500). */
  readonly baseMs?: number;
  /** Maximum capped reconnect delay in milliseconds (default 30_000). */
  readonly maxMs?: number;
  /** Symmetric deterministic jitter fraction in `[0, 0.5]` (default 0.25). */
  readonly jitterFraction?: number;
  /** Deterministic PRNG seed for reproducible jitter across attempts (default 0x9e3779b9). */
  readonly seed?: number;
}

export interface ReconnectBackoffOptions extends ReconnectBackoffConfig {
  /** Zero-based retry attempt index (`0` = first retry). */
  readonly attempt: number;
}

export const DEFAULT_LINK_WINDOW_SIZE = 32;
export const DEFAULT_LINK_EWMA_ALPHA = 0.2;
export const DEFAULT_OFFLINE_TIMEOUT_THRESHOLD = 3;
export const DEFAULT_BACKOFF_BASE_MS = 500;
export const DEFAULT_BACKOFF_MAX_MS = 30_000;
export const DEFAULT_BACKOFF_JITTER = 0.25;
const DEFAULT_BACKOFF_SEED = 0x9e3779b9;

function round1(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (Math.abs(n) >= 1e15) return n + 0;
  return Math.round(n * 10) / 10 + 0;
}

/**
 * Pure deterministic 32-bit mix mapping `(seed, attempt)` -> signed unit float in `[-1, +1]`.
 * Zero `Math.random()` dependency so reconnect schedules are 100% reproducible in tests & replays.
 */
function deterministicSignedUnit(seed: number, attempt: number): number {
  let x = (Math.trunc(seed) ^ Math.imul(attempt + 1, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return (x / 0xffffffff) * 2 - 1;
}

/**
 * Computes a deterministic capped exponential backoff delay (ms) with symmetric seeded jitter.
 */
export function computeReconnectDelayMs(opts: ReconnectBackoffOptions): number {
  const o: Partial<ReconnectBackoffOptions> = opts && typeof opts === 'object' ? opts : {};
  const rawBase =
    typeof o.baseMs === 'number' && Number.isFinite(o.baseMs) && o.baseMs > 0
      ? o.baseMs
      : DEFAULT_BACKOFF_BASE_MS;
  const rawMax =
    typeof o.maxMs === 'number' && Number.isFinite(o.maxMs) && o.maxMs > 0
      ? o.maxMs
      : DEFAULT_BACKOFF_MAX_MS;
  const baseMs = Math.min(rawBase, rawMax);
  const maxMs = Math.max(rawBase, rawMax);
  const attempt =
    typeof o.attempt === 'number' && Number.isFinite(o.attempt) && o.attempt >= 0
      ? Math.floor(o.attempt)
      : 0;
  const jitterFraction =
    typeof o.jitterFraction === 'number' && Number.isFinite(o.jitterFraction)
      ? Math.max(0, Math.min(0.5, o.jitterFraction))
      : DEFAULT_BACKOFF_JITTER;
  const seed =
    typeof o.seed === 'number' && Number.isFinite(o.seed) ? o.seed : DEFAULT_BACKOFF_SEED;

  const expFactor = 2 ** Math.min(30, attempt);
  const uncapped = Math.min(maxMs, baseMs * expFactor);
  if (jitterFraction === 0) {
    return Math.round(uncapped);
  }
  const u = deterministicSignedUnit(seed, attempt);
  const jittered = Math.round(uncapped * (1 + u * jitterFraction));
  return Math.max(Math.round(baseMs), Math.min(Math.round(maxMs), jittered));
}

/** Stateful deterministic reconnect backoff scheduler with clean `reset()`. */
export class ReconnectBackoff {
  readonly #baseMs: number;
  readonly #maxMs: number;
  readonly #jitterFraction: number;
  readonly #seed: number;
  #attempts = 0;

  constructor(config: ReconnectBackoffConfig = {}) {
    const c = config && typeof config === 'object' ? config : {};
    this.#baseMs = c.baseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.#maxMs = c.maxMs ?? DEFAULT_BACKOFF_MAX_MS;
    this.#jitterFraction = c.jitterFraction ?? DEFAULT_BACKOFF_JITTER;
    this.#seed = c.seed ?? DEFAULT_BACKOFF_SEED;
  }

  get attempts(): number {
    return this.#attempts;
  }

  /** Returns the next reconnect delay (ms) and advances the retry attempt counter. */
  nextDelayMs(): number {
    const delay = computeReconnectDelayMs({
      baseMs: this.#baseMs,
      maxMs: this.#maxMs,
      jitterFraction: this.#jitterFraction,
      seed: this.#seed,
      attempt: this.#attempts,
    });
    this.#attempts += 1;
    return delay;
  }

  /** Resets the retry attempt counter (e.g. when a WebSocket connection opens cleanly). */
  reset(): void {
    this.#attempts = 0;
  }
}

/**
 * Fixed-memory EWMA RTT, RFC 3550-style jitter, and sliding packet-loss tracker.
 * Allocates two small typed ring buffers once on construction; zero allocations per sample.
 */
export class LinkQualityTracker {
  readonly #rttBuf: Float64Array;
  readonly #outcomeBuf: Uint8Array;
  readonly #windowSize: number;
  readonly #alpha: number;
  readonly #offlineTimeoutThreshold: number;

  #rttHead = 0;
  #rttCount = 0;
  #outcomeHead = 0;
  #outcomeCount = 0;
  #lossCountInWindow = 0;

  #ewmaRttMs = 0;
  #jitterMs = 0;
  #lastRttMs = 0;
  #hasRtt = false;
  #totalSamples = 0;
  #consecutiveTimeouts = 0;
  #connected: boolean;

  constructor(opts: LinkQualityOptions = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const size =
      typeof o.windowSize === 'number' && Number.isFinite(o.windowSize)
        ? Math.max(4, Math.min(256, Math.floor(o.windowSize)))
        : DEFAULT_LINK_WINDOW_SIZE;
    this.#windowSize = size;
    this.#rttBuf = new Float64Array(size);
    this.#outcomeBuf = new Uint8Array(size);
    this.#alpha =
      typeof o.alpha === 'number' && Number.isFinite(o.alpha)
        ? Math.max(0.05, Math.min(0.8, o.alpha))
        : DEFAULT_LINK_EWMA_ALPHA;
    this.#offlineTimeoutThreshold =
      typeof o.offlineTimeoutThreshold === 'number' &&
      Number.isFinite(o.offlineTimeoutThreshold) &&
      o.offlineTimeoutThreshold >= 1
        ? Math.floor(o.offlineTimeoutThreshold)
        : DEFAULT_OFFLINE_TIMEOUT_THRESHOLD;
    this.#connected = o.connected !== false;
  }

  /** Updates transport connection status without discarding prior telemetry until `reset()`. */
  setConnected(connected: boolean): void {
    this.#connected = Boolean(connected);
    if (this.#connected) {
      this.#consecutiveTimeouts = 0;
    }
  }

  /** Records a successful ping/pong RTT sample in milliseconds (ignores non-finite or negative values). */
  recordSample(rttMs: number): void {
    if (typeof rttMs !== 'number' || !Number.isFinite(rttMs) || rttMs < 0) return;
    this.#connected = true;
    this.#consecutiveTimeouts = 0;
    this.#totalSamples += 1;

    if (!this.#hasRtt) {
      this.#ewmaRttMs = rttMs;
      this.#jitterMs = 0;
      this.#hasRtt = true;
    } else {
      const delta = Math.abs(rttMs - this.#lastRttMs);
      this.#jitterMs += (delta - this.#jitterMs) / 16;
      this.#ewmaRttMs = this.#alpha * rttMs + (1 - this.#alpha) * this.#ewmaRttMs;
    }
    this.#lastRttMs = rttMs;

    this.#rttBuf[this.#rttHead] = rttMs;
    this.#rttHead = (this.#rttHead + 1) % this.#windowSize;
    if (this.#rttCount < this.#windowSize) this.#rttCount += 1;

    this.#pushOutcome(1);
  }

  /** Records a timed-out / dropped probe packet in the sliding delivery window. */
  recordTimeout(): void {
    this.#consecutiveTimeouts += 1;
    this.#pushOutcome(0);
  }

  /** Clears all rolling telemetry and restores connected state cleanly. */
  reset(connected = this.#connected): void {
    this.#rttBuf.fill(0);
    this.#outcomeBuf.fill(0);
    this.#rttHead = 0;
    this.#rttCount = 0;
    this.#outcomeHead = 0;
    this.#outcomeCount = 0;
    this.#lossCountInWindow = 0;
    this.#ewmaRttMs = 0;
    this.#jitterMs = 0;
    this.#lastRttMs = 0;
    this.#hasRtt = false;
    this.#totalSamples = 0;
    this.#consecutiveTimeouts = 0;
    this.#connected = Boolean(connected);
  }

  /** Returns a point-in-time snapshot of live connection health and RTT/jitter/loss metrics. */
  getSnapshot(): LinkQualitySnapshot {
    let minRtt = 0;
    let maxRtt = 0;
    if (this.#rttCount > 0) {
      minRtt = Number.POSITIVE_INFINITY;
      maxRtt = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < this.#rttCount; i++) {
        const v = this.#rttBuf[i] ?? 0;
        if (v < minRtt) minRtt = v;
        if (v > maxRtt) maxRtt = v;
      }
    }

    const packetLossPct =
      this.#outcomeCount > 0 ? (this.#lossCountInWindow / this.#outcomeCount) * 100 : 0;

    let state: LinkHealthState;
    if (
      !this.#connected ||
      this.#consecutiveTimeouts >= this.#offlineTimeoutThreshold ||
      (this.#outcomeCount >= 3 && packetLossPct >= 50)
    ) {
      state = 'offline';
    } else if (
      this.#ewmaRttMs > 200 ||
      this.#jitterMs > 50 ||
      packetLossPct >= 5 ||
      this.#consecutiveTimeouts >= 1
    ) {
      state = 'degraded';
    } else if (!this.#hasRtt || this.#ewmaRttMs > 80 || this.#jitterMs > 20 || packetLossPct > 0) {
      state = 'good';
    } else {
      state = 'excellent';
    }

    return {
      state,
      rttMs: round1(this.#ewmaRttMs),
      jitterMs: round1(this.#jitterMs),
      minRttMs: round1(minRtt),
      maxRttMs: round1(maxRtt),
      packetLossPct: round1(packetLossPct),
      sampleCount: this.#totalSamples,
      windowSamples: this.#rttCount,
      consecutiveTimeouts: this.#consecutiveTimeouts,
    };
  }

  #pushOutcome(acked: 0 | 1): void {
    if (this.#outcomeCount === this.#windowSize) {
      const evicted = this.#outcomeBuf[this.#outcomeHead];
      if (evicted === 0) this.#lossCountInWindow -= 1;
    } else {
      this.#outcomeCount += 1;
    }
    this.#outcomeBuf[this.#outcomeHead] = acked;
    if (acked === 0) this.#lossCountInWindow += 1;
    this.#outcomeHead = (this.#outcomeHead + 1) % this.#windowSize;
  }
}
