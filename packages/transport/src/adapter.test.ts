// Pure-Node tests for `TransportAdapter`, `probeTransportCapabilities`, and `WebSocketDoAdapter` (#5377).
import { PROTOCOL_VERSION } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeTransportCapabilities, type TransportConnectionState } from './adapter.ts';
import { Channel } from './channel.ts';
import { decodePosePacket, encodePosePacket, POSE_PACKET_BYTES } from './presence-wire.ts';
import { createWebSocketDoAdapter } from './ws-do-adapter.ts';
import {
  type WebSocketLike,
  WebSocketPort,
  WS_READY_CLOSED,
  WS_READY_CONNECTING,
  WS_READY_OPEN,
} from './ws-port.ts';

class MockAdapterSocket implements WebSocketLike {
  readyState: number;
  binaryType = 'blob';
  bufferedAmount = 0;
  closedCode: number | undefined;
  closedReason: string | undefined;
  peer: MockAdapterSocket | null = null;
  readonly sent: Array<string | ArrayBuffer | ArrayBufferView> = [];
  readonly #listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(initialState = WS_READY_CONNECTING) {
    this.readyState = initialState;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.#listeners.get(type)?.delete(fn);
  }

  listenerCount(type: string): number {
    return this.#listeners.get(type)?.size ?? 0;
  }

  emit(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) fn(ev);
  }

  open(): void {
    this.readyState = WS_READY_OPEN;
    this.emit('open', {});
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    this.sent.push(data);
    if (this.peer && this.peer.readyState === WS_READY_OPEN) {
      this.peer.emit('message', { data });
    }
  }

  close(code = 1000, reason = ''): void {
    this.readyState = WS_READY_CLOSED;
    this.closedCode = code;
    this.closedReason = reason;
    this.emit('close', { code, reason });
  }
}

function makePoseBytes(seq: number): Uint8Array {
  return encodePosePacket({
    version: 1,
    actorKind: 'human',
    mode: 'walk',
    emote: 'none',
    entityId: 7,
    simTick: 100 + seq,
    sRegionM: seq * 2,
    uRegionM: 12,
    h: 4,
    yawRad: 0.5,
    pitchRad: -0.1,
    vxMps: 3,
    vyMps: 0,
    vzMps: 0,
  });
}

