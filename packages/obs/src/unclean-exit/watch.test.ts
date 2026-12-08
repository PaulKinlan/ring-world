import type { ObsContext, ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Hub, startHub } from '../hub.ts';
import { initObs, obs, stopObs } from '../recorder.ts';
import type { Sink } from '../sink.ts';
import {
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

function makeHub(session: string, address = 'seed:00000000000000ff/tavu/10,20') {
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
  });
  hub.addSink(sink);
  return { hub, records };
}

let activeHub: Hub | undefined;
let stopWatch: (() => void) | undefined;

afterEach(() => {
  stopWatch?.();
  stopWatch = undefined;
  activeHub?.stop();
  activeHub = undefined;
  stopObs();
  vi.useRealTimers();
});

describe('watchUncleanExit (unit)', () => {
  it('emits session.unclean-exit for a leftover marker and clears it', () => {
    const storage = memoryStorage();
    storage.setItem(
      `${MARKER_PREFIX}dead-tab`,
      JSON.stringify({
        v: 1,
        session: 'prior-sess',
        address: 'seed:00000000000000aa/kalo/100,-50',
        at: 1_700_000_000_000,
        memory: { jsHeapUsedBytes: 42_000_000, 'mem.ua.bytes': 64_000_000 },
      }),
    );

    const { hub, records } = makeHub('new-sess');
    activeHub = hub;
    const target = new EventTarget();
    stopWatch = watchUncleanExit(hub, { storage, target, locks: null, tabId: 'live-tab' });
    hub.flush();

    expect(storage.getItem(`${MARKER_PREFIX}dead-tab`)).toBeNull();
    expect(storage.getItem(`${MARKER_PREFIX}live-tab`)).not.toBeNull();

    const ev = records.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    expect(ev).toBeDefined();
    expect(ev?.k === 'event' && ev.d).toEqual({
      session: 'prior-sess',
      address: 'seed:00000000000000aa/kalo/100,-50',
      at: 1_700_000_000_000,
      memory: { jsHeapUsedBytes: 42_000_000, 'mem.ua.bytes': 64_000_000 },
    });
  });

  it('clears the marker on pagehide so a normal reload emits no record, and restores on BFCache pageshow', () => {
    const storage = memoryStorage();
    const target = new EventTarget();
    const { hub, records } = makeHub('sess-1');
    activeHub = hub;
    stopWatch = watchUncleanExit(hub, { storage, target, locks: null, tabId: 'tab-1' });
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

    // Next session starts cleanly with zero unclean-exit events.
    stopWatch();
    hub.stop();
    stopObs();

    const next = makeHub('sess-2');
    activeHub = next.hub;
    stopWatch = watchUncleanExit(next.hub, { storage, target: new EventTarget(), locks: null });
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

    stopWatch = watchUncleanExit(hub, {
      storage,
      target,
      locks: null,
      now: () => clock,
      tabId: 'beat-tab',
    });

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
    stopWatch = watchUncleanExit(hub, {
      storage,
      target: new EventTarget(),
      locks: mockLocks,
      tabId: 'tab-2',
    });
    await Promise.resolve();
    hub.flush();

    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);
    expect(storage.getItem(`${MARKER_PREFIX}sibling`)).not.toBeNull();
  });

  it('scrubs leftover marker addresses via scrubText and ignores corrupt JSON or throwing storage', () => {
    const storage = memoryStorage();
    storage.setItem(`${MARKER_PREFIX}corrupt`, '{not-json');
    storage.setItem(
      `${MARKER_PREFIX}secret`,
      JSON.stringify({
        v: 1,
        session: 'old',
        address: 'https://arcward.app/r/amber/tavu/1,2?token=supersecret',
        at: 1_700_000_000_000,
      }),
    );

    const { hub, records } = makeHub('clean-sess');
    activeHub = hub;
    stopWatch = watchUncleanExit(hub, {
      storage,
      target: new EventTarget(),
      locks: null,
      tabId: 'ok-tab',
    });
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
});
