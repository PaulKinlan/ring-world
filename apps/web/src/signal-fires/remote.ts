// Client-side collector HTTP sync for shared signal fires (`/r/:ring/fires`, task #4927,
// design 52). Strictly silent (zero network requests, zero timers) outside shared worlds
// (`/w/<ring>` or `app.route?.kind === 'shared'`).
import type { RingPos } from '@arcward/core';
import type { FireStorage, SharedFireRecord } from './model.ts';

/** Poll cadence aligned with collector `Cache-Control: public, max-age=60`. */
export const SIGNAL_FIRES_POLL_INTERVAL_MS = 60_000;
const PLAYER_ID_STORAGE_KEY = 'arcward.signal-fires.player-id.v1';
const PLAYER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SharedFireRouteApp {
  readonly route?: { readonly kind?: string } | null;
}

export type SharedFireMutationResult =
  | { readonly ok: true; readonly fire: SharedFireRecord }
  | {
      readonly ok: false;
      readonly kind: 'rejected';
      readonly code: string;
      readonly error: string;
      readonly status: number;
    }
  | { readonly ok: false; readonly kind: 'unavailable'; readonly error: string };

export interface SharedSignalFiresClient {
  readonly isShared: boolean;
  setRing(ringKey: string | null): void;
  pollNow(): Promise<boolean>;
  light(ringKey: string, pos: RingPos): Promise<SharedFireMutationResult>;
  feed(ringKey: string, fireId: string): Promise<SharedFireMutationResult>;
  stop(): void;
}

export interface CreateSharedSignalFiresClientOptions {
  readonly isShared: boolean;
  readonly storage?: FireStorage | null;
  readonly fetchImpl?: FetchLike | null;
  readonly origin?: string;
  readonly pollIntervalMs?: number;
  readonly onFires?: (ringKey: string, fires: SharedFireRecord[], serverTimeS: number) => void;
  readonly onError?: (err: unknown) => void;
}

/**
 * Shared world detection matching `detectSharedEchoWorld`:
 * prefers explicit `app.route?.kind === 'shared'`, otherwise falls back to `/w/` path prefix.
 * Bare `/` and untouched `/r/<ring>` always return `false`.
 */
export function detectSharedSignalFiresWorld(
  app: SharedFireRouteApp | null | undefined,
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '/',
): boolean {
  if (app && typeof app === 'object' && Object.hasOwn(app, 'route')) {
    const route = app.route;
    if (route && typeof route === 'object' && Object.hasOwn(route, 'kind')) {
      return route.kind === 'shared';
    }
  }
  return pathname === '/w' || pathname.startsWith('/w/');
}

function generateAuthorId(): string {
  const bytes = new Uint8Array(12);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `sf-${hex}`;
}

export function loadOrCreateSignalFireAuthorId(storage: FireStorage | null | undefined): string {
  try {
    const saved = storage?.getItem(PLAYER_ID_STORAGE_KEY);
    if (saved && PLAYER_ID_RE.test(saved)) return saved;
  } catch {
    // Ignore storage read failures and issue an ephemeral id.
  }
  const created = generateAuthorId();
  try {
    storage?.setItem(PLAYER_ID_STORAGE_KEY, created);
  } catch {
    // Ignore storage write failures (private browsing / quota).
  }
  return created;
}

function parseServerFire(raw: unknown): SharedFireRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = obj.id;
  const litAtS = obj.litAtS;
  const burnsOutAtS = obj.burnsOutAtS;
  const pos = obj.pos;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (typeof litAtS !== 'number' || !Number.isFinite(litAtS)) return null;
  if (typeof burnsOutAtS !== 'number' || !Number.isFinite(burnsOutAtS) || burnsOutAtS <= litAtS) {
    return null;
  }
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return null;
  const p = pos as Record<string, unknown>;
  if (
    typeof p.ts0 !== 'number' ||
    !Number.isFinite(p.ts0) ||
    typeof p.s !== 'number' ||
    !Number.isFinite(p.s) ||
    typeof p.u !== 'number' ||
    !Number.isFinite(p.u) ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  return {
    id,
    pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h },
    litAtS,
    burnsOutAtS,
  };
}

function defaultFetch(): FetchLike | null {
  if (typeof globalThis.fetch !== 'function') return null;
  return (input, init) => globalThis.fetch(input, init);
}