describe('transport/adapter & WebSocketDoAdapter (#5377 Phase B.3)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('probes runtime transport capabilities safely in Node, worker, browser, and throwing globals', () => {
    expect(probeTransportCapabilities({})).toEqual({
      webSocket: false,
      webrtcDataChannel: false,
      webTransport: false,
    });
    expect(
      probeTransportCapabilities({
        WebSocket: function MockWs() {},
        RTCPeerConnection: function MockRtc() {},
      }),
    ).toEqual({
      webSocket: true,
      webrtcDataChannel: true,
      webTransport: false,
    });

    const hostileEnv = new Proxy(
      {},
      {
        get() {
          throw new Error('restricted global');
        },
      },
    ) as unknown as Record<string, unknown>;
    expect(probeTransportCapabilities(hostileEnv)).toEqual({
      webSocket: false,
      webrtcDataChannel: false,
      webTransport: false,
    });
  });

  it('splits control (JSON Channel) from datagrams (binary 44B PosePacket) and builds WSS endpoints safely', async () => {
    const clientWs = new MockAdapterSocket(WS_READY_CONNECTING);
    const serverWs = new MockAdapterSocket(WS_READY_OPEN);
    clientWs.peer = serverWs;
    serverWs.peer = clientWs;

    const urlsSeen: string[] = [];
    const states: TransportConnectionState[] = [];
    const ctrlMsgs: unknown[] = [];
    const datagramsSeen: Uint8Array[] = [];
    const errors: Error[] = [];

    const adapter = createWebSocketDoAdapter({
      endpoint: { origin: 'https://arcward.app', path: '/_/w/amber/shard/1:2/ws' },
      socketFactory: (url) => {
        urlsSeen.push(url);
        return clientWs;
      },
    });

    expect(adapter.kind).toBe('do-websocket');
    expect(adapter.capabilities).toMatchObject({
      kind: 'do-websocket',
      hibernatable: true,
    });
    expect(adapter.state()).toBe('idle');

    adapter.onStateChange((s) => states.push(s));
    adapter.onControl((m) => ctrlMsgs.push(m));
    adapter.onDatagram((b) => datagramsSeen.push(b));
    adapter.onError((e) => errors.push(e));

    // Attach Channel on both client adapter and server WebSocketPort.
    const serverDatagrams: Uint8Array[] = [];
    const serverPort = new WebSocketPort(serverWs, {
      deliverBinaryAsMessage: false,
      onBinary: (bytes) => serverDatagrams.push(bytes),
    });
    const serverCh = new Channel<
      { v: 1; type: 'shard.hello'; ringKey: string },
      { v: 1; type: 'shard.ack'; ok: boolean }
    >(serverPort);
    serverCh.handle('shard.hello', (m) => ({ ok: true, ringKey: m.ringKey }));

    const channel = new Channel<
      { v: 1; type: 'shard.ack'; ok: boolean },
      { v: 1; type: 'shard.hello'; ringKey: string }
    >(adapter.control);
    const ackPromise = channel.request<{ ok: boolean; ringKey: string }>({
      v: PROTOCOL_VERSION,
      type: 'shard.hello',
      ringKey: 'amber-hollow',
    });

    const connectPromise = adapter.connect();
    expect(urlsSeen).toEqual(['wss://arcward.app/_/w/amber/shard/1:2/ws']);
    expect(adapter.state()).toBe('connecting');

    clientWs.open();
    await connectPromise;
    expect(adapter.state()).toBe('open');
    expect(states).toEqual(['connecting', 'open']);

    // Server Channel reply travels via JSON text frame -> delivered strictly to control, NOT datagrams.
    await expect(ackPromise).resolves.toEqual({ ok: true, ringKey: 'amber-hollow' });
    expect(datagramsSeen).toEqual([]);

    // Binary 44B pose frame -> delivered strictly to datagrams, NOT control.
    const ctrlCountBeforeBinary = ctrlMsgs.length;
    const pose = makePoseBytes(7);
    serverWs.send(pose);
    expect(datagramsSeen).toHaveLength(1);
    expect(datagramsSeen[0]?.byteLength).toBe(POSE_PACKET_BYTES);
    expect(decodePosePacket(datagramsSeen[0] as Uint8Array).simTick).toBe(107);
    expect(ctrlMsgs).toHaveLength(ctrlCountBeforeBinary);

    // Outbound binary frames are rejected on control, allowed on datagrams.
    expect(() => adapter.control.postMessage(pose)).toThrow(TypeError);
    expect(adapter.datagrams.send(pose)).toBe(true);
    expect(serverDatagrams).toHaveLength(1);
    expect(decodePosePacket(serverDatagrams[0] as Uint8Array).simTick).toBe(107);
    expect(errors).toEqual([]);

    channel.close();
    serverCh.close();
    serverPort.dispose(false);
    adapter.close(1000, 'done');
    expect(adapter.state()).toBe('closed');
    expect(clientWs.listenerCount('open')).toBe(0);
    expect(clientWs.listenerCount('message')).toBe(0);
    expect(clientWs.listenerCount('close')).toBe(0);
    expect(clientWs.listenerCount('error')).toBe(0);

    expect(() =>
      createWebSocketDoAdapter({
        endpoint: { origin: 'https://arcward.app', path: '//evil.example/ws' },
      }),
    ).toThrow(RangeError);
    expect(() => createWebSocketDoAdapter({ url: 'javascript:alert(1)' })).toThrow(RangeError);
  });

  it('drops oldest queued datagrams when congested, honors readOnly, and cleans reconnect timers on close()', async () => {
    vi.useFakeTimers();
    const sockets: MockAdapterSocket[] = [];
    const adapter = createWebSocketDoAdapter({
      url: 'http://localhost:8787/presence/ws',
      maxDatagramQueued: 3,
      congestionBytes: 1024,
      reconnectBackoff: { baseMs: 250, maxMs: 1000, jitterFraction: 0 },
      socketFactory: () => {
        const s = new MockAdapterSocket(WS_READY_CONNECTING);
        sockets.push(s);
        return s;
      },
    });

    const connectP = adapter.connect();
    const ws1 = sockets[0];
    expect(ws1).toBeDefined();
    if (!ws1) return;
    ws1.open();
    await connectP;

    // Simulate congestion via high bufferedAmount: queue keeps strictly newest 3 frames, dropping oldest 2.
    ws1.bufferedAmount = 4096;
    const scratch = new Uint8Array(POSE_PACKET_BYTES);
    for (let seq = 1; seq <= 5; seq++) {
      scratch.set(makePoseBytes(seq));
      expect(adapter.datagrams.send(scratch)).toBe(true);
    }
    expect(adapter.datagrams.queued).toBe(3);
    expect(adapter.datagrams.dropped).toBe(2);

    // Congestion clears: next send drains [3, 4, 5] then sends 6 immediately in order.
    ws1.bufferedAmount = 0;
    expect(adapter.datagrams.send(makePoseBytes(6))).toBe(true);
    expect(adapter.datagrams.queued).toBe(0);
    const ticks = ws1.sent.map((buf) => decodePosePacket(buf as Uint8Array).simTick);
    expect(ticks).toEqual([103, 104, 105, 106]);

    // Abnormal close transitions open -> reconnecting -> open deterministically via ReconnectBackoff.
    const errors: Error[] = [];
    adapter.onError((e) => errors.push(e));
    ws1.emit('message', { data: '{malformed-json' });
    expect(errors).toHaveLength(1);

    ws1.close(1006, 'network drop');
    expect(adapter.state()).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(249);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    sockets[1]?.open();
    await Promise.resolve();
    expect(adapter.state()).toBe('open');

    // Second abnormal drop followed by close() cancels pending reconnect timer cleanly.
    sockets[1]?.close(1006, 'drop-2');
    expect(adapter.state()).toBe('reconnecting');
    adapter.close(1000, 'shutdown');
    expect(adapter.state()).toBe('closed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets).toHaveLength(2);

    // Read-only endpoints never send outbound datagrams, and AbortSignal cancels connect().
    const ac = new AbortController();
    const ro = createWebSocketDoAdapter({
      endpoint: { origin: 'https://arcward.app', path: '/_/w/a/shard/0:0/ws', readOnly: true },
      socketFactory: () => new MockAdapterSocket(WS_READY_CONNECTING),
    });
    ac.abort();
    await expect(ro.connect(ac.signal)).rejects.toThrow(/aborted/i);
    expect(ro.datagrams.send(makePoseBytes(1))).toBe(false);
    ro.close();
  });
});
