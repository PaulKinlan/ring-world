import type { ObsContext, ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Hub, startHub } from '../hub.ts';
import { initObs, obs, stopObs } from '../recorder.ts';
import type { Sink } from '../sink.ts';
import {
  DEFAULT_STALE_MS,
  HEARTBEAT_MS,
  type LockLike,
  MARKER_PREFIX,
  parseMarker,
  watchUncleanExit,
} from './index.ts';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? (map.get(k) as string) : null;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

function makeHub(
  session: string,
  address = 'seed:00000000000000ff/tavu/10,20',
  allowCrashReplayUpload = false,
) {
  initObs({ thread: 'main', dev: false });
  const ctx: ObsContext = {
    build: 'test',
    gen: '1-dev',
    address,
    quality: 'high',
    gpu: 'test',
    session,
  };
  const records: ObsRecord[] = [];
  const sink: Sink = {
    name: 'capture',
    write(rs) {
      records.push(...rs);
    },
  };
  const hub = startHub({
    endpoint: '/_/obs',
    ctx,
    ports: [],
    flushMs: 60_000,
    telemetry: false,
    observePage: false,
    allowCrashReplayUpload,
  });
  hub.addSink(sink);
  return { hub, records };
}

let activeHub: Hub | undefined;
const stops: Array<() => void> = [];

afterEach(() => {
  while (stops.length > 0) stops.pop()?.();
  activeHub?.stop();
  activeHub = undefined;
  stopObs();
  vi.useRealTimers();
});

