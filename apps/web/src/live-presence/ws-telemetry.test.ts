// Deterministic unit tests for `#5507` scrubbed, rate-limited live-presence WebSocket failure
// telemetry (`apps/web/src/live-presence/ws-telemetry.ts`).
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLivePresenceClient } from './client.ts';
import { openManagedSocket, type WebSocketLike } from './wire.ts';
import {
  createWsErrorReporter,
  isAbnormalWsClose,
  WS_ERROR_EVENTS_PER_MIN,
  type WsFailureRecord,
} from './ws-telemetry.ts';

class TelemetryTestSocket implements WebSocketLike {
  readyState = 0;
  binaryType = 'arraybuffer';
  readonly url: string;
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  send(): void {}

  close(code = 1000): void {
    this.readyState = 3;
    for (const fn of [...(this.listeners.get('close') ?? [])]) {
      fn({ code, wasClean: code === 1000, reason: '' });
    }
  }

  open(): void {
    this.readyState = 1;
    for (const fn of [...(this.listeners.get('open') ?? [])]) fn({});
  }

  failHandshake(code = 1006, reason = 'HTTP 404 token=secret-jwt&ring=amber'): void {
    for (const fn of [...(this.listeners.get('error') ?? [])]) {
      fn(new Error(`WebSocket failed (${reason})`));
    }
    this.readyState = 3;
    for (const fn of [...(this.listeners.get('close') ?? [])]) {
      fn({ code, wasClean: false, reason });
    }
  }

