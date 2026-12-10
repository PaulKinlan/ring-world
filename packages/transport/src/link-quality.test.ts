import { describe, expect, it } from 'vitest';
import { computeReconnectDelayMs, LinkQualityTracker, ReconnectBackoff } from './link-quality.ts';
import {
  type WebSocketLike,
  WebSocketPort,
  WS_READY_CLOSED,
  WS_READY_CONNECTING,
  WS_READY_OPEN,
} from './ws-port.ts';

function createFakeSocket(initialState = WS_READY_CONNECTING) {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  let readyState = initialState;
  const sent: (string | ArrayBuffer | ArrayBufferView)[] = [];

  const ws: WebSocketLike = {
    get readyState() {
      return readyState;
    },
    send(data) {
      sent.push(data);
    },
    close() {
      readyState = WS_READY_CLOSED;
    },
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };

  return {
    ws,
    sent,
    emit(type: string, ev: unknown = {}) {
      if (type === 'open') readyState = WS_READY_OPEN;
      if (type === 'close') readyState = WS_READY_CLOSED;
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  };
}

describe('LinkQualityTracker', () => {
  it('computes EWMA RTT, RFC 3550 jitter, sliding min/max, and classifies all 4 link health tiers', () => {
    const tracker = new LinkQualityTracker({ windowSize: 8, alpha: 0.25 });

    // Connected with zero samples yet -> good
    expect(tracker.getSnapshot().state).toBe('good');

    // Low steady RTT -> excellent
    for (const rtt of [28, 30, 29, 31, 30]) {
      tracker.recordSample(rtt);
    }
    const exc = tracker.getSnapshot();
    expect(exc.state).toBe('excellent');
    expect(exc.sampleCount).toBe(5);
    expect(exc.windowSamples).toBe(5);
    expect(exc.minRttMs).toBe(28);
    expect(exc.maxRttMs).toBe(31);
    expect(exc.rttMs).toBeGreaterThan(28);
    expect(exc.rttMs).toBeLessThan(31);
    expect(exc.jitterMs).toBeLessThan(5);
    expect(exc.packetLossPct).toBe(0);

    // Moderate RTT -> good
    for (let i = 0; i < 8; i++) tracker.recordSample(130);
    const good = tracker.getSnapshot();
    expect(good.state).toBe('good');
    expect(good.windowSamples).toBe(8);
    // Sliding window evicted the earlier 28..31 ms samples cleanly
    expect(good.minRttMs).toBe(130);
    expect(good.maxRttMs).toBe(130);

    // High RTT or single timeout -> degraded
    tracker.recordTimeout();
    const deg = tracker.getSnapshot();
    expect(deg.state).toBe('degraded');
    expect(deg.consecutiveTimeouts).toBe(1);
    expect(deg.packetLossPct).toBeGreaterThan(10);

    // Consecutive timeouts reaching threshold -> offline
    tracker.recordTimeout();
    tracker.recordTimeout();
    const off = tracker.getSnapshot();
    expect(off.state).toBe('offline');
    expect(off.consecutiveTimeouts).toBe(3);

    // Invalid inputs are ignored cleanly
    tracker.recordSample(Number.NaN);
    tracker.recordSample(-10);
    tracker.recordSample(Number.POSITIVE_INFINITY);
    expect(tracker.getSnapshot().sampleCount).toBe(13);

    // Reset clears all telemetry
    tracker.reset(true);
    expect(tracker.getSnapshot()).toEqual({
      state: 'good',
      rttMs: 0,
      jitterMs: 0,
      minRttMs: 0,
      maxRttMs: 0,
      packetLossPct: 0,
      sampleCount: 0,
      windowSamples: 0,
      consecutiveTimeouts: 0,
    });
  });

  it('evicts old packet-loss outcomes when the fixed ring buffer wraps', () => {
    const tracker = new LinkQualityTracker({ windowSize: 4 });
    tracker.recordTimeout();
    tracker.recordTimeout();
    expect(tracker.getSnapshot().packetLossPct).toBe(100);

    // 4 clean samples completely flush the 4-slot outcome window
    for (let i = 0; i < 4; i++) tracker.recordSample(24);
    const snap = tracker.getSnapshot();
    expect(snap.packetLossPct).toBe(0);
    expect(snap.state).toBe('excellent');
  });
});

describe('computeReconnectDelayMs & ReconnectBackoff', () => {
  it('is 100% deterministic for identical seed + attempt and respects baseMs/maxMs caps', () => {
    const a = computeReconnectDelayMs({ baseMs: 500, maxMs: 10_000, attempt: 2, seed: 42 });
    const b = computeReconnectDelayMs({ baseMs: 500, maxMs: 10_000, attempt: 2, seed: 42 });
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(1_500);
    expect(a).toBeLessThanOrEqual(2_500);

    // Zero jitter -> exact powers of 2 capped cleanly at maxMs
    expect(
      computeReconnectDelayMs({ baseMs: 500, maxMs: 8_000, attempt: 0, jitterFraction: 0 }),
    ).toBe(500);
    expect(
      computeReconnectDelayMs({ baseMs: 500, maxMs: 8_000, attempt: 3, jitterFraction: 0 }),
    ).toBe(4_000);
    expect(
      computeReconnectDelayMs({ baseMs: 500, maxMs: 8_000, attempt: 99, jitterFraction: 0 }),
    ).toBe(8_000);

    const backoff = new ReconnectBackoff({
      baseMs: 250,
      maxMs: 4_000,
      jitterFraction: 0.2,
      seed: 1337,
    });
    const d0 = backoff.nextDelayMs();
    const d1 = backoff.nextDelayMs();
    const d2 = backoff.nextDelayMs();
    expect(backoff.attempts).toBe(3);
    expect(d0).toBeGreaterThanOrEqual(250);
    expect(d1).toBeGreaterThan(d0 * 1.1);
    expect(d2).toBeLessThanOrEqual(4_000);

    backoff.reset();
    expect(backoff.attempts).toBe(0);
    expect(backoff.nextDelayMs()).toBe(d0);
  });
});

describe('WebSocketPort additive link-quality & reconnect backoff wiring', () => {
  it('tracks open/close link state, RTT samples, timeouts, and resets backoff on open', () => {
    const fake = createFakeSocket(WS_READY_CONNECTING);
    const port = new WebSocketPort(fake.ws, {
      reconnectBackoff: { baseMs: 400, maxMs: 6_400, jitterFraction: 0 },
    });

    expect(port.getLinkQuality().state).toBe('offline');
    expect(port.nextReconnectDelayMs()).toBe(400);
    expect(port.nextReconnectDelayMs()).toBe(800);

    // Socket opens -> marks connected & resets reconnect backoff automatically
    fake.emit('open');
    expect(port.getLinkQuality().state).toBe('good');
    expect(port.nextReconnectDelayMs()).toBe(400);

    port.recordRttSample(32);
    port.recordRttSample(34);
    expect(port.getLinkQuality().state).toBe('excellent');
    expect(port.getLinkQuality().sampleCount).toBe(2);

    port.recordPingTimeout();
    expect(port.getLinkQuality().state).toBe('degraded');

    fake.emit('close', { code: 1006, reason: 'network drop' });
    expect(port.getLinkQuality().state).toBe('offline');

    port.resetReconnectBackoff();
    expect(port.nextReconnectDelayMs()).toBe(400);
    port.dispose();
  });

  it('guards nullish options and prevents round1 Infinity overflow on extreme finite RTT samples', () => {
    const delay = computeReconnectDelayMs(null as never);
    expect(Number.isFinite(delay)).toBe(true);
    expect(delay).toBeGreaterThanOrEqual(500);

    const backoff = new ReconnectBackoff(null as never);
    expect(backoff.nextDelayMs()).toBeGreaterThanOrEqual(500);

    const tracker = new LinkQualityTracker(null as never);
    tracker.recordSample(1e308);
    const snap = tracker.getSnapshot();
    expect(Number.isFinite(snap.rttMs)).toBe(true);
    expect(Number.isFinite(snap.minRttMs)).toBe(true);
    expect(Number.isFinite(snap.maxRttMs)).toBe(true);
    expect(snap.state).toBe('degraded');
  });
});