export function createSharedSignalFiresClient(
  opts: CreateSharedSignalFiresClientOptions,
): SharedSignalFiresClient {
  if (!opts.isShared) {
    return {
      isShared: false,
      setRing() {},
      async pollNow() {
        return false;
      },
      async light() {
        return { ok: false, kind: 'unavailable', error: 'not a shared world' };
      },
      async feed() {
        return { ok: false, kind: 'unavailable', error: 'not a shared world' };
      },
      stop() {},
    };
  }

  const fetchImpl = opts.fetchImpl === undefined ? defaultFetch() : opts.fetchImpl;
  const origin = opts.origin ?? '';
  const pollIntervalMs = opts.pollIntervalMs ?? SIGNAL_FIRES_POLL_INTERVAL_MS;
  const authorId = loadOrCreateSignalFireAuthorId(opts.storage);

  let stopped = false;
  let activeRingKey: string | null = null;
  let pollController: AbortController | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const collectionUrl = (ringKey: string): string =>
    `${origin}/r/${encodeURIComponent(ringKey)}/fires`;

  const feedUrl = (ringKey: string, fireId: string): string =>
    `${origin}/r/${encodeURIComponent(ringKey)}/fires/${encodeURIComponent(fireId)}/feed`;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const pollNow = async (): Promise<boolean> => {
    const requestedRing = activeRingKey;
    if (stopped || !requestedRing || !fetchImpl) return false;
    pollController?.abort();
    const controller = new AbortController();
    pollController = controller;
    try {
      const res = await fetchImpl(collectionUrl(requestedRing), {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) return false;
      const body = (await res.json()) as Record<string, unknown> | null;
      if (stopped || activeRingKey !== requestedRing) return false;
      if (body?.ok !== true || !Array.isArray(body.fires)) return false;
      const fires: SharedFireRecord[] = [];
      for (const item of body.fires) {
        const parsed = parseServerFire(item);
        if (parsed) fires.push(parsed);
      }
      const serverTimeS =
        typeof body.serverTimeS === 'number' && Number.isFinite(body.serverTimeS)
          ? body.serverTimeS
          : Date.now() / 1000;
      opts.onFires?.(requestedRing, fires, serverTimeS);
      return true;
    } catch (err) {
      if ((err as { name?: string } | null)?.name !== 'AbortError') {
        opts.onError?.(err);
      }
      return false;
    } finally {
      if (pollController === controller) {
        pollController = null;
      }
    }
  };

  const mutate = async (url: string, jsonBody: string): Promise<SharedFireMutationResult> => {
    if (stopped || !fetchImpl) {
      return { ok: false, kind: 'unavailable', error: 'collector fetch unavailable' };
    }
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Arcward-Player-Id': authorId,
        },
        body: jsonBody,
      });
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.ok && data?.ok === true) {
        const parsed = parseServerFire(data.fire);
        if (parsed) return { ok: true, fire: parsed };
        return { ok: false, kind: 'unavailable', error: 'malformed server fire payload' };
      }
      if (res.status >= 400 && res.status < 500) {
        return {
          ok: false,
          kind: 'rejected',
          code: typeof data?.code === 'string' ? data.code : 'rejected',
          error: typeof data?.error === 'string' ? data.error : `rejected (${res.status})`,
          status: res.status,
        };
      }
      return {
        ok: false,
        kind: 'unavailable',
        error: typeof data?.error === 'string' ? data.error : `server error (${res.status})`,
      };
    } catch (err) {
      opts.onError?.(err);
      return {
        ok: false,
        kind: 'unavailable',
        error: err instanceof Error ? err.message : 'network error',
      };
    }
  };

  const setRing = (ringKey: string | null): void => {
    if (stopped) return;
    if (ringKey === activeRingKey) return;
    activeRingKey = ringKey;
    pollController?.abort();
    pollController = null;
    clearTimer();
    if (!ringKey) return;
    void pollNow();
    if (pollIntervalMs > 0) {
      timer = setInterval(() => {
        void pollNow();
      }, pollIntervalMs);
    }
  };

  return {
    isShared: true,
    setRing,
    pollNow,
    light(ringKey, pos) {
      // Strictly `{ pos }` only — extra fields are refused by collector validation.
      const payload = JSON.stringify({
        pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
      });
      return mutate(collectionUrl(ringKey), payload);
    },
    feed(ringKey, fireId) {
      return mutate(feedUrl(ringKey, fireId), '{}');
    },
    stop() {
      if (stopped) return;
      stopped = true;
      activeRingKey = null;
      clearTimer();
      pollController?.abort();
      pollController = null;
    },
  };
}