describe('watchUncleanExit (unit)', () => {
  it('emits session.unclean-exit for a stale leftover marker and clears it', () => {
    const storage = memoryStorage();
    const clock = 1_700_000_010_000;
    storage.setItem(
      `${MARKER_PREFIX}dead-tab`,
      JSON.stringify({
        v: 1,
        session: 'prior-sess',
        address: 'seed:00000000000000aa/kalo/100,-50',
        at: clock - DEFAULT_STALE_MS - 1000,
        memory: { jsHeapUsedBytes: 42_000_000, 'mem.ua.bytes': 64_000_000 },
      }),
    );

    const { hub, records } = makeHub('new-sess');
    activeHub = hub;
    const target = new EventTarget();
    stops.push(
      watchUncleanExit(hub, { storage, target, locks: null, now: () => clock, tabId: 'live-tab' }),
    );
    hub.flush();

    expect(storage.getItem(`${MARKER_PREFIX}dead-tab`)).toBeNull();
    expect(storage.getItem(`${MARKER_PREFIX}live-tab`)).not.toBeNull();

    const ev = records.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    expect(ev).toBeDefined();
    expect(ev?.k === 'event' && ev.d).toEqual({
      session: 'prior-sess',
      address: 'seed:00000000000000aa/kalo/100,-50',
      at: clock - DEFAULT_STALE_MS - 1000,
      memory: { jsHeapUsedBytes: 42_000_000, 'mem.ua.bytes': 64_000_000 },
    });
  });

  it('clears the marker on pagehide so a normal reload emits no record, and restores on BFCache pageshow', () => {
    const storage = memoryStorage();
    const target = new EventTarget();
    const { hub, records } = makeHub('sess-1');
    activeHub = hub;
    const stop1 = watchUncleanExit(hub, { storage, target, locks: null, tabId: 'tab-1' });
    stops.push(stop1);
    expect(storage.getItem(`${MARKER_PREFIX}tab-1`)).not.toBeNull();

    // Normal pagehide clears the marker.
    target.dispatchEvent(new Event('pagehide'));
    expect(storage.getItem(`${MARKER_PREFIX}tab-1`)).toBeNull();

    // BFCache restore re-writes the marker.
    const restoreEv = new Event('pageshow') as Event & { persisted: boolean };
    restoreEv.persisted = true;
    target.dispatchEvent(restoreEv);
    expect(storage.getItem(`${MARKER_PREFIX}tab-1`)).not.toBeNull();

    // Final pagehide before reload leaves no marker.
    target.dispatchEvent(new Event('pagehide'));
    expect(storage.getItem(`${MARKER_PREFIX}tab-1`)).toBeNull();

    stop1();
    hub.stop();
    stopObs();

    const next = makeHub('sess-2');
    activeHub = next.hub;
    stops.push(watchUncleanExit(next.hub, { storage, target: new EventTarget(), locks: null }));
    next.hub.flush();
    expect(next.records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual(
      [],
    );
    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);
  });

  it('refreshes the marker at most once a second with updated address and memory counters', () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    const storage = memoryStorage();
    const target = new EventTarget();
    const { hub } = makeHub('sess-beat', 'seed:0000000000000001');
    activeHub = hub;

    stops.push(
      watchUncleanExit(hub, {
        storage,
        target,
        locks: null,
        intervalMs: 100, // clamped to >= 1000 ms
        now: () => clock,
        tabId: 'beat-tab',
      }),
    );

    const initial = parseMarker(storage.getItem(`${MARKER_PREFIX}beat-tab`) ?? '');
    expect(initial?.at).toBe(1_700_000_000_000);
    expect(initial?.address).toBe('seed:0000000000000001');

    // Advance 500 ms (< 1 s): marker is not rewritten yet.
    clock += 500;
    hub.setContext({ address: 'seed:0000000000000002/kalo/50,60' });
    obs.count('mem.ua.bytes', 128_000_000);
    hub.flush();
    vi.advanceTimersByTime(500);
    expect(parseMarker(storage.getItem(`${MARKER_PREFIX}beat-tab`) ?? '')?.at).toBe(
      1_700_000_000_000,
    );

    // Advance past 1 s: marker refreshes with new timestamp, address, and memory figure.
    clock += HEARTBEAT_MS;
    vi.advanceTimersByTime(HEARTBEAT_MS);
    const updated = parseMarker(storage.getItem(`${MARKER_PREFIX}beat-tab`) ?? '');
    expect(updated?.at).toBe(1_700_000_001_500);
    expect(updated?.address).toBe('seed:0000000000000002/kalo/50,60');
    expect(updated?.memory?.['mem.ua.bytes']).toBe(128_000_000);
  });

  it('does not falsely report a live sibling tab when Web Locks are unavailable (locks: null)', () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    const storage = memoryStorage();
    const { hub, records } = makeHub('sibling-shared');
    activeHub = hub;

    // Two active watchers share localStorage with locks: null.
    stops.push(
      watchUncleanExit(hub, {
        storage,
        target: new EventTarget(),
        locks: null,
        now: () => clock,
        tabId: 'tab-a',
      }),
    );

    clock += 200;
    vi.advanceTimersByTime(200);

    stops.push(
      watchUncleanExit(hub, {
        storage,
        target: new EventTarget(),
        locks: null,
        now: () => clock,
        tabId: 'tab-b',
      }),
    );

    // Advance across several heartbeat intervals: tab-a keeps beating, so tab-b must never
    // delete tab-a's marker or emit a false unclean-exit event.
    for (let i = 0; i < 5; i++) {
      clock += HEARTBEAT_MS;
      vi.advanceTimersByTime(HEARTBEAT_MS);
    }
    hub.flush();

    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);
    expect(storage.getItem(`${MARKER_PREFIX}tab-a`)).not.toBeNull();
    expect(storage.getItem(`${MARKER_PREFIX}tab-b`)).not.toBeNull();
  });

  it('reports a recently crashed tab after staleMs when Web Locks are unavailable', () => {
    vi.useFakeTimers();
    let clock = 1_700_000_000_000;
    const storage = memoryStorage();

    // Fresh marker left behind 200 ms ago by a tab that just crashed (no longer beating).
    storage.setItem(
      `${MARKER_PREFIX}just-crashed`,
      JSON.stringify({
        v: 1,
        session: 'recent-crash',
        address: 'seed:00000000000000bb',
        at: clock - 200,
      }),
    );

    const { hub, records } = makeHub('reopened');
    activeHub = hub;
    stops.push(
      watchUncleanExit(hub, {
        storage,
        target: new EventTarget(),
        locks: null,
        now: () => clock,
        tabId: 'tab-new',
      }),
    );

    // Not reported immediately while ambiguous.
    hub.flush();
    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);

    // Once staleMs elapses with no heartbeat update, the dead marker is reported and removed.
    clock += DEFAULT_STALE_MS;
    vi.advanceTimersByTime(DEFAULT_STALE_MS);
    hub.flush();

    const ev = records.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    expect(ev?.k === 'event' && ev.d).toMatchObject({
      session: 'recent-crash',
      address: 'seed:00000000000000bb',
    });
    expect(storage.getItem(`${MARKER_PREFIX}just-crashed`)).toBeNull();
  });

  it('does not falsely report a live sibling tab whose Web Lock is still held', async () => {
    const storage = memoryStorage();
    const held = new Set<string>([`${MARKER_PREFIX}sibling`]);
    storage.setItem(
      `${MARKER_PREFIX}sibling`,
      JSON.stringify({
        v: 1,
        session: 'sibling-sess',
        address: 'seed:00000000000000ff',
        at: 1_700_000_000_000,
      }),
    );

    const mockLocks: LockLike = {
      async request(name, options, callback) {
        if (options.ifAvailable && held.has(name)) {
          await callback(null);
          return;
        }
        held.add(name);
        try {
          await callback({ name });
        } finally {
          held.delete(name);
        }
      },
    };

    const { hub, records } = makeHub('second-tab');
    activeHub = hub;
    stops.push(
      watchUncleanExit(hub, {
        storage,
        target: new EventTarget(),
        locks: mockLocks,
        tabId: 'tab-2',
      }),
    );
    await Promise.resolve();
    hub.flush();

    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);
    expect(storage.getItem(`${MARKER_PREFIX}sibling`)).not.toBeNull();
  });

  it('scrubs leftover marker addresses via scrubText and ignores corrupt JSON or throwing storage', () => {
    const storage = memoryStorage();
    const clock = 1_700_000_010_000;
    storage.setItem(`${MARKER_PREFIX}corrupt`, '{not-json');
    storage.setItem(
      `${MARKER_PREFIX}secret`,
      JSON.stringify({
        v: 1,
        session: 'old',
        address: 'https://arcward.app/r/amber/tavu/1,2?token=supersecret',
        at: clock - DEFAULT_STALE_MS - 1000,
      }),
    );

    const { hub, records } = makeHub('clean-sess');
    activeHub = hub;
    stops.push(
      watchUncleanExit(hub, {
        storage,
        target: new EventTarget(),
        locks: null,
        now: () => clock,
        tabId: 'ok-tab',
      }),
    );
    hub.flush();

    expect(storage.getItem(`${MARKER_PREFIX}corrupt`)).toBeNull();
    const ev = records.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    expect(ev?.k === 'event' && String(ev.d?.address)).not.toContain('supersecret');

    // Throwing storage never throws.
    const broken: Storage = {
      get length(): number {
        throw new Error('SecurityError');
      },
      clear() {
        throw new Error('SecurityError');
      },
      getItem() {
        throw new Error('SecurityError');
      },
      key() {
        throw new Error('SecurityError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    const stopBroken = watchUncleanExit(hub, {
      storage: broken,
      target: new EventTarget(),
      locks: null,
    });
    expect(() => stopBroken()).not.toThrow();
  });

  it('stores and emits crash replays only when attachCrashReplay is opted in and sanitizes payloads (#181)', () => {
    const clock = 1_700_000_020_000;

    // 1. Default (attachCrashReplay off): never writes replay and strips replay on emitted unclean-exit.
    const defaultStorage = memoryStorage();
    defaultStorage.setItem(
      `${MARKER_PREFIX}dead-default`,
      JSON.stringify({
        v: 1,
        session: 'dead-1',
        address: 'seed:01',
        at: clock - DEFAULT_STALE_MS - 1000,
        replay: 'QUJDREVGR0hJ',
      }),
    );
    const { hub: h1, records: r1 } = makeHub('s1');
    activeHub = h1;
    stops.push(
      watchUncleanExit(h1, {
        storage: defaultStorage,
        target: new EventTarget(),
        locks: null,
        now: () => clock,
        tabId: 'live-1',
        getCrashReplay: () => 'U0hPVUxEX05PVF9XUklURQ',
      }),
    );
    h1.flush();
    const ownDefault = parseMarker(defaultStorage.getItem(`${MARKER_PREFIX}live-1`) ?? '');
    expect(ownDefault?.replay).toBeUndefined();
    const ev1 = r1.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    expect(ev1?.k === 'event' && ev1.d?.replay).toBeUndefined();
    for (const s of stops.splice(0)) s();
    h1.stop();
    activeHub = undefined;
    stopObs();

    // 2. Opted in (`attachCrashReplay: true`): writes sanitized base64url replay and emits it on dead marker.
    const optStorage = memoryStorage();
    optStorage.setItem(
      `${MARKER_PREFIX}dead-opt`,
      JSON.stringify({
        v: 1,
        session: 'dead-2',
        address: 'seed:02',
        at: clock - DEFAULT_STALE_MS - 1000,
        replay: 'QVJBUkFCQ0RFRg',
      }),
    );
    const { hub: h2, records: r2 } = makeHub('s2', undefined, true);
    activeHub = h2;
    stops.push(
      watchUncleanExit(h2, {
        storage: optStorage,
        target: new EventTarget(),
        locks: null,
        now: () => clock,
        tabId: 'live-2',
        attachCrashReplay: true,
        getCrashReplay: () => 'VkFMSURfUkVwbGF5LTFfMg',
      }),
    );
    h2.flush();
    const ownOpt = parseMarker(optStorage.getItem(`${MARKER_PREFIX}live-2`) ?? '');
    expect(ownOpt?.replay).toBe('VkFMSURfUkVwbGF5LTFfMg');
    const ev2 = r2.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    expect(ev2?.k === 'event' && ev2.d?.replay).toBe('QVJBUkFCQ0RFRg');

    // Corrupt / non-base64url replay in parseMarker is dropped without invalidating the marker.
    const parsedBad = parseMarker(
      JSON.stringify({
        v: 1,
        session: 's',
        address: 'seed:03',
        at: clock,
        replay: 'has spaces and email@example.com',
      }),
    );
    expect(parsedBad?.session).toBe('s');
    expect(parsedBad?.replay).toBeUndefined();
  });

  it('guards non-finite and >int32 intervalMs/staleMs options against timer busy-loops (#1003)', () => {
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    try {
      const storage = memoryStorage();
      const clock = 1_700_000_050_000;
      storage.setItem(
        `${MARKER_PREFIX}dead-nan`,
        JSON.stringify({
          v: 1,
          session: 'dead-nan',
          address: 'seed:04',
          at: clock - DEFAULT_STALE_MS - 1000,
        }),
      );
      const { hub, records } = makeHub('nan-timer');
      activeHub = hub;
      stops.push(
        watchUncleanExit(hub, {
          storage,
          target: new EventTarget(),
          locks: null,
          now: () => clock,
          intervalMs: Number.NaN,
          staleMs: Number.NaN,
          tabId: 'live-nan',
        }),
      );
      hub.flush();

      const lastCall = intervalSpy.mock.calls[intervalSpy.mock.calls.length - 1];
      const delay = Number(lastCall?.[1]);
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBeGreaterThanOrEqual(HEARTBEAT_MS);
      expect(delay).toBeLessThanOrEqual(2_147_483_647);

      const ev = records.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
      expect(ev?.k === 'event' && ev.d?.session).toBe('dead-nan');
    } finally {
      intervalSpy.mockRestore();
    }
  });

  it('ignores non-finite now() in writeMarker and fences rapid pagehide/pageshow Web Locks races (#1659)', async () => {
    const storage = memoryStorage();
    const target = new EventTarget();
    let clock = Number.NaN;
    const lockCallbacks: Array<() => Promise<void>> = [];
    const released: number[] = [];
    const locks = {
      request(
        _name: string,
        _opts: { ifAvailable?: boolean },
        cb: (lock: unknown | null) => Promise<void> | void,
      ): Promise<void> {
        const idx = lockCallbacks.length;
        return new Promise<void>((done) => {
          lockCallbacks.push(async () => {
            await cb({});
            released.push(idx);
            done();
          });
        });
      },
    };
    const { hub } = makeHub('lock-race');
    activeHub = hub;
    const stop = watchUncleanExit(hub, {
      storage,
      target,
      locks,
      now: () => clock,
      tabId: 'race-tab',
    });
    stops.push(stop);

    // Non-finite clock must not write a corrupt marker.
    expect(storage.getItem(`${MARKER_PREFIX}race-tab`)).toBeNull();
    expect(lockCallbacks).toHaveLength(1);

    // Rapid pagehide -> pageshow before lock #0 callback settles: lock #0 must auto-release on arrival.
    clock = 1_700_000_060_000;
    target.dispatchEvent(new Event('pagehide'));
    const ps = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(ps, 'persisted', { value: true });
    target.dispatchEvent(ps);
    expect(lockCallbacks).toHaveLength(2);
    expect(parseMarker(storage.getItem(`${MARKER_PREFIX}race-tab`) ?? '')?.at).toBe(clock);

    // Stale lock #0 resolves immediately when granted because lockGen moved on.
    await lockCallbacks[0]?.();
    expect(released).toEqual([0]);

    // Current lock #1 stays held until stop().
    const p1 = lockCallbacks[1]?.();
    await Promise.resolve();
    expect(released).toEqual([0]);
    stop();
    await p1;
    expect(released).toEqual([0, 1]);
  });

  it('filters prototype/excess memory keys in parseMarker and ignores NaN now() in checkWithoutLocks', () => {
    expect(parseMarker('[]')).toBeUndefined();
    expect(
      parseMarker(JSON.stringify({ v: 1, session: 's'.repeat(300), address: 'seed:01', at: 1000 })),
    ).toBeUndefined();

    const parsed = parseMarker(
      '{"v":1,"session":"s1","address":"seed:01","at":1000,"memory":{"__proto__":99,"constructor":1,"prototype":2,"jsHeapUsedBytes":512}}',
    );
    expect(parsed?.memory).toEqual({ jsHeapUsedBytes: 512 });
    expect(Object.hasOwn(parsed?.memory ?? {}, '__proto__')).toBe(false);

    // checkWithoutLocks ignores NaN clock without scheduling setTimeout(..., NaN)
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const storage = memoryStorage();
      storage.setItem(
        `${MARKER_PREFIX}other-tab`,
        JSON.stringify({ v: 1, session: 's-other', address: 'seed:01', at: 1000 }),
      );
      const { hub } = makeHub('nan-check');
      activeHub = hub;
      setTimeoutSpy.mockClear();
      stops.push(
        watchUncleanExit(hub, {
          storage,
          target: new EventTarget(),
          locks: null,
          now: () => Number.NaN,
          tabId: 'cur-tab',
        }),
      );
      expect(setTimeoutSpy).not.toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });
});
