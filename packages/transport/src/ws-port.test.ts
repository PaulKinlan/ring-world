// Deterministic tests for `WebSocketPort` with `Channel<In, Out>`, binary 44-byte pose frames,
// connect queueing, Cloudflare `workerd` `accept()` / Hibernation `deliverMessage()`, and teardown.
import { PROTOCOL_VERSION } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { Channel } from './channel.ts';
import { RemoteError } from './port.ts';
import { decodePosePacket, encodePosePacket, POSE_PACKET_BYTES } from './presence-wire.ts';
import {
  type WebSocketLike,
  WebSocketPort,
  WS_READY_CLOSED,
  WS_READY_CONNECTING,
  WS_READY_OPEN,
} from './ws-port.ts';

class MockWebSocket implements WebSocketLike {
  readyState: number;
  binaryType = 'blob';
  accepted = false;
  closedCode: number | undefined;
  closedReason: string | undefined;
  peer: MockWebSocket | null = null;
  readonly sent: Array<string | ArrayBuffer | ArrayBufferView> = [];
  readonly #listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(initialState = WS_READY_OPEN) {
    this.readyState = initialState;
  }

  accept(): void {
    this.accepted = true;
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

function makeSocketPair(clientState = WS_READY_OPEN, serverState = WS_READY_OPEN) {
  const client = new MockWebSocket(clientState);
  const server = new MockWebSocket(serverState);
  client.peer = server;
  server.peer = client;
  return { client, server };
}

type ClientToServer =
  | { v: 1; type: 'ping'; n: number }
  | { v: 1; type: 'fail' }
  | { v: 1; type: 'notify'; text: string };
type ServerToClient = { v: 1; type: 'welcome'; shard: string };

describe('WebSocketPort adapter', () => {
  it('runs Channel send/on/request/handle/RemoteError cleanly over a WebSocket pair', async () => {
    const { client, server } = makeSocketPair();
    const clientPort = new WebSocketPort(client);
    const serverPort = new WebSocketPort(server, { acceptSocket: true });
    expect(server.accepted).toBe(true);

    const clientCh = new Channel<ServerToClient, ClientToServer>(clientPort);
    const serverCh = new Channel<ClientToServer, ServerToClient>(serverPort);

    const received: string[] = [];
    clientCh.on('welcome', (m) => received.push(m.shard));
    serverCh.handle('ping', (m) => ({ doubled: m.n * 2 }));
    serverCh.handle('fail', () => {
      throw new Error('shard rejected op');
    });

    serverCh.send({ v: PROTOCOL_VERSION, type: 'welcome', shard: 'v1:amber:10:0' });
    expect(received).toEqual(['v1:amber:10:0']);

    const reply = await clientCh.request<{ doubled: number }>({
      v: PROTOCOL_VERSION,
      type: 'ping',
      n: 21,
    });
    expect(reply).toEqual({ doubled: 42 });

    await expect(clientCh.request({ v: PROTOCOL_VERSION, type: 'fail' })).rejects.toBeInstanceOf(
      RemoteError,
    );

    clientCh.close();
    serverCh.close();
    clientPort.dispose(true, 1000, 'bye');
    serverPort.dispose();
    expect(client.closedCode).toBe(1000);
    expect(client.listenerCount('message')).toBe(0);
    expect(server.listenerCount('message')).toBe(0);
  });

  it('queues outbound frames while CONNECTING and flushes FIFO on open, plus passes raw 44-byte binary pose frames', () => {
    const { client, server } = makeSocketPair(WS_READY_CONNECTING, WS_READY_OPEN);
    const binaryReceived: Uint8Array[] = [];
    const clientPort = new WebSocketPort(client, { maxQueued: 4 });
    const serverPort = new WebSocketPort(server, {
      onBinary: (bytes) => binaryReceived.push(bytes),
      deliverBinaryAsMessage: false,
    });

    const poseBytes = encodePosePacket({
      actorKind: 'agent',
      mode: 'flycycle',
      emote: 'wave',
      entityId: 7,
      simTick: 999,
      sRegionM: 512.5,
      uRegionM: 12.25,
      h: 45,
      yawRad: 0.5,
      pitchRad: 0.1,
      vxMps: 35,
      vyMps: 0,
      vzMps: 0,
    });

    expect(client.binaryType).toBe('arraybuffer');
    clientPort.postMessage(poseBytes);
    // Mutating the caller's scratch buffer after queueing must not corrupt the queued binary frame.
    poseBytes.fill(0);
    expect(clientPort.queued).toBe(1);
    expect(binaryReceived.length).toBe(0);

    client.open();
    expect(clientPort.queued).toBe(0);
    expect(binaryReceived.length).toBe(1);
    const frame = binaryReceived[0];
    expect(frame?.byteLength).toBe(POSE_PACKET_BYTES);
    if (!frame) throw new Error('expected binary pose frame');
    const decoded = decodePosePacket(frame);
    expect(decoded.actorKind).toBe('agent');
    expect(decoded.entityId).toBe(7);

    clientPort.dispose();
    serverPort.dispose();
  });

  it('supports DO Hibernation deliverMessage(), enforces maxMessageBytes, and isolates malformed JSON & closed sockets', () => {
    const ws = new MockWebSocket(WS_READY_OPEN);
    const errors: Error[] = [];
    const closed: Array<number | undefined> = [];
    const port = new WebSocketPort(ws, {
      maxMessageBytes: 128,
      onError: (err) => errors.push(err),
      onClose: (code) => closed.push(code),
    });
    const ch = new Channel<ServerToClient, ClientToServer>(port);
    const welcomes: string[] = [];
    ch.on('welcome', (m) => welcomes.push(m.shard));

    // Direct Hibernation API push without WebSocket event emitter.
    port.deliverMessage(JSON.stringify({ v: PROTOCOL_VERSION, type: 'welcome', shard: 'do-hib' }));
    expect(welcomes).toEqual(['do-hib']);

    // Malformed JSON and oversized inbound text report via onError without throwing.
    port.deliverMessage('{bad json');
    port.deliverMessage('x'.repeat(200));
    expect(errors.length).toBe(2);

    // Oversized outbound payload throws RangeError synchronously.
    expect(() =>
      port.postMessage({ v: PROTOCOL_VERSION, type: 'notify', text: 'a'.repeat(200) }),
    ).toThrow(RangeError);

    // Closed socket notifies onClose once and rejects new sends cleanly.
    ws.close(1001, 'going away');
    expect(closed).toEqual([1001]);
    expect(() => port.postMessage({ v: PROTOCOL_VERSION, type: 'notify', text: 'hi' })).toThrow(
      /closing or closed/,
    );

    ch.close();
    port.dispose();
  });

  it('normalizes RFC 6455 close code/reason, guards throwing onError, and handles real MessageEvent/CloseEvent', () => {
    const ws = new MockWebSocket(WS_READY_OPEN);
    const closes: Array<{ code: number | undefined; reason: string | undefined }> = [];
    const port = new WebSocketPort(ws, {
      onClose: (code, reason) => closes.push({ code, reason }),
    });
    const ch = new Channel<ServerToClient, ClientToServer>(port);
    const welcomes: string[] = [];
    ch.on('welcome', (m) => welcomes.push(m.shard));

    // Real WebIDL MessageEvent / CloseEvent carry data/code/reason on their prototypes.
    ws.emit(
      'message',
      new MessageEvent('message', {
        data: JSON.stringify({ v: PROTOCOL_VERSION, type: 'welcome', shard: 'webidl' }),
      }),
    );
    expect(welcomes).toEqual(['webidl']);

    if (typeof CloseEvent === 'function') {
      ws.emit('close', new CloseEvent('close', { code: 1001, reason: 'peer done' }));
    } else {
      const protoEv = Object.create({ code: 1001, reason: 'peer done' });
      ws.emit('close', protoEv);
    }
    expect(closes).toEqual([{ code: 1001, reason: 'peer done' }]);
    ch.close();
    port.dispose();

    let closedCode: number | undefined;
    let closedReason: string | undefined;
    const rawWs = {
      readyState: WS_READY_OPEN,
      send() {},
      close(code?: number, reason?: string) {
        closedCode = code;
        closedReason = reason;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const throwingPort = new WebSocketPort(rawWs, {
      maxMessageBytes: 16,
      onError() {
        throw new Error('onError boom');
      },
    });
    // Throwing onError on oversized text (> maxMessageBytes fast-path) or malformed JSON must not throw.
    expect(() => throwingPort.deliverMessage('x'.repeat(100))).not.toThrow();
    expect(() => throwingPort.deliverMessage('{bad')).not.toThrow();
    // Invalid close code (999) normalizes to 1000 and >123B emoji reason truncates without splitting surrogates.
    throwingPort.dispose(true, 999, `a${'🚀'.repeat(40)}`);
    expect(closedCode).toBe(1000);
    expect(closedReason).toBeDefined();
    expect(new TextEncoder().encode(closedReason ?? '').byteLength).toBeLessThanOrEqual(123);
    const lastUnit = (closedReason ?? '').charCodeAt((closedReason ?? '').length - 1);
    expect(lastUnit < 0xd800 || lastUnit > 0xdbff).toBe(true);
  });

  it('stays silent (no console.error) when onError is omitted (#5505)', () => {
    const ws = new MockWebSocket(WS_READY_OPEN);
    const port = new WebSocketPort(ws, { maxMessageBytes: 16 });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      port.deliverMessage('{bad-json');
      port.deliverMessage('x'.repeat(32));
      ws.emit('error', new Error('socket boom'));
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      port.dispose();
    }
  });
});