  closeWith(code: number, wasClean: boolean, reason = 'secret=xyz'): void {
    this.readyState = 3;
    for (const fn of [...(this.listeners.get('close') ?? [])]) {
      fn({ code, wasClean, reason });
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ws-telemetry (#5507)', () => {
  it('detects abnormal close codes and suppresses normal 1000/1001 closures', () => {
    expect(isAbnormalWsClose(1000)).toBe(false);
    expect(isAbnormalWsClose(1001)).toBe(false);
    expect(isAbnormalWsClose(1006)).toBe(true);
    expect(isAbnormalWsClose(1011)).toBe(true);
    expect(isAbnormalWsClose(0)).toBe(true);

    const emitted: WsFailureRecord[] = [];
    const reporter = createWsErrorReporter({
      nowMs: () => 1_000,
      emit: (rec) => emitted.push(rec),
    });

    expect(reporter.reportClose('presence', 1000, true, 0)).toBe(false);
    expect(reporter.reportClose('shard', 1001, true, 1)).toBe(false);
    expect(emitted).toEqual([]);

    expect(reporter.reportClose('presence', 1006, false, 0)).toBe(true);
    expect(reporter.reportClose('shard', 1011, false, 2)).toBe(true);
    expect(emitted).toEqual([
      { channel: 'presence', code: 1006, wasClean: false, retries: 0 },
      { channel: 'shard', code: 1011, wasClean: false, retries: 2 },
    ]);
  });

  it('deduplicates paired error + immediate close events for the same failure attempt', () => {
    let now = 5_000;
    const emitted: WsFailureRecord[] = [];
    const reporter = createWsErrorReporter({
      nowMs: () => now,
      emit: (rec) => emitted.push(rec),
    });

    expect(reporter.reportError('shard', 0)).toBe(true);
    now += 15;
    expect(reporter.reportClose('shard', 1006, false, 0)).toBe(false);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({ channel: 'shard', code: 0, wasClean: false, retries: 0 });

    // Next reconnect retry attempt emits cleanly again.
    expect(reporter.reportError('shard', 1)).toBe(true);
    expect(reporter.reportClose('shard', 1006, false, 1)).toBe(false);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]?.retries).toBe(1);
  });

  it('enforces 20/min session rate cap across reconnect storms and recovers after 60 s', () => {
    let now = 10_000;
    const emitted: WsFailureRecord[] = [];
    const reporter = createWsErrorReporter({
      nowMs: () => now,
      emit: (rec) => emitted.push(rec),
    });

    for (let i = 0; i < 30; i++) {
      now += 100;
      const ok = reporter.reportClose('shard', 1006, false, i);
      expect(ok).toBe(i < WS_ERROR_EVENTS_PER_MIN);
    }
    expect(WS_ERROR_EVENTS_PER_MIN).toBe(20);
    expect(emitted).toHaveLength(20);

    // Advance past the 60 s window and confirm telemetry recovers cleanly.
    now += 61_000;
    expect(reporter.reportClose('presence', 1006, false, 0)).toBe(true);
    expect(emitted).toHaveLength(21);

    reporter.reset();
    for (let i = 0; i < 5; i++) {
      expect(reporter.reportClose('shard', 1006, false, i)).toBe(true);
    }
    expect(emitted).toHaveLength(26);
  });

  it('forwards code/wasClean from openManagedSocket and emits strictly scrubbed obs records without leaking URLs or tokens', () => {
    const closeInfos: Array<{ code: number; wasClean: boolean } | undefined> = [];
    let errCalls = 0;
    const sockets: TelemetryTestSocket[] = [];
    const managed = openManagedSocket(
      'wss://arcward.app/_/w/secret-ring/shard/0/0/ws?token=supersecret',
      (url) => {
        const s = new TelemetryTestSocket(url);
        sockets.push(s);
        return s;
      },
      {
        onError: () => {
          errCalls += 1;
        },
        onClose: (info) => {
          closeInfos.push(info);
        },
      },
    );
    sockets[0]?.closeWith(1011, false, 'Bearer secret-token-123');
    expect(errCalls).toBe(0);
    expect(closeInfos).toEqual([{ code: 1011, wasClean: false }]);
    managed.close();

    // Missing code/wasClean on close event defaults cleanly to { code: 1006, wasClean: false }.
    const blankInfos: Array<{ code: number; wasClean: boolean } | undefined> = [];
    const blankSockets: TelemetryTestSocket[] = [];
    const blankManaged = openManagedSocket(
      'wss://arcward.app/_/w/secret-ring/presence/ws',
      (url) => {
        const s = new TelemetryTestSocket(url);
        blankSockets.push(s);
        return s;
      },
      { onClose: (info) => blankInfos.push(info) },
    );
    for (const fn of [...(blankSockets[0]?.listeners.get('close') ?? [])]) fn({});
    expect(blankInfos).toEqual([{ code: 1006, wasClean: false }]);
    blankManaged.close();

    // End-to-end client in-process mode spying on @arcward/obs event + count.
    const eventSpy = vi.spyOn(obs, 'event').mockImplementation(() => {});
    const countSpy = vi.spyOn(obs, 'count').mockImplementation(() => {});
    const clientSockets: TelemetryTestSocket[] = [];
    let now = 20_000;

    const client = createLivePresenceClient({
      ringKey: 'secret-ring-name',
      circumferenceM: 100_000,
      sharedMode: true,
      useWorker: false,
      borderMarginM: 0,
      origin: 'https://arcward.app?auth=secret_query_token',
      nowMs: () => now,
      createSocket: (url) => {
        const s = new TelemetryTestSocket(url);
        clientSockets.push(s);
        return s;
      },
    });

    try {
      client.tick({
        pos: { ts0: 0, s: 100, u: 0, h: 10 },
        yaw: 0,
        pitch: 0,
      });
      expect(clientSockets).toHaveLength(2);

      // Simulate 404 handshake failure on both presence & shard sockets -> 1 scrubbed record each.
      for (const s of clientSockets) s.failHandshake(1006, '404 token=leak-me');

      const wsEvents = eventSpy.mock.calls.filter(([name]) => name === 'net.ws_error');
      const wsCounts = countSpy.mock.calls.filter(([name]) => name === 'net.ws_error');
      expect(wsEvents).toHaveLength(2);
      expect(wsCounts).toEqual([
        ['net.ws_error', 1],
        ['net.ws_error', 1],
      ]);
      for (const [, payload] of wsEvents) {
        const keys = Object.keys(payload ?? {}).sort();
        expect(keys).toEqual(['channel', 'code', 'retries', 'wasClean']);
        const json = JSON.stringify(payload);
        expect(json).not.toContain('secret-ring-name');
        expect(json).not.toContain('leak-me');
        expect(json).not.toContain('secret_query_token');
        expect(json).not.toContain('wss://');
      }

      // Intentional stop() closes cleanly with zero extra error telemetry.
      now += 100;
      const beforeStop = wsEvents.length;
      client.stop();
      expect(eventSpy.mock.calls.filter(([name]) => name === 'net.ws_error')).toHaveLength(
        beforeStop,
      );
    } finally {
      client.stop();
    }
  });
});
