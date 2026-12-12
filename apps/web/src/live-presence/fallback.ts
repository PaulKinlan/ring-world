// Graceful unavailable fallback tracker and pure utility helpers for `live-presence/client.ts`.
// Stops aggressive reconnect churn when WebSocket upgrades repeatedly fail (e.g. 404/503/offline).
import type { RingPos } from '@arcward/core';
import type { WebSocketFactory } from './wire.ts';

/** Default consecutive never-opened WebSocket upgrade failures before entering calm solo fallback. */
export const DEFAULT_MAX_CONNECT_FAILURES = 3;

const MAX_RECONNECT_DELAY_MS = 3_600_000;

export function clampReconnectDelayMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1_000;
  return Math.max(0, Math.min(MAX_RECONNECT_DELAY_MS, Math.floor(raw)));
}

export function hashString32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function defaultSocketFactory(): WebSocketFactory | null {
  const WS = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
  if (typeof WS !== 'function') return null;
  return (url: string) => new WS(url) as ReturnType<WebSocketFactory>;
}

export function defaultOrigin(): string {
  try {
    return globalThis.location?.origin ?? 'https://arcward.app';
  } catch {
    return 'https://arcward.app';
  }
}

export function randomEntityId(): number {
  const buf = new Uint16Array(1);
  try {
    globalThis.crypto?.getRandomValues?.(buf);
  } catch {
    // Fallback below.
  }
  const v = buf[0] ?? Math.floor(Math.random() * 65_534) + 1;
  return v === 0 ? 1 : v;
}

export function isValidPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Tracks consecutive never-opened WebSocket upgrade failures across presence and shard sockets.
 * Once every attempted socket exhausts `maxFailures` without opening, marks live presence as
 * `unavailable` so the client stops reconnect churn until wakeup, ring change, or online recovery.
 */
export class PresenceFallbackTracker {
  readonly #maxFailures: number;
  readonly #failures = new Map<string, number>();
  readonly #paused = new Set<string>();
  #unavailable = false;

  constructor(maxFailures: number = DEFAULT_MAX_CONNECT_FAILURES) {
    this.#maxFailures =
      typeof maxFailures === 'number' && Number.isFinite(maxFailures) && maxFailures >= 1
        ? Math.floor(maxFailures)
        : DEFAULT_MAX_CONNECT_FAILURES;
  }

  get unavailable(): boolean {
    return this.#unavailable;
  }

  isKeyPaused(key: string): boolean {
    return this.#unavailable || this.#paused.has(key);
  }

  recordOpen(key: string): void {
    this.#failures.delete(key);
    this.#paused.delete(key);
    this.#unavailable = false;
  }

  recordFailure(
    key: string,
    wasOpened: boolean,
    hasPendingOrOpenSockets: boolean,
  ): { readonly pausedKey: boolean; readonly becameUnavailable: boolean } {
    if (wasOpened) {
      this.#failures.delete(key);
      this.#paused.delete(key);
      return { pausedKey: false, becameUnavailable: false };
    }
    const next = (this.#failures.get(key) ?? 0) + 1;
    this.#failures.set(key, next);
    if (next < this.#maxFailures) {
      return { pausedKey: false, becameUnavailable: false };
    }
    this.#paused.add(key);
    const becameUnavailable = !hasPendingOrOpenSockets;
    if (becameUnavailable) {
      this.#unavailable = true;
    }
    return { pausedKey: true, becameUnavailable };
  }

  clearKey(key: string): void {
    this.#failures.delete(key);
    this.#paused.delete(key);
  }

  reset(): void {
    this.#failures.clear();
    this.#paused.clear();
    this.#unavailable = false;
  }
}
